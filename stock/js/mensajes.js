// Mensajes (reemplaza a Notas): chat estilo WhatsApp entre gerencia y cada local, con tildes.
//   ✓  enviado · ✓✓ gris entregado (el local abrió la app y le apareció el aviso) · ✓✓ azul leído (tocó "Leído").
// Gerencia: lista de chats (A todos los locales + un chat por local con encargado) y, adentro, el chat. Tocar un mensaje
// propio muestra quién lo leyó y a qué hora (en "A todos", local por local). Encargado: un solo chat con gerencia.
// El aviso que salta al abrir la app (que no se puede saltear) está en mensajes-aviso.js. No muestra plata.
import { h, mount, lsGet, lsSet } from './util.js';
import { cargarMensajes, mandarMensaje, borrarMensaje, marcarMensajes, localesConEncargado, cargarLocales, mensajeError, sinMensajesSQL } from './api.js';
import { icon, toast, hoja, vacio, esqueleto } from './ui.js';
import { estadoDe, pendientesDe, sinLeerGerencia } from './mensajes-estado.js';

const TODOS = 'todos';
export const iniciales = (n) => String(n || '').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase() || '?';
export const hora = (iso) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
const mismoDia = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export function cuando(iso, { corto = false } = {}) {
  const d = new Date(iso), hoy = new Date(), ayer = new Date(hoy); ayer.setDate(hoy.getDate() - 1);
  if (mismoDia(d, hoy)) return corto ? hora(iso) : 'Hoy';
  if (mismoDia(d, ayer)) return 'Ayer';
  return d.toLocaleDateString('es-AR', { weekday: corto ? undefined : 'long', day: 'numeric', month: corto ? 'numeric' : 'long' });
}
const cuandoHora = (iso) => `${cuando(iso)} ${hora(iso)}`.replace(/^Hoy /, 'hoy ').replace(/^Ayer /, 'ayer ');

// Tildes: un SVG con uno o dos tildes. estado: enviado | entregado | leido.
const RUTA_TILDE = { 1: 'M2 8.5l3.2 3.2L13 4', 2: 'M1 8.5l3.2 3.2L12 4M7.2 11.2l.5.5L15.5 4' };
export function tildes(estado) {
  const dos = estado !== 'enviado';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 17 16'); svg.setAttribute('width', '17'); svg.setAttribute('height', '16'); svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', RUTA_TILDE[dos ? 2 : 1]); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.7'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  const txt = { enviado: 'Enviado', entregado: 'Entregado', leido: 'Leído' }[estado];
  return h('span', { class: 'tilde tilde-' + estado, title: txt, role: 'img', 'aria-label': txt, 'data-tilde': estado }, svg);
}

export { estadoDe, pendientesDe, sinLeerGerencia } from './mensajes-estado.js';

export async function render(root, ctx) {
  const ger = ctx.rol === 'gerencia';
  const miLocal = ger ? null : ctx.perfil.local_id;
  let msjs = null, locales = [], destinos = [], error = null, enviando = false;
  const firma = () => (ger ? (ctx.perfil.nombre || 'Gerencia') : (lsGet('nombre') || ctx.nombreGuardado || ''));
  const chatDeHash = () => { const p = (location.hash || '').split('/'); return p[1] === 'mensajes' ? (p[2] || null) : null; };
  let abierto = ger ? chatDeHash() : 'gerencia';
  const nombreLocal = (id) => (id === TODOS || !id ? 'Todos los locales' : ((locales.find(l => l.id === id) || {}).nombre || (id === miLocal ? ctx.perfil.nombre : 'Local')));

  const $cuerpo = h('div', { class: 'msj' }, esqueleto(5));
  mount(root, $cuerpo);

  // ---- qué mensajes van en cada chat ----
  const delChat = (id) => (msjs || []).filter(m => (ger
    ? (id === TODOS ? m.local_id === null : (m.local_id === id || (m.local_id === null && destinos.includes(id))))
    : true)).slice().sort((a, b) => String(a.creado_en).localeCompare(b.creado_en));

  // ---- lista de chats (gerencia) ----
  function lista() {
    const chats = [TODOS, ...locales.filter(l => destinos.includes(l.id)).map(l => l.id)];
    const filas = chats.map(id => {
      const ms = delChat(id);
      const ult = ms[ms.length - 1];
      const nuevos = id === TODOS ? 0 : ms.filter(m => m.autor_rol === 'encargado' && !m.leido_en).length;
      const prev = ult ? [ult.autor_rol === 'gerencia' ? tildes(estadoDe(ult, destinos)) : null,
        h('span', { class: 'msj-prev-t', text: (ult.autor_rol === 'gerencia' && ult.local_id === null && id !== TODOS ? 'A todos: ' : (ult.autor_rol === 'encargado' ? (ult.autor_nombre || 'Local') + ': ' : '')) + ult.texto })]
        : [h('span', { class: 'msj-prev-t is-vacio', text: id === TODOS ? 'Un mensaje para todos los locales a la vez' : 'Sin mensajes todavía' })];
      return h('a', { class: 'msj-chat' + (nuevos ? ' is-nuevo' : ''), href: '#/mensajes/' + id, 'data-chat': id },
        h('span', { class: 'msj-av' + (id === TODOS ? ' is-todos' : '') }, id === TODOS ? icon('equipo', 22) : iniciales(nombreLocal(id))),
        h('span', { class: 'msj-chat-tx' },
          h('span', { class: 'msj-chat-l1' }, h('b', { class: 'msj-chat-n', text: nombreLocal(id) }), ult ? h('span', { class: 'msj-chat-h num', text: cuando(ult.creado_en, { corto: true }) }) : null),
          h('span', { class: 'msj-chat-l2' }, h('span', { class: 'msj-prev' }, prev), nuevos ? h('span', { class: 'msj-badge num', text: String(nuevos) }) : null)));
    });
    const sinLeer = sinLeerGerencia(msjs || []).length;
    mount($cuerpo,
      h('header', { class: 'vista-head tg msj-head-lista' }, h('div', { class: 'tg-fila' }, h('div', { class: 'tg-tx' },
        h('h1', { class: 'titulo', text: 'Mensajes' }),
        h('p', { class: 'sub', text: sinLeer ? `${sinLeer} sin leer de los locales` : 'Escribile a un local o a todos. Ves quién lo leyó.' })))),
      error ? h('div', { class: 'banner banner-error', role: 'alert' }, icon('alerta', 18), h('span', { text: error })) : null,
      h('nav', { class: 'msj-chats', 'aria-label': 'Chats' }, filas),
      h('p', { class: 'msj-leyenda' }, tildes('enviado'), h('span', { text: 'Enviado' }), tildes('entregado'), h('span', { text: 'Le llegó' }), tildes('leido'), h('span', { text: 'Leído' })));
  }

  // ---- chat ----
  let $hilo = null, $texto = null, $btn = null;
  function burbuja(m) {
    const mio = ger ? m.autor_rol === 'gerencia' : m.autor_rol === 'encargado';
    const est = mio ? estadoDe(m, destinos) : null;
    const quien = !mio ? (m.autor_rol === 'gerencia' ? (m.autor_nombre || 'Gerencia') : (m.autor_nombre || 'Local')) : (ger ? null : (m.autor_nombre || null));
    const difusion = m.autor_rol === 'gerencia' && m.local_id === null && (abierto !== TODOS);
    let lectura = null;
    if (ger && mio && abierto === TODOS) {
      const lec = m.mensaje_lecturas || [];
      const n = destinos.filter(id => lec.some(l => l.local_id === id && l.leido_en)).length;
      lectura = h('span', { class: 'msj-b-cuenta num', text: `Leído ${n} de ${destinos.length}` });
    } else if (ger && mio && est === 'leido') {
      const l = (m.mensaje_lecturas || []).find(x => x.local_id === (m.local_id || abierto));
      if (l && l.leido_por) lectura = h('span', { class: 'msj-b-cuenta', text: `Leyó ${l.leido_por}` });
    }
    return h('div', { class: 'msj-b ' + (mio ? 'is-mio' : 'is-otro'), 'data-msj': m.id, role: mio && ger ? 'button' : null, tabindex: mio && ger ? '0' : null,
      on: mio && ger ? { click: () => info(m), keydown: (e) => { if (e.key === 'Enter') info(m); } } : undefined },
      difusion ? h('span', { class: 'msj-b-dif' }, icon('equipo', 13), h('span', { text: 'A todos los locales' })) : null,
      quien ? h('span', { class: 'msj-b-quien', text: quien }) : null,
      h('p', { class: 'msj-b-x', text: m.texto }),
      h('span', { class: 'msj-b-pie' }, lectura, h('span', { class: 'msj-b-h num', text: hora(m.creado_en) }), est ? tildes(est) : null));
  }
  function pintarHilo() {
    if (!$hilo) return;
    const ms = delChat(abierto);
    const items = [];
    let dia = '';
    for (const m of ms) {
      const d = cuando(m.creado_en);
      if (d !== dia) { dia = d; items.push(h('p', { class: 'msj-dia' }, h('span', { text: d }))); }
      items.push(burbuja(m));
    }
    if (!ms.length) items.push(h('div', { class: 'msj-vacio' }, vacio(ger ? 'Todavía no hay mensajes' : 'Sin mensajes de gerencia',
      ger ? (abierto === TODOS ? 'Lo que escribas acá les llega a todos los locales con encargado.' : 'Escribí abajo. Le va a aparecer al encargado apenas abra la app.')
        : 'Cuando gerencia te escriba, te aparece al abrir la app. Vos también podés escribir acá.')));
    if (error) items.unshift(h('div', { class: 'banner banner-error', role: 'alert' }, icon('alerta', 18), h('span', { text: error })));
    const abajo = $hilo.scrollHeight - $hilo.scrollTop - $hilo.clientHeight < 80 || !$hilo.childElementCount;
    mount($hilo, items);
    if (abajo) bajar();
  }
  const bajar = () => requestAnimationFrame(() => { const sc = document.getElementById('scroller'); if (sc) sc.scrollTo(0, sc.scrollHeight); });

  function chat() {
    const titulo = ger ? nombreLocal(abierto) : 'Gerencia';
    const sub = ger ? (abierto === TODOS ? `${destinos.length} locales con encargado` : 'Encargados del local') : (ctx.perfil.nombre || 'Tu local');
    $hilo = h('div', { class: 'msj-hilo', 'aria-live': 'polite' });
    $texto = h('textarea', { class: 'msj-in', rows: '1', maxlength: '2000', placeholder: ger && abierto === TODOS ? 'Mensaje para todos los locales' : 'Escribí un mensaje', 'aria-label': 'Mensaje',
      on: { input: () => { ajustar(); $btn.disabled = !$texto.value.trim(); }, keydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 820px)').matches) { e.preventDefault(); mandar(); } } } });
    $btn = h('button', { class: 'msj-send', type: 'button', 'aria-label': 'Mandar', disabled: true, on: { click: () => mandar() } }, icon('enviar', 22));
    const nombre = !ger && !firma() ? h('input', { class: 'input msj-firma', maxlength: '40', placeholder: 'Tu nombre', 'aria-label': 'Tu nombre' }) : null;
    mount($cuerpo,
      h('header', { class: 'msj-top' },
        ger ? h('a', { class: 'msj-volver', href: '#/mensajes', 'aria-label': 'Volver a los chats' }, icon('atras', 22)) : null,
        h('span', { class: 'msj-av msj-av-s' + (abierto === TODOS ? ' is-todos' : '') }, abierto === TODOS ? icon('equipo', 18) : iniciales(titulo)),
        h('span', { class: 'msj-top-tx' }, h('b', { text: titulo }), h('small', { text: sub }))),
      $hilo,
      h('div', { class: 'msj-compose' }, nombre, h('div', { class: 'msj-compose-fila' }, $texto, $btn)));
    pintarHilo(); bajar(); marcarVistos();
    async function mandar() {
      const t = $texto.value.trim();
      if (!t || enviando) return;
      const autor = ger ? firma() : (nombre ? nombre.value.trim() : firma());
      if (!ger && !autor) { toast('Escribí tu nombre arriba del mensaje.', 'info'); nombre.focus(); return; }
      if (nombre) lsSet('nombre', autor);
      enviando = true; $btn.disabled = true;
      const m = { local_id: ger ? (abierto === TODOS ? null : abierto) : miLocal, texto: t, autor_rol: ger ? 'gerencia' : 'encargado', autor_nombre: autor };
      try {
        const nuevo = await mandarMensaje(m);
        msjs = [{ mensaje_lecturas: [], leido_en: null, creado_en: new Date().toISOString(), ...m, ...(nuevo || {}) }, ...(msjs || [])];
        $texto.value = ''; ajustar(); error = null; pintarHilo(); bajar();
      } catch (e) { toast(sinMensajesSQL(e) ? 'Falta activar Mensajes en el servidor (SQL 0035).' : mensajeError(e), 'error'); $btn.disabled = false; }
      enviando = false;
    }
  }
  function ajustar() { if (!$texto) return; $texto.style.height = 'auto'; $texto.style.height = Math.min($texto.scrollHeight, 140) + 'px'; }

  // Al ver el chat: gerencia marca leído lo de los locales; el encargado, lo de gerencia (con su nombre).
  async function marcarVistos() {
    if (!msjs) return;
    const ms = delChat(abierto);
    const ids = ger ? ms.filter(m => m.autor_rol === 'encargado' && !m.leido_en).map(m => m.id) : pendientesDe(ms, miLocal).map(m => m.id);
    if (!ids.length) return;
    try {
      await marcarMensajes(ids, 'leido', firma());
      const ahora = new Date().toISOString();
      for (const m of ms) {
        if (!ids.includes(m.id)) continue;
        if (ger) { m.leido_en = ahora; m.leido_por = firma(); } else m.mensaje_lecturas = [...(m.mensaje_lecturas || []).filter(l => l.local_id !== miLocal), { local_id: miLocal, entregado_en: ahora, leido_en: ahora, leido_por: firma() }];
      }
      document.dispatchEvent(new CustomEvent('stock:mensajes-leidos'));
    } catch (_e) { /* se vuelve a intentar en la próxima carga */ }
  }

  // Info de un mensaje propio (gerencia): quién lo leyó y cuándo, local por local.
  function info(m) {
    const ids = m.local_id ? [m.local_id] : destinos;
    const lec = m.mensaje_lecturas || [];
    const filas = ids.map(id => {
      const l = lec.find(x => x.local_id === id);
      const est = l && l.leido_en ? 'leido' : (l ? 'entregado' : 'enviado');
      return h('li', { class: 'msj-info-f', 'data-local': id },
        h('span', { class: 'msj-av msj-av-s' }, iniciales(nombreLocal(id))),
        h('span', { class: 'msj-info-tx' }, h('b', { text: nombreLocal(id) }),
          h('small', { text: est === 'leido' ? `Leído${l.leido_por ? ' por ' + l.leido_por : ''} · ${cuandoHora(l.leido_en)}` : (est === 'entregado' ? `Le llegó ${cuandoHora(l.entregado_en)} · todavía no lo leyó` : 'Todavía no abrió la app') })),
        tildes(est));
    });
    const leidos = ids.filter(id => lec.some(l => l.local_id === id && l.leido_en)).length;
    const borrar = h('button', { class: 'btn btn-ghost msj-borrar', type: 'button' }, icon('basura', 18), h('span', { text: 'Borrar mensaje' }));
    const { cerrar } = hoja('Info del mensaje', h('div', { class: 'msj-info' },
      h('div', { class: 'msj-b is-mio msj-info-b' }, h('p', { class: 'msj-b-x', text: m.texto }), h('span', { class: 'msj-b-pie' }, h('span', { class: 'msj-b-h num', text: cuandoHora(m.creado_en) }), tildes(estadoDe(m, destinos)))),
      h('p', { class: 'msj-info-res', text: ids.length > 1 ? `Leído en ${leidos} de ${ids.length} locales` : (leidos ? 'Leído' : 'Sin leer') }),
      h('ul', { class: 'msj-info-l' }, filas), borrar));
    borrar.addEventListener('click', async () => {
      if (!confirm('¿Borrar este mensaje? Deja de verse en el local.')) return;
      try { await borrarMensaje(m.id); msjs = msjs.filter(x => x.id !== m.id); cerrar(); pintarHilo(); toast('Mensaje borrado.', 'ok'); }
      catch (e) { toast(mensajeError(e), 'error'); }
    });
  }

  function pintar() {
    if (msjs === null) return;
    if (ger && !abierto) { $hilo = null; lista(); }
    else if ($hilo && $cuerpo.contains($hilo)) { pintarHilo(); marcarVistos(); }
    else chat();
  }

  async function cargar() {
    try {
      if (ger && !locales.length) {
        const [ls, ds] = await Promise.all([cargarLocales(), localesConEncargado().catch(() => null)]);
        locales = (ls || []).filter(l => l.activo !== false);
        destinos = ds && ds.length ? ds : locales.map(l => l.id);
      }
      const d = await cargarMensajes();
      if (!ctx.alive()) return;
      msjs = d; error = null;
    } catch (e) {
      if (!ctx.alive()) return;
      msjs = msjs || [];
      error = sinMensajesSQL(e) ? 'Mensajes todavía no está activado en el servidor (falta pegar el SQL 0035).' : mensajeError(e);
    }
    pintar();
  }

  // Gerencia: #/mensajes/<local> abre un chat y #/mensajes vuelve a la lista (main.js vuelve a armar la vista).
  const alVolver = () => { if (document.visibilityState === 'visible' && ctx.alive()) cargar(); };
  document.addEventListener('visibilitychange', alVolver);
  // Mientras el chat está abierto, trae lo nuevo cada 20 s (solo lee; no manda nada).
  let cada = null;
  const otraVez = () => { cada = setTimeout(async () => { if (!ctx.alive()) return; if (document.visibilityState === 'visible') await cargar(); otraVez(); }, 20000); };
  otraVez();
  await cargar();
  return () => { document.removeEventListener('visibilitychange', alVolver); clearTimeout(cada); };
}
