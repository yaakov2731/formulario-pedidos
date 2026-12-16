#!/usr/bin/env node
// Prueba de punta a punta de Mensajes (reemplaza a Notas) en stock/ (manual, no corre en CI). Servidor estático del repo
// y API de Supabase mockeada con page.route. Encargado (iPhone): el aviso salta al abrir la app, no se cierra con
// Escape, "Leído" guarda quién lo leyó, después el chat con tildes y una respuesta. Gerencia (iPhone y PC): lista de
// chats con sin leer, chat del local con ✓✓ azul y "Leyó …", info de "A todos" local por local y un mensaje nuevo.
// Uso: node scripts/e2e-mensajes.js [carpeta-de-capturas]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (_e) { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || '/mnt/project-files/mensajes/capturas');
const SB = 'https://zunyzlpzofbyqplgiupl.supabase.co';
const EXEC = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
function servidor() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('no'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    }).listen(0, '127.0.0.1', () => resolve(s));
  });
}

const L1 = 'loc-umo', L2 = 'loc-tre', L3 = 'loc-brk';
const U_ENC = 'usr-enc', U_GER = 'usr-ger';
const AHORA = Date.parse('2026-12-03T19:30:00-03:00');
const T0 = Date.now();
const ahoraMock = () => new Date(AHORA + (Date.now() - T0)).toISOString();
const hace = (h) => new Date(AHORA - h * 3600e3).toISOString();
let seq = 0;
const msj = (o) => ({ id: 'm' + (++seq), local_id: L1, texto: '', autor_nombre: 'Jacobo', autor_rol: 'gerencia', leido_en: null, leido_por: null, mensaje_lecturas: [], ...o });
const db = {
  locales: [
    { id: L1, codigo: 'UMO', nombre: 'Umo Grill', encargados: ['Ruth Coronel'], activo: true },
    { id: L2, codigo: 'TRE', nombre: 'Trento Café', encargados: ['Angelica'], activo: true },
    { id: L3, codigo: 'BRK', nombre: 'Brooklyn', encargados: ['Maru'], activo: true },
    { id: 'loc-dep', codigo: 'DEP', nombre: 'Depósito', encargados: [], activo: true }
  ],
  mensajes: [
    msj({ local_id: L1, texto: '¿Pudieron contar la cámara ayer?', creado_en: hace(27), mensaje_lecturas: [{ local_id: L1, entregado_en: hace(26.9), leido_en: hace(26), leido_por: 'Ruth Coronel' }] }),
    msj({ local_id: L1, autor_rol: 'encargado', autor_nombre: 'Ruth Coronel', texto: 'Sí, la contamos al cierre. Faltaba 1 caja de papas.', creado_en: hace(25.5), leido_en: hace(25), leido_por: 'Jacobo' }),
    msj({ local_id: L2, autor_rol: 'encargado', autor_nombre: 'Angelica', texto: 'No llegó la leche, el repartidor viene mañana temprano.', creado_en: hace(1.2) }),
    msj({ local_id: null, texto: 'Buen día equipo. Desde hoy, antes de las 11 h tiene que estar hecha la apertura en la app. Gracias por el esfuerzo 💪', creado_en: hace(3),
      mensaje_lecturas: [{ local_id: L2, entregado_en: hace(2.5), leido_en: hace(2.4), leido_por: 'Angelica' }, { local_id: L3, entregado_en: hace(1) }] }),
    msj({ local_id: L1, texto: 'Ruth: el jueves viene el técnico de la campana a las 9. Que esté despejada la cocina.', creado_en: hace(0.5) })
  ],
  log: []
};

function jwt(sub) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 7 * 86400 })}.firma`;
}
function sesion(sub) {
  return { access_token: jwt(sub), token_type: 'bearer', expires_in: 604800, expires_at: Math.floor(Date.now() / 1000) + 7 * 86400, refresh_token: 'r-' + sub,
    user: { id: sub, aud: 'authenticated', role: 'authenticated', email: 'x@x', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
}
const subDe = (req) => { try { return JSON.parse(Buffer.from((req.headers().authorization || '').replace('Bearer ', '').split('.')[1], 'base64url').toString()).sub; } catch (_e) { return null; } };
const eq = (v) => (v && v.startsWith('eq.') ? v.slice(3) : null);

async function montarApi(ctx) {
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  await ctx.route(SB + '/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url());
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const body = () => { try { return JSON.parse(req.postData() || 'null'); } catch (_e) { return null; } };
    const sub = subDe(req);
    const rol = sub === U_GER ? 'gerencia' : (sub === U_ENC ? 'encargado' : null);
    const t = u.pathname.replace('/rest/v1/', '');
    db.log.push({ m: req.method(), t, b: body(), rol });
    if (u.pathname === '/auth/v1/user') return json(sesion(sub || U_ENC).user);
    if (u.pathname === '/auth/v1/token') return json(sesion(String((body() || {}).refresh_token || 'r-' + U_ENC).slice(2)));
    if (u.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (!rol) return json({ code: '42501', message: 'permission denied' }, 401);
    if (t === 'perfiles') return json(rol === 'gerencia' ? [{ id: U_GER, nombre: 'Jacobo', rol: 'gerencia', local_id: null }] : [{ id: U_ENC, nombre: 'Umo Grill', rol: 'encargado', local_id: L1 }]);
    if (t === 'locales') return json(rol === 'gerencia' ? db.locales : db.locales.filter(l => l.id === L1));
    if (t === 'rpc/locales_con_encargado') return json(rol === 'gerencia' ? [L1, L2, L3] : []);
    if (t === 'rpc/marcar_mensajes') {
      const { p_ids, p_estado, p_quien } = body();
      let n = 0;
      for (const m of db.mensajes.filter(x => p_ids.includes(x.id))) {
        if (rol === 'encargado' && m.autor_rol === 'gerencia' && (m.local_id === L1 || m.local_id === null)) {
          let l = m.mensaje_lecturas.find(x => x.local_id === L1);
          if (!l) { l = { local_id: L1, entregado_en: ahoraMock(), leido_en: null, leido_por: null }; m.mensaje_lecturas.push(l); }
          if (p_estado === 'leido' && !l.leido_en) { l.leido_en = ahoraMock(); l.leido_por = p_quien; }
          n++;
        } else if (rol === 'gerencia' && m.autor_rol === 'encargado' && p_estado === 'leido' && !m.leido_en) { m.leido_en = ahoraMock(); m.leido_por = p_quien; n++; }
      }
      return json(n);
    }
    if (t === 'mensajes') {
      const visible = (m) => rol === 'gerencia' || m.local_id === L1 || (m.local_id === null && m.autor_rol === 'gerencia');
      const vista = (m) => ({ ...m, mensaje_lecturas: rol === 'gerencia' ? m.mensaje_lecturas : m.mensaje_lecturas.filter(l => l.local_id === L1) });
      if (req.method() === 'GET') return json(db.mensajes.filter(visible).map(vista).sort((a, b) => b.creado_en.localeCompare(a.creado_en)));
      if (req.method() === 'POST') {
        const b = body(); const fila = Array.isArray(b) ? b[0] : b;
        if (rol === 'encargado' && (fila.local_id !== L1 || fila.autor_rol !== 'encargado')) return json({ code: '42501', message: 'new row violates row-level security policy' }, 403);
        const r = { id: 'm' + (++seq), leido_en: null, leido_por: null, mensaje_lecturas: [], creado_en: ahoraMock(), ...fila };
        db.mensajes.push(r); return json([vista(r)], 201);
      }
      if (req.method() === 'DELETE') { const id = eq(u.searchParams.get('id')); db.mensajes = db.mensajes.filter(x => x.id !== id); return json([{ id }]); }
    }
    if (t.startsWith('rpc/')) return json(null);
    return json([]);
  });
}

const errores = [];
let fallas = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fallas++; };
const shot = (p, n) => p.screenshot({ path: path.join(OUT, n + '.png') });

(async () => {
  const srv = await servidor();
  const BASE = `http://127.0.0.1:${srv.address().port}/stock/`;
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const nuevo = async (opts, sub, extra = {}) => {
    const c = await browser.newContext({ serviceWorkers: 'block', ...opts });
    await montarApi(c);
    await c.addInitScript(([s, x]) => {
      if (sessionStorage.getItem('e2e-init')) return;
      sessionStorage.setItem('e2e-init', '1');
      localStorage.setItem('stock-auth', JSON.stringify(s));
      for (const [k, v] of Object.entries(x)) localStorage.setItem('stock:' + k, JSON.stringify(v));
    }, [sesion(sub), extra]);
    const p = await c.newPage();
    p.on('pageerror', e => errores.push(`pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|favicon|status of 4\d\d/i.test(m.text())) errores.push(`console: ${m.text()}`); });
    await p.clock.install({ time: new Date(AHORA) });
    return { c, p };
  };
  const IPHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'light' };

  // ===== Encargado · iPhone: el aviso al abrir la app =====
  const { c: cE, p: e } = await nuevo(IPHONE, U_ENC, { nombre: 'Ruth Coronel' });
  await e.goto(BASE + '#/hoy');
  await e.waitForSelector('dialog.msj-pop[open]', { timeout: 15000 });
  await e.waitForTimeout(400);
  ok(await e.locator('.msj-pop-n').innerText() === '1 de 2', 'el aviso muestra 2 mensajes sin leer, de a uno');
  ok((await e.locator('.msj-pop-x').innerText()).includes('apertura en la app'), 'primero el más viejo (el de todos los locales)');
  ok((await e.locator('.msj-pop').innerText()).includes('Para todos los locales') && (await e.locator('.msj-pop-firma').innerText()).includes('Ruth Coronel'), 'dice para quién es y a nombre de quién queda leído');
  ok(db.mensajes.filter(m => m.mensaje_lecturas.some(l => l.local_id === L1 && !l.leido_en)).length === 2, 'al aparecer quedan como entregados (✓✓ gris)');
  await shot(e, '01-aviso-encargado');
  await e.keyboard.press('Escape');
  await e.waitForTimeout(200);
  ok(await e.locator('dialog.msj-pop[open]').count() === 1, 'Escape no cierra el aviso');
  ok(await e.locator('.msj-pop [aria-label="Cerrar"]').count() === 0, 'el aviso no tiene cruz');
  await e.getByRole('button', { name: /Leído · ver el siguiente/ }).click();
  await e.waitForSelector('.msj-pop-n >> text=2 de 2');
  ok((await e.locator('.msj-pop-x').innerText()).includes('técnico de la campana'), 'después el mensaje para el local');
  await shot(e, '02-aviso-segundo');
  await e.getByRole('button', { name: 'Leído', exact: true }).click();
  await e.waitForSelector('dialog.msj-pop', { state: 'detached' });
  const leidos = db.mensajes.filter(m => m.autor_rol === 'gerencia' && (m.local_id === L1 || m.local_id === null)).map(m => m.mensaje_lecturas.find(l => l.local_id === L1));
  ok(leidos.every(l => l && l.leido_en && l.leido_por === 'Ruth Coronel'), 'los dos quedan leídos por Ruth Coronel');
  ok(await e.locator('[data-acceso="mensajes"]').count() === 1, 'Hoy tiene el acceso a Mensajes');
  // Chat del encargado
  await e.goto(BASE + '#/mensajes');
  await e.waitForSelector('.msj-b');
  await e.waitForSelector('#splash', { state: 'detached', timeout: 10000 }).catch(() => {});
  ok(await e.locator('dialog.msj-pop').count() === 0, 'sin pendientes no vuelve a salir el aviso');
  ok((await e.locator('.msj-top').innerText()).includes('Gerencia'), 'el encargado tiene un solo chat, con gerencia');
  ok(!(await e.locator('.msj-hilo').innerText()).includes('leche'), 'no ve los mensajes de otros locales');
  ok(await e.locator('.msj-b.is-mio [data-tilde="leido"]').count() === 1, 'su mensaje que gerencia leyó tiene ✓✓ azul');
  await e.getByLabel('Mensaje').fill('Perfecto, la dejamos despejada desde las 8.');
  await e.getByRole('button', { name: 'Mandar' }).click();
  await e.waitForSelector('.msj-b.is-mio >> text=despejada desde las 8');
  const resp = db.mensajes.find(m => m.texto.includes('despejada desde las 8'));
  ok(resp && resp.local_id === L1 && resp.autor_rol === 'encargado' && resp.autor_nombre === 'Ruth Coronel', 'la respuesta se guarda con local y firma');
  ok(await e.locator('.msj-b.is-mio').last().locator('[data-tilde="enviado"]').count() === 1, 'la respuesta nueva tiene un tilde (enviado)');
  await shot(e, '03-chat-encargado');
  await e.goto(BASE + '#/mas');
  await e.waitForSelector('.mas-link[data-nav="mensajes"]');
  ok(await e.locator('.mas-link[data-nav="notas"]').count() === 0, 'Notas ya no está en Más');
  await e.goto(BASE + '#/notas');
  await e.waitForFunction(() => location.hash === '#/mensajes');
  ok(true, '#/notas lleva a Mensajes');
  await cE.close();

  // ===== Gerencia · iPhone =====
  const { c: cG, p: g } = await nuevo(IPHONE, U_GER);
  await g.goto(BASE + '#/mensajes');
  await g.waitForSelector('.msj-chat');
  await g.waitForSelector('#splash', { state: 'detached', timeout: 10000 }).catch(() => {});
  ok(await g.locator('.msj-chat').count() === 4, 'chats: A todos + los 3 locales con encargado (sin Depósito)');
  ok(await g.locator('.msj-chat[data-chat="loc-tre"] .msj-badge').innerText() === '1', 'Trento con 1 sin leer');
  // El punto de mensajes nuevos de gerencia va en la pestaña Locales (#/red; antes Más) y la pestaña queda marcada.
  await g.waitForFunction(() => document.documentElement.dataset.msjNuevos, null, { timeout: 5000 }).catch(() => {});
  ok(await g.evaluate(() => getComputedStyle(document.querySelector('.tab[data-nav="red"]'), '::after').content) === '""' && await g.locator('.tab[data-nav="mas"]').count() === 0, 'gerencia: punto de mensajes nuevos en Locales');
  ok(await g.locator('.tab[aria-current="page"]').getAttribute('data-nav') === 'red', 'gerencia: Mensajes queda dentro de Locales');
  ok(await g.locator('.msj-chat[data-chat="todos"] [data-tilde="entregado"]').count() === 1, 'A todos: ✓✓ gris (a Brooklyn le llegó pero no lo leyó)');
  ok(await g.locator('.msj-chat[data-chat="loc-umo"] .msj-prev-t').innerText().then(t => t.includes('despejada')), 'Umo muestra la respuesta de Ruth');
  await g.waitForTimeout(300);
  await shot(g, '04-gerencia-chats');
  await g.locator('.msj-chat[data-chat="loc-umo"]').click();
  await g.waitForSelector('.msj-top >> text=Umo Grill');
  await g.waitForSelector('.msj-b');
  ok(await g.locator('.msj-b.is-mio [data-tilde="leido"]').count() >= 2, 'los mensajes a Umo tienen ✓✓ azul');
  ok((await g.locator('.msj-hilo').innerText()).includes('Leyó Ruth Coronel'), 'dice quién lo leyó');
  ok((await g.locator('.msj-hilo').innerText()).includes('A todos los locales'), 'el de todos aparece en el chat del local, marcado');
  await g.waitForTimeout(300);
  ok(!!db.mensajes.find(m => m.texto.includes('desde las 8')).leido_en, 'abrir el chat marca leída la respuesta del local');
  await shot(g, '05-gerencia-chat-umo');
  await g.goto(BASE + '#/mensajes/todos');
  await g.waitForSelector('.msj-b.is-mio');
  ok((await g.locator('.msj-b-cuenta').first().innerText()) === 'Leído 2 de 3', 'en A todos: "Leído 2 de 3"');
  await g.locator('.msj-b.is-mio').first().click();
  await g.waitForSelector('dialog[open] .msj-info');
  const info = await g.locator('dialog[open] .msj-info').innerText();
  ok(info.includes('Leído en 2 de 3 locales') && info.includes('Leído por Ruth Coronel') && info.includes('Leído por Angelica') && info.includes('todavía no lo leyó'), 'info: local por local, quién y cuándo');
  await g.waitForTimeout(500);
  await shot(g, '06-gerencia-info-todos');
  await g.keyboard.press('Escape');
  await g.goto(BASE + '#/mensajes/loc-tre');
  await g.waitForSelector('.msj-b');
  await g.getByLabel('Mensaje').fill('Gracias Angelica. Avisame cuando llegue así lo marco.');
  await g.getByRole('button', { name: 'Mandar' }).click();
  await g.waitForSelector('.msj-b.is-mio >> text=Avisame cuando llegue');
  const ng = db.mensajes.find(m => m.texto.startsWith('Gracias Angelica'));
  ok(ng && ng.local_id === L2 && ng.autor_rol === 'gerencia' && ng.autor_nombre === 'Jacobo', 'gerencia manda a un local');
  ok(!!db.mensajes.find(m => m.texto.includes('leche')).leido_en, 'la de Trento quedó leída al abrir');
  await shot(g, '07-gerencia-chat-trento');
  await cG.close();

  // ===== Gerencia · PC =====
  const { c: cP, p: pc } = await nuevo({ viewport: { width: 1366, height: 860 }, colorScheme: 'light' }, U_GER);
  await pc.goto(BASE + '#/mensajes/loc-umo');
  await pc.waitForSelector('.msj-b');
  await pc.waitForSelector('#splash', { state: 'detached', timeout: 10000 }).catch(() => {});
  await pc.waitForTimeout(300);
  await shot(pc, '08-gerencia-pc');
  await cP.close();

  await browser.close(); srv.close();
  if (errores.length) { console.log('\nErrores de consola/página:'); errores.forEach(x => console.log(' - ' + x)); fallas += errores.length; }
  console.log(`\n${fallas ? fallas + ' FALLA(S)' : 'Todo OK'} · capturas en ${OUT}`);
  process.exit(fallas ? 1 : 0);
})().catch(err => { console.error('ERROR:', err); process.exit(1); });
