import { downloadRequestUrl, staticAssetUrl } from '../../common/download-cache-policy.js';

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new Error(problem?.error || 'HTTP ' + response.status);
  }
  return response.json();
}

export function loadCatalog(path, signal) {
  return fetchJson(downloadRequestUrl('/api/install/' + path), { cache: 'no-store', signal });
}

export function loadToolkit(kind, signal) {
  return fetchJson(staticAssetUrl(kind + '-toolkit.json'), { signal });
}

// Only an unspecified version may default to the first catalog entry.
export function fillVersions(select, versions, requested, label = value => value) {
  const missing = !!requested && !versions.includes(requested);
  const options = versions.map((value, index) => new Option(label(value, index), value));
  if (missing) {
    const placeholder = new Option(requested, '');
    placeholder.disabled = true;
    options.unshift(placeholder);
  }
  select.replaceChildren(...options);
  select.value = missing ? '' : requested || versions[0];
  return missing;
}
