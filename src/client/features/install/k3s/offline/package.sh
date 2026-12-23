#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "$0")"
source ./scripts/common.sh
trap - ERR

# Subshells isolate the token, staging directory and EXIT cleanup from the menu.
generate_config() (
  (( $# <= 3 )) || die "用法：bash package.sh generate-config [新目录] [来源目录] [--keep-token]"
  require mkdir cp
  if (( $# == 0 )) || [[ ${1:-} == configs/* ]]; then
    [[ ! -L configs ]] || die "configs 不能是符号链接"
    mkdir -p configs
  fi
  dest=${1:-configs/cluster-$(date +%Y%m%d-%H%M%S)}
  src=${2:-templates}
  suffix=''
  if (( $# < 2 )); then
    suffix=.example
  elif [[ -z $2 ]]; then
    die "来源目录不能为空"
  fi
  for file in cluster.conf nodes.conf; do
    [[ -f $src/$file$suffix && ! -L $src/$file$suffix ]] || die "来源缺少有效的 $file$suffix"
  done
  if (( $# == 3 )); then
    [[ $3 == --keep-token ]] || die "仅支持 --keep-token"
    load_config "$src"
    token=$K3S_TOKEN
  else
    require openssl
    token=$(openssl rand -hex 32)
  fi
  mkdir -m 700 -- "$dest" || die "请指定不存在的目录，避免覆盖已有配置"
  # Only clean up files created here on failure.
  trap 'rm -f -- "$dest/cluster.conf" "$dest/nodes.conf"; rmdir -- "$dest"' EXIT
  while IFS= read -r line || [[ -n $line ]]; do
    if [[ $line == K3S_TOKEN=* ]]; then printf 'K3S_TOKEN=%s\n' "$token"; else printf '%s\n' "$line"; fi
  done < "$src/cluster.conf$suffix" > "$dest/cluster.conf"
  cp -- "$src/nodes.conf$suffix" "$dest/nodes.conf"
  load_config "$dest"
  trap - EXIT
  if (( $# == 3 )); then echo "已沿用原集群令牌，仅供同一集群使用。"; else echo "已生成独立的新令牌。"; fi
  echo "已创建 $dest，请编辑 cluster.conf 和 nodes.conf 后打包。"
)

repack() (
  check=false
  if [[ ${1:-} == --check ]]; then check=true; shift; fi
  (( $# <= 2 )) || die "用法：bash package.sh repack [--check] [配置目录] [输出.tar]"
  require sha256sum awk grep
  config=${1:-.}
  for file in cluster.conf nodes.conf; do
    [[ -f $config/$file && ! -L $config/$file ]] || die "无效配置文件 $file"
  done
  load_config "$config"
  bundle_layout
  grep -qx 'K3S_TOKEN=' templates/cluster.conf.example && ! grep -q '^K3S_TOKEN=.' templates/cluster.conf.example ||
    die "模板中的 K3S_TOKEN 必须留空"

  # Hash each asset once. Only local scripts, documentation and templates may change.
  echo "正在校验 $RELEASE / $ARCH 离线资源…"
  info_hash=$(sha256sum dist-info.txt)
  grep -Fxq "$info_hash" SHA256SUMS || die "打包信息校验失败：dist-info.txt"
  sums=$(sha256sum -- "${FILES[@]}")
  changes=false
  while read -r hash file; do
    if [[ $file == "$BINARY" || $file == "$IMAGES" ]]; then
      official=$(awk -v f="${file##*/}" '$2==f {print $1}' "release/sha256sum-$ARCH.txt")
      [[ $hash == "$official" ]] || die "官方 SHA-256 不匹配：$file"
    fi
    if [[ $file == "$HELM_ARCHIVE" ]]; then
      [[ $hash == "$(helm_checksum)" ]] || die "Helm 官方 SHA-256 不匹配：$file"
    fi
    if ! grep -Fxq "$hash  $file" SHA256SUMS; then
      case $file in
        release/*) die "发行资源已更改：$file" ;;
        *) warn "本地文件有改动：$file"; changes=true ;;
      esac
    fi
  done <<< "$sums"
  echo "配置和发行资源校验通过。"
  [[ $check == false ]] || exit 0
  if [[ $changes == true ]]; then
    read -r -p "确认这些本地改动可信，并重新生成校验清单？[y/N] " answer || die "已取消"
    [[ $answer == y || $answer == Y ]] || die "已取消"
  fi

  require tar mktemp ln cp mv date
  if [[ -n ${2:-} ]]; then
    output=$2
  else
    name=$(basename -- "$config")
    [[ $name != . ]] || name=current
    [[ $name =~ ^[a-zA-Z0-9_-]+$ ]] || die "请指定输出.tar 路径"
    [[ ! -L output ]] || die "output 不能是符号链接"
    mkdir -p output
    output="output/k3s-$name-$RELEASE-$ARCH-$(date +%Y%m%d-%H%M%S).tar"
  fi
  [[ $output == *.tar && ! -e $output && ! -L $output ]] || die "请指定不存在的 .tar 路径"
  stage=$(mktemp -d ./.repack.XXXXXXXX)
  tmp=''
  trap 'rm -rf -- "$stage"; if [[ -n $tmp ]]; then rm -f -- "$tmp"; fi' EXIT
  root=$stage/k3s-offline
  mkdir -p "$root/templates" "$root/scripts" "$root/release"
  for file in "${FILES[@]}"; do
    ln "$file" "$root/$file" || cp "$file" "$root/$file"
  done
  printf '%s\n' "$sums" > "$root/SHA256SUMS"
  cp -- "$config/cluster.conf" "$config/nodes.conf" "$root/"
  chmod 600 "$root/cluster.conf"
  load_config "$root"
  # Write a fresh snapshot in the new package only.
  stamp=$(date '+%Y-%m-%dT%H:%M:%S%z %Z')
  packed_at=${stamp% *}
  cat > "$root/dist-info.txt" <<EOF
package=k3s-offline
source=repack
packed_at=${packed_at%??}:${packed_at#"${packed_at%??}"}
timezone=${stamp##* }
release=$RELEASE
arch=$ARCH
helm=$HELM_VERSION
nodes=${#NAMES[@]}
servers=$SERVERS
agents=$((${#NAMES[@]}-SERVERS))
EOF
  (cd "$root" && sha256sum dist-info.txt) >> "$root/SHA256SUMS"
  tmp=$(mktemp "$output.XXXXXXXX")
  tar -cf "$tmp" -C "$stage" k3s-offline
  mv -n -- "$tmp" "$output"
  [[ ! -e $tmp ]] || die "输出文件已存在"
  echo "已生成 $output，含集群令牌，请安全分发。"
)

ask() {
  printf '%s' "$1"
  IFS= read -r reply || exit 0
}

inventory() {
  local item
  paths=(.)
  [[ ! -L configs ]] || die "configs 不能是符号链接"
  for item in configs/*; do
    [[ -d $item && ! -L $item && ${item#configs/} =~ ^[A-Za-z0-9_-]+$ ]] || continue
    paths+=("$item")
  done
}

choose() {
  local i
  inventory
  for i in "${!paths[@]}"; do printf '  %d  %s\n' "$((i+1))" "${paths[i]}"; done
  ask "选择配置编号（. 为当前配置，回车返回）："
  [[ -n $reply ]] || exit 0
  [[ $reply =~ ^[1-9][0-9]{0,5}$ ]] && (( reply <= ${#paths[@]} )) || die "无效配置编号"
  selected=${paths[reply-1]}
}

new_name() {
  ask "新配置名称（字母、数字、下划线、短横线）："
  [[ $reply =~ ^[A-Za-z0-9_-]{1,64}$ && $reply != current ]] || die "名称无效，current 是根配置的保留名称"
  dest=configs/$reply
}

summary() {
  load_config "$1"
  printf '%s · %s:6443 · Helm %s · ' "$1" "$ENDPOINT" "$HELM_VERSION"
  node_summary
}

action() {
  local selected=. dest item reply
  case $1 in
    1|5)
      if [[ $1 == 5 ]]; then choose; fi
      summary "$selected"
      ask "将此配置打包至 output/，沿用所选令牌？[y/N] "
      [[ $reply == y || $reply == Y ]] || exit 0
      repack "$selected" ;;
    2)
      new_name
      generate_config "$dest" ;;
    3)
      choose
      summary "$selected"
      new_name
      ask "回车生成新集群令牌；仅同一集群扩容时输入 KEEP 沿用原令牌："
      case $reply in
        '') generate_config "$dest" "$selected" ;;
        KEEP) generate_config "$dest" "$selected" --keep-token ;;
        *) die "输入无效，未复制" ;;
      esac ;;
    4)
      inventory
      for item in "${paths[@]}"; do
        (summary "$item") && echo "  配置有效" || echo "  $item 配置无效"
      done ;;
    6)
      choose
      repack --check "$selected" ;;
    7)
      choose
      summary "$selected"
      addresses=''
      list_nodes all ;;
    *) die "请输入 0 至 7" ;;
  esac
}

if (( $# )); then
  command=$1
  shift
  case $command in
    generate-config) generate_config "$@" ;;
    repack) repack "$@" ;;
    *) die "用法：bash package.sh [generate-config|repack] [参数…]" ;;
  esac
  exit 0
fi

while true; do
  printf '\nK3s 离线打包管理 · %s\n' "$(cat release/VERSION)"
  cat <<'MENU'
  1  使用当前配置重新打包
  2  创建新的集群配置
  3  复制已有集群配置
  4  查看已有集群配置
  5  选择集群配置进行打包
  6  校验配置及离线资源
  7  查看节点展开清单
  0  退出
MENU
  ask "请选择："
  [[ $reply != 0 ]] || break
  # Keep failed actions and loaded credentials out of the menu process.
  set +e
  ( set -e; action "$reply" )
  set -e
done
