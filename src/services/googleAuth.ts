export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

const CLIENT_ID_STORAGE_KEY = 'chronocut_google_client_id';
const CORS_PROXY_STORAGE_KEY = 'chronocut_cors_proxy_url';

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: { type: string; message?: string }) => void;
          }) => GoogleTokenClient;
          revoke: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: '' | 'consent' | 'select_account' }) => void;
}

/** Resolve Client ID from VITE_GOOGLE_CLIENT_ID env var or optional local override */
export function getGoogleClientId(): string {
  const envId = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ?? '';
  if (envId) return envId;
  try {
    return localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function saveRuntimeGoogleClientId(clientId: string): void {
  try {
    const trimmed = clientId.trim();
    if (trimmed) {
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Enforce HTTPS for any proxy URL that receives an OAuth Bearer token
 * (permits http://localhost and http://127.0.0.1 only for local development).
 */
function normalizeSafeProxyUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return '';
    const isLocalDev =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalDev) {
      return '';
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** Resolve Cloudflare Worker CORS Proxy URL from VITE_CORS_PROXY_URL or optional local override */
export function getCorsProxyUrl(): string {
  const envUrl = normalizeSafeProxyUrl(
    (import.meta.env.VITE_CORS_PROXY_URL as string | undefined) ?? ''
  );
  if (envUrl) return envUrl;
  try {
    return normalizeSafeProxyUrl(localStorage.getItem(CORS_PROXY_STORAGE_KEY) ?? '');
  } catch {
    return '';
  }
}

export function saveRuntimeCorsProxyUrl(proxyUrl: string): void {
  try {
    const safeUrl = normalizeSafeProxyUrl(proxyUrl);
    if (safeUrl) {
      localStorage.setItem(CORS_PROXY_STORAGE_KEY, safeUrl);
    } else {
      localStorage.removeItem(CORS_PROXY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

async function waitForGisLoaded(timeoutMs = 8000): Promise<void> {
  if (window.google?.accounts?.oauth2) return;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 120));
    if (window.google?.accounts?.oauth2) return;
  }
  throw new Error('Google Identity Services 스크립트를 불러오지 못했습니다. 네트워크 연결을 확인해주세요.');
}

/**
 * Request an OAuth 2.0 access token via Google Identity Services (GIS) Token Client.
 */
export async function requestGoogleAccessToken(
  clientId: string,
  prompt: '' | 'consent' | 'select_account' = 'select_account'
): Promise<{ accessToken: string; expiresAt: number }> {
  const cleanId = clientId.trim();
  if (!cleanId) {
    throw new Error('Google OAuth Client ID가 설정되지 않았습니다.');
  }

  await waitForGisLoaded();

  return new Promise((resolve, reject) => {
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) {
      reject(new Error('Google OAuth 클라이언트를 초기화할 수 없습니다.'));
      return;
    }

    const tokenClient = oauth2.initTokenClient({
      client_id: cleanId,
      scope: GOOGLE_OAUTH_SCOPES,
      callback: (resp: GoogleTokenResponse) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google 인증이 취소되었습니다.'));
          return;
        }
        const expiresAt = Date.now() + Math.max((resp.expires_in || 3600) - 60, 60) * 1000;
        resolve({
          accessToken: resp.access_token,
          expiresAt,
        });
      },
      error_callback: (err) => {
        if (err.type === 'popup_closed') {
          reject(new Error('로그인 팝업이 닫혔습니다.'));
        } else if (err.type === 'popup_failed_to_open') {
          reject(new Error('브라우저에서 팝업이 차단되었습니다. 팝업 차단을 해제해주세요.'));
        } else {
          reject(new Error(err.message || `Google 로그인 오류 (${err.type})`));
        }
      },
    });

    tokenClient.requestAccessToken({ prompt });
  });
}

export function revokeGoogleToken(accessToken: string): void {
  try {
    window.google?.accounts?.oauth2?.revoke(accessToken);
  } catch {
    // Non-fatal
  }
}
