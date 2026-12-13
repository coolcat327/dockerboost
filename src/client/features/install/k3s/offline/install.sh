#!/usr/bin/env bash
set -e
cd -- "$(dirname -- "$0")"
source ./scripts/common.sh
main auto "$@"
