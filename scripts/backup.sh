#!/bin/sh
# Veritabanını sıkıştırılmış tek dosyaya yedekler. Örnek: ./scripts/backup.sh
# Ayarlar: BACKUP_DIR (backups), KEEP_DAYS (14), COMPOSE_FILE (docker-compose.prod.yml)
# ENCRYPTION_KEYS yedeğin içinde yoktur; onu ayrı sakla, yoksa sağlayıcı şifreleri açılamaz.
set -eu
cd "$(dirname "$0")/.."
export COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
dir="${BACKUP_DIR:-backups}"
umask 077
mkdir -p "$dir"
file="$dir/postrota-$(date -u +%Y%m%dT%H%M%SZ).dump"
trap 'rm -f "$file.partial"' EXIT
docker compose exec -T postgres pg_dump -U postrota -d postrota -Fc >"$file.partial"
# Okunamayan bir yedek yedek değildir.
docker compose exec -T postgres pg_restore --list <"$file.partial" >/dev/null
mv "$file.partial" "$file"
find "$dir" -name 'postrota-*.dump' -mtime +"${KEEP_DAYS:-14}" -delete
echo "$file"
