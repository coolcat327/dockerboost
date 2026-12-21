#!/usr/bin/env bash
write_config() { write_node; }
run_role() { install_node agent; }

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set -e
  cd -- "$(dirname -- "$0")/.."
  source ./scripts/common.sh
  main k3s-agent "$@"
fi
