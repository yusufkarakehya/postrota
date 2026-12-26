#!/bin/sh
# Boş veri dizininde bir kez çalışır: kısıtlı uygulama rolünü ve test veritabanlarını açar.
set -eu
psql -v ON_ERROR_STOP=1 -v app_password="$POSTGRES_APP_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE postrota_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'app_password';
SQL
if [ "${CREATE_TEST_DB:-false}" = "true" ]; then
  createdb --username "$POSTGRES_USER" postrota_test
  createdb --username "$POSTGRES_USER" postrota_worker_test
  createdb --username "$POSTGRES_USER" postrota_shadow
fi
