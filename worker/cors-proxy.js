/**
 * CHRONOCUT Ultra-Lightweight Cloudflare Worker CORS Proxy for Google Photos Videos
 *
 * Allows pure client-side SPAs to stream Google Photos video downloads (`=dv`)
 * that redirect to `video-downloads.googleusercontent.com` without CORS headers.
 *
 * Security:
 * - Strictly allowlists HTTPS URLs on `*.googleusercontent.com` only.
 * - Forwards client's `Authorization` header (and optional `Range` header) cleanly.
 * - Streams the upstream response body without buffering in Worker memory.
 *
 * Deploy (Cloudflare Dashboard):
 *   Workers & Pages -> Create Worker -> Paste this file -> Deploy
 *   Then set `VITE_CORS_PROXY_URL=https://<your-worker>.workers.dev`
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Content-Range, Accept-Ranges',
  'Access-Control-Max-Age': '86400',
};

function isAllowedGooglePhotosHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com');
  } catch {
    return false;
  }
}

function jsonError(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export default {
  async fetch(request) {
    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
      });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonError(405, 'Method not allowed. Use GET or HEAD.');
    }

    const reqUrl = new URL(request.url);
    const targetUrl = reqUrl.searchParams.get('url');

    if (!targetUrl) {
      return jsonError(400, 'Missing required query parameter: url');
    }

    if (!isAllowedGooglePhotosHost(targetUrl)) {
      return jsonError(403, 'Forbidden target host. Only *.googleusercontent.com HTTPS URLs are allowed.');
    }

    const upstreamHeaders = new Headers();
    const authHeader = request.headers.get('Authorization');
    if (authHeader) {
      upstreamHeaders.set('Authorization', authHeader);
    }
    const rangeHeader = request.headers.get('Range');
    if (rangeHeader) {
      upstreamHeaders.set('Range', rangeHeader);
    }

    try {
      const upstreamResponse = await fetch(targetUrl, {
        method: request.method,
        headers: upstreamHeaders,
        redirect: 'follow',
      });

      const responseHeaders = new Headers();
      for (const [k, v] of Object.entries(CORS_HEADERS)) {
        responseHeaders.set(k, v);
      }

      const passthroughHeaders = [
        'Content-Type',
        'Content-Length',
        'Content-Range',
        'Accept-Ranges',
        'Cache-Control',
        'ETag',
      ];
      for (const name of passthroughHeaders) {
        const val = upstreamResponse.headers.get(name);
        if (val) {
          responseHeaders.set(name, val);
        }
      }

      // Stream response body directly without buffering
      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders,
      });
    } catch (err) {
      return jsonError(
        502,
        `Upstream fetch failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  },
};
