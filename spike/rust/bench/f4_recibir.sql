begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select id as oid from public.ordenes_compra where local_id='__LOCAL__' and estado='borrador' limit 1 \gset
update public.ordenes_compra set estado='enviada' where id=':oid';
select public.recibir_orden(':oid', (select jsonb_agg(jsonb_build_object('orden_item_id',id,'cantidad_recibida',cantidad_pedida,'precio_unitario',1500)) from public.orden_items where orden_id=':oid'));
commit;
