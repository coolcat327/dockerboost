import { HttpError } from '../../common/errors';

export async function upstream(url: string, source?: string, signal?: AbortSignal) {
  const host = new URL(url).hostname;
  const label = source ?? (host === 'download.docker.com' ? 'Docker 静态文件源' : host === 'api.github.com' ? 'GitHub Compose API' : 'GitHub Compose 发布页');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': 'DockerBoost', Accept: host === 'api.github.com' ? 'application/vnd.github+json' : '*/*' },
      redirect: 'follow',
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    });
  } catch (error) {
    console.error(`${label}请求失败`, error);
    throw new HttpError(`${label}连接失败或超时`, 502);
  } finally {
    // Only time out waiting for response headers; binary bodies remain streaming.
    clearTimeout(timer);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(`${label}返回 ${response.status}`, 502);
  }
  return response;
}
