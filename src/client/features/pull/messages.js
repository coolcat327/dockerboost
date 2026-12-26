export const messages = {
    'zh-CN': {
      tab: '拉取', kicker: 'PULL COMMAND BUILDER', title: '生成镜像拉取命令',
      description: '可粘贴完整镜像地址。未配置的仓库会自动在其他源查找同名镜像，请核对实际来源。',
      label: '镜像名', labelDetail: '（可粘贴 docker pull 命令解析）', source: '镜像源',
      automatic: '自动（最快可用）', architecture: '目标架构', action: '分享',
      shareCopied: '分享链接已复制', shareGenerated: '分享链接已生成', shareNeedsImage: '请先填写镜像名', shareFailed: '无法生成分享链接', shareCopyManually: '请复制此分享链接', shareCopyFailed: '未能复制分享链接',
      meta: '拉取命令', copy: '复制全部'
    },
    en: {
      tab: 'Pull', kicker: 'PULL COMMAND BUILDER', title: 'Build pull commands',
      description: 'Enter an image name or full address. For unknown registries we look for the same name in configured sources. Check the actual source.',
      label: 'Image name', labelDetail: ' (a docker pull command is accepted)', source: 'Image source',
      automatic: 'Auto (fastest available)', architecture: 'Target architecture', action: 'Share',
      shareCopied: 'Share link copied', shareGenerated: 'Share link is ready', shareNeedsImage: 'Enter an image name first', shareFailed: 'Could not create a share link', shareCopyManually: 'Copy this share link', shareCopyFailed: 'Could not copy the share link',
      meta: 'Pull command', copy: 'Copy all'
    }
  };
