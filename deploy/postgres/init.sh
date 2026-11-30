#!/bin/sh
# Runs once, on an empty data directory.
# The CRM connects as a non-superuser (crm_app) so that Row-Level Security applies.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v crm_pw="$CRM_DB_PASSWORD" -v kc_pw="$KEYCLOAK_DB_PASSWORD" <<'EOSQL'
CREATE ROLE crm_app LOGIN PASSWORD :'crm_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE crm OWNER crm_app;
CREATE ROLE keycloak LOGIN PASSWORD :'kc_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE keycloak OWNER keycloak;
EOSQL
