import { archiveFilename } from '../../../common/archive-filename.js';
import { HttpError } from '../../common/errors';
import { jsonResponse } from '../../common/http';
import type { Env } from '../../common/types';
import { inspectBlobs } from '../../../common/image-manifest.js';
import { type Manifest, directManifestPlatform, fetchImageManifest, platformName, requestedImage, resolveImage } from './resolve';

export async function inspectImageResponse(request: Request, env: Env) {
  const { manifest, platform, source, image } = await resolveImage(new URL(request.url), env, request.signal);
  return jsonResponse({ image: image.display, layers: manifest.layers.length, platform, source, sizeBytes: inspectBlobs(manifest).total });
}

export async function downloadPlanResponse(request: Request, env: Env) {
  const { manifest, platform, platformVerified, source, repository, display } = await resolveImage(new URL(request.url), env, request.signal);
  if (!platformVerified) throw new HttpError('无法确认镜像架构，请重试', 502);
  if (inspectBlobs(manifest).error) throw new HttpError('镜像清单包含无效、大小冲突或总大小超限的 blob 描述符', 502);
  return jsonResponse({
    image: display, repository, source, platform, filename: archiveFilename(display, platform),
    config: manifest.config, layers: manifest.layers
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function platformResponse(request: Request, env: Env) {
  const url = new URL(request.url);
  const result = await fetchImageManifest(requestedImage(url, env), request.signal);
  const { response } = result;
  // The client shares metadata with a bounded lifetime. Never reuse stale HTTP responses.
  response.headers.set('cache-control', 'no-store');
  const manifest = await response.clone().json<Manifest>().catch(() => undefined);
  if (!manifest?.config || Array.isArray(manifest.manifests)) return response;

  const config = await directManifestPlatform(result, manifest, request.signal);
  if (!config) return response;

  const headers = new Headers(response.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('etag');
  void response.body?.cancel().catch(() => {});
  return jsonResponse({ ...manifest, platforms: [platformName(config)] }, { headers });
}
