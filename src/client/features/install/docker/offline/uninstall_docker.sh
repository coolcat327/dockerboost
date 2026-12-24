#!/bin/sh
set -eu
. "$(dirname -- "$0")/scripts/common.sh"
init uninstall '卸载：sudo sh uninstall_docker.sh [--dry-run]。保留镜像、容器和卷。' "$@"

files=$work/files
: > "$files"
packages= tool= managed=false

# Only consider Docker-specific files outside a DockerBoost installation.
plan_target() {
  check_parents "$1"
  exists "$1" || return 0
  [ ! -d "$1" ] || [ -L "$1" ] || fail "目标是目录，请人工核实 $1"
  package_owner "$1"
  if [ -z "$manager" ]; then
    printf '%s\n' "$1" >> "$files"
    notice "[移除文件] $1"
    return
  fi
  case "$owner" in
    docker-ce|docker-ce-cli|docker-ce-rootless-extras|docker.io|docker-cli|docker-engine|docker|docker-common|docker-client|docker-compose|docker-compose-v2|docker-compose-plugin|docker-buildx|docker-buildx-plugin|moby-engine|moby-cli|moby-buildx|moby-compose) ;;
    *) fail "$1 属于 ${owner}，请人工核实" ;;
  esac
  [ "$managed" = false ] || fail "本包记录与软件包 $owner 冲突，请核实 $1"
  [ -z "$tool" ] || [ "$tool" = "$manager" ] || fail '存在不同来源的软件包，请人工核实'
  tool=$manager
  case " $packages " in *" $owner "*) ;; *) packages="${packages:+$packages }$owner" ;; esac
}

if exists "$state"; then
  managed=true
  notice "使用本包安装记录 $state"
  while IFS= read -r target; do plan_target "$target"; done < "$state/files"
  for target in /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d; do
    if exists "$target"; then notice "[移除服务配置] $target"; fi
  done
else
  if [ ! -x /usr/bin/dockerd ] && [ ! -x /usr/local/bin/dockerd ]; then
    notice '未发现标准路径的 Docker Engine，无需卸载。'
    exit 0
  fi
  notice '没有本包记录，检测到外部 Docker Engine。保留独立运行时、数据目录和服务覆盖配置。'
  for dir in /usr/bin /usr/local/bin; do
    for name in dockerd docker docker-proxy docker-init docker-compose; do plan_target "$dir/$name"; done
  done
  for dir in /usr/local/lib/docker/cli-plugins /usr/lib/docker/cli-plugins /usr/libexec/docker/cli-plugins; do
    for name in docker-compose docker-buildx; do plan_target "$dir/$name"; done
  done
  for unit in docker.service docker.socket; do
    plan_target "/etc/systemd/system/$unit"
    plan_target "/usr/lib/systemd/system/$unit"
  done
  case "$tool" in
    apt) set -- dpkg --remove $packages ;;
    dnf|yum) set -- rpm -e $packages ;;
  esac
  if [ -n "$tool" ]; then notice "[卸载软件包] $*"; fi
fi

check_parents "$backup"
[ ! -d "$backup" ] || fail '配置备份路径是目录，无法备份'
if exists /etc/docker/daemon.json; then
  [ -f /etc/docker/daemon.json ] || fail '无法读取 daemon.json'
  notice "[备份配置] /etc/docker/daemon.json → $backup"
fi
notice '将停止并禁用 Docker 服务，保留镜像、容器和卷。卸载不支持升级回滚。'
confirm '确认卸载以上 Docker 安装？'
if exists /etc/docker/daemon.json; then
  save_config /etc/docker/daemon.json "$backup"
fi
for unit in docker.socket docker.service; do
  if ! systemctl stop "$unit"; then
    systemctl is-active --quiet "$unit" && fail "无法停止服务：$unit"
  fi
  systemctl disable "$unit" || true
done
if [ "$managed" = true ]; then echo uninstalling > "$state/status"; fi
if [ -n "$tool" ]; then "$@" || fail '软件包卸载失败，请检查依赖和终端提示'; fi
remove_files "$files"
if [ "$managed" = true ]; then
  rm -rf -- /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d
  for directory in /etc/docker /usr/local/lib/docker/cli-plugins /usr/local/lib/docker; do
    rmdir -- "$directory" 2>/dev/null || true
  done
  rm -rf -- "$state"
fi
systemctl daemon-reload
notice 'Docker 卸载完成，未清理数据目录。'
