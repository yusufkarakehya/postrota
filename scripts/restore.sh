#!/bin/sh
# Yedeği yeni bir veritabanına açar, sonra onu eskisinin yerine koyar.
# Eski veritabanı silinmez, adı değişir. Örnek: ./scripts/restore.sh backups/postrota-....dump
set -eu
file="$(realpath "${1:?Yedek dosyasını yaz}")"
[ -s "$file" ] || { echo "Yedek boş: $file" >&2; exit 1; }
cd "$(dirname "$0")/.."
export COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
stamp="$(date -u +%Y%m%d%H%M%S)"
run() { docker compose exec -T postgres "$@"; }

run createdb -U postrota "postrota_restore_$stamp"
if ! run pg_restore -U postrota -d "postrota_restore_$stamp" --exit-on-error --single-transaction <"$file"; then
  run dropdb -U postrota "postrota_restore_$stamp"
  echo 'Yedek açılamadı. Çalışan veritabanına dokunulmadı.' >&2
  exit 1
fi
docker compose stop web api worker
run psql -v ON_ERROR_STOP=1 -U postrota -d postgres <<SQL
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'postrota';
BEGIN;
ALTER DATABASE postrota RENAME TO postrota_before_$stamp;
ALTER DATABASE postrota_restore_$stamp RENAME TO postrota;
COMMIT;
SQL
# migrate, eski bir yedeği güncel şemaya taşır.
docker compose up -d
echo "Tamam. Eski veritabanı postrota_before_$stamp adıyla duruyor."
