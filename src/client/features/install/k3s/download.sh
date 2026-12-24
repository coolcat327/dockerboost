#!/usr/bin/env bash
set -euo pipefail
umask 077
script_path=$0
[[ $script_path == /* ]] || script_path=$PWD/$script_path
work='' child=''
cleanup() {
  if [[ -n $child ]]; then kill "$child" 2>/dev/null || :; wait "$child" 2>/dev/null || :; fi
  [[ -z $work ]] || rm -rf -- "$work"
  case $script_path in */.download-k3s.sh|*/download-k3s.sh) rm -f -- "$script_path" ;; esac
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
[[ $# == 5 ]] || { echo 'Usage: bash download-k3s.sh ORIGIN ARCH K3S HELM BUILD < CONFIG_JSON' >&2; exit 1; }
origin=${1%/} arch=$2 release=$3 helm=$4 version=$5
[[ $origin == https://* || $origin == http://* ]] || exit 1
[[ $arch == amd64 || $arch == arm64 ]] || exit 1
[[ $release =~ ^v1\.[0-9]{1,3}\.[0-9]{1,3}\+k3s[0-9]{1,3}$ ]] || exit 1
[[ $helm == none || $helm =~ ^v4\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || exit 1
[[ $version =~ ^[a-zA-Z0-9_-]+$ ]] || exit 1
for cmd in curl jq tar sha256sum openssl awk grep; do command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd" >&2; exit 1; }; done
name="k3s-offline-$release-$arch"
[[ $helm == none ]] || name="$name-helm-$helm"
output="$PWD/$name.tar"
[[ ! -e $output && ! -L $output ]] || { echo "File already exists: $output" >&2; exit 1; }
work=$(mktemp -d "$(dirname -- "$script_path")/.dockerboost-install.XXXXXX")
root=$work/k3s-offline
mkdir -p "$root/scripts" "$root/templates" "$root/release"
cat > "$work/config.json"
jq -es 'select(length == 1) | .[0] | select(type == "object" and
  (keys == ["cluster.conf", "nodes.conf"]) and all(.[]; type == "string"))' "$work/config.json" > "$work/validated.json"
files=(README.md install.sh uninstall.sh package.sh scripts/common.sh scripts/server-install.sh scripts/agent-install.sh scripts/nodes.sh scripts/set-hostname.sh templates/cluster.conf.example templates/nodes.conf.example)
fetch() {
  curl --retry 3 "$@" &
  child=$!
  wait "$child"
  child=''
}
fetch -fsSL -o "$work/toolkit.json" "$origin/assets/$version/k3s-toolkit.json"
for file in "${files[@]}"; do
  jq -ejr --arg file "$file" '.[$file] | select(type == "string" and length > 0)' "$work/toolkit.json" > "$root/$file"
done
jq -ejr '."cluster.conf"' "$work/validated.json" > "$work/cluster.conf"
jq -ejr '."nodes.conf"' "$work/validated.json" > "$work/nodes.conf"
awk '/^[ \t]*#/ { print; next } { exit }' "$root/templates/nodes.conf.example" > "$root/nodes.conf"
awk '!/^[[:space:]]*(#|$)/' "$work/nodes.conf" >> "$root/nodes.conf"
grep -qx 'K3S_TOKEN=' "$work/cluster.conf" && ! grep -q '^K3S_TOKEN=.' "$work/cluster.conf" || { echo 'K3S_TOKEN must be empty' >&2; exit 1; }
token=$(openssl rand -hex 32)
while IFS= read -r line || [[ -n $line ]]; do
  if [[ $line == K3S_TOKEN= ]]; then printf 'K3S_TOKEN=%s\n' "$token"; else printf '%s\n' "$line"; fi
done < "$work/cluster.conf" > "$root/cluster.conf"
chmod 600 "$root/cluster.conf"
unset token
cd "$root"
source ./scripts/common.sh
load_config .
[[ $HELM_VERSION == "$helm" ]] || die 'Helm version does not match configuration'
# Restore template comments using the validated configuration values.
while IFS= read -r line || [[ -n $line ]]; do
  if [[ $line =~ ^([A-Z_0-9]+)= ]]; then
    key=${BASH_REMATCH[1]}
    printf '%s=%s\n' "$key" "${!key}"
  else
    printf '%s\n' "$line"
  fi
done < templates/cluster.conf.example > "$work/cluster-rendered.conf"
mv "$work/cluster-rendered.conf" cluster.conf
printf '%s %s\n' "$release" "$arch" > release/VERSION
files+=(release/VERSION)
binary=k3s
[[ $arch == amd64 ]] || binary=k3s-arm64
images=k3s-airgap-images-$arch.tar.zst
sums=sha256sum-$arch.txt
asset() {
  local endpoint=$1 selected=$2 kind=$3 file=$4
  printf 'Downloading: %s\n' "$file"
  local dest="release/$file" part="release/$file.part"
  local attempt=0 delay=1 allow_resume=1 curl_status=0 segments=0 before_bytes=0 after_bytes=0
  while :; do
    before_bytes=0
    if [[ -f $part ]]; then
      before_bytes=$(wc -c < "$part" 2>/dev/null | tr -d '[:space:]')
      [[ $before_bytes =~ ^[0-9]+$ ]] || before_bytes=0
    fi
    local flags=(-fsSL)
    [[ ! -t 2 ]] || flags=(-fSL --progress-bar)
    flags+=(--connect-timeout 30 --speed-limit 1024 --speed-time 30)
    if [[ $allow_resume -eq 1 && $before_bytes -gt 0 ]]; then
      flags+=(-C -)
    else
      rm -f -- "$part"
      before_bytes=0
    fi
    curl_status=0
    curl "${flags[@]}" --get --data-urlencode "arch=$arch" --data-urlencode "release=$selected" --data-urlencode "kind=$kind" --data-urlencode "version=$version" -o "$part" "$origin/api/install/k3s/$endpoint" &
    child=$!
    wait "$child" || curl_status=$?
    child=''
    if [[ $curl_status -eq 0 && -f $part ]]; then
      mv -- "$part" "$dest"
      break
    fi
    if [[ $curl_status -eq 33 ]]; then
      allow_resume=0
      rm -f -- "$part"
    fi
    after_bytes=0
    if [[ -f $part ]]; then
      after_bytes=$(wc -c < "$part" 2>/dev/null | tr -d '[:space:]')
      [[ $after_bytes =~ ^[0-9]+$ ]] || after_bytes=0
    fi
    if [[ $allow_resume -eq 1 && $((after_bytes - before_bytes)) -ge 65536 && $segments -lt 200 ]]; then
      segments=$((segments + 1))
      attempt=0 delay=1
      printf 'Resuming %s from %s bytes\n' "$file" "$after_bytes" >&2
      sleep 1 &
      child=$!
      wait "$child"
      child=''
      continue
    fi
    if [[ $attempt -ge 5 ]]; then
      rm -f -- "$part"
      return "$curl_status"
    fi
    attempt=$((attempt + 1))
    printf 'Retrying %s (%s/5) in %ss\n' "$file" "$attempt" "$delay" >&2
    sleep "$delay" &
    child=$!
    wait "$child"
    child=''
    if [[ $delay -lt 8 ]]; then delay=$((delay * 2)); fi
  done
  files+=("$dest")
  printf 'Downloaded: %s\n' "$file"
}
asset asset "$release" checksums "$sums"
asset asset "$release" installer install-official.sh
asset asset "$release" binary "$binary"
asset asset "$release" images "$images"
if [[ $helm != none ]]; then
  printf '%s\n' "$helm" > release/HELM_VERSION
  files+=(release/HELM_VERSION)
  helm_file=helm-$helm-linux-$arch.tar.gz
  asset helm/asset "$helm" checksums "$helm_file.sha256sum"
  asset helm/asset "$helm" archive "$helm_file"
fi
stamp=$(date '+%Y-%m-%dT%H:%M:%S%z %Z')
packed_at=${stamp% *}
cat > dist-info.txt <<INFO
package=k3s-offline
source=terminal
packed_at=${packed_at%??}:${packed_at#"${packed_at%??}"}
timezone=${stamp##* }
release=$release
arch=$arch
helm=$helm
nodes=${#NAMES[@]}
servers=$SERVERS
agents=$((${#NAMES[@]}-SERVERS))
INFO
printf 'Creating bundle and verifying checksums…\n'
sha256sum -- "${files[@]}" dist-info.txt > SHA256SUMS
for file in "$binary" "$images"; do
  expected=$(awk -v f="$file" '$2==f {print $1}' "release/$sums")
  actual=$(awk -v f="release/$file" '$2==f {print $1}' SHA256SUMS)
  [[ -n $expected && $actual == "$expected" ]] || die "官方 SHA-256 不匹配：$file"
done
if [[ $helm != none ]]; then
  HELM_ARCHIVE=release/$helm_file
  actual=$(awk -v f="$HELM_ARCHIVE" '$2==f {print $1}' SHA256SUMS)
  [[ $actual == "$(helm_checksum)" ]] || die "Helm 官方 SHA-256 不匹配：$helm_file"
fi
bundle_layout
tar -cf "$work/$name.tar" -C "$work" k3s-offline
ln "$work/$name.tar" "$output"
echo "Saved: $output"
