#!/bin/sh
set -eu
. "$(dirname -- "$0")/scripts/common.sh"
init install '全新安装：sudo sh install_docker.sh [--dry-run]' "$@"
. ./scripts/install.sh

config_source=daemon.json
if exists "$backup"; then
  config_source=$backup
  echo '检测到配置备份，将直接使用备份配置。'
fi
prepare_install
if [ "$dry" = true ]; then notice '检查通过，可以安装。'; exit 0; fi
if [ -f /etc/docker/daemon.json ] && ! exists "$backup"; then
  save_config /etc/docker/daemon.json "$backup"
fi
apply_install
notice '安装完成。可运行 sudo docker info 查看服务状态。'
