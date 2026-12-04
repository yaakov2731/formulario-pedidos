// Aviso de mensajes nuevos (se arranca una vez desde main.js al entrar).
// Encargado: si gerencia le escribió algo que el local todavía no leyó, salta una ventana encima de todo que no se cierra
// sola: hay que tocar "Leído" (queda con el nombre de quien lo leyó). Al aparecer se marca "entregado" (✓✓ gris).
// Gerencia: punto en Más y en la fila Mensajes, y un aviso "Ver" cuando entra algo nuevo de un local.
// Revisa al entrar, al volver a la app y cada 90 s mientras está abierta.
import { h, lsGet, lsSet } from './util.js';
import { cargarMensajes, marcarMensajes, mensajeError } from './api.js';
import { icon, toast } from './ui.js';
import { tildes, cuando, hora } from './mensajes.js';
import { pendientesDe, sinLeerGerencia } from './mensajes-estado.js';

let activo = false, abierto = false, ultimoN = null, enCurso = false;

export function arrancarAvisos(getCtx) {
  if (activo) { revisar(getCtx()); return; }
  activo = true;
  const ir = () => revisar(getCtx());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ir(); });
  document.addEventListener('stock:mensajes-leidos', ir);
  window.addEventListener('hashchange', () => setTimeout(ir, 400));
  // Cada 90 s mira si hay algo nuevo (solo lee; no manda nada).
  const otraVez = () => setTimeout(() => { if (document.visibilityState === 'visible') ir(); otraVez(); }, 90000);
  otraVez();
  ir();
}

const enMensajes = () => /^#\/mensajes(\/|$)/.test(location.hash || '');
function marcar(n) {
  if (n) document.documentElement.dataset.msjNuevos = String(n); else delete document.documentElement.dataset.msjNuevos;
}

async function revisar(ctx) {
  if (!ctx || abierto || enCurso || !['gerencia', 'encargado'].includes(ctx.rol)) return;
  enCurso = true;
  let msjs;
  try { msjs = await cargarMensajes(); } catch (_e) { enCurso = false; return; } // sin SQL 0035 o sin señal: no molesta
  enCurso = false;
  if (ctx.rol === 'gerencia') {
    const n = sinLeerGerencia(msjs).length;
    marcar(n);
    if (ultimoN !== null && n > ultimoN && !enMensajes()) {
      toast(n === 1 ? 'Te escribieron de un local' : `Tenés ${n} mensajes sin leer de los locales`, 'info', { accion: 'Ver', onAccion: () => { location.hash = '#/mensajes'; } });
    }
    ultimoN = n;
    return;
  }
  const pend = pendientesDe(msjs, ctx.perfil.local_id).sort((a, b) => String(a.creado_en).localeCompare(b.creado_en));
  marcar(pend.length);
  if (!pend.length || enMensajes()) return;
  const nuevos = pend.filter(m => !(m.mensaje_lecturas || []).some(l => l.local_id === ctx.perfil.local_id)).map(m => m.id);
  marcarMensajes(nuevos, 'entregado').catch(() => {});
  mostrar(pend, ctx);
}

// Ventana de mensajes: uno por vez, "1 de 3". Sin cruz ni Escape: se sale tocando Leído.
function mostrar(pend, ctx) {
  abierto = true;
  let i = 0, fallo = false;
  const dlg = h('dialog', { class: 'msj-pop', 'aria-label': 'Mensaje de gerencia' });
  dlg.addEventListener('cancel', (e) => { if (!fallo) e.preventDefault(); });
  const cuerpo = h('div', { class: 'msj-pop-in' });
  dlg.append(cuerpo);
  document.body.append(dlg);
  const cerrar = () => { abierto = false; if (dlg.open) dlg.close(); dlg.remove(); marcar(pend.length - i); };

  function pintar() {
    const m = pend[i];
    const guardado = lsGet('nombre') || ctx.nombreGuardado || '';
    const inNombre = guardado ? null : h('input', { class: 'input msj-pop-nombre', maxlength: '40', placeholder: 'Tu nombre', 'aria-label': 'Tu nombre', autocomplete: 'name' });
    const tl = tildes('leido'); tl.removeAttribute('role'); tl.removeAttribute('aria-label'); tl.setAttribute('aria-hidden', 'true');
    const leido = h('button', { class: 'btn btn-primary msj-pop-ok', type: 'button' }, tl, h('span', { text: pend.length - i > 1 ? 'Leído · ver el siguiente' : 'Leído' }));
    const responder = h('button', { class: 'btn btn-ghost msj-pop-resp', type: 'button', text: 'Leído y responder' });
    const err = h('p', { class: 'msj-pop-err', role: 'alert' });
    const ahora = h('button', { class: 'msj-pop-luego', type: 'button', text: 'Cerrar por ahora', hidden: !fallo, on: { click: cerrar } });
    cuerpo.replaceChildren(
      h('header', { class: 'msj-pop-head' },
        h('span', { class: 'msj-pop-ic' }, icon('chat', 22)),
        h('span', { class: 'msj-pop-t' }, h('b', { text: 'Mensaje de gerencia' }), h('small', { text: m.local_id ? 'Para tu local' : 'Para todos los locales' })),
        pend.length > 1 ? h('span', { class: 'msj-pop-n num', text: `${i + 1} de ${pend.length}` }) : null),
      h('div', { class: 'msj-pop-burbuja' },
        h('span', { class: 'msj-b-quien', text: m.autor_nombre || 'Gerencia' }),
        h('p', { class: 'msj-pop-x', text: m.texto }),
        h('span', { class: 'msj-b-pie' }, h('span', { class: 'msj-b-h num', text: `${cuando(m.creado_en)} ${hora(m.creado_en)}` }))),
      h('p', { class: 'msj-pop-firma' }, guardado ? [h('span', { text: 'Queda leído por ' }), h('b', { text: guardado })] : h('span', { text: '¿Quién lo lee?' })),
      ...[inNombre, err, leido, responder, ahora].filter(Boolean));
    const confirmar = async (y) => {
      const quien = inNombre ? inNombre.value.trim() : guardado;
      if (!quien) { err.textContent = 'Escribí tu nombre.'; inNombre.focus(); return; }
      leido.disabled = responder.disabled = true; err.textContent = '';
      try {
        await marcarMensajes([m.id], 'leido', quien);
        if (inNombre) lsSet('nombre', quien);
        i++;
        if (y) { cerrar(); location.hash = '#/mensajes'; return; }
        if (i >= pend.length) { cerrar(); toast('Listo, gerencia ya ve que lo leíste.', 'ok'); return; }
        pintar();
      } catch (e) {
        fallo = true; err.textContent = 'No se pudo marcar: ' + mensajeError(e) + ' Probá de nuevo.';
        ahora.hidden = false; leido.disabled = responder.disabled = false;
      }
    };
    leido.addEventListener('click', () => confirmar(false));
    responder.addEventListener('click', () => confirmar(true));
  }
  pintar();
  dlg.showModal();
}
