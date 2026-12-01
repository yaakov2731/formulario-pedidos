// Gerencia · Compras → 2 Enviar → Por producto: lo aprobado que todavía no se mandó (lo mismo que "Por proveedor"),
// sumado por producto: una fila por producto con la cantidad de cada local y el total, agrupada por proveedor. Es la hoja
// de armado del depósito; se imprime en A4 horizontal (compras-impresion.js).
// Solo lee: aprobar se hace en el paso 1; corregir y mandar, en "Por proveedor". Sin precios.
import { mount, h, fmtNum, groupBy, porTexto, lsGet } from './util.js';
import { swr, ordenesPorEstado, mensajeError } from './api.js';
import { G, cargarG, nombreLocal } from './datos.js';
import { esqueleto, vacio, banner, icon, toast, navCompras } from './ui.js';
import { estadoDeVarias, textoEstado, claseEstado } from './compras-estado.js';
import { vistaAncha } from './g-hay.js';
import { SIN, consolidar, localesDe, nombreProv, rangoFechas, hojaArmado, imprimir } from './compras-impresion.js';

const APROBADAS = ['aprobada'];

export async function render(root, ctx) {
  let ordenes = [];
  let error = null;
  const ANCHO = typeof matchMedia === 'function' ? matchMedia('(min-width: 820px)') : null;
  const nav = navCompras('por-producto');
  const cab = h('header', { class: 'vista-head' }, h('h1', { class: 'titulo', text: 'Compras' }), h('p', { class: 'sub', text: 'Paso 2 de 3: lo aprobado, sumado por producto' }));

  // Lo destildado en "Por proveedor" no se manda ni se arma (orden_items.excluido o, sin esa columna, este dispositivo).
  const fueraLocal = () => new Set(lsGet('g:ped:fuera', []));
  const delFiltro = () => ordenes.filter(o => o.estado === 'aprobada' && o.proveedor_id && o.orden_items.length);

  function grupos(os) {
    const fl = fueraLocal();
    const fuera = (it) => it.excluido || fl.has(it.id);
    return [...groupBy(os, o => o.proveedor_id || SIN)]
      .map(([pid, l]) => ({ pid, nombre: nombreProv(pid), os: l, filas: consolidar(l, fuera) }))
      .filter(g => g.filas.length)
      .sort((a, b) => (a.pid === SIN) - (b.pid === SIN) || porTexto(a.nombre, b.nombre));
  }

  const verEnProveedor = (nombre) => h('a', { class: 'ppr-ir', href: '#/compras', 'data-accion': 'ver-prov', on: { click: () => { try { sessionStorage.setItem('stock:ver-prov', nombre); } catch (_e) { /* nada */ } } } },
    h('span', { text: 'Ver por proveedor' }), icon('flecha', 14));
  const estadoDe = (os) => { const k = estadoDeVarias(os); return h('span', { class: claseEstado(k), 'data-estado': k, text: textoEstado(k) }); };
  const cuenta = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  // PC: una tabla con encabezado fijo; un bloque por proveedor.
  function tabla(gs, locs) {
    const ncol = 3 + locs.length;
    return h('div', { class: 'ppr-scroll' }, h('table', { class: 'ppr-tabla' },
      h('thead', {}, h('tr', {}, h('th', { class: 'ppr-c-prod', scope: 'col', text: 'Producto' }), h('th', { scope: 'col', text: 'Unidad' }),
        locs.map(l => h('th', { class: 'num', scope: 'col', text: nombreLocal(l) })), h('th', { class: 'num ppr-c-tot', scope: 'col', text: 'Total' }))),
      gs.map(g => h('tbody', { 'data-prov': g.nombre },
        h('tr', { class: 'ppr-g' }, h('th', { colspan: String(ncol), scope: 'rowgroup' },
          h('div', { class: 'ppr-g-in' }, h('b', { class: 'ppr-g-t', text: g.nombre }), h('span', { class: 'ppr-g-n', text: cuenta(g.filas.length, 'producto', 'productos') }), estadoDe(g.os),
            g.pid !== SIN ? verEnProveedor(g.nombre) : null))),
        g.filas.map(x => h('tr', { class: 'ppr-f', 'data-prod': x.producto_id, 'data-total': String(x.total) },
          h('td', { class: 'ppr-c-prod' }, h('b', { text: x.nombre }), x.cod ? h('small', { class: 'ppr-cod', text: 'Cód. ' + x.cod }) : null),
          h('td', { class: 'ppr-u', text: x.unidad || '' }),
          locs.map(l => { const v = x.porLocal.get(l); return h('td', { class: 'num' + (v ? '' : ' ppr-cero'), 'data-local': l, text: v ? fmtNum(v, 3) : '—' }); }),
          h('td', { class: 'num ppr-c-tot', text: fmtNum(x.total, 3) })))))));
  }

  // Celular: por proveedor, una fila por producto con el total grande y el desglose por local en una línea.
  function lista(gs) {
    return gs.map(g => h('section', { class: 'ppr-grupo', 'data-prov': g.nombre },
      h('header', { class: 'ppr-g-head' },
        h('div', {}, h('h2', { class: 'ppr-g-t', text: g.nombre }), h('p', { class: 'ppr-g-n', text: cuenta(g.filas.length, 'producto', 'productos') + ' · ' + cuenta(localesDe(g.os).length, 'local', 'locales') })),
        estadoDe(g.os)),
      h('ul', { class: 'ppr-lista' }, g.filas.map(x => h('li', { class: 'ppr-f', 'data-prod': x.producto_id, 'data-total': String(x.total) },
        h('div', { class: 'ppr-f-t' }, h('b', { text: x.nombre }),
          h('span', { class: 'ppr-desglose', text: [...x.porLocal].sort((a, b) => porTexto(nombreLocal(a[0]), nombreLocal(b[0]))).map(([l, v]) => `${nombreLocal(l)} ${fmtNum(v, 3)}`).join(' · ') })),
        h('div', { class: 'ppr-f-tot num' }, h('b', { text: fmtNum(x.total, 3) }), h('span', { text: x.unidad || '' }))))),
      g.pid !== SIN ? verEnProveedor(g.nombre) : null));
  }

  function pintar() {
    if (!ctx.alive()) return;
    const os = delFiltro();
    const gs = grupos(os);
    const conProductos = gs.flatMap(g => g.os);
    const locs = localesDe(conProductos);
    const nProd = gs.reduce((s, g) => s + g.filas.length, 0);
    const btnPrint = h('button', { class: 'btn btn-ghost', type: 'button', 'data-accion': 'imprimir-armado', disabled: !nProd, on: { click: () => {
      if (!nProd) return toast('No hay productos para imprimir.', 'error');
      imprimir([hojaArmado({ grupos: gs, os: conProductos, estadoTxt: 'Pedidos aprobados' })]);
    } } }, icon('imprimir', 18), h('span', { text: 'Imprimir hoja de armado' }));
    const resumen = nProd ? h('p', { class: 'ppr-resumen' },
      h('b', { text: cuenta(nProd, 'producto', 'productos') }), h('span', { text: ` · ${cuenta(locs.length, 'local', 'locales')} · ${cuenta(gs.length, 'proveedor', 'proveedores')}` }),
      rangoFechas(conProductos) ? h('span', { text: ' · pedidos del ' + rangoFechas(conProductos) }) : null) : null;
    mount(root, cab, nav,
      error ? banner('No se pudieron actualizar los pedidos: ' + error, 'warn') : null,
      h('div', { class: 'ppr-barra' }, h('span'), btnPrint),
      resumen,
      nProd ? (ANCHO && ANCHO.matches ? tabla(gs, locs) : lista(gs))
        : vacio('Nada para armar: aprobá en el paso 1', 'Lo aprobado de cada local aparece acá, sumado por producto.'));
  }

  mount(root, cab, nav, esqueleto(4));
  const finAncho = vistaAncha();
  const alCambiarAncho = () => pintar();
  if (ANCHO) ANCHO.addEventListener('change', alCambiarAncho);
  try {
    await cargarG(['prods', 'provs', 'locales'], () => {});
    await swr('g:ord:aprobadas', () => ordenesPorEstado(APROBADAS), (d, _cache, err) => {
      ordenes = (d || []).map(o => ({ ...o, orden_items: o.orden_items || [] }));
      error = err ? mensajeError(err) : null;
      pintar();
    });
  } catch (e) { error = mensajeError(e); pintar(); }
  return () => { finAncho(); if (ANCHO) ANCHO.removeEventListener('change', alCambiarAncho); };
}
