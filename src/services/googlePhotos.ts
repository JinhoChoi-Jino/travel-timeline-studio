import type { MediaClip } from '../types/timeline';
import {
  createVideoThumbnail,
  detectVideoHighlightStart,
  extractExifFromBlob,
  extractVideoMetadataFromBlob,
  loadImageElement,
  loadVideoElement,
  seekVideo,
} from './mediaProcessor';
import { reverseGeocode } from './geocoding';

const PHOTOS_PICKER_API = 'https://photospicker.googleapis.com/v1';

interface PickingSession {
  id: string;
  pickerUri: string;
  pollingConfig?: {
    pollInterval?: string; // e.g. "5s"
    timeoutIn?: string;
  };
  mediaItemsSet?: boolean;
}

interface PickedMediaItem {
  id: string;
  createTime?: string;
  type: 'PHOTO' | 'VIDEO' | 'TYPE_UNSPECIFIED';
  mediaMetadata?: {
    creationTime?: string;
  };
  mediaFile?: {
    baseUrl: string;
    mimeType?: string;
    filename?: string;
    mediaFileMetadata?: {
      width?: number;
      height?: number;
      creationTime?: string;
    };
  };
}

interface ListMediaItemsResponse {
  mediaItems?: PickedMediaItem[];
  nextPageToken?: string;
}

function parseDurationMs(durationStr?: string, fallbackMs = 3000): number {
  if (!durationStr) return fallbackMs;
  const match = durationStr.match(/^([\d.]+)s$/i);
  if (!match) return fallbackMs;
  const ms = Math.round(parseFloat(match[1]) * 1000);
  return Math.min(Math.max(ms, 2000), 8000);
}

/**
 * Full Google Photos Picker API v1 flow:
 * 1. POST /v1/sessions -> open pickerUri popup
 * 2. Poll GET /v1/sessions/{id} until mediaItemsSet === true
 * 3. GET /v1/mediaItems?sessionId={id}
 * 4. Fetch each media item binary with Authorization: Bearer <token> -> Object URL
 */
export async function pickFromGooglePhotos(
  accessToken: string,
  options?: {
    onStatus?: (message: string) => void;
    signal?: AbortSignal;
  }
): Promise<MediaClip[]> {
  const { onStatus, signal } = options ?? {};

  onStatus?.('Google Photos 선택 세션을 생성하는 중...');

  const createRes = await fetch(`${PHOTOS_PICKER_API}/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
    signal,
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Google Photos 세션 생성 실패 (${createRes.status}): ${errText || createRes.statusText}`);
  }

  const session: PickingSession = await createRes.json();
  const pickerUrl = session.pickerUri.endsWith('/autoclose')
    ? session.pickerUri
    : `${session.pickerUri}/autoclose`;

  // Open centered popup window for user selection
  const width = 980;
  const height = 740;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));
  const popup = window.open(
    pickerUrl,
    'google_photos_picker',
    `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
  );

  if (!popup) {
    throw new Error('Google Photos 선택 팝업이 차단되었습니다. 브라우저 팝업 차단을 해제해주세요.');
  }

  onStatus?.('Google Photos에서 사진과 동영상을 선택한 뒤 [완료]를 눌러주세요...');

  let pollIntervalMs = parseDurationMs(session.pollingConfig?.pollInterval, 3000);
  const maxWaitMs = 10 * 60 * 1000; // 10 minutes
  const startTime = Date.now();
  let itemsSet = Boolean(session.mediaItemsSet);

  while (!itemsSet) {
    if (signal?.aborted) {
      popup.close();
      throw new Error('Google Photos 불러오기가 취소되었습니다.');
    }

    if (Date.now() - startTime > maxWaitMs) {
      popup.close();
      throw new Error('Google Photos 선택 시간이 초과되었습니다. 다시 시도해주세요.');
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, pollIntervalMs);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('Google Photos 불러오기가 취소되었습니다.'));
        },
        { once: true }
      );
    });

    const pollRes = await fetch(`${PHOTOS_PICKER_API}/sessions/${encodeURIComponent(session.id)}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    });

    if (!pollRes.ok) {
      throw new Error(`Google Photos 상태 확인 실패 (${pollRes.status})`);
    }

    const updated: PickingSession = await pollRes.json();
    itemsSet = Boolean(updated.mediaItemsSet);
    if (updated.pollingConfig?.pollInterval) {
      pollIntervalMs = parseDurationMs(updated.pollingConfig.pollInterval, pollIntervalMs);
    }

    // If popup was manually closed without selecting anything, do one final check and exit
    if (!itemsSet && popup.closed) {
      const finalCheck = await fetch(`${PHOTOS_PICKER_API}/sessions/${encodeURIComponent(session.id)}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (finalCheck.ok) {
        const finalData: PickingSession = await finalCheck.json();
        if (finalData.mediaItemsSet) {
          itemsSet = true;
          break;
        }
      }
      throw new Error('Google Photos 선택이 완료되지 않고 창이 닫혔습니다.');
    }
  }

  try {
    popup.close();
  } catch {
    // Already closed via /autoclose
  }

  // Fetch paginated picked media items
  onStatus?.('선택한 미디어 목록을 불러오는 중...');
  const pickedItems: PickedMediaItem[] = [];
  let nextPageToken: string | undefined;

  do {
    const url = new URL(`${PHOTOS_PICKER_API}/mediaItems`);
    url.searchParams.set('sessionId', session.id);
    url.searchParams.set('pageSize', '100');
    if (nextPageToken) {
      url.searchParams.set('pageToken', nextPageToken);
    }

    const listRes = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    });

    if (!listRes.ok) {
      throw new Error(`선택된 미디어 조회 실패 (${listRes.status})`);
    }

    const data: ListMediaItemsResponse = await listRes.json();
    if (data.mediaItems?.length) {
      pickedItems.push(...data.mediaItems);
    }
    nextPageToken = data.nextPageToken;
  } while (nextPageToken);

  const clips: MediaClip[] = [];

  for (let i = 0; i < pickedItems.length; i++) {
    const item = pickedItems[i];
    if (!item.mediaFile?.baseUrl) continue;
    const isVideo = item.type === 'VIDEO' || item.mediaFile.mimeType?.startsWith('video/');

    onStatus?.(`미디어 다운로드 중 (${i + 1}/${pickedItems.length})...`);

    // Fetch binary with Authorization: Bearer token to avoid CORS / auth issues on Canvas
    const downloadUrl = isVideo
      ? `${item.mediaFile.baseUrl}=dv`
      : `${item.mediaFile.baseUrl}=w1920-h1920`;

    const blobRes = await fetch(downloadUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal,
    });

    if (!blobRes.ok) {
      console.warn(`Failed to fetch Google Photos media ${item.id}: ${blobRes.status}`);
      continue;
    }

    const blob = await blobRes.blob();
    const objectUrl = URL.createObjectURL(blob);

    // Extract creation time from API metadata (fallback to EXIF if present)
    const rawTimeStr =
      item.mediaMetadata?.creationTime ||
      item.createTime ||
      item.mediaFile.mediaFileMetadata?.creationTime;
    let capturedAt: number | null = rawTimeStr ? Date.parse(rawTimeStr) : null;
    if (capturedAt !== null && Number.isNaN(capturedAt)) {
      capturedAt = null;
    }

    let latitude: number | undefined;
    let longitude: number | undefined;

    if (isVideo) {
      const meta = await extractVideoMetadataFromBlob(blob);
      if (capturedAt === null && meta.capturedAt !== null) {
        capturedAt = meta.capturedAt;
      }
      latitude = meta.latitude;
      longitude = meta.longitude;
    } else {
      const exif = await extractExifFromBlob(blob);
      if (capturedAt === null && exif.capturedAt !== null) {
        capturedAt = exif.capturedAt;
      }
      latitude = exif.latitude;
      longitude = exif.longitude;
    }

    let width = item.mediaFile.mediaFileMetadata?.width ?? 1080;
    let height = item.mediaFile.mediaFileMetadata?.height ?? 1920;
    let naturalDuration: number | undefined;
    let clipStartTime: number | undefined;
    let isAutoHighlight = false;
    let thumbnailUrl = objectUrl;
    let element: HTMLImageElement | HTMLVideoElement | undefined;

    if (isVideo) {
      const videoEl = await loadVideoElement(objectUrl);
      width = videoEl.videoWidth || width;
      height = videoEl.videoHeight || height;
      naturalDuration = Number.isFinite(videoEl.duration) ? videoEl.duration : 3;
      const highlight = await detectVideoHighlightStart(videoEl, 3.0, onStatus);
      clipStartTime = highlight.startTime;
      isAutoHighlight = highlight.isAutoHighlight;
      thumbnailUrl = await createVideoThumbnail(videoEl, clipStartTime + 0.5);
      await seekVideo(videoEl, clipStartTime, 600);
      element = videoEl;
    } else {
      const imgEl = await loadImageElement(objectUrl);
      width = imgEl.naturalWidth || width;
      height = imgEl.naturalHeight || height;
      element = imgEl;
    }

    let location = '';
    if (latitude !== undefined && longitude !== undefined) {
      location = await reverseGeocode(latitude, longitude);
    }

    clips.push({
      id: `gphotos_${item.id}_${Date.now()}_${i}`,
      kind: isVideo ? 'video' : 'photo',
      source: 'google-photos',
      filename: item.mediaFile.filename || `google_photo_${i + 1}.${isVideo ? 'mp4' : 'jpg'}`,
      objectUrl,
      thumbnailUrl,
      mimeType: item.mediaFile.mimeType || (isVideo ? 'video/mp4' : 'image/jpeg'),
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
  }

  // Best-effort cleanup of picker session
  fetch(`${PHOTOS_PICKER_API}/sessions/${encodeURIComponent(session.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => {});

  return clips;
}
