import exifr from 'exifr';
import type { MediaClip } from '../types/timeline';
import { reverseGeocode } from './geocoding';

export interface ExifExtractResult {
  capturedAt: number | null;
  latitude?: number;
  longitude?: number;
}

const HEIC_EXT_REGEX = /\.(heic|heif)$/i;
const VIDEO_EXT_REGEX = /\.(mp4|mov|m4v|webm|quicktime)$/i;
const PHOTO_EXT_REGEX = /\.(jpe?g|png|webp|heic|heif|avif|gif)$/i;
const HIGHLIGHT_THRESHOLD_SEC = 3.5;
const HIGHLIGHT_DURATION_SEC = 3.0;

export function isHeicFile(file: File): boolean {
  return (
    HEIC_EXT_REGEX.test(file.name) ||
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    file.type === 'image/heic-sequence'
  );
}

export function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || VIDEO_EXT_REGEX.test(file.name);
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
    // Ignore GPS parse failure
  }

  return { capturedAt, latitude, longitude };
}

/**
 * Scan start and tail 512KB of MP4/MOV video files to extract QuickTime/ISO-6709 GPS
 * coordinates (+37.5665+126.9780/) and ISO creation timestamps (e.g. from iPhone MOV/MP4).
 */
export async function extractVideoMetadataFromBlob(blob: Blob): Promise<ExifExtractResult> {
  let capturedAt: number | null = null;
  let latitude: number | undefined;
  let longitude: number | undefined;

  try {
    const sliceSize = 512 * 1024;
    const chunks: Blob[] = [blob.slice(0, Math.min(sliceSize, blob.size))];
    if (blob.size > sliceSize) {
      chunks.push(blob.slice(Math.max(0, blob.size - sliceSize), blob.size));
    }

    const decoder = new TextDecoder('latin1');
    for (const chunk of chunks) {
      const text = decoder.decode(await chunk.arrayBuffer());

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

      // QuickTime creationdate ISO string, e.g. 2026-11-21T14:30:15+0900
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

      if (latitude !== undefined && capturedAt !== null) break;
    }
  } catch {
    // Graceful fallback
  }

  return { capturedAt, latitude, longitude };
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
 * Reliable video loader that works on both iOS Safari and Desktop browsers,
 * even for long 4K / large MOV & MP4 files. Uses preload='metadata' + loadedmetadata
 * so huge files never hang waiting for full buffering.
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

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(video);
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('동영상을 디코딩할 수 없습니다.'));
    };

    const timeout = setTimeout(() => {
      if (video.readyState >= 1 || video.videoWidth > 0) {
        finish();
      } else {
        fail();
      }
    }, 12000);

    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener('loadedmetadata', finish);
      video.removeEventListener('loadeddata', finish);
      video.removeEventListener('canplay', finish);
      video.removeEventListener('error', fail);
    };

    video.addEventListener('loadedmetadata', finish, { once: true });
    video.addEventListener('loadeddata', finish, { once: true });
    video.addEventListener('canplay', finish, { once: true });
    video.addEventListener('error', fail, { once: true });
    video.src = url;
    video.load();
  });
}

export function seekVideo(video: HTMLVideoElement, timeSec: number, timeoutMs = 800): Promise<void> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0.1;
    const clamped = Math.max(0, Math.min(timeSec, Math.max(dur - 0.04, 0)));
    if (Math.abs(video.currentTime - clamped) < 0.02 && video.readyState >= 2) {
      resolve();
      return;
    }

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', finish);
      video.removeEventListener('loadeddata', finish);
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);
    video.addEventListener('seeked', finish, { once: true });
    video.addEventListener('loadeddata', finish, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      finish();
    }
  });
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
  // Fallback golden point (~35% into clip) if browser canvas probing fails
  const fallbackStart = Number((maxStart * 0.35).toFixed(2));

  try {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 64;
    probeCanvas.height = 64;
    const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { startTime: fallbackStart, isAutoHighlight: true };

    // Avoid first 8% and last 8% where cameras are often lifted/lowered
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

      // Penalize very dark/black or blown-out frames; reward rich contrast + lively motion
      const exposureFactor = meanLuma < 22 || meanLuma > 242 ? 0.3 : 1.0;
      const motionClamped = Math.min(avgMotion, 45); // Avoid pure camera-shake spikes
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
 * Process local files:
 * - Extract EXIF DateTimeOriginal & GPS via exifr (images) or QuickTime/ISO6709 atoms (videos)
 * - Convert .HEIC/.HEIF immediately to JPEG via heic2any
 * - Load HTMLImageElement / HTMLVideoElement
 * - Automatically extract a 3-second highlight for long videos (>3.5s)
 * - Reverse geocode GPS coordinates to city/district name
 */
export async function processLocalFiles(
  files: File[],
  onProgress?: (status: string) => void
): Promise<MediaClip[]> {
  const supported = files.filter(isSupportedMediaFile);
  const results: MediaClip[] = [];

  for (let i = 0; i < supported.length; i++) {
    const file = supported[i];
    const isVideo = isVideoFile(file);
    const isHeic = isHeicFile(file);

    onProgress?.(
      isHeic
        ? `HEIC 이미지 변환 중 (${i + 1}/${supported.length}): ${file.name}`
        : isVideo
          ? `동영상 불러오는 중 (${i + 1}/${supported.length}): ${file.name}`
          : `미디어 분석 중 (${i + 1}/${supported.length}): ${file.name}`
    );

    try {
      let capturedAt: number | null = null;
      let latitude: number | undefined;
      let longitude: number | undefined;

      if (isVideo) {
        const meta = await extractVideoMetadataFromBlob(file);
        capturedAt = meta.capturedAt;
        latitude = meta.latitude;
        longitude = meta.longitude;
      } else {
        const exif = await extractExifFromBlob(file);
        capturedAt = exif.capturedAt;
        latitude = exif.latitude;
        longitude = exif.longitude;
      }

      let finalBlob: Blob = file;
      let finalMime = file.type || (isVideo ? 'video/mp4' : 'image/jpeg');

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
      let width = 1080;
      let height = 1920;
      let naturalDuration: number | undefined;
      let clipStartTime: number | undefined;
      let isAutoHighlight = false;
      let thumbnailUrl = objectUrl;
      let element: HTMLImageElement | HTMLVideoElement;

      if (isVideo) {
        const videoEl = await loadVideoElement(objectUrl);
        width = videoEl.videoWidth || 1080;
        height = videoEl.videoHeight || 1920;
        naturalDuration = Number.isFinite(videoEl.duration) ? videoEl.duration : 3;

        // Automatically extract 3-second highlight for long videos
        const highlight = await detectVideoHighlightStart(
          videoEl,
          HIGHLIGHT_DURATION_SEC,
          onProgress
        );
        clipStartTime = highlight.startTime;
        isAutoHighlight = highlight.isAutoHighlight;

        thumbnailUrl = await createVideoThumbnail(videoEl, clipStartTime + 0.5);
        await seekVideo(videoEl, clipStartTime, 600);
        element = videoEl;
      } else {
        const imgEl = await loadImageElement(objectUrl);
        width = imgEl.naturalWidth || 1080;
        height = imgEl.naturalHeight || 1920;
        element = imgEl;
      }

      let location = '';
      if (latitude !== undefined && longitude !== undefined) {
        location = await reverseGeocode(latitude, longitude);
      }

      results.push({
        id: `local_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
        kind: isVideo ? 'video' : 'photo',
        source: 'local',
        filename: file.name,
        objectUrl,
        thumbnailUrl,
        mimeType: finalMime,
        width,
        height,
        naturalDuration,
        clipStartTime,
        isAutoHighlight,
        capturedAt,
        isTimeUnknown: capturedAt === null,
        latitude,
        longitude,
        location,
        element,
      });
    } catch (err) {
      console.error(`Failed to process ${file.name}:`, err);
    }
  }

  return results;
}
