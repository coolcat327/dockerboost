import { shellQuote } from '../../common/shell-quote.js';

const defaultPath = '/etc/docker/daemon.json';
const validate = `
    if length != 1 or (.[0] | type) != "object" then error("Expected one daemon.json object") else .[0] end
    | (."registry-mirrors" | if . == null then [] else . end) as $current
    | if ($current | type) != "array" or any($current[]; type != "string")
      then error("Expected registry-mirrors to be a string array") else . end`;

// Keep the previous file beside the candidate until Docker accepts the change.
function changeConfig(path, prepare) {
  return `(
  config=${shellQuote(path)}
  backup="$config.bak"
  work="$config.tmp"
  fail() { echo "$1" >&2; exit 1; }
  command -v jq >/dev/null 2>&1 || fail "jq is required"
  [ -f "$config" ] && [ ! -L "$config" ] || fail "Missing or unsafe daemon.json"
  [ ! -L "$backup" ] && { [ ! -e "$backup" ] || [ -f "$backup" ]; } || fail "Unsafe backup path"
  mkdir -m 700 "$work" || fail "daemon.json.tmp already exists or cannot be created"
  trap 'rm -f "$work/next" "$work/previous" "$work/backup"; rmdir "$work"' EXIT
  cp -p "$config" "$work/previous" || exit 1
  ${prepare}
  mv -f "$work/next" "$config" || exit 1
  if ! systemctl restart docker; then
    if ! mv -f "$work/previous" "$config"; then
      trap - EXIT
      fail "Rollback failed. Previous config saved in $work/previous"
    fi
    systemctl restart docker || fail "Previous config restored, but Docker still failed to restart"
    fail "Restart failed. Previous config restored and Docker restarted"
  fi
)`;
}

export const createSetupCommand = (origin, path = defaultPath) => changeConfig(path, `cp -p "$work/previous" "$work/next" || exit 1
  jq -s --arg mirror ${shellQuote(origin)} '${validate}
    | ([$current[] | select(rtrimstr("/") != $mirror)] + [$mirror]) as $updated
    | select($current != $updated)
    | ."registry-mirrors" = $updated
  ' "$work/previous" > "$work/next" || exit 1
  [ -s "$work/next" ] || { echo "Mirror already configured"; exit 0; }
  cp -p "$work/previous" "$work/backup" && mv -f "$work/backup" "$backup" || exit 1`);

export const createRestoreCommand = (path = defaultPath) => changeConfig(path, `[ -f "$backup" ] || fail "No backup found"
  cp -p "$backup" "$work/next" || exit 1
  jq -se '${validate}' "$work/next" >/dev/null || exit 1
  if cmp -s "$work/previous" "$work/next"; then echo "Backup already restored"; exit 0; fi`);
