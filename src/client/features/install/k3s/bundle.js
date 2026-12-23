import { packingTime } from '../packing-time.js';
import { downloadRequestUrl } from '../../../common/download-cache-policy.js';
import { expandNodes } from './nodes.js';

const fields = {
  HELM_VERSION: 'helm', K3S_ENDPOINT: 'endpoint', K3S_DATA_DIR: 'dir', CERT_DAYS: 'days', POD_CIDR: 'pod', SERVICE_CIDR: 'service',
  TRAEFIK: 'traefik', SERVICELB: 'servicelb', LOCAL_STORAGE: 'storage', METRICS_SERVER: 'metrics',
  ETCD_SNAPSHOTS: 'snapshots', SNAPSHOT_HOURS: 'hours', SNAPSHOT_RETENTION: 'retention'
};

const nodeHeader = /^(?:[ \t]*#[^\n]*\n)*/;

export function templateDefaults(toolkit) {
  const values = Object.fromEntries([...toolkit['templates/cluster.conf.example'].matchAll(/^([A-Z_0-9]+)=(.*)$/gm)]
    .map(([, key, value]) => [key, value]));
  const defaults = { nodes: toolkit['templates/nodes.conf.example'].replace(nodeHeader, '').trim() };
  for (const [key, field] of Object.entries(fields)) {
    if (key === 'HELM_VERSION' && values[key] === undefined) { defaults[field] = 'none'; continue; }
    if (values[key] === undefined) throw new Error(`Missing ${key} in cluster.conf.example`);
    defaults[field] = values[key];
  }
  return defaults;
}

export function configuration(toolkit, options, token = '******') {
  const header = toolkit['templates/nodes.conf.example'].match(nodeHeader)[0];
  return {
    'nodes.conf': header + options.nodes.trim() + '\n',
    'cluster.conf': toolkit['templates/cluster.conf.example'].replace(/^([A-Z_0-9]+)=.*$/gm, (line, key) => {
      if (key === 'K3S_TOKEN') return key + '=' + token;
      if (key === 'HELM_VERSION') return key + '=' + (options.helm || 'none');
      return fields[key] ? key + '=' + options[fields[key]] : line;
    })
  };
}

export function terminalConfiguration(toolkit, options) {
  return Object.fromEntries(Object.entries(configuration(toolkit, options, '')).map(([file, content]) => [
    file, content.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith('#')).join('\n') + '\n'
  ]));
}

export const validRelease = value => typeof value === 'string' && /^v1\.\d+\.\d+\+k3s\d+$/.test(value);
export const validHelmRelease = value => typeof value === 'string' && /^v[34]\.\d{1,3}\.\d{1,3}$/.test(value);

export function bundlePlan(options) {
  const { arch, release, helm = 'none' } = options;
  if (!['amd64', 'arm64'].includes(arch) || !validRelease(release)) throw new Error('Invalid K3s release');
  if (helm !== 'none' && !validHelmRelease(helm)) throw new Error('Invalid Helm release');
  const binary = arch === 'amd64' ? 'release/k3s' : 'release/k3s-arm64';
  const images = `release/k3s-airgap-images-${arch}.tar.zst`;
  const sums = `release/sha256sum-${arch}.txt`;
  const asset = (kind, name) => [downloadRequestUrl('/api/install/k3s/asset?' + new URLSearchParams({ arch, release, kind })), name];
  const helmArchive = `release/helm-${helm}-linux-${arch}.tar.gz`;
  const helmSums = `${helmArchive}.sha256sum`;
  const helmAsset = (kind, name) => [downloadRequestUrl('/api/install/k3s/helm/asset?' + new URLSearchParams({ arch, release: helm, kind })), name];
  const helmAssets = helm === 'none' ? [] : [helmAsset('checksums', helmSums), helmAsset('archive', helmArchive)];
  return {
    folder: 'k3s-offline',
    filename: `k3s-offline-${release}-${arch}${helm === 'none' ? '' : `-helm-${helm}`}.tar`,
    editable: ['cluster.conf', 'nodes.conf'],
    modes: { 'cluster.conf': 0o600 },
    assets: [asset('checksums', sums), asset('installer', 'release/install-official.sh'), asset('binary', binary), asset('images', images), ...helmAssets],
    async verify(entries, hashes) {
      const manifest = await entries.find(([name]) => name === sums)[1].text();
      const expected = new Map(manifest.trim().split(/\r?\n/).map(line => {
        const [hash, name] = line.split(/\s+/);
        return [name, hash];
      }));
      for (const name of [binary, images]) {
        if (!hashes.has(name) || hashes.get(name) !== expected.get(name.slice(name.lastIndexOf('/') + 1))) throw new Error(`SHA-256 mismatch: ${name}`);
      }
      if (helm !== 'none') {
        const manifest = await entries.find(([name]) => name === helmSums)[1].text();
        const [expected, name] = manifest.trim().split(/\s+/);
        if (!/^[a-f0-9]{64}$/.test(expected) || name?.replace(/^\*/, '') !== helmArchive.split('/').pop() || hashes.get(helmArchive) !== expected) {
          throw new Error(`SHA-256 mismatch: ${helmArchive}`);
        }
      }
    }
  };
}

export function createPlan(options, toolkit) {
  const plan = bundlePlan(options);
  const { servers, agents, error } = expandNodes(options.nodes);
  if (error) throw new Error('Invalid K3s node inventory');
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
  const files = {
    ...toolkit, ...configuration(toolkit, options, token),
    'release/VERSION': `${options.release} ${options.arch}\n`,
    ...(validHelmRelease(options.helm) ? { 'release/HELM_VERSION': `${options.helm}\n` } : {}),
    'dist-info.txt': [
      'package=k3s-offline', 'source=web', ...packingTime(),
      `release=${options.release}`, `arch=${options.arch}`, `helm=${options.helm || 'none'}`,
      `nodes=${servers + agents}`, `servers=${servers}`, `agents=${agents}`, ''
    ].join('\n')
  };
  return () => ({ ...plan, files });
}
