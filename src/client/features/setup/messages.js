export const messages = {
    'zh-CN': {
      tab: '配置', kicker: 'DAEMON CONFIGURATION',
      title: '配置镜像加速',
      description: '合并到现有 <code>daemon.json</code>。配置变化时备份并重启 Docker。应用和恢复都需要 jq，重启失败时会尝试回滚并再次启动 Docker。',
      applyMeta: '备份并写入配置', restoreMeta: '恢复备份',
      fallback: '若默认配置文件不存在或格式有误，命令会停止。请在 Docker daemon 实际使用的配置文件中手动合并下方的 <code>registry-mirrors</code> 字段。',
      resources: '相关资源', copy: '复制全部'
    },
    en: {
      tab: 'Setup', kicker: 'DAEMON CONFIGURATION',
      title: 'Accelerate every pull',
      description: 'Merge into an existing <code>daemon.json</code>. Changes trigger a backup and Docker restart. Both commands require jq and try to roll back and restart Docker if the restart fails.',
      applyMeta: 'Back up and write', restoreMeta: 'Restore backup',
      fallback: 'The command stops if the default configuration file is missing or malformed. Manually merge the <code>registry-mirrors</code> field below into the configuration file your Docker daemon actually uses.',
      resources: 'Related resources', copy: 'Copy all'
    }
  };
