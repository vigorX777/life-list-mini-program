#!/bin/sh
set -eu

backup_root="${BACKUP_ROOT:-/opt/life-list/backups}"
compose_root="${COMPOSE_ROOT:-/opt/life-list}"
free_kb="$(df -Pk "$compose_root" | awk 'NR==2 {print $4}')"

if [ "$free_kb" -lt 10485760 ]; then
  echo "backup-stopped: free disk is below 10 GiB" >&2
  exit 2
fi

mkdir -p "$backup_root/daily" "$backup_root/weekly"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
daily="$backup_root/daily/life-list-$stamp.sql.gz"
cd "$compose_root"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip -9 > "$daily"

find "$backup_root/daily" -type f -name 'life-list-*.sql.gz' -print | sort -r | awk 'NR>7' | xargs -r rm -f

if [ "$(date -u +%u)" = "7" ]; then
  cp "$daily" "$backup_root/weekly/"
  find "$backup_root/weekly" -type f -name 'life-list-*.sql.gz' -print | sort -r | awk 'NR>4' | xargs -r rm -f
fi

echo "$daily"
