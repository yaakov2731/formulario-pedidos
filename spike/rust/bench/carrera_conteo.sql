-- Dos o más personas cuentan el MISMO producto a la vez y anotan 40. Correcto: el stock final queda en 40.
begin;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.registrar_conteo('__LOCAL__', '__PROD__', 40);
commit;
