import { OCI_ACCEPT, inspectBlobs, selectPlatform } from '../../../common/image-manifest.js';
import { downloadRequestUrl } from '../../common/download-cache-policy.js';
import { downloadResumableToOpfs, runConcurrentPool } from '../../common/resumable-transfer.js';
import { createTarFile } from '../../common/tar-writer.js';
import { archiveEntries, readManifest } from './archive-format.js';

const BLOB_CONCURRENCY = 5;
const FALLBACK_AUTO_AFTER_FAILURES = 2;

self.addEventListener('message', (event) => {
  exportImage(event.data).then(archive => self.postMessage({ ok: true, archive })).catch((error) => self.postMessage({ ok: false, error: error.message, code: error.code, retryable: error.retryable !== false }));
});

function platformError(message) { return Object.assign(new Error(message), { code: 'PLATFORM_CHANGED', retryable: false }); }

async function fetchManifest(url, version, expectedDigest) {
  const response = await fetch(downloadRequestUrl(url, version), { headers: { Accept: OCI_ACCEPT } });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`镜像仓库返回 ${response.status}`);
  }
  return readManifest(new Uint8Array(await response.arrayBuffer()), expectedDigest);
}

async function exportImage({ repository, reference, repoTag, source, platform, filename, version, directory, retryDelays, idleTimeoutMs }) {
  self.postMessage({ phase: 'resolve' });
  const sourceQueryFor = value => value ? `?source=${encodeURIComponent(value)}` : '';
  const sourceQuery = sourceQueryFor(source);
  let resolved = await fetchManifest(`/v2/${repository}/manifests/${encodeURIComponent(reference)}${sourceQuery}`, version,
    repoTag.includes('@') ? reference : undefined);
  const [os, architecture, variant] = platform.split('/');
  let selectedPlatform;
  if (Array.isArray(resolved.manifest.manifests)) {
    const selected = selectPlatform(resolved.manifest.manifests, { os, architecture, variant });
    if (!selected) throw platformError(`未找到 ${platform} 架构，请重新解析。`);
    if (!selected.digest) throw new Error('镜像清单缺少 digest。');
    selectedPlatform = selected.platform;
    resolved = await fetchManifest(`/v2/${repository}/manifests/${selected.digest}${sourceQuery}`, version, selected.digest);
  }
  const { manifest } = resolved;
  if (!manifest.config || !Array.isArray(manifest.layers)) throw new Error('该镜像不是可导出的 OCI 镜像。');
  const { blobs, total, error } = inspectBlobs(manifest);
  if (error) throw Object.assign(new Error(error), { retryable: false });
  const descriptors = [...blobs.values()];

  let completed = 0;
  let retryingLayers = 0;
  let resumedLayers = 0;
  const emitDownloadProgress = () => {
    self.postMessage({ phase: 'download', completed, total, retryingLayers, resumedLayers });
  };

  const downloadBlob = async (descriptor, _index, signal) => {
    const { hex } = descriptor;
    let previousBytes = 0;
    let autoFallbackDisabled = !source || source === 'auto';
    let lastAttemptUsedAuto = false;

    const { file } = await downloadResumableToOpfs({
      directory, name: hex,
      expectedSize: descriptor.size,
      expectedSha256: hex,
      signal,
      retryDelays,
      idleTimeoutMs,
      errorLabel: '下载 layer 失败',
      request: ({ attempt, headers, cache }) => {
        const useAutoFallback = !autoFallbackDisabled && attempt >= FALLBACK_AUTO_AFTER_FAILURES;
        lastAttemptUsedAuto = useAutoFallback;
        const activeSource = useAutoFallback ? 'auto' : source;
        const url = downloadRequestUrl(`/v2/${repository}/blobs/${descriptor.digest}${sourceQueryFor(activeSource)}`, version);
        return fetch(url, { headers, cache, signal });
      },
      onNonOkResponse: (status) => {
        if (lastAttemptUsedAuto && status === 404) autoFallbackDisabled = true;
      },
      onProgress: (received) => {
        // A clean restart subtracts only this blob's discarded bytes.
        completed += received - previousBytes;
        previousBytes = received;
        emitDownloadProgress();
      },
      onRetryingChange: (delta) => {
        retryingLayers += delta;
        emitDownloadProgress();
      },
      onResumed: () => {
        resumedLayers++;
        emitDownloadProgress();
      }
    });
    descriptor.file = file;
  };

  await downloadBlob(descriptors[0]);
  let config;
  try { config = JSON.parse(await descriptors[0].file.text()); }
  catch { throw new Error('无法读取镜像架构配置，请重新解析。'); }
  const expectedVariant = selectedPlatform?.variant || variant;
  if (!config || config.os !== os || config.architecture !== architecture
    || (expectedVariant && config.variant && config.variant !== expectedVariant)
    || (!selectedPlatform && expectedVariant && config.variant !== expectedVariant)) {
    throw platformError(`镜像架构与 ${platform} 不匹配，请重新解析。`);
  }

  await runConcurrentPool(descriptors.slice(1), BLOB_CONCURRENCY, downloadBlob);

  const entries = await archiveEntries(resolved, repository, repoTag);
  for (const { hex, file } of descriptors) entries.push([`blobs/sha256/${hex}`, file]);
  self.postMessage({ phase: 'export' });
  return createTarFile(directory, filename, entries);
}
