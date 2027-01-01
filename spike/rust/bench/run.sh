#!/usr/bin/env bash
# Mide los flujos críticos en un Postgres LOCAL con datos sintéticos (seed.sql). Nunca contra producción.
# Uso: PGHOST=... PGPORT=... PGUSER=postgres ./run.sh <base> [soloF2]
set -e; DB=${1:-pedidos}; cd "$(dirname "$0")"
L=$(psql -Atc "select id from public.locales order by codigo limit 1" $DB)
PV=$(psql -Atc "select id from public.proveedores order by nombre limit 1" $DB)
T=$(mktemp -d); for f in f*.sql; do sed "s/__LOCAL__/$L/g; s/__PROV__/$PV/g" $f > $T/$f; done
corre() { local f=$1; shift; printf '%-18s ' "$f"; pgbench -n -c 1 "$@" -f $T/$f.sql $DB 2>/dev/null | grep -E "latency average" | awk -F'= ' '{printf "%s  ", $2}'; echo; }
psql -Atc "select 'movimientos en la base: '||count(*) from public.movimientos" $DB
if [ -z "$2" ]; then
  corre f1_crear_pedido -t 2000
  corre f4_estado -t 500
  corre f4_recibir -t 500
  corre f3_pago -t 2000
fi
corre f2_stock -t 200
corre f2_movs28 -t 200
if [ -z "$2" ]; then
  echo "-- 8 clientes a la vez:"
  corre f1_crear_pedido -t 250 -c 8 -j 4
  corre f2_stock -t 25 -c 8 -j 4
fi
rm -rf $T
