-- PRUEBA LOCAL de la opción (b) "optimizar lo actual". NO es una migración ni se aplicó en producción.
create index if not exists mov_local_fecha_idx on public.movimientos(local_id, creado_en);
create index if not exists mov_local_prod_cant_idx on public.movimientos(local_id, producto_id) include (cantidad);
vacuum analyze public.movimientos;
