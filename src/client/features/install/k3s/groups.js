import { expandNodes, nextSerial } from './nodes.js';

const labels = {
  role: ['安装角色', 'Install role'], group: ['名称分组', 'Name group'], start: ['起始编号', 'Start at'],
  addresses: ['IPv4 或 IP 段', 'IPv4 or ranges'], remove: ['移除', 'Remove'],
  add: ['添加分组', 'Add group'], preview: ['展开预览', 'Expanded nodes'],
  help: ['节点名格式为 k3s-分组-编号。IP 或地址段用逗号分隔（如 192.168.10.21-30,192.168.10.35），首台 Server 只填一个 IP。',
    'Node names follow k3s-group-number. Separate IPs or ranges with commas (e.g. 192.168.10.21-30,192.168.10.35). Use one IP for server-init.'],
  raw: ['当前使用自定义格式，请直接编辑 nodes.conf。', 'Custom format detected. Edit nodes.conf directly.'],
  even: ['高可用建议至少 3 台 Server，数量为奇数。', 'For HA use an odd number of servers, at least 3.'],
  total: ['节点总数', 'Total nodes']
};

const byRole = role => role === 'agent' ? 'agent' : 'server';
const field = key => `<div class="image-fields"><label data-group-label="${key}"></label><input data-key="${key}" spellcheck="false" required></div>`;

export function bindGroups(root, source) {
  const groups = root.querySelector('.k3s-group-list');
  const add = root.querySelector('[data-add-group]');
  const preview = root.querySelector('[data-node-preview]');
  const summary = root.querySelector('[data-node-summary]');
  let id = 0, english = false;

  function translate() {
    let index = 0;
    root.querySelectorAll('[data-group-label]').forEach(el => {
      el.textContent = labels[el.dataset.groupLabel][Number(english)];
      if (el.dataset.groupLabel === 'remove') {
        index++;
        el.setAttribute('aria-label', english ? `Remove group ${index}` : `移除第 ${index} 个分组`);
      }
    });
  }

  function insert(role, group, start, ips) {
    const row = document.createElement('div');
    row.className = 'k3s-group';
    row.innerHTML = `<div class="source-fields"><label data-group-label="role"></label>
      <select data-key="role"><option>server-init</option><option>server</option><option>agent</option></select></div>
      ${field('group')}${field('start')}${field('addresses')}
      <button class="generate-button button-secondary" type="button" data-group-label="remove"></button>`;
    const controls = {};
    for (const input of row.querySelectorAll('[data-key]')) {
      controls[input.dataset.key] = input;
      input.id = 'k3s-group-' + ++id;
      input.previousElementSibling.htmlFor = input.id;
    }
    controls.role.value = role;
    controls.group.value = group;
    controls.group.maxLength = 55;
    controls.group.pattern = '[a-z0-9](?:[a-z0-9\\-]*[a-z0-9])?';
    controls.start.value = start;
    controls.start.maxLength = 9;
    controls.start.inputMode = 'numeric';
    controls.start.pattern = '0*[1-9][0-9]*';
    controls.addresses.value = ips;
    controls.addresses.placeholder = '192.168.10.21-30';
    const suggest = () => {
      const others = [...groups.children].filter(item => item !== row).map(format).join('\n');
      const { rows = [] } = expandNodes(others, [], { partial: true });
      controls.start.value = nextSerial(rows, controls.group.value);
    };
    controls.role.addEventListener('input', () => {
      if (controls.group.value === byRole(role)) controls.group.value = byRole(controls.role.value);
      role = controls.role.value;
      suggest();
    });
    controls.group.addEventListener('input', suggest);
    controls.start.addEventListener('change', () => {
      if (controls.start.value) controls.start.value = controls.start.value.padStart(3, '0');
      sync();
    });
    row.querySelector('button').addEventListener('click', () => {
      row.remove();
      translate();
      sync();
      add.focus();
    });
    groups.append(row);
    return controls;
  }

  function format(row) {
    const [role, group, start, ips] = [...row.querySelectorAll('[data-key]')].map(input => input.value);
    const serial = start.padStart(3, '0');
    return `k3s-${group}-${role === 'server-init' ? serial : '{' + serial + '}'}|${ips}|${role}`;
  }

  function sync() {
    source.value = [...groups.children].map(format).join('\n');
    source.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Hand-written inventories remain editable even when they use nonstandard names.
  function readSource() {
    groups.replaceChildren();
    const lines = source.value.trim().split(/\r?\n/).filter(Boolean);
    const parsed = lines.length > 100 ? [] : lines.map(line => line.match(/^k3s-([a-z0-9-]+)-(\d{3,9}|\{\d{3,9}\})\|([^|]*)\|(server-init|server|agent)$/));
    const custom = parsed.some(match => !match) || lines.length > 100;
    root.querySelector('[data-group-label=raw]').hidden = !custom;
    add.hidden = custom;
    if (!custom) {
      for (const [, group, serial, ips, role] of parsed) insert(role, group, serial.replace(/[{}]/g, ''), ips);
      translate();
    }
  }

  source.addEventListener('input', readSource);
  groups.addEventListener('input', () => { source.value = [...groups.children].map(format).join('\n'); });
  add.addEventListener('click', () => {
    const { rows = [] } = expandNodes(source.value, [], { partial: true });
    const controls = insert('agent', 'agent', nextSerial(rows, 'agent'), '');
    translate();
    sync();
    controls.addresses.focus();
  });

  return {
    readSource,
    setLanguage(en) { english = en; translate(); },
    render(result, text) {
      const word = key => labels[key][Number(english)];
      const { error, line, rows, servers, agents } = result;
      const location = english ? `Line ${line}` : `第 ${line} 行`;
      const message = error ? `${location} · ${text[error]}` : '';
      source.setCustomValidity(message);
      summary.classList.toggle('has-error', !!error);
      summary.textContent = message || `${word('total')} ${rows.length} · Server ${servers} · Agent ${agents}` +
        (servers < 3 || servers % 2 === 0 ? ' · ' + word('even') : '');
      preview.value = error ? '' : rows.map(({ name, ip, role }) => `${name} | ${ip} | ${role}`).join('\n');
    }
  };
}
