begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.registrar_pago(jsonb_build_object('proveedor_id','__PROV__','monto',125000.50,'numero_operacion',md5(random()::text)));
commit;
