// The same rows determine accepted run flags, Compose field order and emitted flags.
export const options = [
  ['container_name', '--name'], ['hostname', '-h', '--hostname'], ['restart', '--restart'],
  ['platform', '--platform'], ['user', '-u', '--user'], ['working_dir', '-w', '--workdir'],
  ['init', '--init'], ['stdin_open', '-i', '--interactive'], ['tty', '-t', '--tty'],
  ['read_only', '--read-only'], ['privileged', '--privileged'],
  ['environment', '-e', '--env'], ['env_file', '--env-file'], ['ports', '-p', '--publish'],
  ['expose', '--expose'], ['volumes', '-v', '--volume'], ['volumes_from', '--volumes-from'],
  ['tmpfs', '--tmpfs'], ['network_mode', '--network', '--net'], ['extra_hosts', '--add-host'],
  ['dns', '--dns'], ['dns_search', '--dns-search'], ['dns_opt', '--dns-option'],
  ['labels', '-l', '--label'], ['cap_add', '--cap-add'], ['cap_drop', '--cap-drop'],
  ['devices', '--device'], ['group_add', '--group-add'], ['security_opt', '--security-opt'],
  ['sysctls', '--sysctl'], ['ipc', '--ipc'], ['pid', '--pid'], ['userns_mode', '--userns'],
  ['shm_size', '--shm-size'], ['mem_limit', '-m', '--memory'], ['mem_reservation', '--memory-reservation'],
  ['memswap_limit', '--memory-swap'], ['cpus', '--cpus'], ['cpuset', '--cpuset-cpus'],
  ['cpu_shares', '-c', '--cpu-shares'], ['pids_limit', '--pids-limit'], ['runtime', '--runtime'],
  ['stop_signal', '--stop-signal'], ['pull_policy', '--pull']
];
export const switches = new Set(['init', 'stdin_open', 'tty', 'read_only', 'privileged']);
export const repeated = new Set([
  'environment', 'env_file', 'ports', 'expose', 'volumes', 'volumes_from', 'tmpfs',
  'extra_hosts', 'dns', 'dns_search', 'dns_opt', 'labels', 'cap_add', 'cap_drop',
  'devices', 'group_add', 'security_opt', 'sysctls'
]);
export const fields = new Map(options.flatMap(([field, ...flags]) => flags.map(flag => [flag, field])));
fields.set('--entrypoint', 'entrypoint');
fields.set('--mount', 'volumes');

export const fail = code => { throw new Error(code); };
export const mapping = value => value && typeof value === 'object' && !Array.isArray(value);
export function literal(value) {
  if (!['string', 'number', 'boolean'].includes(typeof value) || String(value).includes('\0')) fail('result');
  return String(value).replace(/\$\$|\$(?=[{A-Za-z_])/g, match => match === '$$' ? '$' : fail('variables'));
}

export function parseMount(value) {
  const mount = { type: 'volume' };
  for (const part of value.split(',')) {
    const [key, ...rest] = part.split('=');
    const data = rest.join('=');
    if (key === 'type') mount.type = data;
    else if (['src', 'source'].includes(key)) mount.source = data;
    else if (['dst', 'destination', 'target'].includes(key)) mount.target = data;
    else if (['ro', 'readonly'].includes(key) && ['', 'true', 'false'].includes(data)) mount.read_only = data !== 'false';
    else fail('mount');
  }
  if (!['bind', 'volume', 'tmpfs'].includes(mount.type) || !mount.target || (mount.type === 'bind' && !mount.source)) fail('mount');
  return mount;
}

function mountArgument(mount) {
  const { type, source, target, read_only, ...extra } = mount;
  if (Object.keys(extra).length || !['bind', 'volume', 'tmpfs'].includes(type) || !target ||
      (type === 'bind' && !source) || (read_only != null && typeof read_only !== 'boolean')) fail('mount');
  const parts = ['type=' + type];
  if (source != null) parts.push('source=' + literal(source));
  parts.push('target=' + literal(target));
  if (parts.some(part => part.includes(',') || part.includes('"'))) fail('mount');
  if (read_only) parts.push('readonly');
  return parts.join(',');
}

function portArgument({ host_ip, published, target, protocol }) {
  if (!target || (host_ip && !published)) fail('result');
  const host = host_ip ? literal(host_ip) : '';
  const prefix = host ? (host.includes(':') && !host.startsWith('[') ? '[' + host + ']:' : host + ':') : '';
  return prefix + (published == null ? '' : literal(published) + ':') + literal(target) + (protocol ? '/' + literal(protocol) : '');
}

export function appendOption(tokens, field, flag, value) {
  if (switches.has(field)) {
    if (typeof value !== 'boolean') fail('result');
    if (value) tokens.push(flag);
  } else if (mapping(value) && ['environment', 'labels', 'sysctls', 'extra_hosts'].includes(field)) {
    for (const [key, item] of Object.entries(value)) {
      if (!key || /[=\0]/.test(key)) fail('result');
      tokens.push(flag, item === null ? key : key + '=' + literal(item));
    }
  } else if (repeated.has(field)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (field === 'volumes' && mapping(item)) tokens.push('--mount', mountArgument(item));
      else if (field === 'ports' && mapping(item)) tokens.push(flag, portArgument(item));
      else tokens.push(flag, literal(item));
    }
  } else tokens.push(flag, literal(value));
}
