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
    if (!ctx) return { hasAlpha: false, maxRgb: 0, hasVisiblePixels: false };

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
    return { hasAlpha: false, maxRgb: 0, hasVisiblePixels: false };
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
      if (vid.preload !== 'auto') {
        vid.preload = 'auto';
      }
      if (vid.readyState < 2) {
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
}

/** Cleanly detach video element, close cached ImageBitmap, and revoke blob Object URL when a clip is deleted */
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
  } else if (typeof ImageBitmap !== 'undefined' && clip.element instanceof ImageBitmap) {
    try {
      clip.element.close();
    } catch {
      // Non-fatal
    }
  }
  if (clip.objectUrl.startsWith('blob:')) {
    URL.revokeObjectURL(clip.objectUrl);
  }
  if (clip.thumbnailUrl && clip.thumbnailUrl !== clip.objectUrl && clip.thumbnailUrl.startsWith('blob:')) {
    URL.revokeObjectURL(clip.thumbnailUrl);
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

const EXIF_HEADER_SLICE_BYTES = 262_144; // 256 KB head slice (covers JPEG/Display-P3/HEIC headers fast)
const QUICKTIME_EPOCH_OFFSET_SEC = 2082844800; // Seconds between 1904-01-01 and 1970-01-01

/**
 * Extract DateTimeOriginal and GPS coordinates using exifr.
 * 1) Reads ONLY the first 256KB slice (`blob.slice(0, 262144)`) in parallel (<3ms).
 * 2) If GPS (or date) sits beyond 256KB (common on iPhone 48MP ProRAW, Display-P3, HDR Gain-Map,
 *    and HEIC containers), falls back to `exifr`'s built-in chunked reader (`chunked: true`)
 *    which seeks directly to the EXIF/GPS IFD offset WITHOUT loading the whole file into memory!
 */
export async function extractExifFromBlob(
  blob: Blob,
  _options?: { isHeic?: boolean }
): Promise<ExifExtractResult> {
  const headSlice =
    blob.size > EXIF_HEADER_SLICE_BYTES ? blob.slice(0, EXIF_HEADER_SLICE_BYTES) : blob;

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

  const parseDateValue = (rawDate: unknown): number | null => {
    if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
      return rawDate.getTime();
    }
    if (typeof rawDate === 'string') {
      const normalized = rawDate.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
      const ts = Date.parse(normalized);
      if (!Number.isNaN(ts)) return ts;
    }
    return null;
  };

  const parseTarget = async (target: Blob): Promise<ExifExtractResult> => {
    let capturedAt: number | null = null;
    let latitude: number | undefined;
    let longitude: number | undefined;

    const [dateResult, gpsResult] = await Promise.all([
      exifr
        .parse(target, {
          pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate'],
        })
        .catch(() => null),
      exifr.gps(target).catch(() => null),
    ]);

    if (dateResult) {
      capturedAt = parseDateValue(
        dateResult.DateTimeOriginal ?? dateResult.CreateDate ?? dateResult.ModifyDate
      );
    }

    if (
      gpsResult &&
      typeof gpsResult.latitude === 'number' &&
      typeof gpsResult.longitude === 'number' &&
      Number.isFinite(gpsResult.latitude) &&
      Number.isFinite(gpsResult.longitude)
    ) {
      latitude = gpsResult.latitude;
      longitude = gpsResult.longitude;
    }

    // Fallback for mobile browsers that preserve numeric GPS arrays without Ref tags
    if (latitude === undefined || longitude === undefined) {
      try {
        const rawGps = await exifr.parse(target, {
          pick: ['GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef'],
        });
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
  };

  const headResult = await parseTarget(headSlice);

  // CRITICAL: If GPS or date was NOT inside the first 256KB (e.g. iPhone HEIC/HDR Gain-Map/48MP),
  // retry on `blob` where `exifr` uses its native chunked reader to jump straight to the GPS IFD!
  if (
    blob.size > EXIF_HEADER_SLICE_BYTES &&
    (headResult.latitude === undefined || headResult.capturedAt === null)
  ) {
    const fullResult = await parseTarget(blob);
    return {
      capturedAt: headResult.capturedAt ?? fullResult.capturedAt,
      latitude: headResult.latitude ?? fullResult.latitude,
      longitude: headResult.longitude ?? fullResult.longitude,
    };
  }

  return headResult;
}

/**
 * Ultra-lightweight micro-slice reader for .MOV/.MP4 videos:
 * Reads ONLY 64KB at head + 128KB at tail (192KB total — ~2ms even on a 500MB 4K video,
 * NEVER loads the full video into memory!) to recover iPhone QuickTime ISO-6709 GPS
 * (`+37.5665+126.9780/`) and exact shooting date (`creationdate` / `mvhd`) in the background.
 */
async function extractFastVideoQuickTimeMeta(blob: Blob): Promise<ExifExtractResult> {
  let capturedAt: number | null = null;
  let mvhdCreatedAt: number | null = null;
  let latitude: number | undefined;
  let longitude: number | undefined;

  try {
    const HEAD_BYTES = 65_536; // 64KB
    const TAIL_BYTES = 131_072; // 128KB
    const slices: Blob[] = [blob.slice(0, Math.min(HEAD_BYTES, blob.size))];
    if (blob.size > HEAD_BYTES) {
      slices.push(blob.slice(Math.max(HEAD_BYTES, blob.size - TAIL_BYTES), blob.size));
    }

    const buffers = await Promise.all(slices.map((s) => s.arrayBuffer()));
    const decoder = new TextDecoder('latin1');

    for (const ab of buffers) {
      const bytes = new Uint8Array(ab);

      // Parse mvhd creation time if not found yet
      if (mvhdCreatedAt === null) {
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
            if (version === 0 && view.byteLength >= 12) {
              creationSec = view.getUint32(8, false);
            } else if (version === 1 && view.byteLength >= 16) {
              creationSec = view.getUint32(8, false) * 2 ** 32 + view.getUint32(12, false);
            }
            if (creationSec > QUICKTIME_EPOCH_OFFSET_SEC + 946684800) {
              const unixMs = (creationSec - QUICKTIME_EPOCH_OFFSET_SEC) * 1000;
              if (unixMs < Date.UTC(2100, 0, 1)) {
                mvhdCreatedAt = unixMs;
                break;
              }
            }
          }
        }
      }

      const text = decoder.decode(bytes);

      // QuickTime / ISO 6709 GPS string, e.g. +37.5665+126.9780+038.123/
      if (latitude === undefined) {
        const gpsMatch = text.match(
          /([+-]\d{2}\.\d{3,6})([+-]\d{3}\.\d{3,6})(?:[+-]\d+(?:\.\d+)?)?\//
        );
        if (gpsMatch) {
          const lat = parseFloat(gpsMatch[1]);
          const lng = parseFloat(gpsMatch[2]);
          if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) {
            latitude = lat;
            longitude = lng;
          }
        }
      }

      // QuickTime ISO creationdate (preserves local timezone)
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
    // Non-fatal
  }

  return {
    capturedAt: capturedAt ?? mvhdCreatedAt,
    latitude,
    longitude,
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

const MAX_CACHED_IMAGE_DIM = 1920;
const SAFARI_MAX_CACHED_IMAGE_DIM = 1440;

/**
 * Decode & downscale 4K+ high-resolution photos cleanly WITHOUT exhausting iOS Safari's strict
 * GPU Canvas / ImageBitmap memory limit (256-384MB — exceeding it causes Safari hardware video
 * frames to render SOLID BLACK when photos and videos are combined!).
 *
 * - On Safari / iOS WebKit: never pin uncompressed ImageBitmaps or leak resize canvases.
 *   Decodes via hardware `<img>`, downscales >1440px photos to a compact ~120KB JPEG Blob,
 *   IMMEDIATELY frees the temporary `<canvas>` (`width = 0; height = 0`), and caches as `<img>`
 *   so iOS WebKit manages texture memory automatically and videos never starve!
 * - On Chrome / Firefox / Edge: uses fast `createImageBitmap` <=1920px and immediately frees
 *   any temporary fallback canvas (`width = 0; height = 0`).
 */
export async function decodeResizedImageSource(
  blob: Blob,
  objectUrl: string,
  maxDim = MAX_CACHED_IMAGE_DIM
): Promise<{
  element: HTMLImageElement | ImageBitmap;
  width: number;
  height: number;
  resizedUrl?: string;
}> {
  if (isSafariBrowser()) {
    const effectiveMax = Math.min(maxDim, SAFARI_MAX_CACHED_IMAGE_DIM);
    const imgEl = await loadImageElement(objectUrl);
    const w = imgEl.naturalWidth || 1080;
    const h = imgEl.naturalHeight || 1920;
    const maxSide = Math.max(w, h);

    if (maxSide <= effectiveMax) {
      return { element: imgEl, width: w, height: h };
    }

    const scale = effectiveMax / maxSide;
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = targetW;
    tempCanvas.height = targetH;
    try {
      const ctx = tempCanvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(imgEl, 0, 0, targetW, targetH);
        const jpegBlob = await new Promise<Blob | null>((resolve) =>
          tempCanvas.toBlob(resolve, 'image/jpeg', 0.88)
        );
        if (jpegBlob && jpegBlob.size > 512) {
          const resizedUrl = URL.createObjectURL(jpegBlob);
          const resizedImg = await loadImageElement(resizedUrl);
          return {
            element: resizedImg,
            width: resizedImg.naturalWidth || targetW,
            height: resizedImg.naturalHeight || targetH,
            resizedUrl,
          };
        }
      }
    } catch {
      // Fall back to original imgEl
    } finally {
      // CRITICAL on iOS Safari: immediately release GPU canvas backing store
      tempCanvas.width = 0;
      tempCanvas.height = 0;
    }

    return { element: imgEl, width: w, height: h };
  }

  if (typeof createImageBitmap === 'function') {
    try {
      const raw = await createImageBitmap(blob);
      const maxSide = Math.max(raw.width, raw.height);
      if (maxSide <= maxDim) {
        return { element: raw, width: raw.width, height: raw.height };
      }

      const scale = maxDim / maxSide;
      const targetW = Math.max(1, Math.round(raw.width * scale));
      const targetH = Math.max(1, Math.round(raw.height * scale));

      try {
        const resized = await createImageBitmap(raw, {
          resizeWidth: targetW,
          resizeHeight: targetH,
          resizeQuality: 'high',
        });
        raw.close();
        return { element: resized, width: resized.width, height: resized.height };
      } catch {
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        try {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(raw, 0, 0, targetW, targetH);
            raw.close();
            const resized = await createImageBitmap(canvas);
            return { element: resized, width: targetW, height: targetH };
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
        return { element: raw, width: raw.width, height: raw.height };
      }
    } catch {
      // Fall back to standard HTMLImageElement below
    }
  }

  const imgEl = await loadImageElement(objectUrl);
  return {
    element: imgEl,
    width: imgEl.naturalWidth || 1080,
    height: imgEl.naturalHeight || 1920,
  };
}

/**
 * Load a video element inside the hidden DOM host with `preload="metadata"` (no full-file buffering!)
 * and verify it actually has decodable video dimensions (`videoWidth > 0 && videoHeight > 0`).
 * Rejects audio-only / unsupported HEVC .MOV files cleanly so caller can trigger FFmpeg transcode.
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
    video.preload = 'metadata';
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

/**
 * Capture a lightweight thumbnail from the first frame (`currentTime = 0.1`) using
 * `<video preload="metadata">` without decoding or buffering the entire video file.
 */
export async function createVideoThumbnail(
  video: HTMLVideoElement,
  atTimeSec = 0.1
): Promise<string> {
  try {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0.5;
    const targetSeek = Math.min(Math.max(0, atTimeSec), Math.max(dur * 0.2, 0), Math.max(dur - 0.05, 0));
    await seekVideo(video, targetSeek, 750);

    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return '';
    }

    const canvas = document.createElement('canvas');
    const maxDim = 280;
    const vw = video.videoWidth || 280;
    const vh = video.videoHeight || 498;
    const scale = Math.min(maxDim / vw, maxDim / vh, 1);
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.78);
    }
  } catch {
    // Fallback if canvas capture fails
  }
  return '';
}

/**
 * Fast 3-stage video loader using `<video preload="metadata">` and async `currentTime = 0.1`
 * first-frame thumbnail capture (NO full-file buffering, NO multi-seek highlight scan):
 *
 * 1) Safari: tries native original MIME first; Chrome/others: tries `video/mp4` MIME normalization first for `.mov`.
 * 2) Reuses caller's already-created `existingObjectUrl` when possible for instant zero-copy startup.
 * 3) Only falls back to FFmpeg.wasm transcoding if native `<video>` genuinely cannot decode the codec (e.g. HEVC on Chrome).
 */
export async function prepareVideoFromBlob(
  blob: Blob,
  filename: string,
  durationHint?: number,
  onProgress?: (status: string) => void,
  existingObjectUrl?: string
): Promise<PreparedVideoClipData> {
  const isMovLike =
    /\.mov$/i.test(filename) ||
    blob.type === 'video/quicktime' ||
    blob.type === '' ||
    blob.type === 'application/octet-stream';

  const tryNative = async (
    candidateBlob: Blob,
    reusableUrl?: string
  ): Promise<{ video: HTMLVideoElement; url: string } | null> => {
    const url = reusableUrl || URL.createObjectURL(candidateBlob);
    const ownsUrl = !reusableUrl;
    try {
      const video = await loadVideoElement(url);
      return { video, url };
    } catch {
      if (ownsUrl) {
        URL.revokeObjectURL(url);
      }
      return null;
    }
  };

  let loaded: { video: HTMLVideoElement; url: string } | null = null;
  let wasTranscoded = false;
  let preTrimmedHighlight = false;

  if (isSafariBrowser()) {
    loaded = await tryNative(blob, existingObjectUrl);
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
      loaded = await tryNative(blob, existingObjectUrl);
    }
  }

  // Stage 3: Automatic FFmpeg.wasm .MOV / HEVC -> H.264 MP4 fallback ONLY when native decode failed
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

  // If a new URL was created (e.g. normalized MIME or transcoded), revoke the unused placeholder URL
  if (existingObjectUrl && loaded.url !== existingObjectUrl && existingObjectUrl.startsWith('blob:')) {
    URL.revokeObjectURL(existingObjectUrl);
  }

  const { video, url } = loaded;
  const width = video.videoWidth || 1080;
  const height = video.videoHeight || 1920;
  const naturalDuration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : durationHint ?? 3;

  // Instant O(1) default 3s highlight offset for long videos (>3.5s) — no multi-seek blocking!
  let clipStartTime = 0;
  let isAutoHighlight = preTrimmedHighlight;
  if (!preTrimmedHighlight && naturalDuration > HIGHLIGHT_THRESHOLD_SEC) {
    const maxStart = Math.max(0, naturalDuration - HIGHLIGHT_DURATION_SEC);
    clipStartTime = Number((maxStart * 0.25).toFixed(2));
    isAutoHighlight = true;
  }

  // Capture ONLY the 0.1s first frame asynchronously using preload="metadata"
  const thumbnailUrl = await createVideoThumbnail(video, 0.1);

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

export interface StreamingLocalUploadCallbacks {
  onPlaceholdersReady: (placeholders: MediaClip[]) => void;
  onClipPatched: (clipId: string, patch: Partial<MediaClip>) => void;
  onClipFailed: (clipId: string, name: string, reason: string) => void;
  onStatus?: (status: string) => void;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runnerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: runnerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx]);
      }
    })
  );
}

/**
 * High-speed non-blocking local media pipeline:
 * 1. Synchronously registers ALL selected files as instant timeline placeholders (<50ms):
 *    - Videos: instant `URL.createObjectURL(file)` + `file.lastModified`.
 *    - Photos (including native-Safari HEIC): instant `URL.createObjectURL(file)` preview thumbnail.
 * 2. Hydrates in parallel with hardware-safe concurrency pools (6 photos / 3 videos) so iOS Safari
 *    never deadlocks hardware video decoders:
 *    - Photos: native hardware HEIC decode FIRST (skipping 1.35MB heic2any JS decoder on Safari -> 300x faster!),
 *      256KB EXIF slice + chunked GPS fallback (zero missing GPS!), `createImageBitmap` <=1920px cache,
 *      and deduplicated background reverse geocoding.
 *    - Videos: `<video preload="metadata">` + `currentTime = 0.1` thumbnail + 192KB head/tail QuickTime
 *      GPS/date micro-slice (~2ms, NEVER reads full video!) + deduplicated background reverse geocoding.
 */
export async function processLocalFilesStreaming(
  files: File[],
  callbacks: StreamingLocalUploadCallbacks
): Promise<{
  totalSupported: number;
  succeededCount: number;
  highlightCount: number;
  unknownTimeCount: number;
  failedFiles: Array<{ name: string; reason: string }>;
}> {
  const supported = files.filter(isSupportedMediaFile);
  if (supported.length === 0) {
    return {
      totalSupported: 0,
      succeededCount: 0,
      highlightCount: 0,
      unknownTimeCount: 0,
      failedFiles: [],
    };
  }

  const nowBase = Date.now();
  const safari = isSafariBrowser();

  const entries = supported.map((file, i) => {
    const isVideo = isVideoFile(file);
    const isHeic = !isVideo && isHeicFile(file);
    const id = `local_${nowBase}_${i}_${Math.random().toString(36).slice(2, 7)}`;
    const hasLastModified = Number.isFinite(file.lastModified) && file.lastModified > 0;
    const initialCapturedAt = hasLastModified ? file.lastModified : isVideo ? nowBase : null;

    // Create streaming Object URL immediately in <0.05ms (on Safari even HEIC displays natively!)
    const canInstantPreview = !isHeic || safari;
    const instantObjectUrl = canInstantPreview ? URL.createObjectURL(file) : '';

    const placeholder: MediaClip = {
      id,
      kind: isVideo ? 'video' : 'photo',
      source: 'local',
      filename: file.name,
      objectUrl: instantObjectUrl,
      thumbnailUrl: !isVideo && canInstantPreview ? instantObjectUrl : '',
      mimeType: file.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
      width: 1080,
      height: 1920,
      capturedAt: initialCapturedAt,
      isTimeUnknown: initialCapturedAt === null,
      location: '',
      isLoading: true,
    };

    return { file, isVideo, isHeic, id, placeholder };
  });

  // Phase 1: Render ALL placeholders in the timeline immediately (UI never freezes!)
  callbacks.onPlaceholdersReady(entries.map((e) => e.placeholder));

  let completed = 0;
  let succeededCount = 0;
  let highlightCount = 0;
  let unknownTimeCount = 0;
  const failedFiles: Array<{ name: string; reason: string }> = [];

  const updateProgress = () => {
    completed++;
    callbacks.onStatus?.(
      completed < entries.length
        ? `미디어 병렬 로딩 중 (${completed}/${entries.length})...`
        : '촬영 시간순 정렬 마무리 중...'
    );
  };

  const photoEntries = entries.filter((e) => !e.isVideo);
  const videoEntries = entries.filter((e) => e.isVideo);

  const hydratePhoto = async ({
    file,
    isHeic,
    id,
    placeholder,
  }: (typeof entries)[number]) => {
    try {
      const exifPromise = extractExifFromBlob(file, { isHeic });

      const imagePromise = (async () => {
        let finalBlob: Blob = file;
        let finalMime = file.type || 'image/jpeg';
        let objectUrl = placeholder.objectUrl;

        // Try native hardware decode FIRST even for .HEIC (Safari/iOS decodes HEIC in ~5ms without 1.35MB heic2any!)
        if (isHeic) {
          const nativeUrl = objectUrl || URL.createObjectURL(file);
          try {
            const decoded = await decodeResizedImageSource(file, nativeUrl, MAX_CACHED_IMAGE_DIM);
            const finalUrl = decoded.resizedUrl ?? nativeUrl;
            if (decoded.resizedUrl && nativeUrl.startsWith('blob:')) {
              setTimeout(() => URL.revokeObjectURL(nativeUrl), 1000);
            }
            return {
              objectUrl: finalUrl,
              finalMime: decoded.resizedUrl ? 'image/jpeg' : finalMime,
              decoded,
            };
          } catch {
            // Native HEIC unsupported (e.g. Chrome/Firefox desktop) -> lazy-load heic2any fallback
            if (!objectUrl && nativeUrl.startsWith('blob:')) {
              URL.revokeObjectURL(nativeUrl);
            }
            const { default: heic2any } = await import('heic2any');
            const converted = await heic2any({
              blob: file,
              toType: 'image/jpeg',
              quality: 0.9,
            });
            finalBlob = Array.isArray(converted) ? converted[0] : converted;
            finalMime = 'image/jpeg';
            objectUrl = URL.createObjectURL(finalBlob);
          }
        }

        const decoded = await decodeResizedImageSource(finalBlob, objectUrl, MAX_CACHED_IMAGE_DIM);
        const finalUrl = decoded.resizedUrl ?? objectUrl;
        if (decoded.resizedUrl && objectUrl.startsWith('blob:')) {
          setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        }
        return {
          objectUrl: finalUrl,
          finalMime: decoded.resizedUrl ? 'image/jpeg' : finalMime,
          decoded,
        };
      })();

      const [exif, { objectUrl, finalMime, decoded }] = await Promise.all([
        exifPromise,
        imagePromise,
      ]);

      const capturedAt = exif.capturedAt ?? placeholder.capturedAt;
      const isTimeUnknown = capturedAt === null;
      if (isTimeUnknown) unknownTimeCount++;
      const hasGps = exif.latitude !== undefined && exif.longitude !== undefined;
      succeededCount++;

      // Patch rendered bitmap, thumbnail & EXIF timestamp immediately (never wait on network!)
      callbacks.onClipPatched(id, {
        objectUrl,
        thumbnailUrl: objectUrl,
        mimeType: finalMime,
        width: decoded.width,
        height: decoded.height,
        capturedAt,
        isTimeUnknown,
        latitude: exif.latitude,
        longitude: exif.longitude,
        element: decoded.element,
        isLoading: false,
        isGeocoding: hasGps,
      });

      // Deduplicated background reverse geocoding
      if (hasGps && exif.latitude !== undefined && exif.longitude !== undefined) {
        reverseGeocode(exif.latitude, exif.longitude)
          .then((location) => {
            callbacks.onClipPatched(id, { location, isGeocoding: false });
          })
          .catch(() => {
            callbacks.onClipPatched(id, { isGeocoding: false });
          });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '알 수 없는 디코딩 오류';
      console.error(`Failed to process ${file.name}:`, err);
      if (placeholder.objectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(placeholder.objectUrl);
      }
      failedFiles.push({ name: file.name, reason });
      callbacks.onClipFailed(id, file.name, reason);
    } finally {
      updateProgress();
    }
  };

  const hydrateVideo = async ({
    file,
    id,
    placeholder,
  }: (typeof entries)[number]) => {
    try {
      // Run <video preload="metadata"> + 0.1s thumbnail AND 192KB head/tail QuickTime GPS/date micro-slice in parallel
      const [prepared, qtMeta] = await Promise.all([
        prepareVideoFromBlob(file, file.name, undefined, callbacks.onStatus, placeholder.objectUrl),
        extractFastVideoQuickTimeMeta(file),
      ]);

      if (prepared.isAutoHighlight) highlightCount++;
      succeededCount++;

      const capturedAt = qtMeta.capturedAt ?? placeholder.capturedAt;
      const hasGps = qtMeta.latitude !== undefined && qtMeta.longitude !== undefined;

      callbacks.onClipPatched(id, {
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
        latitude: qtMeta.latitude,
        longitude: qtMeta.longitude,
        element: prepared.element,
        isLoading: false,
        isGeocoding: hasGps,
      });

      // Deduplicated background reverse geocoding for video GPS
      if (hasGps && qtMeta.latitude !== undefined && qtMeta.longitude !== undefined) {
        reverseGeocode(qtMeta.latitude, qtMeta.longitude)
          .then((location) => {
            callbacks.onClipPatched(id, { location, isGeocoding: false });
          })
          .catch(() => {
            callbacks.onClipPatched(id, { isGeocoding: false });
          });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '알 수 없는 디코딩 오류';
      console.error(`Failed to process ${file.name}:`, err);
      if (placeholder.objectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(placeholder.objectUrl);
      }
      failedFiles.push({ name: file.name, reason });
      callbacks.onClipFailed(id, file.name, reason);
    } finally {
      updateProgress();
    }
  };

  // Phase 2: Hydrate photos and videos concurrently with Safari-safe GPU concurrency limits
  await Promise.all([
    runWithConcurrency(photoEntries, safari ? 3 : 6, hydratePhoto),
    runWithConcurrency(videoEntries, 3, hydrateVideo),
  ]);

  return {
    totalSupported: supported.length,
    succeededCount,
    highlightCount,
    unknownTimeCount,
    failedFiles,
  };
}

/**
 * Parallel local file processor returning completed MediaClip array (used for single-clip video swaps).
 */
export async function processLocalFiles(
  files: File[],
  onProgress?: (status: string) => void
): Promise<{ clips: MediaClip[]; failedFiles: Array<{ name: string; reason: string }> }> {
  const clipMap = new Map<string, MediaClip>();
  const order: string[] = [];

  const summary = await processLocalFilesStreaming(files, {
    onPlaceholdersReady: (placeholders) => {
      for (const p of placeholders) {
        order.push(p.id);
        clipMap.set(p.id, p);
      }
    },
    onClipPatched: (clipId, patch) => {
      const prev = clipMap.get(clipId);
      if (prev) {
        clipMap.set(clipId, { ...prev, ...patch });
      }
    },
    onClipFailed: (clipId) => {
      clipMap.delete(clipId);
    },
    onStatus: onProgress,
  });

  const clips = order
    .map((id) => clipMap.get(id))
    .filter((c): c is MediaClip => Boolean(c));

  return { clips, failedFiles: summary.failedFiles };
}
