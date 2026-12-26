import { parse, stringify } from 'yaml';
import shell from 'shell-quote';
import { splitImageReference } from '../../../common/image-syntax.js';
import { shellQuote } from '../../common/shell-quote.js';
import { appendOption, fail, fields, literal, mapping, options, parseMount, repeated, switches } from './options.js';

export const inputLimit = 64 * 1024;

// shell-quote accepts unfinished quotes and expands variables. Protect literal dollars
// before tokenization and only join lines where the shell would consume the backslash.
function tokenize(input) {
  const source = input.trim().replaceAll('\r\n', '\n');
  let quote = '', line = '';
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && quote !== "'") {
      if (++i === source.length) fail('shell');
      if (source[i] !== '\n') line += ch + source[i];
      continue;
    }
    if (ch === '\n' && !quote) fail('run');
    if (quote !== "'") {
      if (ch === '`' || (ch === '$' && source[i + 1] === '(')) fail('shell');
      if (ch === '$') line += '\\';
    }
    if (quote === ch) quote = '';
    else if (!quote && (ch === "'" || ch === '"')) quote = ch;
    line += ch;
  }
  if (quote || line.includes('\0')) fail('shell');
  const tokens = shell.parse(line);
  if (tokens.some(token => typeof token !== 'string')) fail('shell');
  return tokens;
}

const lifecycle = new Set(['-d', '--detach', '--rm']);
const escape = token => token.replaceAll('$', () => '$$');

function toCompose(input, warnings) {
  const tokens = tokenize(input);
  let i = tokens[1] === 'container' ? 2 : 1;
  if (tokens[0] !== 'docker' || tokens[i++] !== 'run') fail('run');
  const values = {}, notes = [];
  while (tokens[i]?.startsWith('-')) {
    const token = tokens[i++];
    if (token === '--') break;
    const [, flag, inline] = token.match(/^(--[^=]+|-.)=?(.*)$/s) || [];
    if (!flag) fail('run');
    const field = fields.get(flag);
    const attached = token !== flag;
    if (lifecycle.has(flag) || switches.has(field)) {
      const grouped = flag.length === 2 && attached && !token.startsWith(flag + '=');
      if (grouped) tokens[--i] = '-' + inline;
      else if (attached && !['true', 'false'].includes(inline)) fail('result');
      if (field) values[field] = inline !== 'false';
      else warnings.add('lifecycle');
      continue;
    }
    if (!field) {
      // Without an explicit value we cannot tell an option argument from the image.
      if (!attached) fail('option');
      notes.push('# ' + JSON.stringify(token));
      warnings.add('options');
      continue;
    }
    const raw = attached ? inline : tokens[i++];
    if (raw === undefined) fail('image');
    const value = escape(raw);
    if (field === 'network_mode' && values.network_mode) fail('option');
    if (repeated.has(field)) (values[field] ??= []).push(flag === '--mount' ? parseMount(value) : value);
    else values[field] = field === 'entrypoint' ? (value ? [value] : []) : value;
  }
  const image = tokens[i++], ref = splitImageReference(image);
  if (!ref) fail('image');
  const name = ref.repository.split('/').at(-1);
  const service = { image }, doc = { services: { [name]: service } };
  if (values.network_mode === 'host') {
    delete values.ports;
    warnings.add('host');
  } else if (values.network_mode && !/^(bridge|none|container:.+)$/.test(values.network_mode)) {
    const network = values.network_mode;
    doc.networks = { [network]: { external: true } };
    service.networks = [network];
    delete values.network_mode;
  }
  for (const mount of values.volumes || []) {
    const source = typeof mount === 'string' ? mount.split(':')[0] : mount.type === 'volume' && mount.source;
    if (source && /^[\w.-]+$/.test(source) && source !== '.' && source !== '..') {
      (doc.volumes ??= Object.create(null))[source] = { external: true };
    }
  }
  for (const [key] of options) if (key in values) service[key] = values[key];
  if (values.entrypoint) service.entrypoint = values.entrypoint;
  if (tokens.length > i) {
    service.command = tokens.slice(i).map(escape);
    warnings.add('command');
  }
  if (input.includes('$')) warnings.add('variablesRun');
  if (doc.volumes || doc.networks) warnings.add('external');
  return [...notes, stringify(doc)].join('\n');
}

const args = value => value == null ? [] : Array.isArray(value) ? value.map(literal) : tokenize(literal(value));
const runFlags = new Map(options.map(([field, flag]) => [field, flag]));
const special = new Set(['image', 'networks', 'command', 'entrypoint']);
const quote = token => /^[A-Za-z0-9_./:@%+=,-]+$/.test(token) ? token : shellQuote(token);

function toRun(input, warnings) {
  const doc = parse(input, { merge: true, maxAliasCount: 50 });
  if (!mapping(doc?.services)) fail('compose');
  const services = Object.values(doc.services);
  if (!services.length) fail('compose');
  if (services.length > 100) fail('services');
  if (doc.networks || doc.volumes || doc.name) warnings.add('external');
  const commands = [];
  for (const service of services) {
    if (typeof service?.image !== 'string' || !splitImageReference(literal(service.image))) fail('image');
    const tokens = ['docker', 'run', '-d'];
    for (const [field, value] of Object.entries(service)) {
      if (value == null || special.has(field) || field.startsWith('x-')) continue;
      const flag = runFlags.get(field);
      if (!flag) { warnings.add('orchestration'); continue; }
      if (field === 'ports' && service.network_mode === 'host') { warnings.add('host'); continue; }
      appendOption(tokens, field, flag, value);
    }
    if (service.networks) {
      if (service.network_mode || !(Array.isArray(service.networks) || mapping(service.networks))) fail('result');
      const networks = Array.isArray(service.networks) ? service.networks : Object.keys(service.networks);
      for (const network of networks) tokens.push('--network', literal(doc.networks?.[network]?.name ?? network));
      warnings.add('external');
    }
    const entry = args(service.entrypoint);
    if (service.entrypoint != null) tokens.push('--entrypoint', entry[0] ?? '');
    tokens.push(service.image, ...entry.slice(1), ...args(service.command));
    commands.push(tokens.map(quote).join(' '));
  }
  warnings.add('review');
  return commands.join('\n\n');
}

export function convert(input, direction) {
  if (!input.trim()) fail('empty');
  if (input.length > inputLimit || new TextEncoder().encode(input).length > inputLimit) fail('size');
  const warnings = new Set();
  const output = direction === 'run-to-compose' ? toCompose(input, warnings)
    : direction === 'compose-to-run' ? toRun(input, warnings) : fail('direction');
  return { output, warnings: [...warnings] };
}
