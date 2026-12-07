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
import { getClipCrossfadeDuration, renderTimelineFrame } from './canvasRenderer';
import {
  loadImageElement,
  probeVideoElementPixels,
  seekVideo,
} from './mediaProcessor';

const EXPORT_FPS = 24;
const AUDIO_CHANNELS = 2;
const AUDIO_SAMPLE_RATE = 48000;

// Prioritize High / Main profiles (CABAC + 8x8 DCT = +20-30% sharper at the same bitrate)
// paired with `latencyMode: 'realtime'` so Apple VideoToolbox / Chrome encoders STILL emit
// zero B-frames (preventing Google Drive server-side processing hangs), plus VBR for transitions.
const H264_CODEC_CANDIDATES = [
  'avc1.640028', // High Profile Level 4.0 (CABAC + 8x8 DCT, 0 B-frames with realtime)
  'avc1.4d4028', // Main Profile Level 4.0 (CABAC, 0 B-frames with realtime)
  'avc1.42E028', // Constrained Baseline Level 4.0 (universal fallback)
  'avc1.420028', // Baseline Profile Level 4.0 (fallback)
  'avc1.42E01F', // Constrained Baseline Level 3.1 (720p24 fallback)
];

// Cache FFmpeg WASM core Blob URLs & persistent worker instance across exports
let cachedFFmpegCoreURL: string | null = null;
let cachedFFmpegWasmURL: string | null = null;
let sharedFFmpegPromise: Promise<import('@ffmpeg/ffmpeg').FFmpeg> | null = null;

async function findSupportedWebCodecsConfig(exportSpec: ExportSpec): Promise<{
  videoConfig: VideoEncoderConfig;
  audioSupported: boolean;
} | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }

  let matchedVideoConfig: VideoEncoderConfig | null = null;
  for (const codec of H264_CODEC_CANDIDATES) {
    const baseCandidate: VideoEncoderConfig = {
      codec,
      width: exportSpec.width,
      height: exportSpec.height,
      bitrate: exportSpec.bitrate,
      framerate: exportSpec.fps,
      latencyMode: 'realtime',
      avc: { format: 'avc' },
    };
    const vbrCandidate: VideoEncoderConfig = {
      ...baseCandidate,
      bitrateMode: 'variable',
    };

    for (const candidate of [vbrCandidate, baseCandidate]) {
      try {
        const support = await VideoEncoder.isConfigSupported(candidate);
        if (support.supported) {
          matchedVideoConfig = candidate;
          break;
        }
      } catch {
        // Try next candidate
      }
    }
    if (matchedVideoConfig) break;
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

/** Get or pre-warm the shared persistent FFmpeg.wasm instance in the background */
function getSharedFFmpegInstance(): Promise<import('@ffmpeg/ffmpeg').FFmpeg> {
  if (!sharedFFmpegPromise) {
    sharedFFmpegPromise = loadFFmpegInstance().catch((err) => {
      sharedFFmpegPromise = null;
      throw err;
    });
  }
  return sharedFFmpegPromise;
}

function resetSharedFFmpegInstance(instance?: import('@ffmpeg/ffmpeg').FFmpeg): void {
  sharedFFmpegPromise = null;
  if (instance) {
    try {
      instance.terminate();
    } catch {
      // Ignore
    }
  }
}

/** Wait for WebKit/browser to present the next decoded video frame (rvfc or rAF) */
function waitForNextVideoFrame(vid: HTMLVideoElement, timeoutMs = 450): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (gotFrame: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(gotFrame);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);

    const anyVid = vid as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof anyVid.requestVideoFrameCallback === 'function') {
      try {
        anyVid.requestVideoFrameCallback(() => finish(true));
        return;
      } catch {
        // Fallback to rAF below
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => finish(true));
    } else {
      setTimeout(() => finish(true), 24);
    }
  });
}

/**
 * Universal fallback frame-slice decoder using FFmpeg.wasm:
 * Only triggered when a browser (e.g., iOS/macOS Safari on 10-bit HDR / HEVC / occluded WebKit)
 * returns blank or pure-black pixels from ctx.drawImage(video).
 * Decodes ONLY the active clip's slice (`clipStartTime` -> `+seg.duration`) at 24fps into compact
 * JPEG Blobs (~3MB per 3s clip) so mobile Safari never runs out of GPU texture memory.
 */
async function decodeVideoSliceFramesWithFFmpeg(
  seg: ClipSegment,
  exportSpec: ExportSpec,
  onStatus?: (message: string) => void,
  signal?: AbortSignal
): Promise<Blob[]> {
  if (!seg.clip.objectUrl) return [];
  onStatus?.(`Safari 호환 모드: 동영상 프레임 안전 디코딩 중 (${seg.clip.filename})...`);

  const resp = await fetch(seg.clip.objectUrl, { signal });
  if (!resp.ok) return [];
  const inputBytes = new Uint8Array(await resp.arrayBuffer());
  if (signal?.aborted) throw new Error('CANCELLED');

  const ffmpeg = await loadFFmpegInstance();
  try {
    const extMatch = seg.clip.filename.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'mp4';
    const inputName = `slice_in.${ext}`;
    await ffmpeg.writeFile(inputName, inputBytes);

    const startOffset = Math.max(0, seg.clip.clipStartTime ?? 0);
    const sliceDur = Math.max(0.2, seg.duration + 0.15);

    const args: string[] = [];
    if (startOffset > 0.05) {
      args.push('-ss', startOffset.toFixed(3));
    }
    args.push(
      '-i',
      inputName,
      '-t',
      sliceDur.toFixed(3),
      '-vf',
      `fps=${exportSpec.fps},scale=${exportSpec.width}:${exportSpec.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${exportSpec.width}:${exportSpec.height},format=yuvj420p`,
      '-q:v',
      '2',
      '-an',
      'sf_%04d.jpg'
    );

    const exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0) {
      return [];
    }

    const expectedMax = Math.ceil(sliceDur * exportSpec.fps) + 4;
    const frameBlobs: Blob[] = [];
    for (let idx = 1; idx <= expectedMax; idx++) {
      if (signal?.aborted) throw new Error('CANCELLED');
      const name = `sf_${String(idx).padStart(4, '0')}.jpg`;
      try {
        const data = await ffmpeg.readFile(name);
        const bytes =
          data instanceof Uint8Array
            ? new Uint8Array(data)
            : new TextEncoder().encode(data);
        if (bytes.byteLength > 256) {
          frameBlobs.push(new Blob([bytes], { type: 'image/jpeg' }));
        }
      } catch {
        break;
      }
    }
    return frameBlobs;
  } finally {
    ffmpeg.terminate();
  }
}

/**
 * Deterministic, Safari-proof video frame capturer for MP4 export:
 * - Keeps `<video>` strictly PAUSED and steps deterministically to each exact `1/24s` frame
 *   timestamp (`startOffset + localTime`). Because the video never free-runs in real time,
 *   it can NEVER drift ahead, fast-forward, or rewind/repeat 0.5s loops regardless of device speed!
 * - Verifies actual painted pixels ONCE on clip entry (+ frame 1) instead of stalling the GPU
 *   with `getImageData` on every single frame — eliminating encoding lag while still catching
 *   Safari/WebKit black-screen or HDR/HEVC drawImage failures immediately and seamlessly falling
 *   back to `FFmpeg.wasm` 24fps slice decoding.
 * - Snapshots the final frame of a video clip ONCE right before leaving it so crossfades into
 *   the next cut stay silky smooth with zero flicker.
 */
class UniversalVideoFrameStepper {
  readonly mediaOverrideMap = new Map<string, CanvasImageSource>();

  private activeClipId: string | null = null;
  private activeVideo: HTMLVideoElement | null = null;
  private activeClipFrameIndex = 0;
  private activeNativeVerified = false;

  // Crossfade last-frame snapshot (captured ONCE when leaving a video segment)
  private prevClipId: string | null = null;
  private prevSnapshotCanvas: HTMLCanvasElement | null = null;

  // On-demand FFmpeg slice-decoded JPEG Blobs (used ONLY if native drawImage(video) outputs black/blank)
  private ffmpegSliceClipId: string | null = null;
  private ffmpegSliceBlobs: Blob[] = [];
  private currentSliceImgUrl: string | null = null;
  private lastSliceImg: HTMLImageElement | null = null;

  private readonly exportSpec: ExportSpec;
  private readonly onStatus?: (message: string) => void;
  private readonly signal?: AbortSignal;

  constructor(exportSpec: ExportSpec, onStatus?: (message: string) => void, signal?: AbortSignal) {
    this.exportSpec = exportSpec;
    this.onStatus = onStatus;
    this.signal = signal;
  }

  private capturePrevCrossfadeSnapshot(source: HTMLVideoElement | HTMLImageElement | null): void {
    if (!source || !this.activeClipId) return;
    const w = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
    const h = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
    if (w === 0 || h === 0) return;

    if (!this.prevSnapshotCanvas) {
      this.prevSnapshotCanvas = document.createElement('canvas');
    }
    // Preserve full cover-crop resolution on both axes so drawCoverMedia never upscales blurry pixels
    const coverScale = Math.max(this.exportSpec.width / w, this.exportSpec.height / h);
    const scale = Math.min(1, coverScale);
    const cw = Math.max(2, Math.round(w * scale));
    const ch = Math.max(2, Math.round(h * scale));
    this.prevSnapshotCanvas.width = cw;
    this.prevSnapshotCanvas.height = ch;
    const pCtx = this.prevSnapshotCanvas.getContext('2d');
    if (!pCtx) return;

    try {
      pCtx.imageSmoothingEnabled = true;
      pCtx.imageSmoothingQuality = 'high';
      pCtx.drawImage(source, 0, 0, cw, ch);
      if (this.prevClipId && this.prevClipId !== this.activeClipId) {
        this.mediaOverrideMap.delete(this.prevClipId);
      }
      this.prevClipId = this.activeClipId;
      this.mediaOverrideMap.set(this.prevClipId, this.prevSnapshotCanvas);
    } catch {
      // Ignore snapshot error
    }
  }

  private releaseSliceImageUrl(): void {
    if (this.currentSliceImgUrl) {
      URL.revokeObjectURL(this.currentSliceImgUrl);
      this.currentSliceImgUrl = null;
    }
    this.lastSliceImg = null;
  }

  private async activateFfmpegSliceFallback(seg: ClipSegment): Promise<boolean> {
    if (this.ffmpegSliceClipId === seg.clip.id && this.ffmpegSliceBlobs.length > 0) {
      return true;
    }
    if (this.activeVideo && !this.activeVideo.paused) {
      try {
        this.activeVideo.pause();
      } catch {
        // Ignore
      }
    }

    try {
      const blobs = await decodeVideoSliceFramesWithFFmpeg(
        seg,
        this.exportSpec,
        this.onStatus,
        this.signal
      );
      if (blobs.length > 0) {
        this.ffmpegSliceClipId = seg.clip.id;
        this.ffmpegSliceBlobs = blobs;
        return true;
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') throw err;
      console.warn('FFmpeg slice decode fallback failed:', err);
    }
    return false;
  }

  private async applyFfmpegSliceFrame(seg: ClipSegment, localTime: number): Promise<void> {
    if (this.ffmpegSliceBlobs.length === 0) return;
    const frameIdx = Math.max(
      0,
      Math.min(
        this.ffmpegSliceBlobs.length - 1,
        Math.floor(Math.max(0, localTime) * this.exportSpec.fps)
      )
    );
    const blob = this.ffmpegSliceBlobs[frameIdx];
    const nextUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImageElement(nextUrl, 0);
      this.releaseSliceImageUrl();
      this.currentSliceImgUrl = nextUrl;
      this.lastSliceImg = img;
      this.mediaOverrideMap.set(seg.clip.id, img);
    } catch {
      URL.revokeObjectURL(nextUrl);
    }
  }

  /**
   * Verify on clip entry that paused native `ctx.drawImage(video)` paints real pixels.
   * Wakes WebKit hardware decoder briefly if uninitialized, then ALWAYS pauses back at `startOffset`.
   */
  private async verifyNativeVideoPaints(
    vid: HTMLVideoElement,
    startOffset: number,
    maxPlayable: number
  ): Promise<boolean> {
    let probe = probeVideoElementPixels(vid);
    if (probe.hasVisiblePixels) return true;

    // Attempt 1: briefly wake Safari WebKit hardware decoder, then pause immediately and seek back to exact startOffset
    try {
      vid.muted = true;
      vid.playsInline = true;
      await vid.play();
      await waitForNextVideoFrame(vid, 550);
      vid.pause();
      await seekVideo(vid, startOffset, 900);
      probe = probeVideoElementPixels(vid);
      if (probe.hasVisiblePixels) {
        return true;
      }
    } catch {
      try {
        vid.pause();
      } catch {
        // Ignore
      }
    }

    // Attempt 2: if alpha was drawn but RGB was pitch-black, probe +0.35s to rule out a genuine black fade-in
    if (probe.hasAlpha && maxPlayable > startOffset + 0.35) {
      await seekVideo(vid, Math.min(maxPlayable, startOffset + 0.35), 900);
      const laterProbe = probeVideoElementPixels(vid);
      await seekVideo(vid, startOffset, 900);
      if (laterProbe.hasVisiblePixels) {
        return true;
      }
    }

    return false;
  }

  async advanceToFrame(segments: ClipSegment[], timeSec: number): Promise<void> {
    // Locate active video segment (if any) at `timeSec` AND look ahead 1.2s to preload upcoming video clips
    let activeSeg: ClipSegment | null = null;
    for (const seg of segments) {
      if (seg.clip.kind === 'video' && seg.clip.element instanceof HTMLVideoElement) {
        if (timeSec >= seg.startTime - 0.005 && timeSec < seg.endTime + 0.02) {
          activeSeg = seg;
        } else if (seg.startTime > timeSec && seg.startTime - timeSec <= 1.2) {
          if (seg.clip.element.preload !== 'auto') {
            seg.clip.element.preload = 'auto';
          }
        }
      }
    }

    // Left previous video segment -> snapshot its final frame ONCE for crossfade, then clean up
    if (this.activeClipId && (!activeSeg || activeSeg.clip.id !== this.activeClipId)) {
      this.capturePrevCrossfadeSnapshot(this.lastSliceImg ?? this.activeVideo);
      this.pauseActive(false);
    }

    if (!activeSeg || !(activeSeg.clip.element instanceof HTMLVideoElement)) {
      return;
    }

    const vid = activeSeg.clip.element;
    const startOffset = activeSeg.clip.clipStartTime ?? 0;
    const localTime = Math.max(0, timeSec - activeSeg.startTime);
    const maxPlayable = Math.max((vid.duration || 0.1) - 0.04, 0);
    const targetT = Math.min(startOffset + localTime, maxPlayable);

    // Free previous crossfade snapshot GPU canvas as soon as crossfade window ends
    if (localTime > 0.45 && this.prevClipId && this.prevSnapshotCanvas && this.prevSnapshotCanvas.width > 0) {
      this.mediaOverrideMap.delete(this.prevClipId);
      this.prevSnapshotCanvas.width = 0;
      this.prevSnapshotCanvas.height = 0;
      this.prevClipId = null;
    }

    // Already using FFmpeg slice fallback for this clip -> serve crisp monotonic 24fps frame directly
    if (this.ffmpegSliceClipId === activeSeg.clip.id && this.ffmpegSliceBlobs.length > 0) {
      await this.applyFfmpegSliceFrame(activeSeg, localTime);
      return;
    }

    // Entering a new video segment
    if (this.activeClipId !== activeSeg.clip.id) {
      this.activeClipId = activeSeg.clip.id;
      this.activeVideo = vid;
      this.activeClipFrameIndex = 0;
      this.activeNativeVerified = false;

      // Always keep video strictly PAUSED so its internal clock NEVER drifts or repeats
      if (!vid.paused) {
        try {
          vid.pause();
        } catch {
          // Ignore
        }
      }
      vid.muted = true;
      vid.defaultMuted = true;
      vid.playsInline = true;
      if (vid.preload !== 'auto') {
        vid.preload = 'auto';
      }

      await seekVideo(vid, targetT, 1200);

      // Verify native drawImage(video) paints visible pixels (catches Safari blackouts immediately!)
      const nativeOk = await this.verifyNativeVideoPaints(vid, startOffset, maxPlayable);
      if (!nativeOk) {
        const sliced = await this.activateFfmpegSliceFallback(activeSeg);
        if (sliced) {
          await this.applyFfmpegSliceFrame(activeSeg, localTime);
          return;
        }
      }

      // Ensure video stays strictly paused at frame 0; draw directly from `vid` (no extra copy!)
      if (!vid.paused) {
        try {
          vid.pause();
        } catch {
          // Ignore
        }
      }
      this.mediaOverrideMap.delete(activeSeg.clip.id);
      return;
    }

    // Subsequent frames inside active video segment -> deterministic forward seek on paused <video>
    this.activeClipFrameIndex++;
    if (!vid.paused) {
      try {
        vid.pause();
      } catch {
        // Ignore
      }
    }
    await seekVideo(vid, targetT, 700);

    // Double-check pixels ONCE on frame 1 (confirms paused seeking updates Safari's canvas texture cleanly)
    if (!this.activeNativeVerified && this.activeClipFrameIndex === 1) {
      const probe = probeVideoElementPixels(vid);
      if (probe.hasVisiblePixels || (probe.hasAlpha && probe.maxRgb > 0)) {
        this.activeNativeVerified = true;
      } else {
        // Paused seek produced blank/black on Safari -> switch seamlessly to FFmpeg 24fps slice decode!
        const sliced = await this.activateFfmpegSliceFallback(activeSeg);
        if (sliced) {
          await this.applyFfmpegSliceFrame(activeSeg, localTime);
          return;
        }
      }
    }
  }

  pauseActive(clearAll = true): void {
    if (this.activeVideo && !this.activeVideo.paused) {
      try {
        this.activeVideo.pause();
      } catch {
        // Ignore pause error
      }
    }
    if (this.activeClipId && this.activeClipId !== this.prevClipId) {
      this.mediaOverrideMap.delete(this.activeClipId);
    }
    this.releaseSliceImageUrl();
    this.ffmpegSliceClipId = null;
    this.ffmpegSliceBlobs = [];
    this.activeClipId = null;
    this.activeVideo = null;
    this.activeClipFrameIndex = 0;
    this.activeNativeVerified = false;

    if (clearAll) {
      this.mediaOverrideMap.clear();
      this.prevClipId = null;
      if (this.prevSnapshotCanvas) {
        this.prevSnapshotCanvas.width = 0;
        this.prevSnapshotCanvas.height = 0;
      }
    }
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

  const ffmpeg = await getSharedFFmpegInstance();
  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const videoBytes = new Uint8Array(await videoOnlyMp4.arrayBuffer());
    const wavBytes = pcmAudioToWavBytes(pcmAudio);

    await Promise.all([
      ffmpeg.writeFile('video.mp4', videoBytes),
      ffmpeg.writeFile('bgm.wav', wavBytes),
    ]);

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
      resetSharedFFmpegInstance(ffmpeg);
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
  } catch (err) {
    if (err instanceof Error && err.message === 'CANCELLED') {
      resetSharedFFmpegInstance(ffmpeg);
    }
    throw err;
  } finally {
    // Clean up temporary MEMFS files while keeping WASM worker warm for future exports
    await Promise.all([
      ffmpeg.deleteFile('video.mp4').catch(() => {}),
      ffmpeg.deleteFile('bgm.wav').catch(() => {}),
      ffmpeg.deleteFile('output.mp4').catch(() => {}),
    ]);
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
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
  }

  let lastProgressPct = 10;
  const videoStepper = new UniversalVideoFrameStepper(
    exportSpec,
    (msg) => {
      onProgress({
        stage: 'encoding',
        percent: lastProgressPct,
        message: msg,
        engine,
      });
    },
    signal
  );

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

    // Render & encode frames at exact 24.000fps with Safari-safe video frame capture
    // VBV-Aware Scene-Synced Keyframes:
    //  1) NO duplicate pre-crossfade keyframe at `localTime = 0` (at `localTime = 0`, `blend = 0` is
    //     still 100% the previous clip — firing an I-frame there drains the hardware VBV buffer right
    //     as the crossfade starts, causing transition macroblocking).
    //  2) ONE crisp keyframe on the very first frame immediately after the crossfade settles, locking
    //     in full detail on the new photo or video clip.
    //  3) 2.0s periodic GOP refresh on longer clips, suppressed within 0.65s of the next cut boundary
    //     so the encoder's VBV bit reservoir is always 100% full entering the next crossfade.
    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));
    const maxVideoPct = pcmAudio && !includeAudio ? 84 : 94;
    let lastSegmentId: string | null = null;
    let postCrossfadeKeyed = true;
    let lastKeyFrameIdx = -1;

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw new Error('CANCELLED');
      }
      if (encodeError) {
        throw encodeError;
      }

      const timeSec = frameIdx / fps;
      await videoStepper.advanceToFrame(segments, timeSec);

      const activeSeg = renderTimelineFrame(
        ctx,
        segments,
        settings,
        timeSec,
        videoStepper.mediaOverrideMap
      );

      let isHardCutBoundary = false;
      const isNewSegment = activeSeg !== null && activeSeg.clip.id !== lastSegmentId;
      if (isNewSegment && activeSeg) {
        lastSegmentId = activeSeg.clip.id;
        if (activeSeg.index === 0) {
          postCrossfadeKeyed = true;
        } else {
          const crossfadeSec = getClipCrossfadeDuration(activeSeg, settings.transitionStyle);
          if (crossfadeSec <= 0.001) {
            postCrossfadeKeyed = true;
            isHardCutBoundary = true;
          } else {
            postCrossfadeKeyed = false;
          }
        }
      }

      let isPostCrossfadeSettle = false;
      if (!postCrossfadeKeyed && activeSeg && activeSeg.index > 0) {
        const localTime = Math.max(0, timeSec - activeSeg.startTime);
        const crossfadeSec = getClipCrossfadeDuration(activeSeg, settings.transitionStyle);
        if (localTime >= crossfadeSec) {
          postCrossfadeKeyed = true;
          isPostCrossfadeSettle = true;
        }
      }

      const maxGopFrames = fps * 2;
      const timeUntilSegEnd = activeSeg ? activeSeg.endTime - timeSec : Infinity;
      const isNearNextTransition =
        activeSeg !== null &&
        activeSeg.index < segments.length - 1 &&
        timeUntilSegEnd < 0.65;
      const isPeriodicRefresh =
        postCrossfadeKeyed &&
        !isNearNextTransition &&
        (lastKeyFrameIdx < 0 || frameIdx - lastKeyFrameIdx >= maxGopFrames);

      const keyFrame =
        frameIdx === 0 ||
        isHardCutBoundary ||
        isPostCrossfadeSettle ||
        isPeriodicRefresh;
      if (keyFrame) {
        lastKeyFrameIdx = frameIdx;
      }

      const frameStartUs = Math.round((frameIdx * 1_000_000) / fps);
      const frameNextUs = Math.round(((frameIdx + 1) * 1_000_000) / fps);
      const videoFrame = new VideoFrame(canvas, {
        timestamp: frameStartUs,
        duration: Math.max(1, frameNextUs - frameStartUs),
      });

      videoEncoder.encode(videoFrame, { keyFrame });
      videoFrame.close();

      while (videoEncoder.encodeQueueSize > 12) {
        await new Promise((r) => setTimeout(r, 2));
      }

      if (frameIdx % 8 === 0 || frameIdx === totalFrames - 1) {
        const pct = 10 + Math.round(((frameIdx + 1) / totalFrames) * (maxVideoPct - 10));
        lastProgressPct = pct;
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
    canvas.width = 0;
    canvas.height = 0;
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
  let lastProgressPct = 10;
  const videoStepper = new UniversalVideoFrameStepper(
    exportSpec,
    (msg) => {
      onProgress({
        stage: 'encoding',
        percent: lastProgressPct,
        message: msg,
        engine: 'ffmpeg',
      });
    },
    signal
  );

  let exportCanvas: HTMLCanvasElement | null = null;
  try {
    if (signal?.aborted) throw new Error('CANCELLED');

    const { width, height, fps } = exportSpec;
    exportCanvas = document.createElement('canvas');
    exportCanvas.width = width;
    exportCanvas.height = height;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D 캔버스 컨텍스트를 생성할 수 없습니다.');
    }

    const totalFrames = Math.max(1, Math.ceil(totalDuration * fps));

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error('CANCELLED');

      const timeSec = i / fps;
      await videoStepper.advanceToFrame(segments, timeSec);

      renderTimelineFrame(ctx, segments, settings, timeSec, videoStepper.mediaOverrideMap);

      const frameBlob = await new Promise<Blob | null>((resolve) =>
        exportCanvas?.toBlob(resolve, 'image/jpeg', 0.94)
      );
      if (!frameBlob) throw new Error('프레임 캡처에 실패했습니다.');
      const frameBytes = new Uint8Array(await frameBlob.arrayBuffer());
      const name = `frame_${String(i).padStart(5, '0')}.jpg`;
      await ffmpeg.writeFile(name, frameBytes);

      if (i % 5 === 0 || i === totalFrames - 1) {
        const pct = 10 + Math.round(((i + 1) / totalFrames) * 45);
        lastProgressPct = pct;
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
      '-profile:v',
      'high',
      '-level:v',
      '4.0',
      '-preset',
      'veryfast',
      '-crf',
      settings.exportQuality === '720p' ? '20' : '18',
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
    if (exportCanvas) {
      exportCanvas.width = 0;
      exportCanvas.height = 0;
    }
    ffmpeg.terminate();
  }
}

/**
 * Main MP4 export entry point (720p lightweight default / 1080p HD, 24fps, deterministic paused video stepping):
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
    // Pre-warm FFmpeg.wasm in parallel WHILE WebCodecs encodes video frames so AAC audio muxing is instant!
    if (pcmAudio) {
      getSharedFFmpegInstance().catch(() => {});
    }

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
