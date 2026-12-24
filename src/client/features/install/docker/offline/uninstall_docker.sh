#!/bin/sh
# Universal Docker offline uninstaller: supports dpkg/apt, rpm/yum/dnf, snap and static installs.
set -eu
fail() { echo "错误: $*" >&2; exit 1; }
auto_yes=false
for arg do
  case "$arg" in
    -y|--yes) auto_yes=true ;;
    -h|--help) echo '用法：sudo sh uninstall_docker.sh [-y|--yes]'; exit 0 ;;
    *) fail "未知选项：${arg}。用法：sudo sh uninstall_docker.sh [-y|--yes]" ;;
  esac
done
[ "$(id -u)" = 0 ] || fail '当前用户权限不足，卸载 Docker 需要管理员权限。请切换到 root 用户后执行 sh uninstall_docker.sh，或使用 sudo sh uninstall_docker.sh。'
command -v systemctl >/dev/null || fail '需要 systemd Linux'
. "$(dirname -- "$0")/scripts/common.sh"

work=$(mktemp -d)
files=$work/files
: > "$files"
dpkg_packages=
rpm_packages=
snap_docker=false
found_any=false

add_file() {
  if ! grep -Fxq -- "$1" "$files"; then
    printf '%s\n' "$1" >> "$files"
  fi
  found_any=true
}

add_dpkg_pkg() {
  case " $dpkg_packages " in *" $1 "*) ;; *) dpkg_packages="${dpkg_packages:+$dpkg_packages }$1" ;; esac
  found_any=true
}

add_rpm_pkg() {
  case " $rpm_packages " in *" $1 "*) ;; *) rpm_packages="${rpm_packages:+$rpm_packages }$1" ;; esac
  found_any=true
}

plan_target() {
  check_parents "$1"
  exists "$1" || return 0
  [ ! -d "$1" ] || [ -L "$1" ] || fail "目标路径是目录，拒绝删除：$1"
  package_owner "$1"
  if [ -z "$manager" ]; then
    add_file "$1"
    return 0
  fi
  is_docker_package "$owner" || fail "$1 属于非 Docker 软件包 ${owner}，拒绝自动卸载，请人工核实"
  case "$manager" in
    dpkg) add_dpkg_pkg "$owner" ;;
    rpm) add_rpm_pkg "$owner" ;;
  esac
}

# 1. Detect installed Docker/containerd packages across package managers.
known_packages='docker-ce docker-ce-cli docker-ce-rootless-extras docker-buildx-plugin docker-compose-plugin docker-model-plugin docker-scan-plugin docker.io docker-cli docker-doc docker-engine docker docker-client docker-client-latest docker-common docker-latest docker-latest-logrotate docker-logrotate docker-compose docker-compose-v2 docker-buildx moby-engine moby-cli moby-buildx moby-compose moby-containerd moby-runc containerd.io containerd runc'

if command -v dpkg-query >/dev/null 2>&1; then
  for pkg in $known_packages; do
    status=$(dpkg-query -W -f='${Status}\n' "$pkg" 2>/dev/null || true)
    case "$status" in
      'install ok '*) add_dpkg_pkg "$pkg" ;;
    esac
  done
fi

if command -v rpm >/dev/null 2>&1; then
  for pkg in $known_packages; do
    if rpm -q "$pkg" >/dev/null 2>&1; then
      add_rpm_pkg "$pkg"
    fi
  done
fi

if command -v snap >/dev/null 2>&1 && snap list docker >/dev/null 2>&1; then
  snap_docker=true
  found_any=true
fi

# 2. Scan standard static / manual Docker paths (binaries, CLI plugins, systemd units).
for dir in /usr/bin /usr/local/bin; do
  for name in docker dockerd docker-proxy docker-init docker-compose dockerd-rootless.sh dockerd-rootless-setuptool.sh rootlesskit rootlesskit-docker-proxy vpnkit containerd containerd-shim containerd-shim-runc-v1 containerd-shim-runc-v2 ctr runc; do
    plan_target "$dir/$name"
  done
done

for dir in /usr/local/lib/docker/cli-plugins /usr/lib/docker/cli-plugins /usr/libexec/docker/cli-plugins; do
  for name in docker-compose docker-buildx; do
    plan_target "$dir/$name"
  done
done

for unit in docker.service docker.socket containerd.service; do
  plan_target "/etc/systemd/system/$unit"
  plan_target "/usr/lib/systemd/system/$unit"
  if [ ! -L /lib ]; then
    plan_target "/lib/systemd/system/$unit"
  fi
done

for link in /etc/systemd/system/multi-user.target.wants/docker.service /etc/systemd/system/multi-user.target.wants/containerd.service /etc/systemd/system/sockets.target.wants/docker.socket; do
  plan_target "$link"
done

for dropin in /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d /etc/systemd/system/containerd.service.d; do
  if exists "$dropin"; then
    check_parents "$dropin"
    found_any=true
  fi
done

if [ "$found_any" = false ]; then
  echo '未检测到已安装的 Docker，无需卸载。'
  exit 0
fi

check_parents "$backup"
[ ! -d "$backup" ] || fail '配置备份路径是目录，无法备份'

# 3. Refuse to uninstall while containers are running.
# Query the local daemon rather than a remote Docker context from the caller's environment.
docker_client=
if [ -x /usr/bin/docker ]; then
  docker_client=/usr/bin/docker
elif [ -x /usr/local/bin/docker ]; then
  docker_client=/usr/local/bin/docker
elif docker_client=$(command -v docker 2>/dev/null); then
  :
fi

if [ -n "$docker_client" ] && running=$("$docker_client" --host unix:///var/run/docker.sock ps --quiet 2>/dev/null); then
  [ -z "$running" ] || fail '仍有运行中的容器，请先停止容器再卸载'
else
  if systemctl is-active --quiet docker || systemctl is-active --quiet snap.docker.dockerd; then
    fail '无法确认容器运行状态，请恢复 Docker 连接后再卸载'
  fi
  command -v pgrep >/dev/null || fail '无法检查残留容器进程，请安装 procps 工具后再卸载'
fi

if command -v pgrep >/dev/null 2>&1; then
  if pgrep -f 'containerd-shim' >/dev/null; then
    fail '检测到仍在运行的容器进程，请先恢复 Docker 并停止容器'
  else
    [ "$?" = 1 ] || fail '无法检查残留容器进程，保留安装'
  fi
fi

# 4. Show uninstall summary and ask for confirmation unless -y is provided.
echo '即将卸载以下 Docker 安装（保留镜像、容器、卷数据，并备份 /etc/docker/daemon.json）：'
if [ "$snap_docker" = true ]; then echo '  - Snap 软件包：docker'; fi
if [ -n "$dpkg_packages" ]; then echo "  - dpkg 软件包：$dpkg_packages"; fi
if [ -n "$rpm_packages" ]; then echo "  - rpm 软件包：$rpm_packages"; fi
if [ -s "$files" ]; then
  echo '  - 静态/本地文件：'
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    printf '    %s\n' "$target"
  done < "$files"
fi
confirm '确认卸载以上 Docker 安装？'

# 5. Preserve the latest configuration before stopping services or deleting anything.
if exists /etc/docker/daemon.json; then
  check_parents /etc/docker/daemon.json
  [ -f /etc/docker/daemon.json ] || fail 'daemon.json 不是可读取的配置文件，无法备份'
  # Dereference the source so a changed config symlink is backed up as actual contents.
  cp -Lp -- /etc/docker/daemon.json "$work/daemon.json"
  atomic_copy "$work/daemon.json" "$backup"
  chmod 600 "$backup"
  echo '当前 daemon.json 已备份，下次安装将自动使用。'
fi

# 5. Stop and disable services. Socket activation is stopped first.
for unit in docker.socket docker.service containerd.service; do
  if systemctl is-active --quiet "$unit" || systemctl cat "$unit" >/dev/null 2>&1; then
    if ! systemctl stop "$unit"; then
      systemctl is-active --quiet "$unit" && fail "无法停止服务：$unit"
    fi
    systemctl disable "$unit" 2>/dev/null || true
  fi
done

# 6. Uninstall packages (if any) and remove unpackaged files.
if [ "$snap_docker" = true ]; then
  echo '正在卸载 Snap Docker...'
  snap remove docker || fail 'Snap Docker 卸载失败'
fi

if [ -n "$dpkg_packages" ]; then
  echo "正在卸载 dpkg 软件包：$dpkg_packages"
  dpkg --remove $dpkg_packages || fail 'dpkg 卸载 Docker 软件包失败，请检查依赖和终端提示'
fi

if [ -n "$rpm_packages" ]; then
  echo "正在卸载 rpm 软件包：$rpm_packages"
  rpm -e $rpm_packages || fail 'rpm 卸载 Docker 软件包失败，请检查依赖和终端提示'
fi

while IFS= read -r target; do
  [ -n "$target" ] || continue
  rm -f -- "$target"
done < "$files"

# Remove daemon.json after backup so a subsequent clean install has no leftover config file.
if exists /etc/docker/daemon.json && [ ! -d /etc/docker/daemon.json ]; then
  rm -f -- /etc/docker/daemon.json
fi

# Remove systemd drop-in override directories.
rm -rf -- /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d /etc/systemd/system/containerd.service.d
systemctl daemon-reload
systemctl reset-failed docker.service docker.socket containerd.service 2>/dev/null || true

# Only remove empty Docker-specific directories; leave system parents and data alone.
for directory in /etc/docker /usr/local/lib/docker/cli-plugins /usr/local/lib/docker /usr/lib/docker/cli-plugins /usr/lib/docker /usr/libexec/docker/cli-plugins /usr/libexec/docker; do
  rmdir -- "$directory" 2>/dev/null || true
done

echo '卸载完成，已保留数据目录和配置备份。'
