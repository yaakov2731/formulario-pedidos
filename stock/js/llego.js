// Encargado · Llegó mercadería (#/llego y #/llego/<id>): marcar lo que trajo el proveedor, sin montos ni precios.
// Lista: los pedidos del local en camino ('enviada') o que llegaron incompletos ('parcial'), los del proveedor que entrega
// hoy primero. Detalle: cada producto con lo pedido y tres opciones: Llegó (de entrada), Llegó menos (stepper) y No vino.
// Un botón grande abajo: "Llegó todo" si no se tocó nada, "Guardar lo que llegó" si hubo cambios → recibir_pedido_local
// (SQL 0034), que suma al stock. Un pedido incompleto se puede cerrar: "Lo que falta no va a venir".
// Después de recibir, enlace opcional para subir la foto de la factura.
import { mount, h, fmtNum, plural, porTexto, lsGet, lsSet, jornadaISO, entregaHoy, debioLlegar } from './util.js';
import { swr, cargarCatalogo, cargarProveedoresBasico, misOrdenes, recibirPedidoLocal, mensajeError } from './api.js';
import { esqueleto, banner, toast, icon, vacio, stepper, listaGrupo, filaLista, tituloGrande } from './ui.js';

export const ESPERA = ['enviada', 'parcial'];
export const claveLlego = (lid, fecha) => 'llego-hoy:' + lid + ':' + fecha;
// Productos del pedido (sin los destildados por gerencia ni lo agregado al recibir).
export const pedidosDe = (o) => (o.orden_items || []).filter(i => !i.excluido && Number(i.cantidad_pedida) > 0);
// Lo que todavía falta que llegue: pedido, no marcado "no vino" y con menos recibido que pedido.
export const porRecibir = (o) => pedidosDe(o).filter(i => !i.no_vino && (Number(i.cantidad_recibida) || 0) < Number(i.cantidad_pedida));
const faltaDe = (i) => Math.max(0, Number(i.cantidad_pedida) - (Number(i.cantidad_recibida) || 0));
// "sáb 21/11"
export function diaPedido(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dia = d.toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '');
  return `${dia} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}
const nProd = (n) => `${n} ${n === 1 ? 'producto' : 'productos'}`;

export async function render(root, ctx) {
  const lid = ctx.perfil.local_id;
  const ordenId = decodeURIComponent((location.hash || '').split('/')[2] || '');
  let prods = new Map(), provs = new Map(), ordenes = null, error = null;
  mount(root, tituloGrande('Llegó mercadería', 'Marcá lo que trajo cada proveedor'), esqueleto(3));
  await Promise.allSettled([
    swr('cat:' + lid, () => cargarCatalogo(lid), (d) => { prods = new Map((d || []).map(p => [p.id, p])); }),
    swr('provb', cargarProveedoresBasico, (d) => { provs = new Map((d || []).map(p => [p.id, p])); }),
    misOrdenes(lid).then(r => { ordenes = r || []; }).catch(e => { error = mensajeError(e); })
  ]);
  if (!ctx.alive()) return;
  const enCamino = (ordenes || []).filter(o => ESPERA.includes(o.estado));
  const provDe = (o) => provs.get(o.proveedor_id) || { nombre: o.proveedor_id ? 'Proveedor' : 'Sin proveedor' };
  const dow = new Date().getDay();
  const llegaHoy = (o) => entregaHoy(provDe(o).dias_entrega, dow);

  if (ordenId) {
    const o = enCamino.find(x => x.id === ordenId);
    if (o) return pintarDetalle(o);
    if (ordenes) return pintarLista(error || 'Ese pedido ya no está en camino.');
  }
  return pintarLista(error);

  function pintarLista(aviso) {
    const porProv = (a, b) => porTexto(provDe(a).nombre, provDe(b).nombre) || String(a.creado_en).localeCompare(String(b.creado_en));
    const deHoy = enCamino.filter(llegaHoy).sort(porProv);
    const otros = enCamino.filter(o => !llegaHoy(o)).sort(porProv);
    const fila = (o) => {
      const falta = porRecibir(o).length;
      const atrasado = o.estado === 'enviada' && debioLlegar(o.creado_en, provDe(o).dias_entrega, jornadaISO());
      const estado = o.estado === 'parcial' ? ` · Llegó incompleto · falta ${falta}` : (atrasado ? ' · Sin marcar' : '');
      return filaLista({ texto: provDe(o).nombre, sub: `Pedido el ${diaPedido(o.creado_en)} · ${nProd(pedidosDe(o).length)}${estado}`, chevron: true,
        href: '#/llego/' + encodeURIComponent(o.id), clase: 'llego-fila' + (o.estado === 'parcial' ? ' is-parcial' : ''), attrs: { 'data-orden': o.id } });
    };
    const recien = lsGet(claveLlego(lid, jornadaISO()));
    const factura = recien ? listaGrupo(null, [filaLista({ texto: 'Subir foto de la factura', sub: 'Opcional · de lo que llegó hoy', icono: 'recibir', chevron: true, href: '#/subir-factura', clase: 'llego-factura' })], { clase: 'llego-fac' }) : null;
    mount(root,
      tituloGrande('Llegó mercadería', 'Marcá lo que trajo cada proveedor'),
      aviso ? banner(aviso, 'warn') : null,
      h('div', { class: 'llego-lista' },
        !enCamino.length ? vacio('No hay pedidos en camino', 'Cuando gerencia mande un pedido al proveedor, aparece acá.') : null,
        deHoy.length ? listaGrupo('Llega hoy', deHoy.map(fila)) : null,
        otros.length ? listaGrupo(deHoy.length ? 'Otros en camino' : 'En camino', otros.map(fila), { pie: 'Si ya llegó, tocalo y marcá lo que vino.' }) : null),
      factura);
  }

  function pintarDetalle(o) {
    const prov = provDe(o);
    const parcial = o.estado === 'parcial';
    const nombre = (i) => (prods.get(i.producto_id) || {}).nombre || 'Producto';
    const filas = porRecibir(o).sort((a, b) => porTexto(nombre(a), nombre(b))).map(i => {
      const p = prods.get(i.producto_id) || {};
      const falta = faltaDe(i);
      const u = (n) => (p.unidad_compra ? ' ' + plural(p.unidad_compra, n) : '');
      const f = { it: i, falta, op: 'llego', u };
      f.st = stepper({ value: Math.max(0, falta - 1), label: 'Cuánto llegó de ' + nombre(i), max: 10 * Number(i.cantidad_pedida), onChange: actualizar });
      // Fila de la etiqueta: ícono redondo del estado (verde ✓, ámbar −N, rojo ✕), producto, lo pedido y lo que llegó.
      f.ic = h('span', { class: 'llego-ic', 'data-estado': 'llego', role: 'img' });
      f.llegoEl = h('b', { class: 'llego-v num' });
      f.stBox = h('div', { class: 'llego-cant', hidden: true }, h('span', { text: 'Cuánto llegó' }), f.st.el, h('span', { class: 'llego-u', text: p.unidad_compra ? plural(p.unidad_compra, 2) : '' }));
      const op = (id, txt) => h('button', { class: 'seg-b', type: 'button', 'data-op': id, 'aria-pressed': id === 'llego' ? 'true' : 'false', text: txt, on: { click: () => elegir(f, id) } });
      f.ops = [op('llego', 'Llegó'), op('menos', 'Llegó menos'), op('no', 'No vino')];
      f.el = h('article', { class: 'llego-it', 'data-item': i.id },
        h('div', { class: 'llego-it-h' }, f.ic, h('b', { class: 'llego-n', text: nombre(i) }),
          h('span', { class: 'llego-q' }, h('small', { text: (Number(i.cantidad_recibida) || 0) > 0 ? 'Falta' : 'Pedido' }), h('span', { class: 'num', text: `${fmtNum(falta, 3)}${u(falta)}` })),
          h('span', { class: 'llego-l' }, h('small', { text: 'Llegó' }), f.llegoEl)),
        h('div', { class: 'seg llego-seg', role: 'group', 'aria-label': 'Qué llegó de ' + nombre(i) }, f.ops), f.stBox);
      return f;
    });
    const err = h('div', { class: 'llego-err', 'aria-live': 'polite' });
    const btn = h('button', { class: 'btn btn-primary llego-btn', type: 'button', on: { click: guardar } }, h('span', { text: 'Llegó todo' }));
    btn.setAttribute('data-accion', 'guardar');
    const cerrarFalta = parcial ? h('button', { class: 'btn btn-ghost btn-block llego-cerrar', type: 'button', 'data-accion': 'cerrar-falta', text: 'Lo que falta no va a venir', on: { click: () => enviar([], true, cerrarFalta) } }) : null;

    function elegir(f, id) {
      f.op = id;
      f.ops.forEach(b => { const on = b.getAttribute('data-op') === id; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('is-on', on); });
      f.stBox.hidden = id !== 'menos';
      actualizar();
    }
    // Barra grafito de abajo: cuántos faltan, la foto del remito (opcional) y el botón principal.
    const faltanEl = h('b', { class: 'llego-faltan', 'data-faltan': '0', 'aria-live': 'polite' });
    const barra = h('div', { class: 'llego-barra' },
      h('div', { class: 'llego-barra-r' }, faltanEl,
        h('a', { class: 'llego-remito', href: '#/subir-factura', 'data-accion': 'remito' }, icon('recibir', 16), h('span', { text: 'Foto del remito' }))),
      btn);
    const pintarFila = (f) => {
      const q = f.op === 'llego' ? f.falta : (f.op === 'menos' ? f.st.get() : 0);
      const dif = Math.round((f.falta - q) * 1000) / 1000;
      const est = f.op === 'no' ? 'no' : (f.op === 'menos' && dif > 0 ? 'menos' : 'llego');
      f.ic.setAttribute('data-estado', est);
      f.ic.setAttribute('aria-label', est === 'no' ? 'No vino' : est === 'menos' ? `Faltan ${fmtNum(dif, 3)}` : 'Llegó');
      f.ic.replaceChildren(est === 'llego' ? icon('check', 16) : est === 'no' ? icon('cerrar', 16) : h('span', { text: '−' + fmtNum(dif, 3) }));
      f.llegoEl.textContent = `${fmtNum(q, 3)}${f.u(q)}`;
      return est !== 'llego';
    };
    function actualizar() {
      const faltan = filas.map(pintarFila).filter(Boolean).length;
      faltanEl.textContent = faltan ? `Faltan ${faltan}` : 'No falta nada';
      faltanEl.setAttribute('data-faltan', String(faltan));
      const cambios = filas.some(f => f.op !== 'llego');
      if (!btn.disabled) btn.querySelector('span').textContent = cambios ? 'Guardar lo que llegó' : 'Llegó todo';
    }
    function guardar() {
      const lineas = filas.map(f => ({ item: f.it, qty: f.op === 'llego' ? f.falta : (f.op === 'menos' ? f.st.get() : 0), noVino: f.op === 'no' }));
      return enviar(lineas, false, btn);
    }
    async function enviar(lineas, cerrar, boton) {
      if (btn.disabled || (cerrarFalta && cerrarFalta.disabled)) return; // no cargar dos veces
      const span = boton.querySelector('span') || boton;
      const antes = span.textContent;
      btn.disabled = true; if (cerrarFalta) cerrarFalta.disabled = true;
      span.textContent = 'Guardando…';
      mount(err);
      try {
        await recibirPedidoLocal(o, lineas, cerrar);
        lsSet(claveLlego(lid, jornadaISO()), true);
        if (!ctx.alive()) return;
        toast('Listo, quedó en el stock', 'ok');
        location.hash = '#/llego';
      } catch (e) {
        if (!ctx.alive()) return;
        mount(err, banner(mensajeError(e), 'error'));
        btn.disabled = false; if (cerrarFalta) cerrarFalta.disabled = false;
        span.textContent = antes; actualizar();
      }
    }

    filas.forEach(f => f.ops[0].classList.add('is-on'));
    actualizar();
    mount(root,
      h('a', { class: 'llego-atras', href: '#/llego' }, icon('atras', 18), h('span', { text: 'Pedidos en camino' })),
      tituloGrande(prov.nombre, `Pedido el ${diaPedido(o.creado_en)} · ${nProd(pedidosDe(o).length)}`),
      parcial ? banner(`Llegó incompleto: ${filas.length === 1 ? 'falta 1 producto' : `faltan ${filas.length} productos`}. Marcá lo que llegó ahora.`, 'warn') : null,
      h('div', { class: 'llego-det', 'data-orden': o.id },
        filas.length ? filas.map(f => f.el) : vacio('Nada pendiente', 'Todo lo de este pedido ya está marcado.'),
        cerrarFalta, err),
      filas.length ? barra : null);
  }
}
