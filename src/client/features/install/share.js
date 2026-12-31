import { shareFragment, installSharePrefix, maxFragmentLength } from '../../common/share-link.js';
import { configuration as dockerConfiguration, defaults as dockerDefaults } from './docker/bundle.js';
import { validDockerVersion, validK3sRelease, validHelmRelease } from '../../../common/install-versions.js';
import { validToken } from './k3s/bundle.js';
import { expandNodes, ipv4, network } from './k3s/nodes.js';

const switches = ['traefik', 'servicelb', 'storage', 'metrics', 'snapshots'];
const fields = {
  docker: ['arch', 'docker', 'compose', ...Object.keys(dockerDefaults)],
  k3s: ['arch', 'release', 'helm', 'nodes', 'endpoint', 'dir', 'days', 'pod', 'service', ...switches, 'hours', 'retention']
};

export function validOptions(mode, options) {
  if (mode === 'docker') {
    return ['', 'x86_64', 'aarch64', 'armhf', 'ppc64le', 's390x'].includes(options.arch)
      && (!options.docker || (options.arch && validDockerVersion(options.docker)))
      && (!options.compose || (options.arch && validDockerVersion(options.compose)))
      && ['true', 'false'].includes(options.live) && !!dockerConfiguration(options).config;
  }
  const pod = network(options.pod), service = network(options.service);
  return ['amd64', 'arm64'].includes(options.arch)
    && (!options.token || validToken(options.token))
    && (!options.release || validK3sRelease(options.release))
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
  const hasToken = mode === 'k3s' && params.has('token');
  if (params.get('v') !== '1' || !Object.hasOwn(fields, mode) || params.size !== fields[mode].length + 2 + Number(hasToken)) return null;
  const options = Object.fromEntries(fields[mode].map(key => [key, params.get(key)]));
  if (mode === 'k3s') options.token = params.get('token') ?? '';
  if (Object.values(options).includes(null) || !validOptions(mode, options)) return null;
  return { mode, options };
}

export function encodeInstallShare(mode, options) {
  const params = new URLSearchParams({ v: '1', mode });
  for (const key of fields[mode]) params.set(key, options[key]);
  if (mode === 'k3s' && options.token) params.set('token', options.token);
  const hash = installSharePrefix + params;
  if (hash.length > maxFragmentLength) throw new Error('SHARE_TOO_LARGE');
  if (!restoreInstallShare(hash)) throw new Error('SHARE_INVALID');
  return hash;
}

export async function shareInstallConfig(mode, options, button, messages, flash, ready) {
  button.disabled = true;
  try {
    const hash = encodeInstallShare(mode, options);
    await shareFragment(hash, messages, flash);
  } catch (error) {
    flash(error.message === 'SHARE_TOO_LARGE' ? messages().shareLarge : error.message === 'SHARE_INVALID' ? messages().shareInvalid : messages().shareFailed);
  } finally {
    ready();
  }
}
