# Docker 和 Compose 离线安装

作者：coolcat

解压校验后，选择脚本安装或[手动安装 Docker 和 Compose](#手动安装-docker-和-compose)，两种方式只需执行一种。

## 复制、解压和校验

在联网机器下载完整 TAR 包，然后复制到目标机器。TAR 内包含与文件名同名的顶层文件夹，请在仅有此包的空目录解压：

```bash
tar -xf docker-offline-*-compose-*[0-9].tar
cd docker-offline-*-compose-*[0-9]
sha256sum -c SHA256SUMS
uname -m
```

确认所有校验均为 OK，且机器架构与 dist-info.txt 中的 arch 匹配。armhf 对应的 uname 输出通常为 armv7l。

## 脚本预览

| 场景 | 预览命令 |
|---|---|
| 新机器安装 | `sudo sh install_docker.sh --dry-run` |
| 已有 Docker，检查能否升级 | `sudo sh upgrade_docker.sh --dry-run` |
| 恢复上次升级前的版本 | `sudo sh rollback_docker.sh --dry-run` |
| 查看将卸载的文件和软件包 | `sudo sh uninstall_docker.sh --dry-run` |

**去掉 `--dry-run` 才会执行。** 全新安装直接执行，升级、回滚和卸载需要输入 `y` 确认。预览会写日志，不停服。所有入口支持 `--help`。

## 安装

需要 root、systemd、sh、tar、coreutils、grep、sed、iptables 和 ip6tables。离线主机需提前准备依赖。安装和升级自动校验架构与 SHA256SUMS。校验和只检查传输完整性，请使用可信来源。

```sh
sudo sh install_docker.sh
sudo docker info
sudo docker compose version
```

- 首次安装使用包内 `daemon.json`。重装优先使用同目录的 `daemon.json.bak`，要改用新配置请先将备份另存。配置可编辑，不计入 SHA256SUMS。
- `data-root` 决定数据目录，改路径不会迁移数据。`registry-mirrors` 可填镜像源列表。`userland-proxy-path` 应指向 /usr/bin/docker-proxy。
- 离线导入镜像用 `sudo docker load -i image.tar`。在 Compose 项目目录运行 `sudo docker compose up -d --pull never`。

## 已有 Docker

正式操作前请备份业务数据、停止业务容器并核实共享运行时。

**独立静态安装**可运行 `sudo sh upgrade_docker.sh`。默认继承 /etc/docker/daemon.json，缺失时使用包内配置。升级会替换程序和 docker.service，请先记录自定义启动参数。

| 升级选项 | 作用 |
|---|---|
| `--use-package-config` | 改用包内配置 |
| `--backup-data` | 停服后额外备份 DockerRootDir，需要本机 Docker 可连接、mountpoint 和足够磁盘空间 |

两项可组合。独立 containerd 数据、外部卷和绑定挂载请另行备份。特殊挂载请使用存储快照。

**DEB、RPM 或其他预装 Docker** 先预览卸载。无本包记录时，脚本检查 /usr/bin 和 /usr/local/bin 下的 dockerd，按文件归属调用 dpkg、rpm 或移除静态文件。外部安装保留独立 containerd、runc 和服务覆盖配置，可能仍会阻止新装。请核实依赖后处理。卸载会备份配置、保留数据目录，无法通过回滚恢复已卸载的软件包。

## 回滚和排错

- 升级失败先查看 `logs/` 和终端提示。在执行升级的目录运行 `sudo sh rollback_docker.sh`，不要先卸载。未备份数据时，旧版可能无法读取新版数据。有数据归档时，回滚会将当前数据另存到备份下的 `rollback.*/previous`。
- 查看服务日志用 `sudo journalctl -u docker -n 100 --no-pager`。回滚后用 `sudo docker ps -a` 核实容器状态。
- 保留整个解压目录。`install-state/` 保存安装记录，`backups/` 保存升级备份，`recovery` 标记中断操作。锁只在本目录有效，不要从多个包同时操作同一台机器。强制终止后，确认无脚本运行再清理残留的 `.offline-install.lock/`。不要将使用过的目录复制到其他主机。

## 手动安装 Docker 和 Compose

以下步骤适用于全新安装。请先完成上面的解压和校验，检查已有的 Docker、Compose、containerd 和 systemd 服务，避免覆盖现有安装。手动安装不会生成本包的安装记录。

目标系统须提前安装 iptables 软件包（提供 iptables 和 ip6tables）；Docker 静态包不包含这些系统工具。Debian/Ubuntu 联网时可运行 sudo apt-get update && sudo apt-get install -y iptables；完全离线时需在相同发行版、版本和架构的联网环境准备软件包及其依赖后安装。

### 1. 手动安装 Docker 程序

```bash
tar -xzf docker-*.tgz
sudo mkdir -p /usr/bin
sudo install -m 755 docker/* /usr/bin/
/usr/bin/docker --version
/usr/bin/dockerd --version
```

保持静态包内的程序版本一致，包含 docker-proxy；不要只复制 docker 客户端，否则没有 daemon 和容器运行时。

### 2. 手动安装 Compose

```bash
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo install -m 755 docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
sudo ln -s /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose
docker compose version
docker-compose version
```

CLI 插件目录让 docker compose 可用，符号链接让 docker-compose 可用。若链接位置已有文件，请先检查并备份，避免覆盖已有安装。

### 3. 配置 Docker daemon

daemon.json 中 userland-proxy-path 指向 /usr/bin/docker-proxy，必须与程序的安装路径一致，并在校验前确保该文件已安装且可执行；data-root 是镜像、容器与卷的数据目录；registry-mirrors 是 Docker Hub 加速地址；log-opts 限制容器日志的大小和数量；live-restore 允许 daemon 暂时不可用时保留容器运行。
如需改变默认值，先编辑包内 daemon.json。禁用镜像源时将 registry-mirrors 设为 []。数据目录必须可写且磁盘空间充足。

```bash
sudo mkdir -p /etc/docker
if sudo test -f /etc/docker/daemon.json; then
  sudo cp -p /etc/docker/daemon.json "/etc/docker/daemon.json.bak.$(date +%s)"
fi
sudo /usr/bin/dockerd --validate --config-file="$PWD/daemon.json"
sudo install -m 644 daemon.json /etc/docker/daemon.json
```

配置无效时先修正，不要启动服务。修改运行中 Docker 的数据目录前应另行规划数据迁移。

### 4. 注册和启动服务

```bash
sudo install -m 644 docker.service /etc/systemd/system/docker.service
sudo systemctl daemon-reload
sudo systemctl enable --now docker
sudo systemctl status docker --no-pager
sudo docker info
```

docker.service 调用 /usr/bin/dockerd，设置开机启动和故障重启。默认使用 Unix socket，不开放远程 TCP 管理端口。

### 5. 导入离线镜像并运行

```bash
sudo docker load -i image.tar
sudo docker images
sudo docker compose version
sudo docker-compose version
# 准备 compose.yaml 及其中使用的所有镜像后：
sudo docker compose up -d --pull never
```

离线 Compose 项目还需要准备环境文件、挂载文件和其他外部资源。缺失镜像时应回联网机器下载，而不是在离线机器执行 docker pull。

[Docker 静态安装](https://docs.docker.com/engine/install/binaries/) · [Compose 插件安装](https://docs.docker.com/compose/install/linux/)
