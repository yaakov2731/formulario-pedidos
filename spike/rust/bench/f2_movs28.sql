begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select producto_id,tipo,cantidad,creado_en from public.movimientos where local_id='__LOCAL__' and creado_en >= now() - interval '28 days' and tipo in ('venta','produccion_consumo','produccion_alta','merma','uso_dia') order by creado_en, id;
commit;
