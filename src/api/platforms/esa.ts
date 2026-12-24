import { createApiApp } from '../app';
import type { Env } from '../common/types';

interface EsaEnv extends Env {
  Assets?: { fetch(request: Request): Promise<Response> };
}

const app = createApiApp(async (request, env) => {
  const assets = (env as EsaEnv).Assets;
  if (!assets) return new Response('Static assets binding unavailable', { status: 503 });
  // Never use the static asset fallback for Registry requests (including unknown paths).
  const { pathname } = new URL(request.url);
  if (pathname === '/v2' || pathname.startsWith('/v2/')) return new Response('Not Found', { status: 404 });
  const response = await assets.fetch(request);
  if (!response.ok && response.status !== 304) return response;
  const headers = new Headers(response.headers);
  // ESA does not document Cloudflare's _headers format; preserve the existing page policy.
  if (pathname === '/' || pathname === '/index.html') {
    headers.set('Cache-Control', 'no-cache');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
    headers.set('Content-Security-Policy', "object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    headers.set('X-Frame-Options', 'SAMEORIGIN');
  } else if (pathname.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    return response;
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
});

export default {
  // ESA's variable API uses (request, context, env); its Assets example uses
  // (request, env). Prefer the explicit third argument in the current runtime.
  fetch(request: Request, context: unknown, env?: EsaEnv) {
    return app.fetch(request, env ?? (context as EsaEnv | undefined) ?? {});
  },
};
