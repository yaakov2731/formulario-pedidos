#!/usr/bin/env node
// Prueba de punta a punta (manual, no corre en CI) del centro de control de gerencia (#/hoy, g-centro.js):
// barra Hoy · Compras · Stock · Plata · Locales (pestaña marcada en cada ruta), tabla "Cómo vienen los locales" con sus
// estados, cola "Para decidir" con el detalle al lado (1366) o abajo del ítem (390), aprobar con cantidad cambiada
// (PATCH orden_items y ordenes_compra), marcar pagada (rpc registrar_pago), recibido tal cual (rpc cerrar_pedidos_viejos)
// y cola vacía. API de Supabase mockeada y reloj fijo. Capturas a 390 y 1366 (escala 2).
// Uso: node scripts/e2e-centro.js [carpeta-de-capturas]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (_e) { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.join(__dirname, '..');
const OUT = path.resolve(process.argv[2] || '/mnt/project-files/centro-gerencia/despues');
const SB = 'https://zunyzlpzofbyqplgiupl.supabase.co';
const EXEC = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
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
const L1 = 'loc-umo', L2 = 'loc-shp', L3 = 'loc-tre', L4 = 'loc-gel';
const U_GER = 'usr-ger';
const TODOS_LOS_DIAS = [0, 1, 2, 3, 4, 5, 6];
const LOCALES = [
  { id: L1, codigo: 'UMO', nombre: 'Umo Grill', activo: true, dias_abre: TODOS_LOS_DIAS, avisos_whatsapp: ['+54 9 11 5555-0001'] },
  { id: L2, codigo: 'SHP', nombre: 'Shopping', activo: true, dias_abre: TODOS_LOS_DIAS },
  { id: L3, codigo: 'TRE', nombre: 'Trento Café', activo: true, dias_abre: TODOS_LOS_DIAS },
  { id: L4, codigo: 'GEL', nombre: 'Gelato', activo: true, dias_abre: [5, 6, 0] }
];
const PV = { barcena: 'prv-barcena', florida: 'prv-florida', martin: 'prv-martin' };
const PROVS = [
  { id: PV.barcena, nombre: 'Barcena', whatsapp: '', dias_entrega: 'Lunes y miércoles', corte: null, tiene_minimo: false, activo: true },
  { id: PV.florida, nombre: 'Distribuidora Florida', whatsapp: '', dias_entrega: 'Sábado', corte: 'Miércoles', tiene_minimo: false, activo: true },
  { id: PV.martin, nombre: 'Martín De Ridder', whatsapp: '', dias_entrega: 'Martes y viernes', corte: null, tiene_minimo: true, activo: true }
];
let seq = 0;
const prod = (nombre, cat, uu, local, prov) => ({ id: 'p' + (++seq), codigo: 'X-' + seq, nombre, local_id: local, categoria: cat, unidad_compra: uu, unidad_uso: uu, factor_conversion: 1, proveedor_id: prov, par: null, es_elaborado: false, activo: true, oculto: false, lugar: null, orden_lugar: seq });
const P = {
  coca: prod('Coca-Cola 500 ml', 'Bebidas', 'unidad', L1, PV.florida),
  limon: prod('Limones', 'Verdulería', 'kg', L1, PV.barcena),
  nalga: prod('Nalga', 'Carnes', 'kg', L1, PV.martin),
  papas: prod('Papas', 'Verdulería', 'kg', L1, PV.barcena),
  papel: prod('Papel higiénico', 'Limpieza', 'rollo', L2, PV.barcena),
  harina: prod('Harina 000', 'Almacén', 'bolsa', L3, PV.martin),
  aceite: prod('Aceite girasol', 'Almacén', 'bidón', L3, PV.martin)
};
const PRECIOS = { [P.coca.id]: 900, [P.limon.id]: 2000, [P.nalga.id]: 12000, [P.papas.id]: 900, [P.papel.id]: 450, [P.harina.id]: 9000, [P.aceite.id]: 5200 };

function jwt(sub) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 30 * 86400 })}.firma`;
}
function sesion(sub) {
  return { access_token: jwt(sub), token_type: 'bearer', expires_in: 2592000, expires_at: Math.floor(Date.now() / 1000) + 30 * 86400, refresh_token: 'r-' + sub,
    user: { id: sub, aud: 'authenticated', role: 'authenticated', email: 'x@x', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } };
}
const filtro = (rows, q) => {
  let r = rows;
  for (const [k, v] of q.entries()) {
    if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
    if (v.startsWith('eq.')) r = r.filter(x => String(x[k]) === v.slice(3));
    else if (v.startsWith('neq.')) r = r.filter(x => String(x[k]) !== v.slice(4));
    else if (v.startsWith('gte.')) r = r.filter(x => String(x[k]) >= v.slice(4));
    else if (v.startsWith('lte.')) r = r.filter(x => String(x[k]) <= v.slice(4));
    else if (v.startsWith('in.(')) { const l = v.slice(4, -1).split(',').map(x => x.replace(/^"|"$/g, '')); r = r.filter(x => l.includes(String(x[k]))); }
  }
  return r;
};

// tolerante: en la recorrida de pestañas cualquier tabla que no esté en el mock responde [] (lo que importa es la barra).
function montarApi(ctx, db, { tolerante = false } = {}) {
  return ctx.route(SB + '/**', async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const u = new URL(req.url()); const q = u.searchParams;
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const t = u.pathname.replace('/rest/v1/', '');
    const body = () => { try { return JSON.parse(req.postData() || 'null'); } catch (_e) { return null; } };
    db.log.push({ m: req.method(), t, q: u.search });
    if (u.pathname === '/auth/v1/user') return json(sesion(U_GER).user);
    if (u.pathname === '/auth/v1/token') return json(sesion(U_GER));
    if (t === 'perfiles') return json([{ id: U_GER, nombre: 'Jacobo', rol: 'gerencia', local_id: null }]);
    if (t === 'locales') return json(filtro(db.locales || LOCALES, q));
    if (t === 'proveedores_basico' || t === 'proveedores') return json(PROVS);
    if (t === 'productos') return json(filtro(Object.values(P), q));
    if (t === 'stock_actual') return json([]);
    if (t === 'precio_actual') return json(Object.entries(PRECIOS).map(([producto_id, precio]) => ({ producto_id, precio })));
    if (t === 'hoja_movs') return json(filtro(db.hoja, q));
    if (t === 'movimientos') return json(filtro(db.movs, q));
    if (t === 'ordenes_compra') {
      if (req.method() === 'PATCH') {
        const id = (q.get('id') || '').replace('eq.', ''); const b = body();
        db.patchOrd.push({ id, ...b });
        const o = db.ordenes.find(x => x.id === id); if (o) Object.assign(o, b);
        return json([{ id }]);
      }
      return json(filtro(db.ordenes, q).map(o => ({ ...o, orden_items: o.orden_items || [] })));
    }
    if (t === 'orden_items') {
      const id = (q.get('id') || '').replace('eq.', '');
      if (req.method() === 'PATCH') { db.patchItem.push({ id, ...body() }); return json([{ id }]); }
      if (req.method() === 'DELETE') { db.delItem.push(id); return json([{ id }]); }
    }
    if (t === 'facturas_pendientes') return json(filtro(db.facturas, q));
    if (t === 'rpc/registrar_pago') { db.rpc.push({ fn: 'registrar_pago', ...body() }); return json('pago-1'); }
    if (t === 'rpc/cerrar_pedidos_viejos') {
      const b = body(); db.rpc.push({ fn: 'cerrar_pedidos_viejos', ...b });
      if (db.sin0034) return json({ code: 'PGRST202', message: 'Could not find the function public.cerrar_pedidos_viejos' }, 404);
      return json((b.p_ids || []).length);
    }
    if (t === 'mensajes' || t === 'precios' || t === 'conteos' || t === 'notas') return json([]);
    if (t === 'rpc/locales_con_encargado') return json([L1, L2, L3]);
    if (tolerante) return json(req.method() === 'GET' ? [] : null);
    errores.push('mock: ruta no prevista ' + req.method() + ' ' + u.pathname);
    return json({ message: 'mock: ruta no prevista ' + t }, 404);
  });
}

let errores = [];
let fallas = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fallas++; };
const limpiar = (p) => p.evaluate(() => { const s = document.getElementById('splash'); if (s) s.remove(); document.querySelectorAll('.toast').forEach(t => t.remove()); });
const shot = async (p, n, full = false) => { await limpiar(p); await p.waitForTimeout(250); return p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: full }); };
const texto = async (p, sel) => (await p.locator(sel).allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());

const MIER = new Date('2026-11-11T16:00:00-03:00');
const JUEV = new Date('2026-11-12T10:00:00-03:00');
const hoyM = '2026-11-11', ayerM = '2026-11-10';
function datos() {
  return { log: [], patchOrd: [], patchItem: [], delItem: [], rpc: [],
    ordenes: [
      { id: 'o1', local_id: L1, proveedor_id: PV.barcena, estado: 'borrador', creado_en: '2026-11-10T13:00:00Z', cargado_por_nombre: 'Lucas', orden_items: [{ id: 'i1', producto_id: P.limon.id, cantidad_pedida: 4 }, { id: 'i2', producto_id: P.papas.id, cantidad_pedida: 10 }] },
      { id: 'o3', local_id: L1, proveedor_id: PV.florida, estado: 'borrador', creado_en: '2026-11-10T13:01:00Z', cargado_por_nombre: 'Lucas', orden_items: [{ id: 'i4', producto_id: P.coca.id, cantidad_pedida: 48 }] },
      { id: 'o2', local_id: L2, proveedor_id: PV.barcena, estado: 'borrador', creado_en: '2026-11-10T14:00:00Z', cargado_por_nombre: 'Marcos', orden_items: [{ id: 'i3', producto_id: P.papel.id, cantidad_pedida: 48 }] },
      { id: 'o4', local_id: L1, proveedor_id: PV.barcena, estado: 'enviada', creado_en: '2026-11-09T12:00:00Z', orden_items: [{ id: 'i5', producto_id: P.limon.id, cantidad_pedida: 3 }] },
      { id: 'o5', local_id: L3, proveedor_id: PV.martin, estado: 'enviada', creado_en: '2026-11-05T12:00:00Z', orden_items: [{ id: 'i6', producto_id: P.harina.id, cantidad_pedida: 2 }, { id: 'i7', producto_id: P.aceite.id, cantidad_pedida: 3 }] },
      { id: 'o6', local_id: L2, proveedor_id: PV.barcena, estado: 'recibida', creado_en: '2026-11-09T12:00:00Z', orden_items: [{ id: 'i8', producto_id: P.papel.id, cantidad_pedida: 48 }] },
      // Historial de Umo: papas 4 y 5 kg (lo normal 4,5 kg; esta semana pidió 10).
      { id: 'h1', local_id: L1, proveedor_id: PV.barcena, estado: 'recibida', creado_en: '2026-10-20T12:00:00Z', orden_items: [{ id: 'hi1', producto_id: P.papas.id, cantidad_pedida: 4 }] },
      { id: 'h2', local_id: L1, proveedor_id: PV.barcena, estado: 'recibida', creado_en: '2026-10-27T12:00:00Z', orden_items: [{ id: 'hi2', producto_id: P.papas.id, cantidad_pedida: 5 }] }
    ],
    facturas: [
      { id: 'f1', proveedor_id: PV.martin, numero: '0002-00000046', fecha: '2026-10-20', vencimiento: '2026-11-14', total: 184500, imputado: 0, pendiente: 184500, vencida: false },
      { id: 'f2', proveedor_id: PV.barcena, numero: '0003-00000101', fecha: '2026-10-01', vencimiento: '2026-11-05', total: 62000, imputado: 0, pendiente: 62000, vencida: true },
      { id: 'f3', proveedor_id: PV.florida, numero: '0001-00000220', fecha: '2026-11-01', vencimiento: '2026-12-01', total: 90000, imputado: 0, pendiente: 90000, vencida: false }
    ],
    hoja: [
      // Umo: hoy abrió la cocina 10:05; ayer abrió y cerró (se usaron 6 kg de nalga, se vendieron 4: faltan 2 kg = $ 24.000).
      { id: 'g0', local_id: L1, fecha: hoyM, sector: 'Cocina', producto_id: P.nalga.id, tipo: 'apertura', cantidad: 4, otro: null, quien: 'Lucas', creado_en: '2026-11-11T13:05:00Z' },
      { id: 'g1', local_id: L1, fecha: ayerM, sector: 'Cocina', producto_id: P.nalga.id, tipo: 'apertura', cantidad: 10, otro: null, quien: 'Lucas', creado_en: '2026-11-10T12:00:00Z' },
      { id: 'g2', local_id: L1, fecha: ayerM, sector: 'Cocina', producto_id: P.nalga.id, tipo: 'cierre', cantidad: 4, otro: null, quien: 'Lucas', creado_en: '2026-11-11T02:00:00Z' },
      // Shopping: hoy abrió 09:00; ayer abrió el depósito y no lo cerró.
      { id: 'g3', local_id: L2, fecha: hoyM, sector: 'Depósito', producto_id: P.papel.id, tipo: 'apertura', cantidad: 120, otro: null, quien: 'Marcos', creado_en: '2026-11-11T12:00:00Z' },
      { id: 'g4', local_id: L2, fecha: ayerM, sector: 'Depósito', producto_id: P.papel.id, tipo: 'apertura', cantidad: 130, otro: null, quien: 'Marcos', creado_en: '2026-11-10T12:00:00Z' }
    ],
    movs: [
      { local_id: L1, producto_id: P.nalga.id, tipo: 'venta', cantidad: -4, nota: '', creado_en: '2026-11-10T22:00:00Z', ref_id: null },
      { local_id: L2, producto_id: P.papel.id, tipo: 'recepcion', cantidad: 48, nota: 'Recepción de orden', creado_en: '2026-11-11T14:00:00Z', ref_id: 'o6' }
    ] };
}

(async () => {
  const srv = await servidor();
  const BASE = `http://127.0.0.1:${srv.address().port}/stock/`;
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const ANCHOS = { 390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 1366: { viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 } };
  const abrir = async (ancho, db, cuando, ruta = '', opts = {}) => {
    const c = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'America/Argentina/Buenos_Aires', locale: 'es-AR', ...ANCHOS[ancho] });
    await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await montarApi(c, db, opts);
    await c.addInitScript(([s]) => {
      if (sessionStorage.getItem('e2e-init')) return;
      sessionStorage.setItem('e2e-init', '1');
      localStorage.setItem('stock-auth', JSON.stringify(s));
      localStorage.setItem('stock:nombre', JSON.stringify('Jacobo'));
    }, [sesion(U_GER)]);
    const p = await c.newPage();
    await p.clock.setFixedTime(cuando);
    p.on('pageerror', e => errores.push(`pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|favicon/i.test(m.text())) errores.push(`console: ${m.text()}`); });
    p.on('dialog', d => d.accept());
    await p.goto(BASE + ruta);
    return { c, p };
  };
  const listo = (p) => p.waitForFunction(() => document.querySelector('.cc-mx tbody tr') && !document.querySelector('.cc-c.is-cargando'), null, { timeout: 15000 });
  const sinDesborde = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('scroller').scrollWidth <= document.getElementById('scroller').clientWidth + 1);
  const fila = async (p, lid) => (await p.locator(`.cc-mx tr[data-local="${lid}"] > *`).allInnerTexts()).map(x => x.trim()).join(' | ');
  const titulo = (p) => p.locator('.cc-titulo').innerText();
  const contador = (p) => p.locator('.side-link [data-nav-n="hoy"]').innerText().catch(() => '');

  // ===== 1) PC 1366 · miércoles 16 h: barra lateral, tabla, cola y acciones =====
  {
    const db = datos();
    const { c, p } = await abrir(1366, db, MIER, '');
    await p.waitForSelector('.cc-head'); await listo(p);
    ok(await p.evaluate(() => location.hash) === '#/hoy', 'gerencia arranca en #/hoy');
    const lado = await texto(p, '.side-nav .side-link:not(.side-out) > span');
    ok(lado.join(' · ') === 'Hoy · Compras · Stock · Plata · Locales', 'barra lateral Hoy · Compras · Stock · Plata · Locales · ' + lado.join(' · '));
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.sidebar')).backgroundColor) === 'rgb(22, 24, 29)', 'barra lateral oscura #16181D');
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.side-link[data-nav="hoy"]')).backgroundColor) === 'rgb(36, 64, 142)' && await p.locator('.side-link[data-nav="hoy"]').getAttribute('aria-current') === 'page', 'Hoy activo en azul #24408E con aria-current');
    ok(await p.evaluate(() => document.getElementById('view').getBoundingClientRect().width) <= 1240, 'contenido de hasta 1240 px');
    ok(/^Miércoles 11 de noviembre$/i.test(await p.locator('.cc-fecha').innerText()), 'fecha arriba del título · ' + await p.locator('.cc-fecha').innerText());
    ok(await titulo(p) === 'Hoy necesitás decidir 8 cosas' && await contador(p) === '8', 'título "Hoy necesitás decidir 8 cosas" y contador 8 en Hoy · ' + await titulo(p) + ' / ' + await contador(p));
    const fr = (await p.locator('.cc-franja').innerText()).replace(/\s+/g, ' ').trim();
    ok(/^Cierre de pedidos · miércoles · faltan 8 h Gelato y Trento Café todavía no pidieron$/.test(fr), 'franja naranja del cierre con los que no pidieron · ' + fr);
    ok(await p.evaluate(() => getComputedStyle(document.querySelector('.cc-franja')).backgroundColor) === 'rgb(163, 94, 0)', 'franja naranja (#A35E00, contraste 5:1 con blanco)');
    ok(await p.locator('.cc-mx thead th').count() === 6 && await p.locator('.cc-mx tbody tr').count() === 4, 'tabla real: Local + 5 columnas, una fila por local activo');
    const fUmo = await fila(p, L1), fShp = await fila(p, L2), fTre = await fila(p, L3), fGel = await fila(p, L4);
    ok(fUmo === 'Umo Grill | ✓ 10:05 | ✓ 2 proveedores | Llega hoy · Barcena | ✓ | $ 24.000', 'Umo: abrió con hora, 2 proveedores, llega hoy, cerró, pérdida · ' + fUmo);
    ok(fShp === 'Shopping | ✓ 09:00 | ✓ Barcena | ✓ Barcena | Falta | —', 'Shopping: llegó Barcena (recepción de hoy), falta cierre de ayer, pérdida "—" · ' + fShp);
    ok(fTre === 'Trento Café | Falta | Todavía no | Sin marcar | Falta | Sin cierres', 'Trento: falta abrir, todavía no pidió (antes del cierre), entrega sin marcar · ' + fTre);
    ok(fGel === 'Gelato | No abre hoy | Todavía no | Nada para hoy | No abría | Sin cierres', 'Gelato (abre vie a dom): no abre hoy, no abría ayer · ' + fGel);
    ok(await p.locator(`.cc-mx tr[data-local="${L1}"] .cc-c.is-rojo`).count() === 1 && await p.locator('.cc-mx .cc-chip').count() === 4, 'pérdida en rojo y chips Falta/Sin marcar');
    const tipos = await p.locator('.cc-qi').evaluateAll(xs => xs.map(x => x.getAttribute('data-tipo')));
    ok(tipos.join(',') === 'pedido,pedido,entrega,factura,factura,diferencia,cierre,cierre', 'cola: pedidos, entrega, facturas, diferencia y cierres · ' + tipos.join(','));
    ok(await p.locator('.cc-dec-grid.is-dos').count() === 1 && await p.locator('.cc-qi.is-on').count() === 1 && await p.locator('.cc-qi').first().getAttribute('aria-expanded') === 'true', 'lista + detalle con el primero seleccionado');
    const [bl, bd] = await p.evaluate(() => [document.querySelector('.cc-cola').getBoundingClientRect(), document.querySelector('.cc-panel').getBoundingClientRect()].map(r => [r.left, r.width]));
    ok(bd[0] > bl[0] + bl[1] && Math.abs(bd[1] / bl[1] - 1.6) < 0.1, `detalle a la derecha (1fr / 1.6fr) · ${Math.round(bl[1])} / ${Math.round(bd[1])}`);
    ok(/Umo Grill/.test(await p.locator('.cc-panel-t').innerText()) && /Papas: más del doble de lo normal/.test(await p.locator('.cc-panel .cc-alerta').innerText()), 'detalle del pedido de Umo con alerta de cantidad');
    ok((await texto(p, '.cc-panel .cc-flag')).filter(Boolean).join() === 'Lo normal: 4,5 kg', 'Papas marcado: "Lo normal: 4,5 kg"');
    ok(/\$ 60\.200/.test(await p.locator('.cc-panel tfoot').innerText()), 'total del pedido $ 60.200');
    await shot(p, 'hoy-gerencia-1366');
    await shot(p, 'hoy-gerencia-1366-completo', true);
    await p.locator('.sidebar').screenshot({ path: path.join(OUT, 'barra-gerencia-1366.png') });

    // Aprobar con una cantidad cambiada (Papas 10 → 11): PATCH del ítem y de las dos órdenes de Umo.
    await p.locator('.cc-panel [aria-label="Más · Cantidad de Papas"]').click();
    await p.waitForFunction(() => /61\.100/.test(document.querySelector('.cc-panel tfoot').textContent));
    ok(true, 'el total se actualiza al cambiar la cantidad ($ 61.100)');
    await p.locator('.cc-panel [data-accion="aprobar"]').click();
    await p.waitForFunction(() => !document.querySelector('.cc-qi[data-key="ped:loc-umo"]'));
    ok(db.patchItem.some(x => x.id === 'i2' && Number(x.cantidad_pedida) === 11), 'PATCH orden_items i2 cantidad 11 · ' + JSON.stringify(db.patchItem));
    ok(db.patchOrd.filter(x => x.estado === 'aprobada').map(x => x.id).sort().join(',') === 'o1,o3', 'PATCH ordenes_compra o1 y o3 → aprobada · ' + JSON.stringify(db.patchOrd));
    ok(await p.evaluate(() => location.hash) === '#/hoy', 'aprobó sin salir de #/hoy');
    ok(await titulo(p) === 'Hoy necesitás decidir 7 cosas' && await contador(p) === '7', 'el ítem sale, baja el título y el contador (7)');
    ok(await p.locator('.cc-qi.is-on').getAttribute('data-key') === 'ped:loc-shp', 'queda seleccionado el siguiente (pedido de Shopping)');
    ok(db.log.some(l => l.t === 'ordenes_compra' && l.m === 'GET' && /parcial/.test(decodeURIComponent(l.q))), 'se vuelven a pedir los contadores de Compras (g:ord:pasos)');

    // Marcar pagada la factura vencida de Barcena.
    await p.locator('.cc-qi[data-key="fac:f2"]').click();
    await p.locator('.cc-panel [data-accion="pagada"]').click();
    await p.locator('[data-accion="confirmar-pagada"]').click();
    await p.waitForFunction(() => !document.querySelector('.cc-qi[data-key="fac:f2"]'));
    const pago = db.rpc.find(x => x.fn === 'registrar_pago');
    ok(pago && pago.p_pago.monto === 62000 && pago.p_imputaciones[0].factura_id === 'f2', 'rpc registrar_pago por $ 62.000 imputado a f2');
    ok(await titulo(p) === 'Hoy necesitás decidir 6 cosas' && await contador(p) === '6', 'factura pagada: sale de la cola (6)');

    // Recibido tal cual (Trento · Martín).
    await p.locator('.cc-qi[data-key="ent:o5"]').click();
    ok(/^https:\/\/wa\.me\/\?text=/.test(await p.locator('.cc-panel [data-accion="avisar"]').getAttribute('href')), 'Avisar por WhatsApp (sin número de avisos: WhatsApp elige el contacto)');
    await shot(p, 'hoy-gerencia-1366-entrega');
    await p.locator('.cc-panel [data-accion="tal-cual"]').click();
    await p.locator('[data-accion="confirmar-tal-cual"]').click();
    await p.waitForFunction(() => !document.querySelector('.cc-qi[data-key="ent:o5"]'));
    const cpv = db.rpc.find(x => x.fn === 'cerrar_pedidos_viejos');
    ok(cpv && cpv.p_ids.join() === 'o5', 'rpc cerrar_pedidos_viejos con o5');
    ok(await titulo(p) === 'Hoy necesitás decidir 5 cosas', 'recibido tal cual: sale de la cola (5)');
    // Diferencia: el detalle con lo que faltó y los accesos.
    await p.locator('.cc-qi[data-key="dif:loc-umo"]').click();
    ok((await texto(p, '.cc-panel tbody tr')).join() === 'Nalga 6 kg 4 kg −$ 24.000', 'diferencia: Nalga se usó 6, se vendió 4, falta $ 24.000 · ' + (await texto(p, '.cc-panel tbody tr')).join());
    ok(await p.locator('.cc-panel [data-accion="ver-control"]').getAttribute('href') === '#/sector' && await p.locator('.cc-panel [data-accion="escribir"]').getAttribute('href') === '#/mensajes/' + L1, 'diferencia: Ver control del día y Escribirle al local');
    await shot(p, 'hoy-gerencia-1366-diferencia');
    await c.close();
  }

  // ===== 2) Celular 390 · miércoles 16 h: una columna, detalle abajo del ítem, sin scroll horizontal =====
  {
    const db = datos();
    const { c, p } = await abrir(390, db, MIER, '#/hoy');
    await p.waitForSelector('.cc-head'); await listo(p);
    const tabs = await texto(p, '.tabbar .tab span');
    ok(tabs.join(' · ') === 'Hoy · Compras · Stock · Plata · Locales', 'barra de abajo Hoy · Compras · Stock · Plata · Locales · ' + tabs.join(' · '));
    ok(await p.locator('.tabbar .tab[aria-current="page"]').getAttribute('data-nav') === 'hoy', 'Hoy marcado en la barra de abajo');
    ok(await p.locator('.cc-dec-grid.is-dos').count() === 0 && await p.locator('.cc-qi.is-on').count() === 0 && await p.locator('.cc-panel').isHidden(), 'una columna y sin selección al entrar');
    ok(await sinDesborde(p), '390: sin scroll horizontal de la página');
    ok(await p.evaluate(() => { const w = document.querySelector('.cc-mx-w'); return w.scrollWidth > w.clientWidth; }), '390: la tabla scrollea sola (sin correr la página)');
    await shot(p, 'hoy-gerencia-390');
    await shot(p, 'hoy-gerencia-390-completo', true);
    await p.locator('.cc-qi[data-key="ped:loc-umo"]').click();
    const det = await p.evaluate(() => { const d = document.querySelector('.cc-panel'); const b = document.querySelector('.cc-qi[data-key="ped:loc-umo"]'); return !d.hidden && b.nextElementSibling === d; });
    ok(det, 'el detalle se abre debajo del ítem tocado');
    ok(await sinDesborde(p), '390 con el detalle abierto: sin scroll horizontal');
    const tactil = await p.evaluate(() => [...document.querySelectorAll('.cc-panel .btn, .cc-panel .step-btn, .cc-qi, .tab')].every(e => e.getBoundingClientRect().height >= 40));
    ok(tactil, 'botones y pasos con objetivo táctil');
    await shot(p, 'hoy-gerencia-390-detalle');
    await p.locator('.cc-qi[data-key="ped:loc-umo"]').click();
    ok(await p.locator('.cc-panel').isHidden(), 'tocar de nuevo cierra el detalle');
    // Plata y Locales
    await p.locator('.tab[data-nav="plata"]').click(); await p.waitForFunction(() => location.hash === '#/plata' && document.querySelector('.mas-link'));
    ok((await texto(p, '.mas-link .lg-n')).join('|') === 'Costos por plato|Gasto|Pagos|Facturas|Números' && await p.locator('.mas-salir').count() === 0, 'Plata: Costos, Gasto, Pagos, Facturas y Números (sin Cerrar sesión)');
    await shot(p, 'plata-390');
    await p.locator('.tab[data-nav="red"]').click(); await p.waitForFunction(() => location.hash === '#/red' && document.querySelector('#view h1') && document.querySelector('#view h1').textContent === 'Locales' && document.querySelector('.mas-salir'));
    ok((await texto(p, '.mas-link .lg-n')).join('|') === 'Semáforo|Mensajes|Datos de los locales|Ajustes' && await p.locator('.mas-salir').count() === 1, 'Locales: Semáforo, Mensajes, Datos de los locales y Ajustes + Cerrar sesión');
    await shot(p, 'locales-390');
    await c.close();
  }

  // ===== 3) Jueves 10 h (ya cerraron los pedidos): "Falta" en Pidió para los que no pidieron =====
  {
    const db = datos();
    const { c, p } = await abrir(1366, db, JUEV, '#/hoy');
    await p.waitForSelector('.cc-head'); await listo(p);
    ok(/cerrado/.test(await p.locator('.cc-franja').innerText()) && await p.locator('.cc-franja.is-cerrado').count() === 1, 'franja gris con la semana cerrada');
    ok((await fila(p, L3)).split(' | ')[2] === 'Falta' && (await fila(p, L4)).split(' | ')[2] === 'Falta', 'después del cierre, Pidió dice "Falta" en los que no pidieron');
    await c.close();
  }

  // ===== 4) Cola vacía =====
  for (const ancho of [390, 1366]) {
    const db = { ...datos(), locales: [LOCALES[1]], ordenes: [], facturas: [], hoja: [], movs: [] };
    const { c, p } = await abrir(ancho, db, MIER, '#/hoy');
    await p.waitForSelector('.cc-head'); await listo(p);
    ok(await titulo(p) === 'Todo al día' && /Todo decidido por hoy/.test(await p.locator('.cc-panel').innerText()), `${ancho}: cola vacía · "Todo al día" y "Todo decidido por hoy"`);
    if (ancho === 1366) ok(await contador(p) === '', 'sin pendientes el contador de Hoy no se muestra');
    await shot(p, 'hoy-gerencia-vacio-' + ancho);
    await c.close();
  }

  // ===== 5) Pestaña marcada en cada ruta de gerencia (barra de abajo y lateral) =====
  {
    const antes = errores.length;
    const db = datos();
    const SECCIONES = {
      hoy: ['hoy', 'inicio', 'tablero', 'decidir'],
      pedidos: ['pedidos', 'compras', 'por-producto', 'comprar', 'cargar', 'recibir', 'recibir-factura', 'proveedores'],
      hay: ['hay', 'stock', 'sector', 'control', 'perdida', 'producto', 'conteos', 'lugares', 'g-retiros', 'catalogo', 'categorias', 'recetas', 'produccion', 'elaborados'],
      plata: ['plata', 'costos', 'pagos', 'facturas', 'historial', 'cargar-pago', 'gasto', 'resumen', 'ventas', 'analisis', 'merma'],
      red: ['red', 'semaforo', 'local', 'locales', 'mensajes', 'ajustes']
    };
    for (const ancho of [390, 1366]) {
      const { c, p } = await abrir(ancho, db, MIER, '#/hoy', { tolerante: true });
      await p.waitForSelector('.cc-head');
      const malas = [];
      for (const [sec, rutas] of Object.entries(SECCIONES)) {
        for (const r of rutas) {
          await p.evaluate((x) => { location.hash = '#/' + x; }, r);
          await p.waitForFunction((x) => location.hash === '#/' + x, r);
          const sel = ancho === 390 ? '.tabbar .tab[aria-current="page"]' : '.side-nav .side-link[aria-current="page"]';
          const act = await p.locator(sel).evaluateAll(xs => xs.map(x => x.getAttribute('data-nav')));
          if (act.join() !== sec) malas.push(`${r} → ${act.join() || 'nada'}`);
        }
      }
      ok(!malas.length, `${ancho}: la pestaña marcada coincide con la pantalla en las ${Object.values(SECCIONES).flat().length} rutas de gerencia` + (malas.length ? ' · ' + malas.join(', ') : ''));
      await p.evaluate(() => { location.hash = '#/mas'; });
      await p.waitForFunction(() => location.hash === '#/red');
      ok(true, `${ancho}: #/mas de gerencia lleva a Locales (#/red)`);
      await c.close();
    }
    errores = errores.slice(0, antes); // la recorrida usa un mock tolerante: lo que no carga ahí no cuenta
  }

  await browser.close(); srv.close();
  if (errores.length) { console.log('\nErrores de consola/página:'); for (const e of [...new Set(errores)]) console.log(' - ' + e); }
  const total = fallas + (errores.length ? 1 : 0);
  console.log(total ? `\n${total} FALLA(S) · capturas en ${OUT}` : `\nTodo OK · capturas en ${OUT}`);
  process.exit(total ? 1 : 0);
})().catch((e) => { console.error('ERROR:', e); process.exit(1); });
