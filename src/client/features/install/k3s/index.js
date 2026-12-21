import { downloadRequestUrl, staticAssetUrl } from '../../../common/download-cache-policy.js';
import { createDownloadProgress } from '../../../common/download-progress.js';
import { downloadBundle } from '../download.js';
import { bundlePlan, configuration, createPlan, templateDefaults, validRelease } from './bundle.js';
import { expandNodes, ipv4, network } from './nodes.js';
import { bindGroups } from './groups.js';
import { shareInstallConfig } from '../share.js';
import { messages } from '../messages.js';

const labels = {
  base: ['基础配置', 'Basic settings'], inventory: ['节点分组', 'Node groups'],
  cluster: ['集群配置', 'Cluster settings'],
  arch: ['CPU 架构', 'CPU architecture'], release: ['K3s 版本', 'K3s release'],
  nodes: ['nodes.conf · 紧凑配置', 'nodes.conf · Compact inventory'],
  endpoint: ['集群接入地址（可选）', 'Cluster endpoint (optional)'],
  endpointHint: ['留空自动使用首台 Server IP', 'Leave blank to use the first server’s IP'],
  dir: ['数据目录', 'Data directory'], days: ['期望证书有效期（天）', 'Requested certificate days'],
  pod: ['Pod 网段', 'Pod CIDR'], service: ['Service 网段', 'Service CIDR'],
  traefik: ['Traefik', 'Traefik'], servicelb: ['ServiceLB', 'ServiceLB'],
  storage: ['本地存储', 'Local storage'], metrics: ['资源指标', 'Metrics server'],
  snapshots: ['etcd 定时快照', 'Scheduled etcd snapshots'], hours: ['快照间隔（小时）', 'Snapshot interval (hours)'],
  retention: ['保留快照数', 'Snapshots to retain'],
  invalid: ['请按示例填写节点名、IPv4 和角色。', 'Check the node name, IPv4 and role on each line.'],
  duplicate: ['节点名和 IPv4 不能重复。', 'Node names and IPs must be unique.'],
  init: ['仅允许一个 server-init，且只能填写单个 IP。', 'Use exactly one server-init with a single IP.'],
  template: ['多个地址需要编号模板，如 k3s-agent-{001}。', 'Multiple IPs need a template such as k3s-agent-{001}.'],
  range: ['请检查 IPv4 地址和范围顺序。', 'Check the IPv4 addresses and range order.'],
  limit: ['清单最多支持 65536 个地址。', 'The inventory supports up to 65,536 addresses.'],
  conflict: ['节点 IP 与 Pod 或 Service 网段冲突。', 'A node IP overlaps a pod or service network.'],
  ip: ['请输入 IPv4 地址。', 'Enter an IPv4 address.'],
  cidr: ['请填写有效的 IPv4 网络地址，Pod 至少 /24，Service 至少 /28。', 'Enter an IPv4 network of at least /24 for pods or /28 for services.'],
  overlap: ['两个网段不能重叠。', 'Network ranges must not overlap.'],
  hint: ['所有节点共用一个包。浏览器为每次新下载生成独立令牌，请妥善保管。内网运行 bash package.sh 管理多套配置，扩容请保留原令牌。', 'Use one archive for all nodes. Each download creates a new secret locally. Keep it private. Manage clusters offline with bash package.sh. Keep the original token when adding nodes.'],
  yes: ['启用', 'Enabled'], no: ['禁用', 'Disabled'], share: ['分享', 'Share'], retry: ['重试版本加载', 'Retry versions'],
  download: ['下载', 'Download'], stop: ['停止下载', 'Stop download'],
  versionUnavailable: ['分享的版本已不可用，请重新选择版本', 'Shared version unavailable; select another version'],
  loading: ['正在加载版本…', 'Loading versions…'], error: ['版本加载失败，请重试。', 'Could not load versions. Try again.'],
  failed: ['下载失败', 'Download failed'], unsupported: ['请使用支持本地文件暂存的浏览器。', 'Use a browser with local file storage.'],
  usage: ['解压进入 k3s-offline，检查两份配置。依次在 server-init、其余 Server 和 Agent 执行 sudo bash install.sh。证书天数以实际签发结果为准。', 'Extract and open k3s-offline. Review both configs, then run sudo bash install.sh on server-init, remaining servers and agents in order. Verify actual certificate lifetimes.']
};

const option = (value, label) => `<option value="${value}" data-label="${label}"></option>`;
const toggle = option('true', 'yes') + option('false', 'no');
function field(key, options, attrs = '') {
  const id = `id="k3s-${key}" name="${key}"`;
  return `<div class="${options ? 'source' : 'image'}-fields"><label for="k3s-${key}" data-label="${key}"></label>
    ${options ? `<select ${id} required>${options}</select>` : `<input ${id} spellcheck="false" ${attrs}>`}</div>`;
}

export function initK3s(panel, { flash = () => {}, shared } = {}) {
  panel.innerHTML = `<form class="install-card" autocomplete="off">
    <div class="k3s-base-header">
      <h3 data-label="base"></h3>
      <button class="generate-button button-secondary" type="button" data-label="retry" hidden></button>
    </div>
    <div class="install-fields k3s-base-fields">
      ${field('arch', '<option value="arm64">aarch64 / arm64</option><option value="amd64">x86_64 / amd64</option>')}
      ${field('release', '<option value=""></option>')}
      <div class="install-actions k3s-actions">
        <button class="generate-button" type="submit"></button>
        <button class="generate-button button-secondary share-button" type="button" data-label="share"></button>
      </div>
    </div>
    <div class="install-progress-row transfer-status"><p role="status"></p><p class="transfer-detail" hidden></p>
      <span class="transfer-metrics" hidden></span><div class="transfer-track" hidden><progress max="100" aria-label="K3s"></progress><img src="${staticAssetUrl('docker-icon.svg')}" width="30" height="22" alt=""></div></div>
    <fieldset class="k3s-settings">
      <div class="k3s-nodes">
        <h3 data-label="inventory"></h3>
        <p data-group-label="help"></p>
        <div class="k3s-group-list"></div>
        <div class="k3s-group-footer">
          <button type="button" class="generate-button button-secondary" data-group-label="add" data-add-group></button>
          <p id="k3s-node-status" role="status" data-node-summary></p>
        </div>
        <p data-group-label="raw" hidden></p>
        <div class="k3s-inventory">
          <div><label for="k3s-nodes" data-label="nodes"></label>
            <textarea id="k3s-nodes" name="nodes" rows="6" required spellcheck="false" wrap="off" aria-describedby="k3s-node-status"></textarea></div>
          <div><label for="k3s-expanded" data-group-label="preview"></label>
            <textarea id="k3s-expanded" data-node-preview rows="6" readonly wrap="off"></textarea></div>
        </div>
      </div>
      <h3 data-label="cluster"></h3>
      <div class="install-fields k3s-four">
        ${field('endpoint', null, 'maxlength="15"')}
        ${field('dir', null, 'required pattern="(?:/[a-zA-Z0-9_\\-][a-zA-Z0-9_.\\-]*)+"')}
        ${field('pod', null, 'required')}${field('service', null, 'required')}
        ${field('traefik', toggle)}${field('servicelb', toggle)}
        ${field('storage', toggle)}${field('metrics', toggle)}
        ${field('days', null, 'required type="number" min="1" max="99999"')}
        ${field('snapshots', toggle)}
        ${field('hours', [1, 2, 3, 4, 6, 8, 12, 24].map(h => `<option>${h}</option>`).join(''))}
        ${field('retention', null, 'required type="number" min="1" max="99999"')}
      </div>
    </fieldset>
    <p data-label="hint"></p>
    <div class="install-package-grid k3s-preview">
      <div class="command-block"><div class="command-meta"><span id="k3s-package">K3s</span></div><code tabindex="0" role="region" aria-labelledby="k3s-package"></code></div>
      <div class="command-block"><div class="command-meta"><span id="k3s-config">cluster.conf</span></div><code tabindex="0" role="region" aria-labelledby="k3s-config"></code></div>
    </div><p data-label="usage"></p>
  </form>`;
  const $ = selector => panel.querySelector(selector);
  const form = $('form'), fields = form.elements, button = $('[type=submit]'), share = $('[data-label=share]'), retry = $('[data-label=retry]');
  const progress = createDownloadProgress({
    row: $('.transfer-status'), status: $('.transfer-status [role=status]'), detail: $('.transfer-detail'), metrics: $('.transfer-metrics'),
    track: $('.transfer-track'), fill: $('progress'), icon: $('img')
  });
  const groups = bindGroups($('.k3s-nodes'), fields.nodes);
  const { templates, files } = __K3S_EDITOR__;
  for (const [key, value] of Object.entries(templateDefaults(templates))) fields[key].value = value;
  if (shared) for (const [key, value] of Object.entries(shared)) {
    if (key !== 'release') fields[key].value = value;
  }
  groups.readSource();
  let controller, state = 'loading', text, selectedRelease = shared?.release, sharing = false, english = false;
  const shareMessages = () => messages[english ? 'en' : 'zh-CN'];

  // Expanding a large inventory is independent of version and component changes.
  let lastInventory;
  function render() {
    const options = Object.fromEntries([...form.querySelectorAll('[name]')].map(input => [input.name, input.value]));
    fields.endpoint.setCustomValidity(!options.endpoint || ipv4(options.endpoint) ? '' : text.ip);
    const pod = network(options.pod), service = network(options.service);
    if (!lastInventory || lastInventory.nodes !== options.nodes || lastInventory.pod !== options.pod ||
        lastInventory.service !== options.service || lastInventory.text !== text) {
      groups.render(expandNodes(options.nodes, [pod, service]), text);
      lastInventory = { nodes: options.nodes, pod: options.pod, service: options.service, text };
    }
    fields.pod.setCustomValidity(pod && pod.end - pod.start >= 255 ? '' : text.cidr);
    fields.service.setCustomValidity(!service ? text.cidr :
      pod && service.start <= pod.end && pod.start <= service.end ? text.overlap : '');
    for (const key of ['days', 'retention']) {
      fields[key].setCustomValidity(/^[1-9][0-9]{0,4}$/.test(options[key]) ? '' : '1 – 99999');
    }
    const plan = options.release && bundlePlan(options);
    $('#k3s-package').textContent = plan ? plan.filename : 'K3s';
    $('[aria-labelledby=k3s-package]').textContent = plan
      ? [plan.folder + '/', ...plan.editable, ...files, 'release/VERSION', 'dist-info.txt',
          ...plan.assets.map(([, name]) => name), 'SHA256SUMS'].join('\n') : text[state];
    $('[aria-labelledby=k3s-config]').textContent = configuration(templates, options)['cluster.conf'];
    button.textContent = controller ? text.stop : text.download;
    button.classList.toggle('is-stoppable', !!controller);
    button.disabled = !plan;
    share.disabled = !!controller || sharing;
    retry.hidden = state !== 'error';
    retry.disabled = !!controller || state === 'loading';
    fields.arch.disabled = !!controller;
    fields.release.disabled = !!controller || state === 'loading' || state === 'error';
    if (state) {
      fields.release.options[0].textContent = text[state];
      progress.info(text[state]);
    }
    return options;
  }
  async function fetchJson(url, init) {
    const response = await fetch(url, init);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
  async function load() {
    selectedRelease = fields.release.value || selectedRelease;
    fields.release.replaceChildren(new Option('', ''));
    state = 'loading';
    render();
    try {
      const { versions } = await fetchJson(downloadRequestUrl('/api/install/k3s/catalog'), { cache: 'no-store' });
      if (!Array.isArray(versions) || !versions.length || !versions.every(validRelease)) throw new Error('Invalid K3s versions');
      const choices = versions.map((value, i) => new Option(i ? value : value + ' · stable', value));
      const missingVersion = selectedRelease && !versions.includes(selectedRelease);
      if (missingVersion) {
        const placeholder = new Option('', '');
        placeholder.disabled = true;
        choices.unshift(placeholder);
      }
      fields.release.replaceChildren(...choices);
      if (versions.includes(selectedRelease)) fields.release.value = selectedRelease;
      selectedRelease = fields.release.value;
      state = missingVersion ? 'versionUnavailable' : '';
      progress.clear();
    } catch { state = 'error'; }
    render();
  }
  form.addEventListener('input', render);
  form.addEventListener('change', () => {
    if (state === 'versionUnavailable' && fields.release.value) { state = ''; progress.clear(); }
    render();
  });
  retry.addEventListener('click', load);
  share.addEventListener('click', () => {
    if (controller || sharing) return;
    const options = render();
    if (!form.reportValidity()) return;
    sharing = true;
    return shareInstallConfig('k3s', { ...options, release: options.release || selectedRelease || '' },
      share, shareMessages, flash, () => { sharing = false; render(); });
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (controller) { controller.abort(); return; }
    const options = render();
    if (!options.release || !form.reportValidity()) return;
    controller = new AbortController();
    $('fieldset').disabled = true;
    render();
    try {
      // Keep one generated token per download, including retries of individual assets.
      let buildPlan;
      await downloadBundle({
        filename: bundlePlan(options).filename, progress, signal: controller.signal, text,
        async plan(signal) {
          buildPlan ??= createPlan(options, await fetchJson(staticAssetUrl('k3s-toolkit.json'), { signal }));
          return buildPlan();
        }
      });
    } catch (error) { progress.fail(error, controller.signal.aborted); }
    finally {
      controller = null;
      $('fieldset').disabled = false;
      render();
    }
  });
  return { setLanguage(en) {
    const first = !text;
    english = en;
    text = Object.fromEntries(Object.entries(labels).map(([key, pair]) => [key, pair[Number(en)]]));
    panel.querySelectorAll('[data-label]').forEach(node => { node.textContent = text[node.dataset.label]; });
    fields.endpoint.placeholder = text.endpointHint;
    groups.setLanguage(en);
    progress.setLanguage(en ? 'en' : 'zh-CN');
    if (first) void load();
    else render();
  } };
}
