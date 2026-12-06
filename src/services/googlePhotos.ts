import type { MediaClip } from '../types/timeline';
import {
  decodeResizedImageSource,
  extractExifFromBlob,
  loadImageElement,
  prepareVideoFromBlob,
} from './mediaProcessor';
import { getCorsProxyUrl } from './googleAuth';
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

export interface GooglePhotosPickResult {
  clips: MediaClip[];
  corsFallbackVideoCount: number;
  failedCount: number;
}

function parseDurationMs(durationStr?: string, fallbackMs = 3000): number {
  if (!durationStr) return fallbackMs;
  const match = durationStr.match(/^([\d.]+)s$/i);
  if (!match) return fallbackMs;
  const ms = Math.round(parseFloat(match[1]) * 1000);
  return Math.min(Math.max(ms, 2000), 8000);
}

function buildProxiedUrl(proxyBase: string, targetUrl: string): string {
  const trimmed = proxyBase.trim().replace(/\/+$/, '');
  const sep = trimmed.includes('?') ? '&' : '?';
  return `${trimmed}${sep}url=${encodeURIComponent(targetUrl)}`;
}

/**
 * Fetch a Google Photos Picker API video binary (`=dv`).
 * - When `VITE_CORS_PROXY_URL` (or runtime proxy URL) is configured, routes through
 *   `${proxyUrl}?url=${encodeURIComponent(videoUrl)}` forwarding `Authorization: Bearer <token>`
 *   to bypass `video-downloads.googleusercontent.com` CORS redirect blocks.
 * - Falls back to direct fetch if proxy is unset or fails; returns null so caller can fall back to still frame.
 */
async function tryFetchGooglePhotosVideoBlob(
  baseUrl: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<Blob | null> {
  const proxyUrl = getCorsProxyUrl();
  const videoCandidates = [`${baseUrl}=dv`, `${baseUrl}=m22`, `${baseUrl}=m18`];

  const requestUrls: string[] = [];
  if (proxyUrl) {
    // Primary: Cloudflare Worker CORS Proxy with =dv first
    for (const vUrl of videoCandidates) {
      requestUrls.push(buildProxiedUrl(proxyUrl, vUrl));
    }
  }
  // Direct fallback if proxy is not configured or unavailable
  for (const vUrl of videoCandidates) {
    requestUrls.push(vUrl);
  }

  for (const url of requestUrls) {
    if (signal?.aborted) throw new Error('Google Photos 불러오기가 취소되었습니다.');
    try {
      const res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal,
      });
      if (!res.ok) continue;
      const blob = await res.blob();
      // Reject HTML/JSON error pages or tiny empty payloads
      if (
        blob.size > 1024 &&
        !blob.type.startsWith('text/') &&
        !blob.type.includes('application/json')
      ) {
        return blob;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Likely CORS redirect block ("Load failed" on Safari / "Failed to fetch" on Chrome)
      continue;
    }
  }
  return null;
}

/**
 * Full Google Photos Picker API v1 flow:
 * 1. POST /v1/sessions -> open pickerUri popup
 * 2. Poll GET /v1/sessions/{id} until mediaItemsSet === true
 * 3. GET /v1/mediaItems?sessionId={id}
 * 4. Fetch each media item binary with Authorization: Bearer <token> -> Object URL
 * 5. Videos go through 3-stage .MOV/HEVC loader (+ graceful high-res `-no` poster fallback if CORS blocks `=dv`)
 */
export async function pickFromGooglePhotos(
  accessToken: string,
  options?: {
    onStatus?: (message: string) => void;
    signal?: AbortSignal;
  }
): Promise<GooglePhotosPickResult> {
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

  let corsFallbackVideoCount = 0;
  let failedCount = 0;
  let completedCount = 0;
  const totalCount = pickedItems.length;

  onStatus?.(`Google Photos 미디어 ${totalCount}개 병렬 다운로드 중...`);

  const results = await Promise.all(
    pickedItems.map(async (item, i): Promise<MediaClip | null> => {
      if (!item.mediaFile?.baseUrl) return null;

      const filename =
        item.mediaFile.filename ||
        `google_media_${i + 1}.${item.type === 'VIDEO' ? 'mov' : 'jpg'}`;
      const isVideo =
        item.type === 'VIDEO' ||
        Boolean(item.mediaFile.mimeType?.startsWith('video/')) ||
        /\.(mov|mp4|m4v|webm)$/i.test(filename);

      // Extract creation time from API metadata directly (zero binary scan needed!)
      const rawTimeStr =
        item.mediaMetadata?.creationTime ||
        item.createTime ||
        item.mediaFile.mediaFileMetadata?.creationTime;
      let capturedAt: number | null = rawTimeStr ? Date.parse(rawTimeStr) : null;
      if (capturedAt !== null && Number.isNaN(capturedAt)) {
        capturedAt = null;
      }

      try {
        if (isVideo) {
          const videoBlob = await tryFetchGooglePhotosVideoBlob(
            item.mediaFile.baseUrl,
            accessToken,
            signal
          );

          if (videoBlob) {
            const prepared = await prepareVideoFromBlob(
              videoBlob,
              filename,
              undefined,
              onStatus
            );

            return {
              id: `gphotos_${item.id}_${Date.now()}_${i}`,
              kind: 'video',
              source: 'google-photos',
              filename,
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
              location: '',
              element: prepared.element,
            };
          }

          // CORS fallback: fetch clean full-HD poster frame without play-button overlay (`=w1920-h1920-no`)
          const posterRes = await fetch(`${item.mediaFile.baseUrl}=w1920-h1920-no`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal,
          });
          if (!posterRes.ok) {
            failedCount++;
            return null;
          }
          const posterBlob = await posterRes.blob();
          const posterUrl = URL.createObjectURL(posterBlob);
          const imgEl = await loadImageElement(posterUrl);
          corsFallbackVideoCount++;

          return {
            id: `gphotos_${item.id}_${Date.now()}_${i}`,
            kind: 'photo',
            source: 'google-photos',
            filename,
            objectUrl: posterUrl,
            thumbnailUrl: posterUrl,
            mimeType: 'image/jpeg',
            width: imgEl.naturalWidth || item.mediaFile.mediaFileMetadata?.width || 1080,
            height: imgEl.naturalHeight || item.mediaFile.mediaFileMetadata?.height || 1920,
            isCorsVideoFallback: true,
            capturedAt,
            isTimeUnknown: capturedAt === null,
            location: '',
            element: imgEl,
          };
        } else {
          const blobRes = await fetch(`${item.mediaFile.baseUrl}=w1920-h1920`, {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            signal,
          });

          if (!blobRes.ok) {
            failedCount++;
            return null;
          }

          const blob = await blobRes.blob();
          const objectUrl = URL.createObjectURL(blob);

          const [exif, decoded] = await Promise.all([
            extractExifFromBlob(blob),
            decodeResizedImageSource(blob, objectUrl, 1920),
          ]);

          const finalUrl = decoded.resizedUrl ?? objectUrl;
          if (decoded.resizedUrl && objectUrl.startsWith('blob:')) {
            URL.revokeObjectURL(objectUrl);
          }

          if (capturedAt === null && exif.capturedAt !== null) {
            capturedAt = exif.capturedAt;
          }

          const location =
            exif.latitude !== undefined && exif.longitude !== undefined
              ? await reverseGeocode(exif.latitude, exif.longitude)
              : '';

          return {
            id: `gphotos_${item.id}_${Date.now()}_${i}`,
            kind: 'photo',
            source: 'google-photos',
            filename,
            objectUrl: finalUrl,
            thumbnailUrl: finalUrl,
            mimeType: decoded.resizedUrl ? 'image/jpeg' : item.mediaFile.mimeType || 'image/jpeg',
            width: decoded.width || item.mediaFile.mediaFileMetadata?.width || 1080,
            height: decoded.height || item.mediaFile.mediaFileMetadata?.height || 1920,
            capturedAt,
            isTimeUnknown: capturedAt === null,
            latitude: exif.latitude,
            longitude: exif.longitude,
            location,
            element: decoded.element,
          };
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        console.error(`Failed to load Google Photos item ${filename}:`, err);
        failedCount++;
        return null;
      } finally {
        completedCount++;
        onStatus?.(`Google Photos 미디어 병렬 불러오기 (${completedCount}/${totalCount})...`);
      }
    })
  );

  const clips = results.filter((c): c is MediaClip => c !== null);

  // Best-effort cleanup of picker session
  fetch(`${PHOTOS_PICKER_API}/sessions/${encodeURIComponent(session.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  }).catch(() => {});

  return { clips, corsFallbackVideoCount, failedCount };
}
