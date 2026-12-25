import { HttpError } from '../../common/errors';

export async function upstream(
  url: string,
  source?: string,
  signal?: AbortSignal,
  range?: string | null,
  redirect: 'follow' | 'manual' = 'follow'
) {
  const host = new URL(url).hostname;
  const label = source ?? (host === 'download.docker.com' ? 'Docker 静态文件源' : host === 'api.github.com' ? 'GitHub Compose API' : 'GitHub Compose 发布页');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  const headers: Record<string, string> = {
    'User-Agent': 'DockerBoost',
    Accept: host === 'api.github.com' ? 'application/vnd.github+json' : '*/*'
  };
  if (range) headers.Range = range;
  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      redirect,
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    });
  } catch (error) {
    console.error(`${label}请求失败`, error);
    throw new HttpError(`${label}连接失败或超时`, 502);
  } finally {
    // Only time out waiting for response headers; binary bodies remain streaming.
    clearTimeout(timer);
  }
  const manualRedirect = redirect === 'manual' && response.status >= 300 && response.status < 400;
  if (!response.ok && !manualRedirect && !(range && response.status === 416)) {
    await response.body?.cancel();
    throw new HttpError(`${label}返回 ${response.status}`, 502);
  }
  return response;
}

export async function streamInstallAsset(request: Request, url: string, source?: string) {
  const range = request.headers.get('range');
  const response = await upstream(url, source, request.signal, range);
  const headers = new Headers({
    'Content-Type': 'application/octet-stream',
    'Cache-Control': response.status === 200 ? 'public, max-age=86400' : 'no-store'
  });
  const size = response.headers.get('content-length');
  if (size && !response.headers.has('content-encoding')) headers.set('Content-Length', size);
  for (const name of ['content-range', 'accept-ranges', 'etag', 'last-modified']) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (headers.has('content-range')) headers.set('Access-Control-Expose-Headers', 'Content-Range');
  return new Response(response.body, { status: response.status, headers });
}
