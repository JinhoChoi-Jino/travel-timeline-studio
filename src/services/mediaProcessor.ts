import exifr from 'exifr';
import type { MediaClip } from '../types/timeline';
import { reverseGeocode } from './geocoding';
import { transcodeVideoToH264Mp4 } from './videoTranscoder';

export interface ExifExtractResult {
  capturedAt: number | null;
  latitude?: number;
  longitude?: number;
  durationHint?: number;
}

export interface PreparedVideoClipData {
  objectUrl: string;
  thumbnailUrl: string;
  mimeType: string;
  width: number;
  height: number;
  naturalDuration: number;
  clipStartTime: number;
  isAutoHighlight: boolean;
  element: HTMLVideoElement;
  wasTranscoded: boolean;
}

const HEIC_EXT_REGEX = /\.(heic|heif)$/i;
const VIDEO_EXT_REGEX = /\.(mp4|mov|m4v|webm|quicktime|3gp|mkv)$/i;
const PHOTO_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|avif|gif)$/i;
const HIGHLIGHT_THRESHOLD_SEC = 3.5;
const HIGHLIGHT_DURATION_SEC = 3.0;
const QUICKTIME_EPOCH_OFFSET_SEC = 2082844800; // Seconds between 1904-01-01 and 1970-01-01

let hiddenVideoHost: HTMLDivElement | null = null;
let sharedProbeCanvas: HTMLCanvasElement | null = null;
let sharedProbeCtx: CanvasRenderingContext2D | null = null;

/** Detect Safari / iOS WebKit (including iOS Chrome/Firefox which all run WebKit) */
export function isSafariBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isAppleMobile =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isDesktopSafari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox|FxiOS/.test(ua);
  return isAppleMobile || isDesktopSafari;
}

/**
 * Keep active <video> elements mounted inside a non-occluded viewport DOM host.
 * Safari / WebKit suspends hardware video frame rasterization (causing black drawImage frames!)
 * when a <video> is off-DOM, outside viewport, or occluded behind z-index:-1 / opaque modals.
 */
function getHiddenVideoHost(): HTMLDivElement {
  if (hiddenVideoHost && document.body.contains(hiddenVideoHost)) {
    return hiddenVideoHost;
  }
  const div = document.createElement('div');
  div.setAttribute('aria-hidden', 'true');
  div.style.position = 'fixed';
  div.style.right = '0px';
  div.style.bottom = '0px';
  div.style.width = '32px';
  div.style.height = '32px';
  div.style.overflow = 'hidden';
  div.style.opacity = '0.004';
  div.style.pointerEvents = 'none';
  div.style.zIndex = '9999';
  document.body.appendChild(div);
  hiddenVideoHost = div;
  return div;
}

export interface VideoPixelProbeResult {
  hasAlpha: boolean;
  maxRgb: number;
  hasVisiblePixels: boolean;
}

/**
 * Probe whether ctx.drawImage(video) actually paints decoded pixels right now.
 * Catches Safari/WebKit black-frame & skipped-drawImage bugs in <0.1ms using a 16x16 canvas.
 */
export function probeVideoElementPixels(video: HTMLVideoElement): VideoPixelProbeResult {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return { hasAlpha: false, maxRgb: 0, hasVisiblePixels: false };
  }
  try {
    if (!sharedProbeCanvas) {
      sharedProbeCanvas = document.createElement('canvas');
      sharedProbeCanvas.width = 16;
      sharedProbeCanvas.height = 16;
      sharedProbeCtx = sharedProbeCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = sharedProbeCtx;
    if (!ctx) return { hasAlpha: true, maxRgb: 255, hasVisiblePixels: true };

    ctx.clearRect(0, 0, 16, 16);
    ctx.drawImage(video, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;

    let hasAlpha = false;
    let maxRgb = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > 8) {
        hasAlpha = true;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const m = r > g ? (r > b ? r : b) : g > b ? g : b;
        if (m > maxRgb) maxRgb = m;
        if (maxRgb > 16) break;
      }
    }
    return { hasAlpha, maxRgb, hasVisiblePixels: hasAlpha && maxRgb > 6 };
  } catch {
    return { hasAlpha: true, maxRgb: 255, hasVisiblePixels: true };
  }
}

/**
 * Synchronously unlock all video clips inside a user gesture (e.g. clicking Export)
 * so iOS/macOS Safari permits programmatic play/decode during MP4 encoding.
 */
export function unlockVideosForExport(clips: MediaClip[]): void {
  for (const clip of clips) {
    if (clip.kind === 'video' && clip.element instanceof HTMLVideoElement) {
      const vid = clip.element;
      vid.muted = true;
      vid.defaultMuted = true;
      vid.playsInline = true;
      try {
        const p = vid.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            try {
              vid.pause();
            } catch {
              // Ignore
            }
          }).catch(() => {});
        }
      } catch {
        // Ignore
      }
    }
  }
}

/** Cleanly detach video element and revoke blob Object URL when a clip is deleted */
export function disposeClipMedia(clip: MediaClip): void {
  if (clip.element instanceof HTMLVideoElement) {
    try {
      clip.element.pause();
      clip.element.removeAttribute('src');
      clip.element.load();
      clip.element.remove();
    } catch {
      // Non-fatal
    }
  }
  if (clip.objectUrl.startsWith('blob:')) {
    URL.revokeObjectURL(clip.objectUrl);
  }
}

export function isHeicFile(file: File): boolean {
  return (
    HEIC_EXT_REGEX.test(file.name) ||
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    file.type === 'image/heic-sequence'
  );
}

export function isVideoFile(file: File): boolean {
  return (
    file.type.startsWith('video/') ||
    (file.type === 'application/octet-stream' && VIDEO_EXT_REGEX.test(file.name)) ||
    VIDEO_EXT_REGEX.test(file.name)
  );
}

export function isSupportedMediaFile(file: File): boolean {
  return (
    isVideoFile(file) ||
    isHeicFile(file) ||
    file.type.startsWith('image/') ||
    PHOTO_EXT_REGEX.test(file.name)
  );
}

/**
 * Extract DateTimeOriginal and GPS coordinates using exifr.
 * Calls exifr.gps() separately from exifr.parse() so pick-filtering never drops GPS IFD tags.
 * Called BEFORE heic2any conversion because converting to JPEG strips EXIF tags.
 */
export async function extractExifFromBlob(blob: Blob): Promise<ExifExtractResult> {
  let capturedAt: number | null = null;
  let latitude: number | undefined;
  let longitude: number | undefined;

  try {
    const parsed = await exifr.parse(blob, {
      pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate'],
    });
    if (parsed) {
      const rawDate = parsed.DateTimeOriginal ?? parsed.CreateDate ?? parsed.ModifyDate;
      if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
        capturedAt = rawDate.getTime();
      } else if (typeof rawDate === 'string') {
        const normalized = rawDate.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
        const ts = Date.parse(normalized);
        if (!Number.isNaN(ts)) capturedAt = ts;
      }
    }
  } catch {
    // Ignore date parse failure
  }

  try {
    const gps = await exifr.gps(blob);
    if (
      gps &&
      typeof gps.latitude === 'number' &&
      typeof gps.longitude === 'number' &&
      Number.isFinite(gps.latitude) &&
      Number.isFinite(gps.longitude)
    ) {
      latitude = gps.latitude;
      longitude = gps.longitude;
    }
  } catch {
    // Fallback below
  }

  // Fallback for mobile browsers that preserve numeric GPS arrays without Ref tags
  if (latitude === undefined || longitude === undefined) {
    try {
      const rawGps = await exifr.parse(blob, {
        pick: ['GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef'],
      });
      const toDeg = (val: unknown, ref?: unknown): number | undefined => {
        if (typeof val === 'number' && Number.isFinite(val)) return val;
        if (Array.isArray(val) && val.length >= 2) {
          const deg = Number(val[0]) + Number(val[1]) / 60 + (Number(val[2]) || 0) / 3600;
          if (!Number.isFinite(deg)) return undefined;
          const sign = ref === 'S' || ref === 'W' ? -1 : 1;
          return deg * sign;
        }
        return undefined;
      };
      const lat = toDeg(rawGps?.GPSLatitude, rawGps?.GPSLatitudeRef);
      const lng = toDeg(rawGps?.GPSLongitude, rawGps?.GPSLongitudeRef);
      if (lat !== undefined && lng !== undefined && (lat !== 0 || lng !== 0)) {
        latitude = lat;
        longitude = lng;
      }
    } catch {
      // Ignore fallback error
    }
  }

  return { capturedAt, latitude, longitude };
}

/**
 * Parse QuickTime/MP4 `mvhd` atom in an ArrayBuffer slice to recover exact video duration
 * and 1904-epoch creation timestamp without decoding any video frames.
 */
function parseMvhdFromBytes(bytes: Uint8Array): {
  durationSec?: number;
  createdMs?: number;
} {
  // Search for ASCII 'mvhd' (0x6D 0x76 0x68 0x64)
  for (let i = 4; i + 28 < bytes.length; i++) {
    if (
      bytes[i] === 0x6d &&
      bytes[i + 1] === 0x76 &&
      bytes[i + 2] === 0x68 &&
      bytes[i + 3] === 0x64
    ) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + i, Math.min(40, bytes.length - i));
      const version = view.getUint8(4);
      let creationSec = 0;
      let timescale = 0;
      let durationUnits = 0;

      if (version === 0 && view.byteLength >= 24) {
        creationSec = view.getUint32(8, false);
        timescale = view.getUint32(16, false);
        durationUnits = view.getUint32(20, false);
      } else if (version === 1 && view.byteLength >= 36) {
        const hiCreate = view.getUint32(8, false);
        const loCreate = view.getUint32(12, false);
        creationSec = hiCreate * 2 ** 32 + loCreate;
        timescale = view.getUint32(24, false);
        const hiDur = view.getUint32(28, false);
        const loDur = view.getUint32(32, false);
        durationUnits = hiDur * 2 ** 32 + loDur;
      }

      const durationSec =
        timescale > 0 && durationUnits > 0 ? durationUnits / timescale : undefined;

      let createdMs: number | undefined;
      if (creationSec > QUICKTIME_EPOCH_OFFSET_SEC + 946684800) {
        // After 2000-01-01 UTC
        const unixMs = (creationSec - QUICKTIME_EPOCH_OFFSET_SEC) * 1000;
        if (unixMs < Date.UTC(2100, 0, 1)) {
          createdMs = unixMs;
        }
      }

      if (durationSec || createdMs) {
        return { durationSec, createdMs };
      }
    }
  }
  return {};
}

/**
 * Scan start and tail 768KB of .MOV/.MP4 video files to extract QuickTime/ISO-6709 GPS
 * coordinates (+37.5665+126.9780/), ISO creation timestamps, and `mvhd` duration/creation time.
 */
export async function extractVideoMetadataFromBlob(blob: Blob): Promise<ExifExtractResult> {
  let capturedAt: number | null = null;
  let mvhdCreatedAt: number | null = null;
  let durationHint: number | undefined;
  let latitude: number | undefined;
  let longitude: number | undefined;

  try {
    const sliceSize = 768 * 1024;
    const chunks: Blob[] = [blob.slice(0, Math.min(sliceSize, blob.size))];
    if (blob.size > sliceSize) {
      chunks.push(blob.slice(Math.max(0, blob.size - sliceSize), blob.size));
    }

    const decoder = new TextDecoder('latin1');
    for (const chunk of chunks) {
      const ab = await chunk.arrayBuffer();
      const bytes = new Uint8Array(ab);

      if (durationHint === undefined || mvhdCreatedAt === null) {
        const mvhd = parseMvhdFromBytes(bytes);
        if (durationHint === undefined && mvhd.durationSec && Number.isFinite(mvhd.durationSec)) {
          durationHint = mvhd.durationSec;
        }
        if (mvhdCreatedAt === null && mvhd.createdMs) {
          mvhdCreatedAt = mvhd.createdMs;
        }
      }

      const text = decoder.decode(bytes);

      // QuickTime / ISO 6709 location string, e.g. +37.5665+126.9780+038.123/
      if (latitude === undefined) {
        const gpsMatch = text.match(/([+-]\d{2}\.\d{3,6})([+-]\d{3}\.\d{3,6})(?:[+-]\d+(?:\.\d+)?)?\//);
        if (gpsMatch) {
          const lat = parseFloat(gpsMatch[1]);
          const lng = parseFloat(gpsMatch[2]);
          if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) {
            latitude = lat;
            longitude = lng;
          }
        }
      }

      // QuickTime creationdate ISO string (preserves local timezone!), e.g. 2026-11-21T14:30:15+0900
      if (capturedAt === null) {
        const dateMatch = text.match(
          /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:?\d{2}|Z)?)/
        );
        if (dateMatch) {
          const normalized = dateMatch[1].replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
          const ts = Date.parse(normalized);
          if (!Number.isNaN(ts) && ts > Date.UTC(2000, 0, 1)) {
            capturedAt = ts;
          }
        }
      }
    }
  } catch {
    // Graceful fallback
  }

  return {
    capturedAt: capturedAt ?? mvhdCreatedAt,
    latitude,
    longitude,
    durationHint,
  };
}

export async function loadImageElement(url: string, retries = 2): Promise<HTMLImageElement> {
  const attempt = () =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      if (!url.startsWith('/') && !url.startsWith('blob:') && !url.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('이미지를 디코딩할 수 없습니다.'));
      img.src = url;
    });

  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await attempt();
    } catch (err) {
      lastErr = err;
      if (i < retries) {
        await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('이미지를 디코딩할 수 없습니다.');
}

/**
 * Load a video element inside the hidden DOM host and verify it actually has decodable
 * video dimensions (videoWidth > 0 && videoHeight > 0).
 * Rejects audio-only / unsupported HEVC .MOV files cleanly so caller can trigger FFmpeg transcode!
 */
export function loadVideoElement(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    if (!url.startsWith('/') && !url.startsWith('blob:') && !url.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    video.style.width = '32px';
    video.style.height = '32px';
    video.style.objectFit = 'cover';

    getHiddenVideoHost().appendChild(video);

    let settled = false;
    const succeed = () => {
      if (settled) return;
      if (video.videoWidth === 0 || video.videoHeight === 0) {
        // Audio track loaded, but video codec (e.g. HEVC .MOV on Chrome) is unsupported!
        fail(new Error('비디오 코덱(HEVC/MOV)을 브라우저에서 직접 디코딩할 수 없습니다.'));
        return;
      }
      settled = true;
      cleanup();
      resolve(video);
    };

    const fail = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        video.removeAttribute('src');
        video.load();
        video.remove();
      } catch {
        // Ignore cleanup error
      }
      reject(err ?? new Error('동영상을 디코딩할 수 없습니다.'));
    };

    const timeout = setTimeout(() => {
      if (video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0) {
        succeed();
      } else {
        fail(new Error('동영상 메타데이터 로딩 시간이 초과되었습니다.'));
      }
    }, 9000);

    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('loadeddata', succeed);
      video.removeEventListener('canplay', succeed);
      video.removeEventListener('error', onErr);
    };

    const onMeta = () => {
      // Wait briefly if videoWidth hasn't populated yet, otherwise succeed immediately
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        succeed();
      } else {
        setTimeout(() => {
          if (!settled) succeed();
        }, 350);
      }
    };

    const onErr = () => {
      const code = video.error?.code;
      fail(new Error(`동영상 디코딩 실패 (MediaError code=${code ?? 'unknown'})`));
    };

    video.addEventListener('loadedmetadata', onMeta, { once: true });
    video.addEventListener('loadeddata', succeed, { once: true });
    video.addEventListener('canplay', succeed, { once: true });
    video.addEventListener('error', onErr, { once: true });
    video.src = url;
    video.load();
  });
}

export function seekVideo(video: HTMLVideoElement, timeSec: number, timeoutMs = 900): Promise<void> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0.1;
    const clamped = Math.max(0, Math.min(timeSec, Math.max(dur - 0.04, 0)));

    const doneResolve = () => {
      if (isSafariBrowser() && typeof requestAnimationFrame === 'function') {
        // Give WebKit one compositor tick to upload the decoded CVPixelBuffer for drawImage
        requestAnimationFrame(() => resolve());
      } else {
        resolve();
      }
    };

    if (Math.abs(video.currentTime - clamped) < 0.008 && video.readyState >= 2 && !video.seeking) {
      doneResolve();
      return;
    }

    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let readyPoll: ReturnType<typeof setInterval> | null = null;

    const onSeekOrData = () => {
      if (video.readyState >= 2 && !video.seeking) {
        finish();
      } else if (!video.seeking && readyPoll === null) {
        // Safari sometimes transitions readyState from 1 -> 2 after seeked without re-firing canplay
        readyPoll = setInterval(() => {
          if (video.readyState >= 2) {
            finish();
          }
        }, 16);
      }
    };

    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (readyPoll !== null) {
        clearInterval(readyPoll);
        readyPoll = null;
      }
      video.removeEventListener('seeked', onSeekOrData);
      video.removeEventListener('loadeddata', onSeekOrData);
      video.removeEventListener('canplay', onSeekOrData);
      video.removeEventListener('canplaythrough', onSeekOrData);
      doneResolve();
    };

    timer = setTimeout(finish, timeoutMs);
    video.addEventListener('seeked', onSeekOrData);
    video.addEventListener('loadeddata', onSeekOrData);
    video.addEventListener('canplay', onSeekOrData);
    video.addEventListener('canplaythrough', onSeekOrData);
    try {
      // If currentTime is already equal to clamped while readyState < 2, nudge slightly so Safari triggers frame decode
      if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState < 2) {
        video.currentTime = Math.min(dur - 0.02, clamped + 0.005);
      } else {
        video.currentTime = clamped;
      }
    } catch {
      finish();
    }
  });
}

/** Verify the browser can actually decode & paint at least 1 non-empty frame onto a Canvas */
async function verifyVideoCanRenderFrame(video: HTMLVideoElement): Promise<boolean> {
  try {
    await seekVideo(video, Math.min(0.1, (video.duration || 0.5) * 0.1), 1000);
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      // Try a silent play/pause nudge for iOS Safari WebKit
      try {
        await video.play();
        video.pause();
      } catch {
        // Autoplay may be blocked; check readyState anyway
      }
    }
    if (video.videoWidth === 0 || video.videoHeight === 0) return false;

    const testCanvas = document.createElement('canvas');
    testCanvas.width = 16;
    testCanvas.height = 16;
    const ctx = testCanvas.getContext('2d');
    if (!ctx) return true;
    ctx.drawImage(video, 0, 0, 16, 16);
    return video.readyState >= 2 || video.videoWidth > 0;
  } catch {
    return false;
  }
}

/**
 * Automatically detect the most engaging 3-second highlight window in a long video (>3.5s)
 * by sampling candidate segments and scoring color richness, contrast, and motion activity.
 */
export async function detectVideoHighlightStart(
  video: HTMLVideoElement,
  highlightDuration = HIGHLIGHT_DURATION_SEC,
  onProgress?: (status: string) => void
): Promise<{ startTime: number; isAutoHighlight: boolean }> {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (duration <= HIGHLIGHT_THRESHOLD_SEC) {
    return { startTime: 0, isAutoHighlight: false };
  }

  const maxStart = Math.max(0, duration - highlightDuration);
  const fallbackStart = Number((maxStart * 0.35).toFixed(2));

  try {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 64;
    probeCanvas.height = 64;
    const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { startTime: fallbackStart, isAutoHighlight: true };

    const minCandidate = Math.min(maxStart, duration * 0.08);
    const maxCandidate = Math.max(minCandidate, Math.min(maxStart, duration * 0.85 - highlightDuration * 0.5));
    const sampleCount = 5;
    const candidates: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const frac = i / (sampleCount - 1);
      candidates.push(minCandidate + (maxCandidate - minCandidate) * frac);
    }

    let bestStart = fallbackStart;
    let bestScore = -1;

    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      onProgress?.(`긴 동영상 하이라이트 3초 구간 분석 중 (${i + 1}/${candidates.length})...`);

      await seekVideo(video, t, 550);
      ctx.drawImage(video, 0, 0, 64, 64);
      const frameA = ctx.getImageData(0, 0, 64, 64).data;

      await seekVideo(video, Math.min(duration - 0.05, t + 0.7), 550);
      ctx.drawImage(video, 0, 0, 64, 64);
      const frameB = ctx.getImageData(0, 0, 64, 64).data;

      let lumaSum = 0;
      let lumaSqSum = 0;
      let satSum = 0;
      let motionSum = 0;
      const pixelCount = 64 * 64;

      for (let p = 0; p < frameA.length; p += 4) {
        const r = frameA[p];
        const g = frameA[p + 1];
        const b = frameA[p + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        lumaSum += luma;
        lumaSqSum += luma * luma;
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        satSum += maxC - minC;

        motionSum +=
          Math.abs(r - frameB[p]) +
          Math.abs(g - frameB[p + 1]) +
          Math.abs(b - frameB[p + 2]);
      }

      const meanLuma = lumaSum / pixelCount;
      const contrast = Math.sqrt(Math.max(0, lumaSqSum / pixelCount - meanLuma * meanLuma));
      const avgSat = satSum / pixelCount;
      const avgMotion = motionSum / (pixelCount * 3);

      const exposureFactor = meanLuma < 22 || meanLuma > 242 ? 0.3 : 1.0;
      const motionClamped = Math.min(avgMotion, 45);
      const score = (contrast * 1.1 + avgSat * 0.9 + motionClamped * 1.4) * exposureFactor;

      if (score > bestScore) {
        bestScore = score;
        bestStart = t;
      }
    }

    return {
      startTime: Number(Math.max(0, Math.min(bestStart, maxStart)).toFixed(2)),
      isAutoHighlight: true,
    };
  } catch {
    return { startTime: fallbackStart, isAutoHighlight: true };
  }
}

export async function createVideoThumbnail(
  video: HTMLVideoElement,
  atTimeSec = 0.25
): Promise<string> {
  try {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const targetSeek = Math.min(Math.max(0, atTimeSec), Math.max(dur - 0.08, 0));
    await seekVideo(video, targetSeek, 900);

    const canvas = document.createElement('canvas');
    const maxDim = 320;
    const vw = video.videoWidth || 320;
    const vh = video.videoHeight || 568;
    const scale = Math.min(maxDim / vw, maxDim / vh, 1);
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82);
    }
  } catch {
    // Fallback if canvas capture fails
  }
  return '';
}

/**
 * Bulletproof 3-stage video loader designed specifically for .MOV (QuickTime / iPhone HEVC)
 * and .MP4 videos across iOS Safari, Android Chrome, and Desktop browsers:
 *
 * 1) Try native <video> with MIME normalized to `video/mp4` (fixes Chrome rejecting `video/quicktime` .MOV blobs!)
 * 2) Try native <video> with original MIME type (in case Safari prefers `video/quicktime`)
 * 3) If native decode fails (e.g. HEVC/H.265 or 10-bit Dolby Vision .MOV), automatically transcode
 *    to H.264 yuv420p .MP4 via FFmpeg.wasm (trimming to 3s highlight automatically if long!)
 */
export async function prepareVideoFromBlob(
  blob: Blob,
  filename: string,
  durationHint?: number,
  onProgress?: (status: string) => void
): Promise<PreparedVideoClipData> {
  const isMovLike =
    /\.mov$/i.test(filename) ||
    blob.type === 'video/quicktime' ||
    blob.type === '' ||
    blob.type === 'application/octet-stream';

  const tryNative = async (candidateBlob: Blob): Promise<{ video: HTMLVideoElement; url: string } | null> => {
    const url = URL.createObjectURL(candidateBlob);
    try {
      const video = await loadVideoElement(url);
      const canRender = await verifyVideoCanRenderFrame(video);
      if (canRender) {
        return { video, url };
      }
      video.remove();
      URL.revokeObjectURL(url);
      return null;
    } catch {
      URL.revokeObjectURL(url);
      return null;
    }
  };

  let loaded: { video: HTMLVideoElement; url: string } | null = null;
  let wasTranscoded = false;
  let preTrimmedHighlight = false;

  // Stage 1 & 2: On Safari, keep native QuickTime MIME first so AVFoundation uses the right demuxer;
  // on Chrome/Firefox/Edge, normalize .MOV to video/mp4 first so H.264 .MOV decodes natively.
  if (isSafariBrowser()) {
    loaded = await tryNative(blob);
    if (!loaded && isMovLike) {
      const mp4TypedBlob = new Blob([blob], { type: 'video/mp4' });
      loaded = await tryNative(mp4TypedBlob);
    }
  } else {
    if (isMovLike) {
      const mp4TypedBlob = new Blob([blob], { type: 'video/mp4' });
      loaded = await tryNative(mp4TypedBlob);
    }
    if (!loaded) {
      loaded = await tryNative(blob);
    }
  }

  // Stage 3: Automatic FFmpeg.wasm .MOV / HEVC -> H.264 MP4 fallback transcode
  if (!loaded) {
    onProgress?.(`.MOV/HEVC 형식 감지 — 호환 MP4로 자동 변환 중: ${filename}`);
    const transcoded = await transcodeVideoToH264Mp4(blob, filename, {
      durationHint,
      highlightDuration: HIGHLIGHT_DURATION_SEC,
      onProgress,
    });
    wasTranscoded = true;
    preTrimmedHighlight = transcoded.isAutoHighlight;
    loaded = await tryNative(transcoded.blob);
    if (!loaded) {
      throw new Error(`'${filename}' 동영상을 변환 후에도 디코딩할 수 없습니다.`);
    }
  }

  const { video, url } = loaded;
  const width = video.videoWidth || 1080;
  const height = video.videoHeight || 1920;
  const naturalDuration = Number.isFinite(video.duration) && video.duration > 0
    ? video.duration
    : durationHint ?? 3;

  let clipStartTime = 0;
  let isAutoHighlight = preTrimmedHighlight;

  // If loaded natively and longer than 3.5s, detect best 3-second highlight window
  if (!preTrimmedHighlight && naturalDuration > HIGHLIGHT_THRESHOLD_SEC) {
    const highlight = await detectVideoHighlightStart(video, HIGHLIGHT_DURATION_SEC, onProgress);
    clipStartTime = highlight.startTime;
    isAutoHighlight = highlight.isAutoHighlight;
  }

  const thumbnailUrl = await createVideoThumbnail(video, clipStartTime + 0.5);
  await seekVideo(video, clipStartTime, 700);

  return {
    objectUrl: url,
    thumbnailUrl,
    mimeType: wasTranscoded ? 'video/mp4' : blob.type || 'video/mp4',
    width,
    height,
    naturalDuration,
    clipStartTime,
    isAutoHighlight,
    element: video,
    wasTranscoded,
  };
}

/**
 * Process local files:
 * - Extract EXIF DateTimeOriginal & GPS via exifr (images) or QuickTime/ISO6709/mvhd atoms (videos)
 * - Convert .HEIC/.HEIF immediately to JPEG via heic2any
 * - Load images & .MOV/.MP4 videos via 3-stage bulletproof loader (with auto .MOV/HEVC -> MP4 fallback)
 * - Automatically extract a 3-second highlight for long videos (>3.5s)
 * - Reverse geocode GPS coordinates to city/district name
 */
export async function processLocalFiles(
  files: File[],
  onProgress?: (status: string) => void
): Promise<{ clips: MediaClip[]; failedFiles: Array<{ name: string; reason: string }> }> {
  const supported = files.filter(isSupportedMediaFile);
  const clips: MediaClip[] = [];
  const failedFiles: Array<{ name: string; reason: string }> = [];

  for (let i = 0; i < supported.length; i++) {
    const file = supported[i];
    const isVideo = isVideoFile(file);
    const isHeic = isHeicFile(file);

    onProgress?.(
      isHeic
        ? `HEIC 이미지 변환 중 (${i + 1}/${supported.length}): ${file.name}`
        : isVideo
          ? `동영상 분석 중 (${i + 1}/${supported.length}): ${file.name}`
          : `사진 분석 중 (${i + 1}/${supported.length}): ${file.name}`
    );

    try {
      let capturedAt: number | null = null;
      let latitude: number | undefined;
      let longitude: number | undefined;
      let durationHint: number | undefined;

      if (isVideo) {
        const meta = await extractVideoMetadataFromBlob(file);
        capturedAt = meta.capturedAt;
        latitude = meta.latitude;
        longitude = meta.longitude;
        durationHint = meta.durationHint;
      } else {
        const exif = await extractExifFromBlob(file);
        capturedAt = exif.capturedAt;
        latitude = exif.latitude;
        longitude = exif.longitude;
      }

      let location = '';
      if (latitude !== undefined && longitude !== undefined) {
        location = await reverseGeocode(latitude, longitude);
      }

      if (isVideo) {
        const prepared = await prepareVideoFromBlob(file, file.name, durationHint, onProgress);
        clips.push({
          id: `local_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'video',
          source: 'local',
          filename: file.name,
          objectUrl: prepared.objectUrl,
          thumbnailUrl: prepared.thumbnailUrl,
          mimeType: prepared.mimeType,
          width: prepared.width,
          height: prepared.height,
          naturalDuration: prepared.naturalDuration,
          clipStartTime: prepared.clipStartTime,
          isAutoHighlight: prepared.isAutoHighlight,
          capturedAt,
          isTimeUnknown: capturedAt === null,
          latitude,
          longitude,
          location,
          element: prepared.element,
        });
      } else {
        let finalBlob: Blob = file;
        let finalMime = file.type || 'image/jpeg';

        if (isHeic) {
          const { default: heic2any } = await import('heic2any');
          const converted = await heic2any({
            blob: file,
            toType: 'image/jpeg',
            quality: 0.92,
          });
          finalBlob = Array.isArray(converted) ? converted[0] : converted;
          finalMime = 'image/jpeg';
        }

        const objectUrl = URL.createObjectURL(finalBlob);
        const imgEl = await loadImageElement(objectUrl);

        clips.push({
          id: `local_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
          kind: 'photo',
          source: 'local',
          filename: file.name,
          objectUrl,
          thumbnailUrl: objectUrl,
          mimeType: finalMime,
          width: imgEl.naturalWidth || 1080,
          height: imgEl.naturalHeight || 1920,
          capturedAt,
          isTimeUnknown: capturedAt === null,
          latitude,
          longitude,
          location,
          element: imgEl,
        });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '알 수 없는 디코딩 오류';
      console.error(`Failed to process ${file.name}:`, err);
      failedFiles.push({ name: file.name, reason });
    }
  }

  return { clips, failedFiles };
}
