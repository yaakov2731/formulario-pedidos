#!/usr/bin/env node
// Prueba de punta a punta (manual, no corre en CI): el encargado marca lo que llegó (#/llego, SQL 0034) y gerencia cierra
// los pedidos viejos que nadie marcó. Servidor estático y API de Supabase mockeada con Playwright, reloj fijo.
//   * Hoy: "Llegó mercadería" (proveedor que entrega hoy) y "Pedidos sin marcar" (de días anteriores) → #/llego.
//   * #/llego: lista por proveedor, los de hoy primero; detalle con Llegó / Llegó menos / No vino; "Llegó todo" o
//     "Guardar lo que llegó" → rpc recibir_pedido_local con las cantidades; sin el SQL 0034, mensaje claro.
//   * Pedidos (encargado): "En camino" primero con botón "Llegó".
//   * Gerencia · Recibir: aviso de pedidos enviados hace más de 5 días y confirmación propia → cerrar_pedidos_viejos.
// Capturas a 390 px (escala 2). Uso: node scripts/e2e-llego.js [carpeta-de-capturas]
//   ANTES=1 node scripts/e2e-llego.js <carpeta>  → solo Hoy y Pedidos del encargado (para comparar con el código viejo).
//   STOCK_ROOT=<carpeta del repo> sirve otra copia del repo (p. ej. un worktree de main).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (_e) { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.resolve(process.env.STOCK_ROOT || path.join(__dirname, '..'));
const ANTES = !!process.env.ANTES;
const OUT = path.resolve(process.argv[2] || (ANTES ? '/mnt/project-files/llego/antes' : '/mnt/project-files/llego/despues'));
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

// ---------- datos ----------
const L1 = 'loc-umo', L3 = 'loc-tre';
const U_ENC = 'usr-enc', U_GER = 'usr-ger';
const PV = { barcena: 'prv-barcena', florida: 'prv-florida', martin: 'prv-martin' };
const LOCALES = [
  { id: L1, codigo: 'UMO', nombre: 'Umo Grill', encargados: ['Lucas'], activo: true },
  { id: L3, codigo: 'TRE', nombre: 'Trento Café', encargados: ['Angelica'], activo: true }
];
const PROVS = [
  { id: PV.barcena, nombre: 'Barcena', whatsapp: '', dias_entrega: 'Lunes y miércoles', corte: null, tiene_minimo: false, activo: true },
  { id: PV.florida, nombre: 'Distribuidora Florida', whatsapp: '', dias_entrega: 'Sábado', corte: 'Miércoles', tiene_minimo: false, activo: true },
  { id: PV.martin, nombre: 'Martín De Ridder', whatsapp: '', dias_entrega: 'Martes y viernes', corte: null, tiene_minimo: true, activo: true }
];
let seq = 0;
const prod = (nombre, cat, uu, local, prov) => ({ id: 'p' + (++seq), codigo: 'X-' + seq, nombre, local_id: local, categoria: cat, unidad_compra: uu, unidad_uso: uu, factor_conversion: 1, proveedor_id: prov, par: null, es_elaborado: false, activo: true, oculto: false, lugar: 'Cocina', orden_lugar: seq });
const P = {
  limon: prod('Limones', 'Verdulería', 'kg', L1, PV.barcena),
  papas: prod('Papas', 'Verdulería', 'kg', L1, PV.barcena),
  cebolla: prod('Cebolla', 'Verdulería', 'kg', L1, PV.barcena),
  nalga: prod('Nalga', 'Carnes', 'kg', L1, PV.martin),
  coca: prod('Coca-Cola 500 ml', 'Bebidas', 'unidad', L1, PV.florida),
  cafe: prod('Café en grano', 'Café', 'kg', L3, PV.barcena)
};
const it = (id, p, q, extra = {}) => ({ id, producto_id: p.id, cantidad_pedida: q, cantidad_recibida: null, excluido: false, agregado: false, no_vino: false, ...extra });
// Lunes 23/11/2026, 11 h: Barcena entrega hoy; Martín (martes y viernes) tenía que haber llegado el viernes 13.
const LUNES = new Date('2026-11-23T11:00:00-03:00');
function crearDb() {
  return {
    log: [], rpc: [], movs: [],
    hoja: [{ id: 'h1', local_id: L1, fecha: '2026-11-23', sector: 'Cocina', producto_id: P.limon.id, tipo: 'apertura', cantidad: 2, otro: null, quien: 'Lucas', creado_en: '2026-11-23T12:05:00Z' }],
    ordenes: [
      { id: 'o-bar', local_id: L1, proveedor_id: PV.barcena, estado: 'enviada', creado_en: '2026-11-21T15:00:00Z', cargado_por_nombre: 'Lucas', nota: null,
        orden_items: [it('i-lim', P.limon, 4), it('i-pap', P.papas, 10), it('i-ceb', P.cebolla, 6), it('i-nal-x', P.nalga, 2, { excluido: true })] },
      { id: 'o-mar', local_id: L1, proveedor_id: PV.martin, estado: 'enviada', creado_en: '2026-11-12T15:00:00Z', cargado_por_nombre: 'Lucas', nota: null, orden_items: [it('i-nal', P.nalga, 5)] },
      { id: 'o-flo', local_id: L1, proveedor_id: PV.florida, estado: 'parcial', creado_en: '2026-11-18T15:00:00Z', cargado_por_nombre: 'Lucas', nota: null, orden_items: [it('i-coc', P.coca, 48, { cantidad_recibida: 24 })] },
      { id: 'o-bor', local_id: L1, proveedor_id: PV.florida, estado: 'borrador', creado_en: '2026-11-23T12:30:00Z', cargado_por_nombre: 'Lucas', nota: null, orden_items: [it('i-bor', P.coca, 24)] },
      { id: 'o-rec', local_id: L1, proveedor_id: PV.barcena, estado: 'recibida', creado_en: '2026-11-16T15:00:00Z', cargado_por_nombre: 'Lucas', nota: null, orden_items: [it('i-rec', P.papas, 8, { cantidad_recibida: 8 })] },
      // Otro local, viejo (para el aviso de gerencia).
      { id: 'o-tre', local_id: L3, proveedor_id: PV.barcena, estado: 'enviada', creado_en: '2026-11-14T15:00:00Z', cargado_por_nombre: 'Angelica', nota: null, orden_items: [it('i-caf', P.cafe, 3)] }
    ]
  };
}

function jwt(sub) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 30 * 86400 })}.firma`;
}
function sesion(sub) {
  return { access_token: jwt(sub), token_type: 'bearer', expires_in: 2592000, expires_at: Math.floor(Date.now() / 1000) + 30 * 86400, refresh_token: 'r-' + sub,
    user: { id: sub, aud: 'authenticated', role: 'authenticated', email: 'x@x', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
}
const subDe = (req) => { try { return JSON.parse(Buffer.from((req.headers().authorization || '').replace('Bearer ', '').split('.')[1], 'base64url').toString()).sub; } catch (_e) { return null; } };
const filtro = (rows, q) => {
  let r = rows;
  for (const [k, v] of q.entries()) {
    if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
    if (v.startsWith('eq.')) r = r.filter(x => String(x[k]) === v.slice(3));
    else if (v.startsWith('neq.')) r = r.filter(x => String(x[k]) !== v.slice(4));
    else if (v.startsWith('gte.')) r = r.filter(x => String(x[k]) >= v.slice(4));
    else if (v.startsWith('lte.')) r = r.filter(x => String(x[k]) <= v.slice(4));
    else if (v.startsWith('lt.')) r = r.filter(x => String(x[k]) < v.slice(3));
    else if (v.startsWith('in.(')) { const l = v.slice(4, -1).split(',').map(s => s.replace(/^"|"$/g, '')); r = r.filter(x => l.includes(String(x[k]))); }
  }
  return r;
};

// Lo mismo que recibir_pedido_local (0034), sobre la base del mock.
function recibirMock(db, b) {
  const o = db.ordenes.find(x => x.id === b.p_orden);
  if (!o || !['enviada', 'parcial'].includes(o.estado)) return { status: 400, body: { code: 'P0001', message: 'El pedido no está esperando mercadería' } };
  for (const x of b.p_items || []) {
    const i = o.orden_items.find(y => y.id === x.orden_item_id);
    if (!i) return { status: 400, body: { code: 'P0001', message: 'Solo se puede marcar lo que estaba en el pedido' } };
    if (x.no_vino) i.no_vino = true;
    if (x.cantidad_recibida > 0) { i.cantidad_recibida = (i.cantidad_recibida || 0) + x.cantidad_recibida; db.movs.push({ local_id: o.local_id, producto_id: i.producto_id, tipo: 'recepcion', cantidad: x.cantidad_recibida, creado_en: new Date().toISOString() }); }
  }
  if (b.p_cerrar) for (const i of o.orden_items) if (!i.excluido && (i.cantidad_recibida || 0) < i.cantidad_pedida) i.no_vino = true;
  o.estado = o.orden_items.filter(i => !i.excluido).every(i => i.no_vino || (i.cantidad_recibida || 0) >= i.cantidad_pedida) ? 'recibida' : 'parcial';
  return { status: 200, body: o.estado };
}

const errores = [];
function montarApi(ctx, db, { sin0034 = false, fallaUnaVez = false } = {}) {
  let fallo = false;
  return ctx.route(SB + '/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url()); const q = u.searchParams;
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const sub = subDe(req); const rol = sub === U_GER ? 'gerencia' : 'encargado';
    const t = u.pathname.replace('/rest/v1/', '');
    const body = () => { try { return JSON.parse(req.postData() || '{}'); } catch (_e) { return {}; } };
    db.log.push({ t, rol, m: req.method() });
    if (u.pathname === '/auth/v1/user') return json(sesion(sub || U_ENC).user);
    if (u.pathname === '/auth/v1/token') return json(sesion(U_ENC));
    if (t === 'perfiles') return json(rol === 'gerencia' ? [{ id: U_GER, nombre: 'Jacobo', rol: 'gerencia', local_id: null }] : [{ id: sub, nombre: 'Umo', rol: 'encargado', local_id: L1 }]);
    if (t === 'locales') return json(filtro(LOCALES, q));
    if (t === 'proveedores_basico' || t === 'proveedores') return json(PROVS);
    if (t === 'productos') return json(filtro(Object.values(P).filter(p => rol === 'gerencia' || p.local_id === L1), q));
    if (t === 'precio_actual') return json(rol === 'gerencia' ? Object.values(P).map(p => ({ producto_id: p.id, precio: 1000 })) : []);
    if (t === 'hoja_movs') return json(filtro(db.hoja, q));
    if (t === 'movimientos') return json(filtro(db.movs, q));
    if (t === 'ordenes_compra' && req.method() === 'GET') {
      let r = filtro(db.ordenes, q); if (rol === 'encargado') r = r.filter(o => o.local_id === L1);
      return json(JSON.parse(JSON.stringify(r)));
    }
    if (t === 'rpc/recibir_pedido_local') {
      const b = body(); db.rpc.push({ fn: 'recibir_pedido_local', ...b });
      if (sin0034) return json({ code: 'PGRST202', message: 'Could not find the function public.recibir_pedido_local(p_cerrar, p_items, p_orden) in the schema cache' }, 404);
      if (fallaUnaVez && !fallo) { fallo = true; return json({ message: 'Failed to fetch' }, 503); }
      const r = recibirMock(db, b); return json(r.body, r.status);
    }
    if (t === 'rpc/cerrar_pedidos_viejos') {
      const b = body(); db.rpc.push({ fn: 'cerrar_pedidos_viejos', ...b });
      if (rol !== 'gerencia') return json({ code: '42501', message: 'Solo gerencia' }, 403);
      let n = 0; for (const o of db.ordenes) if ((b.p_ids || []).includes(o.id) && o.estado === 'enviada') { o.estado = 'recibida'; for (const i of o.orden_items) if (!i.excluido) i.cantidad_recibida = i.cantidad_pedida; n++; }
      return json(n);
    }
    if (['stock_actual', 'producciones', 'notas', 'mensajes', 'conteos', 'precios', 'facturas_locales', 'facturas_pendientes', 'destinos', 'recepciones'].includes(t)) return json([]);
    if (t === 'rpc/tablero') return json(null);
    errores.push('mock: ruta no prevista ' + req.method() + ' ' + u.pathname + ' (' + rol + ')');
    return json({ message: 'mock: ruta no prevista ' + t }, 404);
  });
}

let fallas = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fallas++; };
const limpiar = (p) => p.evaluate(() => { const s = document.getElementById('splash'); if (s) s.remove(); });
const shot = async (p, n, { toasts = false, full = false } = {}) => {
  await limpiar(p);
  if (!toasts) await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  await p.waitForTimeout(300);
  return p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: full });
};
const texto = async (p, sel) => (await p.locator(sel).allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());

(async () => {
  const srv = await servidor();
  const BASE = `http://127.0.0.1:${srv.address().port}/stock/`;
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const abrir = async (sub, db, ruta = '', opc = {}) => {
    const c = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'America/Argentina/Buenos_Aires', locale: 'es-AR', colorScheme: 'dark', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await montarApi(c, db, opc);
    await c.addInitScript(([s, nombre]) => {
      if (sessionStorage.getItem('e2e-init')) return;
      sessionStorage.setItem('e2e-init', '1');
      localStorage.setItem('stock-auth', JSON.stringify(s));
      localStorage.setItem('stock:nombre', JSON.stringify(nombre));
    }, [sesion(sub), sub === U_GER ? 'Jacobo' : 'Lucas']);
    const p = await c.newPage();
    await p.clock.setFixedTime(LUNES);
    p.on('pageerror', e => errores.push(`pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|favicon|503|404/i.test(m.text())) errores.push(`console: ${m.text()}`); });
    await p.goto(BASE + ruta);
    return { c, p };
  };

  if (ANTES) {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/hoy');
    await p.waitForSelector('.hoy-a');
    await shot(p, '01-hoy-encargado', { full: true });
    console.log('Hoy (antes): ' + (await texto(p, '[data-tarea]')).join(' / '));
    await p.goto(BASE + '#/mis-pedidos'); await p.waitForSelector('.ped, .empty, .mis-vacio');
    await shot(p, '02-pedidos-encargado', { full: true });
    console.log('Pedidos (antes): ' + (await texto(p, '.ped .ped-b')).join(' / '));
    await c.close(); await browser.close(); srv.close();
    console.log('Capturas del antes en ' + OUT);
    return;
  }

  // ===== 1) Encargado: Hoy → Llegó mercadería → Llegó todo =====
  {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/hoy');
    await p.waitForSelector('.hoy-a');
    const tareas = await p.locator('[data-tarea]').evaluateAll(xs => xs.map(x => x.getAttribute('data-tarea')));
    ok(tareas.includes('llego') && tareas.includes('sin-marcar'), 'Hoy: tareas "llego" y "sin-marcar" · ' + tareas.join(','));
    const tl = (await texto(p, '[data-tarea="llego"]'))[0] || '';
    ok(/^(Ahora|Servicio) Llegó mercadería/.test(tl) && /Barcena llega hoy · marcá lo que vino/.test(tl), 'Hoy: "Llegó mercadería · Barcena llega hoy · marcá lo que vino" · ' + tl);
    ok(await p.locator('[data-tarea="llego"]').getAttribute('href') === '#/llego' && await p.locator('[data-tarea="sin-marcar"]').getAttribute('href') === '#/llego', 'Hoy: las dos tareas van a #/llego');
    const ts = (await texto(p, '[data-tarea="sin-marcar"]'))[0] || '';
    ok(/^(Ahora|Servicio) Pedidos sin marcar/.test(ts) && /\b1\b/.test(ts), 'Hoy: "Pedidos sin marcar" con la cantidad (1: Martín) · ' + ts);
    ok(!/factura/i.test(tl), 'Hoy: la tarea ya no pide la factura');
    ok(!/\$|precio|costo/i.test(await p.locator('#view').innerText()), 'Hoy: sin plata ni precios');
    await shot(p, '01-hoy', { full: true });

    await p.locator('[data-tarea="llego"]').click();
    await p.waitForSelector('.llego-lista');
    ok(await p.evaluate(() => location.hash) === '#/llego' && await p.locator('.tab.is-active').textContent() === 'Hoy', '#/llego vive en la pestaña Hoy');
    ok(await p.locator('.volver-hoy').count() === 1, '#/llego tiene "‹ Hoy"');
    const orden = await p.locator('[data-orden]').evaluateAll(xs => xs.map(x => x.getAttribute('data-orden')));
    ok(orden.join(',') === 'o-bar,o-flo,o-mar', 'lista: lo que llega hoy primero, después los demás en camino · ' + orden.join(','));
    ok(!orden.includes('o-bor') && !orden.includes('o-rec'), 'lista: ni borradores ni recibidos');
    const fb = (await texto(p, '[data-orden="o-bar"]'))[0] || '';
    ok(/Barcena/.test(fb) && /Pedido el sáb 21\/11/.test(fb) && /3 productos/.test(fb), 'lista: proveedor, "Pedido el sáb 21/11" y 3 productos (sin el destildado) · ' + fb);
    const ff = (await texto(p, '[data-orden="o-flo"]'))[0] || '';
    ok(/Llegó incompleto · falta 1/.test(ff), 'lista: el parcial dice "Llegó incompleto · falta 1" · ' + ff);
    ok(!/\$|precio|costo/i.test(await p.locator('#view').innerText()), 'lista: sin plata ni precios');
    await shot(p, '02-lista', { full: true });

    await p.locator('[data-orden="o-bar"]').click();
    await p.waitForSelector('.llego-det[data-orden="o-bar"]');
    const items = await p.locator('.llego-it').evaluateAll(xs => xs.map(x => x.getAttribute('data-item')));
    ok(items.join(',') === 'i-ceb,i-lim,i-pap', 'detalle: los productos pedidos (sin el destildado), por nombre · ' + items.join(','));
    { const q = (await texto(p, '.llego-it[data-item="i-lim"] .llego-q'))[0], l = (await texto(p, '.llego-it[data-item="i-lim"] .llego-l'))[0]; ok(q.toLowerCase() === 'pedido 4 kg' && l.toLowerCase() === 'llegó 4 kg', 'detalle: "Pedido 4 kg" y "Llegó 4 kg" · ' + q + ' / ' + l); }
    ok(await p.locator('.llego-it[data-item="i-lim"] .llego-ic[data-estado="llego"]').count() === 1 && (await texto(p, '.llego-faltan'))[0] === 'No falta nada', 'arranca todo como Llegó (ícono verde) y la barra dice "No falta nada"');
    ok(await p.locator('.llego-barra a.llego-remito[href="#/subir-factura"]').count() === 1, 'barra de abajo con "Foto del remito" → #/subir-factura');
    ok((await texto(p, '.llego-it[data-item="i-lim"] [data-op]')).join('|') === 'Llegó|Llegó menos|No vino', 'detalle: tres opciones Llegó · Llegó menos · No vino');
    ok(await p.locator('.llego-it [data-op="llego"][aria-pressed="true"]').count() === 3, 'detalle: "Llegó" marcado por defecto');
    const btn = p.locator('[data-accion="guardar"]');
    ok((await btn.innerText()).trim() === 'Llegó todo', 'botón principal "Llegó todo" si no se tocó nada');
    await shot(p, '03-detalle', { full: true });
    await btn.click();
    await p.waitForSelector('.toast');
    ok(/Listo, quedó en el stock/.test(await p.locator('.toast').first().innerText()), 'toast "Listo, quedó en el stock"');
    const r = db.rpc.find(x => x.fn === 'recibir_pedido_local');
    const items1 = r ? r.p_items.map(x => `${x.orden_item_id}:${x.cantidad_recibida}${x.no_vino ? ':no' : ''}`).sort().join(',') : '';
    ok(r && r.p_orden === 'o-bar' && items1 === 'i-ceb:6,i-lim:4,i-pap:10' && !r.p_cerrar && !JSON.stringify(r).includes('precio'), 'rpc recibir_pedido_local con lo pedido y sin precio · ' + items1);
    await p.waitForSelector('.llego-lista');
    ok(await p.evaluate(() => location.hash) === '#/llego' && await p.locator('[data-orden="o-bar"]').count() === 0, 'vuelve a la lista y Barcena ya no está');
    ok(await p.locator('a.llego-factura[href="#/subir-factura"]').count() === 1, 'después de recibir: enlace opcional "Subir foto de la factura"');
    await shot(p, '05-listo', { full: true, toasts: true });
    // Hoy: la tarea de hoy queda tildada.
    await p.goto(BASE + '#/hoy'); await p.waitForSelector('.hoy-a');
    ok(await p.locator('[data-tarea="llego"]').count() === 0 && (await texto(p, '[data-hecho]')).some(x => /^Llegó mercadería/.test(x)), 'Hoy: "Llegó mercadería" tildada cuando no quedan pedidos de hoy');
    await c.close();
  }

  // ===== 2) Llegó menos y No vino → payload; parcial y "Lo que falta no va a venir" =====
  {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/llego/o-bar');
    await p.waitForSelector('.llego-det[data-orden="o-bar"]');
    await p.locator('.llego-it[data-item="i-pap"] [data-op="no"]').click();
    await p.locator('.llego-it[data-item="i-lim"] [data-op="menos"]').click();
    const st = p.locator('.llego-it[data-item="i-lim"] .stepper');
    ok(await st.count() === 1, '"Llegó menos" abre el stepper de cantidad');
    ok(await st.locator('.step-val').inputValue() === '3', 'stepper arranca en uno menos de lo pedido (3 de 4)');
    await st.locator('.step-btn').first().click();
    ok(await st.locator('.step-val').inputValue() === '2', 'stepper baja a 2');
    ok((await p.locator('[data-accion="guardar"]').innerText()).trim() === 'Guardar lo que llegó', 'con cambios el botón dice "Guardar lo que llegó"');
    ok((await p.locator('.llego-it[data-item="i-lim"] .llego-ic').innerText()).trim() === '−2' && await p.locator('.llego-it[data-item="i-pap"] .llego-ic[data-estado="no"]').count() === 1 && (await texto(p, '.llego-faltan'))[0] === 'Faltan 2', 'íconos: ámbar "−2" en limones, rojo en papas; barra "Faltan 2"');
    await shot(p, '04-llego-menos', { full: true });
    await p.locator('[data-accion="guardar"]').click();
    await p.waitForSelector('.llego-lista');
    const r = db.rpc.filter(x => x.fn === 'recibir_pedido_local')[0];
    const items1 = r ? r.p_items.map(x => `${x.orden_item_id}:${x.cantidad_recibida}${x.no_vino ? ':no' : ''}`).sort().join(',') : '';
    ok(items1 === 'i-ceb:6,i-lim:2,i-pap:0:no', 'payload: cebolla 6, limones 2, papas 0 con no_vino · ' + items1);
    const fb = (await texto(p, '[data-orden="o-bar"]'))[0] || '';
    ok(/Llegó incompleto · falta 1/.test(fb), 'queda "Llegó incompleto · falta 1" (los limones) · ' + fb);
    await p.locator('[data-orden="o-bar"]').click();
    await p.waitForSelector('.llego-det[data-orden="o-bar"]');
    ok((await p.locator('.llego-it').evaluateAll(xs => xs.map(x => x.getAttribute('data-item')))).join(',') === 'i-lim', 'detalle del parcial: solo lo que falta');
    ok((await texto(p, '.llego-it[data-item="i-lim"] .llego-q'))[0].toLowerCase() === 'falta 2 kg', 'detalle del parcial: "Falta 2 kg"');
    await p.locator('[data-accion="cerrar-falta"]').click();
    await p.waitForSelector('.llego-lista');
    const r2 = db.rpc.filter(x => x.fn === 'recibir_pedido_local')[1];
    ok(r2 && r2.p_cerrar === true && r2.p_items.length === 0, '"Lo que falta no va a venir" → p_cerrar sin ítems');
    ok(await p.locator('[data-orden="o-bar"]').count() === 0 && db.ordenes.find(o => o.id === 'o-bar').estado === 'recibida', 'el pedido queda recibido y sale de la lista');
    // Si falla la red: banner, no se pierde lo tocado, el botón vuelve.
    await c.close();
  }

  // ===== 3) Error al guardar: banner, lo tocado sigue; sin SQL 0034: mensaje claro =====
  {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/llego/o-bar', { fallaUnaVez: true });
    await p.waitForSelector('.llego-det');
    await p.locator('.llego-it[data-item="i-pap"] [data-op="no"]').click();
    await p.locator('[data-accion="guardar"]').click();
    await p.waitForSelector('.llego-err .banner');
    ok(await p.locator('.llego-it[data-item="i-pap"] [data-op="no"][aria-pressed="true"]').count() === 1 && !(await p.locator('[data-accion="guardar"]').isDisabled()), 'falla al guardar: banner, lo tocado sigue y el botón vuelve a andar');
    await p.locator('[data-accion="guardar"]').click();
    await p.waitForSelector('.llego-lista');
    ok(db.rpc.filter(x => x.fn === 'recibir_pedido_local').length === 2, 'reintento guarda (una sola recepción buena)');
    await c.close();
  }
  {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/llego/o-bar', { sin0034: true });
    await p.waitForSelector('.llego-det');
    const btn = p.locator('[data-accion="guardar"]');
    await btn.click();
    await p.waitForSelector('.llego-err .banner');
    const msg = await p.locator('.llego-err .banner').innerText();
    ok(/Para marcar lo que llegó falta pegar el SQL 0034_recibir_encargado\.sql en Supabase\./.test(msg), 'sin SQL 0034: mensaje claro · ' + msg.trim());
    ok(db.ordenes.find(o => o.id === 'o-bar').estado === 'enviada', 'sin SQL 0034: el pedido sigue en camino');
    await c.close();
  }
  // Sin pedidos en camino: estado vacío.
  {
    const db = crearDb(); db.ordenes = db.ordenes.filter(o => !['enviada', 'parcial'].includes(o.estado));
    const { c, p } = await abrir(U_ENC, db, '#/llego');
    await p.waitForSelector('.llego-lista');
    ok(/No hay pedidos en camino/.test(await p.locator('.llego-lista').innerText()), 'sin pedidos: "No hay pedidos en camino"');
    await p.goto(BASE + '#/hoy'); await p.waitForSelector('.hoy-a');
    ok(await p.locator('[data-tarea="llego"], [data-tarea="sin-marcar"]').count() === 0, 'Hoy sin pedidos en camino: no aparece la tarea');
    await c.close();
  }

  // ===== 4) Pedidos del encargado =====
  {
    const db = crearDb();
    const { c, p } = await abrir(U_ENC, db, '#/mis-pedidos');
    await p.waitForSelector('.ped');
    const est = await texto(p, '.ped .estado');
    const llegar = await texto(p, '.mis-llegar .ped .estado');
    ok(llegar.length === 3 && llegar.every(x => /En camino|Llegó incompleto/.test(x)) && est.slice(0, 3).join('|') === llegar.join('|'), 'Pedidos: "Por llegar" primero (en camino e incompletos) · ' + est.join('|'));
    ok(est.includes('Para aprobar') && est.includes('Llegó incompleto') && est.includes('En camino'), 'Pedidos: estados con las mismas palabras que gerencia · ' + est.join('|'));
    ok(await p.locator('.ped a[data-llego="o-bar"]').count() === 1 && await p.locator('.ped a[data-llego="o-mar"]').count() === 1 && await p.locator('.ped a[data-llego="o-bor"]').count() === 0, 'Pedidos: botón "Llegó" solo en los en camino');
    ok(await p.locator('.ped a[data-llego="o-bar"]').getAttribute('href') === '#/llego/o-bar' && (await p.locator('.ped a[data-llego="o-bar"]').innerText()).trim() === 'Llegó', 'Pedidos: "Llegó" abre #/llego/<id>');
    await shot(p, '06-pedidos', { full: true });
    await p.locator('.ped a[data-llego="o-mar"]').click();
    await p.waitForSelector('.llego-det[data-orden="o-mar"]');
    ok(await p.locator('.tab.is-active').textContent() === 'Hoy', 'Llegó desde Pedidos abre el detalle');
    await c.close();
  }

  // ===== 5) Gerencia: pedidos viejos =====
  {
    const db = crearDb();
    const { c, p } = await abrir(U_GER, db, '#/recibir');
    await p.waitForSelector('.rec-viejos');
    const av = (await p.locator('.rec-viejos').innerText()).replace(/\s+/g, ' ');
    ok(/2 pedidos enviados hace más de 5 días sin marcar como recibidos/.test(av), 'gerencia: aviso "2 pedidos enviados hace más de 5 días…" (o-mar y o-tre; o-bar es reciente) · ' + av);
    ok(/suma lo pedido al stock/i.test(av), 'gerencia: el aviso explica que suma lo pedido al stock');
    await p.locator('[data-accion="viejos"]').click();
    await p.waitForSelector('dialog[open] [data-accion="confirmar-viejos"]');
    const dl = (await p.locator('dialog[open]').innerText()).replace(/\s+/g, ' ');
    ok(/Umo Grill · 1 pedido/.test(dl) && /Trento Café · 1 pedido/.test(dl), 'confirmación propia con cuántos por local · ' + dl);
    await shot(p, '07-gerencia-viejos');
    await p.locator('dialog[open] [data-accion="confirmar-viejos"]').click();
    await p.waitForSelector('.rec-viejos', { state: 'detached' });
    const r = db.rpc.find(x => x.fn === 'cerrar_pedidos_viejos');
    ok(r && r.p_ids.slice().sort().join(',') === 'o-mar,o-tre', 'rpc cerrar_pedidos_viejos con los dos viejos · ' + (r ? r.p_ids.join(',') : ''));
    ok(db.ordenes.find(o => o.id === 'o-bar').estado === 'enviada', 'el pedido reciente no se toca');
    await c.close();
  }

  await browser.close(); srv.close();
  const err = errores.filter(e => !/Failed to fetch|503|PGRST202/.test(e));
  ok(!err.length, 'sin errores de página ni rutas del mock no previstas' + (err.length ? ' · ' + err.join(' | ') : ''));
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo OK');
  console.log('Capturas en ' + OUT);
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
