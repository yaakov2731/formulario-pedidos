-- 0035: Mensajes (reemplaza el tablero de Notas en la app).
-- Chat estilo WhatsApp entre gerencia y cada local. Gerencia escribe a un local o a todos (local_id null);
-- el encargado responde a gerencia desde su local. Tildes: ✓ enviado, ✓✓ gris entregado (el local abrió la app y
-- vio el aviso), ✓✓ azul leído (tocó "Leído", con el nombre de quien lo leyó). Lo de los locales lo lee gerencia.
-- Idempotente: se puede volver a correr. La tabla notas vieja queda como está (no se borra).

create table if not exists public.mensajes (
  id           uuid primary key default gen_random_uuid(),
  local_id     uuid references public.locales(id) on delete cascade,   -- null = de gerencia para todos los locales
  texto        text not null check (char_length(btrim(texto)) between 1 and 2000),
  autor_id     uuid default auth.uid(),
  autor_nombre text not null default '',
  autor_rol    text not null check (autor_rol in ('encargado', 'gerencia')),
  leido_en     timestamptz,                                             -- mensajes del local: cuándo lo leyó gerencia
  leido_por    text,
  creado_en    timestamptz not null default now(),
  check (autor_rol = 'gerencia' or local_id is not null)
);
create index if not exists mensajes_local_fecha on public.mensajes (local_id, creado_en desc);

-- Lectura de cada local de los mensajes de gerencia (uno por local, también para los "a todos").
create table if not exists public.mensaje_lecturas (
  mensaje_id   uuid not null references public.mensajes(id) on delete cascade,
  local_id     uuid not null references public.locales(id) on delete cascade,
  entregado_en timestamptz not null default now(),
  leido_en     timestamptz,
  leido_por    text,
  primary key (mensaje_id, local_id)
);

alter table public.mensajes enable row level security;
alter table public.mensaje_lecturas enable row level security;

drop policy if exists gerencia_todo on public.mensajes;
create policy gerencia_todo on public.mensajes for all to authenticated
  using (public.mi_rol() = 'gerencia') with check (public.mi_rol() = 'gerencia' and autor_rol = 'gerencia');
drop policy if exists gerencia_lee on public.mensaje_lecturas;
create policy gerencia_lee on public.mensaje_lecturas for select to authenticated using (public.mi_rol() = 'gerencia');

-- Encargado: ve los de su local y los de gerencia para todos; escribe solo en su local y como encargado.
drop policy if exists mensajes_enc_sel on public.mensajes;
create policy mensajes_enc_sel on public.mensajes for select to authenticated
  using (public.mi_rol() = 'encargado' and (local_id = public.mi_local() or (local_id is null and autor_rol = 'gerencia')));
drop policy if exists mensajes_enc_ins on public.mensajes;
create policy mensajes_enc_ins on public.mensajes for insert to authenticated
  with check (public.mi_rol() = 'encargado' and local_id = public.mi_local() and autor_rol = 'encargado' and leido_en is null);
drop policy if exists lecturas_enc_sel on public.mensaje_lecturas;
create policy lecturas_enc_sel on public.mensaje_lecturas for select to authenticated
  using (public.mi_rol() = 'encargado' and local_id = public.mi_local());

-- Marcar entregado / leído. Encargado: mensajes de gerencia de su local o para todos. Gerencia: mensajes de los locales.
-- p_estado: 'entregado' o 'leido'. Devuelve cuántos marcó. Volver a marcar no cambia la primera hora.
create or replace function public.marcar_mensajes(p_ids uuid[], p_estado text, p_quien text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_rol text := public.mi_rol(); v_local uuid := public.mi_local(); v_n integer := 0;
  v_quien text := nullif(left(btrim(coalesce(p_quien, '')), 60), '');
begin
  if p_estado not in ('entregado', 'leido') then raise exception 'estado inválido'; end if;
  if v_rol = 'encargado' and v_local is not null then
    insert into public.mensaje_lecturas (mensaje_id, local_id, entregado_en, leido_en, leido_por)
    select m.id, v_local, now(), case when p_estado = 'leido' then now() end, case when p_estado = 'leido' then v_quien end
    from public.mensajes m
    where m.id = any(p_ids) and m.autor_rol = 'gerencia' and (m.local_id = v_local or m.local_id is null)
    on conflict (mensaje_id, local_id) do update
      set leido_en = coalesce(mensaje_lecturas.leido_en, excluded.leido_en),
          leido_por = case when mensaje_lecturas.leido_en is null then excluded.leido_por else mensaje_lecturas.leido_por end;
    get diagnostics v_n = row_count;
  elsif v_rol = 'gerencia' then
    if p_estado = 'leido' then
      update public.mensajes set leido_en = now(), leido_por = v_quien
      where id = any(p_ids) and autor_rol = 'encargado' and leido_en is null;
      get diagnostics v_n = row_count;
    end if;
  else
    raise exception 'sin permiso';
  end if;
  return v_n;
end $$;
revoke execute on function public.marcar_mensajes(uuid[], text, text) from public, anon;
grant execute on function public.marcar_mensajes(uuid[], text, text) to authenticated;

-- Locales que tienen usuario de encargado (a esos les llegan los mensajes "a todos"). Solo gerencia.
create or replace function public.locales_con_encargado()
returns setof uuid language sql stable security definer set search_path = public as $$
  select distinct p.local_id from public.perfiles p join public.locales l on l.id = p.local_id
  where p.rol = 'encargado' and l.activo and public.mi_rol() = 'gerencia';
$$;
revoke execute on function public.locales_con_encargado() from public, anon;
grant execute on function public.locales_con_encargado() to authenticated;

grant select, insert, update, delete on public.mensajes to authenticated;
grant select on public.mensaje_lecturas to authenticated;
