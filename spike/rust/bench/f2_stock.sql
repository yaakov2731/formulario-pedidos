begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select local_id,producto_id,stock from public.stock_actual where local_id='__LOCAL__' order by producto_id, local_id;
commit;
