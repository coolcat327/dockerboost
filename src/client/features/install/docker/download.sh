#!/bin/sh
set -eu
script_path=$0
case "$script_path" in /*) ;; *) script_path="$PWD/$script_path";; esac
work='' child=''
cleanup() {
  if [ -n "$child" ]; then kill "$child" 2>/dev/null || :; wait "$child" 2>/dev/null || :; fi
  [ -z "$work" ] || rm -rf -- "$work"
  case "$script_path" in */.download-docker.sh|*/download-docker.sh) rm -f -- "$script_path" ;; esac
}
trap cleanup 0
trap 'exit 130' INT
trap 'exit 143' HUP TERM
[ "$#" -eq 5 ] || [ "$#" -eq 6 ] || { echo 'Usage: sh download-docker.sh ORIGIN ARCH DOCKER COMPOSE VERSION [DAEMON_JSON]' >&2; exit 1; }
origin=${1%/} arch=$2 docker=$3 compose=$4 version=$5
case "$origin" in https://*|http://*) ;; *) echo 'Invalid origin' >&2; exit 1;; esac
case "$arch" in x86_64|aarch64|armhf|ppc64le|s390x) ;; *) echo 'Invalid architecture' >&2; exit 1;; esac
for value in "$docker" "$compose"; do
  case "$value" in *[!0-9.]*) echo 'Invalid version' >&2; exit 1 ;; esac
  printf '%s\n' "$value" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo 'Invalid version' >&2; exit 1; }
done
for cmd in curl jq tar sha256sum; do command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd" >&2; exit 1; }; done
name="docker-offline-$arch-docker-$docker-compose-$compose"
output="$PWD/$name.tar"
[ ! -e "$output" ] || { echo "File already exists: $output" >&2; exit 1; }
script_dir=$(dirname -- "$script_path")
work=$(mktemp -d "$script_dir/.dockerboost-install.XXXXXX")
case "$version" in ''|*[!a-zA-Z0-9_-]*) exit 1 ;; esac
mkdir -p "$work/$name/scripts"
curl -fsSL -o "$work/toolkit.json" "$origin/assets/$version/docker-toolkit.json"
for file in readme.md docker.service install_docker.sh uninstall_docker.sh scripts/common.sh; do
  jq -ejr --arg file "$file" '.[$file] | select(type == "string" and length > 0)' "$work/toolkit.json" > "$work/$name/$file"
done
if [ "$#" -eq 6 ]; then
  printf '%s\n' "$6" | jq -es 'select(length == 1) | .[0] | select(type == "object")' > "$work/$name/daemon.json"
else
  jq -ejr '.["daemon.json"] | select(type == "string")' "$work/toolkit.json" > "$work/$name/daemon.json"
fi
stamp=$(date '+%Y-%m-%dT%H:%M:%S%z %Z')
packed_at=${stamp% *}
cat > "$work/$name/dist-info.txt" <<EOF
package=docker-offline
source=terminal
packed_at=${packed_at%??}:${packed_at#"${packed_at%??}"}
timezone=${stamp##* }
arch=$arch
docker_version=$docker
compose_version=$compose
EOF
download_asset() {
  file=$1 kind=$2
  dest="$work/$name/$file"
  part="$dest.part"
  attempt=0 delay=1 allow_resume=1 segments=0
  while :; do
    before_bytes=0
    if [ -f "$part" ]; then
      before_bytes=$(wc -c < "$part" 2>/dev/null | tr -d '[:space:]')
      case "$before_bytes" in ''|*[!0-9]*) before_bytes=0;; esac
    fi
    if [ -t 2 ]; then set -- -fSL --progress-bar; else set -- -fsSL; fi
    set -- "$@" --connect-timeout 30 --speed-limit 1024 --speed-time 30
    if [ "$allow_resume" -eq 1 ] && [ "$before_bytes" -gt 0 ]; then
      set -- "$@" -C -
    else
      rm -f -- "$part"
      before_bytes=0
    fi
    curl_status=0
    curl "$@" --get --data-urlencode "arch=$arch" --data-urlencode "docker=$docker" --data-urlencode "compose=$compose" --data-urlencode "version=$version" --data-urlencode "kind=$kind" -o "$part" "$origin/api/install/asset" &
    child=$!
    wait "$child" || curl_status=$?
    child=''
    if [ "$curl_status" -eq 0 ] && [ -f "$part" ]; then
      mv -- "$part" "$dest"
      return 0
    fi
    if [ "$curl_status" -eq 33 ]; then
      allow_resume=0
      rm -f -- "$part"
    fi
    after_bytes=0
    if [ -f "$part" ]; then
      after_bytes=$(wc -c < "$part" 2>/dev/null | tr -d '[:space:]')
      case "$after_bytes" in ''|*[!0-9]*) after_bytes=0;; esac
    fi
    if [ "$allow_resume" -eq 1 ] && [ "$((after_bytes - before_bytes))" -ge 65536 ] && [ "$segments" -lt 200 ]; then
      segments=$((segments + 1))
      attempt=0 delay=1
      printf 'Resuming %s from %s bytes\n' "$file" "$after_bytes" >&2
      sleep 1 &
      child=$!
      wait "$child"
      child=''
      continue
    fi
    if [ "$attempt" -ge 5 ]; then
      rm -f -- "$part"
      return "$curl_status"
    fi
    attempt=$((attempt + 1))
    printf 'Retrying %s (%s/5) in %ss\n' "$file" "$attempt" "$delay" >&2
    sleep "$delay" &
    child=$!
    wait "$child"
    child=''
    if [ "$delay" -lt 8 ]; then delay=$((delay * 2)); fi
  done
}
for kind in docker compose; do
  if [ "$kind" = docker ]; then file="docker-$docker.tgz"; else file=docker-compose; fi
  printf 'Downloading: %s\n' "$file"
  download_asset "$file" "$kind"
  printf 'Downloaded: %s\n' "$file"
done
cd "$work/$name"
chmod +x docker-compose install_docker.sh uninstall_docker.sh
printf 'Creating bundle and checksums…\n'
sha256sum "docker-$docker.tgz" docker-compose readme.md dist-info.txt docker.service scripts/common.sh install_docker.sh uninstall_docker.sh > SHA256SUMS
tar -cf "$work/$name.tar" -C "$work" "$name"
ln "$work/$name.tar" "$output"
echo "Saved: $output"
