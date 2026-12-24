# Shared by both fresh installation and upgrade.
check_bundle() {
  for tool in iptables ip6tables tar sha256sum; do
    command -v "$tool" >/dev/null || fail "缺少 ${tool}，离线主机需提前准备该工具及其依赖。"
  done
  notice '检查离线包校验和与架构'
  sha256sum -c SHA256SUMS >/dev/null || fail 'SHA256 校验失败，请重新传输安装包'
  arch=$(sed -n 's/^arch=//p' dist-info.txt)
  docker=$(sed -n 's/^docker_version=//p' dist-info.txt)
  compose=$(sed -n 's/^compose_version=//p' dist-info.txt)
  for version in "$docker" "$compose"; do
    case "$version" in *[!0-9.]*) fail '版本无效' ;; esac
    printf '%s\n' "$version" | grep -Eq '^[0-9]+[.][0-9]+[.][0-9]+$' || fail '版本无效'
  done
  actual=$(uname -m)
  [ "$actual" != armv7l ] || actual=armhf
  [ "$arch" = "$actual" ] || fail "安装包架构 $arch 与本机 $actual 不符"
  checked=" $(cut -c67- SHA256SUMS | tr '\n' ' ') "
  for file in docker-"$docker".tgz docker-compose dist-info.txt docker.service readme.md *_docker.sh scripts/*.sh; do
    [ -f "$file" ] && [ ! -L "$file" ] || fail "缺少普通文件 $file"
    case "$checked" in *" $file "*) ;; *) fail "缺少校验项 $file" ;; esac
  done
  package=$arch/$docker/$compose
  notice "目标 Docker $docker / Compose $compose / $arch"
}

inspect_path() {
  exists "$1" || return 0
  package_owner "$1"
  if [ -n "$manager" ]; then
    notice "[软件包] $1 ($owner)"
    case "$owner" in ''|-*|*[!a-zA-Z0-9+._-]*) ;; *) printf 'sudo %s remove %s\n' "$manager" "$owner" >> "$work/advice" ;; esac
  elif [ "$2" = external ] || [ -d "$1" ] || { [ -L "$1" ] && [ "$2" != link ]; }; then
    notice "[需人工核实] $1"
  elif [ "$1" = /etc/docker/daemon.json ] && [ -f "$1" ]; then
    notice "[保留备份] $1"
    return
  elif [ -f "$1" ] || [ -L "$1" ]; then
    if [ "$action" = upgrade ]; then notice "[将替换] $1"; return; fi
    notice "[已存在] $1"
  else
    notice "[特殊文件] $1"
  fi
  blocked=true
}

# The same list drives conflict checks, backups and removal.
plan_files() {
  blocked=false
  : > "$work/advice"
  for binary in "$work"/docker/*; do
    [ -f "$binary" ] && [ ! -L "$binary" ] || fail '静态包包含非普通程序文件'
    name=${binary##*/}
    case "$name" in docker|dockerd|docker-init|docker-proxy|containerd|containerd-shim|containerd-shim-runc-v1|containerd-shim-runc-v2|ctr|runc) ;; *) fail "未知程序 $name" ;; esac
    printf '/usr/bin/%s\n' "$name" >> "$work/files"
    if found=$(command -v "$name") && [ ! "$found" -ef "/usr/bin/$name" ]; then
      inspect_path "$found" external
    fi
  done
  printf '%s\n' /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose /etc/docker/daemon.json /etc/systemd/system/docker.service /etc/systemd/system/multi-user.target.wants/docker.service >> "$work/files"
  while IFS= read -r target; do
    check_parents "$target"
    case "$target" in
      */bin/docker-compose|*/multi-user.target.wants/docker.service) inspect_path "$target" link ;;
      *) inspect_path "$target" file ;;
    esac
  done < "$work/files"
  for extra in /usr/local/bin/docker /etc/systemd/system/docker.service.d /etc/systemd/system/docker.socket.d; do
    inspect_path "$extra" external
  done
  for unit in docker.service docker.socket containerd.service; do
    systemctl cat "$unit" >/dev/null 2>&1 || continue
    fragment=$(systemctl show -p FragmentPath --value "$unit" 2>/dev/null || :)
    notice "[服务] $unit ${fragment:-路径未知}"
    if [ "$unit" != docker.service ] || [ "$fragment" != /etc/systemd/system/docker.service ]; then
      blocked=true
      if [ -n "$fragment" ]; then inspect_path "$fragment" external; fi
    fi
  done
  if [ "$blocked" = true ]; then
    sort -u "$work/advice" | while IFS= read -r line; do notice "核对依赖后可执行 $line"; done
    notice '预览卸载：sudo sh uninstall_docker.sh --dry-run'
    if [ "$action" = install ]; then notice '预览静态升级：sudo sh upgrade_docker.sh --dry-run'; fi
    fail '存在安装冲突，未替换任何程序。'
  fi
}

prepare_config() {
  [ -f "$config_source" ] && [ ! -L "$config_source" ] || fail "配置必须为普通文件 $config_source"
  cp "$config_source" "$work/daemon.json"
  # During preflight the proxy is still in the extracted bundle.
  sed 's|"/usr/bin/docker-proxy"|"'"$work"'/docker/docker-proxy"|g' "$work/daemon.json" > "$work/check.json"
  "$work/docker/dockerd" --validate --config-file="$work/check.json" >/dev/null || fail "请检查 $config_source"
}

prepare_install() {
  check_bundle
  if exists "$state"; then
    [ "$(cat "$state/status")" = installed ] || fail '安装未完成，请先运行 sudo sh uninstall_docker.sh'
    if [ "$action" = install ]; then
      [ "$(cat "$state/package")" = "$package" ] || fail '已有其他版本，请使用 sudo sh upgrade_docker.sh --dry-run'
      notice '已安装相同版本，保留当前配置。'
      exit 0
    fi
  fi
  tar -xzf "docker-$docker.tgz" -C "$work"
  [ -x "$work/docker/docker-proxy" ] || fail '静态包缺少可执行的 docker-proxy'
  plan_files
  notice "配置来源 $config_source"
  "$work/docker/dockerd" --version >/dev/null
  install -m 755 docker-compose "$work/docker-compose"
  "$work/docker-compose" version >/dev/null
  prepare_config
}

apply_install() {
  notice '安装 Docker、Compose 和 systemd 服务'
  mkdir -m 700 "$lock/state"
  echo dockerboost-offline-v1 > "$lock/state/format"
  echo "$package" > "$lock/state/package"
  echo pending > "$lock/state/status"
  cp "$work/files" "$lock/state/files"
  mv "$lock/state" "$state"
  mkdir -p /usr/bin /usr/local/lib/docker/cli-plugins /etc/docker /etc/systemd/system
  install -m 755 "$work"/docker/* /usr/bin/
  install -m 755 "$work/docker-compose" /usr/local/lib/docker/cli-plugins/docker-compose
  ln -s /usr/local/lib/docker/cli-plugins/docker-compose /usr/bin/docker-compose
  save_config "$work/daemon.json" /etc/docker/daemon.json
  install -m 644 docker.service /etc/systemd/system/docker.service
  /usr/bin/dockerd --validate --config-file=/etc/docker/daemon.json >/dev/null
  systemctl daemon-reload
  systemctl enable --now docker
  docker --host unix:///var/run/docker.sock info >/dev/null
  docker compose version
  docker-compose version
  echo installed > "$state/status"
}
