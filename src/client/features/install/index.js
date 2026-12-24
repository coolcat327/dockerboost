import { initDocker } from './docker/index.js';
import { initK3s } from './k3s/index.js';
import { restoreInstallShare } from './share.js';
import { messages } from './messages.js';

export const feature = {
  id: 'install', messages,
  init({ panel, flash = () => {}, sharedInstallHash = '' }) {
    const shared = restoreInstallShare(sharedInstallHash);
    const docker = initDocker(panel, { flash, shared: shared?.mode === 'docker' ? shared.options : undefined });
    const dockerButton = panel.querySelector('#mode-docker');
    const k3sButton = panel.querySelector('#mode-k3s');
    const k3sPanel = panel.querySelector('#install-k3s-panel');
    let k3s, active = false, language = messages['zh-CN'];
    function render() {
      const en = language === messages.en;
      panel.querySelector('.download-modes').setAttribute('aria-label', en ? 'Installation type' : '安装方式');
      panel.querySelector('.panel-kicker').textContent = active ? 'K3S INSTALLATION' : language.kicker;
      panel.querySelector('.panel-copy h2').textContent = active ? (en ? 'Offline K3s installation' : 'K3s 离线安装') : language.title;
      panel.querySelector('.panel-copy p').textContent = active
        ? (en ? 'Embedded etcd HA cluster with 3 servers and 1 agent by default. Servers also run workloads.' : '内置 etcd 高可用集群，默认 3 台 Server 和 1 台 Agent，Server 也参与工作负载调度。')
        : language.description;
      k3s?.setLanguage(en);
      if (active) {
        for (const node of k3sPanel.querySelectorAll('[data-k3s-resource]')) {
          node.textContent = language.k3sResources[node.dataset.k3sResource];
        }
      }
    }
    function select(next) {
      active = next;
      dockerButton.setAttribute('aria-pressed', String(!active));
      k3sButton.setAttribute('aria-pressed', String(active));
      panel.querySelector('#install-docker-panel').hidden = active;
      k3sPanel.hidden = !active;
      if (active) k3s ??= initK3s(k3sPanel.querySelector('#install-k3s-editor'), { flash, shared: shared?.mode === 'k3s' ? shared.options : undefined });
      render();
    }
    dockerButton.addEventListener('click', () => select(false));
    k3sButton.addEventListener('click', () => select(true));
    let pendingShare = !!sharedInstallHash;
    return { setLanguage(message) {
      language = message;
      docker.setLanguage(message);
      if (pendingShare && shared?.mode === 'k3s') select(true);
      else render();
      if (pendingShare) {
        pendingShare = false;
        if (shared) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        else flash(message.shareInvalid);
      }
    } };
  }
};
