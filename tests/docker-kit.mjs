import { dockerFiles } from '../src/client/features/install/toolkit-files.js';
import { readFileSync } from 'node:fs';
import { bundleFiles, configuration, defaults } from '../src/client/features/install/docker/bundle.js';

export const dockerDir = 'src/client/features/install/docker/offline';
export const toolkit = Object.fromEntries(dockerFiles
  .map(name => [name, readFileSync(dockerDir + '/' + name, 'utf8')]));

export function installFiles(arch, docker, compose) {
  return bundleFiles(toolkit, { arch, docker, compose }, configuration(defaults).config);
}
