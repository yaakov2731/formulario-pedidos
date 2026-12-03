// Vista del encargado: Hacer pedido (#/pedir, con el pedido sugerido cargado), Revisar pedido y la pestaña Pedidos.
// El sugerido sale de reposicion.js (lo mismo que el resultado del cierre): uso por día abierto × días que abre la semana
// − lo que quedó en el último cierre − lo pedido sin recibir, al bulto. Lo que no alcanza para la próxima apertura dice
// "Queda poco" y va primero. Sin historial: el campo vacío y "Sin conteo", nunca un número inventado.
import { mount, h, norm, fmtNum, groupBy, porTexto, porTandas, lsGet, lsSet, debounce, esCarta, avisoCierre, esFlorida, fechaCorta, ESTADOS_LOCAL, esBulto, plural, jornadaISO, sumarDias } from './util.js';
import { swr, cargarCatalogo, cargarStock, cargarProveedoresBasico, cargarLocales, buscarServidor, misOrdenes, crearOrdenSolo, agregarItems, mensajeError, datosReposicion } from './api.js';
import { icon, stepper, esqueleto, vacio, banner, toast, campo, tituloGrande, botonFijo } from './ui.js';
import { entregaDe } from './sugerido.js';
import { planLocal } from './reposicion.js';
import { buscar, frecuencia, masUsados, anotarUso } from './busqueda.js';

const S = { lid: null, uid: null, local: null, prods: [], stock: new Map(), provs: new Map(), draft: {}, guardado: null, listo: false, offline: false,
  cons: new Map(), pend: new Map(), sug: new Map(), mis: null, misErr: null, rep: null, quedan: new Map(), plan: null };
const SIN_PROV = '__sin__';

// Cada encargado arma su propio pedido del local, que queda guardado en el celular hasta que lo envía. Arranca con el sugerido:
// en el borrador queda solo lo que el encargado tocó (también un 0, que quiere decir "esto no"). Los 0 valen para la semana
// de pedido en curso (de jueves a miércoles); las cantidades cargadas, 21 días como antes.
const claveBorrador = () => 'pedido:' + S.lid + ':' + (S.uid || '');
const semanaPedido = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 3) % 7)); return x.getTime(); };
function cargarBorrador() {
  const d = lsGet(claveBorrador());
  const vigente = d && d.t && Date.now() - d.t < 21 * 864e5;
  const mismaSemana = vigente && d.sem === semanaPedido();
  S.draft = vigente ? Object.fromEntries(Object.entries(d.q || {}).filter(([, v]) => v > 0 || (v === 0 && mismaSemana))) : {};
  S.guardado = vigente && Object.keys(S.draft).length ? d.t : null;
}
function guardarBorrador() {
  for (const k of Object.keys(S.draft)) if (!(S.draft[k] >= 0)) delete S.draft[k];
  S.guardado = Object.keys(S.draft).length ? Date.now() : null;
  lsSet(claveBorrador(), { t: Date.now(), sem: semanaPedido(), q: S.draft });
}
const tocado = (p) => Object.prototype.hasOwnProperty.call(S.draft, p.id);
const cantidad = (p) => (tocado(p) ? S.draft[p.id] : (S.sug.get(p.id) || 0));
const sinHistorial = (p) => S.sug.has(p.id) && S.sug.get(p.id) === null;
// Lo que queda: lo contado en el último cierre (de los últimos 7 días) + lo que llegó después; sin cierre, el stock del sistema.
// El cierre recién guardado en este equipo (hoja.js) manda: así Pedir arma las mismas cantidades que mostró el resultado.
function quedanDe() {
  const hoy = jornadaISO();
  const m = new Map(S.stock);
  const desde = sumarDias(hoy, -7);
  let fecha = null, q = null, recep = new Map();
  if (S.rep && S.rep.ultimo && S.rep.ultimo >= desde) {
    fecha = S.rep.ultimo; q = new Map();
    for (const [id, xs] of S.rep.cierres || []) { const x = xs.find(([f]) => f === fecha); if (x) q.set(id, x[1]); }
    recep = new Map(S.rep.recep || []);
  }
  const loc = lsGet('cierre:' + S.lid);
  if (loc && loc.fecha && loc.fecha >= desde && (!fecha || loc.fecha >= fecha) && loc.q) {
    if (loc.fecha !== fecha) recep = new Map();
    fecha = loc.fecha; q = new Map(Object.entries(loc.q).map(([k, v]) => [k, Number(v) || 0]));
  }
  if (q) for (const [id, v] of q) m.set(id, Math.round((v + (recep.get(id) || 0)) * 1000) / 1000);
  S.cierreFecha = fecha;
  return m;
}
const recalcular = () => {
  S.quedan = quedanDe();
  S.plan = planLocal({ prods: S.prods, quedan: S.quedan, cons: S.cons, pend: S.pend, local: S.local, hoy: jornadaISO(), cierre: S.cierreFecha || null });
  S.sug = new Map([...S.plan.items].map(([id, e]) => [id, e.pedir]));
};
const quedan = (p) => S.quedan.get(p.id) || 0;
const marca = (p) => { const e = S.plan && S.plan.items.get(p.id); return e && e.pedir > 0 ? (e.c === 'rojo' ? 'rojo' : e.c === 'amar' ? 'amar' : null) : null; };

// Comprar (gerencia) y el resultado del cierre dejan el pedido armado: q = { producto_id: cantidad } (0 = "esto no").
export function precargarPedido(lid, uid, q) {
  const k = 'pedido:' + lid + ':' + (uid || '');
  const prev = lsGet(k);
  const base = prev && prev.t && Date.now() - prev.t < 21 * 864e5 ? (prev.q || {}) : {};
  const nuevo = { ...base, ...q };
  lsSet(k, { t: Date.now(), sem: semanaPedido(), q: nuevo });
  if (S.lid === lid && S.uid === (uid || null)) { S.draft = { ...nuevo }; S.guardado = Date.now(); }
}
const pedidoActual = () => S.prods.filter(p => p.activo !== false && !esCarta(p) && cantidad(p) > 0);

async function cargar(ctx, alActualizar) {
  const lid = ctx.perfil.local_id, uid = ctx.perfil.id || null;
  if (S.lid !== lid || S.uid !== uid) {
    Object.assign(S, { lid, uid, prods: [], stock: new Map(), provs: new Map(), local: null, listo: false, cons: new Map(), pend: new Map(), sug: new Map(), mis: null, misErr: null,
      rep: null, quedan: new Map(), plan: null, jcat: null, jstk: null, jprv: null, jloc: null, jsug: null, jmis: null });
    cargarBorrador();
  }
  const pon = (clave, fn) => (d, _cache, err) => { const j = JSON.stringify(d); if (j === (S['j' + clave])) return; S['j' + clave] = j; fn(d); S.offline = !!err; recalcular(); alActualizar(); };
  const tareas = [
    swr('cat:' + lid, () => cargarCatalogo(lid), pon('cat', d => { S.prods = d; })),
    swr('stk:' + lid, () => cargarStock(lid), pon('stk', d => { S.stock = new Map(d.map(r => [r.producto_id, Number(r.stock)])); })),
    swr('provb', cargarProveedoresBasico, pon('prv', d => { S.provs = new Map(d.map(p => [p.id, p])); })),
    swr('locales', cargarLocales, pon('loc', d => { S.local = d.find(l => l.id === lid) || d[0] || null; }))
  ];
  // El sugerido y Mis pedidos no frenan la pantalla: si fallan, Pedir anda igual (sin sugerido: "Sin conteo").
  const hoy = jornadaISO();
  swr('rep:' + lid, () => datosReposicion(lid, hoy), pon('sug', d => { if (d && d.hoy === hoy) { S.rep = d; S.cons = new Map(d.cons); S.pend = new Map(d.pend); } })).catch(() => {});
  // Los pedidos enviados alimentan también "Lo de siempre" y el orden del buscador (gerencia los usa sin la sección).
  swr('ord:' + lid, () => misOrdenes(lid), (d, _c, e) => {
    S.misErr = e ? 'Sin conexión: mostrando lo último que guardamos.' : null;
    const j = JSON.stringify(d); if (j === S.jmis) return; S.jmis = j; S.mis = d; alActualizar();
  })
    .catch((e) => { if (!S.mis) { S.mis = []; S.misErr = mensajeError(e); alActualizar(); } });
  const res = await Promise.allSettled(tareas);
  S.listo = true;
  const fallo = res.find(r => r.status === 'rejected');
  if (fallo && !S.prods.length) throw fallo.reason;
  if (fallo) S.offline = true;
  alActualizar();
}

// ---------- render principal ----------
// #/pedir es la única pantalla para pedir. #/pedir-prov y #/pedir-prov/<id> (accesos viejos) llevan a #/pedir; con <id>
// baja hasta la sección de ese proveedor.
let destinoProv = null;
export async function render(root, ctx, id) {
  if (id === 'pedir-prov') {
    destinoProv = decodeURIComponent((location.hash.split('/')[2] || '').trim()) || null;
    if (destinoProv) filtro.q = '';
    location.replace('#/' + (ctx.rutaPedir || 'pedir'));
    return () => {};
  }
  let pinta;
  const act = rafOnce(() => pinta && pinta());
  if (S.lid !== ctx.perfil.local_id) { S.lid = null; }
  // #/mis-pedidos (destino después de enviar) es la pestaña Pedidos del encargado.
  const opc = { aMis: id === 'mis-pedidos' && !ctx.gerencia };
  // Desde "Armar el pedido con esto" (cierre) o "Armar orden" (Comprar): se abre en Sugerido, con el pedido a la vista.
  let desde = null;
  try { desde = sessionStorage.getItem('stock:pedir-desde-cierre'); sessionStorage.removeItem('stock:pedir-desde-cierre'); } catch (_e) { /* nada */ }
  if (desde && id !== 'revisar') { filtro.modo = 'sug'; filtro.q = ''; opc.armado = true; }
  if (id === 'revisar') pinta = () => pintarRevisar(root, ctx);
  else if (opc.aMis) pinta = () => pintarMis(root);
  else pinta = () => pintarPedir(root, ctx, opc);
  const p = cargar(ctx, () => { if (ctx.alive()) act(); });
  try { await p; } catch (e) { if (!S.prods.length) throw e; }
  recalcular(); // el cierre recién guardado (o lo que dejó Comprar) puede haber cambiado sin datos nuevos del servidor
  opc.cargado = true; // recién ahora se puede bajar hasta un proveedor (main.js sube al principio al terminar render)
  if (ctx.alive()) pinta();
  return () => {};
}

function rafOnce(fn) { let q = false; return () => { if (q) return; q = true; requestAnimationFrame(() => { q = false; fn(); }); }; }

function cabecera(titulo, sub) {
  return tituloGrande(titulo, sub);
}

// Unidades: lo que queda se cuenta en la unidad de uso; lo que se pide, en la de compra (bultos si se compra por bulto).
const uQueda = (p, n) => plural(p.unidad_uso || p.unidad_compra || 'unidad', n);
const uPide = (p, n) => plural(esBulto(p) ? p.unidad_compra : (p.unidad_compra || p.unidad_uso || 'unidad'), n);
const corta = (t) => (/^unidad(es)?$/i.test(t) ? 'u.' : t);
const uCaja = (p, n) => corta(uPide(p, n || 2));
const textoQueda = (p) => { const q = quedan(p); return `${fmtNum(q, 2) || '0'} ${corta(uQueda(p, q))}`; };
// Proveedor de cada producto (sin proveedor cargado: "Otros", gerencia lo elige) y su corte corto ("cierra mié").
const provDe = (p) => (p.proveedor_id && S.provs.has(p.proveedor_id) ? p.proveedor_id : SIN_PROV);
const tituloProv = (k) => (k === SIN_PROV ? 'Otros (gerencia elige proveedor)' : ((S.provs.get(k) || {}).nombre || 'Proveedor'));
const corteCorto = (k) => {
  if (k === SIN_PROV) return '';
  const c = entregaDe(tituloProv(k)).corte || '';
  return (c.charAt(0).toLowerCase() + c.slice(1)).replace('el miércoles', 'mié');
};
// Urgentes (no alcanza para la próxima apertura) primero; después por nombre.
const porUrgencia = (a, b) => (marca(b) === 'rojo') - (marca(a) === 'rojo') || porTexto(a.nombre, b.nombre);

// ---------- Pedir ----------
// Una sola lista: arriba el buscador (busca en todo el catálogo) y dos vistas, "Sugerido" (lo que conviene pedir y lo que
// ya está en el pedido) y "Todo el catálogo", agrupadas por proveedor como se mandan.
let filtro = { q: '', modo: null }; // modo: 'sug' | 'todo' | null (elige solo: Sugerido si hay algo, si no Todo)
let extraIds = null; // ids que devolvió la búsqueda del servidor
let listaPrevia = null; // al repintar con datos frescos se mantiene lo que ya se veía
const enSugerido = (p) => (S.sug.get(p.id) || 0) > 0 || cantidad(p) > 0;

function pintarPedir(root, ctx, opc = {}) {
  const nombreLocal = S.local ? S.local.nombre : '';
  const aviso = avisoCierre();
  const activos = S.prods.filter(p => p.activo !== false && !esCarta(p));
  // Lo oculto (lo que casi no se pide, como el resto de la lista de un mayorista) solo aparece al buscar o si ya está en el pedido.
  const aLaVista = (p) => !p.oculto || cantidad(p) > 0;
  const nOcultos = activos.filter(p => p.oculto).length;
  const frec = frecuencia(S.lid, S.mis || []);
  const top = masUsados(activos, frec, 24);
  const lista = h('div', { class: 'lista lista-pedir', id: 'lista-prod' });
  const pill = botonFijo('', () => ctx.ir('revisar'), { clase: 'pill' });
  const conSug = [...S.sug.values()].some(v => v > 0);
  const haySug = activos.some(enSugerido);
  const modo = () => filtro.modo || (haySug ? 'sug' : 'todo');

  const estado = h('div', { class: 'borrador', 'aria-live': 'polite' });
  const actualizarPill = () => {
    const n = pedidoActual().length;
    pill.disabled = n === 0;
    pill.replaceChildren(icon('pedir', 20), h('span', { text: n ? `Revisar pedido · ${n} ${n === 1 ? 'producto' : 'productos'}` : 'Revisar pedido · nada cargado' }));
    // El aviso de "guardado" aparece cuando el encargado tocó algo (lo sugerido no hace falta guardarlo).
    const tocados = Object.keys(S.draft).length;
    estado.hidden = !tocados || (n === 0 && !conSug);
    if (!estado.hidden) {
      const hora = S.guardado ? new Date(S.guardado).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '';
      estado.replaceChildren(icon('check', 16), h('span', { text: n ? `Guardado${hora ? ' ' + hora : ''}. Seguí cuando quieras.` : 'Pedido vacío.' }),
        conSug ? h('button', { class: 'btn btn-text', type: 'button', text: 'Volver al sugerido', on: { click: alSugerido } }) : null,
        n ? h('button', { class: 'btn btn-text', type: 'button', text: 'Vaciar', on: { click: vaciar } }) : null);
    }
  };
  function vaciar() {
    if (!confirm('¿Vaciar el pedido? Se borran todas las cantidades, también las sugeridas.')) return;
    S.draft = {};
    for (const [id, v] of S.sug) if (v > 0) S.draft[id] = 0;
    guardarBorrador();
    pintarPedir(root, ctx);
  }
  function alSugerido() {
    if (!confirm('¿Volver al pedido sugerido? Se borran los cambios que hiciste.')) return;
    S.draft = {}; guardarBorrador();
    pintarPedir(root, ctx);
  }

  let aprox = null; // ids encontrados con algún error de tipeo
  // Fila de dos líneas: el nombre y, abajo, cuánto queda y lo sugerido. A la derecha [−] [3 kg] [+]; "—" es nada.
  const fila = (p) => {
    const q = cantidad(p);
    const sug = S.sug.get(p.id);
    const st = stepper({ value: q, label: `Pedir ${p.nombre}`, unidad: (n) => uCaja(p, n), compacto: true, onChange: (v) => {
      S.draft[p.id] = v; guardarBorrador(); actualizarPill();
      if (v > 0) anotarUso(S.lid, p.id);
      row.classList.toggle('is-on', v > 0);
    } });
    const m = marca(p);
    const queda = sinHistorial(p) ? h('span', { class: 'sin-hist', text: 'Sin conteo' })
      : m === 'rojo' ? h('span', { class: 'quedan is-poco', title: 'Quedan ' + textoQueda(p) }, 'Queda poco')
        : h('span', { class: 'quedan' }, 'Quedan ', h('b', { class: 'num', text: textoQueda(p) }));
    const row = h('article', { class: 'prod prod-fila' + (q > 0 ? ' is-on' : ''), 'data-id': p.id, 'data-sug': S.sug.has(p.id) ? String(sug) : null },
      h('h3', { class: 'prod-n', text: p.nombre, title: p.nombre }),
      h('p', { class: 'prod-m' }, queda,
        sug > 0 ? h('span', { class: 'prod-sug', text: '· Sugerido ' + fmtNum(sug, 3) }) : null,
        aprox && aprox.has(p.id) ? h('span', { class: 'tag-aprox', text: 'Parecido' }) : null),
      h('div', { class: 'prod-p' }, st.el));
    return row;
  };

  const pintarLista = (inicial = 0) => {
    const q = norm(filtro.q);
    aprox = null;
    if (!S.listo && !activos.length) { lista.replaceChildren(esqueleto(6)); return; }
    marcarModo();
    if (q) {
      // Busca en todo el catálogo, tolerante a errores ("chorzio", "muzarela", "cocacola"), con lo que más usa el local primero.
      const res = buscar(activos, filtro.q, { frec });
      aprox = new Set(res.filter(r => r.aprox).map(r => r.p.id));
      const ids = new Set(res.map(r => r.p.id));
      const extra = extraIds ? activos.filter(p => extraIds.has(p.id) && !ids.has(p.id)) : [];
      const vis = [...res.map(r => r.p), ...extra];
      cuenta.textContent = vis.length ? `${vis.length} ${vis.length === 1 ? 'producto' : 'productos'}` : '';
      if (!vis.length) { lista.replaceChildren(vacio('No encontramos ese producto', 'Probá con otra palabra.')); return; }
      const soloAprox = vis.every(p => aprox.has(p.id));
      const cab = soloAprox ? [() => h('p', { class: 'quisiste', text: `No hay "${filtro.q.trim()}" exacto. ¿Quisiste decir…?` })] : [];
      porTandas(lista, [...cab, ...vis.map(p => () => fila(p))], 60, inicial); return;
    }
    cuenta.textContent = '';
    const enSug = modo() === 'sug';
    const vis = activos.filter(enSug ? enSugerido : aLaVista);
    if (!vis.length) {
      if (enSug) {
        lista.replaceChildren(vacio('Nada sugerido por ahora', 'Mirá todo el catálogo o buscá un producto.'),
          h('p', { class: 'mas-buscar' }, h('button', { class: 'btn btn-text', type: 'button', text: 'Ver todo el catálogo', on: { click: () => elegirModo('todo') } })));
        return;
      }
      lista.replaceChildren(vacio('Sin productos', 'Todavía no hay productos cargados para este local.')); return;
    }
    // Agrupado por proveedor (como se manda el pedido), con su corte. Sin proveedor, al final.
    const g = groupBy(vis, provDe);
    const frag = [];
    for (const k of [...g.keys()].sort((a, b) => (a === SIN_PROV) - (b === SIN_PROV) || porTexto(tituloProv(a), tituloProv(b)))) {
      const corte = corteCorto(k);
      frag.push(() => h('h2', { class: 'cat-t pv-t', 'data-prov': k === SIN_PROV ? 'Sin proveedor' : tituloProv(k), 'data-pid': k },
        h('span', { class: 'pv-n', text: tituloProv(k) }), corte ? h('span', { class: 'pv-c', text: '· ' + corte }) : null),
        ...g.get(k).sort(porUrgencia).map(p => () => fila(p)));
    }
    if (!enSug && nOcultos) frag.push(() => h('p', { class: 'mas-buscar' }, icon('buscar', 16), h('span', { text: `Hay ${nOcultos} productos más que se piden poco. Buscalos por nombre arriba.` })));
    porTandas(lista, frag, 60, destinoProv ? frag.length : inicial);
  };

  const buscarRemoto = debounce(async (q) => {
    if (norm(q).length < 3) { extraIds = null; return; }
    try {
      const r = await buscarServidor(q, ctx.perfil.local_id);
      if (norm(filtro.q) !== norm(q)) return;
      extraIds = new Set(r.map(x => x.id)); pintarLista(lista._n);
    } catch (_e) { /* la búsqueda local alcanza */ }
  }, 300);

  const cuenta = h('span', { class: 'busca-n', 'aria-live': 'polite' });
  const limpiar = h('button', { class: 'busca-x', type: 'button', 'aria-label': 'Borrar búsqueda', hidden: !filtro.q, on: { click: () => { buscador.value = ''; alBuscar(''); buscador.focus(); } } }, icon('cerrar', 18));
  const alBuscar = (v) => { filtro.q = v; limpiar.hidden = !v; extraIds = null; pintarLista(); buscarRemoto(v); };
  const buscador = h('input', { class: 'input input-search', type: 'search', id: 'buscar', placeholder: 'Buscar producto (ej.: queso, coca, servilleta)', autocomplete: 'off', enterkeyhint: 'search', 'aria-label': 'Buscar producto', value: filtro.q,
    on: { input: (e) => alBuscar(e.target.value) } });
  const caja = h('div', { class: 'busca' }, icon('buscar', 20), buscador, limpiar, cuenta);
  // Al tocar el buscador vacío aparecen los atajos: lo que más pide el local, a un toque.
  const atajos = h('div', { class: 'atajos', hidden: true, role: 'group', 'aria-label': 'Lo que más pedís' },
    h('span', { class: 'atajos-t', text: 'Lo que más pedís' }),
    h('div', { class: 'atajos-l' }, top.slice(0, 8).map(p => h('button', { class: 'atajo', type: 'button', 'data-id': p.id, text: p.nombre,
      on: { pointerdown: (e) => e.preventDefault(), click: () => { buscador.value = p.nombre; alBuscar(p.nombre); atajos.hidden = true; buscador.blur(); } } }))));
  const verAtajos = () => { atajos.hidden = !(top.length && !buscador.value && document.activeElement === buscador); };
  buscador.addEventListener('focus', verAtajos);
  buscador.addEventListener('input', verAtajos);
  buscador.addEventListener('blur', () => { atajos.hidden = true; });

  // Sugerido · Todo el catálogo. Al elegir una vista se borra la búsqueda.
  const seg = h('div', { class: 'seg seg-pedir', role: 'tablist', 'aria-label': 'Qué mostrar' },
    [['sug', 'Sugerido'], ['todo', 'Todo el catálogo']].map(([id, t]) => h('button', { class: 'seg-b', type: 'button', role: 'tab', 'data-modo': id, text: t, on: { click: () => elegirModo(id) } })));
  function marcarModo() {
    const m = modo();
    seg.querySelectorAll('.seg-b').forEach(b => { const on = !filtro.q && b.dataset.modo === m; b.classList.toggle('is-on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
  }
  function elegirModo(m) {
    filtro.modo = m;
    if (filtro.q) { buscador.value = ''; filtro.q = ''; limpiar.hidden = true; extraIds = null; }
    pintarLista(); const sc = root.closest('.main'); if (sc) sc.scrollTop = 0;
  }

  const previo = listaPrevia && listaPrevia.isConnected ? listaPrevia._n : 0;
  listaPrevia = lista;
  const textoAviso = aviso.soloFlorida ? 'Pasó el miércoles: hoy solo se pide a Florida.' : aviso.tipo === 'ok' ? aviso.texto : 'Los pedidos se hacen hasta el miércoles.';
  mount(root,
    cabecera('Hacer pedido', nombreLocal),
    S.offline ? banner('Sin conexión: mostrando lo último que guardamos.', 'warn') : null,
    opc.armado ? h('p', { class: 'aviso-ok', text: S.cierreFecha ? 'Armado con el cierre. Cambiá lo que quieras y mandalo.' : 'Armado con lo que queda. Cambiá lo que quieras y mandalo.' }) : null,
    h('p', { class: 'aviso-linea av-' + (aviso.soloFlorida ? 'warn' : aviso.tipo), title: aviso.texto }, icon(aviso.soloFlorida ? 'alerta' : 'hoy', 16), h('span', { text: textoAviso })),
    h('div', { class: 'toolbar toolbar-fija' }, caja, atajos, seg),
    estado, lista, pill);
  pintarLista(previo); actualizarPill();
  // Se busca la sección al momento de scrollear: si otro repintado llega antes, la de este ya no está en la página.
  // Si en Sugerido ese proveedor no tiene nada (con el sugerido ya calculado), se pasa a Todo el catálogo.
  if (destinoProv && opc.cargado && !filtro.q) {
    const pid = destinoProv;
    requestAnimationFrame(() => {
      if (destinoProv !== pid || !root.isConnected) return;
      const t = [...root.querySelectorAll('.pv-t')].find(x => x.dataset.pid === pid);
      if (t) { destinoProv = null; t.scrollIntoView({ block: 'start' }); }
      else if (S.rep && modo() === 'sug' && !filtro.modo) elegirModo('todo');
    });
  }
}

// ---------- Revisar ----------
// Lista simple por proveedor: "Limones [− 3 kg +]". Sin plata ni cajas de entrega; solo el aviso de "Fuera de fecha".
function gruposDePedido() {
  const g = groupBy(pedidoActual(), p => p.proveedor_id || SIN_PROV);
  const out = [];
  for (const [k, items] of g) {
    const prov = k === SIN_PROV ? null : S.provs.get(k);
    // nombre: interno (data-prov y orden); titulo: lo que se ve.
    out.push({ key: k, prov, nombre: k === SIN_PROV ? 'Sin proveedor' : (prov ? prov.nombre : 'Proveedor'), titulo: tituloProv(k), items: items.sort((a, b) => porTexto(a.nombre, b.nombre)) });
  }
  return out.sort((a, b) => (a.key === SIN_PROV) - (b.key === SIN_PROV) || porTexto(a.nombre, b.nombre));
}

// Órdenes ya creadas de un envío que se cortó a mitad: el reintento las reusa en vez de crear otra.
let enviado = { ordenes: {} };
// Manda el pedido de un proveedor: una orden en borrador (gerencia la aprueba) con sus productos. Lo enviado pasa a
// "pedido sin recibir" (el sugerido lo descuenta) y queda en 0 hasta la semana de pedido siguiente: si el encargado pidió
// menos de lo sugerido, la app no vuelve a insistir. Los ítems se insertan de una sola vez: si falla, no queda ninguno.
async function enviarGrupo(g, nombre, nota = '') {
  let oid = enviado.ordenes[g.key];
  if (!oid) {
    oid = await crearOrdenSolo({ local_id: S.lid, proveedor_id: g.key === SIN_PROV ? null : g.key, estado: 'borrador', cargado_por_nombre: nombre, nota: nota || null });
    enviado.ordenes[g.key] = oid;
  }
  await agregarItems(oid, g.items.map(p => ({ producto_id: p.id, cantidad: cantidad(p) })));
  g.items.forEach(p => { S.pend.set(p.id, (S.pend.get(p.id) || 0) + cantidad(p)); S.draft[p.id] = 0; });
  delete enviado.ordenes[g.key];
}
function pintarRevisar(root, ctx, errores = []) {
  const grupos = gruposDePedido();
  const aviso = avisoCierre();
  let nombre = lsGet('nombre') || ctx.perfil.nombre || '';
  const pideNombre = !String(nombre).trim();
  let nota = '';
  const rPedir = '#/' + (ctx.rutaPedir || 'pedir');
  const volver = h('a', { class: 'volver', href: rPedir, text: '‹ Seguir pidiendo' });
  if (!grupos.length) {
    mount(root, volver, cabecera('Revisar pedido'), vacio('No hay nada para pedir', 'Volvé y sumá productos.'), h('a', { class: 'btn btn-primary', href: rPedir, text: 'Ir a pedir' }));
    return;
  }
  const err = h('div', { class: 'form-err', 'aria-live': 'polite' }, errores.map(t => banner(t, 'error')));
  const btn = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', 'data-accion': 'mandar', text: errores.length ? 'Reintentar lo que falta' : 'Mandar pedido' });
  const total = grupos.reduce((n, g) => n + g.items.length, 0);

  const cardGrupo = (g) => {
    const fuera = g.key !== SIN_PROV && aviso.soloFlorida && !esFlorida(g.nombre);
    return h('section', { class: 'grupo-prov rev-g' + (g.key === SIN_PROV ? ' sin-prov' : ''), 'data-prov': g.nombre },
      h('header', { class: 'gp-head' }, h('h2', { class: 'gp-t', text: g.titulo }), h('span', { class: 'gp-c', text: `${g.items.length} ${g.items.length === 1 ? 'producto' : 'productos'}` })),
      fuera ? h('p', { class: 'gp-nota gp-warn', text: 'Fuera de fecha: hoy solo se pide a Distribuidora Florida. Gerencia decide.' }) : null,
      g.items.map(p => {
        const st = stepper({ value: cantidad(p), label: `Pedir ${p.nombre}`, unidad: (n) => uCaja(p, n), compacto: true,
          onChange: (v) => { S.draft[p.id] = v; guardarBorrador(); if (v === 0) pintarRevisar(root, ctx); } });
        return h('article', { class: 'prod prod-fila is-on prod-rev', 'data-id': p.id },
          h('h3', { class: 'prod-n', text: p.nombre, title: p.nombre }),
          h('div', { class: 'prod-p' }, st.el));
      }));
  };

  const inpNombre = pideNombre ? h('input', { class: 'input', type: 'text', id: 'rev-nombre', autocomplete: 'name', 'aria-label': 'Tu nombre', placeholder: 'Tu nombre', on: { input: (e) => { nombre = e.target.value; } } }) : null;
  const inpNota = h('textarea', { class: 'input', id: 'rev-nota', rows: 2, placeholder: 'Ej.: entregar antes de las 10', 'aria-label': 'Nota para gerencia', on: { input: (e) => { nota = e.target.value; } } });

  btn.addEventListener('click', async () => {
    err.replaceChildren();
    if (!String(nombre).trim()) { err.replaceChildren(banner('Poné tu nombre para mandar el pedido.', 'error')); if (inpNombre) inpNombre.focus(); return; }
    btn.disabled = true; btn.textContent = 'Mandando…';
    lsSet('nombre', String(nombre).trim());
    // Se recalcula desde el pedido: lo que ya se mandó quedó en 0 y lo que se sumó después de un corte entra igual.
    const fallas = [];
    for (const g of gruposDePedido()) {
      try { await enviarGrupo(g, String(nombre).trim(), nota.trim()); }
      catch (e) { fallas.push(`${g.titulo}: ${mensajeError(e)}`); }
    }
    recalcular(); guardarBorrador();
    if (!fallas.length) {
      enviado = { ordenes: {} };
      toast(ctx.gerencia ? `Pedido de ${S.local ? S.local.nombre : 'el local'} cargado: quedó en Pedidos para revisar.` : 'Pedido mandado. Gerencia lo revisa.', 'ok');
      ctx.ir('mis-pedidos');
    } else pintarRevisar(root, ctx, fallas);
  });

  mount(root,
    volver, cabecera('Revisar pedido', `${S.local ? S.local.nombre + ' · ' : ''}${total} ${total === 1 ? 'producto' : 'productos'}`),
    ...grupos.map(cardGrupo),
    h('div', { class: 'form form-rev' }, inpNombre ? campo('Tu nombre', inpNombre) : null, campo('Nota para gerencia (opcional)', inpNota)),
    err, btn);
}

// ---------- Mis pedidos (pestaña propia del encargado) ----------
// Arriba, un solo botón grande para hacer el pedido (la lista por proveedor con el sugerido). Abajo, en orden de lo que
// hay que hacer: lo que está por llegar (con "Llegó"), lo de esta semana que gerencia todavía no mandó y, en una línea
// gris, lo que llegó en los últimos 7 días. Sin montos de dinero.
function pintarMis(root) {
  mount(root, cabecera('Pedidos', S.local ? S.local.nombre : ''), S.offline ? banner('Sin conexión: mostrando lo último que guardamos.', 'warn') : null,
    h('a', { class: 'btn btn-primary btn-block btn-lg mis-hacer', href: '#/pedir', 'data-accion': 'hacer-pedido', text: 'Hacer pedido' }),
    seccionMis(true));
}
const MAX_MIS = 20;
const DIAS_LLEGARON = 7;
function seccionMis(solo = false) {
  const sec = h('section', { class: 'mis' + (solo ? ' mis-solo' : ''), id: 'mis-pedidos', 'aria-label': 'Mis pedidos' }, solo ? null : h('h2', { class: 'cat-t mis-t', text: 'Mis pedidos' }));
  if (S.mis === null) { sec.append(esqueleto(2)); return sec; }
  if (S.misErr) sec.append(banner(S.misErr, 'warn'));
  if (!S.mis.length) { sec.append(h('p', { class: 'mis-vacio', text: 'Todavía no enviaste pedidos.' })); return sec; }
  const prods = new Map(S.prods.map(p => [p.id, p]));
  const nombreProv = (o) => { const prov = S.provs.get(o.proveedor_id); return prov ? prov.nombre : (o.proveedor_id ? 'Proveedor' : 'Pedido'); };
  const nuevo = (a, b) => String(b.creado_en).localeCompare(String(a.creado_en));
  const tarjeta = (o) => {
    const items = (o.orden_items || []).filter(i => Number(i.cantidad_pedida) > 0 && !i.excluido); // sin lo agregado al recibir ni lo destildado
    const det = h('ul', { class: 'ped-items', hidden: true }, items.map(i => { const p = prods.get(i.producto_id); return h('li', {}, h('span', { text: p ? p.nombre : 'Producto' }), h('b', { class: 'num', text: fmtNum(i.cantidad_pedida, 3) + (p && p.unidad_compra ? ' ' + plural(p.unidad_compra, Number(i.cantidad_pedida)) : '') })); }));
    return h('article', { class: 'ped', 'data-estado': o.estado },
      h('button', { class: 'ped-b', type: 'button', 'aria-expanded': 'false', on: { click: (e) => { const b = e.currentTarget; det.hidden = !det.hidden; b.setAttribute('aria-expanded', String(!det.hidden)); } } },
        h('span', { class: 'ped-prov', text: nombreProv(o) }),
        h('span', { class: 'estado estado-' + o.estado, text: ESTADOS_LOCAL[o.estado] || o.estado }),
        h('span', { class: 'ped-meta', text: `${fechaCorta(o.creado_en)} · ${items.length} ${items.length === 1 ? 'producto' : 'productos'}${o.cargado_por_nombre ? ' · ' + o.cargado_por_nombre : ''}` })),
      o.estado === 'enviada' || o.estado === 'parcial' ? h('a', { class: 'btn btn-primary btn-block ped-llego', href: '#/llego/' + encodeURIComponent(o.id), 'data-llego': o.id, text: o.estado === 'parcial' ? 'Llegó el resto' : 'Llegó' }) : null,
      det, o.nota ? h('p', { class: 'ped-nota', text: 'Nota: ' + o.nota }) : null);
  };
  const porLlegar = S.mis.filter(o => o.estado === 'enviada' || o.estado === 'parcial').sort((a, b) => String(a.creado_en).localeCompare(String(b.creado_en)));
  const semana = S.mis.filter(o => o.estado === 'borrador' || o.estado === 'aprobada').sort(nuevo);
  const desde = sumarDias(jornadaISO(), -DIAS_LLEGARON);
  const llegaron = S.mis.filter(o => o.estado === 'recibida' && String(o.creado_en).slice(0, 10) >= desde).sort(nuevo);
  const grupo = (titulo, lista, clase) => lista.length ? h('div', { class: 'mis-grupo ' + clase },
    h('h2', { class: 'mis-g-t', text: `${titulo} · ${lista.length}` }), h('div', { class: 'ped-lista' }, lista.slice(0, MAX_MIS).map(tarjeta))) : null;
  sec.append(...[
    grupo('Por llegar', porLlegar, 'mis-llegar'),
    grupo('Pedidos de esta semana', semana, 'mis-semana'),
    llegaron.length ? h('p', { class: 'quiet mis-llegaron' }, 'Llegaron (últimos 7 días): ', h('span', { text: llegaron.slice(0, 8).map(o => `${nombreProv(o)} · ${fechaCorta(o.creado_en).split(' · ')[0]}`).join(', ') })) : null,
    !porLlegar.length && !semana.length && !llegaron.length ? h('p', { class: 'mis-vacio', text: 'No hay pedidos en curso.' }) : null].filter(Boolean));
  return sec;
}
