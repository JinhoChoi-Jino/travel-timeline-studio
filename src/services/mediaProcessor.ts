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
 * Called BEFORE heic2any conversion because converting to JPEG strips EXIF tags.
 */
export async function extractExifFromBlob(blob: Blob): Promise<ExifExtractResult> {
  try {
    const parsed = await exifr.parse(blob, {
      pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate', 'GPSLatitude', 'GPSLongitude', 'GPSLatitudeRef', 'GPSLongitudeRef'],
      gps: true,
    });

    if (!parsed) {
      return { capturedAt: null };
    }

    let capturedAt: number | null = null;
    const rawDate = parsed.DateTimeOriginal ?? parsed.CreateDate ?? parsed.ModifyDate;
    if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
      capturedAt = rawDate.getTime();
    } else if (typeof rawDate === 'string') {
      const normalized = rawDate.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
      const ts = Date.parse(normalized);
      if (!Number.isNaN(ts)) capturedAt = ts;
    }

    const latitude = typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude) ? parsed.latitude : undefined;
    const longitude = typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude) ? parsed.longitude : undefined;

    return { capturedAt, latitude, longitude };
  } catch {
    return { capturedAt: null };
  }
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

export function loadVideoElement(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';

    const onLoaded = () => {
      cleanup();
      resolve(video);
    };
    const onError = () => {
      cleanup();
      reject(new Error('동영상을 디코딩할 수 없습니다.'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onError);
    };

    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.src = url;
    video.load();
  });
}

export async function createVideoThumbnail(video: HTMLVideoElement): Promise<string> {
  try {
    const targetSeek = Math.min(0.25, (video.duration || 1) * 0.15);
    await seekVideo(video, targetSeek);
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
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      await seekVideo(video, 0);
      return dataUrl;
    }
  } catch {
    // Fallback if canvas capture fails
  }
  return '';
}

export function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(timeSec, Math.max((video.duration || 0.1) - 0.03, 0)));
    if (Math.abs(video.currentTime - clamped) < 0.015 && video.readyState >= 2) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 600);

    const onSeeked = () => {
      clearTimeout(timeout);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      clearTimeout(timeout);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }
  });
}

/**
 * Process local files:
 * - Extract EXIF DateTimeOriginal & GPS via exifr (before HEIC conversion)
 * - Convert .HEIC/.HEIF immediately to JPEG via heic2any
 * - Load HTMLImageElement / HTMLVideoElement & video thumbnail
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
        : `미디어 분석 중 (${i + 1}/${supported.length}): ${file.name}`
    );

    try {
      let capturedAt: number | null = null;
      let latitude: number | undefined;
      let longitude: number | undefined;

      if (!isVideo) {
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
      let thumbnailUrl = objectUrl;
      let element: HTMLImageElement | HTMLVideoElement;

      if (isVideo) {
        const videoEl = await loadVideoElement(objectUrl);
        width = videoEl.videoWidth || 1080;
        height = videoEl.videoHeight || 1920;
        naturalDuration = Number.isFinite(videoEl.duration) ? videoEl.duration : 3;
        thumbnailUrl = await createVideoThumbnail(videoEl);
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
