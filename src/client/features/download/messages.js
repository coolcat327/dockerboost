export const messages = {
    'zh-CN': {
      tab: '下载', kicker: 'PUBLIC IMAGE DOWNLOAD', title: '下载镜像',
      description: '选择镜像源和目标 CPU 架构后，可直接在浏览器下载，或复制下方命令到终端',
      label: '镜像名', labelDetail: '（可粘贴 docker pull 命令解析）', source: '镜像源',
      automatic: '自动（最快可用）', architecture: '目标架构',
      browser: '下载', reparse: '重新解析', stop: '停止下载', layerUnit: '层', sizeSeparator: ' 共 ', share: '分享', shareCopied: '分享链接已复制', shareGenerated: '分享链接已生成', shareNeedsImage: '请先填写镜像名', shareFailed: '无法生成分享链接', shareCopyManually: '请复制此分享链接', shareCopyFailed: '未能复制分享链接', meta: '终端下载', copy: '复制全部', note: '仅支持公开镜像。未配置的仓库会在其他源查找同名镜像，请核对实际来源。'
    },
    en: {
      tab: 'Download', kicker: 'PUBLIC IMAGE DOWNLOAD', title: 'Download images',
      description: 'Choose an image source and CPU architecture, then download it in the browser or copy the command below to your terminal.',
      label: 'Image name', labelDetail: ' (a docker pull command is accepted)', source: 'Image source',
      automatic: 'Auto (fastest available)', architecture: 'Target architecture',
      browser: 'Download', reparse: 'Reparse', stop: 'Stop download', layerUnit: 'layers', sizeSeparator: ' · ', share: 'Share', shareCopied: 'Share link copied', shareGenerated: 'Share link is ready', shareNeedsImage: 'Enter an image name first', shareFailed: 'Could not create a share link', shareCopyManually: 'Copy this share link', shareCopyFailed: 'Could not copy the share link', meta: 'Terminal download', copy: 'Copy all', note: 'Public images only. For unknown registries, check the source that supplied the matching name.'
    }
  };

export const batchMessages = {
  share: ['分享镜像', 'Share images'], shareInvalid: ['分享链接无效，无法恢复队列', 'Invalid queue share link'], shareLarge: ['分享队列或链接过大，请减少镜像数量后重试', 'Queue or link is too large; share fewer images'], shareUnsupported: ['当前浏览器不支持解压分享链接，请使用新版浏览器', 'This browser cannot decompress the link; use an updated browser'],
  resolving: ['正在解析镜像…', 'Resolving image…'], resolveFailed: ['解析失败，请重试', 'Resolution failed; retry'], unsupported: ['该镜像不支持所选架构', 'Selected platform is not supported'], resolveAgain: ['重新解析', 'Retry'], reparse: ['重新解析', 'Reparse all'],
  inputHint: ['粘贴或拖入镜像信息', 'Paste or drop image information'], inputPlaceholder: ['支持 Compose 配置或每行一个镜像的列表', 'Supports Compose configuration or one image per line'], limitations: ['支持范围与使用提示', 'Supported configuration & tips'],
  selectionHint: ['将需要的镜像加入下载队列', 'Add the images you need to the download queue'], addAll: ['全部加入', 'Add all'],
  selection: ['选择镜像', 'Select images'], selectionEmpty: ['解析后，镜像会显示在这里。', 'Parsed images appear here.'],
  add: ['加入下载队列', 'Add to queue'], queue: ['下载队列', 'Download queue'], queueHint: ['独立 TAR · 最多同时下载 5 项', 'One TAR each · Up to 5 active'], queueEmpty: ['从上方选择镜像并加入队列，再开始下载。', 'Add images from above, then start your downloads.'],
  removeFromQueue: ['移除下载队列', 'Remove from queue'], removed: ['已从下载队列移除', 'Removed from queue'], stop: ['停止全部', 'Stop all'], terminal: ['终端下载', 'Terminal download'],
  input: ['批量输入', 'Batch input'], upload: ['上传文件', 'Upload file'], imageName: ['镜像名', 'Image name'], platform: ['选择架构', 'Architecture'], progress: ['下载进度', 'Progress'],
  note: ['仅支持公开镜像；每个镜像保存为独立 TAR。变量与多文件配置请先使用 docker compose config 展开；不会执行 build。浏览器可能需要允许多文件下载。', 'Public images only. One TAR per image. Expand variables and multiple files with docker compose config first; build is not executed. Your browser may require permission for multiple downloads.'],
  download: ['开始下载', 'Start all'], copy: ['复制全部', 'Copy all'], commandEmpty: ['将镜像加入队列后显示下载命令', 'Add images to the queue to show download commands']
};
