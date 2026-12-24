# All persistent state belongs to this extracted kit.
bundle_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
cd -- "$bundle_dir"
state=$bundle_dir/install-state
backup=$bundle_dir/daemon.json.bak
lock=.offline-install.lock
log='' work='' write_tmp=''
dry=false package_config=false with_data=false

exists() { [ -e "$1" ] || [ -L "$1" ]; }
notice() {
  printf '%s\n' "$*" >&2
  if [ -n "$log" ]; then printf '%s\n' "$*" >> "$log"; fi
}
fail() { notice "错误: $*"; exit 1; }
confirm() {
  if [ "$dry" = true ]; then notice '预览结束，未停服或修改安装。'; exit 0; fi
  printf '%s [y/N] ' "$1" >&2
  read -r answer || fail '已取消'
  case "$answer" in y|Y|yes|YES) notice '已确认' ;; *) fail '已取消' ;; esac
  check_idle
}
cleanup() {
  result=$?
  if [ "$result" != 0 ] && [ -f recovery ]; then
    notice '操作中断。请检查日志，需恢复时执行 sudo sh rollback_docker.sh' || :
  fi
  printf '%s 退出码 %s\n' "$(date '+%F %T')" "$result" >> "$log" || :
  if [ -n "$write_tmp" ]; then rm -f -- "$write_tmp"; fi
  if [ -n "$work" ]; then rm -rf -- "$work"; fi
  rm -rf -- "$lock/state"
  rmdir "$lock"
}
init() {
  action=$1 usage=$2
  shift 2
  for arg do
    case "$action:$arg" in
      *:--help|*:-h) echo "$usage"; exit 0 ;;
      *:--dry-run) dry=true ;;
      upgrade:--use-package-config) package_config=true ;;
      upgrade:--backup-data) with_data=true ;;
      *) fail "未知选项 ${arg}。$usage" ;;
    esac
  done
  [ "$(id -u)" = 0 ] || fail "请使用 sudo sh ${0##*/}"
  command -v systemctl >/dev/null || fail '需要 systemd Linux'
  for path in logs backups recovery "$state"; do
    [ ! -L "$path" ] || fail "不能使用符号链接 $path"
  done
  mkdir -p -m 700 logs
  log=$(mktemp "$bundle_dir/logs/$(date +%Y%m%d-%H%M%S)-$action.XXXXXX")
  mv "$log" "$log.log"
  log=$log.log
  notice "日志 $log"
  mkdir -m 700 "$lock" 2>/dev/null || fail "安装包已锁定，请检查 $lock"
  trap cleanup 0
  trap 'exit 1' HUP INT TERM
  if [ -f recovery ] && [ "$action" != rollback ]; then fail '上次升级或回滚未完成'; fi
  work=$(mktemp -d)
  if exists "$state" && [ "$action" != rollback ]; then check_state; fi
}

# Replace directory entries atomically instead of truncating pre-existing hard links.
save_config() {
  write_tmp=$(mktemp "$2.offline.XXXXXX")
  cat "$1" > "$write_tmp"
  mv -f -- "$write_tmp" "$2"
  write_tmp=
}
check_state() {
  [ -f "$state/format" ] && [ "$(cat "$state/format")" = dockerboost-offline-v1 ] || fail '安装记录无效，未修改系统'
  [ -f "$state/package" ] && [ -f "$state/files" ] && [ -f "$state/status" ] || fail '安装记录不完整，未修改系统'
}
check_parents() {
  case "$1" in /*) ;; *) fail "需要绝对路径 $1" ;; esac
  parent=${1%/*}
  while [ -n "$parent" ]; do
    [ ! -L "$parent" ] || fail "目标父目录是符号链接，拒绝操作：$parent"
    parent=${parent%/*}
  done
}

check_idle() {
  # Query the local daemon rather than a remote Docker context from the caller's environment.
  client=/usr/bin/docker
  if [ ! -x "$client" ]; then client=/usr/local/bin/docker; fi
  if [ -x "$client" ] && running=$("$client" --host unix:///var/run/docker.sock ps --quiet 2>/dev/null); then
    [ -z "$running" ] || fail '仍有运行中的容器，请先停止容器再操作'
    return
  fi
  if systemctl is-active --quiet docker; then fail '无法确认容器运行状态，请恢复 Docker 连接'; fi
  if pgrep -f 'containerd-shim.*-namespace moby' >/dev/null; then
    fail '检测到仍在运行的容器进程，请先停止容器'
  else
    [ "$?" = 1 ] || fail '无法检查残留容器进程，请检查 procps 工具'
  fi
}

package_owner() {
  owner=
  manager=
  if command -v dpkg-query >/dev/null && result=$(dpkg-query -S "$1" 2>/dev/null); then
    owner=${result%%:*}
    manager=apt
  elif command -v rpm >/dev/null && result=$(rpm -qf --qf '%{NAME}' "$1" 2>/dev/null); then
    owner=$result
    manager=dnf
    command -v dnf >/dev/null || manager=yum
  fi
}

remove_files() {
  while IFS= read -r target; do rm -f -- "$target"; done < "$1"
}
