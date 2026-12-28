import shell from 'shell-quote';
import { parse, stringify } from 'yaml';
import { splitImageReference } from '../../../common/image-syntax.js';
import options from './options.js';

const byFlag = new Map(options.flatMap(([field, kind, ...flags]) => flags.map(flag => [flag, { field, kind }])));
const byField = new Map(options.filter(([field]) => field).map(([field, kind, flag]) => [field, { kind, flag }]));

export const inputLimit = 64 * 1024;

const fail = code => { throw new Error(code); };
const mapping = value => value && typeof value === 'object' && !Array.isArray(value);
const volumePrefix = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?=:)/;

function literal(value) {
  if (!['string', 'number', 'boolean'].includes(typeof value) || String(value).includes('\0')) fail('result');
  return String(value).replace(/\$\$|\$(?=[{A-Za-z_])/g, match => match === '$$' ? '$' : fail('variables'));
}

// shell-quote expands dollars and tolerates unfinished quotes. Leave all
// word splitting and detection of shell operators, comments and globs to it.
function words(input, run = false) {
  const source = input.trimStart().replaceAll('\r\n', '\n');
  const syntax = /'[^']*'|"(?:[^"\\]|\\.)*"|\\.|['"\\]|\n\s*|\$['"]|[$`#|&;()<>*?]/gs;
  const command = source.replace(syntax, (part, i) => {
    if (part === '\\\n') return '';
    if (part.startsWith('\n')) return run && i + part.length < source.length ? fail('run') : ' ';
    if (part === '\\*' || part === '\\?') return "'" + part[1] + "'";
    if (part === '$' || (part === '#' && i && !/\s/.test(source[i - 1]))) return '\\' + part;
    if (part.length === 1 && /['"\\]/.test(part)) fail('shell');
    if (part.startsWith('"')) return part.replace(/\\.|`|\$\(|\$/gs, ch => {
      if (ch === '\\\n') return '';
      if (run && (ch === '`' || ch === '$(')) fail('shell');
      return ch.startsWith('$') ? '\\' + ch : ch === '\\`' ? '`' : ch;
    });
    if (part.startsWith('$') || (run && part === '`')) fail('shell');
    return run || part.length > 1 ? part : "'" + part + "'";
  });
  const tokens = shell.parse(command);
  if (tokens.some(token => typeof token !== 'string' || token.includes('\0'))) fail('shell');
  return tokens;
}

function omitHostPorts(settings, warnings) {
  if (settings.network_mode === 'host' && settings.ports != null) {
    delete settings.ports;
    warnings.add('host');
  }
}

function toCompose(input, warnings) {
  const tokens = words(input, true).map(word => word.replaceAll('$', () => '$$'));
  let i = tokens[1] === 'container' ? 2 : 1;
  if (tokens[0] !== 'docker' || tokens[i++] !== 'run') fail('run');
  const values = {};
  while (tokens[i]?.startsWith('-')) {
    const token = tokens[i++];
    if (token === '--') break;
    const long = token.startsWith('--') ? token.split('=', 1)[0] : '';
    // Only short toggles can precede another flag in the same word.
    for (let end = long.length || 2; ; end++) {
      const flag = long || '-' + token[end - 1];
      if (flag === '--mount') fail('short');
      const { field, kind } = byFlag.get(flag) ?? fail('option');
      if (kind === 'toggle') {
        const state = token[end] === '=' ? token.slice(end + 1) : 'true';
        if (state !== 'true' && state !== 'false') fail('option');
        if (field) values[field] = state === 'true';
        else warnings.add('lifecycle');
        if (end < token.length && token[end] !== '=') continue;
      } else {
        const value = end < token.length ? token.slice(end).replace(/^=/, '') : tokens[i++] ?? fail('image');
        if (field === 'network_mode' && field in values) fail('option');
        if (field === 'entrypoint') values.entrypoint = value ? [value] : [];
        else if (kind === 'value') values[field] = value;
        else (values[field] ??= []).push(value);
      }
      break;
    }
  }
  const image = tokens[i++], ref = splitImageReference(image);
  if (!ref) fail('image');
  const name = ref.repository.split('/').at(-1);
  const service = { image }, doc = { services: { [name]: service } };
  omitHostPorts(values, warnings);
  const network = values.network_mode;
  if (network && !/^(host|bridge|none|container:.+)$/.test(network)) {
    doc.networks = { [network]: { external: true } };
    service.networks = [network];
    delete values.network_mode;
  }
  for (const mount of values.volumes || []) {
    const source = mount.match(volumePrefix)?.[0];
    if (source) (doc.volumes ??= Object.create(null))[source] = { external: true };
  }
  for (const key of byField.keys()) if (key in values) service[key] = values[key];
  if (tokens.length > i) service.command = tokens.slice(i);
  if (input.includes('$')) warnings.add('variablesRun');
  if (doc.volumes || doc.networks) warnings.add('external');
  return stringify(doc, { blockQuote: false, lineWidth: 0 });
}

const args = value => value == null ? [] : Array.isArray(value) ? value.map(literal) : words(literal(value));

function optionValues(field, kind, value, volumes) {
  if (kind === 'value') return [literal(value)];
  if (mapping(value) && ['environment', 'labels', 'sysctls', 'extra_hosts'].includes(field)) {
    return Object.entries(value).map(([key, item]) => {
      if (!key || /[=\0]/.test(key)) fail('result');
      return item === null ? key : key + '=' + literal(item);
    });
  }
  const items = Array.isArray(value) ? value : [value];
  return items.map(item => {
    if (mapping(item) && (field === 'volumes' || field === 'ports')) fail('short');
    if (field !== 'volumes') return literal(item);
    return literal(item).replace(volumePrefix, source => {
      if (!volumes || !Object.hasOwn(volumes, source)) return source;
      const name = volumes[source]?.name ?? source;
      if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) fail('result');
      return name;
    });
  });
}

export const parseCompose = (text, maxAliasCount) => parse(text, { merge: true, maxAliasCount });

function toRun(input, warnings) {
  const doc = parseCompose(input, 50);
  if (!mapping(doc?.services)) fail('compose');
  const services = Object.values(doc.services);
  if (!services.length) fail('compose');
  if (services.length > 100) fail('services');
  if (doc.networks || doc.volumes || doc.name) warnings.add('external');
  warnings.add('review');
  return services.map(service => {
    const { image, networks, entrypoint, command, ...settings } = service ?? {};
    if (typeof image !== 'string' || !splitImageReference(literal(image))) fail('image');
    omitHostPorts(settings, warnings);
    const tokens = ['docker', 'run', '-d'];
    for (const [field, value] of Object.entries(settings)) {
      if (value == null || field.startsWith('x-')) continue;
      const option = byField.get(field);
      if (!option) { warnings.add('orchestration'); continue; }
      const { flag, kind } = option;
      if (kind === 'toggle') {
        if (typeof value !== 'boolean') fail('result');
        tokens.push(value ? flag : flag + '=false');
      } else {
        for (const item of optionValues(field, kind, value, doc.volumes)) tokens.push(flag, item);
      }
    }
    if (networks) {
      if (settings.network_mode || !(Array.isArray(networks) || mapping(networks))) fail('result');
      for (const key of Array.isArray(networks) ? networks : Object.keys(networks)) {
        tokens.push('--network', literal(doc.networks?.[key]?.name ?? key));
      }
      warnings.add('external');
    }
    const entry = args(entrypoint);
    if (entrypoint != null) tokens.push('--entrypoint', entry.shift() ?? '');
    return shell.quote([...tokens, image, ...entry, ...args(command)]);
  }).join('\n\n');
}

export function convert(input, direction) {
  if (!input.trim()) fail('empty');
  if (input.length > inputLimit || new TextEncoder().encode(input).length > inputLimit) fail('size');
  const warnings = new Set();
  const output = direction === 'run-to-compose' ? toCompose(input, warnings)
    : direction === 'compose-to-run' ? toRun(input, warnings) : fail('direction');
  return { output, warnings: [...warnings] };
}
