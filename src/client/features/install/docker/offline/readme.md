# Docker / Compose 离线安装指南

作者：coolcat

查看 dist-info.txt 确认架构、Docker 和 Compose 版本、打包来源及 本地打包时间和时区。

packed_at 包含 UTC 偏移量（如 2026-12-13T15:30:00+08:00）。网页打包使用浏览器时间和时区名称（如 Asia/Shanghai），终端下载使用执行机器的时间和时区缩写。

Docker 静态包包含 docker、dockerd、containerd、runc 等程序；Compose 作为 CLI 插件安装，并提供 docker-compose 兼容命令。

## 环境要求

目标机器需要 root 权限、systemd、POSIX sh、tar、grep、sed、coreutils，以及 Docker 所需的 Linux 内核、cgroups、iptables 和网络模块。静态包不会安装系统依赖，请提前准备好这些依赖。
本包支持全新安装，也支持在已有 Docker 的机器上先卸载冲突安装再重新安装；卸载时保留镜像、容器和卷数据，但需要提前停止运行中的容器。
安装过程无需联网；运行容器需要另外准备镜像并用 docker load 导入。静态安装不会自动更新。

## 文件说明

- readme.md：本指南。
- docker-*.tgz：所选架构的 Docker 官方静态程序。
- docker-compose：所选架构的 Compose 程序。
- daemon.json：Docker daemon 实际安装配置，允许离线修改。
- docker.service：systemd 服务定义。
- install_docker.sh：读取包内配置的安装脚本；检测到已有 Docker 或冲突文件时自动调用卸载脚本清理后再安装。
- uninstall_docker.sh：通用离线卸载脚本，支持卸载本包安装及 dpkg/apt、rpm/yum/dnf、snap、静态二进制等方式安装的 Docker。
- scripts/common.sh：安装和卸载共用的锁、路径校验与软件包识别函数。
- SHA256SUMS：不含可编辑的 daemon.json，其余文件的传输完整性校验值，不是独立的官方发布签名。

目标系统须提前安装 iptables 软件包（提供 iptables 和 ip6tables）；Docker 静态包不包含这些系统工具。Debian/Ubuntu 联网时可运行 sudo apt-get update && sudo apt-get install -y iptables；完全离线时需在相同发行版、版本和架构的联网环境准备软件包及其依赖后安装。

## 1. 复制、解压和校验

在联网机器下载完整 TAR 包，然后复制到目标机器。TAR 内包含与文件名同名的顶层文件夹，请在仅有此包的空目录解压：

```bash
tar -xf docker-offline-*-compose-*[0-9].tar
cd docker-offline-*-compose-*[0-9]
sha256sum -c SHA256SUMS
uname -m
```

确认所有校验均为 OK，且机器架构与 dist-info.txt 中的 arch 匹配。armhf 对应的 uname 输出通常为 armv7l。

## 2. 自动安装（推荐）

```bash
sudo sh install_docker.sh
# 遇到已有 Docker 冲突时如需跳过确认提示，可加 -y：
sudo sh install_docker.sh -y
```

首次安装直接使用 daemon.json，不再询问参数。可在网页设置或解包后编辑，字段说明见第 5 节。若存在同目录的 daemon.json.bak，重装优先复用备份。若要使用新配置，请先将备份另存到安全位置。请通过可信渠道传输并检查配置。
脚本先检查环境和配置，校验通过后再检查是否存在已有 Docker 或冲突文件；若存在冲突（如其他版本、旧安装、apt/yum/snap 或手动静态安装），会提示确认（或传入 -y/--yes 自动确认）后调用 uninstall_docker.sh 清理并备份现有 daemon.json，再执行安装。
Docker 程序按官方静态安装示例放在 /usr/bin，docker-compose 兼容命令也放在该目录；Compose 插件放在 /usr/local/lib/docker/cli-plugins。
以下是不用脚本的手动安装步骤。

## 3. 手动安装 Docker 程序

```bash
tar -xzf docker-*.tgz
sudo mkdir -p /usr/bin
sudo install -m 755 docker/* /usr/bin/
/usr/bin/docker --version
/usr/bin/dockerd --version
```

保持静态包内的程序版本一致，包含 docker-proxy；不要只复制 docker 客户端，否则没有 daemon 和容器运行时。

## 4. 手动安装 Compose

```bash
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo install -m 755 docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
sudo ln -s /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose
docker compose version
docker-compose version
```

CLI 插件目录让 docker compose 可用，符号链接让 docker-compose 可用。若链接位置已有文件，请先检查并备份，避免覆盖已有安装。

## 5. 配置 Docker daemon

daemon.json 中 data-root 是镜像、容器与卷的数据目录；registry-mirrors 是 Docker Hub 加速地址；log-driver 设置容器日志驱动（默认 json-file），使用 json-file 或 local 时通过 log-opts 限制容器日志的大小和数量；live-restore 允许 daemon 暂时不可用时保留容器运行。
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

## 6. 注册和启动服务

```bash
sudo install -m 644 docker.service /etc/systemd/system/docker.service
sudo systemctl daemon-reload
sudo systemctl enable --now docker
sudo systemctl status docker --no-pager
sudo docker info
```

docker.service 调用 /usr/bin/dockerd，设置开机启动和故障重启。默认使用 Unix socket，不开放远程 TCP 管理端口。

## 7. 导入离线镜像并运行

```bash
sudo docker load -i image.tar
sudo docker images
sudo docker compose version
sudo docker-compose version
# 准备 compose.yaml 及其中使用的所有镜像后：
sudo docker compose up -d --pull never
```

离线 Compose 项目还需要准备环境文件、挂载文件和其他外部资源。缺失镜像时应回联网机器下载，而不是在离线机器执行 docker pull。

## 8. 离线卸载和恢复

先停止正在运行的容器，再执行：

```bash
sudo sh uninstall_docker.sh
# 非交互自动确认：
sudo sh uninstall_docker.sh -y
```

配置备份 daemon.json.bak 和临时锁目录 .offline-install.lock/ 均放在安装、卸载脚本所在目录，不生成额外的安装状态目录；任意版本的离线包目录均可直接执行安装或卸载。卸载前会列出检测到的软件包和文件并请求确认，传入 `-y` 或 `--yes` 可跳过确认提示。重复执行 install_docker.sh 或遇到已有 Docker 时，会在确认后先调用 uninstall_docker.sh 备份当前配置并卸载清理，再执行安装。
卸载脚本支持通用卸载：可识别并卸载 dpkg/apt、rpm/yum/dnf、snap 以及标准路径下的手动/静态二进制 Docker、Compose、containerd 与 runc 安装。若发现标准路径文件属于非 Docker 系统软件包，会拒绝删除并提示人工核实；未检测到 Docker 时直接退出，不覆盖已有备份。
卸载前会先连接本机 Docker 查询运行中的容器，并通过 pgrep 检查残留的 containerd-shim 进程；有运行中的容器、活动服务无法查询或仍有残留容器进程时立即退出，不停止服务或删除文件。
确认无运行中容器后，脚本先将当前 /etc/docker/daemon.json 的实际内容（包括符号链接指向的配置）备份到脚本同目录下的 daemon.json.bak，再停止并禁用 docker.socket、docker.service、containerd.service，卸载对应软件包及静态文件、Compose 插件、服务文件与覆盖配置。父目录被换成符号链接等不安全路径仍会拒绝操作。
镜像、容器、卷、Docker 数据目录（如 /var/lib/docker）及运行时数据不会自动删除，下次安装会自动复用 daemon.json.bak。两个脚本使用脚本同目录下的 .offline-install.lock/ 互斥；强制终止（例如 SIGKILL）可能留下锁，需确认没有安装/卸载进程后再移除该锁目录。

## 排查和维护

服务启动失败：sudo journalctl -u docker -n 100 --no-pager，检查内核、iptables、cgroups 和配置错误。
普通用户权限不足时先使用 sudo；docker 用户组具有接近 root 的权限，只应添加可信用户。
更新时重新下载对应架构安装包，备份配置及业务数据，停止服务后按计划替换全部程序，再验证并重启。

官方说明：https://docs.docker.com/engine/install/binaries/
Compose 说明：https://docs.docker.com/compose/install/linux/
