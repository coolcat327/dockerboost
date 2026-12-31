<div align="center">

<a href="https://docker.coolcat.win/"><img src="docs/assets/github-ocean-header.svg" width="100%" alt="DockerBoost 鲸鱼乘风破浪" /></a>

**简体中文** · [English](README.en.md)

**安装 Docker、生成拉取命令、把镜像带到内网。**

[在线体验](https://docker.coolcat.win/) · [场景对比](#使用场景) · [本地开发](#本地开发) · [部署](#部署) · [文档导航](#文档导航)

</div>

DockerBoost 把 Docker 安装、镜像加速、拉取命令和离线归档集中在一个页面，可部署在 Cloudflare Workers 和 EdgeOne Pages。下载镜像时，服务端流式转发，浏览器或终端在本地组装 TAR。下载端无需安装 Docker。

<p align="center">
  <a href="docs/assets/workflow-demos/project-architecture-our-zh.gif"><img src="docs/assets/workflow-demos/project-architecture-our-zh.gif" width="100%" alt="DockerBoost 架构与下载数据流：浏览器或终端经 Cloudflare Workers 或 EdgeOne Pages 上的 API 请求 Registry，服务端流式转发配置与镜像层，下载端本地组装 TAR，再拷贝到目标 Docker 主机导入" /></a>
</p>

## 你可以用它做什么

| 站内标签 | 用途 |
| --- | --- |
| 安装 | 在线安装 Docker，或下载 Docker + Compose 离线包、带节点配置的 K3s 离线包 |
| 配置 | 复制 Linux 写入与恢复命令，重启失败时尝试回滚；也可手动合并镜像加速 JSON |
| 拉取 | 按镜像和架构生成拉取及标签命令，支持批量导入镜像列表或 Compose |
| 下载 | 在浏览器或终端将镜像下载为 TAR，支持批量下载及浏览器内停止、重试 |
| 转换 | 在浏览器内互转 `docker run` 和 Compose 常用配置，端口和挂载仅支持短格式，遇到未知运行参数时停止转换 |
| 手册 | 按 Docker 或 Compose 命令名、参数和用途查找示例 |

拉取与下载共享单个镜像的选择。即使只有一种架构，也需要手动选择；命令、Compose 或分享链接中指定的架构会自动回填。单镜像支持自动或手动选源，批量队列自动选源，架构可统一设置或逐项调整。Docker 和 K3s 安装配置、单镜像参数和下载队列都可以通过链接分享。链接由浏览器在本地生成，打开后再查询镜像或版本信息。

## 使用场景

[01 离线安装](#01-离线安装-docker-和-compose) · [02 镜像带到内网](#02-从浏览器把镜像带到内网) · [03 分享队列](#03-分享镜像下载队列) · [04 Compose 批量导出](#04-从-compose-批量导出镜像)

左侧暖色为传统流程，右侧蓝色为 DockerBoost。圆环显示当前步骤的进度，底部三段进度条对应整个流程。点击动图可查看大图。

### 01. 离线安装 Docker 和 Compose

- **传统流程** 分别下载 Docker 和 Compose，核对目标架构，复制文件并配置 systemd 服务。
- **DockerBoost** 选好架构和 Docker 版本，可预设数据目录、镜像源、日志轮转和 live-restore，再下载一份含 Docker、Compose、校验文件和安装脚本的离线包。拷贝到目标 Linux 后解包，首次安装前仍可编辑 `daemon.json`。

<p align="center">
  <a href="docs/assets/workflow-demos/offline-docker-install-traditional-zh.gif"><img src="docs/assets/workflow-demos/offline-docker-install-traditional-zh.gif" width="49%" alt="传统流程 — 分别找 Docker 和 Compose 的发行文件，核对架构，再复制二进制和配置 systemd 服务" /></a>
  <a href="docs/assets/workflow-demos/offline-docker-install-our-zh.gif"><img src="docs/assets/workflow-demos/offline-docker-install-our-zh.gif" width="49%" alt="DockerBoost — 选择 x86_64 和 Docker 版本，下载包含 Compose 的离线包，在内网运行包内安装脚本" /></a>
</p>

### 02. 从浏览器把镜像带到内网

- **传统流程** 在联网的 Docker 主机上执行 `docker pull`，再用 `docker save` 导出 TAR。
- **DockerBoost** 在联网浏览器里选择公开镜像和架构，下载并校验镜像层，在本地生成 TAR。

<p align="center">
  <a href="docs/assets/workflow-demos/offline-image-transfer-traditional-zh.gif"><img src="docs/assets/workflow-demos/offline-image-transfer-traditional-zh.gif" width="49%" alt="传统流程 — 在联网 Docker 主机拉取 nginx 的 linux/amd64 镜像，保存 TAR，再到目标机导入" /></a>
  <a href="docs/assets/workflow-demos/offline-image-transfer-our-zh.gif"><img src="docs/assets/workflow-demos/offline-image-transfer-our-zh.gif" width="49%" alt="DockerBoost — 在浏览器选择 nginx 和 linux/amd64，下载并在本地组装 TAR，再到目标机导入" /></a>
</p>

把 TAR 拷贝到装有 Docker 的目标机器，再执行 `docker load`。

### 03. 分享镜像下载队列

- **传统流程** 发送方拉取镜像、导出 TAR 并上传，队友再下载归档。
- **DockerBoost** 发送方只需分享队列链接。队友打开后恢复镜像名、版本标签和架构，按需开始下载。

<p align="center">
  <a href="docs/assets/workflow-demos/image-queue-sharing-traditional-zh.gif"><img src="docs/assets/workflow-demos/image-queue-sharing-traditional-zh.gif" width="49%" alt="传统流程 — 发送方先拉取镜像并上传两份 TAR，队友再下载附件" /></a>
  <a href="docs/assets/workflow-demos/image-queue-sharing-our-zh.gif"><img src="docs/assets/workflow-demos/image-queue-sharing-our-zh.gif" width="49%" alt="DockerBoost — 发送方直接分享链接，队友打开后恢复镜像名、版本标签和架构，再按需下载" /></a>
</p>

### 04. 从 Compose 批量导出镜像

- **传统流程** 从 Compose 逐项抄出镜像，在联网 Docker 主机上反复执行 `docker pull` 和 `docker save`。
- **DockerBoost** 导入 Compose，加入所需镜像并选好架构，复制一条命令到联网终端并发下载。每个镜像生成一份独立 TAR。

<p align="center">
  <a href="docs/assets/workflow-demos/compose-batch-export-traditional-zh.gif"><img src="docs/assets/workflow-demos/compose-batch-export-traditional-zh.gif" width="49%" alt="传统流程 — 从 Compose 找出三个镜像，在 Docker 主机逐个拉取并保存为 TAR" /></a>
  <a href="docs/assets/workflow-demos/compose-batch-export-our-zh.gif"><img src="docs/assets/workflow-demos/compose-batch-export-our-zh.gif" width="49%" alt="DockerBoost — 导入 Compose 后复制一条终端命令，并发下载三个镜像，各自生成一个 TAR" /></a>
</p>

动图简化了操作界面，实际运行条件见下节。[动画工程与导出说明](tools/workflow-demos/README.md)

## 使用前须知

### 镜像下载与批量输入

- **公开镜像** 自动解析优先使用 Docker Hub 镜像源。单个模式自动解析后显示实际镜像源域名，批量模式逐项显示完整地址。只列出命中源提供的架构。若使用了其他仓库的同名镜像，请核对来源。可用性取决于镜像缓存、上游鉴权、限流和网络条件。
- **完整镜像地址** 已配置的域名使用对应源。未配置的域名（默认包括 `docker.io`）会在已配置的源中自动查找同名镜像，保留原名用于拉取后的标签和归档。同名标签的内容可能不同，请核对命中源，必要时指定摘要。
- **浏览器下载** 需要支持 OPFS 的浏览器和足够磁盘空间。批量保存时，浏览器可能要求允许多文件下载。
- **终端下载** 需要 `sh`、`curl`、`jq`、`tar` 等常见工具，下载离线安装包还需 `sha256sum`。脚本在正常退出、失败或可捕获中断时清理暂存文件。
- **Compose 输入** 先用 `docker compose config` 展开变量和多文件配置。导入只提取镜像和平台，`build` 由本地 Docker 工作流处理。

### K3s 离线安装

在 **安装 → K3s** 选择版本、架构（默认 ARM64）及可选的 Helm 4 版本（默认不安装），直接编辑预填的 `nodes.conf`，按行填写名称、IP 段和角色，预览展开后的节点，并配置 VIP、网段、组件和快照策略。默认部署 3 台可调度的 Server 和 1 台 Agent，使用内置 etcd 和 containerd。支持浏览器下载或复制命令在联网 Linux 终端下载。同一集群的所有节点共用一份 TAR。集群 Token 支持 8–512 个字符，留空时自动生成 8 位随机值（仅含英文字母和数字）。生产环境建议使用更长的随机令牌。**分享链接和下载命令会明文包含已填写或导入的 Token**，请妥善保管。

扩容时，在 **安装 → K3s → 导入旧安装包** 选择可信的原始 TAR，在清单末尾追加节点，点击 **导出新包**。浏览器默认沿用原令牌、版本和安装文件，无需重新下载。仅在新增节点安装。

解压进入 `k3s-offline/`，检查 `cluster.conf` 和 `nodes.conf`。依次在首台 Server、其余 Server 和 Agent 执行 `sudo bash install.sh`。安装成功后可选择将 Linux 主机名同步为节点名，或稍后运行 `sudo bash scripts/set-hostname.sh`。运行 `bash package.sh` 在内网创建、复制、校验和打包多套集群配置。扩容时保留原令牌，追加节点后重打包。卸载前备份节点数据，执行 `sudo bash uninstall.sh --dry-run` 预览。系统依赖、离线新建集群、证书验证及卸载见[包内说明](src/client/features/install/k3s/offline/README.md)。

### Docker 安装与配置

- **离线安装** 适用于 systemd Linux，目标机需要 `iptables`、`ip6tables` 等系统依赖。DockerBoost 按所选架构匹配适用的最新正式版 Compose，操作步骤见包内 `readme.md`。卸载支持本包安装及常见包管理器与静态安装，保留镜像和卷数据；安装遇到已有 Docker 冲突时会自动先卸载清理再安装。
- **在线安装与镜像加速** 在线安装使用 LinuxMirrors 脚本。应用镜像加速配置后需重启 Docker，Docker Desktop 用户可通过设置界面应用。
- **站点更新** 旧页面或已复制的版本化下载命令可能失效，刷新后重新复制即可。

## 本地开发

使用 **Node.js 22 或更新版本**和 **pnpm 12.14.0**。在仓库根目录执行以下命令，安装依赖并启动 Wrangler。

```sh
pnpm install --frozen-lockfile
pnpm run dev
```

打开终端输出的地址。Wrangler 会自动构建并监听变更。提交前可运行以下完整检查。

```sh
pnpm run validate
```

环境依赖、调试入口和单项检查见[本地开发与工具](docs/development.md)。参与开发前阅读 [AGENTS.md](AGENTS.md)。

## 部署

先安装依赖。页面公开配置和默认镜像源位于 `config.js`，平台配置位于 `wrangler.jsonc` 和 `edgeone.json`。自定义镜像源使用 [`host` 配置](docs/api.md#镜像源配置)。升级后请更新 `IMAGE_SOURCES`，并重新生成使用旧源 ID 的链接和命令。

### Cloudflare Workers

在 `wrangler.jsonc` 设置 Worker 名称，然后登录并部署。

```sh
pnpm exec wrangler login
pnpm run deploy
```

### EdgeOne 开发与部署

登录、关联项目，再执行发布。

```sh
pnpm exec edgeone login
pnpm exec edgeone makers link
pnpm run deploy:edgeone
```

两个平台的部署命令都会构建完整项目。EdgeOne 发布脚本使用 `--area overseas`，同时发布静态资源与边缘函数。

GitHub Actions 会验证 Pull Request，推送 `main` 后验证并发布已配置的平台。手动运行可以选择分支和平台，并更新对应的生产站点。认证、预览和运行时变量见[平台开发与部署](docs/deployment.md)。

## 项目结构

| 位置 | 职责 |
| --- | --- |
| `src/client/` | 页面、六个工具标签与共用样式 |
| `src/api/`、`edge-functions/` | Hono API、Registry 流式透传和平台入口 |
| `src/common/` | 前端和 API 共用的镜像引用解析、归档命名等纯逻辑 |
| `public/`、`scripts/` | 主站静态资源、构建及架构检查 |
| `tools/workflow-demos/`、`docs/assets/workflow-demos/` | README 动画工程及导出的 GIF |
| `tests/` | 接口、脚本、归档和前端逻辑回归测试 |
| `docs/` | 开发指南、专题规范、计划和历史记录 |

目录职责与依赖方向见[系统架构](docs/architecture.md)。

## 文档导航

- 查阅接口与镜像源配置。[接口参考](docs/api.md)
- 了解镜像下载、归档、重试和队列分享。[下载任务与缓存](docs/downloads.md)
- 查找其他专题、开发计划和历史记录。[完整文档索引](docs/README.md)
