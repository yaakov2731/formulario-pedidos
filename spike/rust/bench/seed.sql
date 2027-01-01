-- Datos SINTÉTICOS para medir (no son datos reales). Escala: :locales locales, :prods productos por local,
-- :dias días de historia, :movs_dia movimientos por local y día, 8 proveedores, 1 pedido por local, proveedor y semana.
\set ON_ERROR_STOP 1
truncate public.locales, public.proveedores, auth.users cascade;
insert into auth.users(id,email) values ('00000000-0000-0000-0000-00000000000a','gerencia@test');
insert into public.perfiles(id,nombre,rol) values ('00000000-0000-0000-0000-00000000000a','Gerencia test','gerencia');
insert into public.locales(codigo,nombre) select 'L'||g, 'Local '||g from generate_series(1,:locales) g;
insert into public.proveedores(nombre) select 'Proveedor '||g from generate_series(1,8) g;
insert into public.productos(codigo,nombre,local_id,categoria,unidad_uso,proveedor_id)
  select l.codigo||'-'||g, 'Producto '||g||' '||md5(g::text), l.id, 'Cat '||(g%12),
         'u', (select id from public.proveedores order by nombre offset (g%8) limit 1)
  from public.locales l, generate_series(1,:prods) g;
create temp table pl as select id, local_id, row_number() over (partition by local_id order by codigo) rn from public.productos;
create index on pl(local_id, rn);
-- movimientos: ventas negativas repartidas en la historia + un conteo inicial
insert into public.movimientos(local_id,producto_id,tipo,cantidad,creado_en,usuario)
  select p.local_id, p.id, 'inicial', 100, now() - (:dias||' days')::interval, null from pl p;
insert into public.movimientos(local_id,producto_id,tipo,cantidad,creado_en,usuario)
  select l.id, pl.id, 'venta', -(1 + (random()*3)::int), now() - (d||' days')::interval - (random()*'20 hours'::interval), null
  from public.locales l, generate_series(1,:dias) d, generate_series(1,:movs_dia) k,
       lateral (select id from pl where pl.local_id = l.id and pl.rn = 1 + ((d*7919 + k*104729) % :prods)) pl;
-- pedidos: 1 por local, proveedor y semana, 15 ítems cada uno
insert into public.ordenes_compra(local_id,proveedor_id,estado,creado_en,creado_por)
  select l.id, pr.id, 'recibida', now() - (w*7||' days')::interval, null
  from public.locales l, public.proveedores pr, generate_series(1, greatest(1,:dias/7)) w;
insert into public.orden_items(orden_id,producto_id,cantidad_pedida,cantidad_recibida)
  select o.id, pl.id, 5, 5 from public.ordenes_compra o,
    lateral (select id from pl where pl.local_id = o.local_id order by md5(o.id::text||pl.rn) limit 15) pl;
analyze;
select (select count(*) from public.productos) productos, (select count(*) from public.movimientos) movimientos,
       (select count(*) from public.ordenes_compra) ordenes, (select count(*) from public.orden_items) items;
