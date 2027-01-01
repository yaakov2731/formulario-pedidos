#!/usr/bin/env bash
# Dos envíos simultáneos del MISMO conteo (doble toque, o encargado y gerencia a la vez) con contar_local, la función que usa la app.
# Correcto: el stock queda en 40. Uso: PGHOST=... PGPORT=... PGUSER=postgres ./carrera_contar_local.sh <base> [intentos]
set -e; DB=${1:-pedidos}; N=${2:-20}
L=$(psql -Atc "select id from public.locales order by codigo limit 1" $DB)
P=$(psql -Atc "select id from public.productos where local_id='$L' order by codigo offset 1 limit 1" $DB)
S=$(mktemp); cat > $S <<SQL
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.contar_local('$L', '[{"producto_id":"$P","contado":40}]'::jsonb, 'Prueba', null);
commit;
SQL
psql -q -f $S $DB >/dev/null; mal=0
for i in $(seq 1 $N); do
  psql -qAtc "insert into public.movimientos(local_id,producto_id,tipo,cantidad,usuario) values ('$L','$P','venta',-7,null)" $DB
  pgbench -n -c 2 -j 2 -t 1 -f $S $DB >/dev/null 2>&1
  s=$(psql -Atc "select stock::int from public.stock_actual where local_id='$L' and producto_id='$P'" $DB)
  [ "$s" != 40 ] && { mal=$((mal+1)); echo "intento $i: stock $s (esperado 40)"; psql -q -f $S $DB >/dev/null; }
done
echo "$mal de $N intentos terminaron con el stock mal"; rm -f $S
