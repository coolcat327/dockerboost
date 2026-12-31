import type { Env, RegistrySource } from '../../common/types';
import { OCI_ACCEPT, selectPlatform } from '../../../common/image-manifest.js';
import { publicFetchFromSource, raceSources } from '../../common/registry';
import { HttpError } from '../../common/errors';
import { registrySources } from '../../common/sources';
import { imageTarget, repositoryFor, validPlatform } from '../../../common/image-syntax.js';

type Descriptor = { mediaType: string; digest: string; size: number; platform?: { os?: string; architecture?: string; variant?: string } };
export type Manifest = { schemaVersion: number; mediaType?: string; config?: Descriptor; layers?: Descriptor[]; manifests?: Descriptor[] };
type ImageConfig = { os?: string; architecture?: string; variant?: string };

function upstreamError(response: Response, message: string) {
  const { status, body } = response;
  void body?.cancel().catch(() => {});
  return new HttpError(message, status === 404 ? 404 : status === 504 ? 504 : 502);
}

export async function fetchImageManifest(url: URL, env: Env, signal: AbortSignal) {
  const sources = registrySources(env);
  const input = (url.searchParams.get('image') || '').trim().replace(/^https?:\/\//, '');
  let image;
  try {
    image = imageTarget(input, sources, { source: url.searchParams.get('source') || 'auto' });
  } catch (error) {
    throw new HttpError(error instanceof Error ? error.message : '无效的镜像名', 400);
  }
  const { repo, reference, pinned } = image;
  const candidates = pinned || repo.includes('/') ? sources : sources.filter(item => !item.requiresNamespace);
  if (!candidates.length) throw new HttpError('镜像源需要完整的命名空间/镜像名', 400);
  const path = (source: RegistrySource) => `/v2/${repositoryFor(repo, source)}/manifests/${reference}`;
  const init = { headers: { accept: OCI_ACCEPT }, signal };
  const { source, response } = pinned
    ? { source: pinned, response: await publicFetchFromSource(pinned, path(pinned), init) }
    : await raceSources(candidates, init, path);
  if (!source || !response.ok) throw upstreamError(response, `镜像仓库返回 ${response.status}`);
  const fallback = !pinned && source.naming !== 'docker-hub' && candidates.some(item => item.naming === 'docker-hub');
  return { response, source, repository: repositoryFor(repo, source), image, fallback };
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

export async function directManifestPlatform({ repository, source }: ImageManifest, manifest: Manifest, signal: AbortSignal) {
  if (!manifest.config) return undefined;
  try {
    const response = await publicFetchFromSource(source, `/v2/${repository}/blobs/${manifest.config.digest}`, { signal });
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
  const requestedPlatform = url.searchParams.get('platform') || 'linux/amd64';
  const platform = parsePlatform(requestedPlatform);
  const result = await fetchImageManifest(url, env, signal);
  const { response: manifestResponse, repository, source, image } = result;
  let manifest = await manifestResponse.json<Manifest>();
  let resolvedPlatform = requestedPlatform;
  let platformVerified = false;
  if (manifest.manifests) {
    const descriptor = selectPlatform(manifest.manifests, platform);
    if (!descriptor) throw new HttpError(`未找到 ${requestedPlatform} 平台镜像`, 404);
    resolvedPlatform = platformName(descriptor.platform!);
    platformVerified = true;
    const response = await publicFetchFromSource(source, `/v2/${repository}/manifests/${descriptor.digest}`, { headers: { accept: OCI_ACCEPT }, signal });
    if (!response.ok) throw upstreamError(response, `无法解析镜像平台 (${response.status})`);
    manifest = await response.json<Manifest>();
  } else {
    const directPlatform = await directManifestPlatform(result, manifest, signal);
    if (directPlatform && (directPlatform.os !== platform.os || directPlatform.architecture !== platform.architecture
      || (platform.variant && directPlatform.variant !== platform.variant))) throw new HttpError(`未找到 ${platformName(platform)} 平台镜像`, 404);
    if (directPlatform) { resolvedPlatform = platformName(directPlatform); platformVerified = true; }
  }
  if (!manifest.config || !Array.isArray(manifest.layers)) throw new HttpError("该镜像不是可导出的 OCI 镜像", 422);
  return { manifest: { config: manifest.config, layers: manifest.layers }, platform: resolvedPlatform, platformVerified, source: source.host, repository, image };
}
