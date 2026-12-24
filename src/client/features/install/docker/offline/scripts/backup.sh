check_data_root() {
  case "$data_root" in
    *[!a-zA-Z0-9_./-]*|*/../*|*/..|*/.|*/./*|*//*|*/) fail '数据路径无效' ;;
    /*/*) ;;
    *) fail '无法确认数据目录' ;;
  esac
  case "$data_root/" in "$bundle_dir/"*) fail '数据目录位于安装包目录下' ;; esac
  case "$bundle_dir/" in "$data_root/"*) fail '请从数据目录外运行脚本' ;; esac
  check_parents "$data_root"
  [ ! -L "$data_root" ] || fail '数据目录是符号链接'
  if exists "$data_root"; then
    [ -d "$data_root/volumes" ] && [ -d "$data_root/containers" ] || fail '无法确认 Docker 数据目录结构'
    command -v mountpoint >/dev/null || fail '需要 mountpoint 检查数据目录'
    if mountpoint -q "$data_root"; then fail '独立挂载点请使用磁盘快照'; fi
  fi
}

stop_engine() {
  notice '停止 Docker 并检查运行时进程'
  systemctl stop docker.service || fail '无法停止 Docker'
  for proc in containerd dockerd containerd-shim; do
    if pgrep -x "$proc" >/dev/null; then fail "仍有 $proc 进程，请检查共享依赖并运行回退"; else
      [ "$?" = 1 ] || fail '无法检查运行时进程'
    fi
  done
}

# GNU tar on Linux needs explicit flags for overlay filesystem attributes.
data_archive() {
  operation=$1 archive=$2 directory=$3
  set -- --file "$archive" --directory "$directory"
  if tar --version | grep -q 'GNU tar'; then
    set -- "$@" --xattrs --xattrs-include='*' --acls --selinux --numeric-owner
  fi
  if [ "$operation" = create ]; then tar -c "$@" .; else tar -xp "$@"; fi
}
