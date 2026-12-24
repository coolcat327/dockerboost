#!/bin/sh
set -eu
. "$(dirname -- "$0")/scripts/common.sh"
init upgrade '升级：sudo sh upgrade_docker.sh [--dry-run] [--use-package-config] [--backup-data]
默认保留当前配置。--use-package-config 改用包内配置，--backup-data 另备份 Docker 数据目录。' "$@"
. ./scripts/install.sh
. ./scripts/backup.sh

config_source=daemon.json
if [ "$package_config" = false ] && exists /etc/docker/daemon.json; then config_source=/etc/docker/daemon.json; fi
prepare_install
[ -x /usr/bin/docker ] && [ -x /usr/bin/dockerd ] && [ -f /etc/systemd/system/docker.service ] || fail '没有可接管的本地静态安装，请检查来源或使用 install_docker.sh'
if [ -d "$state" ]; then
  while IFS= read -r old; do
    grep -Fxq -- "$old" "$work/files" || fail "新版不管理旧文件，请先核实 $old"
  done < "$state/files"
else
  notice '未找到 DockerBoost 记录。仅在确认是独立静态安装时继续。'
fi
if systemctl is-active --quiet containerd.service; then fail '独立 containerd 正在运行'; fi
current=$(/usr/bin/dockerd --version)
notice "当前版本 $current"
notice '将替换 Docker、Compose 和 docker.service。自定义启动参数需要人工迁移。'
if [ "$with_data" = true ]; then
  data_root=$(/usr/bin/docker --host unix:///var/run/docker.sock info --format '{{.DockerRootDir}}') || fail '无法读取实际数据目录'
  check_data_root
  notice "将冷备份 ${data_root}，不含外部挂载目录"
else
  notice '仅备份程序和配置。需要数据备份请加 --backup-data。'
fi
confirm '确认没有共享运行时或其他工作负载，已备份业务数据，停止 Docker 并替换以上目标？'
mkdir -p -m 700 "$bundle_dir/backups"
snapshot=$(mktemp -d "$bundle_dir/backups/$(date +%Y%m%d-%H%M%S).XXXXXX")
notice "备份到 $snapshot"
cp "$work/files" "$snapshot/files"
: > "$work/paths"
while IFS= read -r path; do
  if exists "$path"; then printf '%s\n' "${path#/}" >> "$work/paths"; fi
done < "$work/files"
tar -cf "$snapshot/program.tar" -C / -T "$work/paths"
if [ -d "$state" ]; then tar -cf "$snapshot/state.tar" -C "$state" .; fi
if systemctl is-active --quiet docker; then echo active > "$snapshot/service"; else echo inactive > "$snapshot/service"; fi
(cd "$snapshot" && sha256sum files service *.tar > SHA256SUMS)
printf '%s\n' "${snapshot##*/}" > "recovery"
stop_engine
if [ "$with_data" = true ]; then
  notice "备份数据目录 $data_root"
  printf '%s\n' "$data_root" > "$snapshot/data-root"
  data_archive create "$snapshot/data.tar" "$data_root"
  (cd "$snapshot" && sha256sum data-root data.tar >> SHA256SUMS)
  touch "$snapshot/data-ready"
fi
touch "$snapshot/replacing"
remove_files "$work/files"
if [ -d "$state" ]; then rm -rf -- "$state"; fi
apply_install
echo "${snapshot##*/}" > "$state/rollback"
rm -f recovery
notice '升级完成。需要回滚时请在本目录运行 sudo sh rollback_docker.sh'
