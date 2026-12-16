// Encargado · Hoy (inicio), opción A "Lo que sigue arriba" (2026-12-09): arriba "Hola, <nombre>" con "n de N" y barra de
// avance; una tarjeta roja "Ahora" con la primera tarea del momento actual del turno (Apertura → Servicio → Cierre) y su
// botón Empezar; debajo "Después" con lo que falta, en orden del turno y con su momento a la izquierda; lo hecho en verde
// con la hora; y al final los accesos a Elaborados y Mensajes. Armado con lo que ya hay cargado:
//   Apertura: abrir (contar lo que hay). Servicio: pedir (lunes a miércoles; el viernes solo Florida), marcar lo que llegó
//   (#/llego, si hay un pedido en camino que llega hoy o pedidos de días anteriores sin marcar). Cierre: cerrar el día
//   (después de las 18 h; antes queda en "Después" sin enlace).
// Cada tarea lleva a su pantalla, con "‹ Hoy" para volver.
// Locales que elaboran: Abrir → #/apertura y Cerrar → #/cierre (contar guiado, hoja.js); Pedir → #/pedir.
// Shopping (no elabora): Abrir / Cerrar depósito por sector (#/hoja, la hoja por sector de siempre) y Retiros.
// Sin montos ni cantidades internas.
import { mount, h, lsGet, lsSet, jornadaISO, hoyISO, sumarDias, fechaLarga, esFlorida, esCarta, elabora, entregaHoy, debioLlegar } from './util.js';
import { claveLlego, ESPERA } from './llego.js';
import { swr, cargarCatalogo, cargarLocales, cargarProveedoresBasico, misOrdenes, hojaDelDia, sinHojaSQL, mensajeError } from './api.js';
import { esqueleto, banner, botonGrande, desdeHoy, barraProgreso, icon } from './ui.js';
import { sectoresDe, TODO_EL_LOCAL, PROVEEDOR } from './hoja.js';

const hora = (iso) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
export const claveFactura = (lid, fecha) => 'factura-subida:' + lid + ':' + fecha;
const cabeza = (arriba, nombre) => h('header', { class: 'vista-head hoy-top' }, h('small', { text: arriba }), h('h1', { class: 'titulo', text: nombre ? `Hola, ${nombre}` : 'Hoy' }));

export async function render(root, ctx) {
  const lid = ctx.perfil.local_id;
  const shopping = !elabora(ctx.codigoLocal);
  const fecha = jornadaISO();
  let prods = [], local = null, provs = new Map(), ordenes = [], movs = [], sinSQL = false, error = null;
  const nombre = String(lsGet('nombre') || ctx.nombreGuardado || '').trim().split(/\s+/)[0] || '';
  mount(root, cabeza(fechaLarga(fecha), nombre), esqueleto(4));
  await Promise.allSettled([
    swr('cat:' + lid, () => cargarCatalogo(lid), (d) => { prods = d || []; }),
    swr('locales', cargarLocales, (d) => { local = (d || []).find(x => x.id === lid) || null; }),
    swr('provb', cargarProveedoresBasico, (d) => { provs = new Map((d || []).map(p => [p.id, p])); }),
    misOrdenes(lid).then(r => { ordenes = r || []; }).catch(e => { error = mensajeError(e); }),
    hojaDelDia(lid, fecha).then(r => { movs = r || []; }).catch(e => { if (sinHojaSQL(e)) sinSQL = true; else error = mensajeError(e); })
  ]);
  if (!ctx.alive()) return;

  const ahora = new Date();
  const dow = ahora.getDay(), h24 = ahora.getHours();
  const tarde = h24 >= 18 || h24 < 6;
  const lunes = sumarDias(hoyISO(), -((dow + 6) % 7));
  const activos = prods.filter(p => p.activo !== false && !esCarta(p) && !p.oculto);
  const sectores = activos.length ? [...sectoresDe(activos).keys()] : [];
  const de = (s, tipo) => movs.filter(m => m.sector === s && m.tipo === tipo);
  const nombreSector = (s, verbo) => (shopping ? `${verbo} depósito` : `${verbo} ${s === TODO_EL_LOCAL ? 'la hoja' : s}`);
  const subSector = (s) => (shopping && s !== TODO_EL_LOCAL && sectores.length > 1 ? s : null);
  const claveSector = 'hoja-sector:' + lid + ':' + fecha;
  const aHoja = (s) => () => { if (s) lsSet(claveSector, s); desdeHoy('hoja'); };
  const ir = (id) => () => desdeHoy(id);

  // Cada cosa del día va a un momento del turno: apertura, servicio o cierre.
  const pendientes = [], hechas = [];
  let momento = 'apertura';
  const hecho = (texto, sub) => hechas.push({ momento, texto, sub });
  const tarea = (clave, texto, sub, href, onClick) => pendientes.push({ momento, clave, texto, sub, href, onClick });
  const contados = (tipo) => new Set(movs.filter(m => m.tipo === tipo).map(m => m.producto_id)).size;
  const nDeN = (tipo) => `${contados(tipo)} de ${activos.length}`;

  // 1 · Abrir: los locales que elaboran cuentan todo el local de una (contar guiado); el Shopping, cada sector del depósito.
  const hayAp = movs.some(m => m.tipo === 'apertura'), hayCi = movs.some(m => m.tipo === 'cierre');
  const ultima = (tipo) => { const xs = movs.filter(m => m.tipo === tipo); return xs.length ? hora(xs[xs.length - 1].creado_en) : ''; };
  if (!sinSQL && !shopping && activos.length) {
    if (hayAp) hecho('Abrir el local', `${ultima('apertura')} · ${nDeN('apertura')}`);
    else tarea('abrir', 'Abrir el local', `${activos.length} ${activos.length === 1 ? 'producto' : 'productos'} · contá lo que hay`, '#/apertura', ir('apertura'));
  }
  if (!sinSQL && shopping) for (const s of sectores) {
    const ap = de(s, 'apertura');
    if (ap.length) hecho(nombreSector(s, 'Abrir'), `${subSector(s) ? subSector(s) + ' · ' : ''}${hora(ap[0].creado_en)}`);
    else tarea('abrir', nombreSector(s, 'Abrir'), subSector(s) || 'Contá lo que hay al abrir', '#/hoja', aHoja(s));
  }

  // 2 · Pedido de la semana: de lunes a miércoles a todos; el viernes solo a Florida.
  momento = 'servicio';
  const deLaSemana = ordenes.filter(o => o.estado !== 'cancelada' && String(o.creado_en).slice(0, 10) >= lunes);
  if (dow >= 1 && dow <= 3) {
    if (deLaSemana.length) hecho('Pedido de la semana', `${deLaSemana.length} ${deLaSemana.length === 1 ? 'pedido enviado' : 'pedidos enviados'}`);
    else tarea('pedir', 'Pedir para la semana', dow === 3 ? 'Por proveedor · cierra hoy' : 'Por proveedor · cierra el miércoles', '#/pedir', ir('pedir'));
  } else if (dow === 5) {
    const florida = [...provs.values()].find(p => esFlorida(p.nombre));
    if (florida) {
      if (deLaSemana.some(o => o.proveedor_id === florida.id)) hecho('Pedido a ' + florida.nombre, 'Enviado');
      else tarea('pedir', 'Pedir a ' + florida.nombre, 'Hoy solo se pide a Florida', '#/pedir', ir('pedir'));
    }
  }

  // 3 · Llegó mercadería: pedidos ya mandados al proveedor que entrega hoy → #/llego (marcar Llegó / Llegó menos / No vino,
  // suma al stock). Se tilda cuando no queda ninguno de hoy sin marcar. Los de días anteriores que nadie marcó: "Pedidos
  // sin marcar". Shopping: lo que llega se anota en la hoja (+ Entró · Proveedor); #/llego queda como acceso abajo.
  const provDe = (o) => provs.get(o.proveedor_id) || {};
  const enviadas = ordenes.filter(o => o.estado === 'enviada');
  const atrasados = enviadas.filter(o => debioLlegar(o.creado_en, provDe(o).dias_entrega, fecha));
  const enCamino = enviadas.filter(o => (shopping || !atrasados.includes(o)) && (!o.proveedor_id || entregaHoy(provDe(o).dias_entrega, dow)));
  const nombresProv = [...new Set(enCamino.map(o => provDe(o).nombre || 'Proveedor'))];
  const entroHoy = movs.filter(m => m.tipo === 'entro' && m.otro === PROVEEDOR);
  const llegaTx = `${nombresProv.join(' · ')} ${nombresProv.length === 1 ? 'llega' : 'llegan'} hoy`;
  if (!shopping) {
    if (nombresProv.length) tarea('llego', 'Llegó mercadería', llegaTx + ' · marcá lo que vino', '#/llego', ir('llego'));
    else if (lsGet(claveLlego(lid, fecha))) hecho('Llegó mercadería', 'Marcado');
    if (atrasados.length) tarea('sin-marcar', 'Pedidos sin marcar', `${atrasados.length} ${atrasados.length === 1 ? 'pedido de días anteriores' : 'pedidos de días anteriores'} · marcá si llegó`, '#/llego', ir('llego'));
  } else if (entroHoy.length) hecho('Mercadería anotada', `${entroHoy.length} ${entroHoy.length === 1 ? 'producto' : 'productos'} en la hoja`);
  else if (nombresProv.length && !sinSQL) tarea('llego', 'Recibir mercadería', llegaTx, '#/hoja', aHoja(null));

  // 4 · Subir la factura de lo que llegó hoy (Shopping: lo anotado en la hoja).
  if (shopping && entroHoy.length) {
    if (lsGet(claveFactura(lid, fecha))) hecho('Factura subida');
    else tarea('factura', 'Subir factura', 'De lo que llegó hoy', '#/subir-factura', ir('subir-factura'));
  }

  // 5 · Cerrar, después de las 18 h (el cierre sigue a ciegas: no muestra la apertura).
  momento = 'cierre';
  if (!sinSQL && !shopping && activos.length) {
    if (hayCi) hecho('Cerrar el día', `${ultima('cierre')} · ${nDeN('cierre')}`);
    else if (tarde && hayAp) tarea('cerrar', 'Cerrar el día', `${activos.length} ${activos.length === 1 ? 'producto' : 'productos'} · contá lo que queda`, '#/cierre', ir('cierre'));
  }
  if (!sinSQL && shopping) for (const s of sectores) {
    const ci = de(s, 'cierre');
    if (ci.length) hecho(nombreSector(s, 'Cerrar'), `${subSector(s) ? subSector(s) + ' · ' : ''}${hora(ci[ci.length - 1].creado_en)}`);
    else if (tarde && de(s, 'apertura').length) tarea('cerrar', nombreSector(s, 'Cerrar'), subSector(s) || 'Contá lo que queda', '#/hoja', aHoja(s));
  }

  const arriba = `${local ? local.nombre + ' · ' : ''}${fechaLarga(fecha)}`;
  // Antes de las 18 h el cierre todavía no se ofrece: queda anotado en su caja, sin enlace.
  const cierrePendiente = !sinSQL && activos.length && !pendientes.some(t => t.momento === 'cierre') && !hechas.some(x => x.momento === 'cierre')
    ? { momento: 'cierre', texto: shopping ? 'Cerrar depósito' : 'Cerrar el día', sub: hayAp || (shopping && movs.some(m => m.tipo === 'apertura')) ? 'Desde las 18 h' : 'Después de abrir', espera: true } : null;
  const MOMENTOS = [['apertura', 'Apertura'], ['servicio', 'Servicio'], ['cierre', 'Cierre']];
  const de3 = MOMENTOS.map(([id, titulo]) => {
    const pend = pendientes.filter(t => t.momento === id);
    const espera = id === 'cierre' && cierrePendiente ? [cierrePendiente] : [];
    return { id, titulo, pend, hecho: !pend.length && !espera.length };
  });
  // Ahora: a la noche, si ya se abrió, el cierre; si no, el primer momento con algo pendiente.
  const ap = de3[0], ci = de3[2];
  const ahoraId = !ci.hecho && ci.pend.length && ap.hecho ? 'cierre' : (de3.find(m => m.pend.length) || {}).id;
  const actual = de3.find(m => m.id === ahoraId);
  const principal = actual && actual.pend[0];
  const ETQ = Object.fromEntries(MOMENTOS);
  const accesos = [];
  if (!shopping) accesos.push(['elaborados', 'Elaborados', 'Lo que hizo la cocina', 'cocina']);
  accesos.push(['mensajes', 'Mensajes', 'Chat con gerencia', 'whatsapp']);

  // Opción A "Lo que sigue arriba": la tarea de ahora en una tarjeta roja, después lo que falta en orden del turno
  // (con su momento a la izquierda), lo hecho en verde y abajo los accesos.
  const total = hechas.length + pendientes.length + (cierrePendiente ? 1 : 0);
  const avance = barraProgreso(total ? hechas.length / total : 1, 'Avance del día');
  const tarjetaAhora = principal
    ? h('a', { class: 'hoy-ahora is-main', href: principal.href, 'data-principal': principal.clave, 'data-tarea': principal.clave, 'data-momento': principal.momento, on: { click: principal.onClick } },
      h('small', { class: 'hoy-ahora-k', text: 'Ahora' }),
      h('b', { class: 'hoy-ahora-t', text: principal.texto }),
      principal.sub ? h('span', { class: 'hoy-ahora-s', text: principal.sub }) : null,
      h('span', { class: 'hoy-ahora-b', 'aria-hidden': 'true' }, 'Empezar', icon('flecha', 18)))
    : null;
  const resto = [...pendientes.filter(t => t !== principal), ...(cierrePendiente ? [cierrePendiente] : [])];
  const calma = !principal && resto.length
    ? h('div', { class: 'hoy-ahora is-calma' }, h('small', { class: 'hoy-ahora-k', text: 'Ahora' }), h('b', { class: 'hoy-ahora-t', text: 'Nada pendiente' }), h('span', { class: 'hoy-ahora-s', text: 'Lo que sigue está abajo.' }))
    : null;
  const fila = (t) => {
    const tag = t.href ? 'a' : 'div';
    const attrs = t.espera ? { 'data-espera': 'cerrar' } : { 'data-tarea': t.clave };
    return h('li', null, h(tag, { class: 'hoy-f' + (t.href ? '' : ' is-espera'), href: t.href || null, ...attrs, on: t.onClick ? { click: t.onClick } : undefined },
      h('span', { class: 'hoy-f-k', text: ETQ[t.momento] }),
      h('span', { class: 'hoy-f-tx' }, h('b', { text: t.texto }), t.sub ? h('small', { text: t.sub }) : null),
      t.href ? icon('flecha', 18) : null));
  };
  const despues = resto.length ? h('section', { class: 'hoy-sig' }, h('h2', { class: 'lg-t', text: 'Después' }), h('ul', { class: 'hoy-l' }, resto.map(fila))) : null;
  const listas = hechas.length ? h('ul', { class: 'hoy-hecho' }, hechas.map(x => h('li', { class: 'hoy-ok' },
    h('i', { class: 'hoy-ok-i', 'aria-hidden': 'true' }, icon('check', 16)),
    h('span', { class: 'hoy-ok-tx', 'data-hecho': x.texto }, h('b', { text: x.texto }), x.sub ? ' ' : null, x.sub ? h('small', { text: '· ' + x.sub }) : null),
    h('span', { class: 'hoy-ok-e', text: 'Hecho' })))) : null;
  const accs = h('nav', { class: 'hoy-acc', 'aria-label': 'Accesos' }, accesos.map(([id, t, sub, ic]) =>
    h('a', { class: 'hoy-acc-i', href: '#/' + id, 'data-acceso': id, on: { click: ir(id) } }, icon(ic, 20), h('span', null, h('b', { text: t }), h('small', { text: sub })))));
  // Shopping: Retiros a mano siempre (qué sale del depósito y a dónde va).
  const retiro = shopping ? botonGrande({ titulo: 'Anotar un retiro', sub: 'Qué sale del depósito y a dónde va', href: '#/retiros', onClick: ir('retiros'), attrs: { 'data-tarea': 'retiros' } }) : null;
  const nEspera = ordenes.filter(o => ESPERA.includes(o.estado)).length;
  const accLlego = shopping && nEspera ? botonGrande({ titulo: 'Marcar lo que llegó', sub: `${nEspera} ${nEspera === 1 ? 'pedido en camino' : 'pedidos en camino'}`, href: '#/llego', onClick: ir('llego'), attrs: { 'data-acceso': 'llego' } }) : null;
  const todoListo = !pendientes.length && !cierrePendiente;
  mount(root,
    h('div', { class: 'hoy-a' },
      h('header', { class: 'vista-head hoy-top' }, h('small', { text: arriba }),
        h('div', { class: 'hoy-top-f' }, h('h1', { class: 'titulo', text: nombre ? `Hola, ${nombre}` : 'Hoy' }), total ? h('span', { class: 'hoy-cuenta num', text: `${hechas.length} de ${total}` }) : null),
        total ? avance.el : null),
      error ? banner(error, 'warn') : null,
      sinSQL ? banner('Falta activar la hoja por sector en el servidor.', 'warn') : null,
      todoListo ? h('div', { class: 'hoy-vacio empty' }, h('b', { class: 'empty-t', text: 'Todo listo por hoy' }), h('span', { text: 'Cuando haya algo para hacer, aparece acá.' })) : null,
      tarjetaAhora || calma,
      despues,
      listas,
      retiro || accLlego ? h('div', { class: 'bg-lista hoy-lista' }, retiro, accLlego) : null,
      accs));
}
