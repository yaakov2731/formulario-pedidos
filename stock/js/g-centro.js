// Gerencia · Hoy (#/hoy): centro de control. Arriba, cuántas cosas hay para decidir y la franja del cierre de pedidos
// (con los locales que todavía no pidieron). Después "Cómo vienen los locales": una fila por local activo con Abrió,
// Pidió, Llegó, Cerró ayer y Pérdida de la semana. Abajo "Para decidir": la cola de lo que espera a gerencia (pedidos para
// aprobar, entregas sin marcar, facturas por vencer, diferencias del día, cierres que faltan y subas de precio) con el
// detalle al lado (PC, desde 900 px) o abajo del ítem tocado (celular). Aprobar, marcar pagada y recibido tal cual se
// hacen sin salir de acá. Lo que no tiene dato dice "—"; nunca se inventa un número.
// El Tablero (g-hoy.js, #/tablero), el Inicio (#/inicio) y Problemas (#/decidir) siguen abriendo dentro de Hoy.
import { mount, h, fmtNum, fmtMoney, porTexto, sumarDias, jornadaISO, hoyISO, fechaLarga, elabora, lsGet, lsSet, textoCierrePedidos, debioLlegar, entregaHoy } from './util.js';
import { swr, ordenesPorEstado, ordenesHistorial, facturasLista, hojaRango, movimientosDesde, subasDesde, actualizarItem, borrarItem, actualizarOrden, cerrarPedidosViejos, sinHojaSQL, mensajeError } from './api.js';
import { G, cargarG, nombreLocal } from './datos.js';
import { esqueleto, banner, toast, icon, hoja, stepper, desdeHoy, CLAVE_VER_LOCAL } from './ui.js';
import { vistaAncha } from './g-hay.js';
import { diferenciaDia } from './g-hoy.js';
import { claveVisto } from './g-decidir.js';
import { dialogoPagada } from './g-facturas.js';
import { calcularSector, TODOS, perdidaSemana, hayPerdida, lunesDe, deJornada } from './perdida.js';
import { abreEl, cierresDeAnoche } from './reposicion.js';
import { subasRecientes } from './compras-estado.js';
import { fechaDMA } from './pagos-util.js';

const ANCHO_DOS = '(min-width: 900px)';
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const mayus = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const hora = (iso) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
const diaCorto = (iso) => { const [y, m, d] = iso.split('-').map(Number); const x = new Date(y, m - 1, d); return `${x.toLocaleDateString('es-AR', { weekday: 'short' }).replace(/[.,]/g, '')} ${d}/${m}`; };
const hace = (iso) => {
  const hs = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (!(hs >= 1)) return 'recién';
  if (hs < 24) return `hace ${hs} h`;
  const d = Math.floor(hs / 24);
  return d === 1 ? 'hace 1 día' : `hace ${d} días`;
};
const uTxt = (u) => (!u || u === 'unidad' ? 'u.' : u);
// Lo habitual de un producto: la mediana de lo pedido antes de esta semana (con 2 pedidos o más; si no, no hay dato).
const mediana = (xs) => { const s = xs.slice().sort((a, b) => a - b); const k = Math.floor(s.length / 2); return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
// WhatsApp al número de avisos del local (si tiene); sin número, WhatsApp pregunta a quién mandarlo.
const waLocal = (l, texto) => {
  const tel = (Array.isArray(l && l.avisos_whatsapp) ? l.avisos_whatsapp : []).map(x => String(x).replace(/\D/g, '')).find(Boolean) || '';
  return `https://wa.me/${tel}?text=${encodeURIComponent(texto)}`;
};

export async function render(root, ctx) {
  const finAncho = vistaAncha();
  const jornada = jornadaISO();
  const hoy = hoyISO();
  const ayer = sumarDias(jornada, -1);
  const lunes = sumarDias(hoy, -((new Date().getDay() + 6) % 7));
  const lunesJ = lunesDe(jornada);
  const cierre = textoCierrePedidos(new Date());

  const $titulo = h('h1', { class: 'titulo cc-titulo', text: 'Hoy' });
  const cabeza = h('header', { class: 'vista-head cc-head' }, h('p', { class: 'cc-fecha', text: mayus(fechaLarga(jornada).replace(',', '')) }), $titulo);
  mount(root, cabeza, esqueleto(4));
  try { await cargarG(['locales', 'provs', 'prods', 'precios'], () => {}); } catch (e) { finAncho(); return mount(root, cabeza, banner(mensajeError(e), 'error')); }
  if (!ctx.alive()) return finAncho;

  const locales = G.locales.filter(l => l.activo !== false).sort((a, b) => porTexto(a.nombre, b.nombre));
  const prov = (id) => (id && G.provs.get(id) ? G.provs.get(id).nombre : 'Sin proveedor');
  const provDe = (o) => G.provs.get(o.proveedor_id) || {};
  const prodDe = (it) => G.prods.get(it.producto_id);
  const nombreProd = (it) => (prodDe(it) || {}).nombre || 'Producto';
  const precio = (it) => G.precios.get(it.producto_id) || 0;
  const visibles = (o) => (o.orden_items || []).filter(i => !i.excluido);

  // ---------- datos: órdenes, facturas y subas primero; las hojas de cada local después ----------
  const desdeHist = sumarDias(lunes, -28);
  const desde7 = sumarDias(hoy, -7);
  const [rViv, rHist, rFac, rSub] = await Promise.allSettled([ordenesPorEstado(['borrador', 'aprobada', 'enviada']), ordenesHistorial(desdeHist), facturasLista(true), subasDesde(desde7)]);
  if (!ctx.alive()) return finAncho;
  const errores = [rViv, rHist, rFac].filter(r => r.status === 'rejected').map(r => mensajeError(r.reason));
  const porId = new Map();
  for (const o of [...(rHist.value || []), ...(rViv.value || [])]) porId.set(o.id, { ...o, orden_items: o.orden_items || [] });
  const ordenes = [...porId.values()];
  const deLaSemana = (o) => o.estado !== 'cancelada' && String(o.creado_en).slice(0, 10) >= lunes;
  const hojas = new Map(); // local_id → { hm, mv } o { error }
  let hojasListas = false;

  // ---------- cola "Para decidir" ----------
  const cola = [];
  let sel = null; // clave del ítem abierto
  const mq = window.matchMedia ? window.matchMedia(ANCHO_DOS) : { matches: true, addEventListener() {}, removeEventListener() {} };
  const dos = () => mq.matches;

  // Pedidos para aprobar, uno por local (mismo criterio que Compras → 1 Aprobar). Lo excluido no se ve ni cuenta.
  const paraAprobar = (o) => visibles(o).length && (o.estado === 'borrador' || (o.estado === 'aprobada' && !o.proveedor_id));
  const habitual = new Map();
  for (const o of ordenes) {
    if (String(o.creado_en).slice(0, 10) >= lunes || o.estado === 'cancelada') continue;
    for (const i of visibles(o)) { const q = Number(i.cantidad_pedida); if (q > 0) { if (!habitual.has(i.producto_id)) habitual.set(i.producto_id, []); habitual.get(i.producto_id).push(q); } }
  }
  const loNormal = (pid) => { const xs = habitual.get(pid); return xs && xs.length >= 2 ? mediana(xs) : null; };
  const pasaDoble = (it) => { const n = loNormal(it.producto_id); return n != null && Number(it.cantidad_pedida) > 2 * n; };

  const pend = new Map(); // orden_item.id → { qty, timer }
  const guardar = (id, qty) => (qty > 0 ? actualizarItem(id, qty) : borrarItem(id));
  const programar = (it) => {
    const prev = pend.get(it.id); if (prev) clearTimeout(prev.timer);
    const qty = Number(it.cantidad_pedida);
    const timer = setTimeout(async () => { pend.delete(it.id); try { await guardar(it.id, qty); } catch (e) { toast(mensajeError(e), 'error'); } }, 400);
    pend.set(it.id, { qty, timer });
  };
  const flush = async () => {
    const jobs = [];
    for (const [id, p] of pend) { clearTimeout(p.timer); jobs.push(guardar(id, p.qty)); }
    pend.clear();
    await Promise.all(jobs);
  };
  // Los contadores de Compras (1 Aprobar · 2 Enviar · 3 Llega) quedan al día: se vuelven a pedir y se guardan en la caché.
  const refrescarPasos = () => swr('g:ord:pasos', () => ordenesPorEstado(['borrador', 'aprobada', 'enviada', 'parcial']), () => {}).catch(() => {});

  function itemPedido(lid) {
    const os = ordenes.filter(o => o.local_id === lid && paraAprobar(o));
    if (!os.length) return null;
    const items = os.flatMap(o => visibles(o).map(it => ({ o, it })));
    const provs = [...new Set(os.filter(o => o.proveedor_id).map(o => o.proveedor_id))].sort((a, b) => porTexto(prov(a), prov(b)));
    const sinProv = items.filter(x => !x.o.proveedor_id).length;
    const altos = items.filter(x => pasaDoble(x.it));
    const primero = os.map(o => o.creado_en).sort()[0];
    const quienes = [...new Set(os.map(o => o.cargado_por_nombre).filter(Boolean))].join(', ');
    const alerta = altos.length ? `${nombreProd(altos[0].it)}: más del doble de lo normal${altos.length > 1 ? ` (y ${plural(altos.length - 1, 'producto más', 'productos más')})` : ''}`
      : sinProv ? `${plural(sinProv, 'producto', 'productos')} sin proveedor: se elige en Compras` : null;
    return {
      key: 'ped:' + lid, tipo: 'pedido', rotulo: 'Pedido para aprobar', orden: 0, t: primero, local: lid,
      titulo: `${nombreLocal(lid)} · ${provs.length === 1 ? prov(provs[0]) : provs.length ? plural(provs.length, 'proveedor', 'proveedores') : 'sin proveedor'}`,
      sub: [plural(items.length, 'producto', 'productos'), quienes ? 'pidió ' + quienes : null].filter(Boolean).join(' · '),
      edad: hace(primero), alerta,
      panel: () => panelPedido(lid, os)
    };
  }

  function panelPedido(lid, os) {
    const nombre = nombreLocal(lid);
    const totEl = h('td', { class: 'num cc-dt-tot' });
    const total = () => { totEl.textContent = fmtMoney(os.reduce((s, o) => s + visibles(o).reduce((t, it) => t + Number(it.cantidad_pedida || 0) * precio(it), 0), 0)); };
    const grupos = new Map();
    for (const o of os) for (const it of visibles(o)) { const k = o.proveedor_id || ''; if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push({ o, it }); }
    const filas = [...grupos].sort((a, b) => (!a[0]) - (!b[0]) || porTexto(prov(a[0]), prov(b[0]))).flatMap(([pid, xs]) => [
      h('tr', { class: 'cc-dt-g' + (pid ? '' : ' is-sin') }, h('th', { colspan: '4', scope: 'rowgroup', text: pid ? prov(pid) : 'Sin proveedor: se elige en Compras' })),
      ...xs.sort((a, b) => porTexto(nombreProd(a.it), nombreProd(b.it))).map(({ o, it }) => {
        const p = prodDe(it) || {};
        const subEl = h('td', { class: 'num' });
        const flag = h('span', { class: 'cc-flag' });
        const pintarFila = () => {
          subEl.textContent = precio(it) ? fmtMoney(Number(it.cantidad_pedida) * precio(it)) : '—';
          const n = loNormal(it.producto_id);
          flag.textContent = pasaDoble(it) ? `Lo normal: ${fmtNum(n, 3)} ${uTxt(p.unidad_compra)}` : '';
          total();
        };
        const st = stepper({ value: Number(it.cantidad_pedida) || 0, label: `Cantidad de ${nombreProd(it)}`, compacto: true, unidad: uTxt(p.unidad_compra),
          onChange: (n) => {
            if (n === 0) {
              if (!confirm(`¿Sacar ${nombreProd(it)} del pedido de ${nombre}?`)) { st.set(Number(it.cantidad_pedida)); return; }
              it.cantidad_pedida = 0; programar(it);
              o.orden_items = o.orden_items.filter(x => x.id !== it.id);
              return actualizarItemCola('ped:' + lid, itemPedido(lid));
            }
            it.cantidad_pedida = n; programar(it); pintarFila();
          } });
        const tr = h('tr', { 'data-item': it.id }, h('th', { scope: 'row' }, h('span', { text: nombreProd(it) }), flag), h('td', { class: 'cc-dt-cant' }, st.el),
          h('td', { class: 'num cc-dt-precio', text: precio(it) ? fmtMoney(precio(it)) : '—' }), subEl);
        pintarFila();
        return tr;
      })]);
    total();
    const conProv = os.filter(o => o.estado === 'borrador' && o.proveedor_id && visibles(o).length);
    const abrirCompras = h('a', { class: 'btn btn-ghost', href: '#/pedidos', 'data-accion': 'abrir-compras', on: { click: () => { try { sessionStorage.setItem(CLAVE_VER_LOCAL, lid); } catch (_e) { /* nada */ } } } }, h('span', { text: 'Abrir en Compras' }));
    const aprobar = conProv.length ? h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'aprobar', text: `Aprobar ${nombre}`, on: { click: async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try {
        await flush();
        const listos = os.filter(o => o.estado === 'borrador' && o.proveedor_id && visibles(o).length);
        if (!listos.length) { b.disabled = false; return toast('Elegí el proveedor de cada producto en Compras para aprobarlo.', 'error'); }
        await Promise.all(listos.map(o => actualizarOrden(o.id, { estado: 'aprobada' })));
        listos.forEach(o => { o.estado = 'aprobada'; });
        const quedan = os.filter(o => !o.proveedor_id).reduce((n, o) => n + visibles(o).length, 0);
        toast(quedan ? `${nombre}: aprobado. ${quedan === 1 ? 'Quedó 1 producto' : `Quedaron ${quedan} productos`} sin proveedor para elegir en Compras.` : `${nombre}: aprobado. Queda listo para mandar en Compras.`, quedan ? 'info' : 'ok');
        refrescarPasos();
        actualizarItemCola('ped:' + lid, itemPedido(lid));
      } catch (x) { toast(mensajeError(x), 'error'); b.disabled = false; }
    } } }) : null;
    return [
      h('div', { class: 'cc-dt-w' }, h('table', { class: 'cc-dt' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Producto' }), h('th', { scope: 'col', text: 'Cantidad' }), h('th', { scope: 'col', class: 'num cc-dt-precio', text: 'Precio' }), h('th', { scope: 'col', class: 'num', text: 'Subtotal' }))),
        h('tbody', {}, filas),
        h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: '2', text: 'Total' }), h('td', { class: 'cc-dt-precio' }), totEl)))),
      h('div', { class: 'cc-acc' }, aprobar, abrirCompras)
    ];
  }

  // Facturas vencidas o que vencen en 7 días, con algo para pagar (mismo filtro que el Tablero).
  function itemFactura(f) {
    const v = String(f.vencimiento).slice(0, 10);
    const vencida = v < hoy;
    return {
      key: 'fac:' + f.id, tipo: 'factura', rotulo: 'Factura', orden: 2, t: v,
      titulo: `${prov(f.proveedor_id)} · ${fmtMoney(f.pendiente)}`, sub: `Factura N° ${f.numero}`,
      edad: vencida ? 'venció el ' + fechaDMA(v).slice(0, 5) : v === hoy ? 'vence hoy' : 'vence el ' + diaCorto(v),
      alerta: vencida ? 'Vencida' : null,
      panel: () => [
        h('dl', { class: 'cc-dl' },
          h('dt', { text: 'Número' }), h('dd', { class: 'num', text: f.numero || '—' }),
          h('dt', { text: 'Fecha' }), h('dd', { class: 'num', text: f.fecha ? fechaDMA(f.fecha) : '—' }),
          h('dt', { text: 'Vence' }), h('dd', { class: 'num', text: fechaDMA(v) }),
          h('dt', { text: 'Total' }), h('dd', { class: 'num', text: fmtMoney(f.total) }),
          h('dt', { text: 'Debe' }), h('dd', { class: 'num cc-debe', text: fmtMoney(f.pendiente) })),
        h('div', { class: 'cc-acc' },
          h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'pagada', text: 'Marcar pagada', on: { click: () => dialogoPagada(f, prov(f.proveedor_id), () => resolver('fac:' + f.id)) } }),
          h('a', { class: 'btn btn-ghost', href: '#/facturas', 'data-accion': 'ver-facturas', on: { click: () => desdeHoy('facturas') } }, h('span', { text: 'Ver en Facturas' })))
      ]
    };
  }

  // Entregas que ya tendrían que haber llegado y nadie marcó (el stock del local no sube hasta que se marquen).
  function itemEntrega(o) {
    const l = locales.find(x => x.id === o.local_id) || { nombre: nombreLocal(o.local_id) };
    const its = visibles(o);
    const texto = `Hola, ¿llegó el pedido de ${prov(o.proveedor_id)} en ${l.nombre}? En la app figura sin marcar. ¿Lo podés marcar en Llegó? Gracias.`;
    return {
      key: 'ent:' + o.id, tipo: 'entrega', rotulo: 'Entrega sin marcar', orden: 1, t: o.creado_en,
      titulo: `${l.nombre} · ${prov(o.proveedor_id)}`, sub: `Pedido del ${fechaDMA(String(o.creado_en).slice(0, 10)).slice(0, 5)} · ${plural(its.length, 'producto', 'productos')}`,
      edad: hace(o.creado_en), alerta: `Sin marcar, el stock de ${l.nombre} no sube`,
      panel: () => [
        h('div', { class: 'cc-dt-w' }, h('table', { class: 'cc-dt' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Producto' }), h('th', { scope: 'col', class: 'num', text: 'Pedido' }))),
          h('tbody', {}, its.slice().sort((a, b) => porTexto(nombreProd(a), nombreProd(b))).map(it => h('tr', {},
            h('th', { scope: 'row', text: nombreProd(it) }), h('td', { class: 'num', text: `${fmtNum(it.cantidad_pedida, 3)} ${uTxt((prodDe(it) || {}).unidad_compra)}` })))))),
        h('div', { class: 'cc-acc' },
          h('a', { class: 'btn btn-primary', href: waLocal(l, texto), target: '_blank', rel: 'noopener', 'data-accion': 'avisar' }, icon('whatsapp', 18), h('span', { text: 'Avisar por WhatsApp' })),
          h('button', { class: 'btn btn-ghost', type: 'button', 'data-accion': 'tal-cual', text: 'Recibido tal cual', on: { click: () => confirmarTalCual(o, l) } }),
          h('a', { class: 'btn btn-text', href: '#/recibir', 'data-accion': 'abrir-llega', on: { click: () => desdeHoy('recibir') } }, h('span', { text: 'Abrir en Llega' })))
      ]
    };
  }
  function confirmarTalCual(o, l) {
    const ok = h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', 'data-accion': 'confirmar-tal-cual', text: 'Sí, marcar como llegado', on: { click: async () => {
      if (ok.disabled) return;
      ok.disabled = true; ok.textContent = 'Guardando…';
      try {
        await cerrarPedidosViejos([o.id]);
        cerrar();
        o.estado = 'recibida';
        toast(`Listo: el pedido de ${prov(o.proveedor_id)} quedó recibido y lo pedido sumó al stock de ${l.nombre}.`, 'ok');
        refrescarPasos();
        resolver('ent:' + o.id);
      } catch (e) { ok.disabled = false; ok.textContent = 'Sí, marcar como llegado'; toast(mensajeError(e), 'error'); }
    } } });
    const { cerrar } = hoja('Recibido tal cual', h('div', { class: 'form' },
      h('p', { class: 'sub', text: `El pedido de ${prov(o.proveedor_id)} para ${l.nombre} queda recibido con lo que se pidió, como si hubiera llegado todo: lo pedido se suma al stock del local.` })), { pie: ok });
  }

  // Diferencia del día: lo que se usó y no se vendió (a costo), de la jornada de hoy o, si hoy no está completa, de ayer.
  function itemDiferencia(l, dia, f, filasDif, r) {
    return {
      key: 'dif:' + l.id, tipo: 'diferencia', rotulo: 'Diferencia', orden: 3, t: f,
      titulo: r.plata ? `${l.nombre} · ${fmtMoney(Math.abs(Math.round(r.plata)))} sin explicar` : `${l.nombre} · ${plural(r.productos, 'producto', 'productos')} con faltante`,
      sub: `${dia} · ${mayus(fechaLarga(f))}`, edad: dia === 'Hoy' ? 'cierre de hoy' : 'cierre de ayer',
      alerta: r.sinCosto ? `Falta el costo de ${plural(r.sinCosto, 'producto', 'productos')}` : null,
      panel: () => [
        h('div', { class: 'cc-dt-w' }, h('table', { class: 'cc-dt' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Producto' }), h('th', { scope: 'col', class: 'num', text: 'Se usó' }), h('th', { scope: 'col', class: 'num', text: 'Se vendió' }), h('th', { scope: 'col', class: 'num', text: 'Falta' }))),
          h('tbody', {}, filasDif.map(x => { const u = uTxt(x.p.unidad_uso || x.p.unidad_compra);
            return h('tr', {}, h('th', { scope: 'row', text: x.p.nombre }), h('td', { class: 'num', text: `${fmtNum(x.consumo, 3)} ${u}` }), h('td', { class: 'num', text: `${fmtNum(x.vendido, 3)} ${u}` }),
              h('td', { class: 'num cc-rojo', text: x.valorDif != null ? '−' + fmtMoney(Math.abs(Math.round(x.valorDif))) : `${fmtNum(Math.abs(x.dif), 3)} ${u}` })); })))),
        h('div', { class: 'cc-acc' },
          h('a', { class: 'btn btn-primary', href: '#/sector', 'data-accion': 'ver-control', on: { click: () => { lsSet('g:local', l.id); desdeHoy('sector'); } } }, h('span', { text: 'Ver control del día' })),
          h('a', { class: 'btn btn-ghost', href: '#/mensajes/' + l.id, 'data-accion': 'escribir' }, icon('chat', 18), h('span', { text: 'Escribirle al local' })))
      ]
    };
  }

  // Falta cierre (como Problemas): locales que elaboran, abrieron y no cerraron su último día abierto.
  function itemCierre(c) {
    const l = c.local;
    const cuando = c.esperada === ayer ? 'anoche' : `el ${fechaLarga(c.esperada)}`;
    const texto = `Hola, ¿cómo va? En la app no figura el cierre de ${l.nombre} de ${cuando}. ¿Lo podés cargar? Gracias.`;
    return {
      key: 'cie:' + l.id, tipo: 'cierre', rotulo: 'Falta cierre', orden: 4, t: c.esperada,
      titulo: `${l.nombre} no cerró ${cuando}`, sub: 'Sin el cierre no se puede ver qué se usó', edad: diaCorto(c.esperada), alerta: null,
      panel: () => [
        h('p', { class: 'cc-panel-p', text: 'Avisale al encargado: el texto se arma solo y también queda copiado.' }),
        h('div', { class: 'cc-acc' },
          h('a', { class: 'btn btn-primary', href: waLocal(l, texto), target: '_blank', rel: 'noopener', 'data-accion': 'avisar',
            on: { click: () => { try { navigator.clipboard.writeText(texto).then(() => toast('Texto copiado: pegalo en el chat del encargado.', 'ok'), () => {}); } catch (_e) { /* nada */ } } } },
          icon('whatsapp', 18), h('span', { text: 'Avisar al encargado' })),
          h('a', { class: 'btn btn-ghost', href: '#/mensajes/' + l.id, 'data-accion': 'escribir' }, icon('chat', 18), h('span', { text: 'Escribirle al local' })))
      ]
    };
  }

  // Subas de precio de los últimos 7 días que no se aceptaron en este equipo (como Problemas).
  function itemSuba(x) {
    const p = G.prods.get(x.producto_id);
    return {
      key: 'sub:' + x.producto_id + ':' + x.fecha, tipo: 'suba', rotulo: 'Suba de precio', orden: 5, t: x.fecha,
      titulo: `${p.nombre} subió ${x.pct} %`, sub: [prov(x.proveedor_id), nombreLocal(p.local_id), `antes ${fmtMoney(x.previo)}`].join(' · '), edad: diaCorto(String(x.fecha).slice(0, 10)), alerta: null,
      panel: () => [
        h('p', { class: 'cc-panel-p', text: 'Si la suba está bien, aceptala y deja de aparecer en este equipo.' }),
        h('div', { class: 'cc-acc' },
          h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'aceptar', text: 'Aceptar', on: { click: () => { lsSet(claveVisto(x), true); toast('Listo: suba aceptada.', 'ok'); resolver('sub:' + x.producto_id + ':' + x.fecha); } } }),
          h('a', { class: 'btn btn-ghost', href: '#/facturas', 'data-accion': 'ver-facturas', on: { click: () => desdeHoy('facturas') } }, h('span', { text: 'Ver factura' })))
      ]
    };
  }

  const ordenar = () => cola.sort((a, b) => a.orden - b.orden || String(a.t || '').localeCompare(String(b.t || '')) || porTexto(a.titulo, b.titulo));
  function agregar(it) { if (it && !cola.some(x => x.key === it.key)) cola.push(it); }
  // Un ítem cambió (p. ej. se aprobó lo que tenía proveedor y quedó lo que no): se reemplaza o, si ya no hay nada, sale.
  function actualizarItemCola(key, nuevo) {
    const i = cola.findIndex(x => x.key === key);
    if (i < 0) return;
    if (!nuevo) return resolver(key);
    cola[i] = nuevo;
    pintarCola();
  }
  // Resuelto: sale de la cola y queda abierto el siguiente (o el anterior, si era el último).
  function resolver(key) {
    const i = cola.findIndex(x => x.key === key);
    if (i < 0) return;
    cola.splice(i, 1);
    if (sel === key) sel = cola.length ? cola[Math.min(i, cola.length - 1)].key : null;
    pintarCola(true);
  }

  // ---------- pintado ----------
  const $franja = h('div', { class: 'cc-franja' + (cierre.abierto ? '' : ' is-cerrado'), 'data-cierre': '' });
  const $tabla = h('tbody', {});
  const $errores = h('div', {});
  const $cola = h('div', { class: 'cc-cola' });
  const $det = h('div', { class: 'cc-panel', id: 'cc-panel', tabindex: '-1' });
  const $decGrid = h('div', { class: 'cc-dec-grid' }, $cola, $det);

  function contar() {
    const n = cola.length;
    $titulo.textContent = n ? `Hoy necesitás decidir ${plural(n, 'cosa', 'cosas')}` : 'Todo al día';
    document.querySelectorAll('[data-nav-n="hoy"]').forEach(e => { e.textContent = n ? String(n) : ''; });
  }

  function pintarFranja() {
    const sinPedido = locales.filter(l => !ordenes.some(o => o.local_id === l.id && deLaSemana(o))).map(l => l.nombre);
    const quien = !sinPedido.length ? 'Todos los locales pidieron'
      : sinPedido.length === 1 ? `${sinPedido[0]} todavía no pidió` : `${sinPedido.slice(0, -1).join(', ')} y ${sinPedido[sinPedido.length - 1]} todavía no pidieron`;
    $franja.replaceChildren(icon('hoy', 18), h('b', { class: 'cc-franja-t', text: cierre.texto }), h('span', { class: 'cc-franja-s', 'data-sin-pedido': String(sinPedido.length), text: quien }));
  }

  const celda = (txt, tipo = '', title = null) => h('td', { class: 'cc-c' + (tipo ? ' is-' + tipo : ''), title },
    tipo === 'falta' ? h('span', { class: 'cc-chip', text: txt }) : txt);
  function filaLocal(l) {
    const x = hojas.get(l.id);
    const cargando = !hojasListas && !x;
    const sinDato = (t = '—') => celda(t, 'gris');
    // Abrió: primera apertura de la jornada (hoja por sector).
    let abrio;
    if (cargando) abrio = celda('…', 'cargando');
    else if (!x || x.error) abrio = sinDato();
    else {
      const ap = x.hm.filter(r => r.fecha === jornada && r.tipo === 'apertura').map(r => r.creado_en).filter(Boolean).sort();
      abrio = ap.length ? celda('✓ ' + hora(ap[0]), 'ok') : x.hm.some(r => r.fecha === jornada && r.tipo === 'apertura') ? celda('✓', 'ok')
        : !abreEl(jornada, l) ? sinDato('No abre hoy') : celda('Falta', 'falta');
    }
    // Pidió: pedidos de la semana (desde el lunes); "Falta" recién después del cierre de pedidos.
    const os = ordenes.filter(o => o.local_id === l.id && deLaSemana(o));
    const pids = [...new Set(os.map(o => o.proveedor_id || ''))];
    const pidio = os.length ? celda(pids.length === 1 ? (pids[0] ? '✓ ' + prov(pids[0]) : '✓ Pidió') : `✓ ${plural(pids.length, 'proveedor', 'proveedores')}`, 'ok')
      : cierre.abierto ? sinDato('Todavía no') : celda('Falta', 'falta');
    // Llegó: entregas sin marcar; si no, lo que entró hoy (recepciones) o lo que llega hoy.
    const env = ordenes.filter(o => o.local_id === l.id && o.estado === 'enviada');
    const atras = env.filter(o => debioLlegar(o.creado_en, provDe(o).dias_entrega, jornada));
    let llego;
    if (atras.length) llego = celda('Sin marcar', 'falta');
    else if (cargando) llego = celda('…', 'cargando');
    else {
      const recs = x && !x.error ? deJornada(x.mv.filter(m => m.tipo === 'recepcion' && Number(m.cantidad) > 0), jornada) : [];
      const provsRec = [...new Set(recs.map(m => (porId.get(m.ref_id) || {}).proveedor_id || (G.prods.get(m.producto_id) || {}).proveedor_id || ''))];
      const hoyLlega = env.filter(o => entregaHoy(provDe(o).dias_entrega, new Date().getDay()));
      llego = recs.length ? celda(provsRec.length === 1 && provsRec[0] ? '✓ ' + prov(provsRec[0]) : `✓ ${plural(provsRec.length || 1, 'entrega', 'entregas')}`, 'ok')
        : hoyLlega.length ? sinDato('Llega hoy · ' + prov(hoyLlega[0].proveedor_id))
          : x && x.error ? sinDato() : sinDato('Nada para hoy');
    }
    // Cerró ayer: todos los sectores que abrió ayer, cerrados (como el Tablero), solo si ayer abría.
    let cerro;
    if (cargando) cerro = celda('…', 'cargando');
    else if (!x || x.error) cerro = sinDato();
    else if (!abreEl(ayer, l)) cerro = sinDato('No abría');
    else {
      const hAyer = x.hm.filter(r => r.fecha === ayer);
      const ab = new Set(hAyer.filter(r => r.tipo === 'apertura').map(r => r.sector));
      const ci = new Set(hAyer.filter(r => r.tipo === 'cierre').map(r => r.sector));
      cerro = hAyer.length && [...ab].every(s => ci.has(s)) ? celda('✓', 'ok') : celda('Falta', 'falta');
    }
    // Pérdida de la semana (sin explicar + merma, a costo). El Shopping no elabora: no aplica.
    let perdida;
    if (!elabora(l.codigo)) perdida = sinDato();
    else if (cargando) perdida = celda('…', 'cargando');
    else if (!x || x.error) perdida = sinDato();
    else {
      const r = perdidaSemana({ hoja: x.hm, movs: x.mv, desde: lunesJ, hasta: jornada, prods: G.prods, precios: G.precios });
      perdida = !hayPerdida(r) ? sinDato('Sin cierres') : celda(fmtMoney(Math.round(r.total)), r.total > 0 ? 'rojo num' : 'num', r.sinCosto.length ? `Falta el costo de ${plural(r.sinCosto.length, 'producto', 'productos')}` : null);
    }
    return h('tr', { 'data-local': l.id }, h('th', { scope: 'row', text: l.nombre }), abrio, pidio, llego, cerro, perdida);
  }
  const pintarTabla = () => $tabla.replaceChildren(...locales.map(filaLocal));

  function botonItem(it) {
    const on = it.key === sel;
    return h('button', { class: 'cc-qi' + (on ? ' is-on' : ''), type: 'button', 'data-tipo': it.tipo, 'data-key': it.key, 'aria-expanded': on ? 'true' : 'false', 'aria-controls': 'cc-panel',
      on: { click: () => { sel = (!dos() && sel === it.key) ? null : it.key; pintarCola(false, true); } } },
      h('span', { class: 'cc-qi-top' }, h('span', { class: 'cc-qi-tipo', text: it.rotulo }), it.edad ? h('span', { class: 'cc-qi-edad', text: it.edad }) : null),
      h('b', { class: 'cc-qi-t', text: it.titulo }),
      it.sub ? h('span', { class: 'cc-qi-s', text: it.sub }) : null,
      it.alerta ? h('span', { class: 'cc-qi-a', text: it.alerta }) : null);
  }
  function pintarDetalle(it) {
    if (!it) {
      $det.replaceChildren(h('div', { class: 'cc-vacio' }, h('p', { class: 'cc-vacio-t', text: 'Todo decidido por hoy' }), h('p', { class: 'cc-vacio-s', text: 'Los locales siguen solos. Volvé mañana.' })));
      return;
    }
    $det.setAttribute('data-tipo', it.tipo);
    $det.replaceChildren(
      h('p', { class: 'cc-panel-tipo', text: it.rotulo }),
      h('h3', { class: 'cc-panel-t', text: it.titulo }),
      it.sub ? h('p', { class: 'cc-panel-s', text: it.sub }) : null,
      it.alerta ? h('p', { class: 'cc-alerta', text: it.alerta }) : null,
      ...[].concat(it.panel()));
  }
  // resuelto: después de resolver, en el celular se lleva la vista al siguiente. tocado: se abrió a mano.
  function pintarCola(resuelto = false, tocado = false) {
    ordenar();
    contar();
    if (dos() && (!sel || !cola.some(x => x.key === sel))) sel = cola.length ? cola[0].key : null;
    if (sel && !cola.some(x => x.key === sel)) sel = null;
    const it = cola.find(x => x.key === sel) || null;
    const botones = cola.map(botonItem);
    $decGrid.classList.toggle('is-dos', dos());
    if (dos()) {
      $cola.replaceChildren(...botones);
      pintarDetalle(it);
      $decGrid.append($det);
      $det.hidden = false;
    } else {
      const lista = [];
      for (const b of botones) { lista.push(b); if (b.getAttribute('data-key') === sel) lista.push($det); }
      if (!cola.length) lista.push($det);
      $cola.replaceChildren(...lista);
      $det.hidden = !it && cola.length > 0;
      pintarDetalle(it);
      if (it && (tocado || resuelto)) requestAnimationFrame(() => { const b = $cola.querySelector(`[data-key="${CSS.escape(sel)}"]`); if (b) b.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
    }
  }

  mount(root, cabeza, $franja, $errores,
    h('section', { class: 'cc-sec cc-locales', 'aria-labelledby': 'cc-h-loc' },
      h('div', { class: 'cc-sec-h' }, h('h2', { id: 'cc-h-loc', text: 'Cómo vienen los locales' }), h('span', { class: 'cc-sec-s', text: 'Un vistazo, sin entrar a cada pantalla' })),
      h('div', { class: 'cc-mx-w' }, h('table', { class: 'cc-mx' },
        h('thead', {}, h('tr', {}, ['Local', 'Abrió', 'Pidió', 'Llegó', 'Cerró ayer', 'Pérdida semana'].map(t => h('th', { scope: 'col', text: t })))), $tabla))),
    h('section', { class: 'cc-sec cc-dec', 'aria-labelledby': 'cc-h-dec' }, h('h2', { id: 'cc-h-dec', text: 'Para decidir' }), $decGrid));

  // ---------- primera pasada: lo que no necesita las hojas ----------
  for (const lid of [...new Set(ordenes.filter(paraAprobar).map(o => o.local_id))]) agregar(itemPedido(lid));
  for (const o of ordenes.filter(o => o.estado === 'enviada' && debioLlegar(o.creado_en, provDe(o).dias_entrega, jornada))) agregar(itemEntrega(o));
  const tope = sumarDias(hoy, 7);
  for (const f of (rFac.value || []).filter(f => f.vencimiento && String(f.vencimiento).slice(0, 10) <= tope && Number(f.pendiente) >= 1)) agregar(itemFactura(f));
  if (rSub.status === 'fulfilled') for (const x of subasRecientes(rSub.value || [], desde7).filter(x => G.prods.get(x.producto_id) && !lsGet(claveVisto(x))).slice(0, 6)) agregar(itemSuba(x));
  const pintarErrores = (extra) => $errores.replaceChildren(...[errores.length ? banner('Parte de los datos no cargó: ' + errores[0], 'warn') : null, extra].filter(Boolean));
  pintarErrores();
  pintarFranja();
  pintarTabla();
  pintarCola();
  const alCambiarAncho = () => { if (ctx.alive()) pintarCola(); };
  if (mq.addEventListener) mq.addEventListener('change', alCambiarAncho);

  // ---------- segunda pasada: la hoja y los movimientos de cada local (una semana atrás alcanza para todo) ----------
  const desdeHoja = sumarDias(jornada, -7);
  const [yh, mh, dh] = desdeHoja.split('-').map(Number);
  const desdeMovs = new Date(yh, mh - 1, dh, 6).toISOString();
  (async () => {
    const res = await Promise.all(locales.map(async (l) => {
      try {
        const [hm, mv] = await Promise.all([hojaRango(l.id, desdeHoja, jornada), movimientosDesde(l.id, desdeMovs)]);
        return [l, { hm: hm || [], mv: mv || [] }];
      } catch (e) { return [l, { error: e }]; }
    }));
    if (!ctx.alive()) return;
    for (const [l, x] of res) hojas.set(l.id, x);
    hojasListas = true;
    const sinSQL = res.some(([, x]) => x.error && sinHojaSQL(x.error));
    for (const [l, x] of res) {
      if (x.error) continue;
      const deDia = (f) => x.hm.filter(r => r.fecha === f);
      let dia = 'Hoy', f = jornada, r = diferenciaDia(deDia(jornada), deJornada(x.mv, jornada));
      if (!r.completos) { dia = 'Ayer'; f = ayer; r = diferenciaDia(deDia(ayer), deJornada(x.mv, ayer)); }
      if (r.productos) {
        const filasDif = calcularSector(TODOS, deDia(f), deJornada(x.mv, f), G.prods, G.precios).filter(z => z.dif != null && z.dif < 0)
          .sort((a, b) => (a.valorDif == null) - (b.valorDif == null) || (a.valorDif || 0) - (b.valorDif || 0) || porTexto(a.p.nombre, b.p.nombre));
        agregar(itemDiferencia(l, dia, f, filasDif, r));
      }
    }
    const elaboran = locales.filter(l => elabora(l.codigo) && hojas.get(l.id) && !hojas.get(l.id).error);
    for (const c of cierresDeAnoche(new Map(elaboran.map(l => [l.id, hojas.get(l.id).hm])), elaboran, jornada)) {
      if (!c.hecho && c.esperada) agregar(itemCierre(c));
    }
    pintarErrores(sinSQL ? banner('Falta activar la hoja por sector en el servidor: no se pueden ver aperturas, cierres ni diferencias.', 'warn') : null);
    pintarTabla();
    pintarCola();
  })();

  return () => {
    if (mq.removeEventListener) mq.removeEventListener('change', alCambiarAncho);
    flush().catch(() => {});
    finAncho();
  };
}
