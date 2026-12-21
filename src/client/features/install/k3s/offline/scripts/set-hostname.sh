#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "$0")/.."
source ./scripts/common.sh

(( EUID == 0 )) || die "请用 sudo bash scripts/set-hostname.sh 执行"
(( $# == 0 )) || die "用法：sudo bash scripts/set-hostname.sh"
record=/etc/rancher/k3s/dockerboost-install
config=/etc/rancher/k3s/config.yaml
[[ -f $record && ! -L $record ]] || die "未找到本机 K3s 安装记录"
IFS='|' read -r node ip _ < "$record" || die "安装记录损坏"
[[ $node =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ && -f $config && ! -L $config ]] &&
  grep -Fxq "node-name: \"$node\"" "$config" &&
  grep -Fxq "node-ip: \"$ip\"" "$config" || die "本机节点配置与安装记录不一致"

require hostnamectl uname
current=$(uname -n)
static=$(hostnamectl --static) || die "无法读取静态主机名"
if [[ $current == "$node" && $static == "$node" ]]; then
  echo "Linux 主机名已经是 $node，无需修改。"
  exit 0
fi
echo "当前主机名：$current  静态主机名：${static:-未设置}  K3s 节点：$node ($ip)"
if ! read -r -p "将 Linux 主机名永久改为 $node？[y/N] " answer || [[ $answer != y && $answer != Y ]]; then
  echo "保留原主机名。"
  exit 0
fi
hostnamectl --static --transient set-hostname "$node" || die "设置主机名失败"
[[ $(uname -n) == "$node" && $(hostnamectl --static) == "$node" ]] || die "主机名校验失败，请检查 hostnamectl status"
echo "主机名已更新为 $node。重新登录后查看终端提示符，如有需要请同步本机名称解析。"
