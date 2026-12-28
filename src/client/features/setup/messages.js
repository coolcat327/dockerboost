export const messages = {
  'zh-CN': {
    tab: '配置', kicker: 'DAEMON CONFIGURATION', title: '配置镜像加速', copy: '复制全部',
    description: '在 Linux 上以 root 运行，需 jq、systemd 和已有的 /etc/docker/daemon.json。已配置时跳过写入，重启失败时尝试回滚。',
    apply: '备份并写入配置', restore: '恢复备份', resources: '相关资源',
    manual: '手动配置时，将下方的 registry-mirrors 合并到 daemon.json，保留其他配置并重启 Docker。Docker Desktop 用户可在 Docker Engine 设置中修改。'
  },
  en: {
    tab: 'Setup', kicker: 'DAEMON CONFIGURATION', title: 'Configure a registry mirror', copy: 'Copy all',
    description: 'On Linux, run as root with jq, systemd and an existing /etc/docker/daemon.json. Setup skips existing entries. Both commands attempt rollback on restart failure.',
    apply: 'Back up and apply', restore: 'Restore backup', resources: 'Related resources',
    manual: 'To configure manually, merge registry-mirrors into daemon.json, keep other settings and restart Docker. In Docker Desktop, edit Docker Engine settings.'
  }
};
