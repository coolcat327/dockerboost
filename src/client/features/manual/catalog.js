import { staticAssetUrl } from '../../common/download-cache-policy.js';

let catalogRequest;

const translated = value => typeof value?.['zh-CN'] === 'string' && typeof value.en === 'string';
function validEntry(item) {
  return typeof item?.command === 'string' && typeof item.usage === 'string' && translated(item.summary)
    && /^https:\/\/docs\.docker\.com\//.test(item.url)
    && Array.isArray(item.examples) && item.examples.length
    && item.examples.every(example => typeof example?.code === 'string' && translated(example.description))
    && Array.isArray(item.options)
    && item.options.every(option => typeof option?.flag === 'string' && translated(option.description));
}

// Failed requests may be retried; successful requests are shared for this page.
export function loadCatalog() {
  if (!catalogRequest) {
    catalogRequest = fetch(staticAssetUrl('command-manual.json'))
      .then(response => {
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error('Unable to load command manual');
        }
        return response.json();
      })
      .then(commands => {
        if (!Array.isArray(commands) || !commands.length || !commands.every(validEntry)) throw new Error('Invalid command manual');
        return commands;
      })
      .catch(error => { catalogRequest = undefined; throw error; });
  }
  return catalogRequest;
}

const index = new WeakMap();
function entryIndex(item) {
  if (!index.has(item)) {
    const fields = [item.command, item.usage, ...Object.values(item.summary)];
    for (const example of item.examples) fields.push(example.code, ...Object.values(example.description));
    for (const option of item.options) fields.push(option.flag, ...Object.values(option.description));
    const text = fields.join(' ');
    const flags = new Set(text.match(/(?<!\S)--?[a-zA-Z][\w-]*/g));
    index.set(item, { text: text.toLowerCase(), flags, name: item.command.slice('docker '.length) });
  }
  return index.get(item);
}

export function searchCommands(commands, query = '', family = 'all') {
  const scope = family === 'all' ? commands : commands.filter(item => item.family === family);
  const input = query.trim().replace(/\s+/g, ' ').replace(/^sudo /i, '').replace(/^docker-compose\b/i, 'docker compose');
  if (!input) return scope;

  // A pasted command can contain arbitrary filenames, container names and arguments.
  const invocation = input.toLowerCase().replace(/^docker compose (?:(?:-f|--file|-p|--project-name|--profile|--env-file)[= ]\S+ )+/, 'docker compose ');
  const exact = scope.find(item => invocation === item.command || invocation.startsWith(item.command + ' '));
  if (exact) return [exact];

  const terms = input.split(' ').map(term => term.startsWith('-') ? term.split('=')[0] : term.toLowerCase());
  const name = terms.filter(term => !term.startsWith('-')).join(' ');
  const matches = [];
  for (const item of scope) {
    const entry = entryIndex(item);
    if (!terms.every(term => term.startsWith('-') ? entry.flags.has(term) : entry.text.includes(term))) continue;
    const rank = entry.name === name ? 0 : entry.name.endsWith(' ' + name) ? 1 : entry.name.includes(name) ? 2 : 3;
    matches.push({ item, rank });
  }
  return matches.sort((a, b) => a.rank - b.rank).map(match => match.item);
}
