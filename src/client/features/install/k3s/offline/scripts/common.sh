#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077
export LC_ALL=C
trap 'echo "失败：${BASH_SOURCE[0]} 第 $LINENO 行，退出码 $?" >&2' ERR

die() { echo "错误：$*" >&2; exit 1; }
warn() { echo "警告：$*" >&2; }
require() {
  local tool
  for tool in "$@"; do command -v "$tool" >/dev/null || die "缺少命令 $tool"; done
}

ipv4() {
  local a b c d n
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  IFS=. read -r a b c d <<< "$1"
  for n in "$a" "$b" "$c" "$d"; do
    [[ $n =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( n <= 255 )) || return 1
  done
}

network() {
  local ip=${1%/*} bits=${1#*/} a b c d size
  ipv4 "$ip" && [[ $bits =~ ^([1-9]|1[0-9]|2[0-8])$ ]] || die "无效 IPv4 网段：$1"
  IFS=. read -r a b c d <<< "$ip"
  start=$(( (a<<24) + (b<<16) + (c<<8) + d ))
  size=$(( 1 << (32-bits) ))
  (( start % size == 0 )) || die "请填写网络地址：$1"
  end=$(( start + size - 1 ))
}

load_cluster() {
  local file=$1 line key value seen=' ' start end pod_start pod_end dns
  HELM_VERSION=none
  [[ -s $file ]] || die "缺少 $file"
  # Parse assignments as data. Never source a user-edited configuration.
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(\#|$) ]] && continue
    [[ $line == *=* ]] || die "cluster.conf 格式错误"
    key=${line%%=*}
    value=${line#*=}
    case $key in
      K3S_TOKEN) (( ${#value} >= 16 && ${#value} <= 512 )) && [[ $value =~ ^[A-Za-z0-9._:+/@=-]+$ ]] || die "K3S_TOKEN 需 16 至 512 个有效字符" ;;
      HELM_VERSION) [[ $value == none || $value =~ ^v[34]\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "HELM_VERSION 无效" ;;
      K3S_ENDPOINT) [[ -z $value ]] || ipv4 "$value" || die "接入地址必须是 IPv4" ;;
      K3S_DATA_DIR) [[ $value =~ ^(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$ ]] || die "无效的数据目录" ;;
      CERT_DAYS|SNAPSHOT_RETENTION) [[ $value =~ ^[1-9][0-9]{0,4}$ ]] || die "$key 必须为 1 至 99999" ;;
      SNAPSHOT_HOURS) [[ $value =~ ^(1|2|3|4|6|8|12|24)$ ]] || die "快照间隔必须整除 24" ;;
      TRAEFIK|SERVICELB|LOCAL_STORAGE|METRICS_SERVER|ETCD_SNAPSHOTS) [[ $value == true || $value == false ]] || die "$key 必须为 true 或 false" ;;
      POD_CIDR|SERVICE_CIDR) network "$value" ;;
      *) die "cluster.conf 含未知配置项" ;;
    esac
    [[ $seen != *" $key "* ]] || die "$key 重复"
    seen+="$key "
    printf -v "$key" '%s' "$value"
  done < "$file"
  for key in K3S_TOKEN K3S_ENDPOINT K3S_DATA_DIR CERT_DAYS POD_CIDR SERVICE_CIDR TRAEFIK SERVICELB LOCAL_STORAGE METRICS_SERVER ETCD_SNAPSHOTS SNAPSHOT_HOURS SNAPSHOT_RETENTION; do
    [[ $seen == *" $key "* ]] || die "缺少 $key"
  done
  network "$POD_CIDR"
  pod_start=$start; pod_end=$end
  (( end - start >= 255 )) || die "Pod 网段至少需要 /24"
  network "$SERVICE_CIDR"
  (( end < pod_start || start > pod_end )) || die "Pod 与 Service 网段重叠"
  dns=$((start + 10))
  CLUSTER_DNS="$((dns>>24)).$((dns>>16 & 255)).$((dns>>8 & 255)).$((dns & 255))"
}

declare -F load_nodes >/dev/null || source ./scripts/nodes.sh

load_config() {
  require awk
  load_cluster "$1/cluster.conf"
  load_nodes "$1/nodes.conf"
}

bundle_layout() {
  [[ -d release && ! -L release ]] || die "缺少或无效的 release 目录"
  [[ -s release/VERSION && ! -L release/VERSION ]] || die "缺少或无效的 release/VERSION"
  read -r RELEASE ARCH < release/VERSION
  [[ $RELEASE =~ ^v1\.[0-9]+\.[0-9]+\+k3s[0-9]+$ ]] || die "release/VERSION 中的版本无效"
  [[ -d scripts && ! -L scripts ]] || die "缺少或无效的 scripts 目录"
  [[ -d templates && ! -L templates ]] || die "缺少或无效的 templates 目录"
  case $ARCH in
    arm64) MACHINE=aarch64; BINARY=release/k3s-arm64 ;;
    amd64) MACHINE=x86_64; BINARY=release/k3s ;;
    *) die "不支持的包架构" ;;
  esac
  IMAGES=release/k3s-airgap-images-$ARCH.tar.zst
  FILES=(README.md install.sh uninstall.sh package.sh
    scripts/common.sh scripts/server-install.sh scripts/agent-install.sh scripts/nodes.sh scripts/set-hostname.sh
    templates/cluster.conf.example templates/nodes.conf.example
    release/VERSION release/install-official.sh "release/sha256sum-$ARCH.txt" "$BINARY" "$IMAGES")
  HELM_RELEASE=none
  HELM_ARCHIVE=''
  if [[ -e release/HELM_VERSION || -L release/HELM_VERSION ]]; then
    [[ -s release/HELM_VERSION && ! -L release/HELM_VERSION ]] || die "无效文件：release/HELM_VERSION"
    HELM_RELEASE=$(<release/HELM_VERSION)
    [[ $HELM_RELEASE =~ ^v[34]\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "包内 Helm 版本无效"
    HELM_ARCHIVE="release/helm-$HELM_RELEASE-linux-$ARCH.tar.gz"
    FILES+=(release/HELM_VERSION "$HELM_ARCHIVE" "$HELM_ARCHIVE.sha256sum")
  fi
  [[ ${HELM_VERSION:-none} == none || $HELM_VERSION == "$HELM_RELEASE" ]] || die "本包没有配置的 Helm 版本：$HELM_VERSION"
  local file manifest
  local required=("${FILES[@]}" dist-info.txt)
  for file in "${required[@]}" SHA256SUMS; do
    [[ -s $file && ! -L $file ]] || die "缺少或无效文件：$file"
  done
  # Refuse a truncated manifest, even if all remaining lines verify.
  manifest=$(awk '{print $2}' SHA256SUMS)
  if [[ $HELM_RELEASE == none ]] && grep -Fqx 'release/HELM_VERSION' <<< "$manifest"; then
    die "缺少 release/HELM_VERSION"
  fi
  for file in "${required[@]}"; do
    grep -Fqx -- "$file" <<< "$manifest" || die "校验清单缺少 $file"
  done
}

helm_checksum() {
  awk -v name="${HELM_ARCHIVE##*/}" '$2 == name || $2 == "*" name { print $1 }' "$HELM_ARCHIVE.sha256sum"
}

bundle_files() {
  bundle_layout
  sha256sum -c SHA256SUMS || die "离线包校验失败"
}

install_helm() (
  [[ $HELM_VERSION != none ]] || exit 0
  require tar cmp chmod ln mktemp mkdir
  local hash expected existing target=${1:-/usr/local/bin/helm}
  hash=$(sha256sum "$HELM_ARCHIVE")
  expected=$(helm_checksum)
  [[ ${hash%% *} == "$expected" ]] || die "Helm 官方 SHA-256 不匹配"
  mkdir -p -m 755 -- "${target%/*}"
  temp=$(mktemp -d "${target%/*}/.dockerboost-helm.XXXXXXXX")
  trap 'rm -rf -- "$temp"' EXIT
  tar -xOzf "$HELM_ARCHIVE" "linux-$ARCH/helm" > "$temp/helm" || die "Helm 解包失败"
  [[ -s $temp/helm ]] || die "Helm 二进制为空"
  chmod 755 "$temp/helm"
  existing=$(command -v helm || true)
  if [[ -n $existing ]]; then
    cmp -s "$temp/helm" "$existing" || die "已有不同的 Helm：$existing，请先处理"
    echo "已存在相同的 Helm $HELM_VERSION：$existing"
    exit 0
  fi
  if [[ -e $target || -L $target ]]; then
    [[ -f $target && -x $target ]] && cmp -s "$temp/helm" "$target" || die "已有不同的 Helm 或文件不可执行：$target，请先处理"
    echo "已存在相同的 Helm $HELM_VERSION：$target"
    exit 0
  fi
  ln -T -- "$temp/helm" "$target" || die "Helm 安装失败：$target"
  echo "Helm $HELM_VERSION 已就绪：$target"
)

check_space() {
  local path=$1 needed=$2 free
  while [[ ! -d $path ]]; do path=$(dirname "$path"); done
  free=$(df -Pk "$path" | awk 'NR==2 {print $4}')
  [[ $free =~ ^[0-9]+$ ]] && (( free >= needed )) || die "$path 可用空间不足，需要至少 $needed KiB"
}

preflight() {
  (( EUID == 0 )) || die "请用 sudo bash 执行"
  require readlink stat ls env uname ip id tr cut head tail mktemp ln rm cp awk grep df du install sha256sum openssl date systemctl sh sed cat chmod mkdir dirname sleep
  [[ $(uname -s) == Linux && -d /run/systemd/system ]] || die "需要 Linux 和 systemd"
  bundle_files
  [[ $(uname -m) == "$MACHINE" ]] || die "安装包需要 $MACHINE"
  local path size
  command -v k3s >/dev/null && die "已检测到 k3s 命令"
  for path in /usr/local/bin/k3s /usr/local/bin/k3s{,-agent}-uninstall.sh /usr/local/bin/k3s-killall.sh \
    /etc/rancher/k3s/config.yaml /etc/rancher/k3s/config.yaml.d /etc/rancher/k3s/k3s.yaml \
    /etc/systemd/system/k3s{,-agent}.service{,.env} /etc/default/k3s{,-agent} /etc/sysconfig/k3s{,-agent} \
    /var/lib/rancher/k3s/{server,agent} "$K3S_DATA_DIR"/{server,agent}; do
    [[ ! -e $path && ! -L $path ]] || die "已有 K3s 文件，拒绝覆盖：$path"
  done
  if systemctl cat k3s.service >/dev/null 2>&1 || systemctl cat k3s-agent.service >/dev/null 2>&1; then
    die "已有 K3s 服务，拒绝覆盖"
  fi
  # The upstream uninstaller removes the entire data directory.
  for path in "$K3S_DATA_DIR" /etc/rancher/k3s; do
    [[ $(readlink -m -- "$path") == "$path" ]] || die "目录含符号链接：$path"
    if [[ -e $path ]]; then
      [[ -d $path && -z $(ls -A -- "$path") ]] || die "安装需要空的专用目录：$path"
    fi
  done
  size=$(du -k "$IMAGES" | awk '{print $1}')
  check_space "$K3S_DATA_DIR" "$((size + 4*1024*1024))"
  size=$(du -k "$BINARY" | awk '{print $1}')
  check_space /usr/local/bin "$((size + 102400))"
}

write_node() {
  printf 'node-name: "%s"\nnode-ip: "%s"\ndata-dir: "%s"\n' "$NODE" "$IP" "$K3S_DATA_DIR"
  printf 'token: "%s"\n' "$K3S_TOKEN"
  if [[ $ROLE == server-init ]]; then
    echo 'cluster-init: true'
  else
    printf 'server: "https://%s:6443"\n' "$ENDPOINT"
  fi
}

check_certificate() {
  local file=$1 dates from to
  if ! dates=$(openssl x509 -in "$file" -noout -dates 2>/dev/null); then
    warn "无法读取证书 $file"; return
  fi
  echo "$file $dates"
  dates=${dates/notBefore=/}; dates=${dates/notAfter=/}
  if from=$(date -u -d "${dates%%$'\n'*}" +%s 2>/dev/null) && to=$(date -u -d "${dates#*$'\n'}" +%s 2>/dev/null); then
    (( to - from >= CERT_DAYS * 86400 )) || warn "$file 实际证书有效期不足 $CERT_DAYS 天"
    (( to > $(date +%s) )) || warn "$file 已过期"
  else
    warn "无法解析 $file 的证书有效期"
  fi
}

verify_install() {
  local kubeconfig=/etc/rancher/k3s/k3s.yaml
  systemctl is-active --quiet "$SERVICE" || die "服务未运行，请查看 journalctl -u $SERVICE"
  [[ $ROLE != agent ]] || kubeconfig=$K3S_DATA_DIR/agent/kubelet.kubeconfig
  local ready='' attempt
  for ((attempt=0; attempt<60; attempt++)); do
    if ready=$(/usr/local/bin/k3s kubectl --kubeconfig "$kubeconfig" --request-timeout=4s get node "$NODE" \
        -o 'jsonpath={.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null) && [[ $ready == True ]]; then
      echo "$NODE Ready"; break
    fi
    sleep 3
  done
  check_certificate "$K3S_DATA_DIR/agent/client-kubelet.crt"
  check_certificate "$K3S_DATA_DIR/agent/serving-kubelet.crt"
  [[ $ROLE == agent ]] || check_certificate "$K3S_DATA_DIR/server/tls/serving-kube-apiserver.crt"
  [[ $ready == True ]] || die "未能确认 $NODE Ready，请在 Server 检查 kubectl get nodes 和 journalctl -u $SERVICE"
}

install_node() {
  local mode=$1 data_id config=/etc/rancher/k3s/config.yaml
  mkdir -p /etc/rancher/k3s /etc/default
  install -d -m 700 "$K3S_DATA_DIR/agent/images"
  install -m 644 "$IMAGES" "$K3S_DATA_DIR/agent/images/"
  install -D -m 755 "$BINARY" /usr/local/bin/k3s
  data_id=$(stat -c '%d:%i' "$K3S_DATA_DIR")
  (set -C; write_config > "$config"
   printf '%s|%s|%s|%s|%s|%s\n' "$NODE" "$IP" "$SERVICE" "$K3S_DATA_DIR" "$data_id" "$CERT_DAYS" > /etc/rancher/k3s/dockerboost-install
   printf 'CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS=%s\n' "$CERT_DAYS" > "/etc/default/$SERVICE")
  # Official systemd unit reads /etc/default before the very first start.
  env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME=/root \
    CATTLE_NEW_SIGNED_CERT_EXPIRATION_DAYS="$CERT_DAYS" INSTALL_K3S_SKIP_DOWNLOAD=true \
    INSTALL_K3S_SKIP_SELINUX_RPM=true INSTALL_K3S_BIN_DIR=/usr/local/bin \
    sh ./release/install-official.sh "$mode" || die "官方安装脚本失败，请检查 journalctl -u $SERVICE"
  verify_install
}

main() {
  local expected=$1 yes=false answer
  shift
  if [[ $# == 1 && $1 == --yes ]]; then yes=true; elif (( $# )); then die "仅支持 --yes"; fi
  load_config .
  preflight
  select_node "$expected" "$yes"
  printf 'K3s %s (%s)  %s  %s  %s\n接入 %s:6443  数据 %s  证书期望 %s 天\n' \
    "$RELEASE" "$ARCH" "$NODE" "$IP" "$ROLE" "$ENDPOINT" "$K3S_DATA_DIR" "$CERT_DAYS"
  echo "Pod $POD_CIDR  Service $SERVICE_CIDR  DNS $CLUSTER_DNS"
  echo "Traefik=$TRAEFIK ServiceLB=$SERVICELB local-storage=$LOCAL_STORAGE metrics-server=$METRICS_SERVER"
  echo "etcd 快照=$ETCD_SNAPSHOTS  间隔 $SNAPSHOT_HOURS 小时  保留 $SNAPSHOT_RETENTION 份"
  echo "Helm=$HELM_VERSION"
  if [[ $yes != true ]]; then
    read -r -p '确认安装？[y/N] ' answer || die "已取消"
    [[ $answer == y || $answer == Y ]] || die "已取消"
  fi
  if [[ $expected == auto ]]; then
    if [[ $ROLE == agent ]]; then source ./scripts/agent-install.sh; else source ./scripts/server-install.sh; fi
  fi
  install_helm
  run_role
  if [[ $yes == true ]]; then
    echo "已保留原主机名。后续可执行 sudo bash scripts/set-hostname.sh 进行修改。"
  else
    bash ./scripts/set-hostname.sh || warn "K3s 已安装，主机名设置未完成。可稍后执行 sudo bash scripts/set-hostname.sh 重试。"
  fi
}
