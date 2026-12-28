import { staticAssetUrl } from '../../common/download-cache-policy.js';

const translated = value => typeof value?.['zh-CN'] === 'string' && typeof value.en === 'string';
function validEntry(item) {
  return typeof item?.command === 'string' && typeof item.usage === 'string' && translated(item.summary)
    && /^https:\/\/docs\.docker\.com\//.test(item.url)
    && Array.isArray(item.examples) && item.examples.length
    && item.examples.every(example => typeof example?.code === 'string' && translated(example.description))
    && Array.isArray(item.options)
    && item.options.every(option => typeof option?.flag === 'string' && translated(option.description));
}

// The panel owns the loaded catalog and prevents concurrent loads.
export async function loadCatalog() {
  const response = await fetch(staticAssetUrl('command-manual.json'));
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Unable to load command manual');
  }
  const commands = await response.json();
  if (!Array.isArray(commands) || !commands.length || !commands.every(validEntry)) throw new Error('Invalid command manual');
  return commands;
}

export function searchCommands(commands, query = '') {
  const input = query.trim().replace(/\s+/g, ' ').replace(/^sudo /i, '').replace(/^docker-compose\b/i, 'docker compose');
  if (!input) return commands;
  const lower = input.toLowerCase();
  const exact = commands.find(item => lower === item.command || lower.startsWith(item.command + ' '));
  if (exact) return [exact];

  const terms = input.split(' ').map(term => term.startsWith('-') ? term.split('=')[0] : term.toLowerCase());
  const names = [], matches = [];
  for (const item of commands) {
    const fields = [item.command, item.usage, ...Object.values(item.summary)];
    for (const example of item.examples) fields.push(example.code, ...Object.values(example.description));
    for (const option of item.options) fields.push(option.flag, ...Object.values(option.description));
    const text = fields.join(' ');
    const flags = text.match(/(?<!\S)--?[a-zA-Z][\w-]*/g) || [];
    const body = text.toLowerCase();
    if (!terms.every(term => term.startsWith('-') ? flags.includes(term) : body.includes(term))) continue;
    if (item.command === 'docker ' + lower) names.unshift(item);
    else if (item.command.includes(lower)) names.push(item);
    else matches.push(item);
  }
  return names.concat(matches);
}
