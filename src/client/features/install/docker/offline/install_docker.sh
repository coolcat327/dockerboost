#!/bin/sh
# Offline installer: no network requests are made here.
set -eu

fail() {
  echo "错误: $*" >&2
  exit 1
}

auto_yes=false
for arg do
  case "$arg" in
    -y|--yes) auto_yes=true ;;
    -h|--help) echo '用法：sudo sh install_docker.sh [-y|--yes]'; exit 0 ;;
    *) fail "未知选项：${arg}。用法：sudo sh install_docker.sh [-y|--yes]" ;;
  esac
done

# Check privileges, platform and bundle contents before making system changes.
[ "$(id -u)" = 0 ] || fail '当前用户权限不足，安装 Docker 需要管理员权限。请切换到 root 用户后执行 sh install_docker.sh，或使用 sudo sh install_docker.sh。'
command -v systemctl >/dev/null || fail '需要 systemd Linux'
command -v tar >/dev/null || fail '需要 tar'
# Static Docker bundles do not include the host firewall utilities.
for tool in iptables ip6tables; do
  command -v "$tool" >/dev/null || fail "缺少 ${tool}；Debian/Ubuntu 请先安装 iptables 软件包，离线主机需提前准备该包及其依赖。"
done
. "$(dirname -- "$0")/scripts/common.sh"
# Treat package metadata as data, never as shell code.
[ -f dist-info.txt ] && [ ! -L dist-info.txt ] || fail '缺少 dist-info.txt'
arch=$(sed -n 's/^arch=//p' dist-info.txt)
docker=$(sed -n 's/^docker_version=//p' dist-info.txt)
compose=$(sed -n 's/^compose_version=//p' dist-info.txt)
case "$arch" in x86_64|aarch64|armhf|ppc64le|s390x) ;; *) fail '架构无效' ;; esac
for version in "$docker" "$compose"; do
  case "$version" in *[!0-9.]*) fail '版本无效' ;; esac
  printf '%s\n' "$version" | grep -Eq '^[0-9]+[.][0-9]+[.][0-9]+$' || fail '版本无效'
done
actual=$(uname -m)
[ "$arch:$actual" != armhf:armv7l ] || actual=armhf
[ "$actual" = "$arch" ] || fail '安装包与 CPU 架构不匹配'
[ -f "docker-$docker.tgz" ] && [ -f docker-compose ] && [ -f daemon.json ] && [ -f docker.service ] || fail '安装包不完整'
reuse_backup=false
if exists "$backup"; then
  check_parents "$backup"
  [ -f "$backup" ] && [ ! -L "$backup" ] || fail '配置备份不是普通文件'
  reuse_backup=true
  echo '检测到配置备份，将直接使用备份配置。'
fi
# Use a disposable directory for unpacking and validating the bundle config.
work=$(mktemp -d)
tar -xzf "docker-$docker.tgz" -C "$work"
[ -x "$work/docker/docker-proxy" ] || fail '静态包缺少可执行的 docker-proxy'
"$work/docker/dockerd" --version
chmod +x docker-compose
./docker-compose version
if [ "${reuse_backup:-false}" = true ]; then
  cp -p -- "$backup" "$work/daemon.json"
else
  [ ! -L daemon.json ] || fail 'daemon.json 不能是符号链接'
  cp daemon.json "$work/daemon.json"
  # The final proxy path does not exist until after installation.
  sed 's|"/usr/bin/docker-proxy"|"'"$work"'/docker/docker-proxy"|g' "$work/daemon.json" > "$work/check.json"
  PATH="$work/docker:$PATH" "$work/docker/dockerd" --validate --config-file="$work/check.json"
fi

# Check conflicts and validate target paths before writing system files.
has_conflict() {
  if command -v docker >/dev/null 2>&1 || command -v docker-compose >/dev/null 2>&1 || exists /usr/local/bin/docker || exists /usr/local/bin/docker-compose || systemctl cat docker.service >/dev/null 2>&1 || systemctl cat docker.socket >/dev/null 2>&1 || systemctl cat containerd.service >/dev/null 2>&1; then
    return 0
  fi
  for existing in /etc/systemd/system/docker.service /etc/systemd/system/docker.socket /etc/systemd/system/containerd.service /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d /etc/systemd/system/containerd.service.d /etc/systemd/system/multi-user.target.wants/docker.service /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose; do
    if exists "$existing"; then return 0; fi
  done
  for binary in "$work"/docker/*; do
    [ -f "$binary" ] && [ ! -L "$binary" ] || fail '静态包包含非普通程序文件'
    name=$(basename -- "$binary")
    if command -v "$name" >/dev/null 2>&1 || exists "/usr/bin/$name"; then
      return 0
    fi
  done
  return 1
}

if has_conflict; then
  echo '检测到已有 Docker 或冲突文件，需要先卸载现有 Docker 后再安装（保留镜像、容器和卷数据，并备份 daemon.json）。'
  confirm '确认先卸载现有 Docker 再继续安装？'
  DOCKERBOOST_LOCK_HELD=1 sh "$bundle_dir/uninstall_docker.sh" -y
  hash -r
  if [ "$reuse_backup" = false ] && exists "$backup"; then
    check_parents "$backup"
    [ -f "$backup" ] && [ ! -L "$backup" ] || fail '配置备份不是普通文件'
    cp -p -- "$backup" "$work/daemon.json"
    reuse_backup=true
    echo '检测到配置备份，将直接使用备份配置。'
  fi
fi

check_target() {
  check_parents "$1"
  if exists "$1"; then
    [ "$1" = /etc/docker/daemon.json ] && [ -f "$1" ] && [ ! -L "$1" ] || fail "目标已存在，拒绝覆盖：$1"
  fi
}
for binary in "$work"/docker/*; do
  [ -f "$binary" ] && [ ! -L "$binary" ] || fail '静态包包含非普通程序文件'
  command -v "$(basename -- "$binary")" >/dev/null && fail "已有同名程序：$(basename -- "$binary")"
  check_target "/usr/bin/$(basename -- "$binary")"
done
for target in /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose /etc/docker/daemon.json /etc/systemd/system/docker.service /etc/systemd/system/multi-user.target.wants/docker.service; do
  check_target "$target"
done

mkdir -p /usr/bin /usr/local/lib/docker/cli-plugins /etc/docker /etc/systemd/system
if [ -f /etc/docker/daemon.json ] && [ ! -f "$backup" ]; then
  atomic_copy /etc/docker/daemon.json "$backup"
  chmod 600 "$backup"
fi
install -m 755 "$work"/docker/* /usr/bin/
install -m 755 docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
ln -s /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose
atomic_copy "$work/daemon.json" /etc/docker/daemon.json
chmod 644 /etc/docker/daemon.json
install -m 644 docker.service /etc/systemd/system/docker.service

# Validate the exact saved configuration after its referenced programs exist.
/usr/bin/dockerd --validate --config-file=/etc/docker/daemon.json

# Enable the daemon and verify both Compose entry points.
systemctl daemon-reload
systemctl enable --now docker
docker --version
compose_version=$(docker compose version)
printf 'docker compose 可用：%s\n' "$compose_version"
compose_version=$(docker-compose version)
printf 'docker-compose 可用：%s\n' "$compose_version"
echo '安装完成。离线镜像请使用 docker load -i image.tar。'
echo '当前生效配置 (/etc/docker/daemon.json)：'
cat /etc/docker/daemon.json
printf '\n'
echo '如果以上配置不符合预期，请修改配置后校验并重启 Docker：'
echo '  sudo vi /etc/docker/daemon.json'
echo '  sudo /usr/bin/dockerd --validate --config-file=/etc/docker/daemon.json && sudo systemctl restart docker'
