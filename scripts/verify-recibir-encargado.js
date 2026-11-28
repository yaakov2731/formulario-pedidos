#!/usr/bin/env node
// Verifica 0034 (el encargado marca lo que llegó; gerencia cierra pedidos viejos) en un Postgres en memoria (pglite).
// Aplica todas las migraciones en orden y prueba recibir_pedido_local y cerrar_pedidos_viejos: permisos por local,
// recibida / parcial, movimientos de recepción, precio ignorado, producto no pedido, tope de cantidad, destildados y
// que 0034 se pueda pegar dos veces.
// pglite: npm install --prefix /tmp/claude-0/pglite @electric-sql/pglite
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const root = path.join(__dirname, '..');
const pgDir = process.env.PGLITE_DIR || '/tmp/claude-0/pglite';
let req;
try { req = createRequire(path.join(pgDir, 'noop.js')); req.resolve('@electric-sql/pglite'); }
catch (e) { console.error('Falta @electric-sql/pglite. Instalá: npm install --prefix ' + pgDir + ' @electric-sql/pglite'); process.exit(2); }
let fallas = 0;
const ok = (c, m, x) => { console.log((c ? 'OK   ' : 'FAIL ') + m + (!c && x ? ' -> ' + x : '')); if (!c) fallas++; };

(async () => {
  const { PGlite } = req('@electric-sql/pglite');
  const { pg_trgm } = req('@electric-sql/pglite/contrib/pg_trgm');
  const { unaccent } = req('@electric-sql/pglite/contrib/unaccent');
  const db = new PGlite({ extensions: { pg_trgm, unaccent } });
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    end $$;
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;`);
  const dir = path.join(root, 'supabase/migrations');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) {
    try { await db.exec(fs.readFileSync(path.join(dir, f), 'utf8')); }
    catch (e) { if (f >= '0034') ok(false, 'aplica ' + f, e.message); else console.log('     (salteo ' + f + ': ' + e.message.split('\n')[0] + ')'); }
  }
  try { await db.exec(fs.readFileSync(path.join(dir, '0034_recibir_encargado.sql'), 'utf8')); ok(true, '0034 se puede pegar dos veces'); }
  catch (e) { ok(false, '0034 se puede pegar dos veces', e.message); }

  // ---- datos: dos locales, gerencia, un encargado por local, un proveedor ----
  const G = '00000000-0000-0000-0000-00000000000a', EA = '00000000-0000-0000-0000-00000000000b', EB = '00000000-0000-0000-0000-00000000000c';
  const [{ id: A }] = (await db.query("insert into locales(codigo,nombre) values ('AAA','Umo') returning id")).rows;
  const [{ id: B }] = (await db.query("insert into locales(codigo,nombre) values ('BBB','Trento') returning id")).rows;
  const [{ id: PV }] = (await db.query("insert into proveedores(nombre) values ('Barcena') returning id")).rows;
  const prod = async (cod, local, factor = 1) => (await db.query("insert into productos(codigo,nombre,local_id,unidad_compra,unidad_uso,factor_conversion,proveedor_id) values ($1,$1,$2,'bolsa','kg',$3,$4) returning id", [cod, local, factor, PV])).rows[0].id;
  const papa = await prod('Papa', A, 5), limon = await prod('Limon', A), cebolla = await prod('Cebolla', A), otroA = await prod('NoPedido', A), papaB = await prod('PapaB', B);
  await db.query('insert into auth.users(id) values ($1),($2),($3)', [G, EA, EB]);
  await db.query("insert into perfiles(id,nombre,rol,local_id) values ($1,'G','gerencia',null),($2,'EA','encargado',$3),($4,'EB','encargado',$5)", [G, EA, A, EB, B]);
  const orden = async (local, items, { estado = 'enviada', creado = null } = {}) => {
    const [{ id }] = (await db.query("insert into ordenes_compra(local_id,proveedor_id,estado,creado_en) values ($1,$2,$3,coalesce($4::timestamptz, now())) returning id", [local, PV, estado, creado])).rows;
    const ids = [];
    for (const [p, q, excl] of items) ids.push((await db.query('insert into orden_items(orden_id,producto_id,cantidad_pedida,excluido) values ($1,$2,$3,$4) returning id', [id, p, q, !!excl])).rows[0].id);
    return { id, ids };
  };
  const como = async (sub, fn) => { await db.exec(`select set_config('request.jwt.claim.sub', '${sub}', false); set role authenticated`); try { return await fn(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)"); } };
  const recibir = (sub, o, items, cerrar = false) => como(sub, async () => (await db.query('select recibir_pedido_local($1, $2::jsonb, $3) as e', [o, JSON.stringify(items), cerrar])).rows[0].e);
  const err = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
  const estado = async (o) => (await db.query('select estado from ordenes_compra where id = $1', [o])).rows[0].estado;
  const movs = async (o) => (await db.query("select producto_id, cantidad::float as c, nota from movimientos where ref_tipo = 'orden' and ref_id = $1 order by producto_id", [o])).rows;
  const nPrecios = async () => Number((await db.query('select (select count(*) from precios) + (select count(*) from orden_item_precios) as n')).rows[0].n);

  // 1) Encargado de su local recibe todo → recibida, movimientos (con factor de conversión) y el destildado no cuenta.
  const o1 = await orden(A, [[papa, 2], [limon, 3], [cebolla, 4, true]]);
  const precios0 = await nPrecios();
  const e1 = await recibir(EA, o1.id, [{ orden_item_id: o1.ids[0], cantidad_recibida: 2, precio_unitario: 999 }, { orden_item_id: o1.ids[1], cantidad_recibida: 3 }]);
  ok(e1 === 'recibida' && await estado(o1.id) === 'recibida', 'encargado de su local recibe todo → recibida (el destildado no cuenta)', e1);
  const m1 = await movs(o1.id);
  ok(m1.length === 2 && m1.find(m => m.producto_id === papa).c === 10 && m1.find(m => m.producto_id === limon).c === 3 && m1.every(m => m.nota === 'Recepción de orden'),
    'movimientos de recepción: 2 bolsas de papa = 10 kg, 3 de limón', JSON.stringify(m1));
  ok(await nPrecios() === precios0, 'el precio que venga se ignora (no escribe precios ni orden_item_precios)');
  const r1 = (await db.query('select cantidad_recibida::float as r from orden_items where id = $1', [o1.ids[0]])).rows[0].r;
  ok(r1 === 2, 'suma a cantidad_recibida');

  // 2) Parcial: llegó menos de uno → parcial; después cerrar (lo que falta no viene) → recibida con no_vino.
  const o2 = await orden(A, [[papa, 4], [limon, 2]]);
  const e2 = await recibir(EA, o2.id, [{ orden_item_id: o2.ids[0], cantidad_recibida: 1 }, { orden_item_id: o2.ids[1], cantidad_recibida: 2 }]);
  ok(e2 === 'parcial', 'llegó menos → parcial', e2);
  const e2b = await recibir(EA, o2.id, [{ orden_item_id: o2.ids[0], cantidad_recibida: 1 }]);
  ok(e2b === 'parcial' && (await db.query('select cantidad_recibida::float as r from orden_items where id = $1', [o2.ids[0]])).rows[0].r === 2, 'segunda recepción del parcial suma (2 de 4) y sigue parcial');
  const e2c = await recibir(EA, o2.id, [], true);
  ok(e2c === 'recibida' && (await db.query('select no_vino from orden_items where id = $1', [o2.ids[0]])).rows[0].no_vino === true, '"lo que falta no va a venir" (p_cerrar) → recibida y marca no_vino');

  // 3) No vino un producto, el resto llegó → recibida, sin movimiento del que no vino.
  const o3 = await orden(A, [[papa, 1], [limon, 5]]);
  const e3 = await recibir(EA, o3.id, [{ orden_item_id: o3.ids[0], cantidad_recibida: 1 }, { orden_item_id: o3.ids[1], cantidad_recibida: 0, no_vino: true }]);
  ok(e3 === 'recibida' && (await movs(o3.id)).length === 1, 'no vino uno, el resto llegó → recibida y solo un movimiento');

  // 4) Encargado de otro local → 42501, sin cambios.
  const o4 = await orden(A, [[papa, 1]]);
  const x4 = await err(() => recibir(EB, o4.id, [{ orden_item_id: o4.ids[0], cantidad_recibida: 1 }]));
  ok(x4 && x4.code === '42501' && await estado(o4.id) === 'enviada' && (await movs(o4.id)).length === 0, 'encargado de otro local → error 42501 y nada cambia', x4 && (x4.code + ' ' + x4.message));
  // Gerencia también puede.
  ok(await recibir(G, o4.id, [{ orden_item_id: o4.ids[0], cantidad_recibida: 1 }]) === 'recibida', 'gerencia también puede usarla');

  // 5) Producto que no estaba en el pedido → error (aunque sea del mismo local).
  const o5 = await orden(A, [[papa, 1]]);
  const x5 = await err(() => recibir(EA, o5.id, [{ producto_id: otroA, cantidad_recibida: 1 }]));
  ok(x5 && /Solo se puede marcar lo que estaba en el pedido/.test(x5.message) && (await movs(o5.id)).length === 0, 'producto no pedido → error', x5 && x5.message);
  const oB = await orden(B, [[papaB, 1]]);
  const x5b = await err(() => recibir(EA, o5.id, [{ orden_item_id: oB.ids[0], cantidad_recibida: 1 }]));
  ok(x5b && /no pertenece al pedido/.test(x5b.message), 'ítem de otro pedido → error');

  // 6) Topes de cantidad: negativa y más de 10 veces lo pedido.
  const x6 = await err(() => recibir(EA, o5.id, [{ orden_item_id: o5.ids[0], cantidad_recibida: -1 }]));
  ok(x6 && /negativa/.test(x6.message), 'cantidad negativa → error');
  const x6b = await err(() => recibir(EA, o5.id, [{ orden_item_id: o5.ids[0], cantidad_recibida: 11 }]));
  ok(x6b && /demasiado grande/.test(x6b.message) && await estado(o5.id) === 'enviada', 'más de 10× lo pedido → error');
  ok(await recibir(EA, o5.id, [{ orden_item_id: o5.ids[0], cantidad_recibida: 10 }]) === 'recibida', '10× lo pedido todavía se acepta');

  // 7) Estado: un pedido ya recibido o en borrador no se puede recibir.
  const x7 = await err(() => recibir(EA, o1.id, [{ orden_item_id: o1.ids[0], cantidad_recibida: 1 }]));
  ok(x7 && /no está esperando mercadería/.test(x7.message), 'pedido ya recibido → error');
  const o7 = await orden(A, [[papa, 1]], { estado: 'borrador' });
  const x7b = await err(() => recibir(EA, o7.id, [{ orden_item_id: o7.ids[0], cantidad_recibida: 1 }]));
  ok(x7b && /no está esperando mercadería/.test(x7b.message), 'borrador → error');

  // 8) Permisos de ejecución: anon no puede.
  await db.exec('set role anon');
  const x8 = await err(() => db.query('select recibir_pedido_local($1, $2::jsonb)', [o5.id, '[]']));
  await db.exec('reset role');
  ok(x8 && /permission denied/.test(x8.message), 'anon no puede ejecutarla', x8 && x8.message);

  // 9) cerrar_pedidos_viejos: solo gerencia; cierra 'enviada' tal cual (sin destildados), ignora los que no están enviados.
  const v1 = await orden(A, [[papa, 2], [limon, 1, true]], { creado: '2026-11-10T12:00:00Z' });
  const v2 = await orden(B, [[papaB, 3]], { creado: '2026-11-11T12:00:00Z' });
  const v3 = await orden(A, [[limon, 1]], { estado: 'borrador', creado: '2026-11-11T12:00:00Z' });
  const x9 = await err(() => como(EA, () => db.query('select cerrar_pedidos_viejos($1::uuid[])', [[v1.id]])));
  ok(x9 && x9.code === '42501' && await estado(v1.id) === 'enviada', 'cerrar_pedidos_viejos: el encargado no puede (42501)');
  const n9 = (await como(G, () => db.query('select cerrar_pedidos_viejos($1::uuid[]) as n', [[v1.id, v2.id, v3.id]]))).rows[0].n;
  ok(n9 === 2 && await estado(v1.id) === 'recibida' && await estado(v2.id) === 'recibida' && await estado(v3.id) === 'borrador', 'gerencia cierra 2 enviados y deja el borrador', 'n=' + n9);
  const mv = await movs(v1.id);
  ok(mv.length === 1 && mv[0].producto_id === papa && mv[0].c === 10 && mv[0].nota === 'Recepción tal cual (cierre de pedidos viejos)', 'tal cual: lo pedido entra al stock (2 bolsas = 10 kg), el destildado no', JSON.stringify(mv));
  const it9 = (await db.query('select cantidad_recibida::float as r from orden_items where id = $1', [v1.ids[0]])).rows[0].r;
  ok(it9 === 2, 'tal cual: cantidad_recibida = cantidad_pedida');
  const n9b = (await como(G, () => db.query('select cerrar_pedidos_viejos($1::uuid[]) as n', [[v1.id]]))).rows[0].n;
  ok(n9b === 0 && (await movs(v1.id)).length === 1, 'cerrar de nuevo el mismo pedido no duplica');

  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
