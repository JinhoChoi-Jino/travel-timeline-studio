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
const AUDIO_SAMPLE_RATE = 48000;
const AUDIO_CHANNELS = 2;

const H264_CODEC_CANDIDATES = [
  'avc1.640028', // High Profile Level 4.0 (1080p30)
  'avc1.4d0028', // Main Profile Level 4.0
  'avc1.420028', // Baseline Profile Level 4.0
  'avc1.42E01F', // Constrained Baseline Level 3.1
];

async function findSupportedWebCodecsConfig(width: number, height: number): Promise<{
  videoConfig: VideoEncoderConfig;
  audioSupported: boolean;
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

  let audioSupported = false;
  if (typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined') {
    try {
      const aSupport = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        numberOfChannels: AUDIO_CHANNELS,
        sampleRate: AUDIO_SAMPLE_RATE,
        bitrate: 128_000,
      });
      audioSupported = Boolean(aSupport.supported);
    } catch {
      audioSupported = false;
    }
  }

  return { videoConfig: matchedVideoConfig, audioSupported };
}

/** Check which encoder engine will be used on this browser */
export async function detectPreferredEncoder(width: number, height: number): Promise<ExportEngine> {
  const wc = await findSupportedWebCodecsConfig(width, height);
  return wc ? 'webcodecs' : 'ffmpeg';
}

/**
 * Primary high-speed browser MP4 encoder using WebCodecs (H.264 + AAC) + mp4-muxer.
 */
async function encodeWithWebCodecs(
  segments: ClipSegment[],
  settings: TimelineSettings,
  totalDuration: number,
  audioBuffer: AudioBuffer | null,
  videoConfig: VideoEncoderConfig,
  audioSupported: boolean,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<Blob> {
  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];
  const { width, height } = spec;
  const includeAudio = Boolean(audioBuffer && audioSupported);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    ...(includeAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: AUDIO_CHANNELS,
            sampleRate: AUDIO_SAMPLE_RATE,
          },
        }
      : {}),
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;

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
  if (includeAudio) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        encodeError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      numberOfChannels: AUDIO_CHANNELS,
      sampleRate: AUDIO_SAMPLE_RATE,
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
  if (includeAudio && audioEncoder && audioBuffer) {
    onProgress({
      stage: 'audio',
      percent: 6,
      message: 'AAC 오디오 트랙 인코딩 중...',
      engine: 'webcodecs',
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
        sampleRate: AUDIO_SAMPLE_RATE,
        numberOfFrames: frames,
        numberOfChannels: AUDIO_CHANNELS,
        timestamp: Math.round((offset / AUDIO_SAMPLE_RATE) * 1_000_000),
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

    // Seek any active video clip accurately before rendering frame
    for (const seg of segments) {
      if (
        seg.clip.kind === 'video' &&
        seg.clip.element instanceof HTMLVideoElement &&
        timeSec >= seg.startTime - 0.05 &&
        timeSec <= seg.endTime + 0.05
      ) {
        const videoLocal = Math.max(0, timeSec - seg.startTime);
        await seekVideo(seg.clip.element, videoLocal);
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
      const pct = 10 + Math.round(((frameIdx + 1) / totalFrames) * 84);
      onProgress({
        stage: 'encoding',
        percent: pct,
        message: `H.264 프레임 인코딩 중 (${frameIdx + 1}/${totalFrames})`,
        engine: 'webcodecs',
        currentFrame: frameIdx + 1,
        totalFrames,
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  onProgress({
    stage: 'muxing',
    percent: 96,
    message: '인스타그램 최적화 MP4 패키징 중...',
    engine: 'webcodecs',
  });

  await videoEncoder.flush();
  videoEncoder.close();
  muxer.finalize();

  return new Blob([target.buffer], { type: 'video/mp4' });
}

/**
 * Fallback MP4 encoder using @ffmpeg/ffmpeg (FFmpeg.wasm) for browsers without WebCodecs.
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

  if (signal?.aborted) {
    ffmpeg.terminate();
    throw new Error('CANCELLED');
  }

  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];
  const canvas = document.createElement('canvas');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    ffmpeg.terminate();
    throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
  }

  const totalFrames = Math.max(1, Math.ceil(totalDuration * EXPORT_FPS));

  for (let i = 0; i < totalFrames; i++) {
    if (signal?.aborted) {
      ffmpeg.terminate();
      throw new Error('CANCELLED');
    }

    const timeSec = i / EXPORT_FPS;
    for (const seg of segments) {
      if (
        seg.clip.kind === 'video' &&
        seg.clip.element instanceof HTMLVideoElement &&
        timeSec >= seg.startTime - 0.05 &&
        timeSec <= seg.endTime + 0.05
      ) {
        await seekVideo(seg.clip.element, Math.max(0, timeSec - seg.startTime));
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

  ffmpeg.terminate();
  return new Blob([mp4Bytes], { type: 'video/mp4' });
}

/**
 * Main MP4 export entry point:
 * Automatically uses WebCodecs + mp4-muxer when available, falling back to FFmpeg.wasm.
 */
export async function exportTimelineToMp4(
  segments: ClipSegment[],
  settings: TimelineSettings,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<{ blob: Blob; engine: ExportEngine }> {
  if (segments.length === 0) {
    throw new Error('내보낼 사진이나 동영상이 없습니다.');
  }

  const totalDuration = segments[segments.length - 1].endTime;
  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];

  const webCodecs = await findSupportedWebCodecsConfig(spec.width, spec.height);
  const engine: ExportEngine = webCodecs ? 'webcodecs' : 'ffmpeg';

  onProgress({
    stage: 'preparing',
    percent: 2,
    message:
      engine === 'webcodecs'
        ? 'WebCodecs 하드웨어 가속 인코더 준비 중...'
        : 'FFmpeg.wasm 폴백 인코더 준비 중...',
    engine,
  });

  // Render final mixed BGM track (48kHz stereo)
  const audioBuffer = await renderTimelineAudioBuffer(
    settings.bgmPreset,
    totalDuration,
    settings.bgmVolume,
    settings.customBgmBuffer
  );

  if (signal?.aborted) {
    throw new Error('CANCELLED');
  }

  let blob: Blob;
  if (webCodecs) {
    try {
      blob = await encodeWithWebCodecs(
        segments,
        settings,
        totalDuration,
        audioBuffer,
        webCodecs.videoConfig,
        webCodecs.audioSupported,
        onProgress,
        signal
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') throw err;
      // If WebCodecs hits a runtime hardware encoder quirk, gracefully fall back to FFmpeg.wasm!
      console.warn('WebCodecs failed at runtime, falling back to FFmpeg.wasm:', err);
      blob = await encodeWithFFmpeg(
        segments,
        settings,
        totalDuration,
        audioBuffer,
        onProgress,
        signal
      );
      onProgress({
        stage: 'done',
        percent: 100,
        message: 'MP4 인코딩이 완료되었습니다.',
        engine: 'ffmpeg',
      });
      return { blob, engine: 'ffmpeg' };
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
  }

  onProgress({
    stage: 'done',
    percent: 100,
    message: 'MP4 인코딩이 완료되었습니다.',
    engine,
  });

  return { blob, engine };
}
