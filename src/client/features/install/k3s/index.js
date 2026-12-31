import { k3sFiles } from '../toolkit-files.js';
import { validK3sRelease, validHelmRelease } from '../../../../common/install-versions.js';
import { fillVersions, loadCatalog, loadToolkit } from '../resources.js';
import { buildVersion, staticAssetUrl } from '../../../common/download-cache-policy.js';
import { shellQuote } from '../../../common/shell-quote.js';
import { createDownloadProgress } from '../../../common/download-progress.js';
import { downloadBundle } from '../download.js';
import { bundlePlan, terminalConfiguration, createPlan, templateDefaults, validToken } from './bundle.js';
import { expandNodes, ipv4, network } from './nodes.js';
import { importBundle, exportBundle } from './repack.js';
import { bindGroups } from './groups.js';
import { shareInstallConfig } from '../share.js';
import { messages } from '../messages.js';
import { packageTree } from '../package-tree.js';

const labels = {
  importTar: ['导入旧安装包', 'Import existing TAR'], leave: ['退出导入', 'Exit import'],
  checking: ['正在本地校验安装包', 'Checking archive locally'], cancel: ['取消导入', 'Cancel import'],
  badTar: ['导入失败。请使用完整、配置有效的 DockerBoost K3s 离线 TAR 包。', 'Import failed. Select an intact DockerBoost K3s TAR with valid settings.'],
  repack: ['导出新包', 'Export TAR'],
  localNote: ['已导入原包，版本和架构已固定。扩容时请保留当前集群的有效 Token，只追加节点。', 'Archive imported. Versions and architecture are locked. To expand, keep the active cluster token and append nodes only.'],
  token: ['集群 Token（可选）', 'Cluster token (optional)'],
  tokenPlaceholder: ['8–512 位，留空生成 8 位', '8–512, blank for 8'],
  invalidToken: ['Token 需为 8–512 个字符，仅支持英文字母、数字和 . _ : + / @ = -', 'Use 8–512 letters (A–Z, a–z), digits or . _ : + / @ = -'],
  base: ['基础配置', 'Basic settings'], inventory: ['节点清单', 'Node inventory'],
  help: ['分组生成 k3s-分组-编号，或直接按 名称|IPv4|角色 编辑。用 {001} 为地址段连续编号，多个地址用逗号分隔。server-init 只填一个地址。',
    'Groups generate k3s-group-number. Edit name|IPv4|role directly as needed. Use {001} to number ranges and commas to separate IPs. Give server-init one address.'],
  preview: ['展开预览', 'Expanded nodes'], total: ['节点总数', 'Total nodes'],
  even: ['高可用建议至少 3 台 Server，数量为奇数。', 'For HA use an odd number of servers, at least 3.'],
  cluster: ['集群配置', 'Cluster settings'],
  arch: ['CPU 架构', 'CPU architecture'], release: ['K3s 版本', 'K3s release'],
  helm: ['Helm 4 版本', 'Helm 4 release'], noHelm: ['不安装', 'Do not install'],
  helmLoading: ['正在加载 Helm 版本…', 'Loading Helm versions…'],
  helmError: ['Helm 版本加载失败，可重试或选择不安装。', 'Could not load Helm versions. Retry or choose not to install.'],
  helmUnavailable: ['分享的 Helm 版本已不可用，请重新选择。', 'Shared Helm release unavailable. Choose another option.'],
  nodes: ['nodes.conf · 紧凑配置', 'nodes.conf · Compact inventory'],
  endpoint: ['集群接入地址（可选）', 'Cluster endpoint (optional)'],
  endpointHint: ['留空用首台 Server IP', 'Default: first server IP'],
  dir: ['数据目录', 'Data directory'], days: ['证书有效期（天）', 'Certificate lifetime (days)'],
  pod: ['Pod 网段', 'Pod CIDR'], service: ['Service 网段', 'Service CIDR'],
  traefik: ['Traefik', 'Traefik'], servicelb: ['ServiceLB', 'ServiceLB'],
  storage: ['本地存储', 'Local storage'], metrics: ['资源指标', 'Metrics server'],
  snapshots: ['etcd 定时快照', 'etcd snapshots'], hours: ['快照间隔（小时）', 'Interval (hours)'],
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
  downloadNote: ['首次部署时，所有节点共用同一份安装包。', 'Use the same archive for all nodes when creating a cluster.'],
  tokenNote: ['请妥善保存原包。扩容时点击「导入旧安装包」，追加节点后导出新包，即可沿用原令牌。',
    'Keep the original archive secure. To add nodes, select “Import existing TAR”, append the nodes and export a new TAR. This keeps the original token.'],
  deploy: ['首次部署', 'New cluster'],
  deployHint: ['进入解包后的 k3s-offline，核对配置，依次在 server-init、其余 Server 和 Agent 执行', 'Open the extracted k3s-offline directory, review both configs and run on server-init, remaining servers and agents in order:'],
  expand: ['集群扩容与配置管理', 'Expansion and configuration'],
  expandHint: ['导入可信的旧安装包，追加节点后导出。也可在解包目录保留原令牌，追加节点后运行', 'Import a trusted archive, append nodes and export. Alternatively, keep the token, append nodes in nodes.conf and run'],
  expandDetail: ['重新打包，仅在新增节点安装。也可用此脚本管理多套集群配置。', 'to rebuild the archive. Install only on new nodes. The script also manages multiple cluster configurations.'],
  yes: ['启用', 'Enabled'], no: ['禁用', 'Disabled'], share: ['分享', 'Share'], retry: ['重试版本加载', 'Retry versions'],
  download: ['下载', 'Download'], stop: ['停止下载', 'Stop download'],
  downloadCommand: ['下载离线安装包', 'Download offline bundle'], copyCommand: ['复制全部', 'Copy all'],
  commandWaiting: ['请选择版本并完成配置后生成下载命令。', 'Select versions and complete the configuration to generate the download command.'],
  versionUnavailable: ['分享的版本已不可用，请重新选择版本', 'Shared version unavailable; select another version'],
  loading: ['正在加载版本…', 'Loading versions…'], error: ['版本加载失败，请重试。', 'Could not load versions. Try again.'],
  failed: ['下载失败', 'Download failed'], unsupported: ['请使用支持本地文件暂存的浏览器。', 'Use a browser with local file storage.']
};

const option = (value, label) => `<option value="${value}" data-label="${label}"></option>`;
const toggle = option('true', 'yes') + option('false', 'no');

function field(key, options, attrs = '', help = '') {
  const id = `id="k3s-${key}" name="${key}"`;
  return `<div class="${options ? 'source' : 'image'}-fields"><label for="k3s-${key}" data-label="${key}"></label>
    ${options ? `<select ${id} ${key === "release" ? "" : "required"} ${attrs}>${options}</select>` : `<input ${id} spellcheck="false" ${attrs}>`}${help}</div>`;
}

export function initK3s(panel, { flash = () => {}, shared } = {}) {
  panel.innerHTML = `<form class="install-card" autocomplete="off">
    <div class="k3s-base-header">
      <h3 data-label="base"></h3>
      <input type="file" accept=".tar" hidden>
      <button class="generate-button button-secondary" type="button" data-import></button>
      <button class="generate-button button-secondary" type="button" data-label="retry" hidden></button>
    </div>
    <div class="install-fields k3s-base-fields">
      ${field('arch', '<option value="arm64">aarch64 / arm64</option><option value="amd64">x86_64 / amd64</option>')}
      ${field('release', '<option value=""></option>')}
      ${field('helm', option('none', 'noHelm'), 'aria-describedby="k3s-helm-status"', '<p id="k3s-helm-status" role="status" hidden></p>')}
      <div class="install-actions k3s-actions">
        <button class="generate-button" type="submit" aria-describedby="k3s-download-note"></button>
        <button class="generate-button button-secondary share-button" type="button" data-label="share"></button>
      </div>
    </div>
    <p id="k3s-download-note" class="k3s-download-note"><strong data-label="downloadNote"></strong> <span data-label="tokenNote"></span></p>
    <div class="install-progress-row transfer-status"><p role="status"></p><p class="transfer-detail" hidden></p>
      <span class="transfer-metrics" hidden></span><div class="transfer-track" hidden><progress max="100" aria-label="K3s"></progress><img loading="lazy" src="${staticAssetUrl('docker-icon.svg')}" width="30" height="22" alt=""></div></div>
    <fieldset class="k3s-settings">
      <div class="k3s-nodes">
        <h3 data-label="inventory"></h3>
        <p id="k3s-node-help" data-label="help"></p>
        <div class="k3s-group-list"></div>
        <div class="k3s-group-footer">
          <button type="button" class="generate-button button-secondary" data-add-group></button>
          <p id="k3s-node-status" role="status"></p>
        </div>
        <p data-custom-groups hidden></p>
        <div class="k3s-inventory">
          <div><label for="k3s-nodes" data-label="nodes"></label>
            <textarea id="k3s-nodes" name="nodes" rows="6" required spellcheck="false" wrap="off" autocorrect="off" autocapitalize="none" aria-describedby="k3s-node-help k3s-node-status"></textarea></div>
          <div><label for="k3s-expanded" data-label="preview"></label>
            <textarea id="k3s-expanded" data-node-preview rows="6" readonly wrap="off"></textarea></div>
        </div>
      </div>
      <h3 data-label="cluster"></h3>
      <div class="install-fields k3s-four">
        ${field('endpoint', null, 'maxlength="15"')}
        ${field('token', null, 'type="text" autocorrect="off" autocapitalize="none"')}
        ${field('dir', null, 'required pattern="(?:/[a-zA-Z0-9_\\-][a-zA-Z0-9_.\\-]*)+"')}
        ${field('days', null, 'required type="number" min="1" max="99999"')}
        ${field('traefik', toggle)}${field('servicelb', toggle)}
        ${field('storage', toggle)}${field('metrics', toggle)}
      </div>
      <div class="install-fields k3s-network-snapshots">
        ${field('pod', null, 'required')}${field('service', null, 'required')}
        ${field('snapshots', toggle)}
        ${field('hours', [1, 2, 3, 4, 6, 8, 12, 24].map(h => `<option>${h}</option>`).join(''))}
        ${field('retention', null, 'required type="number" min="1" max="99999"')}
      </div>
    </fieldset>
    <div class="install-package-grid k3s-preview">
      <div class="command-block"><div class="command-meta"><span id="k3s-package">K3s</span></div><code id="k3s-package-tree" tabindex="0" role="region" aria-labelledby="k3s-package"></code></div>
      <div class="command-block"><div class="command-meta"><span id="k3s-command-label" data-label="downloadCommand"></span><button type="button" class="copy-all" id="k3s-copy-command" aria-labelledby="k3s-copy-command k3s-command-label" data-label="copyCommand" data-copy="k3s-command" disabled></button></div><code id="k3s-command" tabindex="0" role="region" aria-labelledby="k3s-command-label"></code></div>
    </div>
    <div class="k3s-workflows">
      <div>
        <h4 data-label="deploy"></h4>
        <p><span data-label="deployHint"></span> <code>sudo bash install.sh</code></p>
      </div>
      <div>
        <h4 data-label="expand"></h4>
        <p><span data-label="expandHint"></span> <code>bash package.sh</code> <span data-label="expandDetail"></span></p>
      </div>
    </div>
  </form>`;
  const $ = selector => panel.querySelector(selector);
  const form = $('form'), fields = form.elements, button = $('[type=submit]'), share = $('[data-label=share]'), retry = $('[data-label=retry]');
  const progress = createDownloadProgress({
    row: $('.transfer-status'), status: $('.transfer-status [role=status]'), detail: $('.transfer-detail'), metrics: $('.transfer-metrics'),
    track: $('.transfer-track'), fill: $('progress'), icon: $('img')
  });
  const picker = $('[type=file]'), local = $('[data-import]');
  let imported, previous, checking, catalogGeneration = 0;
  const summary = $('#k3s-node-status');
  const { templates } = __K3S_EDITOR__;
  for (const [key, value] of Object.entries(templateDefaults(templates))) fields[key].value = value;
  if (shared) for (const [key, value] of Object.entries(shared)) {
    if (key !== 'release' && key !== 'helm') fields[key].value = value;
  }
  const groups = bindGroups($('.k3s-nodes'), fields.nodes);
  let controller, state = '', text, selectedRelease = shared?.release, sharing = false, english = false;
  let helmState = '', selectedHelm = shared?.helm || 'none';
  const shareMessages = () => messages[english ? 'en' : 'zh-CN'];

  // Expanding a large inventory is independent of version and component changes.
  let lastInventory;
  function render() {
    const options = Object.fromEntries([...form.querySelectorAll('[name]')].map(input => [input.name, input.value]));
    fields.token.setCustomValidity(!options.token || validToken(options.token) ? '' : text.invalidToken);
    fields.endpoint.setCustomValidity(!options.endpoint || ipv4(options.endpoint) ? '' : text.ip);
    const pod = network(options.pod), service = network(options.service);
    if (!lastInventory || lastInventory.nodes !== options.nodes || lastInventory.pod !== options.pod ||
        lastInventory.service !== options.service || lastInventory.text !== text) {
      const { error, line, rows, servers, agents } = expandNodes(options.nodes, [pod, service]);
      const location = english ? `Line ${line}` : `第 ${line} 行`;
      const message = error ? location + ' · ' + text[error] : '';
      fields.nodes.setCustomValidity(message);
      summary.classList.toggle('has-error', !!error);
      summary.textContent = message || `${text.total} ${rows.length} · Server ${servers} · Agent ${agents}` +
        (servers < 3 || servers % 2 === 0 ? ' · ' + text.even : '');
      $('[data-node-preview]').value = error ? '' : rows.map(({ name, ip, role }) => `${name} | ${ip} | ${role}`).join('\n');
      lastInventory = { nodes: options.nodes, pod: options.pod, service: options.service, text };
    }
    fields.pod.setCustomValidity(pod && pod.end - pod.start >= 255 ? '' : text.cidr);
    fields.service.setCustomValidity(!service ? text.cidr :
      pod && service.start <= pod.end && pod.start <= service.end ? text.overlap : '');
    for (const key of ['days', 'retention']) {
      fields[key].setCustomValidity(/^[1-9][0-9]{0,4}$/.test(options[key]) ? '' : '1 – 99999');
    }
    const plan = imported?.plan || (options.release && options.helm && bundlePlan(options));
    local.dataset.import = checking ? 'cancel' : imported ? 'leave' : 'importTar';
    local.textContent = text[local.dataset.import];
    local.disabled = !!controller || sharing;
    $('[data-label=downloadNote]').hidden = !!imported;
    $('[data-label=tokenNote]').textContent = imported ? text.localNote : text.tokenNote;
    $('#k3s-package').textContent = plan ? plan.filename : 'K3s';
    const packagePreview = $('[aria-labelledby=k3s-package]');
    packagePreview.classList.toggle('has-directory-tree', !!plan);
    packagePreview.textContent = plan
      ? packageTree(plan.folder, [...plan.editable, ...k3sFiles, 'release/VERSION',
          ...(plan.assets.some(([, name]) => name.startsWith('release/helm-')) ? ['release/HELM_VERSION'] : []), 'dist-info.txt',
          ...plan.assets.map(([, name]) => name), 'SHA256SUMS']) : text[state || helmState];
    const commandReady = plan && !checking && !controller && form.checkValidity();
    const args = commandReady ? [window.location.origin, options.arch, options.release, options.helm, buildVersion] : [];
    $('#k3s-command').textContent = commandReady
      ? `curl -fsSL -o .download-k3s.sh ${shellQuote(window.location.origin + staticAssetUrl('download-k3s.sh'))} && bash .download-k3s.sh ${args.map(shellQuote).join(' ')} <<'DOCKERBOOST_CONFIG'\n${JSON.stringify(terminalConfiguration(templates, options))}\nDOCKERBOOST_CONFIG` : text.commandWaiting;
    $('#k3s-copy-command').disabled = !commandReady;
    button.textContent = controller ? text.stop : imported ? text.repack : text.download;
    button.classList.toggle('is-stoppable', !!controller);
    button.disabled = !!checking || !plan;
    share.disabled = !!checking || !!controller || sharing || !options.helm;
    retry.hidden = state !== 'error' && helmState !== 'helmError';
    retry.disabled = !!controller || !!checking;
    fields.arch.disabled = !!controller || !!checking || !!imported;
    fields.release.disabled = fields.arch.disabled || state === 'loading' || state === 'error';
    fields.helm.disabled = fields.arch.disabled;
    for (const option of fields.helm.options) {
      if (option.value === 'none') option.textContent = text.noHelm;
      if (!option.value) option.textContent = selectedHelm + ' · ' + (text[helmState] || text.helmUnavailable);
    }
    const helmStatus = $('#k3s-helm-status');
    helmStatus.textContent = text[helmState] || '';
    helmStatus.hidden = !helmState;
    if (state) {
      fields.release.options[0].textContent = state === 'versionUnavailable' ? selectedRelease + ' · ' + text[state] : text[state];
      if (!checking) progress.info(text[state]);
    }
    return options;
  }
  async function load() {
    const generation = catalogGeneration;
    selectedRelease = fields.release.value || selectedRelease;
    fields.release.replaceChildren(new Option('', ''));
    state = 'loading';
    try {
      const { versions } = await loadCatalog('k3s/catalog');
      if (generation !== catalogGeneration) return;
      if (!Array.isArray(versions) || !versions.length || !versions.every(validK3sRelease)) throw new Error('Invalid K3s versions');
      const missingVersion = fillVersions(fields.release, versions, selectedRelease,
        (value, i) => i ? value : value + ' · stable');
      state = missingVersion ? 'versionUnavailable' : '';
      if (!checking) progress.clear();
    } catch { if (generation !== catalogGeneration) return; state = 'error'; }
    render();
  }
  async function loadHelm() {
    const generation = catalogGeneration;
    fillVersions(fields.helm, ['none'], selectedHelm);
    helmState = 'helmLoading';
    try {
      const { versions } = await loadCatalog('k3s/helm/catalog');
      if (generation !== catalogGeneration) return;
      if (!Array.isArray(versions) || !versions.length || !versions.every(validHelmRelease)) throw new Error('Invalid Helm versions');
      const missing = fillVersions(fields.helm, ['none', ...versions], selectedHelm);
      helmState = missing ? 'helmUnavailable' : '';
    } catch { if (generation !== catalogGeneration) return; helmState = 'helmError'; }
    render();
  }
  form.addEventListener('input', render);
  form.addEventListener('change', () => {
    if (state === 'versionUnavailable' && fields.release.value) { state = ''; progress.clear(); }
    if (fields.helm.value) selectedHelm = fields.helm.value;
    if (helmState === 'helmUnavailable' && fields.helm.value) helmState = '';
    render();
  });
  function loadVersions(first = false) {
    const pending = [];
    if (first || state === 'error') pending.push(load());
    if (first || helmState === 'helmError') pending.push(loadHelm());
    render();
    return Promise.all(pending);
  }
  function restore(options) {
    for (const [key, value] of Object.entries(options)) fields[key].value = value;
    fields.nodes.dispatchEvent(new Event('input', { bubbles: true }));
  }
  local.addEventListener('click', () => {
    if (checking) return checking.abort();
    if (!imported) return picker.click();
    imported = null;
    selectedRelease = previous.release;
    selectedHelm = previous.helm;
    fields.release.replaceChildren();
    restore(previous);
    previous = null;
    progress.clear();
    return loadVersions(true);
  });
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || checking || controller || imported) return;
    checking = new AbortController();
    $('fieldset').disabled = true;
    render();
    progress.info(text.checking);
    let percent = 0;
    try {
      const result = await importBundle(file, checking.signal, (bytes, total) => {
        const next = Math.floor(bytes * 100 / total);
        if (next === percent) return;
        percent = next;
        progress.info(text.checking + ' · ' + percent + '%');
      });
      checking.signal.throwIfAborted();
      previous = render();
      previous.release ||= selectedRelease;
      previous.helm ||= selectedHelm;
      catalogGeneration++;
      imported = result;
      state = helmState = '';
      fillVersions(fields.release, [result.options.release]);
      fillVersions(fields.helm, [result.options.helm]);
      restore(result.options);
      progress.clear();
    } catch {
      progress.clear();
      if (!checking.signal.aborted) flash(text.badTar);
    } finally {
      checking = null;
      $('fieldset').disabled = false;
      render();
    }
  });
  retry.addEventListener('click', () => loadVersions());
  share.addEventListener('click', () => {
    if (controller || sharing || checking) return;
    const options = render();
    if (!options.helm || !form.reportValidity()) return;
    sharing = true;
    return shareInstallConfig('k3s', { ...options, release: options.release || selectedRelease || '' },
      share, shareMessages, flash, () => { sharing = false; render(); });
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (checking) return;
    if (controller) { controller.abort(); return; }
    const options = render();
    if (!options.release || !options.helm || !form.reportValidity()) return;
    controller = new AbortController();
    $('fieldset').disabled = true;
    render();
    try {
      if (imported) await exportBundle(imported, options, templates, { progress, signal: controller.signal, text });
      else await downloadBundle({
        filename: bundlePlan(options).filename, progress, signal: controller.signal, text,
        async plan(signal) {
          return createPlan(options, await loadToolkit('k3s', signal));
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
    groups.setLanguage(en);
    fields.token.placeholder = text.tokenPlaceholder;
    fields.endpoint.placeholder = text.endpointHint;
    progress.setLanguage(en ? 'en' : 'zh-CN');
    if (first) void loadVersions(true);
    else render();
  } };
}
