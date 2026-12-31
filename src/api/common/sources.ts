import { validRegistryHost } from '../../common/image-syntax.js';
import { config } from '../../../config.js';
import type { Env, RegistrySource, RegistrySourceConfig } from './types';

function validateSource(source: RegistrySourceConfig): RegistrySource {
  const { host, label, naming = 'native', requiresNamespace = false, example } = source;
  if (!validRegistryHost(host) ||
      (label !== undefined && (typeof label !== 'string' || !label.trim())) ||
      !['docker-hub', 'native'].includes(naming) ||
      typeof requiresNamespace !== 'boolean' ||
      (example !== undefined && typeof example !== 'string')) throw new Error('IMAGE_SOURCES 配置无效');
  return { host, label, naming, requiresNamespace, example };
}

/** The single configuration seam for every registry source exposed by this Worker. */
export function registrySources(env: Env): RegistrySource[] {
  try {
    const value = env.IMAGE_SOURCES ?? config.imageSources;
    const sources = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(sources) || !sources.length) throw new Error();
    const validated = sources.map(validateSource);
    if (new Set(validated.map(source => source.host)).size !== validated.length) throw new Error();
    return validated;
  } catch {
    throw new Error('IMAGE_SOURCES 配置无效');
  }
}
