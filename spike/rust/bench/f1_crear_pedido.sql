begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into public.ordenes_compra(local_id,proveedor_id,estado) values ('__LOCAL__','__PROV__','borrador') returning id \gset
insert into public.orden_items(orden_id,producto_id,cantidad_pedida) select ':id', p.id, 3 from public.productos p where p.local_id='__LOCAL__' order by p.codigo offset (random()*1000)::int limit 15;
commit;
