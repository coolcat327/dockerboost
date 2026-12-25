import { copyLink, installSharePrefix } from '../../common/share-link.js';
import { configuration as dockerConfiguration, defaults as dockerDefaults } from './docker/bundle.js';
import { validRelease, validHelmRelease } from './k3s/bundle.js';
import { expandNodes, ipv4, network } from './k3s/nodes.js';

const maxFragmentLength = 64 * 1024;
const switches = ['traefik', 'servicelb', 'storage', 'metrics', 'snapshots'];
const fields = {
  docker: ['arch', 'docker', 'compose', ...Object.keys(dockerDefaults)],
  k3s: ['arch', 'release', 'helm', 'nodes', 'endpoint', 'dir', 'days', 'pod', 'service', ...switches, 'hours', 'retention']
};

function validOptions(mode, options) {
  if (mode === 'docker') {
    return ['', 'x86_64', 'aarch64', 'armhf', 'ppc64le', 's390x'].includes(options.arch)
      && (!options.docker || (options.arch && /^\d+\.\d+\.\d+$/.test(options.docker)))
      && (!options.compose || (options.arch && /^\d+\.\d+\.\d+$/.test(options.compose)))
      && ['true', 'false'].includes(options.live) && !!dockerConfiguration(options).config;
  }
  const pod = network(options.pod), service = network(options.service);
  return ['amd64', 'arm64'].includes(options.arch)
    && (!options.release || validRelease(options.release))
    && (options.helm === 'none' || validHelmRelease(options.helm))
    && (!options.endpoint || ipv4(options.endpoint))
    && /^(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$/.test(options.dir)
    && [options.days, options.retention].every(value => /^[1-9]\d{0,4}$/.test(value))
    && switches.every(key => ['true', 'false'].includes(options[key]))
    && ['1', '2', '3', '4', '6', '8', '12', '24'].includes(options.hours)
    && pod && pod.end - pod.start >= 255 && service
    && (pod.end < service.start || service.end < pod.start)
    && !expandNodes(options.nodes, [pod, service]).error;
}

export function restoreInstallShare(hash) {
  if (!hash.startsWith(installSharePrefix) || hash.length > maxFragmentLength) return null;
  const params = new URLSearchParams(hash.slice(installSharePrefix.length));
  const mode = params.get('mode');
  if (params.get('v') !== '1' || !Object.hasOwn(fields, mode)
    || [...params.keys()].some(key => !['mode', 'v', ...fields[mode]].includes(key) || params.getAll(key).length !== 1)) return null;
  const options = Object.fromEntries(fields[mode].map(key => [key, params.get(key)]));
  if (mode === 'docker' && options.driver === null) options.driver = dockerDefaults.driver;
  if (mode === 'docker' && options.compose === null) options.compose = '';
  if (mode === 'k3s' && options.helm === null) options.helm = 'none';
  if (Object.values(options).some(value => value === null) || !validOptions(mode, options)) return null;
  return { mode, options };
}

export function encodeInstallShare(mode, options) {
  const params = new URLSearchParams({ v: '1', mode });
  for (const key of fields[mode]) {
    const value = mode === 'k3s' && key === 'helm' ? options[key] ?? 'none'
      : mode === 'docker' && key === 'compose' ? options[key] ?? ''
      : options[key];
    params.set(key, value);
  }
  const hash = installSharePrefix + params;
  if (hash.length > maxFragmentLength) throw new Error('SHARE_TOO_LARGE');
  if (!restoreInstallShare(hash)) throw new Error('SHARE_INVALID');
  return hash;
}

export async function shareInstallConfig(mode, options, button, messages, flash, ready) {
  button.disabled = true;
  try {
    const hash = encodeInstallShare(mode, options);
    const { origin, pathname = '/', search = '' } = window.location;
    const copied = await copyLink(origin + pathname + search + hash, messages);
    flash(copied ? messages().shareCopied : messages().shareGenerated);
  } catch (error) {
    flash(error.message === 'SHARE_TOO_LARGE' ? messages().shareLarge : error.message === 'SHARE_INVALID' ? messages().shareInvalid : messages().shareFailed);
  } finally {
    ready();
  }
}
