import { validK3sRelease, validHelmRelease } from '../../../../common/install-versions.js';
import { packingTime } from '../packing-time.js';
import { downloadRequestUrl } from '../../../common/download-cache-policy.js';
import { expandNodes } from './nodes.js';

export function validToken(token) {
  return typeof token === 'string' && /^[A-Za-z0-9._:+/@=-]{8,512}$/.test(token);
}

export function resolveToken(token) {
  if (token) {
    if (!validToken(token)) throw new Error('Invalid K3s token');
    return token;
  }
  // K3s interprets the K10 prefix as a secure token with a CA hash.
  do {
    token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(6))));
  } while (token.startsWith('K10') || !/^[A-Za-z0-9]{8}$/.test(token));
  return token;
}

export const fields = {
  K3S_TOKEN: 'token',
  HELM_VERSION: 'helm', K3S_ENDPOINT: 'endpoint', K3S_DATA_DIR: 'dir', CERT_DAYS: 'days', POD_CIDR: 'pod', SERVICE_CIDR: 'service',
  TRAEFIK: 'traefik', SERVICELB: 'servicelb', LOCAL_STORAGE: 'storage', METRICS_SERVER: 'metrics',
  ETCD_SNAPSHOTS: 'snapshots', SNAPSHOT_HOURS: 'hours', SNAPSHOT_RETENTION: 'retention'
};

const nodeHeader = /^(?:[ \t]*#[^\n]*\n)*/;

export function inventoryText(content) {
  return content.replace(/\r\n/g, '\n').replace(nodeHeader, '').trim();
}

export function templateDefaults(toolkit) {
  const values = Object.fromEntries([...toolkit['templates/cluster.conf.example'].matchAll(/^([A-Z_0-9]+)=(.*)$/gm)]
    .map(([, key, value]) => [key, value]));
  const defaults = { nodes: inventoryText(toolkit['templates/nodes.conf.example']) };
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

export function terminalConfiguration(toolkit, options) {
  return Object.fromEntries(Object.entries(configuration(toolkit, options, options.token || '')).map(([file, content]) => [
    file, content.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith('#')).join('\n') + '\n'
  ]));
}

export function bundlePlan(options) {
  const { arch, release, helm } = options;
  if (!['amd64', 'arm64'].includes(arch) || !validK3sRelease(release)) throw new Error('Invalid K3s release');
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
    checksums: { [sums]: [binary, images], ...(helm === 'none' ? {} : { [helmSums]: [helmArchive] }) }
  };
}

export function deploymentFiles(options, toolkit, token) {
  const { servers, agents, error } = expandNodes(options.nodes);
  if (error) throw new Error('Invalid K3s node inventory');
  return {
    ...configuration(toolkit, options, token),
    'dist-info.txt': [
      'package=k3s-offline', 'source=web', ...packingTime(),
      `release=${options.release}`, `arch=${options.arch}`, `helm=${options.helm}`,
      `nodes=${servers + agents}`, `servers=${servers}`, `agents=${agents}`, ''
    ].join('\n')
  };
}

export function createPlan(options, toolkit) {
  const plan = bundlePlan(options);
  const token = resolveToken(options.token);
  const files = {
    ...toolkit, ...deploymentFiles(options, toolkit, token),
    'release/VERSION': `${options.release} ${options.arch}\n`,
    ...(validHelmRelease(options.helm) ? { 'release/HELM_VERSION': `${options.helm}\n` } : {}),
  };
  return { ...plan, files };
}
