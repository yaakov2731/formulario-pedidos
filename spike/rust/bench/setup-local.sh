#!/usr/bin/env bash
# Crea una base local con el esquema real (supabase/migrations) y datos sintéticos. Requiere un Postgres 16 ya corriendo.
# Uso: PGHOST=... PGPORT=... PGUSER=postgres ./setup-local.sh <base> <dias_de_historia>
set -e; DB=${1:-pedidos}; DIAS=${2:-365}; cd "$(dirname "$0")"; R=../../..
createdb $DB; psql -q $DB -f stubs-supabase.sql
for f in $(ls $R/supabase/migrations/*.sql | sort); do psql -q -v ON_ERROR_STOP=1 $DB -f $f >/dev/null 2>&1 || { echo "falló $f"; exit 1; }; done
psql -q $DB -v locales=5 -v prods=1200 -v dias=$DIAS -v movs_dia=300 -f seed.sql 2>&1 | grep -v NOTICE
psql -q $DB -c "vacuum analyze"
