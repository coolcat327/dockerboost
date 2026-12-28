import { shellQuote } from '../../common/shell-quote.js';

const defaultPath = '/etc/docker/daemon.json';
const validate = `
  if length != 1 or (.[0]|type) != "object" then error("Invalid daemon.json") else .[0] end
  | ."registry-mirrors" as $list
  | if $list == null or ($list|type == "array" and all(.[]; type == "string"))
    then . else error("Invalid registry-mirrors") end`;

// Run in a fresh shell so a failed step cannot exit the user's shell or continue to the rename.
function changeConfig(path, prepare, origin = '') {
  return `/bin/sh -eu -s -- ${shellQuote(path)} ${shellQuote(origin)} <<'DOCKERBOOST'
config=$1 backup="$1.bak" work="$1.tmp"
fail() { echo "$1" >&2; exit 1; }
command -v jq >/dev/null || fail "jq is required"
[ -f "$config" ] && [ ! -L "$config" ] || fail "Missing or unsafe daemon.json"
[ ! -L "$backup" ] && { [ ! -e "$backup" ] || [ -f "$backup" ]; } || fail "Unsafe backup path"
mkdir -m 700 "$work" || fail "daemon.json.tmp already exists or cannot be created"
trap 'rm -f "$work/next" "$work/previous" "$work/backup"; rmdir "$work"' EXIT
cp -p "$config" "$work/previous"
${prepare}
mv -f "$work/next" "$config"
systemctl restart docker && exit 0
mv -f "$work/previous" "$config" || { trap - EXIT; fail "Rollback failed. See $work/previous"; }
systemctl restart docker || fail "Config restored, but Docker failed to restart"
fail "Restart failed. Previous config restored and Docker restarted"
DOCKERBOOST`;
}

export const createSetupCommand = (origin, path = defaultPath) => changeConfig(path, `cp -p "$work/previous" "$work/next"
jq -s --arg mirror "$2" '${validate}
  | select(all($list[]?; rtrimstr("/") != $mirror))
  | ."registry-mirrors" += [$mirror]' "$work/previous" > "$work/next" || exit 1
[ -s "$work/next" ] || { echo "Mirror already configured"; exit 0; }
cp -p "$work/previous" "$work/backup"
mv -f "$work/backup" "$backup"`, origin);

export const createRestoreCommand = (path = defaultPath) => changeConfig(path, `[ -f "$backup" ] || fail "No backup found"
cp -p "$backup" "$work/next"
jq -se '${validate}' "$work/next" >/dev/null || exit 1
cmp -s "$work/previous" "$work/next" && exit 0`);
