// Más: lista tipo Ajustes con lo que no está en la barra de abajo (encargado: la hoja, Mensajes y Facturas). Gerencia usa
// la misma lista para sus índices Plata (#/plata) y Locales (#/red). Abajo, con quién se entró y Cerrar sesión (en Plata
// no: ahí solo plata). Las filas vienen de main.js (ctx.mas).
import { mount, h } from './util.js';
import { icon, listaGrupo, filaLista, tituloGrande } from './ui.js';

const TITULOS = { plata: 'Plata', red: 'Locales' };

export function render(root, ctx, id) {
  const titulo = TITULOS[id] || 'Más';
  const conSalir = id !== 'plata';
  const filas = (ctx.mas || []).map(it => filaLista({ texto: it.label, sub: it.sub, icono: it.icono, href: '#/' + it.id, chevron: true, clase: 'mas-link', attrs: { 'data-nav': it.id } }));
  mount(root,
    tituloGrande(titulo),
    filas.length ? listaGrupo(null, filas) : null,
    conSalir ? listaGrupo(null, [filaLista({ texto: 'Entraste como', valor: ctx.quien, clase: 'mas-quien-fila' })]) : null,
    conSalir ? h('button', { class: 'btn btn-ghost mas-salir', type: 'button', on: { click: () => ctx.salir() } }, icon('salir', 20), h('span', { text: 'Cerrar sesión' })) : null);
}
