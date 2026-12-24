#!/bin/sh
set -eu
. "$(dirname -- "$0")/scripts/common.sh"
init rollback '恢复本包最近一次升级：sudo sh rollback_docker.sh [--dry-run]' "$@"
. ./scripts/backup.sh
pointer=$state/rollback
if [ -f "recovery" ]; then pointer=recovery; fi
[ -f "$pointer" ] || fail '没有可回退的升级记录'
snapshot_id=$(cat "$pointer")
case "$snapshot_id" in ''|.*|*/*) fail '备份编号无效' ;; esac
snapshot=$bundle_dir/backups/$snapshot_id
[ ! -L "$snapshot" ] && [ -d "$snapshot" ] || fail '备份路径无效'
notice "校验备份 $snapshot"
(cd "$snapshot" && sha256sum -c SHA256SUMS >/dev/null) || fail '备份校验失败'
if [ -f "$snapshot/data-ready" ]; then
  data_root=$(cat "$snapshot/data-root")
  check_data_root
  [ -f "$snapshot/data.tar" ] || fail '数据备份不完整'
  notice "回退将恢复 ${data_root}，升级后的数据将另行保留"
else
  notice '仅恢复程序和配置，旧版本可能无法读取新版数据'
fi
while IFS= read -r path; do
  check_parents "$path"
  [ ! -d "$path" ] || fail "恢复目标已变成目录 $path"
done < "$snapshot/files"
confirm '确认回退到升级前的版本？'
printf '%s\n' "${snapshot##*/}" > "recovery"
if [ -f "$snapshot/replacing" ]; then
  if systemctl cat docker.service >/dev/null 2>&1 || systemctl is-active --quiet docker; then stop_engine; fi
  if [ -f "$snapshot/data-ready" ]; then
    staging=$(mktemp -d "$snapshot/rollback.XXXXXX")
    notice "保留升级后数据的位置 $staging/previous"
    mkdir "$staging/restored"
    data_archive restore "$snapshot/data.tar" "$staging/restored"
    if exists "$data_root"; then mv "$data_root" "$staging/previous"; fi
    mv "$staging/restored" "$data_root"
  fi
  remove_files "$snapshot/files"
  tar -xpf "$snapshot/program.tar" -C /
  rm -rf -- "$state"
  if [ -f "$snapshot/state.tar" ]; then
    mkdir -m 700 "$state"
    tar -xpf "$snapshot/state.tar" -C "$state"
  fi
  systemctl daemon-reload
fi
if [ "$(cat "$snapshot/service")" = active ]; then
  systemctl start docker.service
  /usr/bin/docker --host unix:///var/run/docker.sock info >/dev/null
fi
rm -f "recovery"
notice '回退完成'
