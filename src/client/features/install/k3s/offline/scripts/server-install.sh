#!/usr/bin/env bash
write_config() {
  write_node
  printf 'tls-san:\n  - "%s"\n' "$ENDPOINT"
  printf 'cluster-cidr: "%s"\nservice-cidr: "%s"\ncluster-dns: "%s"\n' "$POD_CIDR" "$SERVICE_CIDR" "$CLUSTER_DNS"
  local disabled=()
  [[ $TRAEFIK == true ]] || disabled+=(traefik)
  [[ $SERVICELB == true ]] || disabled+=(servicelb)
  [[ $LOCAL_STORAGE == true ]] || disabled+=(local-storage)
  [[ $METRICS_SERVER == true ]] || disabled+=(metrics-server)
  if (( ${#disabled[@]} )); then
    echo 'disable:'
    printf '  - %s\n' "${disabled[@]}"
  fi
  if [[ $ETCD_SNAPSHOTS == true ]]; then
    local hour="*/$SNAPSHOT_HOURS"
    [[ $SNAPSHOT_HOURS != 24 ]] || hour=0
    printf 'etcd-snapshot-schedule-cron: "0 %s * * *"\netcd-snapshot-retention: %s\n' "$hour" "$SNAPSHOT_RETENTION"
  else
    echo 'etcd-disable-snapshots: true'
  fi
}
run_role() { install_node server; }

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set -e
  cd -- "$(dirname -- "$0")/.."
  source ./scripts/common.sh
  main k3s "$@"
fi
