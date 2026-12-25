import { defaults, configuration, bundleFiles, logDriversWithRotation } from './bundle.js';
import { downloadBundle } from '../download.js';
import { shellQuote } from '../../../common/shell-quote.js';
import { buildVersion, downloadRequestUrl, staticAssetUrl } from '../../../common/download-cache-policy.js';
import { clearDownloadCaches } from '../../../common/browser-download-task.js';
import { createDownloadProgress } from '../../../common/download-progress.js';
import { messages } from '../messages.js';
import { shareInstallConfig } from '../share.js';
import { packageTree } from '../package-tree.js';

const translations = {
  'zh-CN': {
    settings: '安装配置 · daemon.json', root: '数据目录', mirrors: '镜像加速地址（可选，多个用逗号分隔）',
    driver: '日志驱动', size: '单个日志大小（k/m/g）', count: '日志保留数量', live: '守护进程重启时保持容器运行', yes: '启用', no: '禁用',
    preview: 'daemon.json 预览', previewInvalid: '请先修正配置项以生成有效的 daemon.json',
    badRoot: '请输入绝对目录，如 /data/docker，不含空格或相对路径段。', badMirror: '请输入 HTTP 或 HTTPS 镜像地址，不带账号、路径或参数，多个地址用英文逗号分隔。',
    badDriver: '请选择支持的 Docker 日志驱动。',
    badSize: '日志大小使用正整数和 k、m 或 g，例如 10m。', badCount: '日志保留数量应为正整数。',
    resources: '相关资源', binariesGuide: 'Docker 静态安装指南', composeGuide: 'Compose 安装指南', online: '在线安装', onlineHelp: '在线安装脚本来自 LinuxMirrors，提供 Docker 安装与换源的交互引导。在联网 Linux 主机上以 root 运行，按提示选择版本和镜像源；需要 Bash 和 curl。', onlineLink: 'LinuxMirrors 安装说明',
    offline: '离线安装', offlineHelp: '适用于 systemd Linux。包含安装说明、Docker 静态包、Compose、daemon.json、服务文件、校验文件及安装/卸载脚本。',
    chooseArch: '请选择 CPU 架构', currentArch: '当前：', chooseVersion: '请先选择 CPU 架构', versionUnavailable: '分享的版本已不可用，请重新选择版本', cpu: 'CPU 架构', dockerVersion: 'Docker 版本', composeVersion: 'Compose 版本', download: '下载', stop: '停止下载', share: '分享', downloadCommand: '下载离线安装包',
    installHelp: '在联网 Linux 机器下载，完成后将 tar 包复制到离线机器。解压：<code>tar -xf docker-offline-*.tar</code>，进入解压出的同名文件夹，再执行 <code>sudo sh install_docker.sh</code>。首次安装读取包内 <code>daemon.json</code>，可在解包后修改；遇到已有 Docker 冲突时自动先卸载清理并备份配置再安装。单独卸载运行 <code>sudo sh uninstall_docker.sh</code>，支持常见包管理器与静态安装，保留镜像和卷数据。', dockerLink: 'Docker 静态包', composeLink: 'Compose 发布版本',
    waiting: '选择版本后自动显示下载命令', loading: '正在读取官方版本列表…', ready: '版本已就绪。', unavailable: '此架构暂无匹配的 Docker / Compose 版本，请选择其他架构。', retry: '请重新选择 CPU 架构重试。', package: '离线安装包',
    unsupported: '此浏览器不支持本地文件暂存，请使用下载命令', failed: '下载失败'
  },
  en: {
    settings: 'Installation settings · daemon.json', root: 'Data directory', mirrors: 'Registry mirrors (optional, comma-separated)',
    driver: 'Log driver', size: 'Log file size (k/m/g)', count: 'Log files to keep', live: 'Keep containers running on daemon restart', yes: 'Enabled', no: 'Disabled',
    preview: 'daemon.json preview', previewInvalid: 'Fix invalid settings to generate a valid daemon.json',
    badRoot: 'Use an absolute directory like /data/docker without spaces or relative segments.', badMirror: 'Enter comma-separated HTTP(S) origins without credentials, paths or parameters.',
    badDriver: 'Select a supported Docker log driver.',
    badSize: 'Enter a positive log size with k, m or g, e.g. 10m.', badCount: 'Enter a positive number of log files.',
    resources: 'Related resources', binariesGuide: 'Docker binary installation guide', composeGuide: 'Compose installation guide', online: 'Online installation', onlineHelp: 'The installation script is provided by LinuxMirrors and guides you through Docker installation and mirror selection. Run as root on an online Linux host; requires Bash and curl.', onlineLink: 'LinuxMirrors installation guide',
    offline: 'Offline installation', offlineHelp: 'For systemd Linux. Includes an installation guide, Docker binaries, Compose, daemon.json, a service unit, checksums and install/uninstall scripts.',
    chooseArch: 'Select CPU architecture', currentArch: 'Current: ', chooseVersion: 'Select CPU architecture first', versionUnavailable: 'Shared version unavailable; select another version', cpu: 'CPU architecture', dockerVersion: 'Docker version', composeVersion: 'Compose version', download: 'Download', stop: 'Stop download', share: 'Share', downloadCommand: 'Download offline bundle',
    installHelp: 'Download on an online Linux host, then transfer the tar to the offline machine. Extract with <code>tar -xf docker-offline-*.tar</code>, enter the extracted folder, then run <code>sudo sh install_docker.sh</code>. Edit <code>daemon.json</code> before first install if needed; conflicting Docker installations are automatically uninstalled with config backup before installing. Run <code>sudo sh uninstall_docker.sh</code> to remove package-manager or static Docker installations while keeping images and volumes.', dockerLink: 'Docker binaries', composeLink: 'Compose releases',
    waiting: 'Select versions to show the download command', loading: 'Loading official versions…', ready: 'Versions ready.', unavailable: 'No matching Docker / Compose versions for this architecture. Choose another architecture.', retry: 'Select the CPU architecture again to retry.', package: 'Offline bundle',
    unsupported: 'Local file storage is unavailable. Use the download command.', failed: 'Download failed'
  }
};

export function initDocker(panel, { flash = () => {}, shared } = {}) {
  const arch = panel.querySelector('#install-arch');
  const docker = panel.querySelector('#install-docker');
  const compose = panel.querySelector('#install-compose');
  const settings = panel.querySelector('#docker-settings');
  const errorMessage = panel.querySelector('#docker-error');
  const daemonPreview = panel.querySelector('#docker-daemon-preview');
  const copyDaemon = panel.querySelector('[data-copy="docker-daemon-preview"]');
  const inputs = Object.entries(defaults).map(([key, value]) => {
    const input = panel.querySelector('#docker-' + key);
    input.value = shared?.[key] ?? value;
    return [key, input];
  });
  const inputMap = Object.fromEntries(inputs);
  let config;
  const version = buildVersion;
  let selectedArch = '', selectedArchLabel = '', requestedDocker = '', requestedCompose = '';
  const currentArch = panel.querySelector('#install-arch-current');
  let hasVersions = false;
  const download = panel.querySelector('#install-download');
  const share = panel.querySelector('#install-share');
  const status = panel.querySelector('#install-status');
  const command = panel.querySelector('#install-command');
  const copyCommand = panel.querySelector('[data-copy="install-command"]');
  const progressTrack = panel.querySelector('#install-progress');
  const progress = createDownloadProgress({
    row: panel.querySelector('.install-progress-row'), status,
    detail: panel.querySelector('#install-detail'), metrics: panel.querySelector('#install-speed'),
    track: progressTrack, fill: progressTrack.querySelector('progress'), icon: progressTrack.querySelector('img')
  });
  let controller;
  let generation = 0, busy = false, sharing = false, text = translations['zh-CN'], state = 'chooseArch', downloadCommand = '';
  const setStatus = (key) => { state = key; progress.info(text[key]); };
  const renderCommand = () => { command.textContent = downloadCommand || text.waiting; copyCommand.disabled = !downloadCommand; };
  const bundleName = () => `docker-offline-${selectedArch}-docker-${docker.value}-compose-${compose.value}`;
  const renderPackage = () => {
    const readyBundle = docker.value && compose.value;
    panel.querySelector('#install-package-name').textContent = readyBundle ? `${bundleName()}.tar` : text.package;
    const preview = panel.querySelector('#install-package-tree');
    preview.classList.toggle('has-directory-tree', !!readyBundle);
    preview.textContent = readyBundle ? packageTree(bundleName(), [
      'readme.md', 'dist-info.txt', 'scripts/common.sh', `docker-${docker.value}.tgz`,
      'docker-compose', 'daemon.json', 'docker.service', 'install_docker.sh', 'uninstall_docker.sh', 'SHA256SUMS'
    ]) : text.waiting;
  };
  const json = async (url, options) => {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  };
  const ready = () => {
    share.disabled = busy || sharing || !config;
    docker.disabled = busy || !hasVersions;
    compose.disabled = busy || !hasVersions;
    settings.disabled = busy;
    download.disabled = !busy && (!docker.value || !compose.value || !config);
    download.textContent = busy ? text.stop : text.download;
    download.classList.toggle('is-stoppable', busy);
  };
  const currentOptions = () => Object.fromEntries(inputs.map(([key, input]) => [key, input.value.trim()]));
  const shareMessages = () => text === translations.en ? messages.en : messages['zh-CN'];
  const invalidate = () => {
    downloadCommand = '';
    const options = currentOptions();
    const usesRotation = logDriversWithRotation.has(options.driver);
    inputMap.size.disabled = !usesRotation;
    inputMap.count.disabled = !usesRotation;
    const result = configuration(options);
    config = result.config;
    errorMessage.hidden = !result.error;
    errorMessage.textContent = text[result.error] || '';
    daemonPreview.textContent = config ? JSON.stringify(config, null, 2) : text.previewInvalid;
    copyDaemon.disabled = !config;
    if (docker.value && compose.value && config) {
      const args = [window.location.origin, selectedArch, docker.value, compose.value, version];
      if (inputs.some(([key, input]) => input.value.trim() !== defaults[key])) args.push(JSON.stringify(config));
      downloadCommand = `curl -fsSL -o .download-docker.sh ${shellQuote(`${window.location.origin}${staticAssetUrl('download-docker.sh')}`)} && sh .download-docker.sh ${args.map(shellQuote).join(' ')}`;
    }
    renderCommand(); renderPackage(); ready();
  };
  settings.addEventListener('input', invalidate);
  settings.addEventListener('change', invalidate);
  async function load() {
    if (!selectedArch) return;
    const current = ++generation, requestedVersion = requestedDocker, requestedComposeVersion = requestedCompose;
    docker.replaceChildren(); compose.replaceChildren(); hasVersions = false; ready(); invalidate();
    setStatus('loading');
    try {
      const data = await json(downloadRequestUrl(`/api/install/catalog?arch=${selectedArch}`), { cache: 'no-store' });
      if (current !== generation) return;
      const composeList = Array.isArray(data.composeVersions) && data.composeVersions.length
        ? data.composeVersions
        : (data.compose ? [data.compose] : []);
      hasVersions = !!data.docker.length && !!composeList.length;
      const missingDocker = hasVersions && requestedVersion && !data.docker.includes(requestedVersion);
      const missingCompose = hasVersions && requestedComposeVersion && !composeList.includes(requestedComposeVersion);
      if (missingDocker) {
        const placeholder = new Option(text.versionUnavailable, '');
        placeholder.disabled = true;
        docker.add(placeholder);
      }
      for (const version of data.docker) docker.add(new Option(version, version));
      if (missingCompose) {
        const placeholder = new Option(text.versionUnavailable, '');
        placeholder.disabled = true;
        compose.add(placeholder);
      }
      for (const version of composeList) compose.add(new Option(version, version));
      if (missingDocker) docker.value = '';
      else if (requestedVersion && data.docker.includes(requestedVersion)) docker.value = requestedVersion;
      if (missingCompose) compose.value = '';
      else if (requestedComposeVersion && composeList.includes(requestedComposeVersion)) compose.value = requestedComposeVersion;
      requestedDocker = '';
      requestedCompose = '';
      setStatus(missingDocker || missingCompose ? 'versionUnavailable' : hasVersions ? 'ready' : 'unavailable'); invalidate();
    } catch (error) { if (current === generation) { state = 'error'; progress.info(`${error.message} · ${text.retry}`); } }
    ready();
  }
  const renderArch = () => { currentArch.textContent = selectedArch ? `${text.currentArch}${selectedArchLabel}` : text.chooseArch; };
  function selectArch(requestedVersion, requestedComposeVersion) {
    if (!arch.value) return;
    if (requestedVersion !== undefined || selectedArch !== arch.value) {
      requestedDocker = requestedVersion || '';
      requestedCompose = requestedComposeVersion || '';
    }
    selectedArch = arch.value;
    selectedArchLabel = arch.selectedOptions[0].textContent;
    renderArch();
    // Return to the current-architecture display so choosing the same real option fires change again.
    arch.value = '';
    return load();
  }
  arch.addEventListener('change', () => selectArch());
  const onVersionChange = () => { invalidate(); if (docker.value && compose.value) setStatus('ready'); };
  docker.addEventListener('change', onVersionChange);
  compose.addEventListener('change', onVersionChange);
  share.addEventListener('click', () => {
    if (busy || sharing || !config) return;
    sharing = true;
    return shareInstallConfig('docker', { ...currentOptions(), arch: selectedArch, docker: docker.value || requestedDocker, compose: compose.value || requestedCompose },
      share, shareMessages, flash, () => { sharing = false; ready(); });
  });
  download.addEventListener('click', async () => {
    if (busy) { controller.abort(); return; }
    controller = new AbortController();
    const { signal } = controller;
    try {
      busy = true; state = 'transfer'; ready(); arch.disabled = docker.disabled = compose.disabled = true;
      invalidate();
      const selection = { arch: selectedArch, docker: docker.value, compose: compose.value };
      const q = new URLSearchParams({ ...selection, version });
      const snapshot = config;
      const filename = `${bundleName()}.tar`;
      await downloadBundle({ filename, signal, progress, text, async plan(attemptSignal) {
        const toolkit = await json(staticAssetUrl('docker-toolkit.json'), { signal: attemptSignal });
        const files = bundleFiles(toolkit, selection, snapshot);
        const asset = kind => `/api/install/asset?${q}&kind=${kind}`;
        return { files, editable: ['daemon.json'], assets: [[asset('docker'), `docker-${docker.value}.tgz`], [asset('compose'), 'docker-compose']] };
      } });
    } catch (error) {
      progress.fail(error, signal.aborted);
    } finally {
      controller.abort();
      controller = null; busy = false;
      arch.disabled = docker.disabled = compose.disabled = false; ready();
    }
  });
  void clearDownloadCaches().catch(() => {});
  invalidate(); renderArch(); setStatus('chooseArch');
  let pendingShared = shared;
  return { setLanguage(message) {
    text = translations[message === messages.en ? 'en' : 'zh-CN'];
    panel.querySelectorAll('[data-install-text]').forEach(node => { node.innerHTML = text[node.dataset.installText]; });
    progress.setLanguage(message === messages.en ? 'en' : 'zh-CN');
    renderArch();
    if (!selectedArch) {
      docker.replaceChildren(new Option(text.chooseVersion, ''));
      compose.replaceChildren(new Option(text.chooseVersion, ''));
    } else if (state === 'versionUnavailable') {
      if (docker.options?.[0] && !docker.options[0].value) docker.options[0].textContent = text.versionUnavailable;
      if (compose.options?.[0] && !compose.options[0].value) compose.options[0].textContent = text.versionUnavailable;
    }
    invalidate();
    if (state !== 'transfer' && text[state]) progress.info(text[state]);
    if (pendingShared) {
      const restored = pendingShared;
      pendingShared = undefined;
      panel.querySelector('.docker-settings').open = true;
      if (restored.arch) { arch.value = restored.arch; void selectArch(restored.docker, restored.compose); }
    }
  } };
}
