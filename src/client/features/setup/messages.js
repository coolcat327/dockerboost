export const messages = {
  'zh-CN': {
    tab: '配置', kicker: 'DAEMON CONFIGURATION', title: '配置镜像加速', copy: '复制全部',
    description: '将镜像加速配置合并到现有的 /etc/docker/daemon.json。写入前会自动备份，如需撤销可使用恢复命令。',
    apply: '备份并写入配置', restore: '恢复备份', resources: '相关资源',
    manual: '若默认配置文件不存在或格式有误，请在 Docker 实际使用的配置文件中手动合并下方的 registry-mirrors，保留其他设置并重启 Docker。Docker Desktop 用户可在 Docker Engine 设置中修改。'
  },
  en: {
    tab: 'Setup', kicker: 'DAEMON CONFIGURATION', title: 'Configure a registry mirror', copy: 'Copy all',
    description: 'Merge the registry mirror into an existing /etc/docker/daemon.json. The setup command backs up the file before writing, and the restore command can undo the change.',
    apply: 'Back up and apply', restore: 'Restore backup', resources: 'Related resources',
    manual: 'If the default configuration file is missing or invalid, manually merge registry-mirrors below into the file Docker actually uses, keep the other settings and restart Docker. In Docker Desktop, edit Docker Engine settings.'
  }
};
