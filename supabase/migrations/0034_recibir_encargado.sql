-- 0034 · El encargado marca lo que llegó de sus pedidos (y gerencia cierra los pedidos viejos que nadie marcó).
--
-- Para qué: hasta ahora solo gerencia podía recibir (recibir_orden exige mi_rol() = 'gerencia'), y en el local la tarea
-- "Recibir mercadería" llevaba a subir la factura. Resultado: los pedidos quedaban en 'enviada' para siempre y el stock
-- nunca subía. Con esto el encargado, desde el celular, marca "Llegó", "Llegó menos" o "No vino" por producto.
--
--   * recibir_pedido_local(p_orden, p_items, p_cerrar):
--       p_items: [{orden_item_id, cantidad_recibida, no_vino}]. Solo productos que estaban en el pedido (orden_item_id).
--       Cantidad entre 0 y 10 veces lo pedido. Cualquier precio que venga se ignora: el encargado no ve ni carga precios
--       (no escribe orden_item_precios ni precios). Los destildados por gerencia (excluido) no cuentan para completar.
--       p_cerrar: true = lo que falta no va a venir (se marca no_vino y el pedido queda recibido).
--       Puede gerencia o el encargado del local del pedido (perfiles.local_id = mi_local()). Devuelve el estado final.
--   * cerrar_pedidos_viejos(p_ids): solo gerencia. Las órdenes 'enviada' de la lista quedan recibidas "tal cual":
--       lo pedido (sin los destildados) entra al stock con su movimiento de recepción. Devuelve cuántas cerró.
--
-- Idempotente: se puede pegar más de una vez en el SQL Editor de Supabase.

create or replace function public.recibir_pedido_local(p_orden uuid, p_items jsonb, p_cerrar boolean default false)
returns text
language plpgsql security definer set search_path = public as $$
declare
  o public.ordenes_compra%rowtype;
  it jsonb; oi public.orden_items%rowtype; v_prod public.productos%rowtype;
  qty numeric; completa boolean; est text; rol text;
begin
  rol := public.mi_rol();
  if rol is null or rol not in ('gerencia', 'encargado') then
    raise exception 'Sin permiso para recibir pedidos' using errcode = '42501';
  end if;
  select * into o from public.ordenes_compra where id = p_orden for update;
  if not found then raise exception 'El pedido no existe'; end if;
  if rol = 'encargado' and o.local_id is distinct from public.mi_local() then
    raise exception 'Ese pedido es de otro local' using errcode = '42501';
  end if;
  if o.estado not in ('enviada', 'parcial') then
    raise exception 'El pedido no está esperando mercadería (estado %)', o.estado;
  end if;

  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if nullif(it->>'orden_item_id', '') is null then
      raise exception 'Solo se puede marcar lo que estaba en el pedido';
    end if;
    select * into oi from public.orden_items where id = (it->>'orden_item_id')::uuid and orden_id = p_orden;
    if not found then raise exception 'Ítem % no pertenece al pedido', it->>'orden_item_id'; end if;

    qty := coalesce(nullif(it->>'cantidad_recibida', '')::numeric, 0);
    if qty < 0 then raise exception 'Cantidad negativa'; end if;
    if qty > 10 * oi.cantidad_pedida then
      raise exception 'Cantidad demasiado grande para lo pedido (% contra % pedidos)', qty, oi.cantidad_pedida;
    end if;

    if coalesce((it->>'no_vino')::boolean, false) then
      update public.orden_items set no_vino = true where id = oi.id;
    end if;

    if qty > 0 then
      select * into v_prod from public.productos where id = oi.producto_id;
      insert into public.movimientos(local_id, producto_id, tipo, cantidad, ref_tipo, ref_id, nota)
        values (o.local_id, oi.producto_id, 'recepcion', round(qty * v_prod.factor_conversion, 3), 'orden', p_orden::text, 'Recepción de orden');
      update public.orden_items set cantidad_recibida = coalesce(cantidad_recibida, 0) + qty where id = oi.id;
    end if;
  end loop;

  if coalesce(p_cerrar, false) then
    update public.orden_items set no_vino = true
     where orden_id = p_orden and not excluido and coalesce(cantidad_recibida, 0) < cantidad_pedida;
  end if;

  select coalesce(bool_and(no_vino or coalesce(cantidad_recibida, 0) >= cantidad_pedida), true) into completa
    from public.orden_items where orden_id = p_orden and not excluido;
  est := case when completa then 'recibida' else 'parcial' end;
  update public.ordenes_compra set estado = est where id = p_orden;
  return est;
end $$;
revoke execute on function public.recibir_pedido_local(uuid, jsonb, boolean) from public, anon;
grant execute on function public.recibir_pedido_local(uuid, jsonb, boolean) to authenticated;

create or replace function public.cerrar_pedidos_viejos(p_ids uuid[])
returns int
language plpgsql security definer set search_path = public as $$
declare
  o public.ordenes_compra%rowtype;
  n int := 0;
begin
  if public.mi_rol() is distinct from 'gerencia' then
    raise exception 'Solo gerencia puede cerrar pedidos viejos' using errcode = '42501';
  end if;
  for o in select * from public.ordenes_compra
            where id = any(coalesce(p_ids, '{}'::uuid[])) and estado = 'enviada' order by creado_en for update loop
    insert into public.movimientos(local_id, producto_id, tipo, cantidad, ref_tipo, ref_id, nota)
      select o.local_id, oi.producto_id, 'recepcion',
             round((oi.cantidad_pedida - coalesce(oi.cantidad_recibida, 0)) * p.factor_conversion, 3),
             'orden', o.id::text, 'Recepción tal cual (cierre de pedidos viejos)'
        from public.orden_items oi join public.productos p on p.id = oi.producto_id
       where oi.orden_id = o.id and not oi.excluido and oi.cantidad_pedida > coalesce(oi.cantidad_recibida, 0);
    update public.orden_items set cantidad_recibida = cantidad_pedida
     where orden_id = o.id and not excluido and cantidad_pedida > coalesce(cantidad_recibida, 0);
    update public.ordenes_compra set estado = 'recibida' where id = o.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.cerrar_pedidos_viejos(uuid[]) from public, anon;
grant execute on function public.cerrar_pedidos_viejos(uuid[]) to authenticated;

-- Control: deberían aparecer las dos funciones.
select p.proname, pg_get_function_identity_arguments(p.oid) as parametros
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('recibir_pedido_local', 'cerrar_pedidos_viejos');
