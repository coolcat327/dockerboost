export function ipv4(ip) {
  const bytes = ip.split('.');
  return bytes.length === 4 && bytes.every(n => /^(0|[1-9]\d{0,2})$/.test(n) && Number(n) <= 255);
}

function numeric(ip) {
  return ip.split('.').reduce((a, n) => a * 256 + Number(n), 0);
}

function address(value) {
  return [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join('.');
}

export function network(value) {
  const [ip, bits, extra] = value.split('/');
  if (!ipv4(ip) || extra !== undefined || !/^([1-9]|1\d|2[0-8])$/.test(bits)) return;
  const start = numeric(ip);
  const size = 2 ** (32 - Number(bits));
  if (start % size === 0) return { start, end: start + size - 1 };
}

// Keep the same compact inventory syntax and expansion order as offline/scripts/nodes.sh.
export function expandNodes(source, networks = [], { partial = false } = {}) {
  const names = new Set(), ips = new Set(), rows = [];
  let servers = 0, init = 0, line = 0;
  const issue = error => ({ error, line });
  for (const raw of source.trim().split(/\r?\n/)) {
    line++;
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const [pattern, list, role, extra] = raw.split('|');
    if (extra !== undefined || !['server-init', 'server', 'agent'].includes(role)) return issue('invalid');
    if (role === 'server-init' && (++init > 1 || /[,-]/.test(list))) return issue('init');
    const template = pattern.match(/\{(\d{1,9})\}/);
    if (!template && /[,-]/.test(list)) return issue('template');
    let serial = Number(template?.[1]);
    if (template && !serial) return issue('invalid');
    for (const part of list.split(',')) {
      let [first, last = first, rest] = part.split('-');
      if (/^\d+$/.test(last)) last = first.replace(/\d+$/, last);
      if (rest !== undefined || !ipv4(first) || !ipv4(last)) return issue('range');
      const start = numeric(first), end = numeric(last);
      if (start > end) return issue('range');
      if (rows.length + end - start + 1 > 65536) return issue('limit');
      for (let value = start; value <= end; value++) {
        const name = template ? pattern.replace(template[0], String(serial++).padStart(template[1].length, '0')) : pattern;
        if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) return issue('invalid');
        if (names.has(name) || ips.has(value)) return issue('duplicate');
        if (networks.some(net => net && value >= net.start && value <= net.end)) return issue('conflict');
        names.add(name);
        ips.add(value);
        if (role !== 'agent') servers++;
        rows.push({ name, ip: address(value), role });
      }
    }
  }
  if (!partial && init !== 1) return issue('init');
  return { rows, servers, agents: rows.length - servers };
}

export function nextSerial(rows, group) {
  const prefix = 'k3s-' + group + '-';
  let highest = 0;
  for (const { name } of rows) {
    const tail = name.slice(prefix.length);
    if (name.startsWith(prefix) && /^\d{1,9}$/.test(tail)) highest = Math.max(highest, Number(tail));
  }
  return String(highest + 1).padStart(3, '0');
}
