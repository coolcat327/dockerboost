import { packingTime } from '../packing-time.js';
import daemon from './offline/daemon.json' with { type: 'json' };

export const logDrivers = ['json-file', 'local', 'journald', 'syslog', 'none'];
export const logDriversWithRotation = new Set(['json-file', 'local']);

export const defaults = {
  root: daemon['data-root'], mirrors: daemon['registry-mirrors'].join(', '),
  driver: daemon['log-driver'],
  size: daemon['log-opts']['max-size'], count: daemon['log-opts']['max-file'],
  live: String(daemon['live-restore'])
};

function validMirror(value) {
  try {
    const url = new URL(value);
    return /^https?:\/\/[^\s/?#@\\]+\/?$/.test(value) && url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function configuration({ root, mirrors, driver = defaults.driver, size, count, live }) {
  if (!/^\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\/?$/.test(root) || root.split('/').some(part => part === '.' || part === '..')) return { error: 'badRoot' };
  const urls = mirrors ? mirrors.split(',').map(value => value.trim()) : [];
  if (!urls.every(validMirror)) return { error: 'badMirror' };
  if (!logDrivers.includes(driver)) return { error: 'badDriver' };
  const config = {
    'data-root': root,
    'registry-mirrors': urls,
    'log-driver': driver
  };
  if (logDriversWithRotation.has(driver)) {
    if (!/^[1-9]\d*[kmg]$/.test(size)) return { error: 'badSize' };
    if (!/^[1-9]\d*$/.test(count) || !Number.isSafeInteger(Number(count))) return { error: 'badCount' };
    config['log-opts'] = { 'max-size': size, 'max-file': count };
  }
  config['live-restore'] = live === 'true';
  return { config };
}

export function bundleFiles(toolkit, { arch, docker, compose }, config) {
  return {
    ...toolkit,
    'daemon.json': JSON.stringify(config, null, 2) + '\n',
    'dist-info.txt': [
      'package=docker-offline', 'source=web', ...packingTime(),
      `arch=${arch}`, `docker_version=${docker}`, `compose_version=${compose}`, ''
    ].join('\n')
  };
}
