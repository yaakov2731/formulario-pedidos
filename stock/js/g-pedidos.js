// Gerencia · Compras en tres pasos sobre los mismos pedidos (ordenes_compra):
// 1 Aprobar (#/pedidos): un ticket por local con lo que pidió, agrupado por proveedor. Se corrigen cantidades, se suma algo
//   y "Aprobar <Local>" pasa a aprobado todo lo que tiene proveedor (lo que no, queda acá con "Falta proveedor").
// 2 Enviar (#/compras): solo lo aprobado, por proveedor sumando todos los locales; cada producto se puede pasar a otro
//   proveedor o destildar, y se manda por WhatsApp o se imprime. El paso 3 (Llega) es g-recibir.js.
import { mount, h, norm, fmtNum, fmtMoney, parseNum, groupBy, porTexto, fechaCorta, lsGet, lsSet, hoyISO, sumarDias, tokens, coincide, esCarta, plural, textoCierrePedidos } from './util.js';
import { swr, guardaExcluidos, marcarExcluidos, ordenesPorEstado, ordenesHistorial, actualizarOrden, actualizarItem, agregarItem, borrarItem, moverItem, crearOrdenSolo, guardarProducto, mensajeError } from './api.js';
import { G, cargarG, nombreLocal, razonLocal } from './datos.js';
import { esqueleto, vacio, banner, toast, icon, hoja, navCompras, CLAVE_VER_LOCAL } from './ui.js';
import { imagenOrden } from './orden-imagen.js';
import { estadoDeVarias, textoEstado, claseEstado } from './compras-estado.js';
import { puedeCompartirArchivos } from './aviso.js';
import { urlMail } from './pagos-util.js';
import { vistaAncha } from './g-hay.js';
import { imprimir, ordenProveedor, localesDe, quienesPidieron } from './compras-impresion.js';

const SIN = '__sin__';
const VIVAS = ['borrador', 'aprobada'];
const JUNTOS_MS = 5 * 60 * 1000; // órdenes del mismo local y encargado con menos de 5 min = un mismo envío

export async function render(root, ctx, id) {
  let ordenes = [];
  const vista = id === 'compras' ? 'proveedor' : 'locales';
  let recordar = lsGet('g:ped:recordar', true) !== false;
  // Ítems destildados en "Por proveedor": no se mandan ni se imprimen. Se guardan en el servidor (orden_items.excluido)
  // para verse igual en el celular y la PC; si la base todavía no tiene la columna, quedan en este dispositivo.
  let fuera = new Set(lsGet('g:ped:fuera', []));
  const guardarFuera = () => { if (!guardaExcluidos()) lsSet('g:ped:fuera', [...fuera]); };
  async function cambiarFuera(ids, sacar) {
    ids.forEach(id => { if (sacar) fuera.add(id); else fuera.delete(id); });
    for (const o of ordenes) for (const i of o.orden_items) if (ids.includes(i.id)) i.excluido = sacar;
    if (!guardaExcluidos()) return guardarFuera();
    try { await marcarExcluidos(ids, sacar); } catch (x) { toast('No se pudo guardar: ' + mensajeError(x), 'error'); }
  }
  // Al leer del servidor: lo destildado viene en cada ítem; lo que había quedado guardado solo en este dispositivo se sube una vez.
  async function leerFuera() {
    if (!guardaExcluidos()) return;
    const locales = lsGet('g:ped:fuera', []);
    const vivos = new Set(ordenes.filter(o => VIVAS.includes(o.estado)).flatMap(o => o.orden_items.map(i => i.id)));
    const subir = locales.filter(id => vivos.has(id) && !ordenes.some(o => o.orden_items.some(i => i.id === id && i.excluido)));
    fuera = new Set(ordenes.flatMap(o => o.orden_items.filter(i => i.excluido).map(i => i.id)));
    if (subir.length) { await cambiarFuera(subir, true).catch(() => {}); }
    if (locales.length) lsSet('g:ped:fuera', []);
  }
  const pend = new Map(); // item.id -> { qty, timer }

  const flush = async () => {
    const jobs = [];
    for (const [id, p] of pend) { clearTimeout(p.timer); jobs.push(p.qty > 0 ? actualizarItem(id, p.qty) : borrarItem(id)); }
    pend.clear();
    await Promise.all(jobs);
  };
  const cambiarQty = (o, item, v) => {
    item.cantidad_pedida = v;
    if (v === 0) o.orden_items = o.orden_items.filter(i => i.id !== item.id);
    const prev = pend.get(item.id); if (prev) clearTimeout(prev.timer);
    const t = setTimeout(async () => { pend.delete(item.id); try { if (v > 0) await actualizarItem(item.id, v); else await borrarItem(item.id); } catch (e) { toast(mensajeError(e), 'error'); } }, 400);
    pend.set(item.id, { qty: v, timer: t });
    if (v === 0) pintar();
  };

  const prodDe = (it) => G.prods.get(it.producto_id);
  const unidad = (it) => { const p = prodDe(it); return p ? p.unidad_compra : ''; };
  const nombreProd = (it) => { const p = prodDe(it); return p ? p.nombre : 'Producto'; };
  // Código del proveedor: productos.codigo_proveedor (0021) o, en el mayorista, LOCAL-DS-<código de su lista> (-B si se repetía).
  const codProv = (it) => { const p = prodDe(it) || {}; if (p.codigo_proveedor) return p.codigo_proveedor; const m = /^[A-Z]{3}-DS-(.+?)(-B)?$/.exec(p.codigo || ''); return m ? m[1] : ''; };
  const nombreProv = (id) => (id && G.provs.get(id) ? G.provs.get(id).nombre : 'Sin proveedor');
  const provsActivos = () => [...G.provs.values()].filter(p => p.activo !== false).sort((a, b) => porTexto(a.nombre, b.nombre));
  const vivas = () => ordenes.filter(o => VIVAS.includes(o.estado) && o.orden_items.length);
  // Paso 2: solo lo aprobado y con proveedor.
  const aprobadas = () => ordenes.filter(o => o.estado === 'aprobada' && o.proveedor_id && o.orden_items.length);
  const editable = (o) => VIVAS.includes(o.estado);
  const cantTxt = (it) => `${fmtNum(it.cantidad_pedida, 3)} ${unidad(it) || ''}`.trim();

  // ---------- proveedor sugerido ----------
  // 1) el del catálogo; 2) el que tiene el mismo producto en otro local; 3) el del último pedido enviado con ese producto.
  function sugerir(productoId) {
    const p = G.prods.get(productoId);
    if (!p) return null;
    if (p.proveedor_id && G.provs.has(p.proveedor_id)) return { id: p.proveedor_id, motivo: 'del catálogo' };
    const n = norm(p.nombre);
    const cuenta = new Map();
    for (const x of G.prods.values()) if (x.id !== p.id && x.proveedor_id && G.provs.has(x.proveedor_id) && norm(x.nombre) === n) {
      const c = cuenta.get(x.proveedor_id) || { n: 0, local: x.local_id }; c.n++; cuenta.set(x.proveedor_id, c);
    }
    if (cuenta.size) {
      const [id, c] = [...cuenta].sort((a, b) => b[1].n - a[1].n)[0];
      return { id, motivo: `como en ${nombreLocal(c.local)}` };
    }
    const hist = ordenes.filter(o => o.proveedor_id && !VIVAS.includes(o.estado) && o.orden_items.some(i => i.producto_id === productoId))
      .sort((a, b) => b.creado_en.localeCompare(a.creado_en))[0];
    if (hist && G.provs.has(hist.proveedor_id)) return { id: hist.proveedor_id, motivo: 'último pedido' };
    return null;
  }

  // ---------- mover productos a otro proveedor ----------
  // pares: [{ o, it }]. Si se mueve la orden entera, solo cambia su proveedor; si no, los ítems pasan a una orden del
  // mismo local, encargado y estado para ese proveedor (se crea si no existe, con la misma fecha y el mismo estado: lo
  // que se mueve en el paso 2 sigue aprobado y lo del paso 1 sigue para aprobar).
  async function mover(pares, provId) {
    await flush();
    for (const [, ps] of groupBy(pares, p => p.o.id)) {
      const o = ps[0].o;
      if (ps.length === o.orden_items.length) {
        await actualizarOrden(o.id, { proveedor_id: provId });
        o.proveedor_id = provId;
        continue;
      }
      let t = ordenes.find(x => x !== o && x.local_id === o.local_id && x.proveedor_id === provId && x.estado === o.estado
        && (x.cargado_por_nombre || '') === (o.cargado_por_nombre || '') && Math.abs(new Date(x.creado_en) - new Date(o.creado_en)) < JUNTOS_MS);
      if (!t) {
        const nueva = { local_id: o.local_id, proveedor_id: provId, estado: o.estado, cargado_por_nombre: o.cargado_por_nombre || null, nota: o.nota || null, creado_en: o.creado_en };
        const id = await crearOrdenSolo(nueva);
        t = { ...nueva, id, orden_items: [] };
        ordenes.push(t);
      }
      for (const { it } of ps) {
        const ya = t.orden_items.find(i => i.producto_id === it.producto_id);
        if (ya) {
          ya.cantidad_pedida = Number(ya.cantidad_pedida) + Number(it.cantidad_pedida);
          await actualizarItem(ya.id, ya.cantidad_pedida);
          await borrarItem(it.id);
        } else {
          await moverItem(it.id, t.id);
          t.orden_items.push(it);
        }
        o.orden_items = o.orden_items.filter(i => i.id !== it.id);
      }
    }
    if (recordar) {
      const ids = [...new Set(pares.map(p => p.it.producto_id))].filter(id => { const p = G.prods.get(id); return p && p.proveedor_id !== provId; });
      await Promise.all(ids.map(async id => { await guardarProducto(id, { proveedor_id: provId }); G.prods.get(id).proveedor_id = provId; }));
    }
  }
  async function moverYAvisar(pares, provId, ctl) {
    if (ctl) ctl.disabled = true;
    try {
      await mover(pares, provId);
      const n = new Set(pares.map(p => p.it.producto_id)).size;
      toast(`${n === 1 ? nombreProd(pares[0].it) : n + ' productos'} → ${nombreProv(provId)}`, 'ok');
    } catch (x) { toast(mensajeError(x), 'error'); }
    pintar();
  }

  // ---------- agregar un producto que el local no pidió ----------
  // Antes de aprobar, gerencia suma algo del catálogo del local. Si el local ya lo pidió, se suma a esa cantidad; si no,
  // va a la orden del local con ese proveedor (el del producto, o el de la tarjeta en "Por proveedor"). Si no hay orden,
  // se crea una con la misma fecha y encargado para que siga en el mismo envío.
  // estado: en el paso 2 lo agregado entra ya aprobado; en el paso 1, para aprobar.
  async function agregarProducto(base, localId, p, qty, provId, estado = null) {
    await flush();
    const deLocal = base.filter(o => o.local_id === localId && editable(o));
    const ya = deLocal.flatMap(o => o.orden_items.map(it => ({ o, it }))).find(x => x.it.producto_id === p.id);
    if (ya) {
      const n = Number(ya.it.cantidad_pedida) + qty;
      await actualizarItem(ya.it.id, n); ya.it.cantidad_pedida = n;
      if (fuera.has(ya.it.id)) await cambiarFuera([ya.it.id], false);
      return { sumado: n };
    }
    const prov = provId || (p.proveedor_id && G.provs.has(p.proveedor_id) ? p.proveedor_id : null);
    const mismos = deLocal.filter(o => (o.proveedor_id || null) === prov);
    let o = mismos.find(x => x.estado === (estado || 'borrador')) || (estado ? null : mismos[0]);
    if (!o) {
      const ref = deLocal[0] || vivas().find(x => x.local_id === localId);
      const nueva = { local_id: localId, proveedor_id: prov, estado: estado || (ref ? ref.estado : 'borrador'), cargado_por_nombre: ref ? ref.cargado_por_nombre || null : null, nota: ref ? ref.nota || null : null };
      if (ref) nueva.creado_en = ref.creado_en;
      const id = await crearOrdenSolo(nueva);
      o = { creado_en: new Date().toISOString(), ...nueva, id, orden_items: [] };
      ordenes.push(o);
    }
    const id = await agregarItem(o.id, p.id, qty);
    o.orden_items.push({ id, producto_id: p.id, cantidad_pedida: qty, cantidad_recibida: null, excluido: false });
    return { orden: o };
  }

  // Hoja: elegir el local (si hay más de uno), buscar el producto en su catálogo y poner cuánto.
  // locales: ids para elegir; provId: en "Por proveedor", sus productos se muestran primero y el producto va a ese proveedor.
  function hojaAgregar({ base, locales, provId = null, estado = null, alListo }) {
    let localId = locales[0];
    let t = '';
    const cuerpo = h('div', { class: 'rf-elegir ag-hoja' });
    const { cerrar } = hoja('Agregar producto', cuerpo);
    const yaPedido = (pid) => base.filter(o => o.local_id === localId && editable(o)).flatMap(o => o.orden_items).find(i => i.producto_id === pid);

    function buscar() {
      const prodsLocal = [...G.prods.values()].filter(p => p.local_id === localId && p.activo !== false && !p.es_elaborado && !esCarta(p));
      const opciones = h('div', { class: 'lista lista-sheet' });
      const pintarOpc = () => {
        const tk = tokens(t);
        const cand = t.trim() ? prodsLocal.filter(p => coincide(p.nombre + ' ' + (p.codigo || '') + ' ' + (p.codigo_proveedor || ''), tk))
          : provId ? prodsLocal.filter(p => p.proveedor_id === provId) : [];
        const lista = cand.sort((a, b) => porTexto(a.nombre, b.nombre)).slice(0, 40);
        opciones.replaceChildren(...(lista.length ? lista.map(p => {
          const ya = yaPedido(p.id);
          return h('button', { class: 'prod prod-cat', type: 'button', 'aria-label': `Agregar ${p.nombre}`, on: { click: () => cantidad(p) } },
            h('span', { class: 'prod-n', text: p.nombre }),
            h('span', { class: 'prod-m' }, h('span', { class: 'num', text: p.codigo || '' }), h('span', { text: p.unidad_compra || p.unidad_uso || '' }), h('span', { text: nombreProv(p.proveedor_id) }),
              ya ? h('span', { class: 'ag-ya', text: `Ya pidió ${fmtNum(ya.cantidad_pedida, 3)}` }) : null));
        }) : [vacio(t.trim() ? `No está en el catálogo de ${nombreLocal(localId)}` : 'Buscá el producto', t.trim() ? 'Probá con otra palabra o cargalo en Catálogo.' : 'Escribí el nombre o el código.')]));
      };
      const buscador = h('input', { class: 'input input-search', type: 'search', placeholder: 'Buscar producto', value: t, 'aria-label': 'Buscar producto para agregar', autocomplete: 'off', on: { input: (e) => { t = e.target.value; pintarOpc(); } } });
      const selLocal = locales.length > 1 ? h('select', { class: 'input', 'aria-label': 'Local', on: { change: (e) => { localId = e.target.value; buscar(); } } },
        locales.map(id => h('option', { value: id, text: nombreLocal(id), selected: id === localId }))) : null;
      cuerpo.replaceChildren(
        h('p', { class: 'sub', text: provId ? `Algo más que necesita el local, para pedirle a ${nombreProv(provId)}.` : `Algo que creés que necesita ${nombreLocal(localId)} y no pidió.` }),
        ...(selLocal ? [selLocal] : []), buscador, opciones);
      pintarOpc(); setTimeout(() => buscador.focus(), 50);
    }

    function cantidad(p) {
      const ya = yaPedido(p.id);
      const u = p.unidad_compra || '';
      const inp = h('input', { class: 'input num ag-cant', type: 'text', inputmode: 'decimal', value: '1', 'aria-label': `Cantidad de ${p.nombre}`, on: { focus: (e) => e.target.select(), keydown: (e) => { if (e.key === 'Enter') listo(); } } });
      const uTxt = h('span', { class: 'mute', text: u ? plural(u, 1) : '' });
      inp.addEventListener('input', () => { const n = parseNum(inp.value); uTxt.textContent = u ? plural(u, n || 0) : ''; });
      const btn = h('button', { class: 'btn btn-primary btn-block', type: 'button', 'data-accion': 'agregar-confirmar', text: ya ? 'Sumar al pedido' : 'Agregar al pedido', on: { click: () => listo() } });
      async function listo() {
        const n = parseNum(inp.value);
        if (n === null || n <= 0) { toast('Poné una cantidad mayor a 0.', 'error'); return inp.focus(); }
        btn.disabled = true; btn.textContent = 'Guardando…';
        try {
          const r = await agregarProducto(base, localId, p, n, provId, estado);
          cerrar();
          toast(r.sumado ? `${p.nombre}: ${nombreLocal(localId)} ya lo pedía, ahora ${fmtNum(r.sumado, 3)}` : `${p.nombre} agregado a ${nombreLocal(localId)}`, 'ok');
          alListo();
        } catch (x) { toast(mensajeError(x), 'error'); btn.disabled = false; btn.textContent = ya ? 'Sumar al pedido' : 'Agregar al pedido'; }
      }
      const destino = provId ? nombreProv(provId) : nombreProv(p.proveedor_id && G.provs.has(p.proveedor_id) ? p.proveedor_id : null);
      cuerpo.replaceChildren(...[
        h('div', { class: 'ag-elegido' }, h('b', { text: p.nombre }), h('span', { class: 'mute', text: `${nombreLocal(localId)} · ${destino}` })),
        ya ? h('p', { class: 'gp-nota gp-info', text: `Ya pidió ${fmtNum(ya.cantidad_pedida, 3)}${u ? ' ' + plural(u, ya.cantidad_pedida) : ''}: lo que pongas se suma.` }) : null,
        h('label', { class: 'ag-fila' }, h('span', { text: 'Cantidad' }), inp, uTxt),
        btn,
        h('button', { class: 'btn btn-text btn-block', type: 'button', text: 'Elegir otro producto', on: { click: buscar } })].filter(Boolean));
      setTimeout(() => inp.focus(), 50);
    }
    buscar();
  }

  const selectorProv = (actual, alElegir, etiqueta) => h('select', { class: 'input input-sm sel-prov' + (actual ? '' : ' is-sin'), 'aria-label': etiqueta, on: { change: (e) => {
    const v = e.target.value; if (!v || v === actual) return; alElegir(v, e.target);
  } } }, actual ? null : h('option', { value: '', text: 'Elegir proveedor…' }),
  provsActivos().map(p => h('option', { value: p.id, text: p.nombre, selected: p.id === actual })));

  const botonSugerido = (sug, alUsar) => sug ? h('button', { class: 'sug', type: 'button', title: 'Proveedor sugerido ' + sug.motivo, on: { click: (e) => alUsar(sug.id, e.currentTarget) } },
    h('span', { class: 'sug-k', text: 'Sugerido' }), h('b', { text: nombreProv(sug.id) }), h('span', { class: 'sug-m', text: sug.motivo })) : null;

  // ---------- paso 1 · Aprobar, por local ----------
  // Un ticket por local con lo que pidió (borradores; también lo aprobado que quedó sin proveedor) agrupado por proveedor.
  // Se corrigen cantidades, se suma algo con "Agregar producto" y "Aprobar <Local>" pasa a 'aprobada' todo lo que tiene
  // proveedor. Lo que no tiene proveedor queda acá con "Falta proveedor" hasta que se lo elija.
  const abiertos = new Set();
  const lunes = () => { const d = new Date(); const dow = (d.getDay() + 6) % 7; return sumarDias(hoyISO(), -dow); };
  const paraAprobar = (o) => o.orden_items.length && (o.estado === 'borrador' || (o.estado === 'aprobada' && !o.proveedor_id));
  const visibles = (o) => o.orden_items.filter(i => !fuera.has(i.id));
  const precio = (it) => G.precios.get(it.producto_id) || 0;
  const subtotal = (it) => Number(it.cantidad_pedida || 0) * precio(it);
  const totalLocal = (os) => os.reduce((s, o) => s + visibles(o).reduce((t, it) => t + subtotal(it), 0), 0);

  async function aprobarLocal(lid, os, b) {
    b.disabled = true;
    try {
      await flush();
      const conProv = os.filter(o => o.estado === 'borrador' && o.proveedor_id && o.orden_items.length);
      const sinProv = os.filter(o => !o.proveedor_id).reduce((a, o) => a + o.orden_items.length, 0);
      if (!conProv.length) { b.disabled = false; return toast('Elegí el proveedor de cada producto para aprobarlo.', 'error'); }
      await cambiarEstado(conProv, 'aprobada');
      toast(sinProv ? `${nombreLocal(lid)}: aprobado. ${sinProv === 1 ? 'Quedó 1 producto' : `Quedaron ${sinProv} productos`} sin proveedor para aprobar.` : `${nombreLocal(lid)}: aprobado. Está en el paso 2 para enviar.`, sinProv ? 'info' : 'ok');
      nav.refrescar();
      pintar();
    } catch (x) { toast(mensajeError(x), 'error'); b.disabled = false; }
  }

  function inputCant(o, it, alCambiar) {
    return h('input', { class: 'input input-sm num inp-cant', type: 'text', inputmode: 'decimal', value: fmtNum(it.cantidad_pedida, 3), 'aria-label': `Cantidad de ${nombreProd(it)}`,
      on: { focus: (ev) => ev.target.select(), change: (ev) => {
        const n = parseNum(ev.target.value);
        if (n === null || n < 0) { ev.target.value = fmtNum(it.cantidad_pedida, 3); return toast('Poné una cantidad válida.', 'error'); }
        if (n === 0 && !confirm(`¿Sacar ${nombreProd(it)} del pedido?`)) { ev.target.value = fmtNum(it.cantidad_pedida, 3); return; }
        cambiarQty(o, it, n);
        if (n > 0) alCambiar();
      } } });
  }

  function ticketLocal(lid, os, abierto) {
    const nombre = nombreLocal(lid);
    const items = os.flatMap(o => visibles(o).map(it => ({ o, it })));
    const grupos = [...groupBy(items, x => x.o.proveedor_id || SIN)].sort((a, b) => (a[0] === SIN) - (b[0] === SIN) || porTexto(nombreProv(a[0]), nombreProv(b[0])));
    const nProv = grupos.filter(([k]) => k !== SIN).length;
    const faltaProv = grupos.some(([k]) => k === SIN);
    const primero = os.slice().sort((a, b) => a.creado_en.localeCompare(b.creado_en))[0];
    const quienes = [...new Set(os.map(o => o.cargado_por_nombre).filter(Boolean))].join(', ');
    const nota = (os.find(o => o.nota) || {}).nota || '';
    const totEl = h('b', { class: 'ap-total num', text: fmtMoney(totalLocal(os)) });
    // Franja de color del ticket (Pase de cocina): azul = nuevo; naranja = espera desde hace más de un día.
    const dias = Math.floor((Date.now() - new Date(primero.creado_en).getTime()) / 86400000);
    const estado = dias >= 1 ? 'viejo' : 'nuevo';
    const marca = h('span', { class: 'ap-marca', text: estado === 'viejo' ? `Esperando · ${dias === 1 ? '1 día' : dias + ' días'}` : 'Nuevo' });
    const sub = [quienes ? 'Pidió ' + quienes : 'Pedido', fechaCorta(primero.creado_en), `${items.length} ${items.length === 1 ? 'producto' : 'productos'}`,
      nProv ? `${nProv} ${nProv === 1 ? 'proveedor' : 'proveedores'}` : null].filter(Boolean).join(' · ');
    const cab = h('header', { class: 'ap-head' },
      h('div', { class: 'ap-tit' }, marca,
        h('h2', { class: 'ap-local-n' }, h('span', { text: nombre }), faltaProv ? h('span', { class: 'chip-falta', text: 'Falta proveedor' }) : null),
        h('p', { class: 'ap-sub', text: sub }),
        nota ? h('p', { class: 'ap-nota', text: 'Nota: ' + nota }) : null),
      totEl);
    if (!abierto) {
      return h('section', { class: 'ticket ap-local is-plegado', 'data-local': lid, 'data-local-nombre': nombre, 'data-estado': estado }, cab,
        h('button', { class: 'btn btn-ghost btn-block ap-abrir', type: 'button', 'data-accion': 'abrir-local', text: 'Revisar y aprobar', on: { click: () => { abiertos.add(lid); pintar(); } } }));
    }
    const conProv = os.filter(o => o.estado === 'borrador' && o.proveedor_id);
    const filas = grupos.flatMap(([pid, xs]) => [
      h('tr', { class: 'ap-g' + (pid === SIN ? ' is-sin' : '') }, h('th', { colspan: '5', scope: 'rowgroup' }, pid === SIN ? 'Sin proveedor: elegilo para aprobar' : nombreProv(pid))),
      ...xs.sort((a, b) => porTexto(nombreProd(a.it), nombreProd(b.it))).map(({ o, it }) => {
        const subEl = h('td', { class: 'num ap-c-sub', text: precio(it) ? fmtMoney(subtotal(it)) : '—' });
        const sinProv = !o.proveedor_id;
        const sug = sinProv ? sugerir(it.producto_id) : null;
        return h('tr', { class: 'ap-f', 'data-item': it.id },
          h('td', { class: 'ap-c-prod' }, h('b', { text: nombreProd(it) }),
            sinProv ? h('div', { class: 'ap-prov' }, selectorProv(null, (v, sel) => moverYAvisar([{ o, it }], v, sel), `Proveedor de ${nombreProd(it)}`),
              botonSugerido(sug, (v, b) => moverYAvisar([{ o, it }], v, b))) : null),
          h('td', { class: 'ap-c-cant' }, inputCant(o, it, () => { subEl.textContent = precio(it) ? fmtMoney(subtotal(it)) : '—'; totEl.textContent = fmtMoney(totalLocal(os)); })),
          h('td', { class: 'ap-c-u', text: unidad(it) || '' }),
          h('td', { class: 'num ap-c-precio', text: precio(it) ? fmtMoney(precio(it)) : '—' }),
          subEl);
      })]);
    return h('section', { class: 'ticket ap-local is-abierto', 'data-local': lid, 'data-local-nombre': nombre, 'data-estado': estado }, cab,
      h('div', { class: 'acciones ap-acc' },
        h('button', { class: 'btn btn-ghost', type: 'button', 'data-accion': 'agregar', on: { click: () => hojaAgregar({ base: os, locales: [lid], estado: 'borrador', alListo: pintar }) } },
          icon('mas', 18), h('span', { text: 'Agregar producto' })),
        conProv.length ? h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'aprobar-local', text: `Aprobar ${nombre}`, on: { click: (ev) => aprobarLocal(lid, os, ev.currentTarget) } }) : null),
      faltaProv ? h('p', { class: 'gp-nota gp-warn', text: conProv.length ? 'Lo que no tiene proveedor queda acá: elegilo o tocá el sugerido.' : 'Elegí el proveedor de cada producto o tocá el sugerido para poder aprobarlo.' }) : null,
      h('table', { class: 'ap-tabla' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'ap-c-prod', text: 'Producto' }), h('th', { scope: 'col', class: 'ap-c-cant', text: 'Cantidad' }), h('th', { scope: 'col', class: 'ap-c-u', text: 'Unidad' }),
          h('th', { scope: 'col', class: 'num ap-c-precio', text: 'Precio' }), h('th', { scope: 'col', class: 'num ap-c-sub', text: 'Subtotal' }))),
        h('tbody', {}, filas)),
      h('div', { class: 'ap-pie' },
        h('button', { class: 'btn btn-text btn-danger btn-sm', type: 'button', 'data-accion': 'cancelar', text: 'Cancelar pedido', on: { click: async (ev) => {
          if (!confirm(`¿Cancelar el pedido de ${nombre}?`)) return;
          const b = ev.currentTarget; b.disabled = true;
          try { await flush(); await cambiarEstado(os, 'cancelada'); toast('Pedido cancelado', 'ok'); nav.refrescar(); pintar(); }
          catch (x) { toast(mensajeError(x), 'error'); b.disabled = false; }
        } } })));
  }

  function vistaAprobar() {
    const porLocal = [...groupBy(ordenes.filter(paraAprobar), o => o.local_id)].map(([lid, os]) => ({ lid, os, falta: os.some(o => !o.proveedor_id), t: os.map(o => o.creado_en).sort()[0] }))
      .sort((a, b) => a.falta - b.falta || a.t.localeCompare(b.t));
    // "Decidir → Aprobar" o un enlace pide ver un local: se abre y se resalta.
    let ver = null; try { ver = sessionStorage.getItem(CLAVE_VER_LOCAL); } catch (_e) { /* nada */ }
    if (ver && porLocal.some(x => x.lid === ver)) abiertos.add(ver);
    if (porLocal.length && !porLocal.some(x => abiertos.has(x.lid))) abiertos.add(porLocal[0].lid);
    const desde = lunes();
    const activos = G.locales.filter(l => l.activo !== false);
    const conPedido = new Set(ordenes.filter(o => o.estado !== 'cancelada' && String(o.creado_en).slice(0, 10) >= desde).map(o => o.local_id));
    const sinPedido = activos.filter(l => !conPedido.has(l.id)).sort((a, b) => porTexto(a.nombre, b.nombre));
    const yaAprobados = activos.filter(l => !porLocal.some(x => x.lid === l.id) && ordenes.some(o => o.local_id === l.id && o.estado === 'aprobada' && o.proveedor_id)).map(l => l.nombre).sort(porTexto);
    // Local que no pidió: ticket punteado con "Avisar por WhatsApp" (al número de avisos del local si lo tiene; si no,
    // WhatsApp pregunta a quién mandarlo).
    const avisar = (l) => {
      const tel = (Array.isArray(l.avisos_whatsapp) ? l.avisos_whatsapp : []).map(x => String(x).replace(/\D/g, '')).find(Boolean) || '';
      const txt = `Hola, falta el pedido de esta semana de ${l.nombre}. Los pedidos cierran el miércoles.`;
      return `https://wa.me/${tel}?text=${encodeURIComponent(txt)}`;
    };
    const ticketSin = (l) => h('section', { class: 'ticket ap-sin', 'data-local': l.id, 'data-local-nombre': l.nombre },
      h('span', { class: 'ap-marca', text: 'Sin pedido' }), h('h2', { class: 'ap-local-n', text: l.nombre }), h('p', { class: 'ap-sub', text: 'No pidió esta semana' }),
      h('a', { class: 'btn btn-ghost btn-block ap-avisar', href: avisar(l), target: '_blank', rel: 'noopener', 'data-accion': 'avisar' }, icon('whatsapp', 18), h('span', { text: 'Avisar por WhatsApp' })));
    const nProductos = porLocal.reduce((n, x) => n + x.os.reduce((m, o) => m + visibles(o).length, 0), 0);
    const cierre = textoCierrePedidos(new Date());
    return [
      h('div', { class: 'pase-cierre' + (cierre.abierto ? '' : ' is-cerrado'), 'data-cierre': '' }, icon('hoy', 18), h('span', { text: cierre.texto })),
      h('div', { class: 'pase-grid' },
        ...(porLocal.length ? porLocal.map(x => ticketLocal(x.lid, x.os, abiertos.has(x.lid)))
          : [vacio('Nada para aprobar', 'Cuando un local mande su pedido aparece acá, un ticket por local.')]),
        ...sinPedido.map(ticketSin)),
      yaAprobados.length ? h('p', { class: 'quiet', 'data-aprobados': '' }, 'Ya aprobado: ', h('b', { text: yaAprobados.join(', ') }), ' · ', h('a', { href: '#/compras', text: 'ir al paso 2' })) : null,
      h('footer', { class: 'pase-pie', 'data-pase-pie': '' },
        h('span', { class: 'num', text: `${activos.length - sinPedido.length} de ${activos.length} locales pidieron · ${nProductos} ${nProductos === 1 ? 'producto' : 'productos'}` }),
        h('a', { class: 'btn btn-primary pase-armar', href: '#/compras', 'data-accion': 'armar' }, h('span', { text: 'Armar por proveedor →' })))
    ];
  }

  // ---------- armado por proveedor ----------
  const armarBloques = (os, junto) => {
    const sumar = (lista) => {
      const m = new Map();
      for (const o of lista) for (const i of o.orden_items) {
        // Todo junto: el mismo producto de distintos locales (cada local tiene su ficha) va en una sola línea.
        const k = junto ? (codProv(i) || norm(nombreProd(i))) + '|' + norm(unidad(i) || '') : i.producto_id;
        const x = m.get(k) || { producto_id: i.producto_id, cant: 0, porLocal: new Map() };
        x.cant += Number(i.cantidad_pedida);
        x.porLocal.set(o.local_id, (x.porLocal.get(o.local_id) || 0) + Number(i.cantidad_pedida));
        m.set(k, x);
      }
      return [...m.values()].sort((a, b) => porTexto(nombreProd(a), nombreProd(b))).map(x => ({
        cant: fmtNum(x.cant, 3), unidad: unidad(x), nombre: nombreProd(x), codigo: codProv(x),
        detalle: junto && x.porLocal.size > 1 ? [...x.porLocal].map(([lid, c]) => `${nombreLocal(lid)} ${fmtNum(c, 3)}`).sort(porTexto).join(' · ') : '',
      }));
    };
    // "Todo junto" suma por razón social: cada empresa recibe su propia factura.
    if (junto) {
      const grupos = [...groupBy(os, o => razonLocal(o.local_id))].sort((a, b) => porTexto(a[0], b[0]));
      const nombres = (lista) => [...new Set(lista.map(o => nombreLocal(o.local_id)))].sort(porTexto).join(' + ');
      return grupos.map(([razon, lista]) => ({ titulo: grupos.length > 1 ? nombres(lista) : 'Pedido total', factura: facturaDe(razon), lineas: sumar(lista) }));
    }
    return [...groupBy(os, o => o.local_id)].sort((a, b) => porTexto(nombreLocal(a[0]), nombreLocal(b[0])))
      .map(([lid, lista]) => ({ titulo: nombreLocal(lid), factura: facturaDe(razonLocal(lid)), lineas: sumar(lista) }));
  };
  // "Facturar a SUMA ACTIVA S.A. · CUIT …" (vacío si el local no tiene razón social).
  const facturaDe = (razon) => {
    if (!razon) return '';
    const l = G.locales.find(x => x.razon_social === razon && x.cuit);
    return 'Facturar a ' + razon + (l ? ' · CUIT ' + l.cuit : '');
  };

  const textoWA = (prov, bloques, fecha) => {
    const partes = bloques.map(b => `*${b.titulo}*${b.factura ? `\n_${b.factura}_` : ''}\n${b.lineas.map(l => `• ${l.cant} ${l.unidad || ''} ${l.nombre}`.replace(/\s+/g, ' ') + (l.codigo ? ` · Cód. ${l.codigo}` : '') + (l.detalle ? ` (${l.detalle})` : '')).join('\n')}`);
    const n = bloques.reduce((a, b) => a + b.lineas.length, 0);
    return `Hola ${prov.contacto || prov.nombre}! Te paso el pedido de *Docks del Puerto* del ${fecha.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}:\n\n${partes.join('\n\n')}\n\nTotal: ${n} ${n === 1 ? 'producto' : 'productos'}. ¡Gracias!`;
  };

  // Con la imagen alcanza: el mensaje es solo un saludo con los locales (el detalle y la factura van en la imagen).
  const textoCorto = (prov, os, fecha) =>
    `Hola ${prov.contacto || prov.nombre}! Te paso el pedido de *Docks del Puerto* del ${fecha.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })} (${[...new Set(os.map(o => nombreLocal(o.local_id)))].sort(porTexto).join(', ')}). Va todo en la imagen. ¡Gracias!`;
  const bajar = (url, nombre) => { const a = h('a', { href: url, download: nombre }); document.body.append(a); a.click(); a.remove(); };

  // Hoja para mandar el pedido al proveedor: imagen con el logo + saludo corto (el texto completo solo si falla la imagen). Lo envía siempre una persona.
  function abrirEnvio(prov, os, alEnviar, sacados = 0) {
    const locales = new Set(os.map(o => o.local_id)).size;
    const fecha = new Date();
    let junto = false, file = null, urlImg = null, version = 0;
    const seg = locales > 1 ? h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Cómo mandar el pedido' }) : null;
    const vistaImg = h('div', { class: 'orden-img', 'aria-live': 'polite' }, h('p', { class: 'sub', text: 'Armando la copia del pedido…' }));
    const txt = h('div', { class: 'aviso-txt', 'data-aviso': '' });
    const acciones = h('div', { class: 'form' });
    const cuerpo = h('div', { class: 'form' },
      h('p', { class: 'sub', 'data-destino': '', text: `Para ${prov.nombre}${prov.contacto ? ' (' + prov.contacto + ')' : ''}${prov.whatsapp ? ' · WhatsApp ' + prov.whatsapp : ''}${prov.email ? ' · ' + prov.email : ''}` }),
      sacados ? banner(`${sacados} ${sacados === 1 ? 'producto destildado no va en el pedido y sale' : 'productos destildados no van en el pedido y salen'} al marcarlo como enviado.`, 'info') : null,
      seg, vistaImg, txt, acciones);
    const { cerrar } = hoja(prov.whatsapp || !prov.email ? 'Enviar pedido por WhatsApp' : 'Enviar pedido', cuerpo, { onClose: () => { if (urlImg) URL.revokeObjectURL(urlImg); } });
    const nombreArchivo = `pedido-${prov.nombre.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${fecha.toISOString().slice(0, 10)}.png`;

    async function enviado() { try { await alEnviar(); } catch (x) { toast('Se envió, pero no pude marcarlo como enviado: ' + mensajeError(x), 'error'); } cerrar(); }

    async function armar() {
      const v = ++version;
      if (seg) seg.replaceChildren(...[[false, 'Separado por local'], [true, 'Todo junto']].map(([j, t]) => h('button', {
        class: 'seg-b' + (junto === j ? ' is-on' : ''), type: 'button', role: 'tab', 'aria-selected': junto === j ? 'true' : 'false', text: t,
        on: { click: () => { if (junto !== j) { junto = j; armar(); } } } })));
      const bloques = armarBloques(os, junto);
      txt.textContent = textoCorto(prov, os, fecha);
      // El pedido escrito queda como texto alternativo de la imagen y como mensaje si la imagen falla.
      const completo = textoWA(prov, bloques, fecha);
      file = null;
      try {
        const blob = await imagenOrden({ proveedor: prov.nombre, fecha, bloques });
        if (v !== version) return;
        file = new File([blob], nombreArchivo, { type: 'image/png' });
        if (urlImg) URL.revokeObjectURL(urlImg);
        urlImg = URL.createObjectURL(file);
        vistaImg.replaceChildren(h('img', { src: urlImg, alt: completo.replace(/[*_]/g, '') }));
      } catch (_e) { if (v === version) vistaImg.replaceChildren(banner('No se pudo armar la imagen: va el pedido escrito en el mensaje.', 'warn')); }
      if (v !== version) return;
      const texto = file ? textoCorto(prov, os, fecha) : completo;
      txt.textContent = texto;
      vistaImg.dataset.lista = file ? 'imagen' : 'texto';

      const lista = [];
      if (puedeCompartirArchivos(file)) {
        lista.push(h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', 'data-accion': 'compartir', on: { click: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try { await navigator.share({ files: [file], text: texto }); await enviado(); }
          catch (x) { b.disabled = false; if (x && x.name === 'AbortError') toast('Se canceló el envío.', 'info'); else toast('No se pudo compartir: ' + mensajeError(x), 'error'); }
        } } }, icon('whatsapp', 20), h('span', { text: 'Compartir por WhatsApp con la imagen' })));
      } else {
        const digitos = String(prov.whatsapp || '').replace(/\D/g, '');
        if (!digitos) lista.push(banner(`${prov.nombre} no tiene WhatsApp cargado.${prov.email ? ' Podés mandarlo por email.' : ' Cargalo en Proveedores.'}`, 'warn'));
        // En la computadora la imagen va al portapapeles: en el chat del proveedor alcanza con Ctrl+V y Enter. Si no se puede, se descarga.
        const copiable = !!(file && navigator.clipboard && navigator.clipboard.write && window.ClipboardItem);
        lista.push(h('button', { class: 'btn btn-primary btn-block btn-lg', type: 'button', disabled: !digitos, 'data-accion': 'wa', on: { click: async () => {
          let copiada = false;
          if (copiable) { try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]); copiada = true; } catch (_e) { copiada = false; } }
          if (file && !copiada) bajar(urlImg, nombreArchivo);
          window.open(`https://wa.me/${digitos}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
          toast(copiada ? 'Imagen copiada: en el chat de WhatsApp pegala con Ctrl+V y mandá con Enter.' : file ? 'Se descargó la imagen: adjuntala en el chat de WhatsApp.' : 'Se abrió WhatsApp con el mensaje.', 'info');
          await enviado();
        } } }, icon('whatsapp', 20), h('span', { text: !file ? 'Abrir WhatsApp con el mensaje' : copiable ? `Abrir el chat de ${prov.nombre} con la imagen` : 'Bajar la imagen y abrir WhatsApp' })));
        if (file) lista.push(banner(copiable
          ? 'Se abre el chat del proveedor con el saludo escrito y la imagen copiada: pegala con Ctrl+V y apretá Enter.'
          : 'En la computadora WhatsApp no recibe la imagen sola: se descarga y la adjuntás en el chat (arrastrala o clip → Fotos).', 'info'));
      }
      const urlM = urlMail(prov.email, `Pedido de Docks del Puerto · ${fecha.toLocaleDateString('es-AR')}`,
        (file ? texto.replace('Va todo en la imagen.', 'Te adjunto la imagen con el pedido.') : texto).replace(/\*/g, ''));
      if (urlM) lista.push(h('button', { class: 'btn btn-ghost btn-block', type: 'button', 'data-accion': 'mail', on: { click: async () => {
        if (file) { bajar(urlImg, nombreArchivo); toast('Adjuntá la imagen que se descargó al email.', 'info'); }
        window.location.href = urlM;
        await enviado();
      } } }, icon('mail', 20), h('span', { text: `Mandar por email a ${prov.email}` })));
      if (urlImg && file) lista.push(h('a', { class: 'btn btn-ghost btn-block', href: urlImg, download: nombreArchivo, 'data-accion': 'descargar' }, h('span', { text: 'Descargar la imagen' })));
      if (v === version) acciones.replaceChildren(...lista);
    }
    armar();
  }

  const cambiarEstado = async (os, estado) => { await Promise.all(os.map(o => actualizarOrden(o.id, { estado }))); os.forEach(o => { o.estado = estado; }); };
  const total = (os) => os.flatMap(o => o.orden_items).reduce((s, i) => s + i.cantidad_pedida * (G.precios.get(i.producto_id) || 0), 0);
  // Copia de las órdenes solo con los productos tildados (lo que se manda o se imprime).
  const incluidos = (os) => os.map(o => ({ ...o, orden_items: o.orden_items.filter(i => !fuera.has(i.id)) })).filter(o => o.orden_items.length);
  const nFuera = (os) => new Set(os.flatMap(o => o.orden_items.filter(i => fuera.has(i.id)).map(i => i.producto_id))).size;
  // Al marcar como enviado, lo destildado sale del pedido (la orden que queda vacía se cancela).
  async function marcarEnviado(os) {
    await flush();
    for (const o of os) {
      const sacar = o.orden_items.filter(i => fuera.has(i.id));
      await Promise.all(sacar.map(i => borrarItem(i.id)));
      o.orden_items = o.orden_items.filter(i => !fuera.has(i.id));
      sacar.forEach(i => fuera.delete(i.id));
    }
    guardarFuera();
    const vacias = os.filter(o => !o.orden_items.length);
    await cambiarEstado(os.filter(o => o.orden_items.length), 'enviada');
    if (vacias.length) await cambiarEstado(vacias, 'cancelada');
  }

  // ---------- impresión: orden de compra A4 horizontal, encabezado en cada hoja y páginas numeradas (compras-impresion.js) ----------
  const imprimirOrdenes = (lista) => imprimir(lista.map(({ prov, os }) => ordenProveedor(prov, os)));

  // Celda de un local en la fila de un producto: su cantidad; mientras el pedido no se envió, se corrige ahí mismo.
  // Si el mismo local lo pidió dos veces (dos encargados), va una cantidad por pedido con quién lo cargó.
  function celdaLocal(x, lid, alCambiar) {
    const pares = x.pares.filter(p => p.o.local_id === lid);
    const loc = nombreLocal(lid);
    const cel = h('div', { class: 'pp-c' + (pares.length ? '' : ' is-vacia'), 'data-local': lid }, h('span', { class: 'pp-c-n', text: loc }));
    if (!pares.length) { cel.append(h('span', { class: 'pp-c-v', text: '—' })); return cel; }
    for (const { o, it } of pares) {
      const quien = pares.length > 1 && o.cargado_por_nombre ? o.cargado_por_nombre : '';
      const ok = o.estado === 'aprobada' ? h('span', { class: 'pp-loc-ok', title: 'Aprobado', 'aria-label': 'aprobado' }, icon('check', 14)) : null;
      const q = quien ? h('small', { class: 'pp-quien-l', text: quien }) : null;
      if (!editable(o) || fuera.has(it.id)) { cel.append(h('span', { class: 'pp-loc' }, q, h('b', { class: 'num', text: fmtNum(it.cantidad_pedida, 3) }), ok)); continue; }
      const nom = loc + (quien ? ' · ' + quien : '');
      const inp = h('input', { class: 'input input-sm num pp-loc-inp', type: 'text', inputmode: 'decimal', value: fmtNum(it.cantidad_pedida, 3), 'aria-label': `Cantidad de ${nombreProd(it)} para ${nom}`,
        on: { focus: (ev) => ev.target.select(), change: (ev) => {
          const n = parseNum(ev.target.value);
          if (n === null || n < 0) { ev.target.value = fmtNum(it.cantidad_pedida, 3); return toast('Poné una cantidad válida.', 'error'); }
          if (n === 0 && !confirm(`¿Sacar ${nombreProd(it)} del pedido de ${nom}?`)) { ev.target.value = fmtNum(it.cantidad_pedida, 3); return; }
          x.cant += n - Number(it.cantidad_pedida);
          cambiarQty(o, it, n);
          if (n > 0) alCambiar();
        } } });
      cel.append(h('label', { class: 'pp-loc is-edit' }, q, inp, ok));
    }
    return cel;
  }
  // "Facturar a SUMA ACTIVA S.A.: Umo Grill, Brooklyn · SPMAR S.A.: Shopping"
  const facturasDe = (os) => [...groupBy(os, o => razonLocal(o.local_id) || '')].filter(([r]) => r)
    .map(([r, l]) => `${r}: ${[...new Set(l.map(o => nombreLocal(o.local_id)))].sort(porTexto).join(', ')}`).sort(porTexto).join(' · ');

  // Una sección por proveedor: encabezado (nombre, productos, locales, estado), avisos cortos y una tabla de productos
  // con una columna por local (en el celular, una tarjeta por producto con el total grande y los locales en una línea).
  function tarjeta(provId, os) {
    const sinProv = provId === SIN;
    const prov = sinProv ? null : G.provs.get(provId);
    const nombre = sinProv ? 'Sin proveedor' : (prov ? prov.nombre : 'Proveedor');
    const tot = total(os.map(o => ({ ...o, orden_items: o.orden_items.filter(i => !fuera.has(i.id)) })));
    const min = prov && prov.pedido_minimo ? Number(prov.pedido_minimo) : 0;
    const locs = localesDe(os);
    const estilo = `--nloc: ${locs.length}`;

    // productos sumados entre locales (cada local tiene su ficha: se juntan por código del proveedor o por nombre y
    // unidad, como en "Todo junto"); cada uno recuerda sus ítems para poder moverlos o destildarlos juntos
    const m = new Map();
    for (const o of os) for (const it of o.orden_items) {
      const k = (codProv(it) || norm(nombreProd(it))) + '|' + norm(unidad(it) || '');
      const x = m.get(k) || { producto_id: it.producto_id, cant: 0, pares: [] };
      x.cant += Number(it.cantidad_pedida); x.pares.push({ o, it });
      m.set(k, x);
    }
    const prods = [...m.values()].sort((a, b) => porTexto(nombreProd(a), nombreProd(b)));
    const sugs = sinProv ? prods.map(x => ({ x, s: sugerir(x.producto_id) })).filter(y => y.s) : [];

    const estaFuera = (x) => x.pares.every(p => fuera.has(p.it.id));
    const filas = prods.map(x => {
      const sug = sinProv ? sugerir(x.producto_id) : null;
      const off = !sinProv && estaFuera(x);
      const tot = h('b', { class: 'pp-tot', text: fmtNum(x.cant, 3) });
      const chk = sinProv ? null : h('input', { type: 'checkbox', class: 'pp-chk', checked: !off, 'aria-label': `Pedir ${nombreProd(x)}`, on: { change: (e) => {
        cambiarFuera(x.pares.map(p => p.it.id), !e.target.checked);
        pintar();
      } } });
      // Pasar a otro proveedor: en el celular queda detrás de "Otro proveedor" para no amontonar la fila.
      const otro = sinProv ? null : h('button', { class: 'pp-otro', type: 'button', 'aria-expanded': 'false', text: 'Otro proveedor', on: { click: (e) => {
        const b = e.currentTarget; const abierta = b.closest('.pp-fila').classList.toggle('ver-prov'); b.setAttribute('aria-expanded', String(abierta));
      } } });
      return h('div', { class: 'pp-fila' + (chk ? ' con-chk' : '') + (off ? ' is-fuera' : ''), style: estilo, 'data-prod': x.producto_id },
        chk ? h('label', { class: 'pp-sel', title: off ? 'No se pide' : 'Se pide' }, chk) : null,
        h('div', { class: 'pp-prod' }, h('b', { text: nombreProd(x) }), codProv(x) ? h('small', { class: 'pp-cod', text: 'Cód. ' + codProv(x) }) : null, otro),
        h('div', { class: 'pp-locs' }, locs.map(lid => celdaLocal(x, lid, () => { tot.textContent = fmtNum(x.cant, 3); }))),
        h('div', { class: 'pp-cant num' }, tot, h('span', { class: 'pp-u', text: unidad(x) || '' })),
        h('div', { class: 'pp-prov' + (sinProv ? ' is-sin' : '') },
          selectorProv(sinProv ? null : provId, (v, sel) => moverYAvisar(x.pares, v, sel), sinProv ? `Proveedor de ${nombreProd(x)}` : `Pasar ${nombreProd(x)} a otro proveedor`),
          botonSugerido(sug, (v, b) => moverYAvisar(x.pares, v, b))));
    });

    const btnSugeridos = sugs.length ? h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'sugeridos', on: { click: async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try { for (const [pid, ys] of groupBy(sugs, y => y.s.id)) await mover(ys.flatMap(y => y.x.pares), pid); toast(`${sugs.length} ${sugs.length === 1 ? 'producto asignado' : 'productos asignados'} al proveedor sugerido`, 'ok'); }
      catch (x) { toast(mensajeError(x), 'error'); }
      pintar();
    } } }, h('span', { text: `Usar los sugeridos (${sugs.length})` })) : null;
    // Sumar algo que un local no pidió: primero los locales que ya están en esta tarjeta, después el resto.
    const otrosLocales = G.locales.filter(l => l.activo !== false && !locs.includes(l.id)).map(l => l.id).sort((a, b) => porTexto(nombreLocal(a), nombreLocal(b)));
    const btnAgregar = !sinProv && os.some(editable) ? h('button', { class: 'btn btn-ghost', type: 'button', 'data-accion': 'agregar', on: { click: () => hojaAgregar({ base: os, locales: [...locs, ...otrosLocales], provId, estado: 'aprobada', alListo: pintar }) } },
      icon('mas', 18), h('span', { text: 'Agregar producto' })) : null;
    const quedan = incluidos(os);
    const sacados = nFuera(os);
    // Acá solo llega lo aprobado (paso 1): se manda o se imprime si queda algo tildado.
    const listo = quedan.length > 0;
    const btnWA = !sinProv ? h('button', { class: 'btn btn-primary', type: 'button', 'data-accion': 'enviar', disabled: !listo, on: { click: async () => {
      try { await flush(); } catch (x) { return toast(mensajeError(x), 'error'); }
      abrirEnvio(prov || { nombre }, incluidos(os), async () => { await marcarEnviado(os); toast(`${nombre}: marcado como enviado`, 'ok'); nav.refrescar(); pintar(); }, sacados);
    } } }, icon(prov && !prov.whatsapp && prov.email ? 'mail' : 'whatsapp', 18), h('span', { text: prov && !prov.whatsapp && prov.email ? 'Enviar por email' : 'Enviar por WhatsApp' })) : null;
    const btnPrint = !sinProv ? h('button', { class: 'btn btn-ghost', type: 'button', 'data-accion': 'imprimir', disabled: !listo, on: { click: async () => {
      try { await flush(); } catch (x) { return toast(mensajeError(x), 'error'); }
      imprimirOrdenes([{ prov: prov || { nombre }, os: incluidos(os) }]);
      if (!confirm(`¿Marcar el pedido a ${nombre} como enviado?${sacados ? `\n${sacados} ${sacados === 1 ? 'producto destildado sale' : 'productos destildados salen'} del pedido.` : ''}`)) return;
      try { await marcarEnviado(os); toast(`${nombre}: marcado como enviado`, 'ok'); nav.refrescar(); } catch (x) { toast(mensajeError(x), 'error'); }
      pintar();
    } } }, icon('imprimir', 18), h('span', { text: 'Imprimir' })) : null;

    const nProd = sacados ? `${prods.filter(x => !estaFuera(x)).length} de ${prods.length}` : String(prods.length);
    const quien = quienesPidieron(os);
    const avisos = [
      min && tot < min ? h('p', { class: 'gp-nota gp-warn', text: `Pedido mínimo ${fmtMoney(min)}: faltan ${fmtMoney(min - tot)}.` }) : null,
      sacados ? h('p', { class: 'gp-nota gp-info', text: `${sacados} ${sacados === 1 ? 'producto destildado: no se manda ni se imprime' : 'productos destildados: no se mandan ni se imprimen'}. Al marcarlo como enviado sale del pedido.` }) : null,
      sinProv ? h('p', { class: 'gp-nota gp-warn', text: sugs.length ? 'Elegí el proveedor de cada producto o usá los sugeridos.' : 'Elegí el proveedor de cada producto.' }) : null,
      prov && !prov.whatsapp ? h('p', { class: 'gp-nota ' + (prov.email ? 'gp-info' : 'gp-warn'), text: prov.email ? `Sin WhatsApp: se manda por email a ${prov.email}.` : 'Sin WhatsApp ni email cargado: cargalo en Catálogo → Proveedores.' }) : null
    ].filter(Boolean);
    return h('section', { class: 'grupo-prov pp' + (sinProv ? ' sin-prov' : ''), 'data-prov': nombre },
      h('header', { class: 'pp-head' },
        h('div', { class: 'pp-tit' }, h('h2', { class: 'gp-t', text: nombre }),
          h('p', { class: 'pp-sub', text: `${nProd} ${prods.length === 1 ? 'producto' : 'productos'} · ${locs.length} ${locs.length === 1 ? 'local' : 'locales'}` }),
          prov && prov.dias_entrega ? h('p', { class: 'pp-entrega', text: 'Entrega: ' + prov.dias_entrega }) : null),
        h('div', { class: 'pp-meta' },
          h('span', { class: claseEstado(estadoDeVarias(os)), 'data-estado': estadoDeVarias(os), text: textoEstado(estadoDeVarias(os)) }),
          tot ? h('span', { class: 'gp-c', text: `≈ ${fmtMoney(tot)}` }) : null)),
      (quien || (!sinProv && facturasDe(os))) ? h('div', { class: 'pp-datos' },
        quien ? h('p', { class: 'pp-quien', text: 'Pidieron ' + quien }) : null,
        !sinProv && facturasDe(os) ? h('p', { class: 'pp-facturar', text: 'Facturar a ' + facturasDe(os) }) : null) : null,
      avisos.length ? h('div', { class: 'pp-avisos' }, avisos) : null,
      h('div', { class: 'pp-tabla' },
        h('div', { class: 'pp-fila pp-h' + (sinProv ? '' : ' con-chk'), style: estilo, 'aria-hidden': 'true' }, sinProv ? null : h('span', { text: 'Pedir' }), h('span', { text: 'Producto' }),
          h('div', { class: 'pp-locs' }, locs.map(lid => h('span', { class: 'pp-c', text: nombreLocal(lid) }))), h('span', { class: 'pp-h-tot', text: 'Total' }), h('span', { text: sinProv ? 'Proveedor' : 'Pasar a otro proveedor' })),
        filas),
      h('div', { class: 'acciones pp-acciones' }, btnSugeridos, btnAgregar, btnPrint, btnWA));
  }
  // Fila de proveedores arriba (Pase de cocina): un toque baja a su tarjeta.
  const chipsProv = (provs, g) => h('nav', { class: 'pp-chips', 'aria-label': 'Proveedores' }, provs.map(p => {
    const nom = nombreProv(p);
    const n = new Set(g.get(p).flatMap(o => o.orden_items.map(i => i.producto_id))).size;
    return h('button', { class: 'pp-chip', type: 'button', 'data-ir-prov': nom, on: { click: () => {
      const el = [...document.querySelectorAll('.grupo-prov.pp[data-prov]')].find(x => x.getAttribute('data-prov') === nom);
      if (el) { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); document.querySelectorAll('.grupo-prov.pp.is-ver').forEach(x => x.classList.remove('is-ver')); el.classList.add('is-ver'); }
    } } }, h('span', { text: nom }), h('b', { class: 'num', text: String(n) }));
  }));

  function vistaProveedor() {
    const g = groupBy(aprobadas(), o => o.proveedor_id);
    const provs = [...g.keys()].sort((a, b) => porTexto(nombreProv(a), nombreProv(b)));
    const chkRecordar = h('input', { type: 'checkbox', checked: recordar, on: { change: (e) => { recordar = e.target.checked; lsSet('g:ped:recordar', recordar); } } });
    return [
      provs.length > 1 ? chipsProv(provs, g) : null,
      provs.length ? h('div', { class: 'pp-barra' },
        h('label', { class: 'check pp-recordar' }, chkRecordar, h('span', { text: 'Al cambiar el proveedor de un producto, guardarlo para los próximos pedidos' })),
        provs.length > 1 ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-accion': 'imprimir-todos', on: { click: async () => {
          try { await flush(); } catch (x) { return toast(mensajeError(x), 'error'); }
          const lista = provs.map(p => ({ prov: G.provs.get(p) || { nombre: nombreProv(p) }, os: incluidos(g.get(p)) })).filter(x => x.os.length);
          if (!lista.length) return toast('No hay productos tildados para imprimir.', 'error');
          imprimirOrdenes(lista);
        } } }, icon('imprimir', 18), h('span', { text: 'Imprimir todos (uno por hoja)' })) : null) : null,
      ...(provs.length ? provs.map(p => tarjeta(p, g.get(p))) : [vacio('Nada para enviar: aprobá en el paso 1', 'Lo que apruebes de cada local aparece acá, sumado por proveedor.'), h('a', { class: 'btn btn-ghost pp-ir-aprobar', href: '#/pedidos', text: 'Ir al paso 1 · Aprobar' })])
    ];
  }

  // ---------- pantalla ----------
  const titulo = 'Compras';
  const nav = navCompras(vista === 'locales' ? 'pedidos' : 'compras');
  const cabeza = () => vista === 'proveedor'
    ? h('header', { class: 'vista-head' }, h('h1', { class: 'titulo', text: titulo }), h('p', { class: 'sub', text: 'Paso 2 de 3: mandá lo aprobado a cada proveedor' }))
    : h('header', { class: 'vista-head ap-cabeza' },
      h('div', {}, h('h1', { class: 'titulo', text: titulo }), h('p', { class: 'sub', text: 'Paso 1 de 3: revisá lo que pidió cada local' })),
      h('a', { class: 'ap-cargar', href: '#/cargar', 'data-accion': 'cargar' }, icon('mas', 16), h('span', { text: 'Cargar pedido para un local' })));

  function pintar() {
    if (!ctx.alive()) return;
    if (vista === 'proveedor') {
      mount(root, cabeza(), nav, ...vistaProveedor());
      // Por producto → "Ver por proveedor": se abre en el proveedor elegido.
      let ver = null; try { ver = sessionStorage.getItem('stock:ver-prov'); } catch (_e) { /* nada */ }
      const el = ver && [...root.querySelectorAll('[data-prov]')].find(x => x.getAttribute('data-prov') === ver);
      if (el) { try { sessionStorage.removeItem('stock:ver-prov'); } catch (_e) { /* nada */ } requestAnimationFrame(() => el.scrollIntoView({ block: 'start' })); el.classList.add('is-ver'); }
      return;
    }
    mount(root, cabeza(), nav, ...vistaAprobar());
    // Decidir → Aprobar: el ticket del local queda abierto y resaltado (se aprueba acá, no con un toque).
    let ver = null; try { ver = sessionStorage.getItem(CLAVE_VER_LOCAL); } catch (_e) { /* nada */ }
    const el = ver && root.querySelector(`.ap-local[data-local="${ver}"]`);
    if (el) { try { sessionStorage.removeItem(CLAVE_VER_LOCAL); } catch (_e) { /* nada */ } requestAnimationFrame(() => el.scrollIntoView({ block: 'start' })); el.classList.add('is-ver'); }
  }

  mount(root, cabeza(), nav, esqueleto(3));
  const finAncho = vistaAncha();
  await cargarG(['prods', 'provs', 'locales', 'precios'], () => {});
  // Lo vivo más lo enviado desde el lunes de la semana pasada (para "No pidieron esta semana").
  const desde = sumarDias(hoyISO(), -14);
  await swr('g:ord:tabla', async () => {
    const [vs, hist] = await Promise.all([ordenesPorEstado(VIVAS), ordenesHistorial(desde)]);
    return [...vs, ...hist];
  }, async (d, deCache) => {
    if (pend.size) return;
    ordenes = d.map(o => ({ ...o, orden_items: o.orden_items || [] }));
    if (deCache) fuera = new Set([...lsGet('g:ped:fuera', []), ...ordenes.flatMap(o => o.orden_items.filter(i => i.excluido).map(i => i.id))]);
    else await leerFuera();
    pintar();
  });
  return () => { flush().catch(() => {}); finAncho(); };
}
