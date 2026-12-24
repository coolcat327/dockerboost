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
# Use the same file list as the browser, accepting only flat kit and scripts/ names.
kit_files=$(jq -er 'keys[] | select(. != "daemon.json") |
  if test("^(scripts/)?[a-z][a-z0-9_]*[.](md|service|sh)$") then . else error("Invalid toolkit path") end' "$work/toolkit.json")
for file in $kit_files; do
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
for kind in docker compose; do
  if [ "$kind" = docker ]; then file="docker-$docker.tgz"; else file=docker-compose; fi
  printf 'Downloading: %s\n' "$file"
  if [ -t 2 ]; then set -- -fSL --progress-bar; else set -- -fsSL; fi
  curl "$@" --retry 3 --get --data-urlencode "arch=$arch" --data-urlencode "docker=$docker" --data-urlencode "compose=$compose" --data-urlencode "version=$version" --data-urlencode "kind=$kind" -o "$work/$name/$file" "$origin/api/install/asset" &
  child=$!
  wait "$child"
  child=''
  printf 'Downloaded: %s\n' "$file"
done
cd "$work/$name"
chmod +x docker-compose *_docker.sh
printf 'Creating bundle and checksums…\n'
sha256sum "docker-$docker.tgz" docker-compose dist-info.txt $kit_files > SHA256SUMS
tar -cf "$work/$name.tar" -C "$work" "$name"
ln "$work/$name.tar" "$output"
echo "Saved: $output"
