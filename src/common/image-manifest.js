export const OCI_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

/**
 * Prefer an exact match even when a variant appears earlier in the index.
 * @template {{platform?: {os?: string, architecture?: string, variant?: string}}} T
 * @param {T[]} items
 * @param {{os: string, architecture: string, variant?: string}} target
 * @returns {T | undefined}
 */
export function selectPlatform(items, target) {
  let fallback;
  for (const item of items) {
    const platform = item?.platform;
    if (platform?.os !== target.os || platform.architecture !== target.architecture) continue;
    if ((platform.variant || undefined) === target.variant) return item;
    if (!target.variant && !fallback) fallback = item;
  }
  return fallback;
}

// Count each blob once, without changing the original layer order used by archives.
/** @param {{config: {digest: string, size: number}, layers: {digest: string, size: number}[]}} manifest */
export function inspectBlobs(manifest) {
  const blobs = new Map();
  let total = 0;
  for (const blob of [manifest.config, ...manifest.layers]) {
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 0) return { total: null, error: 'blob 描述符的大小无效。' };
    const { digest, size } = blob;
    if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
      return { total: null, error: '不支持或无效的 blob digest（需要 sha256）。' };
    }
    if (blobs.has(digest)) {
      if (blobs.get(digest).size !== size) return { total: null, error: '相同 digest 的 blob 描述符大小不一致。' };
      continue;
    }
    total += size;
    if (!Number.isSafeInteger(total)) return { total: null, error: 'blob 总大小超出支持范围。' };
    blobs.set(digest, { digest, size, hex: digest.slice(7) });
  }
  return { total, blobs };
}
