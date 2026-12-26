export const sourceIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** @param {unknown} value */
export function validPlatform(value) {
  return typeof value === 'string' && value.length <= 128
    && /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?$/.test(value);
}

/** @param {string} value */
export function splitImageReference(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return null;
  const [name, digest, extra] = value.split('@');
  if (extra !== undefined || (digest !== undefined && !/^[a-zA-Z][a-zA-Z0-9_.+-]*:[a-zA-Z0-9_-]+$/.test(digest))) return null;
  const colon = name.lastIndexOf(':');
  const tagged = colon > name.lastIndexOf('/');
  const repository = tagged ? name.slice(0, colon) : name;
  const tag = tagged ? name.slice(colon + 1) : '';
  if (tagged && !/^\w[\w.-]{0,127}$/.test(tag)) return null;
  const parts = repository.split('/');
  if (parts.length > 1 && parts[0].includes(':')) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*:\d+$/.test(parts.shift())) return null;
  }
  if (!parts.every(part => /^[a-zA-Z0-9]+(?:(?:[._]|__|-+)[a-zA-Z0-9]+)*$/.test(part))) return null;
  return { repository, reference: digest || tag || 'latest', digest: !!digest, tagged, tag };
}

/**
 * Bind a registry prefix once. The display name retains explicit native registries,
 * while only the repository path is sent to the selected upstream.
 * @param {string} value
 * @param {{id:string, host?:string, url?:string, label:string, requiresNamespace?:boolean}[]} sources
 * @param {{source?:string, preferred?:string}} options API calls can pin a source. The form preference applies only to bare names.
 */
export function imageTarget(value, sources, { source = 'auto', preferred = source } = {}) {
  const raw = value.trim();
  const parts = splitImageReference(raw);
  if (!parts) throw new Error('请输入有效的镜像名');
  const slash = parts.repository.indexOf('/');
  const first = slash > 0 ? raw.slice(0, slash).toLowerCase() : '';
  const matched = first ? sources.find(item =>
    (item.host || (item.url ? new URL(item.url).host : item.label)).toLowerCase() === first
  ) : undefined;
  const host = matched || /[.:]/.test(first) || first === 'localhost' ? first : '';
  if (matched && source !== 'auto' && source !== matched.id) throw new Error('镜像地址与指定镜像源不一致');
  const selected = matched ? matched.id : host ? source : preferred;
  const policy = sources.find(item => item.id === selected);
  if (selected !== 'auto' && !policy) throw new Error('不支持的镜像源');
  const repo = host ? parts.repository.slice(slash + 1) : parts.repository;
  if (policy?.requiresNamespace && !repo.includes('/')) throw new Error(`${policy.label} 需要完整的命名空间/镜像名，例如 owner/image:tag`);
  const display = parts.digest || parts.tagged ? raw.slice(host ? slash + 1 : 0) : `${repo}:latest`;
  const original = host ? `${host}/${display}` : display;
  return { host, repo, reference: parts.reference, digest: parts.digest, display, original, source: selected, policy };
}

/** @param {string} repo @param {{naming?:string}} source */
export function repositoryFor(repo, source) {
  return source.naming === 'docker-hub' && !repo.includes('/') ? `library/${repo}` : repo;
}

/** @param {string} value */
export function localImageTag(value) {
  if (!value.includes('@')) return value;
  const parts = splitImageReference(value);
  return parts?.tagged ? value.slice(0, value.indexOf('@')) : null;
}
