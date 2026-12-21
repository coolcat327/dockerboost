import { packingTime } from '../packing-time.js';
import { downloadRequestUrl } from '../../../common/download-cache-policy.js';
import { expandNodes } from './nodes.js';

const fields = {
  K3S_ENDPOINT: 'endpoint', K3S_DATA_DIR: 'dir', CERT_DAYS: 'days', POD_CIDR: 'pod', SERVICE_CIDR: 'service',
  TRAEFIK: 'traefik', SERVICELB: 'servicelb', LOCAL_STORAGE: 'storage', METRICS_SERVER: 'metrics',
  ETCD_SNAPSHOTS: 'snapshots', SNAPSHOT_HOURS: 'hours', SNAPSHOT_RETENTION: 'retention'
};

const nodeHeader = /^(?:[ \t]*#[^\n]*\n)*/;

export function templateDefaults(toolkit) {
  const values = Object.fromEntries([...toolkit['templates/cluster.conf.example'].matchAll(/^([A-Z_0-9]+)=(.*)$/gm)]
    .map(([, key, value]) => [key, value]));
  const defaults = { nodes: toolkit['templates/nodes.conf.example'].replace(nodeHeader, '').trim() };
  for (const [key, field] of Object.entries(fields)) {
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
      return fields[key] ? key + '=' + options[fields[key]] : line;
    })
  };
}

export const validRelease = value => typeof value === 'string' && /^v1\.\d+\.\d+\+k3s\d+$/.test(value);

export function bundlePlan(options) {
  const { arch, release } = options;
  if (!['amd64', 'arm64'].includes(arch) || !validRelease(release)) throw new Error('Invalid K3s release');
  const binary = arch === 'amd64' ? 'release/k3s' : 'release/k3s-arm64';
  const images = `release/k3s-airgap-images-${arch}.tar.zst`;
  const sums = `release/sha256sum-${arch}.txt`;
  const asset = (kind, name) => [downloadRequestUrl('/api/install/k3s/asset?' + new URLSearchParams({ arch, release, kind })), name];
  return {
    folder: 'k3s-offline',
    filename: `k3s-offline-${release}-${arch}.tar`,
    editable: ['cluster.conf', 'nodes.conf'],
    modes: { 'cluster.conf': 0o600 },
    assets: [asset('checksums', sums), asset('installer', 'release/install-official.sh'), asset('binary', binary), asset('images', images)],
    async verify(entries, hashes) {
      const manifest = await entries.find(([name]) => name === sums)[1].text();
      const expected = new Map(manifest.trim().split(/\r?\n/).map(line => {
        const [hash, name] = line.split(/\s+/);
        return [name, hash];
      }));
      for (const name of [binary, images]) {
        if (!hashes.has(name) || hashes.get(name) !== expected.get(name.slice(name.lastIndexOf('/') + 1))) throw new Error(`SHA-256 mismatch: ${name}`);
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
    'dist-info.txt': [
      'package=k3s-offline', 'source=web', ...packingTime(),
      `release=${options.release}`, `arch=${options.arch}`,
      `nodes=${servers + agents}`, `servers=${servers}`, `agents=${agents}`, ''
    ].join('\n')
  };
  return () => ({ ...plan, files });
}
