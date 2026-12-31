import { proxySourceSegment } from '../../../common/image-syntax.js';
import type { Env } from '../../common/types';
import { registryFetch, publicFetchFromSource, raceSources, proxyHeaders, passthrough } from '../../common/registry';
import { registrySources } from '../../common/sources';
import { HttpError } from '../../common/errors';

export async function registryProxyResponse(request: Request, env: Env) {
  const url = new URL(request.url);
  const sources = registrySources(env);
  const host = url.searchParams.get('source');
  let path = url.pathname;
  let source;
  if (path.startsWith('/v2/r/')) {
    const match = path.match(/^\/v2\/r\/([^/]+)(\/.*)$/);
    if (!match) throw new HttpError('无效的镜像源路径', 400);
    source = sources.find(item => proxySourceSegment(item.host) === match[1]);
    if (!source) throw new HttpError('不支持的镜像源', 400);
    if (host !== null && host !== source.host) throw new HttpError('路径与查询参数的镜像源不一致', 400);
    path = '/v2' + match[2];
  } else if (host && host !== 'auto') {
    source = sources.find(item => item.host === host);
    if (!source) throw new HttpError('不支持的镜像源', 400);
  }
  url.searchParams.delete('source');
  // Browser version identity affects the local cache key, not Registry requests.
  url.searchParams.delete('version');
  const readOnly = ['GET', 'HEAD'].includes(request.method);
  const init = { method: request.method, headers: proxyHeaders(request), body: readOnly ? undefined : request.body, signal: request.signal };
  const target = path + url.search;
  const response = source ? await publicFetchFromSource(source, target, init)
    : readOnly ? (await raceSources(sources, init, target)).response
    : await registryFetch(sources[0], target, init);
  const result = passthrough(response);
  // Digest-addressed full blobs are immutable; cache successful 200 reads in the browser,
  // while keeping 206 partial ranges uncached so resumed byte offsets never collide in HTTP caches.
  const upstreamPolicy = response.headers.get('cache-control') || '';
  const digestBlob = readOnly && /\/blobs\/sha256:[a-f0-9]{64}$/.test(path);
  if (digestBlob && response.status === 200 && !/\b(no-store|no-cache)\b/i.test(upstreamPolicy)) {
    result.headers.set('cache-control', 'private, max-age=86400');
  } else if (digestBlob && response.status === 206) {
    result.headers.set('cache-control', 'no-store');
  } else if (upstreamPolicy) {
    result.headers.set('cache-control', upstreamPolicy);
  }
  return result;
}
