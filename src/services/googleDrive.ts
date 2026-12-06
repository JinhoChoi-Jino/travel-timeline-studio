import type { DriveUploadResult } from '../types/timeline';

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const TARGET_FOLDER_NAME = 'Travel_Timeline_Videos';
const MULTIPART_MAX_BYTES = 5 * 1024 * 1024; // Google Drive multipart upload limit: 5 MB

interface DriveFileItem {
  id: string;
  name: string;
  size?: string;
  webViewLink?: string;
}

/**
 * Find or create `Travel_Timeline_Videos` folder in the user's Google Drive root.
 */
async function ensureTimelineFolder(accessToken: string): Promise<string> {
  const query = `name='${TARGET_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false`;
  const listUrl = `${DRIVE_API}?q=${encodeURIComponent(query)}&fields=files(id,name)&spaces=drive`;

  const listRes = await fetch(listUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    throw new Error(`Google Drive 폴더 확인 실패 (${listRes.status}): ${errText || listRes.statusText}`);
  }

  const listData: { files?: DriveFileItem[] } = await listRes.json();
  if (listData.files && listData.files.length > 0) {
    return listData.files[0].id;
  }

  // Create folder in root
  const createRes = await fetch(`${DRIVE_API}?fields=id,name`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: TARGET_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Travel_Timeline_Videos 폴더 생성 실패 (${createRes.status}): ${errText || createRes.statusText}`);
  }

  const created: DriveFileItem = await createRes.json();
  return created.id;
}

/**
 * Upload using Google Drive API v3 Resumable Upload (`uploadType=resumable`).
 * Required by Google Drive for binary video files larger than 5 MB so MP4 bytes
 * are never truncated or corrupted by multipart framing.
 */
async function uploadResumable(
  accessToken: string,
  folderId: string,
  mp4Blob: Blob,
  fileName: string
): Promise<DriveFileItem> {
  const initRes = await fetch(
    `${DRIVE_UPLOAD_API}?uploadType=resumable&fields=id,name,size,webViewLink`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/mp4',
        'X-Upload-Content-Length': String(mp4Blob.size),
      },
      body: JSON.stringify({
        name: fileName,
        mimeType: 'video/mp4',
        parents: [folderId],
      }),
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(`Resumable 업로드 세션 생성 실패 (${initRes.status}): ${errText || initRes.statusText}`);
  }

  const sessionUri = initRes.headers.get('Location');
  if (!sessionUri) {
    throw new Error('NO_LOCATION_HEADER');
  }

  const putRes = await fetch(sessionUri, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
    },
    body: mp4Blob,
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(`Google Drive 영상 업로드 실패 (${putRes.status}): ${errText || putRes.statusText}`);
  }

  return putRes.json();
}

/**
 * Upload using Google Drive API v3 Multipart Upload (`uploadType=multipart`) for <= 5 MB files.
 */
async function uploadMultipart(
  accessToken: string,
  folderId: string,
  mp4Blob: Blob,
  fileName: string
): Promise<DriveFileItem> {
  const boundary = `chronocut_mp4_boundary_${Date.now()}`;
  const metadata = {
    name: fileName,
    mimeType: 'video/mp4',
    parents: [folderId],
  };

  const metadataPart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: video/mp4\r\n\r\n`;

  const closingPart = `\r\n--${boundary}--`;

  const multipartBody = new Blob([metadataPart, mp4Blob, closingPart], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const uploadUrl = `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,size,webViewLink`;
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '');
    throw new Error(`Google Drive 업로드 실패 (${uploadRes.status}): ${errText || uploadRes.statusText}`);
  }

  return uploadRes.json();
}

/**
 * Upload an MP4 Blob into Drive root/Travel_Timeline_Videos.
 * Uses `uploadType=resumable` for MP4s > 5 MB (Google Drive official limit for multipart is 5 MB)
 * and `uploadType=multipart` for <= 5 MB files.
 */
export async function uploadMp4ToGoogleDrive(
  accessToken: string,
  mp4Blob: Blob,
  fileName: string,
  onStatus?: (message: string) => void
): Promise<DriveUploadResult> {
  onStatus?.(`Google Drive에서 '${TARGET_FOLDER_NAME}' 폴더 확인 중...`);
  const folderId = await ensureTimelineFolder(accessToken);

  const sizeMb = (mp4Blob.size / (1024 * 1024)).toFixed(2);
  let uploaded: DriveFileItem;

  if (mp4Blob.size > MULTIPART_MAX_BYTES) {
    onStatus?.(`'${fileName}' (${sizeMb}MB) Resumable 업로드 중...`);
    try {
      uploaded = await uploadResumable(accessToken, folderId, mp4Blob, fileName);
    } catch (err) {
      if (err instanceof Error && err.message === 'NO_LOCATION_HEADER') {
        onStatus?.(`'${fileName}' 멀티파트 업로드 중...`);
        uploaded = await uploadMultipart(accessToken, folderId, mp4Blob, fileName);
      } else {
        throw err;
      }
    }
  } else {
    onStatus?.(`'${fileName}' (${sizeMb}MB) 멀티파트 업로드 중...`);
    uploaded = await uploadMultipart(accessToken, folderId, mp4Blob, fileName);
  }

  const webViewLink =
    uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`;

  return {
    fileId: uploaded.id,
    fileName: uploaded.name || fileName,
    webViewLink,
    folderId,
  };
}
