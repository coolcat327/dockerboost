#!/usr/bin/env bash
# Parse once with awk, keeping decimal numbering and IP arithmetic independent of Bash octal syntax.
expand_nodes() {
  awk -F'|' -v pod="$POD_CIDR" -v svc="$SERVICE_CIDR" '
    function fail(message) {
      print "nodes.conf " NR ": " message > "/dev/stderr"
      failed=1
      exit 1
    }
    function number(ip,   a,i,v) {
      if (split(ip,a,"[.]") != 4) fail("无效 IPv4 " ip)
      for (i=1;i<=4;i++) {
        if (a[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || a[i]+0 > 255) fail("无效 IPv4 " ip)
        v=v*256+a[i]
      }
      return v
    }
    function address(v) {
      return sprintf("%d.%d.%d.%d",int(v/16777216),int(v/65536)%256,int(v/256)%256,v%256)
    }
    BEGIN {
      split(pod,p,"/"); split(svc,s,"/")
      p0=number(p[1]); p1=p0+2^(32-p[2])
      s0=number(s[1]); s1=s0+2^(32-s[2])
    }
    { sub(/\r$/, "") }
    /^[[:space:]]*(#|$)/ { next }
    {
      if (NF!=3 || $3 !~ /^(server-init|server|agent)$/) fail("名称、地址或角色格式错误")
      if ($3=="server-init" && (++init>1 || $2 ~ /[,-]/)) fail("仅允许一个 server-init 和单个 IP")
      pattern=$1
      width=0
      if (match(pattern, /[{][0-9]+[}]/)) {
        width=RLENGTH-2
        serial=substr(pattern,RSTART+1,width)+0
        if (width>9 || serial<1) fail("起始编号需为 1 至 9 位正整数")
        prefix=substr(pattern,1,RSTART-1)
        suffix=substr(pattern,RSTART+RLENGTH)
      } else if ($2 ~ /[,-]/) fail("多个地址需要编号模板，如 {001}")
      if (!$2 || $2 ~ /(^,|,,|,$)/) fail("地址为空")
      parts=split($2,items,",")
      for (j=1;j<=parts;j++) {
        n=split(items[j],bounds,"-")
        if (n<1 || n>2 || items[j] ~ /-$/) fail("无效 IP 段")
        first=last=number(bounds[1])
        if (n==2) {
          if (bounds[2] ~ /^[0-9]+$/) {
            sub(/[0-9]+$/,bounds[2],bounds[1])
            last=number(bounds[1])
          } else last=number(bounds[2])
        }
        if (last<first) fail("IP 段起止顺序错误")
        if (total+last-first+1>65536) fail("节点清单最多支持 65536 个地址")
        for (v=first;v<=last;v++) {
          name=width ? prefix sprintf("%0*d",width,serial++) suffix : pattern
          ip=address(v)
          if (length(name)>63 || name !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) fail("无效节点名 " name)
          if (names[name]++ || ips[ip]++) fail("重复的名称或 IP " name " " ip)
          if ((v>=p0 && v<p1) || (v>=s0 && v<s1)) fail("节点地址与集群网段冲突 " ip)
          print name "|" ip "|" $3
          total++
        }
      }
    }
    END { if (!failed && !init) fail("缺少 server-init") }
  ' "$1"
}

load_nodes() {
  local file=$1 expanded name ip role
  [[ -s $file ]] || die "缺少 $file"
  expanded=$(expand_nodes "$file") || die "节点清单校验失败"
  NAMES=(); IPS=(); ROLES=(); SERVERS=0
  while IFS='|' read -r name ip role; do
    [[ $role != server-init ]] || ENDPOINT=${K3S_ENDPOINT:-$ip}
    [[ $role == agent ]] || SERVERS=$((SERVERS+1))
    NAMES+=("$name"); IPS+=("$ip"); ROLES+=("$role")
  done <<< "$expanded"
  (( SERVERS >= 3 && SERVERS % 2 == 1 )) || warn "高可用建议使用至少 3 个且为奇数个 Server"
}

node_summary() {
  echo "共 ${#NAMES[@]} 个节点 · Server $SERVERS · Agent $((${#NAMES[@]}-SERVERS))"
}

local_addresses() {
  addresses=$(ip -o -4 addr show | awk '{split($4,a,"/"); print a[1]}') || die "无法读取本机地址"
  echo "本机 IPv4：${addresses//$'\n'/ }"
}

is_local() {
  [[ $'\n'$addresses$'\n' == *$'\n'"$1"$'\n'* ]]
}

list_nodes() {
  local filter=$1 i marker term=${2:-}
  matches=0; match=''
  for i in "${!NAMES[@]}"; do
    marker=''
    if is_local "${IPS[i]}"; then
      match=$((i+1)); matches=$((matches+1)); marker='*'
    fi
    if [[ $filter == local ]]; then
      [[ -n $marker ]] || continue
    elif [[ $filter == search && "${NAMES[i]} ${IPS[i]}" != *"$term"* ]]; then
      continue
    fi
    printf '%2d %s %-20s %-15s %s\n' "$((i+1))" "$marker" "${NAMES[i]}" "${IPS[i]}" "${ROLES[i]}"
  done
  (( matches == 1 )) || match=''
}

select_node() {
  local expected=$1 yes=$2 addresses i match matches choice='' search
  node_summary
  local_addresses
  if (( ${#NAMES[@]} > 20 )); then list_nodes local; else list_nodes all; fi
  if [[ $yes == true ]]; then
    [[ -n $match ]] || die "--yes 要求唯一匹配，本机匹配了 $matches 个节点"
  else
    while true; do
      read -r -p "选择本机编号${match:+ [默认 $match]}，L 全部 / S 搜索 / Q 退出：" choice || die "未选择节点"
      case $choice in
        l|L) list_nodes all ;;
        s|S) read -r -p "名称或 IP：" search || die "已取消"; list_nodes search "$search" ;;
        q|Q) die "已取消" ;;
        *) break ;;
      esac
    done
  fi
  choice=${choice:-$match}
  [[ $choice =~ ^[1-9][0-9]{0,5}$ ]] && (( choice <= ${#NAMES[@]} )) || die "无效节点编号"
  i=$((choice-1))
  NODE=${NAMES[i]}; IP=${IPS[i]}; ROLE=${ROLES[i]}
  is_local "$IP" || die "$IP 不属于本机"
  SERVICE=k3s
  [[ $ROLE != agent ]] || SERVICE=k3s-agent
  [[ $expected == auto || $expected == "$SERVICE" ]] || die "节点角色与安装入口不匹配"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set -e
  cd -- "$(dirname -- "$0")/.."
  source ./scripts/common.sh
  load_config .
  addresses=''
  case ${1:-summary} in
    check) echo "节点清单校验通过" ;;
    list) list_nodes all ;;
    summary) node_summary ;;
    detect) local_addresses; list_nodes local; [[ -n $match ]] || die "本机匹配了 $matches 个节点" ;;
    expand) for i in "${!NAMES[@]}"; do printf '%s|%s|%s\n' "${NAMES[i]}" "${IPS[i]}" "${ROLES[i]}"; done ;;
    *) die "用法：bash scripts/nodes.sh check|list|summary|detect|expand" ;;
  esac
fi
