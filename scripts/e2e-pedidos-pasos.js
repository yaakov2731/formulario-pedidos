#!/usr/bin/env node
// Prueba de punta a punta (manual, no corre en CI) de Compras en tres pasos: 1 Aprobar (un ticket por local), 2 Enviar
// (por proveedor, solo lo aprobado) y 3 Llega (lo enviado y el historial), más la pestaña Pedidos del encargado.
// API de Supabase mockeada (e2e-reposicion-datos.js) con las escrituras de pedidos aplicadas a los datos (PATCH/DELETE)
// y reloj fijo (domingo 22/11/2026 10:00; la semana empieza el lunes 16/11).
// Datos: Umo pidió a Barcena (limón, chorizo, morcilla) y a Florida (Coca) el sábado, y tiene aprobado Martín (molleja);
// Trento pidió café a Barcena y leche a Florida; el Shopping pidió papel sin proveedor; Brooklyn no pidió. Umo tiene un
// pedido a Florida en camino y uno de Martín que ya llegó.
// Encargado (390 px): Hacer pedido en una sola pantalla (Sugerido · Todo el catálogo, buscar, control compacto), Revisar y
// mandar una orden por proveedor, con un corte en Florida que se reintenta sin duplicar. Gerencia: #/cargar igual.
// Uso: node scripts/e2e-pedidos-pasos.js [carpeta-capturas] [carpeta-capturas-carga]
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (_e) { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }
const { servidor, U, L, PV, base, sesion, montarApi } = require('./e2e-reposicion-datos.js');

const OUT = path.resolve(process.argv[2] || '/mnt/project-files/pedidos-orden/despues');
const EXEC = process.env.CHROMIUM_PATH || (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
fs.mkdirSync(OUT, { recursive: true });

const errores = [];
let fallas = 0;
const ok = (cond, msg) => { console.log((cond ? 'OK   ' : 'FAIL ') + msg); if (!cond) fallas++; };
const limpiar = (p) => p.evaluate(() => { const s = document.getElementById('splash'); if (s) s.remove(); document.querySelectorAll('.toast').forEach(t => t.remove()); });
const shot = async (p, n, full = true) => { await limpiar(p); await p.waitForTimeout(250); return p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: full }); };
const ANCHOS = { 390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 1300: { viewport: { width: 1300, height: 900 }, deviceScaleFactor: 1 } };
const DOMINGO = new Date('2026-11-22T10:00:00-03:00');
const ts = (f, h) => new Date(`${f}T${String(h).padStart(2, '0')}:00:00-03:00`).toISOString();
const it = (id, producto_id, cantidad_pedida, extra = {}) => ({ id, producto_id, cantidad_pedida, cantidad_recibida: null, excluido: false, agregado: false, no_vino: false, ...extra });
const BRO = 'loc-bro';

function datos() {
  const db = base({ ahora: DOMINGO });
  db.locales.push({ id: BRO, codigo: 'BRO', nombre: 'Brooklyn', encargados: [], activo: true, razon_social: 'SUMA ACTIVA S.A.', cuit: null, dias_abre: [0, 5, 6], abre_feriados: true });
  // o-bar (base): Trento → Barcena, café 3, borrador. o-flo: Umo → Florida enviada. o-rid: Umo → Martín recibida.
  db.ordenes.push(
    { id: 'o-u1', local_id: L.umo, proveedor_id: PV.barcena, estado: 'borrador', creado_en: ts('2026-11-21', 10), cargado_por_nombre: 'Lucas', nota: 'Antes de las 11',
      orden_items: [it('u1', 'limon', 4), it('u2', 'chorizo', 8), it('u3', 'morcilla', 3)] },
    { id: 'o-u2', local_id: L.umo, proveedor_id: PV.florida, estado: 'borrador', creado_en: ts('2026-11-21', 10), cargado_por_nombre: 'Lucas', nota: null, orden_items: [it('u4', 'coca', 5)] },
    { id: 'o-m1', local_id: L.umo, proveedor_id: PV.martin, estado: 'aprobada', creado_en: ts('2026-11-20', 18), cargado_por_nombre: 'Maru', nota: null, orden_items: [it('m1', 'molleja', 2)] },
    { id: 'o-t2', local_id: L.tre, proveedor_id: PV.florida, estado: 'borrador', creado_en: ts('2026-11-22', 9), cargado_por_nombre: 'Angelica', nota: null, orden_items: [it('t2', 'leche', 12)] },
    { id: 'o-s1', local_id: L.shp, proveedor_id: null, estado: 'borrador', creado_en: ts('2026-11-22', 8), cargado_por_nombre: 'Marcos', nota: null, orden_items: [it('s1', 'papel', 40)] }
  );
  return db;
}

// Las escrituras de pedidos se aplican a los datos (el mock compartido solo responde las lecturas).
async function escrituras(c, db) {
  await c.route(/\/rest\/v1\/(ordenes_compra|orden_items|productos)/, async (route) => {
    const req = route.request();
    const m = req.method();
    if (m !== 'PATCH' && m !== 'DELETE') return route.fallback();
    const u = new URL(req.url());
    const t = u.pathname.replace('/rest/v1/', '');
    const idq = u.searchParams.get('id') || '';
    const ids = idq.startsWith('in.(') ? idq.slice(4, -1).split(',').map(x => x.replace(/^"|"$/g, '')) : [idq.replace('eq.', '')];
    const b = JSON.parse(req.postData() || '{}');
    db.patches.push({ t, m, ids, b });
    if (t === 'ordenes_compra') for (const o of db.ordenes) if (ids.includes(o.id)) Object.assign(o, b);
    if (t === 'orden_items') {
      for (const id of ids) {
        const o = db.ordenes.find(x => (x.orden_items || []).some(i => i.id === id));
        if (!o) continue;
        const i = o.orden_items.find(x => x.id === id);
        if (m === 'DELETE') { o.orden_items = o.orden_items.filter(x => x.id !== id); continue; }
        if (b.orden_id && b.orden_id !== o.id) {
          o.orden_items = o.orden_items.filter(x => x.id !== id);
          const d = db.ordenes.find(x => x.id === b.orden_id); if (d) d.orden_items.push(i);
        } else Object.assign(i, b);
      }
    }
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify(ids.map(id => ({ id }))) });
  });
}

(async () => {
  const srv = await servidor();
  const BASE = `http://127.0.0.1:${srv.address().port}/stock/`;
  const browser = await chromium.launch(EXEC ? { executablePath: EXEC } : {});
  const abrir = async (ancho, db, ruta, sub = U.ger) => {
    const c = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'America/Argentina/Buenos_Aires', locale: 'es-AR', colorScheme: 'light', ...ANCHOS[ancho] });
    await c.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await montarApi(c, db, errores);
    await escrituras(c, db);
    await c.addInitScript(([s, nombre]) => {
      if (sessionStorage.getItem('e2e-init')) return;
      sessionStorage.setItem('e2e-init', '1');
      localStorage.setItem('stock-auth', JSON.stringify(s));
      localStorage.setItem('stock:nombre', JSON.stringify(nombre));
    }, [sesion(sub), sub === U.ger ? 'Jacobo' : 'Lucas']);
    const p = await c.newPage();
    await p.clock.setFixedTime(DOMINGO);
    p.on('pageerror', e => errores.push(`pageerror: ${e.message}`));
    p.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_FAILED|favicon|40[04] \(/i.test(m.text())) errores.push(`console: ${m.text()}`); });
    p.on('dialog', d => d.accept());
    await p.goto(BASE + ruta);
    return { c, p };
  };
  const sinDesborde = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const ir = async (p, ruta, sel) => { await p.evaluate((r) => { location.hash = r; }, ruta); await p.waitForSelector(sel); await p.waitForTimeout(400); };
  const contador = (p, k) => p.locator(`.subnav-n[data-n="${k}"]`).innerText();
  const esperarContador = (p, k, v) => p.waitForFunction(([k, v]) => { const e = document.querySelector(`.subnav-n[data-n="${k}"]`); return e && e.textContent === v; }, [k, v], { timeout: 5000 }).then(() => true, () => false);

  // ===== Gerencia · PC =====
  {
    const db = datos();
    const { c, p } = await abrir(1300, db, '#/pedidos');
    await p.waitForSelector('.ap-local');
    await esperarContador(p, 'pedidos', '3');
    const tabs = await p.locator('.side-nav .side-link:not(.side-out) > span').allInnerTexts();
    ok(tabs.join(' · ') === 'Hoy · Compras · Stock · Plata · Locales', 'la pestaña de gerencia se llama Compras · ' + tabs.join(' · '));
    const subs = (await p.locator('.subnav .subnav-b').allInnerTexts()).map(x => x.replace(/\s+/g, ' ').trim());
    ok(subs.join(' | ') === '1 Aprobar 3 | 2 Enviar 1 | 3 Llega 1 | Proveedores', 'subnav con pasos y contadores (3 locales, 1 proveedor, 1 en camino) y Proveedores · ' + subs.join(' | '));
    ok(await p.locator('.subnav-b.is-on').getAttribute('href') === '#/pedidos', 'paso 1 marcado');
    ok(await p.locator('.vista-head .titulo').innerText() === 'Compras' && /Paso 1 de 3/.test(await p.locator('.vista-head .sub').innerText()), 'título Compras · Paso 1 de 3');
    const locs = await p.locator('.ap-local').evaluateAll(es => es.map(e => e.dataset.localNombre));
    ok(locs.join(',') === 'Umo Grill,Trento Café,Shopping', 'un ticket por local (sin proveedor al final) · ' + locs.join(','));
    ok(await p.locator('.ap-local:not(.is-plegado)').count() === 1 && await p.locator(`.ap-local[data-local="${L.umo}"]:not(.is-plegado)`).count() === 1, 'el primero abierto, los demás con "Revisar y aprobar"');
    const umo = p.locator(`.ap-local[data-local="${L.umo}"]`);
    const cab = await umo.locator('.ap-head').innerText();
    ok(/Pidió Lucas/.test(cab) && /4 productos/.test(cab) && /2 proveedores/.test(cab) && /Nota: Antes de las 11/.test(cab) && /\$ 120\.000/.test(cab), 'cabecera: quién, productos, proveedores, nota y total · ' + cab.replace(/\n/g, ' / '));
    const cols = (await umo.locator('.ap-tabla thead th').allInnerTexts()).map(x => x.trim()).join(',');
    ok(cols === 'Producto,Cantidad,Unidad,Precio,Subtotal', 'tabla Producto · Cantidad · Unidad · Precio · Subtotal · ' + cols);
    ok((await umo.locator('.ap-g th').allTextContents()).join(',') === 'Barcena,Distribuidora Florida', 'agrupado por proveedor');
    ok(await umo.locator('[data-accion="aprobar-local"]').innerText() === 'Aprobar Umo Grill' && await umo.locator('[data-accion="agregar"]').count() === 1, 'botones "Agregar producto" y "Aprobar Umo Grill"');
    const sin = await p.locator('.ap-sin').evaluateAll(es => es.map(e => e.dataset.localNombre));
    const wa = await p.locator('.ap-sin [data-accion="avisar"]').getAttribute('href');
    ok(sin.join(',') === 'Brooklyn' && /^https:\/\/wa\.me\/\?text=.*Brooklyn/.test(decodeURIComponent(wa)), 'ticket punteado "Brooklyn · No pidió esta semana" con "Avisar por WhatsApp" (sin número) · ' + sin.join(',') + ' · ' + wa);
    ok(await p.locator('[data-cierre]').innerText() === 'Cierre de pedidos · miércoles · cerrado, la semana nueva arranca el lunes', 'franja de cierre: el domingo ya cerró · ' + await p.locator('[data-cierre]').innerText());
    ok(await p.locator('[data-pase-pie]').innerText().then(t => /3 de 4 locales pidieron · 7 productos/.test(t)) && await p.locator('[data-pase-pie] a[href="#/compras"]').count() === 1, 'pie "3 de 4 locales pidieron · 7 productos" y "Armar por proveedor →" · ' + (await p.locator('[data-pase-pie]').innerText()).replace(/\n/g, ' / '));
    ok(await p.locator(`.ap-local[data-local="${L.umo}"][data-estado="viejo"]`).count() === 1 && await p.locator(`.ap-local[data-local="${L.tre}"][data-estado="nuevo"]`).count() === 1, 'franja naranja si espera más de un día (Umo, del sábado) y azul si es nuevo (Trento, de hoy)');
    ok(await p.locator('.ap-cargar[href="#/cargar"]').count() === 1, 'enlace "Cargar pedido para un local"');
    ok(await p.locator('[data-accion="borrar-todo"]').count() === 0 && await p.locator('.zona-pruebas').count() === 0, 'sin "Borrar todos los pedidos" en Compras');
    ok(await sinDesborde(p), '1300: paso 1 sin desborde');
    await shot(p, '01-aprobar-pc');

    // Editar cantidad: chorizo 8 → 10 (se guarda con el debounce o al aprobar).
    const inp = umo.locator('tr[data-item="u2"] input');
    await inp.fill('10'); await inp.press('Tab');
    await p.waitForTimeout(100);
    ok(/\$ 136\.000/.test(await umo.locator('.ap-total').innerText()) && /\$ 80\.000/.test(await umo.locator('tr[data-item="u2"] .ap-c-sub').innerText()), 'el subtotal y el total se actualizan');
    await umo.locator('[data-accion="aprobar-local"]').click();
    await p.waitForFunction(() => !document.querySelector('.ap-local[data-local="loc-umo"]'), null, { timeout: 5000 }).catch(() => {});
    const est = (id) => (db.ordenes.find(o => o.id === id) || {}).estado;
    ok(est('o-u1') === 'aprobada' && est('o-u2') === 'aprobada', 'Aprobar Umo Grill: sus pedidos con proveedor quedan aprobados');
    ok(est('o-bar') === 'borrador' && est('o-t2') === 'borrador' && est('o-s1') === 'borrador', 'los otros locales siguen para aprobar');
    ok(Number(db.ordenes.find(o => o.id === 'o-u1').orden_items.find(i => i.id === 'u2').cantidad_pedida) === 10, 'la cantidad corregida quedó guardada (10)');
    ok(await esperarContador(p, 'pedidos', '2') && await esperarContador(p, 'compras', '3'), 'contadores: Aprobar baja a 2 y Enviar sube a 3');
    ok(await p.locator('[data-aprobados]').count() === 1 && /Umo Grill/.test(await p.locator('[data-aprobados]').innerText()), 'línea "Ya aprobado: Umo Grill"');

    // Falta proveedor: el Shopping se abre, se elige el proveedor y aparece "Aprobar Shopping".
    const shp = () => p.locator(`.ap-local[data-local="${L.shp}"]`);
    ok(await shp().locator('.chip-falta').innerText() === 'Falta proveedor', 'Shopping con chip "Falta proveedor"');
    await shp().locator('[data-accion="abrir-local"]').click();
    ok(await shp().locator('[data-accion="aprobar-local"]').count() === 0 && await shp().locator('.sel-prov').count() === 1, 'sin proveedor no se puede aprobar: selector de proveedor');
    await shp().locator('.sel-prov').selectOption(PV.barcena);
    await p.waitForFunction(() => { const e = document.querySelector('.ap-local[data-local="loc-shp"]'); return e && !e.querySelector('.chip-falta') && e.querySelector('[data-accion="aprobar-local"]'); }, null, { timeout: 5000 }).catch(() => {});
    ok((db.ordenes.find(o => o.id === 'o-s1') || {}).proveedor_id === PV.barcena && await shp().locator('[data-accion="aprobar-local"]').count() === 1, 'asignar proveedor: queda Barcena y aparece "Aprobar Shopping"');

    // ===== Paso 2 · Enviar =====
    await ir(p, '#/compras', '.grupo-prov.pp');
    const provs = await p.locator('.grupo-prov.pp').evaluateAll(es => es.map(e => e.dataset.prov));
    ok(provs.join(',') === 'Barcena,Distribuidora Florida,Martín De Ridder', 'paso 2: solo proveedores con algo aprobado · ' + provs.join(','));
    ok(await p.locator('.pp-falta-aprobar').count() === 0 && await p.locator('[data-accion="aprobar"]').count() === 0, 'sin aviso "Aprobá las cantidades" ni botón de aprobar');
    ok(await p.locator('.grupo-prov.pp [data-accion="enviar"]:disabled, .grupo-prov.pp [data-accion="imprimir"]:disabled').count() === 0 && await p.locator('.grupo-prov.pp [data-accion="enviar"]').count() === 3, 'Imprimir y Enviar habilitados en cada proveedor');
    const bar = p.locator('.grupo-prov.pp[data-prov="Barcena"]');
    ok(await bar.locator(`.pp-h .pp-c`).allInnerTexts().then(x => x.join(',')) === 'Umo Grill', 'Barcena: solo Umo (el café de Trento y el papel del Shopping siguen en el paso 1)');
    ok(/Paso 2 de 3/.test(await p.locator('.vista-head .sub').innerText()), 'título del paso 2');
    ok(await sinDesborde(p), '1300: paso 2 sin desborde');
    await shot(p, '03-enviar-pc');
    // Mover un producto a otro proveedor: sigue aprobado y en el paso 2.
    await bar.locator('.pp-fila[data-prod="morcilla"] .pp-prov select').selectOption(PV.martin);
    await p.waitForFunction(() => !!document.querySelector('.grupo-prov.pp[data-prov="Martín De Ridder"] .pp-fila[data-prod="morcilla"]'), null, { timeout: 5000 }).catch(() => {});
    const destino = db.ordenes.find(o => o.proveedor_id === PV.martin && o.local_id === L.umo && (o.orden_items || []).some(i => i.id === 'u3'));
    ok(!!destino && destino.estado === 'aprobada', 'mover morcilla a Martín: queda en un pedido aprobado · ' + (destino ? destino.id + ' ' + destino.estado : 'sin destino'));
    ok(await p.locator('.grupo-prov.pp[data-prov="Martín De Ridder"] .pp-fila[data-prod="morcilla"]').count() === 1 && await p.locator('.grupo-prov.pp[data-prov="Barcena"] .pp-fila[data-prod="morcilla"]').count() === 0, 'sigue en el paso 2, ahora en Martín');
    await ir(p, '#/pedidos', '.ap-local');
    ok(await p.locator(`.ap-local[data-local="${L.umo}"]`).count() === 0, 'y no vuelve al paso 1');
    // Por producto: solo lo aprobado, sin filtro de estado.
    await ir(p, '#/por-producto', '.ppr-tabla');
    ok(await p.locator('.ppr-seg, [data-filtro]').count() === 0 && await p.locator('.ppr-f[data-prod="cafe"]').count() === 0 && await p.locator('.ppr-f[data-prod="chorizo"]').count() === 1, 'Por producto: solo lo aprobado y sin filtro');

    // ===== Paso 3 · Llega =====
    await ir(p, '#/recibir', '.rec-historial');
    ok(/Martín De Ridder/.test(await p.locator('.rec-historial').innerText()) && /Llegó/.test(await p.locator('.rec-historial').innerText()), 'paso 3: Historial con lo que llegó');
    ok(await p.locator('.subnav-b.is-on').getAttribute('href') === '#/recibir' && /Paso 3 de 3/.test(await p.locator('.vista-head .sub').first().innerText()), 'paso 3 marcado');
    ok(await sinDesborde(p), '1300: paso 3 sin desborde');
    await shot(p, '04-llega-pc');
    // Borrar todos los pedidos vive en Ajustes.
    await ir(p, '#/ajustes', '.aj-lista');
    ok(await p.locator('.zona-pruebas [data-accion="borrar-todo"]').count() === 1, 'Ajustes: "Borrar todos los pedidos" al final');
    await p.locator('.zona-pruebas').scrollIntoViewIfNeeded();
    await shot(p, '07-ajustes-pruebas-pc', false);
    await c.close();
  }

  // ===== Gerencia · celular =====
  {
    const db = datos();
    const { c, p } = await abrir(390, db, '#/pedidos');
    await p.waitForSelector('.ap-local');
    await esperarContador(p, 'pedidos', '3');
    ok(await sinDesborde(p), '390: paso 1 sin desborde');
    ok(await p.locator(`.ap-local[data-local="${L.umo}"] .ap-c-precio`).first().isHidden(), '390: filas compactas (sin precio por fila)');
    await shot(p, '02-aprobar-celular');
    await p.locator(`.ap-local[data-local="${L.umo}"] [data-accion="aprobar-local"]`).click();
    await esperarContador(p, 'compras', '3');
    await ir(p, '#/compras', '.grupo-prov.pp');
    ok(await sinDesborde(p), '390: paso 2 sin desborde');
    await shot(p, '03b-enviar-celular');
    await ir(p, '#/recibir', '.rec-historial');
    ok(await sinDesborde(p), '390: paso 3 sin desborde');
    await shot(p, '04b-llega-celular');
    await c.close();
  }

  // ===== Encargado · Pedidos =====
  {
    const db = datos();
    const { c, p } = await abrir(390, db, '#/mis-pedidos', U.umo);
    await p.waitForSelector('.mis-hacer');
    await p.waitForSelector('.mis-grupo');
    ok(await p.locator('.mis-hacer').innerText() === 'Hacer pedido' && await p.locator('.mis-hacer').getAttribute('href') === '#/pedir', 'encargado: botón grande "Hacer pedido" → #/pedir');
    const grupos = await p.locator('.mis-g-t').allInnerTexts();
    ok(grupos.join(' | ') === 'POR LLEGAR · 1 | PEDIDOS DE ESTA SEMANA · 3' || grupos.join(' | ').toUpperCase() === 'POR LLEGAR · 1 | PEDIDOS DE ESTA SEMANA · 3', 'grupos "Por llegar · 1" y "Pedidos de esta semana · 3" · ' + grupos.join(' | '));
    ok(await p.locator('.mis-llegar [data-llego="o-flo"]').innerText() === 'Llegó', 'Por llegar con el botón "Llegó"');
    const est = await p.locator('.mis-semana .estado').allInnerTexts();
    ok(est.includes('Para aprobar') && est.includes('Aprobado'), 'estados "Para aprobar" y "Aprobado" · ' + est.join(','));
    ok(/Llegaron \(últimos 7 días\): Martín De Ridder/.test(await p.locator('.mis-llegaron').innerText()), 'línea gris "Llegaron (últimos 7 días)"');
    const txt = await p.locator('#view').innerText();
    ok(!/\$/.test(txt) && !/Sin proveedor/.test(txt), 'sin precios ni "Sin proveedor"');
    ok(await sinDesborde(p), '390: Pedidos del encargado sin desborde');
    await shot(p, '05-encargado-pedidos-celular');
    await p.evaluate(() => { location.hash = '#/mas'; });
    await p.waitForSelector('.lg-fila');
    ok(!/Pedir de la lista completa/.test(await p.locator('#view').innerText()), 'Más del encargado sin "Pedir de la lista completa"');
    await c.close();
  }

  // ===== Encargado · Hacer pedido (una sola pantalla) y Revisar, a 390 px =====
  {
    const OUT2 = path.resolve(process.argv[3] || '/mnt/project-files/pedidos-orden/carga-despues');
    fs.mkdirSync(OUT2, { recursive: true });
    const foto = async (p, n, full = true) => { await limpiar(p); await p.waitForTimeout(250); return p.screenshot({ path: path.join(OUT2, n + '.png'), fullPage: full }); };
    const db = base({ ahora: DOMINGO });
    // Un acceso viejo a un proveedor (#/pedir-prov/<id>) lleva a #/pedir y baja hasta esa sección.
    const { c, p } = await abrir(390, db, '#/pedir-prov/' + PV.martin, U.umo);
    await p.waitForFunction(() => location.hash === '#/pedir' && document.querySelector('.prod[data-id]'), null, { timeout: 8000 }).catch(() => {});
    await p.waitForTimeout(700);
    ok(await p.evaluate(() => location.hash) === '#/pedir', '#/pedir-prov/<id> redirige a #/pedir');
    const pvTop = await p.evaluate((id) => { const t = [...document.querySelectorAll('.pv-t')].find(x => x.dataset.pid === id); return t ? Math.round(t.getBoundingClientRect().top) : null; }, PV.martin);
    const scr = await p.evaluate(() => { const m = document.querySelector('.main'); return { top: Math.round(m.scrollTop), max: m.scrollHeight - m.clientHeight }; });
    ok(pvTop !== null && pvTop >= 0 && (pvTop < 300 || scr.top >= scr.max - 2) && (scr.top > 0 || scr.max < 50), 'y baja hasta la sección de Martín De Ridder · top ' + pvTop + ' · scroll ' + JSON.stringify(scr));
    ok(await p.locator('.vista-head .titulo').innerText() === 'Hacer pedido' && /Umo Grill/.test(await p.locator('.vista-head .sub').innerText()), 'título "Hacer pedido" + local');
    ok(await p.locator('.aviso-linea').count() === 1 && (await p.locator('.aviso-linea').boundingBox()).height < 30, 'aviso de cierre en una línea');
    ok((await p.locator('.toolbar-fija #buscar').count()) === 1, 'buscador fijo arriba');
    const segs = await p.locator('.seg-pedir .seg-b').allInnerTexts();
    ok(segs.join(' · ') === 'Sugerido · Todo el catálogo' && await p.locator('.seg-pedir .seg-b.is-on').getAttribute('data-modo') === 'sug', 'segmento "Sugerido · Todo el catálogo", arranca en Sugerido · ' + segs.join(' · '));
    ok(await p.locator('.chip, .chip-mio, .chip-frec').count() === 0, 'sin chips de categoría, "Lo de siempre" ni "En mi pedido"');
    const filasSug = await p.locator('.prod[data-id]').evaluateAll(es => es.map(e => ({ id: e.dataset.id, sug: Number(e.dataset.sug) || 0, v: e.querySelector('.step-val').value, m: e.querySelector('.prod-m').innerText.replace(/\s+/g, ' ').trim() })));
    ok(filasSug.length > 0 && filasSug.every(f => f.sug > 0 || f.v !== ''), 'Sugerido: solo lo sugerido o lo que ya está en el pedido · ' + filasSug.map(f => f.id + '=' + f.v).join(', '));
    ok(filasSug.every(f => /^(Quedan \S+|Queda poco|Sin conteo)/.test(f.m)), 'cada fila dice "Quedan N", "Queda poco" o "Sin conteo" · ' + filasSug.map(f => f.m).join(' / '));
    ok(filasSug.filter(f => f.sug > 0).every(f => new RegExp('Sugerido ' + String(f.sug).replace('.', ',')).test(f.m)), 'y "· Sugerido N" cuando hay sugerido');
    const heads = await p.locator('.pv-t').evaluateAll(es => es.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
    ok(heads.length > 0 && heads.every(t => /^.+ · (cierra|para|hasta)|^Otros \(gerencia elige proveedor\)$/.test(t)), 'agrupado por proveedor con el corte ("Barcena · cierra mié") · ' + heads.join(' | '));
    const primero = await p.locator('.pv-t[data-pid="' + PV.barcena + '"] ~ .prod').first().getAttribute('data-id');
    const rojos = await p.evaluate(() => [...document.querySelectorAll('.prod .quedan.is-poco')].map(e => e.closest('.prod').dataset.id));
    ok(!rojos.length || rojos.includes(primero) || !rojos.some(id => ['limon', 'chorizo', 'morcilla'].includes(id)), 'urgentes primero en su proveedor · primero ' + primero + ' · urgentes ' + rojos.join(','));
    const unaLinea = await p.evaluate(() => [...document.querySelectorAll('.prod-fila .prod-n')].every(e => e.getBoundingClientRect().height < 26));
    ok(unaLinea, 'nombres en una sola línea');
    const conQ = await p.evaluate(() => { const r = [...document.querySelectorAll('.prod.is-on')][0]; if (!r) return null; const cs = getComputedStyle(r); return { sh: cs.boxShadow, fw: getComputedStyle(r.querySelector('.step-val')).fontWeight, u: r.querySelector('.step-u').innerText }; });
    ok(conQ && /inset/.test(conQ.sh) && Number(conQ.fw) >= 700 && conQ.u.length > 0, 'fila con cantidad: borde rojo, número en negrita y la unidad en la caja · ' + JSON.stringify(conQ));
    const btnH = await p.locator('.prod .st-compacto .step-btn').first().boundingBox();
    ok(btnH && Math.round(btnH.height) === 40 && Math.round(btnH.width) === 40, 'botones de 40 px');
    ok(await sinDesborde(p), '390: Hacer pedido sin desborde');
    ok(!/\$/.test(await p.locator('#view').innerText()), 'sin "$" en Hacer pedido');
    await p.evaluate(() => { document.querySelector('.main').scrollTop = 0; });
    await foto(p, '01-sugerido', false);

    // Todo el catálogo: aparecen también los que no hacen falta (con "—").
    await p.locator('.seg-pedir .seg-b[data-modo="todo"]').click();
    await p.waitForTimeout(200);
    const nTodo = await p.locator('.prod[data-id]').count();
    ok(nTodo > filasSug.length && await p.locator('.seg-pedir .seg-b.is-on').getAttribute('data-modo') === 'todo', `Todo el catálogo muestra más productos (${nTodo} > ${filasSug.length})`);
    const vacia = await p.evaluate(() => { const i = [...document.querySelectorAll('.prod .step-val')].find(x => x.value === ''); if (!i) return null; const u = i.parentElement.querySelector('.step-u'); return { ph: i.placeholder, u: u ? getComputedStyle(u).display : 'sin' }; });
    ok(vacia && vacia.ph === '—' && (vacia.u === 'none' || vacia.u === 'sin'), 'el 0 se ve "—" (sin unidad ni 0) · ' + JSON.stringify(vacia));
    ok(await p.locator('.pv-t[data-prov="Sin proveedor"]').count() === 1 && /Otros \(gerencia elige proveedor\)/.test(await p.locator('.pv-t[data-prov="Sin proveedor"]').innerText()), 'sin proveedor al final: "Otros (gerencia elige proveedor)"');
    await p.evaluate(() => { const m = document.querySelector('.main'); m.scrollTop = m.scrollHeight; });
    await p.waitForTimeout(300);
    const tapa = await p.evaluate(() => { const fs = [...document.querySelectorAll('.prod[data-id]')]; const u = fs[fs.length - 1].getBoundingClientRect(); const b = document.querySelector('.pill').getBoundingClientRect(); return { fila: Math.round(u.bottom), barra: Math.round(b.top) }; });
    ok(tapa.fila <= tapa.barra, 'la última fila queda por encima de la barra · ' + JSON.stringify(tapa));
    ok(await sinDesborde(p), '390: Todo el catálogo sin desborde');
    await p.evaluate(() => { document.querySelector('.main').scrollTop = 0; });
    await foto(p, '02-todo', false);

    // Buscar recorre todo el catálogo; se carga desde el resultado.
    await p.locator('#buscar').fill('servi');
    await p.waitForTimeout(250);
    const enc = await p.locator('.prod[data-id]').evaluateAll(es => es.map(e => e.dataset.id));
    ok(enc[0] === 'servilleta' && await p.locator('.seg-pedir .seg-b.is-on').count() === 0, 'buscar "servi" encuentra Servilletas · ' + enc.join(','));
    const fs1 = p.locator('.prod[data-id="servilleta"]');
    const antes = await fs1.locator('.step-val').inputValue();
    await fs1.locator('.step-btn').last().click();
    const desp = await fs1.locator('.step-val').inputValue();
    ok(Number(desp.replace(',', '.')) === (Number(antes.replace(',', '.')) || 0) + 1 && await fs1.evaluate(e => e.classList.contains('is-on')) && /paquete/.test(await fs1.locator('.step-u').innerText()), `+ suma 1 con la unidad en la caja (${antes || '—'} → ${desp} ${await fs1.locator('.step-u').innerText()})`);
    await foto(p, '03-buscar', false);
    await p.locator('#buscar').fill('coca');
    await p.waitForTimeout(250);
    await p.locator('.prod[data-id="coca"] .step-val').fill('3');
    await p.locator('.prod[data-id="coca"] .step-val').press('Tab');
    await p.locator('.busca-x').click();
    await p.waitForTimeout(200);
    const pill = await p.locator('.pill').innerText();
    ok(/^Revisar pedido · \d+ productos?$/.test(pill.trim()) && !(await p.locator('.pill').isDisabled()), 'barra "Revisar pedido · N productos" · ' + pill.trim());

    // Revisar: lista simple por proveedor, "Otros" para lo sin proveedor, sin cajas de entrega.
    await p.locator('.pill').click();
    await p.waitForSelector('.grupo-prov');
    const gr = await p.locator('.grupo-prov').evaluateAll(es => es.map(e => ({ prov: e.dataset.prov, t: e.querySelector('.gp-t').innerText, n: e.querySelectorAll('.prod').length })));
    ok(gr.some(g => g.prov === 'Sin proveedor' && g.t === 'Otros (gerencia elige proveedor)') && gr[gr.length - 1].prov === 'Sin proveedor', 'Revisar: "Otros (gerencia elige proveedor)" al final · ' + gr.map(g => g.t + ':' + g.n).join(', '));
    const tRev = await p.locator('#view').innerText();
    ok(!/Entrega:|Corte:|mínimo|\$/.test(tRev), 'Revisar sin "Entrega", "Corte", mínimo ni "$"');
    // Etiqueta de depósito: cantidades en IBM Plex Mono (la letra de la etiqueta), nunca la JetBrains Mono vieja.
    const fams = await p.evaluate(() => [...document.querySelectorAll('.grupo-prov .gp-c, .grupo-prov .step-val')].map(e => getComputedStyle(e).fontFamily));
    ok(fams.length && !fams.some(f => /JetBrains/i.test(f)) && fams.filter(f => /^"?IBM Plex Mono/.test(f)).length > 0, 'Revisar: cantidades en IBM Plex Mono · ' + [...new Set(fams)].join(' | '));
    ok(await p.locator('#rev-nombre').count() === 0, 'con el nombre guardado no lo pide');
    ok(await p.locator('.grupo-prov .prod .st-compacto .step-u').first().innerText() !== '', 'filas con el control compacto y la unidad');
    ok(await sinDesborde(p), '390: Revisar sin desborde');
    await foto(p, '04-revisar', false);

    // Mandar con un corte en Florida: Barcena y Otros salen; Florida queda para reintentar.
    let fallar = true;
    await c.route(/\/rest\/v1\/orden_items/, async (route) => {
      const req = route.request();
      if (req.method() !== 'POST' || !fallar) return route.fallback();
      const arr = [].concat(JSON.parse(req.postData() || '[]'));
      const o = db.ordenes.find(x => x.id === arr[0].orden_id);
      if (!o || o.proveedor_id !== PV.florida) return route.fallback();
      fallar = false;
      return route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'corte de prueba' }) });
    });
    const nAntes = db.ordenes.length;
    await p.locator('[data-accion="mandar"]').click();
    await p.waitForSelector('.form-err .banner', { timeout: 8000 }).catch(() => {});
    for (let i = errores.length - 1; i >= 0; i--) if (/status of 500/.test(errores[i])) errores.splice(i, 1); // el corte es a propósito
    const nuevas = () => db.ordenes.slice(0, db.ordenes.length - nAntes);
    const deProv = (id) => nuevas().filter(o => o.proveedor_id === id);
    ok(deProv(PV.barcena).length === 1 && deProv(null).length === 1 && deProv(PV.florida).length === 1 && nuevas().every(o => o.estado === 'borrador'), 'una orden borrador por proveedor; lo sin proveedor con proveedor_id null');
    ok(deProv(null)[0].orden_items.some(i => i.producto_id === 'servilleta'), 'las servilletas van en la orden sin proveedor');
    ok(deProv(PV.florida)[0].orden_items.length === 0 && await p.locator('.grupo-prov').count() === 1 && await p.locator('.grupo-prov').getAttribute('data-prov') === 'Distribuidora Florida', 'el corte deja solo Florida para reintentar');
    ok(await p.locator('[data-accion="mandar"]').innerText() === 'Reintentar lo que falta' && await p.evaluate(() => location.hash) === '#/revisar', 'botón "Reintentar lo que falta", sin salir de Revisar');
    // Antes de reintentar se suma otro producto de Florida: entra en el reintento, sin duplicar nada.
    await p.locator('.volver').click();
    await p.waitForSelector('.prod[data-id]');
    await p.locator('#buscar').fill('cerveza');
    await p.waitForTimeout(250);
    const cer = p.locator('.prod[data-id="cerveza"]');
    await cer.locator('.step-val').fill('2'); await cer.locator('.step-val').press('Tab');
    await p.locator('.pill').click();
    await p.waitForSelector('.grupo-prov');
    ok(await p.locator('.grupo-prov').count() === 1 && await p.locator('.grupo-prov .prod').count() === 2, 'Revisar: solo Florida, con la cerveza sumada');
    const itemsBar = deProv(PV.barcena)[0].orden_items.length, itemsSin = deProv(null)[0].orden_items.length;
    await p.locator('[data-accion="mandar"]').click();
    await p.waitForFunction(() => /mis-pedidos/.test(location.hash), null, { timeout: 8000 }).catch(() => {});
    const flo = deProv(PV.florida);
    const ids = flo.length === 1 ? flo[0].orden_items.map(i => i.producto_id).sort() : [];
    ok(flo.length === 1 && ids.join(',') === 'cerveza,coca', 'el reintento usa la misma orden de Florida con coca y cerveza, una vez cada una · ' + flo.length + ' · ' + ids.join(','));
    ok(deProv(PV.barcena).length === 1 && deProv(PV.barcena)[0].orden_items.length === itemsBar && deProv(null)[0].orden_items.length === itemsSin, 'Barcena y Otros no se repiten');
    ok(await p.evaluate(() => location.hash) === '#/mis-pedidos', 'después de mandar va a Pedidos (#/mis-pedidos)');
    ok(await p.locator('.mis-hacer').getAttribute('href') === '#/pedir', '"Hacer pedido" lleva a #/pedir');
    await c.close();
  }

  // ===== Gerencia · Cargar pedido para un local (misma pantalla), a 390 px =====
  {
    const OUT2 = path.resolve(process.argv[3] || '/mnt/project-files/pedidos-orden/carga-despues');
    const db = base({ ahora: DOMINGO });
    const { c, p } = await abrir(390, db, '#/cargar');
    await p.waitForSelector('.prod[data-id]');
    await p.waitForTimeout(500);
    ok(await p.locator('.vista-head .titulo').innerText() === 'Hacer pedido' && await p.locator('.seg-pedir .seg-b').count() === 2, 'gerencia #/cargar: la misma pantalla "Hacer pedido" con Sugerido · Todo');
    ok(await p.locator('.prod .st-compacto').count() > 0 && await sinDesborde(p), 'gerencia: control compacto y sin desborde');
    await limpiar(p); await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(OUT2, '05-g-cargar.png'), fullPage: false });
    await c.close();
  }

  await browser.close();
  srv.close();
  const reales = errores.filter(e => !/mock: ruta no prevista (GET|POST) \/rest\/v1\/(rpc\/|entradas|precios|facturas_locales)/.test(e));
  ok(!reales.length, 'sin errores de página · ' + reales.slice(0, 5).join(' | '));
  console.log(`\n${fallas ? fallas + ' FALLAS' : 'Todo OK'} · capturas en ${OUT}`);
  process.exit(fallas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
