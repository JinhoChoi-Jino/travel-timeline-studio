/**
 * CHRONOCUT Ultra-Lightweight Cloudflare Worker CORS Proxy for Google Photos Videos
 *
 * Allows pure client-side SPAs to stream Google Photos video downloads (`=dv`)
 * that redirect to `video-downloads.googleusercontent.com` without CORS headers.
 *
 * Security:
 * - Strictly allowlists HTTPS URLs on `*.googleusercontent.com` only (including every redirect hop).
 * - Supports optional `ALLOWED_ORIGINS` Worker environment variable (comma-separated origins,
 *   e.g. `https://jinhochoi-jino.github.io,http://localhost:5173`) to restrict browser callers.
 * - Forwards client's `Authorization` header (and optional `Range` header) only to verified Google hosts.
 * - Streams the upstream response body without buffering in Worker memory.
 *
 * Deploy (Cloudflare Dashboard):
 *   Workers & Pages -> Create Worker -> Paste this file -> Deploy
 *   (Optional) Settings -> Variables -> Add `ALLOWED_ORIGINS`
 *   Then set `VITE_CORS_PROXY_URL=https://<your-worker>.workers.dev`
 */

const MAX_REDIRECT_HOPS = 5;

function resolveCorsHeaders(request, env) {
  const rawAllowed = (env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '').trim();
  const reqOrigin = request.headers.get('Origin') || '';

  let allowOrigin = '*';
  let originAllowed = true;
  if (rawAllowed) {
    const allowedList = rawAllowed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (reqOrigin && allowedList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else if (!reqOrigin) {
      allowOrigin = allowedList[0] || '';
    } else {
      originAllowed = false;
      allowOrigin = '';
    }
  }

  const headers = {
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Content-Range, Accept-Ranges',
    'Access-Control-Max-Age': '86400',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
    if (allowOrigin !== '*') {
      headers['Vary'] = 'Origin';
    }
  }
  return { headers, originAllowed };
}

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

function jsonError(status, message, corsHeaders) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export default {
  async fetch(request, env) {
    const { headers: corsHeaders, originAllowed } = resolveCorsHeaders(request, env);

    if (!originAllowed) {
      return jsonError(403, 'Origin not allowed.', corsHeaders);
    }

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders,
      });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonError(405, 'Method not allowed. Use GET or HEAD.', corsHeaders);
    }

    const reqUrl = new URL(request.url);
    const targetUrl = reqUrl.searchParams.get('url');

    if (!targetUrl) {
      return jsonError(400, 'Missing required query parameter: url', corsHeaders);
    }

    if (!isAllowedGooglePhotosHost(targetUrl)) {
      return jsonError(
        403,
        'Forbidden target host. Only *.googleusercontent.com HTTPS URLs are allowed.',
        corsHeaders
      );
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
      // Manually follow redirects and re-verify every hop so Authorization NEVER leaves *.googleusercontent.com
      let currentUrl = targetUrl;
      let upstreamResponse = null;

      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
        upstreamResponse = await fetch(currentUrl, {
          method: request.method,
          headers: upstreamHeaders,
          redirect: 'manual',
        });

        if (
          upstreamResponse.status >= 300 &&
          upstreamResponse.status < 400 &&
          upstreamResponse.headers.has('Location')
        ) {
          const nextUrl = new URL(upstreamResponse.headers.get('Location'), currentUrl).toString();
          if (!isAllowedGooglePhotosHost(nextUrl)) {
            return jsonError(403, 'Blocked redirect to non-allowlisted host.', corsHeaders);
          }
          currentUrl = nextUrl;
          continue;
        }
        break;
      }

      const responseHeaders = new Headers();
      for (const [k, v] of Object.entries(corsHeaders)) {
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
        `Upstream fetch failed: ${err instanceof Error ? err.message : String(err)}`,
        corsHeaders
      );
    }
  },
};
