// Build-time only. The public list omits arity and repeatability, so pin the metadata API.
import { getOption, getSupportedOptions } from '@unabandoned/composerize-ts/dist/cjs/options.js';
import { OptionType } from '@unabandoned/composerize-ts/dist/cjs/types.js';

const fields = { network: 'network_mode', memory: 'mem_limit', 'memory-reservation': 'mem_reservation', 'memory-swap': 'memswap_limit', 'cpu-shares': 'cpu_shares' };
const names = new Set(['name', 'restart', 'detach', 'rm', ...Object.keys(fields)]);
for (const { dockerOption, composeEquivalent } of getSupportedOptions()) {
  // Nested paths and structured values need more than a flag rename.
  if (!composeEquivalent.includes('.') && !['ulimits', 'storage_opt', 'stop_grace_period'].includes(composeEquivalent)) {
    names.add(dockerOption.split('/')[0]);
  }
}

export default [...names].map(name => {
  const { path, type, short, multiValue } = getOption(name);
  const field = fields[name] ?? path;
  const kind = type === OptionType.flag ? 'toggle' : multiValue && name !== 'network' ? 'list' : 'value';
  const flags = ['--' + name];
  if (short) flags.unshift('-' + short);
  if (name === 'network') flags.push('--net');
  return [field, kind, ...flags];
});
