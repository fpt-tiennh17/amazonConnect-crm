#!/bin/sh
# Nightly logical backups of the CRM and Keycloak databases.
#   /backups/<YYYYmmdd-HHMMSS>/{crm,keycloak}.dump  (pg_dump custom format, compressed)
# Old backups are pruned after BACKUP_RETENTION_DAYS. Each run is recorded in the CRM's
# system_components table ("backup"), shown on the System page.
# Copy /backups off the VPS (rclone/rsync/S3) - a backup on the same disk is not a backup.
set -eu

: "${PGHOST:=postgres}"
: "${PGUSER:=postgres}"
: "${BACKUP_HOUR:=2}"
: "${BACKUP_RETENTION_DAYS:=14}"
: "${BACKUP_DIR:=/backups}"
export PGHOST PGUSER

report() { # ok detail-json
  psql -d crm -v ON_ERROR_STOP=1 -q -c "insert into system_components (component, ok, detail, updated_at)
    values ('backup', $1, '$2'::jsonb, now())
    on conflict (component) do update set ok = excluded.ok, detail = excluded.detail, updated_at = now()" \
    >/dev/null 2>&1 || echo "[backup] could not record status"
}

run_backup() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  dir="$BACKUP_DIR/$stamp"
  mkdir -p "$dir"
  started=$(date -u +%s)
  for db in crm keycloak; do
    if ! pg_dump -d "$db" -Fc -Z 6 -f "$dir/$db.dump.partial"; then
      rm -rf "$dir"
      report false "{\"intervalSec\": 86400, \"lastError\": \"pg_dump $db failed\", \"lastAttemptAt\": \"$(date -u +%FT%TZ)\"}"
      echo "[backup] pg_dump $db failed"
      return 1
    fi
    mv "$dir/$db.dump.partial" "$dir/$db.dump"
  done
  (cd "$dir" && sha256sum ./*.dump > SHA256SUMS)
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime "+$BACKUP_RETENTION_DAYS" -exec rm -rf {} +
  size=$(( $(du -sk "$dir" | cut -f1) * 1024 ))
  count=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d | wc -l)
  took=$(( $(date -u +%s) - started ))
  report true "{\"intervalSec\": 86400, \"lastBackup\": \"$stamp\", \"lastBackupAt\": \"$(date -u +%FT%TZ)\", \"sizeBytes\": $size, \"kept\": $count, \"retentionDays\": $BACKUP_RETENTION_DAYS, \"durationSec\": $took}"
  echo "[backup] $stamp done ($size bytes, $took s)"
}

if [ "${1:-}" = "now" ]; then
  run_backup
  exit $?
fi

echo "[backup] daily at ${BACKUP_HOUR}:00 UTC, keeping ${BACKUP_RETENTION_DAYS} days in $BACKUP_DIR"
until pg_isready -q; do sleep 5; done
# No backup yet (fresh install or first start of this service): take one now.
if [ -z "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | head -1)" ]; then
  run_backup || true
fi
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%F) ${BACKUP_HOUR}:00:00" +%s)
  [ "$next" -le "$now" ] && next=$(( next + 86400 ))
  sleep $(( next - now ))
  run_backup || true
done
