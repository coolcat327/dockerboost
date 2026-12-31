import { expandNodes } from './nodes.js';

const labels = {
  role: ['安装角色', 'Install role'],
  group: ['名称分组', 'Name group'],
  start: ['起始编号', 'Start at'],
  addresses: ['IPv4 或 IP 段', 'IPv4 or ranges'],
  add: ['添加分组', 'Add group'],
  remove: ['移除', 'Remove'],
  custom: ['当前清单包含自定义格式，请直接编辑 nodes.conf。', 'Edit nodes.conf directly when using custom node names or syntax.']
};

const groupLine = /^k3s-([a-z0-9]+(?:-[a-z0-9]+)*)-(\d{1,9}|\{\d{1,9}\})\|([^|]*)\|(server-init|server|agent)$/;
const defaultGroup = role => role === 'agent' ? 'agent' : 'server';
const field = (key, attrs = '') => `<div class="image-fields"><label data-group-label="${key}"></label>
  <input data-key="${key}" spellcheck="false" autocorrect="off" autocapitalize="none" required ${attrs}></div>`;

export function bindGroups(root, source) {
  const list = root.querySelector('.k3s-group-list');
  const add = root.querySelector('[data-add-group]');
  const custom = root.querySelector('[data-custom-groups]');
  let entries, sourceValue, id = 0, english = false;
  const word = key => labels[key][Number(english)];

  function translate() {
    add.textContent = word('add');
    custom.textContent = word('custom');
    for (const [index, row] of [...list.children].entries()) {
      for (const label of row.querySelectorAll('[data-group-label]')) {
        label.textContent = word(label.dataset.groupLabel);
      }
      row.querySelector('button').setAttribute('aria-label', english ? `Remove group ${index + 1}` : `移除第 ${index + 1} 个分组`);
    }
  }

  function suggestedStart(group, excluded) {
    const prefix = 'k3s-' + group + '-';
    let highest = 0;
    for (const entry of entries) {
      if (entry === excluded || !entry.line.startsWith(prefix)) continue;
      const { rows = [] } = expandNodes(entry.line, [], { partial: true });
      const last = rows.at(-1)?.name.slice(prefix.length);
      const draft = entry.line.match(groupLine);
      if (/^\d{1,9}$/.test(last)) highest = Math.max(highest, Number(last));
      else if (draft?.[1] === group) highest = Math.max(highest, Number(draft[2].replace(/[{}]/g, '')));
    }
    return String(highest + 1).padStart(3, '0');
  }

  function sync() {
    sourceValue = entries.map(({ line }) => line).join('\n');
    source.value = sourceValue;
    source.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function insert(entry, group, serial, addresses, role) {
    const row = document.createElement('div');
    row.className = 'k3s-group';
    row.innerHTML = `<div class="source-fields"><label data-group-label="role"></label>
      <select data-key="role" aria-describedby="k3s-node-help"><option>server-init</option><option>server</option><option>agent</option></select></div>
      ${field('group', 'maxlength="55" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"')}
      ${field('start', 'maxlength="9" inputmode="numeric" pattern="0*[1-9][0-9]*" aria-describedby="k3s-node-help"')}
      ${field('addresses', 'placeholder="192.168.10.21-30" aria-describedby="k3s-node-help"')}
      <button type="button" class="generate-button button-secondary" data-group-label="remove"></button>`;
    const controls = {};
    for (const input of row.querySelectorAll('[data-key]')) {
      controls[input.dataset.key] = input;
      input.id = 'k3s-group-' + ++id;
      input.previousElementSibling.htmlFor = input.id;
    }
    const templated = serial.startsWith('{');
    let previousRole = role;
    controls.role.value = role;
    controls.group.value = group;
    controls.start.value = serial.replace(/[{}]/g, '');
    controls.addresses.value = addresses;

    function update() {
      const start = controls.start.value;
      const nextRole = controls.role.value;
      const useTemplate = (nextRole === role && templated) ||
        (nextRole !== 'server-init' && (nextRole !== role || /[,-]/.test(controls.addresses.value)));
      const suffix = useTemplate ? '{' + start + '}' : start;
      entry.line = `k3s-${controls.group.value}-${suffix}|${controls.addresses.value}|${nextRole}`;
      sync();
    }

    controls.role.addEventListener('input', () => {
      const nextRole = controls.role.value;
      if (controls.group.value === defaultGroup(previousRole) && defaultGroup(nextRole) !== defaultGroup(previousRole)) {
        controls.group.value = defaultGroup(nextRole);
        controls.start.value = suggestedStart(controls.group.value, entry);
      }
      previousRole = nextRole;
    });
    controls.group.addEventListener('input', () => {
      controls.start.value = suggestedStart(controls.group.value, entry);
    });
    row.addEventListener('input', event => {
      event.stopPropagation();
      update();
    });
    row.querySelector('button').addEventListener('click', () => {
      entries.splice(entries.indexOf(entry), 1);
      row.remove();
      translate();
      sync();
      add.focus();
    });
    list.append(row);
    return controls;
  }

  function readSource() {
    if (sourceValue === source.value) return;
    sourceValue = source.value;
    entries = sourceValue.split('\n').map(line => ({ line }));
    const groups = entries.filter(({ line }) => line.trim() && !line.trimStart().startsWith('#'));
    for (const entry of groups) entry.match = entry.line.match(groupLine);
    const fallback = groups.some(({ match }) => !match || !Number(match[2].replace(/[{}]/g, '')));
    list.replaceChildren();
    add.hidden = fallback;
    custom.hidden = !fallback;
    if (!fallback) {
      for (const entry of groups) insert(entry, ...entry.match.slice(1));
      translate();
    }
  }

  source.addEventListener('input', readSource);
  add.addEventListener('click', () => {
    const start = suggestedStart('agent');
    const entry = { line: `k3s-agent-{${start}}||agent` };
    if (entries.at(-1)?.line === '') entries.splice(-1, 0, entry);
    else entries.push(entry);
    const controls = insert(entry, 'agent', '{' + start + '}', '', 'agent');
    translate();
    sync();
    controls.addresses.focus();
  });
  readSource();

  return { setLanguage(en) {
    english = en;
    translate();
  } };
}
