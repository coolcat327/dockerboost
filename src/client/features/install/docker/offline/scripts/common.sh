bundle_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
cd -- "$bundle_dir"
backup=$bundle_dir/daemon.json.bak
lock=$bundle_dir/.offline-install.lock
work=
write_tmp=
locked=false
cleanup() {
  if [ -n "$write_tmp" ]; then rm -f -- "$write_tmp"; fi
  if [ -n "$work" ]; then rm -rf -- "$work"; fi
  if [ "$locked" = true ]; then rmdir -- "$lock" 2>/dev/null || true; fi
}
trap cleanup 0
trap 'exit 1' HUP INT TERM
if [ "${DOCKERBOOST_LOCK_HELD:-}" = 1 ] && [ -d "$lock" ] && [ ! -L "$lock" ]; then
  locked=false
else
  mkdir -m 700 "$lock" 2>/dev/null || fail '另一个安装/卸载正在运行；若曾强制终止，请确认无进程运行后按安装说明清理锁目录'
  locked=true
fi
exists() { [ -e "$1" ] || [ -L "$1" ]; }
confirm() {
  if [ "${auto_yes:-false}" = true ]; then
    return 0
  fi
  printf '%s [y/N] ' "$1" >&2
  if ! IFS= read -r answer; then
    fail '已取消；非交互模式请添加 -y 参数。'
  fi
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) fail '已取消操作。' ;;
  esac
}
# Replace directory entries atomically instead of truncating pre-existing hard links.
atomic_copy() {
  write_tmp=$(mktemp "$2.offline.XXXXXX")
  cp -Pp -- "$1" "$write_tmp"
  mv -f -- "$write_tmp" "$2"
  write_tmp=
}
check_parents() {
  case "$1" in /*) ;; *) fail "需要绝对路径：$1" ;; esac
  parent=$(dirname -- "$1")
  while [ "$parent" != / ]; do
    [ ! -L "$parent" ] || fail "目标父目录是符号链接，拒绝操作：$parent"
    parent=$(dirname -- "$parent")
  done
}
package_owner() {
  owner=
  manager=
  if command -v dpkg-query >/dev/null 2>&1; then
    if result=$(dpkg-query -S "$1" 2>/dev/null); then
      result=$(printf '%s\n' "$result" | head -n 1)
      owner=${result%%:*}
      manager=dpkg
      return 0
    fi
    case "$1" in
      /usr/lib/*)
        if result=$(dpkg-query -S "${1#/usr}" 2>/dev/null); then
          result=$(printf '%s\n' "$result" | head -n 1)
          owner=${result%%:*}
          manager=dpkg
          return 0
        fi
        ;;
    esac
  fi
  if command -v rpm >/dev/null 2>&1; then
    if result=$(rpm -qf --qf '%{NAME}\n' "$1" 2>/dev/null); then
      owner=$(printf '%s\n' "$result" | head -n 1)
      manager=rpm
      return 0
    fi
  fi
}
is_docker_package() {
  case "$1" in
    docker-ce|docker-ce-cli|docker-ce-rootless-extras|docker-buildx-plugin|docker-compose-plugin|docker-model-plugin|docker-scan-plugin|docker.io|docker-cli|docker-doc|docker-engine|docker|docker-client|docker-client-latest|docker-common|docker-latest|docker-latest-logrotate|docker-logrotate|docker-compose|docker-compose-v2|docker-buildx|moby-engine|moby-cli|moby-buildx|moby-compose|moby-containerd|moby-runc|containerd.io|containerd|runc)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}
