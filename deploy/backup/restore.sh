#!/bin/sh
# Restores a backup taken by backup.sh. Run on the VPS from the deploy/ directory:
#   docker compose stop api worker keycloak
#   docker compose run --rm --entrypoint /bin/sh backup /scripts/restore.sh 20261201-190000
#   docker compose start keycloak api worker
# The target databases are dropped and recreated: everything written after the backup is lost.
set -eu
: "${PGHOST:=postgres}"
: "${PGUSER:=postgres}"
: "${BACKUP_DIR:=/backups}"
export PGHOST PGUSER

stamp="${1:-}"
if [ -z "$stamp" ]; then
  echo "usage: restore.sh <backup-folder>   (available:)"
  ls -1 "$BACKUP_DIR"
  exit 2
fi
dir="$BACKUP_DIR/$stamp"
[ -d "$dir" ] || { echo "no backup $dir"; exit 2; }
(cd "$dir" && sha256sum -c SHA256SUMS) || { echo "checksum mismatch, aborting"; exit 1; }

restore_db() { # db owner
  echo "[restore] $1"
  psql -d postgres -v ON_ERROR_STOP=1 -q <<EOSQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$1' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS "$1";
CREATE DATABASE "$1" OWNER "$2";
EOSQL
  pg_restore -d "$1" --no-owner --role="$2" --exit-on-error "$dir/$1.dump"
}

restore_db crm crm_app
restore_db keycloak keycloak
echo "[restore] done from $stamp"
