import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import {
  ASPECT_RATIO_SPECS,
  type ClipSegment,
  type ExportEngine,
  type ExportProgress,
  type TimelineSettings,
} from '../types/timeline';
import { audioBufferToWavBytes, renderTimelineAudioBuffer } from './bgmEngine';
import { renderTimelineFrame } from './canvasRenderer';
import { seekVideo } from './mediaProcessor';

const EXPORT_FPS = 30;
const AUDIO_CHANNELS = 2;

const H264_CODEC_CANDIDATES = [
  'avc1.640028', // High Profile Level 4.0 (1080p30)
  'avc1.4d0028', // Main Profile Level 4.0
  'avc1.420028', // Baseline Profile Level 4.0
  'avc1.42E01F', // Constrained Baseline Level 3.1
];

const AUDIO_SAMPLE_RATE_CANDIDATES = [48000, 44100];

async function findSupportedWebCodecsConfig(width: number, height: number): Promise<{
  videoConfig: VideoEncoderConfig;
  audioSampleRate: number | null;
} | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  let matchedVideoConfig: VideoEncoderConfig | null = null;
  for (const codec of H264_CODEC_CANDIDATES) {
    const candidate: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate: width * height >= 1920 * 1080 ? 8_000_000 : 5_500_000,
      framerate: EXPORT_FPS,
      avc: { format: 'avc' },
    };
    try {
      const support = await VideoEncoder.isConfigSupported(candidate);
      if (support.supported) {
        matchedVideoConfig = candidate;
        break;
      }
    } catch {
      // Try next profile
    }
  }

  if (!matchedVideoConfig) return null;

  let audioSampleRate: number | null = null;
  if (typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    for (const sampleRate of AUDIO_SAMPLE_RATE_CANDIDATES) {
      try {
        const aSupport = await AudioEncoder.isConfigSupported({
          codec: 'mp4a.40.2',
          numberOfChannels: AUDIO_CHANNELS,
          sampleRate,
          bitrate: 128_000,
        });
        if (aSupport.supported) {
          audioSampleRate = sampleRate;
          break;
        }
      } catch {
        // Try next rate
      }
    }
  }

  return { videoConfig: matchedVideoConfig, audioSampleRate };
}

/** Check which encoder engine will be used on this browser */
export async function detectPreferredEncoder(width: number, height: number): Promise<ExportEngine> {
  const wc = await findSupportedWebCodecsConfig(width, height);
  if (!wc) return 'ffmpeg';
  return wc.audioSampleRate !== null ? 'webcodecs' : 'webcodecs-ffmpeg-audio';
}

async function loadFFmpegInstance() {
  const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/util'),
  ]);
  const ffmpeg = new FFmpeg();
  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';
  await ffmpeg.load({
    coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
  });
  return ffmpeg;
}

/**
 * Fast hybrid audio mux: copies the WebCodecs H.264 video stream without re-encoding (`-c:v copy`)
 * and encodes the timeline BGM AudioBuffer to AAC (`-c:a aac`) inside the final MP4.
 * Used automatically when WebCodecs VideoEncoder works but AudioEncoder lacks AAC support
 * (e.g., iOS Safari or Linux Chromium).
 */
async function muxAudioWithFFmpeg(
  videoOnlyMp4: Blob,
  audioBuffer: AudioBuffer,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<Blob> {
  onProgress({
    stage: 'audio',
    percent: 88,
    message: 'MP4 내부에 AAC BGM 오디오 트랙 합성 중 (FFmpeg)...',
    engine: 'webcodecs-ffmpeg-audio',
  });

  const ffmpeg = await loadFFmpegInstance();
  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const videoBytes = new Uint8Array(await videoOnlyMp4.arrayBuffer());
    const wavBytes = audioBufferToWavBytes(audioBuffer);

    await ffmpeg.writeFile('video.mp4', videoBytes);
    await ffmpeg.writeFile('bgm.wav', wavBytes);

    onProgress({
      stage: 'muxing',
      percent: 94,
      message: 'H.264 비디오 + AAC BGM 패키징 중...',
      engine: 'webcodecs-ffmpeg-audio',
    });

    await ffmpeg.exec([
      '-i',
      'video.mp4',
      '-i',
      'bgm.wav',
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-shortest',
      'output.mp4',
    ]);

    const outputData = await ffmpeg.readFile('output.mp4');
    const mp4Bytes =
      outputData instanceof Uint8Array
        ? new Uint8Array(outputData)
        : new TextEncoder().encode(outputData);

    return new Blob([mp4Bytes], { type: 'video/mp4' });
  } finally {
    ffmpeg.terminate();
  }
}

/**
 * Primary high-speed browser MP4 encoder using WebCodecs (H.264 + AAC) + mp4-muxer.
 * Returns `audioEncodedChunks` count so caller can verify audio was truly muxed.
 */
async function encodeWithWebCodecs(
  segments: ClipSegment[],
  settings: TimelineSettings,
  totalDuration: number,
  audioBuffer: AudioBuffer | null,
  videoConfig: VideoEncoderConfig,
  audioSampleRate: number | null,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<{ blob: Blob; audioChunkCount: number }> {
  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];
  const { width, height } = spec;
  const includeAudio = Boolean(audioBuffer && audioSampleRate !== null);
  const engine: ExportEngine =
    audioBuffer && !includeAudio ? 'webcodecs-ffmpeg-audio' : 'webcodecs';

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    ...(includeAudio && audioSampleRate
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: AUDIO_CHANNELS,
            sampleRate: audioSampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  let audioChunkCount = 0;

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      encodeError = err instanceof Error ? err : new Error(String(err));
    },
  });
  videoEncoder.configure(videoConfig);

  let audioEncoder: AudioEncoder | null = null;
  if (includeAudio && audioSampleRate) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        audioChunkCount++;
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        encodeError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      numberOfChannels: AUDIO_CHANNELS,
      sampleRate: audioSampleRate,
      bitrate: 128_000,
    });
  }

  // Offscreen canvas for frame rendering
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
  }

  // Encode audio track first (fast)
  if (includeAudio && audioEncoder && audioBuffer && audioSampleRate) {
    onProgress({
      stage: 'audio',
      percent: 6,
      message: 'AAC BGM 오디오 트랙 인코딩 중...',
      engine,
    });

    const chunkSize = 1024;
    const totalSamples = audioBuffer.length;
    const leftData = audioBuffer.getChannelData(0);
    const rightData =
      audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : leftData;

    for (let offset = 0; offset < totalSamples; offset += chunkSize) {
      if (signal?.aborted) throw new Error('CANCELLED');
      if (encodeError) throw encodeError;

      const frames = Math.min(chunkSize, totalSamples - offset);
      const planar = new Float32Array(frames * AUDIO_CHANNELS);
      planar.set(leftData.subarray(offset, offset + frames), 0);
      planar.set(rightData.subarray(offset, offset + frames), frames);

      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: audioSampleRate,
        numberOfFrames: frames,
        numberOfChannels: AUDIO_CHANNELS,
        timestamp: Math.round((offset / audioSampleRate) * 1_000_000),
        data: planar,
      });

      audioEncoder.encode(audioData);
      audioData.close();

      while (audioEncoder.encodeQueueSize > 16) {
        await new Promise((r) => setTimeout(r, 4));
      }
    }
    await audioEncoder.flush();
    audioEncoder.close();
  }

  // Render & encode video frames deterministically at 30fps
  const totalFrames = Math.max(1, Math.ceil(totalDuration * EXPORT_FPS));
  const frameDurationUs = Math.round(1_000_000 / EXPORT_FPS);
  const maxVideoPct = audioBuffer && !includeAudio ? 84 : 94;

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    if (signal?.aborted) {
      videoEncoder.close();
      throw new Error('CANCELLED');
    }
    if (encodeError) {
      videoEncoder.close();
      throw encodeError;
    }

    const timeSec = frameIdx / EXPORT_FPS;

    // Seek any active video clip accurately (respecting 3s auto-highlight clipStartTime!)
    for (const seg of segments) {
      if (
        seg.clip.kind === 'video' &&
        seg.clip.element instanceof HTMLVideoElement &&
        timeSec >= seg.startTime - 0.05 &&
        timeSec <= seg.endTime + 0.05
      ) {
        const startOffset = seg.clip.clipStartTime ?? 0;
        const videoTarget = startOffset + Math.max(0, timeSec - seg.startTime);
        await seekVideo(seg.clip.element, videoTarget, 700);
      }
    }

    renderTimelineFrame(ctx, segments, settings, timeSec);

    const videoFrame = new VideoFrame(canvas, {
      timestamp: frameIdx * frameDurationUs,
      duration: frameDurationUs,
    });

    const keyFrame = frameIdx % (EXPORT_FPS * 2) === 0;
    videoEncoder.encode(videoFrame, { keyFrame });
    videoFrame.close();

    // Respect encoder queue backpressure & keep UI responsive
    while (videoEncoder.encodeQueueSize > 8) {
      await new Promise((r) => setTimeout(r, 5));
    }

    if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
      const pct = 10 + Math.round(((frameIdx + 1) / totalFrames) * (maxVideoPct - 10));
      onProgress({
        stage: 'encoding',
        percent: pct,
        message: `H.264 프레임 인코딩 중 (${frameIdx + 1}/${totalFrames})`,
        engine,
        currentFrame: frameIdx + 1,
        totalFrames,
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress({
    stage: 'muxing',
    percent: audioBuffer && !includeAudio ? 86 : 96,
    message:
      audioBuffer && !includeAudio
        ? 'H.264 비디오 스트림 완성, BGM 합성 준비 중...'
        : '인스타그램 최적화 MP4 패키징 중...',
    engine,
  });

  await videoEncoder.flush();
  videoEncoder.close();
  muxer.finalize();

  return {
    blob: new Blob([target.buffer], { type: 'video/mp4' }),
    audioChunkCount,
  };
}

/**
 * Full fallback MP4 encoder using @ffmpeg/ffmpeg (FFmpeg.wasm) for browsers without WebCodecs.
 */
async function encodeWithFFmpeg(
  segments: ClipSegment[],
  settings: TimelineSettings,
  totalDuration: number,
  audioBuffer: AudioBuffer | null,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<Blob> {
  onProgress({
    stage: 'preparing',
    percent: 4,
    message: 'FFmpeg.wasm 폴백 인코더 로딩 중...',
    engine: 'ffmpeg',
  });

  const ffmpeg = await loadFFmpegInstance();

  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];
    const canvas = document.createElement('canvas');
    canvas.width = spec.width;
    canvas.height = spec.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
    }

    const totalFrames = Math.max(1, Math.ceil(totalDuration * EXPORT_FPS));

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error('CANCELLED');

      const timeSec = i / EXPORT_FPS;
      for (const seg of segments) {
        if (
          seg.clip.kind === 'video' &&
          seg.clip.element instanceof HTMLVideoElement &&
          timeSec >= seg.startTime - 0.05 &&
          timeSec <= seg.endTime + 0.05
        ) {
          const startOffset = seg.clip.clipStartTime ?? 0;
          await seekVideo(seg.clip.element, startOffset + Math.max(0, timeSec - seg.startTime), 700);
        }
      }

      renderTimelineFrame(ctx, segments, settings, timeSec);

      const frameBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.92)
      );
      if (!frameBlob) throw new Error('프레임 캡처에 실패했습니다.');
      const frameBytes = new Uint8Array(await frameBlob.arrayBuffer());
      const name = `frame_${String(i).padStart(5, '0')}.jpg`;
      await ffmpeg.writeFile(name, frameBytes);

      if (i % 5 === 0 || i === totalFrames - 1) {
        const pct = 10 + Math.round(((i + 1) / totalFrames) * 45);
        onProgress({
          stage: 'encoding',
          percent: pct,
          message: `FFmpeg 프레임 준비 중 (${i + 1}/${totalFrames})`,
          engine: 'ffmpeg',
          currentFrame: i + 1,
          totalFrames,
        });
      }
    }

    const args: string[] = ['-framerate', String(EXPORT_FPS), '-i', 'frame_%05d.jpg'];

    if (audioBuffer) {
      onProgress({
        stage: 'audio',
        percent: 58,
        message: 'BGM 오디오 트랙 변환 중...',
        engine: 'ffmpeg',
      });
      const wavBytes = audioBufferToWavBytes(audioBuffer);
      await ffmpeg.writeFile('bgm.wav', wavBytes);
      args.push('-i', 'bgm.wav');
    }

    ffmpeg.on('progress', ({ progress }) => {
      const p = Math.max(0, Math.min(1, progress));
      onProgress({
        stage: 'muxing',
        percent: 60 + Math.round(p * 37),
        message: `FFmpeg H.264 + AAC 인코딩 중 (${Math.round(p * 100)}%)`,
        engine: 'ffmpeg',
      });
    });

    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart'
    );

    if (audioBuffer) {
      args.push('-c:a', 'aac', '-b:a', '128k', '-shortest');
    } else {
      args.push('-an');
    }
    args.push('output.mp4');

    await ffmpeg.exec(args);
    const outputData = await ffmpeg.readFile('output.mp4');
    const mp4Bytes =
      outputData instanceof Uint8Array
        ? new Uint8Array(outputData)
        : new TextEncoder().encode(outputData);

    return new Blob([mp4Bytes], { type: 'video/mp4' });
  } finally {
    ffmpeg.terminate();
  }
}

/**
 * Main MP4 export entry point:
 * Guarantees BGM AAC audio track is genuinely embedded inside the final MP4:
 * 1) WebCodecs H.264 + WebCodecs AAC (fastest)
 * 2) WebCodecs H.264 + FFmpeg.wasm fast AAC copy-mux (when WebCodecs lacks AAC, e.g. iOS Safari / Linux Chrome)
 * 3) Full FFmpeg.wasm libx264 + AAC fallback
 */
export async function exportTimelineToMp4(
  segments: ClipSegment[],
  settings: TimelineSettings,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<{ blob: Blob; engine: ExportEngine; hasAudioTrack: boolean }> {
  if (segments.length === 0) {
    throw new Error('내보낼 사진이나 동영상이 없습니다.');
  }

  const totalDuration = segments[segments.length - 1].endTime;
  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];

  const webCodecs = await findSupportedWebCodecsConfig(spec.width, spec.height);
  const targetSampleRate = webCodecs?.audioSampleRate ?? 48000;

  onProgress({
    stage: 'preparing',
    percent: 2,
    message: 'BGM 오디오 및 인코더 준비 중...',
    engine: webCodecs
      ? webCodecs.audioSampleRate !== null
        ? 'webcodecs'
        : 'webcodecs-ffmpeg-audio'
      : 'ffmpeg',
  });

  // Render exact-duration stereo BGM AudioBuffer matching the selected preset / custom track
  const audioBuffer = await renderTimelineAudioBuffer(
    settings.bgmPreset,
    totalDuration,
    settings.bgmVolume,
    settings.customBgmBuffer,
    targetSampleRate
  );

  if (signal?.aborted) {
    throw new Error('CANCELLED');
  }

  const wantsAudio = Boolean(audioBuffer);
  let blob: Blob;
  let finalEngine: ExportEngine;

  if (webCodecs) {
    try {
      const wcResult = await encodeWithWebCodecs(
        segments,
        settings,
        totalDuration,
        audioBuffer,
        webCodecs.videoConfig,
        webCodecs.audioSampleRate,
        onProgress,
        signal
      );

      // CRITICAL: If user selected BGM but WebCodecs couldn't encode AAC chunks,
      // fast-mux the BGM WAV into the H.264 MP4 via FFmpeg (`-c:v copy -c:a aac`)!
      if (audioBuffer && wcResult.audioChunkCount === 0) {
        blob = await muxAudioWithFFmpeg(wcResult.blob, audioBuffer, onProgress, signal);
        finalEngine = 'webcodecs-ffmpeg-audio';
      } else {
        blob = wcResult.blob;
        finalEngine = 'webcodecs';
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') throw err;
      console.warn('WebCodecs failed at runtime, falling back to full FFmpeg.wasm:', err);
      blob = await encodeWithFFmpeg(
        segments,
        settings,
        totalDuration,
        audioBuffer,
        onProgress,
        signal
      );
      finalEngine = 'ffmpeg';
    }
  } else {
    blob = await encodeWithFFmpeg(
      segments,
      settings,
      totalDuration,
      audioBuffer,
      onProgress,
      signal
    );
    finalEngine = 'ffmpeg';
  }

  onProgress({
    stage: 'done',
    percent: 100,
    message: wantsAudio
      ? 'H.264 + AAC (BGM 포함) MP4 인코딩 완료!'
      : 'H.264 MP4 인코딩 완료!',
    engine: finalEngine,
  });

  return { blob, engine: finalEngine, hasAudioTrack: wantsAudio };
}
