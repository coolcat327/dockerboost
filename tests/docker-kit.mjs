import { readFileSync } from 'node:fs';
import { bundleFiles, configuration, defaults } from '../src/client/features/install/docker/bundle.js';

export const dockerDir = 'src/client/features/install/docker/offline';
export const toolkit = Object.fromEntries(['readme.md', 'daemon.json', 'docker.service', 'scripts/common.sh', 'install_docker.sh', 'uninstall_docker.sh']
  .map(name => [name, readFileSync(dockerDir + '/' + name, 'utf8')]));

export function installFiles(arch, docker, compose) {
  return bundleFiles(toolkit, { arch, docker, compose }, configuration(defaults).config);
}
