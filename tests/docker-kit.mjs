import { readFileSync } from 'node:fs';
import { bundleFiles, configuration, defaults, toolkitNames } from '../src/client/features/install/docker/bundle.js';

export const dockerDir = 'src/client/features/install/docker/offline';
export const toolkit = Object.fromEntries(toolkitNames
  .map(name => [name, readFileSync(dockerDir + '/' + name, 'utf8')]));

export function installFiles(arch, docker, compose) {
  return bundleFiles(toolkit, { arch, docker, compose }, configuration(defaults).config);
}
