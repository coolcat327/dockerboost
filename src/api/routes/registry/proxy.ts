import type { Env } from '../../common/types';
import { registryFetch, registryPublicFetch, proxyHeaders, passthrough } from '../../common/registry';
import { registrySources, sourceProxyTarget } from '../../common/sources';
import { HttpError } from '../../common/errors';

export async function registryProxyResponse(request: Request, env: Env) {
  const url = new URL(request.url);
  const sources = registrySources(env);
  const proxy = sourceProxyTarget(sources, url.pathname);
  if (proxy.source && url.searchParams.has('source') && url.searchParams.get('source') !== proxy.source) {
    throw new HttpError('路径与查询参数的镜像源不一致', 400);
  }
  const source = url.searchParams.get('source') || proxy.source;
  url.searchParams.delete('source');
  // Browser version identity affects the local cache key, not Registry requests.
  url.searchParams.delete('version');
  const readOnly = ['GET', 'HEAD'].includes(request.method);
  const init = { method: request.method, headers: proxyHeaders(request), body: readOnly ? undefined : request.body, signal: request.signal };
  const response = readOnly || source
    ? await registryPublicFetch(sources, proxy.path + url.search, init, source)
    : await registryFetch(sources[0], proxy.path + url.search, init);
  const result = passthrough(response);
  // Digest-addressed full blobs are immutable; cache successful 200 reads in the browser,
  // while keeping 206 partial ranges uncached so resumed byte offsets never collide in HTTP caches.
  const upstreamPolicy = response.headers.get('cache-control') || '';
  const digestBlob = readOnly && /\/blobs\/sha256:[a-f0-9]{64}$/.test(proxy.path);
  if (digestBlob && response.status === 200 && !/\b(no-store|no-cache)\b/i.test(upstreamPolicy)) {
    result.headers.set('cache-control', 'private, max-age=86400');
  } else if (digestBlob && response.status === 206) {
    result.headers.set('cache-control', 'no-store');
  } else if (upstreamPolicy) {
    result.headers.set('cache-control', upstreamPolicy);
  }
  return result;
}
