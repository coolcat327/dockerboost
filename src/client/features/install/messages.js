const zh = { tab: '安装', kicker: 'DOCKER INSTALLATION', title: '在线安装与离线包', description: '在联网主机上运行安装脚本，或按目标架构和版本下载安装包，带到离线主机安装。', copy: '复制全部', share: '分享', shareCopied: '配置分享链接已复制', shareGenerated: '配置分享链接已生成', shareFailed: '无法分享配置', shareInvalid: '安装配置或分享链接无效，请检查配置', shareLarge: '配置分享链接过长，请精简节点清单后重试', shareCopyManually: '请复制此配置分享链接', shareCopyFailed: '未能复制分享链接' };
const en = { tab: 'Install', kicker: 'DOCKER INSTALLATION', title: 'Online & offline install', description: 'Run the script on a connected host or download a bundle for your offline host’s architecture and Docker version.', copy: 'Copy all', share: 'Share', shareCopied: 'Configuration link copied', shareGenerated: 'Configuration link is ready', shareFailed: 'Could not share configuration', shareInvalid: 'Invalid installation configuration or share link', shareLarge: 'Configuration link is too long; shorten the inventory and try again', shareCopyManually: 'Copy this configuration link', shareCopyFailed: 'Could not copy the link' };

zh.k3sResources = {
  resources: '相关资源',
  k3sReleases: 'K3s 发布版本',
  k3sAirgapGuide: 'K3s 离线安装指南',
  k3sHaGuide: 'K3s 高可用集群',
  k3sCertificateGuide: 'K3s 证书管理',
  helmReleases: 'Helm 发布版本',
  helmInstallGuide: 'Helm 安装指南',
};
en.k3sResources = {
  resources: 'Related resources',
  k3sReleases: 'K3s releases',
  k3sAirgapGuide: 'K3s air-gap installation',
  k3sHaGuide: 'K3s high availability',
  k3sCertificateGuide: 'K3s certificate management',
  helmReleases: 'Helm releases',
  helmInstallGuide: 'Helm installation guide',
};

export const messages = { 'zh-CN': zh, en };
