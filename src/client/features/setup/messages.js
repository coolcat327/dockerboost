export const messages = {
  'zh-CN': {
    tab: '配置', kicker: 'DAEMON CONFIGURATION', title: '配置镜像加速', copy: '复制全部',
    description: '将本站地址追加到 daemon.json 的 registry-mirrors 列表，保留其他配置并重启 Docker。Docker Desktop 可在 Docker Engine 设置中修改。',
    linux: 'Linux 自动写入与恢复', apply: '备份并写入', restore: '恢复备份', resources: '相关资源',
    note: '以 root 运行，需 jq、systemd 和已有的 /etc/docker/daemon.json。已配置时跳过写入。重启失败时尝试回滚。'
  },
  en: {
    tab: 'Setup', kicker: 'DAEMON CONFIGURATION', title: 'Configure a registry mirror', copy: 'Copy all',
    description: 'Append this URL to registry-mirrors in daemon.json, keep other settings and restart Docker. In Docker Desktop, edit Docker Engine settings.',
    linux: 'Linux setup and restore commands', apply: 'Back up and apply', restore: 'Restore backup', resources: 'Related resources',
    note: 'Run as root with jq, systemd and an existing /etc/docker/daemon.json. Setup skips existing entries. Both commands attempt rollback on restart failure.'
  }
};
