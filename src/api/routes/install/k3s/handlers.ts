import { HttpError } from '../../../common/errors';
import { jsonResponse } from '../../../common/http';
import { upstream } from '../upstream';
import { helmHistory } from './helm-versions';

const releasePattern = /^v1\.\d{1,3}\.\d{1,3}\+k3s\d{1,3}$/;
const helmPattern = /^v[34]\.\d{1,3}\.\d{1,3}$/;

export async function helmCatalog(request: Request) {
  const majors = [4, 3];
  // Helm's installer also uses a cache-busting query for its latest-version files.
  // Share the same URL within each five-minute cache window.
  const stamp = Math.floor(Date.now() / 300000) * 300;
  const latest = await Promise.allSettled(majors.map(async major => {
    const response = await upstream(`https://get.helm.sh/helm${major}-latest-version?ts=${stamp}`, `Helm ${major}`, request.signal);
    const release = (await response.text()).trim();
    if (!helmPattern.test(release) || !release.startsWith(`v${major}.`)) throw new HttpError(`Helm ${major} latest unavailable`, 502);
    return release;
  }));
  request.signal.throwIfAborted();
  const groups = majors.map((major, index) => {
    const known = helmHistory.filter(release => release.startsWith(`v${major}.`));
    const current = latest[index];
    if (current.status === 'fulfilled') known.push(current.value);
    return [...new Set(known)].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  });
  // Keep the latest known version of each major visible before the history.
  const versions = [...groups.map(group => group[0]), ...groups.flatMap(group => group.slice(1))];
  return jsonResponse({ versions }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}

export async function helmAsset(request: Request) {
  const params = new URL(request.url).searchParams;
  const arch = params.get('arch'), release = params.get('release') || '', kind = params.get('kind');
  if ((arch !== 'amd64' && arch !== 'arm64') || !helmPattern.test(release) ||
      (kind !== 'archive' && kind !== 'checksums')) throw new HttpError('Helm 版本、架构或文件类型无效', 400);
  const name = `helm-${release}-linux-${arch}.tar.gz`;
  return streamAsset(`https://get.helm.sh/${name}${kind === 'checksums' ? '.sha256sum' : ''}`, 'Helm', request.signal);
}

export async function k3sCatalog(request: Request) {
  const response = await upstream('https://update.k3s.io/v1-release/channels', 'K3s', request.signal);
  const { data } = await response.json<{ data: { id: string; latest: string }[] }>();
  const channels = data.filter(({ id, latest }) =>
    /^(stable|latest|v1\.\d+)$/.test(id) && releasePattern.test(latest));
  const stable = channels.find(channel => channel.id === 'stable');
  if (!stable) throw new HttpError('K3s stable unavailable', 502);
  // Older channels can predate zstd air-gap archives. Offer recent minor lines first.
  const minor = (release: string) => Number(release.split('.')[1]);
  const recent = channels.map(channel => channel.latest)
    .filter(release => minor(release) >= minor(stable.latest) - 3)
    .sort((a, b) => minor(b) - minor(a));
  const versions = [...new Set([stable.latest, ...recent])];
  return jsonResponse({ versions }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}

export async function k3sAsset(request: Request) {
  const params = new URL(request.url).searchParams;
  const arch = params.get('arch'), release = params.get('release') || '';
  if ((arch !== 'amd64' && arch !== 'arm64') || !releasePattern.test(release)) {
    throw new HttpError('K3s 版本或架构无效', 400);
  }
  const tag = encodeURIComponent(release);
  const base = `https://github.com/k3s-io/k3s/releases/download/${tag}/`;
  let url: string;
  switch (params.get('kind')) {
    case 'binary': url = base + (arch === 'amd64' ? 'k3s' : 'k3s-arm64'); break;
    case 'images': url = base + `k3s-airgap-images-${arch}.tar.zst`; break;
    case 'checksums': url = base + `sha256sum-${arch}.txt`; break;
    case 'installer': url = `https://raw.githubusercontent.com/k3s-io/k3s/${tag}/install.sh`; break;
    default: throw new HttpError('K3s 文件类型无效', 400);
  }
  return streamAsset(url, 'GitHub K3s', request.signal);
}

async function streamAsset(url: string, source: string, signal: AbortSignal) {
  const response = await upstream(url, source, signal);
  const headers = new Headers({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' });
  const size = response.headers.get('content-length');
  if (size && !response.headers.has('content-encoding')) headers.set('Content-Length', size);
  return new Response(response.body, { headers });
}
