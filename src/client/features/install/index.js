import { initDocker } from './docker/index.js';
import { initK3s } from './k3s/index.js';
import { messages } from './messages.js';

export const feature = {
  id: 'install', messages,
  init({ panel }) {
    const docker = initDocker(panel);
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
        ? (en ? 'One offline bundle for a highly available embedded etcd cluster. Defaults to 3 servers and 1 agent.' : '一份离线包部署内置 etcd 高可用集群。默认 3 台 Server 和 1 台 Agent，Server 同时参与业务调度。')
        : language.description;
      k3s?.setLanguage(en);
    }
    function select(next) {
      active = next;
      dockerButton.setAttribute('aria-pressed', String(!active));
      k3sButton.setAttribute('aria-pressed', String(active));
      panel.querySelector('#install-docker-panel').hidden = active;
      k3sPanel.hidden = !active;
      if (active) k3s ??= initK3s(k3sPanel);
      render();
    }
    dockerButton.addEventListener('click', () => select(false));
    k3sButton.addEventListener('click', () => select(true));
    return { setLanguage(message) {
      language = message;
      docker.setLanguage(message);
      render();
    } };
  }
};
