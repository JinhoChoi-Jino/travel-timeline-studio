import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import {
  getExportSpec,
  type ClipSegment,
  type ExportEngine,
  type ExportProgress,
  type ExportSpec,
  type TimelineSettings,
} from '../types/timeline';
import {
  pcmAudioToWavBytes,
  renderTimelinePcmAudio,
  type RenderedPcmAudio,
} from './bgmEngine';
import { renderTimelineFrame } from './canvasRenderer';
import { seekVideo } from './mediaProcessor';

const EXPORT_FPS = 24;
const AUDIO_CHANNELS = 2;
const AUDIO_SAMPLE_RATE = 48000;

// Prioritize Constrained Baseline / Baseline profiles + latencyMode: 'realtime'
// so Apple VideoToolbox / Chrome encoders NEVER emit B-frames (WebCodecs lacks DTS,
// and B-frames without ctts cause Google Drive server-side processing to hang forever).
const H264_CODEC_CANDIDATES = [
  'avc1.42E028', // Constrained Baseline Level 4.0 (strictly no B-frames)
  'avc1.420028', // Baseline Profile Level 4.0 (strictly no B-frames)
  'avc1.4d4028', // Main Profile Level 4.0 (no B-frames with latencyMode: 'realtime')
  'avc1.640028', // High Profile Level 4.0 (fallback with latencyMode: 'realtime')
  'avc1.42E01F', // Constrained Baseline Level 3.1 (720p24)
];

// Cache FFmpeg WASM core Blob URLs across exports so CDN isn't re-fetched every time
let cachedFFmpegCoreURL: string | null = null;
let cachedFFmpegWasmURL: string | null = null;

async function findSupportedWebCodecsConfig(exportSpec: ExportSpec): Promise<{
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
      width: exportSpec.width,
      height: exportSpec.height,
      bitrate: exportSpec.bitrate,
      framerate: exportSpec.fps,
      latencyMode: 'realtime',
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
export async function detectPreferredEncoder(exportSpec: ExportSpec): Promise<ExportEngine> {
  const wc = await findSupportedWebCodecsConfig(exportSpec);
  if (!wc) return 'ffmpeg';
  return 'webcodecs-ffmpeg-audio';
}

/** Quick binary verification that an MP4 Uint8Array genuinely contains an `mp4a` AAC track */
function mp4HasAacTrack(bytes: Uint8Array): boolean {
  for (let i = 0; i + 4 <= bytes.length; i++) {
    if (
      bytes[i] === 0x6d &&
      bytes[i + 1] === 0x70 &&
      bytes[i + 2] === 0x34 &&
      bytes[i + 3] === 0x61
    ) {
      return true;
    }
  }
  return false;
}

async function loadFFmpegInstance() {
  const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/util'),
  ]);
  const ffmpeg = new FFmpeg();
  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';
  if (!cachedFFmpegCoreURL) {
    cachedFFmpegCoreURL = await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript');
  }
  if (!cachedFFmpegWasmURL) {
    cachedFFmpegWasmURL = await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm');
  }
  await ffmpeg.load({
    coreURL: cachedFFmpegCoreURL,
    wasmURL: cachedFFmpegWasmURL,
  });
  return ffmpeg;
}

/**
 * Eliminates the per-frame random `seekVideo()` bottleneck on video cuts!
 * Seeks ONCE to `clipStartTime` when entering a video segment, then plays sequentially
 * via `vid.play()` and captures frames as playback reaches each target timestamp.
 * Automatically falls back to `seekVideo()` if autoplay is blocked or drifts.
 */
class SequentialVideoStepper {
  private activeClipId: string | null = null;
  private activeVideo: HTMLVideoElement | null = null;
  private isPlayingStream = false;

  async advanceToFrame(segments: ClipSegment[], timeSec: number): Promise<void> {
    // Locate active video segment (if any) at `timeSec`
    let activeSeg: ClipSegment | null = null;
    for (const seg of segments) {
      if (
        seg.clip.kind === 'video' &&
        seg.clip.element instanceof HTMLVideoElement &&
        timeSec >= seg.startTime - 0.005 &&
        timeSec < seg.endTime + 0.02
      ) {
        activeSeg = seg;
        break;
      }
    }

    // Left previous video segment -> pause it cleanly
    if (!activeSeg || activeSeg.clip.id !== this.activeClipId) {
      this.pauseActive();
    }

    if (!activeSeg || !(activeSeg.clip.element instanceof HTMLVideoElement)) {
      return;
    }

    const vid = activeSeg.clip.element;
    const startOffset = activeSeg.clip.clipStartTime ?? 0;
    const maxPlayable = Math.max((vid.duration || 0.1) - 0.04, 0);
    const targetT = Math.min(startOffset + Math.max(0, timeSec - activeSeg.startTime), maxPlayable);

    // Entering a new video segment: ONE single seek to start, then sequential playback!
    if (this.activeClipId !== activeSeg.clip.id) {
      this.activeClipId = activeSeg.clip.id;
      this.activeVideo = vid;
      this.isPlayingStream = false;

      vid.muted = true;
      vid.playsInline = true;
      vid.playbackRate = 1.0;

      await seekVideo(vid, targetT, 800);

      try {
        await vid.play();
        this.isPlayingStream = !vid.paused;
      } catch {
        this.isPlayingStream = false;
      }
      return;
    }

    // Already inside active video segment
    if (this.isPlayingStream && !vid.paused && !vid.ended) {
      const diff = targetT - vid.currentTime;
      if (diff <= 0.015 && diff >= -0.45) {
        // Already at or just past the exact frame -> draw immediately (0ms wait!)
        return;
      }
      if (diff > 0.015 && diff < 0.45) {
        // Wait smoothly for sequential hardware decoder to reach `targetT` (no random seek!)
        const deadline = performance.now() + Math.min(280, Math.ceil(diff * 1000) + 70);
        while (vid.currentTime < targetT - 0.012 && !vid.paused && !vid.ended) {
          if (performance.now() >= deadline) break;
          await new Promise((r) => setTimeout(r, 8));
        }
        return;
      }
    }

    // Fallback: exact seek if playback was paused/blocked or drifted
    await seekVideo(vid, targetT, 650);
  }

  pauseActive(): void {
    if (this.activeVideo && !this.activeVideo.paused) {
      try {
        this.activeVideo.pause();
      } catch {
        // Ignore pause error
      }
    }
    this.activeClipId = null;
    this.activeVideo = null;
    this.isPlayingStream = false;
  }
}

/**
 * Fast hybrid AAC audio mux: copies the WebCodecs H.264 video stream without re-encoding (`-c:v copy`)
 * and encodes the pure-JS rendered BGM WAV to Apple/Instagram-standard AAC-LC (`-c:a aac -profile:a aac_low`).
 */
async function muxAudioWithFFmpeg(
  videoOnlyMp4: Blob,
  pcmAudio: RenderedPcmAudio,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<Blob> {
  onProgress({
    stage: 'audio',
    percent: 87,
    message: 'MP4 내부에 AAC-LC BGM 오디오 트랙 합성 중...',
    engine: 'webcodecs-ffmpeg-audio',
  });

  const ffmpeg = await loadFFmpegInstance();
  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const videoBytes = new Uint8Array(await videoOnlyMp4.arrayBuffer());
    const wavBytes = pcmAudioToWavBytes(pcmAudio);

    await ffmpeg.writeFile('video.mp4', videoBytes);
    await ffmpeg.writeFile('bgm.wav', wavBytes);

    onProgress({
      stage: 'muxing',
      percent: 93,
      message: 'H.264 비디오 + AAC-LC BGM 패키징 중...',
      engine: 'webcodecs-ffmpeg-audio',
    });

    const exitCode = await ffmpeg.exec([
      '-fflags',
      '+genpts',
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
      '-profile:a',
      'aac_low',
      '-ar',
      String(AUDIO_SAMPLE_RATE),
      '-ac',
      '2',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-shortest',
      'output.mp4',
    ]);

    if (exitCode !== 0) {
      throw new Error(`FFmpeg AAC 합성 실패 (exit code ${exitCode})`);
    }

    const outputData = await ffmpeg.readFile('output.mp4');
    const mp4Bytes =
      outputData instanceof Uint8Array
        ? new Uint8Array(outputData)
        : new TextEncoder().encode(outputData);

    if (mp4Bytes.byteLength < 1024 || !mp4HasAacTrack(mp4Bytes)) {
      throw new Error('합성된 MP4에서 AAC 오디오 트랙을 확인할 수 없습니다.');
    }

    return new Blob([mp4Bytes], { type: 'video/mp4' });
  } finally {
    ffmpeg.terminate();
  }
}

/**
 * High-speed WebCodecs H.264 video encoder (+ optional direct WebCodecs AAC fallback).
 */
async function encodeWithWebCodecs(
  segments: ClipSegment[],
  settings: TimelineSettings,
  exportSpec: ExportSpec,
  totalDuration: number,
  pcmAudio: RenderedPcmAudio | null,
  videoConfig: VideoEncoderConfig,
  includeDirectWebCodecsAudio: boolean,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<{ blob: Blob; audioChunkCount: number }> {
  const { width, height, fps } = exportSpec;
  const includeAudio = Boolean(pcmAudio && includeDirectWebCodecsAudio);
  const engine: ExportEngine =
    pcmAudio && !includeAudio ? 'webcodecs-ffmpeg-audio' : 'webcodecs';

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    ...(includeAudio && pcmAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: AUDIO_CHANNELS,
            sampleRate: pcmAudio.sampleRate,
          },
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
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
  if (includeAudio && pcmAudio) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        audioChunkCount++;
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        encodeError = err instanceof Error ? err : new Error(String(err));
      },
    });
    const aacConfig: AudioEncoderConfig & { aac?: { format: 'aac' | 'adts' } } = {
      codec: 'mp4a.40.2',
      numberOfChannels: AUDIO_CHANNELS,
      sampleRate: pcmAudio.sampleRate,
      bitrate: 128_000,
      aac: { format: 'aac' },
    };
    audioEncoder.configure(aacConfig);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
  }

  const videoStepper = new SequentialVideoStepper();

  try {
    // Direct WebCodecs audio encoding (fallback only if FFmpeg CDN is unavailable)
    if (includeAudio && audioEncoder && pcmAudio) {
      onProgress({
        stage: 'audio',
        percent: 6,
        message: 'AAC BGM 오디오 트랙 인코딩 중...',
        engine,
      });

      const chunkSize = 1024;
      const totalSamples = pcmAudio.length;

      for (let offset = 0; offset < totalSamples; offset += chunkSize) {
        if (signal?.aborted) throw new Error('CANCELLED');
        if (encodeError) throw encodeError;

        const frames = Math.min(chunkSize, totalSamples - offset);
        const planar = new Float32Array(frames * AUDIO_CHANNELS);
        planar.set(pcmAudio.left.subarray(offset, offset + frames), 0);
        planar.set(pcmAudio.right.subarray(offset, offset + frames), frames);

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: pcmAudio.sampleRate,
          numberOfFrames: frames,
          numberOfChannels: AUDIO_CHANNELS,
          timestamp: Math.round((offset / pcmAudio.sampleRate) * 1_000_000),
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

    // Render & encode frames at exact 24.000fps with sequential video playback capture
    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
    const maxVideoPct = pcmAudio && !includeAudio ? 84 : 94;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw new Error('CANCELLED');
      }
      if (encodeError) {
        throw encodeError;
      }

      const timeSec = frameIdx / fps;
      await videoStepper.advanceToFrame(segments, timeSec);

      renderTimelineFrame(ctx, segments, settings, timeSec);

      const frameStartUs = Math.round((frameIdx * 1_000_000) / fps);
      const frameNextUs = Math.round(((frameIdx + 1) * 1_000_000) / fps);
      const videoFrame = new VideoFrame(canvas, {
        timestamp: frameStartUs,
        duration: Math.max(1, frameNextUs - frameStartUs),
      });

      const keyFrame = frameIdx % (fps * 2) === 0;
      videoEncoder.encode(videoFrame, { keyFrame });
      videoFrame.close();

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
      percent: pcmAudio && !includeAudio ? 85 : 96,
      message:
        pcmAudio && !includeAudio
          ? 'H.264 비디오 스트림 완성, BGM AAC 합성 준비 중...'
          : '인스타그램 최적화 MP4 패키징 중...',
      engine,
    });

    await videoEncoder.flush();
    muxer.finalize();

    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      audioChunkCount,
    };
  } finally {
    videoStepper.pauseActive();
    if (videoEncoder.state !== 'closed') {
      try {
        videoEncoder.close();
      } catch {
        // Already closed
      }
    }
  }
}

/**
 * Full fallback MP4 encoder using @ffmpeg/ffmpeg (FFmpeg.wasm) for browsers without WebCodecs.
 */
async function encodeWithFFmpeg(
  segments: ClipSegment[],
  settings: TimelineSettings,
  exportSpec: ExportSpec,
  totalDuration: number,
  pcmAudio: RenderedPcmAudio | null,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<Blob> {
  onProgress({
    stage: 'preparing',
    percent: 4,
    message: 'FFmpeg.wasm 인코더 로딩 중...',
    engine: 'ffmpeg',
  });

  const ffmpeg = await loadFFmpegInstance();
  const videoStepper = new SequentialVideoStepper();

  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const { width, height, fps } = exportSpec;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
    }

    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error('CANCELLED');

      const timeSec = i / fps;
      await videoStepper.advanceToFrame(segments, timeSec);

      renderTimelineFrame(ctx, segments, settings, timeSec);

      const frameBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.9)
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

    videoStepper.pauseActive();

    const args: string[] = ['-framerate', String(fps), '-i', 'frame_%05d.jpg'];

    if (pcmAudio) {
      onProgress({
        stage: 'audio',
        percent: 58,
        message: 'BGM 오디오 트랙 변환 중...',
        engine: 'ffmpeg',
      });
      const wavBytes = pcmAudioToWavBytes(pcmAudio);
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
      settings.exportQuality === '720p' ? '24' : '22',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart'
    );

    if (pcmAudio) {
      args.push(
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-ar',
        String(AUDIO_SAMPLE_RATE),
        '-ac',
        '2',
        '-b:a',
        '128k',
        '-shortest'
      );
    } else {
      args.push('-an');
    }
    args.push('output.mp4');

    const exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0) {
      throw new Error(`FFmpeg MP4 인코딩 실패 (exit code ${exitCode})`);
    }

    const outputData = await ffmpeg.readFile('output.mp4');
    const mp4Bytes =
      outputData instanceof Uint8Array
        ? new Uint8Array(outputData)
        : new TextEncoder().encode(outputData);

    return new Blob([mp4Bytes], { type: 'video/mp4' });
  } finally {
    videoStepper.pauseActive();
    ffmpeg.terminate();
  }
}

/**
 * Main MP4 export entry point (720p lightweight default / 1080p HD, 24fps, sequential video capture):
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
  const exportSpec = getExportSpec(settings.aspectRatio, settings.exportQuality);
  exportSpec.fps = EXPORT_FPS;

  const webCodecs = await findSupportedWebCodecsConfig(exportSpec);

  onProgress({
    stage: 'preparing',
    percent: 2,
    message: `${exportSpec.label} (${exportSpec.width}×${exportSpec.height} · ${EXPORT_FPS}fps) 준비 중...`,
    engine: webCodecs ? 'webcodecs-ffmpeg-audio' : 'ffmpeg',
  });

  const pcmAudio = await renderTimelinePcmAudio(
    settings.bgmPreset,
    totalDuration,
    settings.bgmVolume,
    settings.customBgmBuffer,
    AUDIO_SAMPLE_RATE
  );

  if (signal?.aborted) {
    throw new Error('CANCELLED');
  }

  const wantsAudio = Boolean(pcmAudio);
  let blob: Blob;
  let finalEngine: ExportEngine;

  if (webCodecs) {
    try {
      const wcVideo = await encodeWithWebCodecs(
        segments,
        settings,
        exportSpec,
        totalDuration,
        pcmAudio,
        webCodecs.videoConfig,
        false,
        onProgress,
        signal
      );

      if (pcmAudio) {
        try {
          blob = await muxAudioWithFFmpeg(wcVideo.blob, pcmAudio, onProgress, signal);
          finalEngine = 'webcodecs-ffmpeg-audio';
        } catch (muxErr) {
          if (muxErr instanceof Error && muxErr.message === 'CANCELLED') throw muxErr;
          if (webCodecs.audioSupported) {
            console.warn('FFmpeg AAC mux failed, falling back to direct WebCodecs AAC:', muxErr);
            const wcDirect = await encodeWithWebCodecs(
              segments,
              settings,
              exportSpec,
              totalDuration,
              pcmAudio,
              webCodecs.videoConfig,
              true,
              onProgress,
              signal
            );
            if (wcDirect.audioChunkCount === 0) {
              throw new Error('BGM 오디오 트랙을 MP4에 합성하지 못했습니다. 네트워크 상태를 확인 후 다시 시도해 주세요.');
            }
            blob = wcDirect.blob;
            finalEngine = 'webcodecs';
          } else {
            throw muxErr;
          }
        }
      } else {
        blob = wcVideo.blob;
        finalEngine = 'webcodecs';
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') throw err;
      console.warn('WebCodecs path failed, falling back to full FFmpeg.wasm:', err);
      blob = await encodeWithFFmpeg(
        segments,
        settings,
        exportSpec,
        totalDuration,
        pcmAudio,
        onProgress,
        signal
      );
      finalEngine = 'ffmpeg';
    }
  } else {
    blob = await encodeWithFFmpeg(
      segments,
      settings,
      exportSpec,
      totalDuration,
      pcmAudio,
      onProgress,
      signal
    );
    finalEngine = 'ffmpeg';
  }

  onProgress({
    stage: 'done',
    percent: 100,
    message: wantsAudio
      ? 'H.264 + AAC-LC (BGM 포함) MP4 인코딩 완료!'
      : 'H.264 MP4 인코딩 완료!',
    engine: finalEngine,
  });

  return { blob, engine: finalEngine, hasAudioTrack: wantsAudio };
}
