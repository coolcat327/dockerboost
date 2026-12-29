import type { Env } from '../../common/types';
import { OCI_ACCEPT, selectPlatform } from '../../../common/image-manifest.js';
import { registryManifestFetch, registryPublicFetch } from '../../common/registry';
import { HttpError } from '../../common/errors';
import { registrySources, registrySource, sourceFrom, AUTO_SOURCE } from '../../common/sources';
import { imageTarget, repositoryFor, validPlatform } from '../../../common/image-syntax.js';

type Descriptor = { mediaType: string; digest: string; size: number; platform?: { os?: string; architecture?: string; variant?: string } };
export type Manifest = { schemaVersion: number; mediaType?: string; config?: Descriptor; layers?: Descriptor[]; manifests?: Descriptor[] };
type ImageConfig = { os?: string; architecture?: string; variant?: string };

function upstreamError(response: Response, message: string) {
  const { status, body } = response;
  void body?.cancel().catch(() => {});
  return new HttpError(message, status === 404 ? 404 : status === 504 ? 504 : 502);
}

export function requestedImage(url: URL, env: Env) {
  const sources = registrySources(env);
  const input = (url.searchParams.get('image') || '').trim().replace(/^https?:\/\//, '');
  try {
    const { source, repo, reference, display, original } = imageTarget(input, sources, { source: sourceFrom(url) });
    const candidates = source === AUTO_SOURCE && !repo.includes('/')
      ? sources.filter(item => !item.requiresNamespace) : sources;
    if (!candidates.length) throw new Error('镜像源需要完整的命名空间/镜像名');
    return { sources: candidates, source, image: { repo, reference, display }, display: original };
  } catch (error) {
    throw new HttpError(error instanceof Error ? error.message : '无效的镜像名', 400);
  }
}

export async function fetchImageManifest(requested: ReturnType<typeof requestedImage>, signal: AbortSignal) {
  const { sources, source, image, display } = requested;
  const response = await registryManifestFetch(sources,
    candidate => `/v2/${repositoryFor(image.repo, candidate)}/manifests/${image.reference}`,
    { headers: { accept: OCI_ACCEPT }, signal }, source);
  if (!response.ok) throw upstreamError(response, `镜像仓库返回 ${response.status}`);
  const resolvedSource = response.headers.get('x-dockerboost-source') || source;
  const winner = registrySource(sources, resolvedSource);
  const repository = repositoryFor(image.repo, winner);
  response.headers.delete('x-dockerboost-fallback');
  if (source === AUTO_SOURCE && winner.naming !== 'docker-hub' && sources.some(item => item.naming === 'docker-hub')) {
    response.headers.set('x-dockerboost-fallback', '1');
  }
  return { response, sources, source: resolvedSource, repository, image, display };
}

type ImageManifest = Awaited<ReturnType<typeof fetchImageManifest>>;

function parsePlatform(value: string) {
  if (!validPlatform(value)) throw new HttpError("无效的目标架构", 400);
  const [os, architecture, variant] = value.split("/");
  return { os, architecture, variant };
}

export function platformName(platform: NonNullable<Descriptor["platform"]>) {
  return [platform.os, platform.architecture, platform.variant].filter(Boolean).join("/");
}

export async function directManifestPlatform({ sources, repository, source }: ImageManifest, manifest: Manifest, signal: AbortSignal) {
  if (!manifest.config) return undefined;
  try {
    const response = await registryPublicFetch(sources, `/v2/${repository}/blobs/${manifest.config.digest}`, { signal }, source);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return undefined;
    }
    const config = await response.json<ImageConfig>();
    return config?.os && config.architecture ? config : undefined;
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
}

export async function resolveImage(url: URL, env: Env, signal: AbortSignal) {
  const requested = requestedImage(url, env);
  const requestedPlatform = url.searchParams.get('platform') || 'linux/amd64';
  const platform = parsePlatform(requestedPlatform);
  const result = await fetchImageManifest(requested, signal);
  const { response: manifestResponse, sources, repository, source, image, display } = result;
  let manifest = await manifestResponse.json<Manifest>();
  let resolvedPlatform = requestedPlatform;
  let platformVerified = false;
  if (manifest.manifests) {
    const descriptor = selectPlatform(manifest.manifests, platform);
    if (!descriptor) throw new HttpError(`未找到 ${requestedPlatform} 平台镜像`, 404);
    resolvedPlatform = platformName(descriptor.platform!);
    platformVerified = true;
    const response = await registryPublicFetch(sources, `/v2/${repository}/manifests/${descriptor.digest}`, { headers: { accept: OCI_ACCEPT }, signal }, source);
    if (!response.ok) throw upstreamError(response, `无法解析镜像平台 (${response.status})`);
    manifest = await response.json<Manifest>();
  } else {
    const directPlatform = await directManifestPlatform(result, manifest, signal);
    if (directPlatform && (directPlatform.os !== platform.os || directPlatform.architecture !== platform.architecture
      || (platform.variant && directPlatform.variant !== platform.variant))) throw new HttpError(`未找到 ${platformName(platform)} 平台镜像`, 404);
    if (directPlatform) { resolvedPlatform = platformName(directPlatform); platformVerified = true; }
  }
  if (!manifest.config || !Array.isArray(manifest.layers)) throw new HttpError("该镜像不是可导出的 OCI 镜像", 422);
  return { manifest: { config: manifest.config, layers: manifest.layers }, platform: resolvedPlatform, platformVerified, source, repository, image, display };
}
