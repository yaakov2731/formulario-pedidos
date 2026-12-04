#!/usr/bin/env node
// Verifica 0035 (Mensajes con tildes) en un Postgres en memoria (pglite): permisos por local, mensajes "a todos",
// entregado/leído con nombre, que la primera lectura no se pise, lectura de gerencia y que 0035 se pueda pegar dos veces.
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
    catch (e) { if (f >= '0035') ok(false, 'aplica ' + f, e.message); else console.log('     (salteo ' + f + ': ' + e.message.split('\n')[0] + ')'); }
  }
  try { await db.exec(fs.readFileSync(path.join(dir, '0035_mensajes.sql'), 'utf8')); ok(true, '0035 se puede pegar dos veces'); }
  catch (e) { ok(false, '0035 se puede pegar dos veces', e.message); }

  const G = '00000000-0000-0000-0000-00000000000a', EA = '00000000-0000-0000-0000-00000000000b', EB = '00000000-0000-0000-0000-00000000000c';
  const [{ id: A }] = (await db.query("insert into locales(codigo,nombre) values ('AAA','Umo') returning id")).rows;
  const [{ id: B }] = (await db.query("insert into locales(codigo,nombre) values ('BBB','Trento') returning id")).rows;
  await db.query("insert into locales(codigo,nombre) values ('CCC','Sin encargado')");
  await db.query('insert into auth.users(id) values ($1),($2),($3)', [G, EA, EB]);
  await db.query("insert into perfiles(id,nombre,rol,local_id) values ($1,'G','gerencia',null),($2,'EA','encargado',$3),($4,'EB','encargado',$5)", [G, EA, A, EB, B]);
  const como = async (sub, fn) => { await db.exec(`select set_config('request.jwt.claim.sub', '${sub}', false); set role authenticated`); try { return await fn(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)"); } };
  const err = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
  const q = (sub, sql, p) => como(sub, async () => (await db.query(sql, p)).rows);

  // Gerencia escribe a todos y a Umo.
  const [{ id: mT }] = await q(G, "insert into mensajes(local_id,texto,autor_rol,autor_nombre) values (null,'Orden y limpieza hoy','gerencia','Jacobo') returning id");
  const [{ id: mA }] = await q(G, "insert into mensajes(local_id,texto,autor_rol,autor_nombre) values ($1,'Umo: contar la cámara','gerencia','Jacobo') returning id", [A]);
  ok(!!mT && !!mA, 'gerencia manda a todos y a un local');
  ok(!!(await err(() => q(G, "insert into mensajes(local_id,texto,autor_rol) values (null,'x','encargado')"))), 'gerencia no puede firmar como encargado');
  ok(!!(await err(() => q(G, "insert into mensajes(local_id,texto,autor_rol) values (null,'   ','gerencia')"))), 'no se manda un mensaje vacío');

  const verA = (await q(EA, 'select id from mensajes')).map(r => r.id);
  const verB = (await q(EB, 'select id from mensajes')).map(r => r.id);
  ok(verA.includes(mT) && verA.includes(mA), 'Umo ve el de todos y el suyo');
  ok(verB.includes(mT) && !verB.includes(mA), 'Trento no ve el mensaje de Umo');

  // Encargado responde.
  const [{ id: rA }] = await q(EA, "insert into mensajes(local_id,texto,autor_rol,autor_nombre) values ($1,'Listo, la contamos','encargado','Ruth') returning id", [A]);
  ok(!!rA, 'el encargado responde en su local');
  ok(!!(await err(() => q(EA, "insert into mensajes(local_id,texto,autor_rol) values ($1,'x','encargado')", [B]))), 'el encargado no escribe en otro local');
  ok(!!(await err(() => q(EA, "insert into mensajes(local_id,texto,autor_rol) values (null,'x','encargado')"))), 'el encargado no escribe a todos');
  ok(!!(await err(() => q(EA, "insert into mensajes(local_id,texto,autor_rol) values ($1,'x','gerencia')", [A]))), 'el encargado no firma como gerencia');
  ok(!(await q(EB, 'select id from mensajes')).some(r => r.id === rA), 'Trento no ve la respuesta de Umo');

  // Entregado y leído.
  const n1 = (await q(EA, "select marcar_mensajes($1::uuid[], 'entregado', 'Ruth') n", [[mT, mA, rA]]))[0].n;
  ok(n1 === 2, 'entregado marca solo los de gerencia (2)', n1);
  let lec = await q(G, 'select mensaje_id, local_id, leido_en, leido_por from mensaje_lecturas order by mensaje_id');
  ok(lec.length === 2 && lec.every(l => l.local_id === A && !l.leido_en), 'quedan entregados, sin leer');
  await q(EA, "select marcar_mensajes($1::uuid[], 'leido', 'Ruth')", [[mT]]);
  await q(EA, "select marcar_mensajes($1::uuid[], 'leido', 'Otro')", [[mT]]);
  lec = await q(G, 'select leido_en, leido_por from mensaje_lecturas where mensaje_id = $1 and local_id = $2', [mT, A]);
  ok(lec[0].leido_en && lec[0].leido_por === 'Ruth', 'leído guarda quién y no se pisa', JSON.stringify(lec));
  const nB = (await q(EB, "select marcar_mensajes($1::uuid[], 'leido', 'Angie') n", [[mT, mA]]))[0].n;
  ok(nB === 1, 'Trento no puede marcar el mensaje de Umo', nB);
  ok((await q(EB, 'select * from mensaje_lecturas')).every(l => l.local_id === B), 'cada local ve solo sus lecturas');
  ok(!!(await err(() => q(EA, "insert into mensaje_lecturas(mensaje_id,local_id) values ($1,$2)", [mA, A]))), 'el encargado no inserta lecturas a mano');

  // Gerencia lee la respuesta.
  ok((await q(G, "select marcar_mensajes($1::uuid[], 'leido', 'Jacobo') n", [[rA, mT]]))[0].n === 1, 'gerencia marca leída solo la del local');
  const r = (await q(G, 'select leido_en, leido_por from mensajes where id = $1', [rA]))[0];
  ok(r.leido_en && r.leido_por === 'Jacobo', 'la respuesta queda leída por gerencia');
  ok(!!(await err(() => q(EA, "update mensajes set leido_en = now() where id = $1 returning id", [rA]).then(x => { if (!x.length) throw new Error('0'); }))), 'el encargado no puede marcar leído a mano');

  const conEnc = (await q(G, 'select locales_con_encargado() id')).map(x => x.id).sort();
  ok(conEnc.length === 2 && conEnc.includes(A) && conEnc.includes(B), 'locales con encargado: Umo y Trento');
  ok((await q(EA, 'select locales_con_encargado() id')).length === 0, 'el encargado no ve la lista de locales');

  console.log(fallas ? `\n${fallas} FALLA(S)` : '\nTodo OK');
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
