#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "$0")"
source ./scripts/common.sh

(( EUID == 0 )) || die "请用 sudo bash uninstall.sh 执行"
[[ $# == 0 || ( $# == 1 && $1 == --dry-run ) ]] || die "用法：sudo bash uninstall.sh [--dry-run]"
require stat readlink grep env sh
record=/etc/rancher/k3s/dockerboost-install
config=/etc/rancher/k3s/config.yaml
[[ -f $record && ! -L $record ]] || die "未找到本工具的本机安装记录，拒绝卸载"
IFS='|' read -r node ip service data identity days < "$record" || die "安装记录损坏"
case "$service" in
  k3s) other=k3s-agent ;;
  k3s-agent) other=k3s ;;
  *) die "安装角色无效" ;;
esac
script=/usr/local/bin/$service-uninstall.sh
defaults=/etc/default/$service
[[ -f $script && ! -L $script ]] || die "缺少可信的官方卸载脚本 $script"
[[ ! -e /usr/local/bin/$other-uninstall.sh && ! -e /etc/systemd/system/$other.service ]] || die "检测到多种 K3s 服务，拒绝卸载"
[[ -n $node && -f $config && ! -L $config ]] &&
  grep -Fxq "node-name: \"$node\"" "$config" &&
  grep -Fxq "node-ip: \"$ip\"" "$config" &&
  grep -Fxq "data-dir: \"$data\"" "$config" || die "本机配置与安装记录不一致"
[[ $data =~ ^(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$ && -d $data/agent && ! -L $data/agent &&
   $(readlink -e -- "$data") == "$data" && $(stat -c '%d:%i' "$data") == "$identity" ]] ||
  die "数据目录已改变，拒绝卸载"

echo "本机节点 $node ($ip)  服务 $service  官方脚本 $script"
warn "将停止服务，删除本机配置、$data 下全部数据（含本地卷和快照）及 K3s 运行文件。"
warn "请先备份并迁移工作负载，按集群流程移除节点，确保剩余 etcd 成员仍可形成多数。"
if [[ -e $defaults || -L $defaults ]]; then
  [[ -f $defaults && ! -L $defaults && $(cat "$defaults") == "CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS=$days" ]] ||
    die "$defaults 已修改，请先备份并移走该文件"
  echo "将清理 $defaults"
fi
[[ ${1:-} != --dry-run ]] || exit 0
read -r -p "输入节点名 $node 确认永久卸载，回车取消：" answer || die "已取消"
[[ $answer == "$node" ]] || die "已取消"

env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
  K3S_DATA_DIR="$data" sh "$script" || die "官方卸载失败，请检查服务和数据目录"
[[ ! -e $config && ! -e $data/agent && ! -e $data/server && ! -e /etc/systemd/system/$service.service ]] ||
  die "检测到残留配置、服务或数据，请人工检查"
if [[ -f $defaults && ! -L $defaults && $(cat "$defaults") == "CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS=$days" ]]; then
  rm -- "$defaults"
fi
echo "本机 $node 卸载完成。请妥善保管或移除含令牌的离线包。"
