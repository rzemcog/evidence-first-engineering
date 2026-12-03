#!/bin/sh
set -eu
psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=app_password="$EFER_DB_PASSWORD" <<'SQL'
CREATE ROLE efer_app LOGIN PASSWORD :'app_password';
SQL
psql --set=ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --file=/schema.sql
