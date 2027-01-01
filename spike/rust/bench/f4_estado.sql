begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
update public.ordenes_compra set estado='aprobada' where id = (select id from public.ordenes_compra where local_id='__LOCAL__' and estado='borrador' limit 1) returning id;
commit;
