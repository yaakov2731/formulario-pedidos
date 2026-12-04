// Estado de los mensajes (sin pantalla, se prueba en verify-stock.js). Tildes como WhatsApp:
// enviado (✓), entregado (✓✓ gris: le apareció el aviso al local) y leido (✓✓ azul: tocó "Leído").

// Mensaje de gerencia: para un local, su lectura; "a todos" (local_id null) toma el local más atrasado de los que tienen
// encargado (destinos). Mensaje de un local: leído cuando lo abrió gerencia.
export function estadoDe(m, destinos) {
  if (m.autor_rol === 'encargado') return m.leido_en ? 'leido' : 'enviado';
  const lec = m.mensaje_lecturas || [];
  const de = (lid) => lec.find(l => l.local_id === lid);
  const ids = m.local_id ? [m.local_id] : (destinos || []);
  if (!ids.length) return 'enviado';
  if (ids.every(id => de(id) && de(id).leido_en)) return 'leido';
  if (ids.every(id => de(id))) return 'entregado';
  return 'enviado';
}
// Mensajes de gerencia que este local todavía no marcó como leídos (los del aviso).
export const pendientesDe = (msjs, localId) => msjs.filter(m => m.autor_rol === 'gerencia' && (m.local_id === localId || m.local_id === null)
  && !(m.mensaje_lecturas || []).some(l => l.local_id === localId && l.leido_en));
// Mensajes de los locales que gerencia no abrió.
export const sinLeerGerencia = (msjs) => msjs.filter(m => m.autor_rol === 'encargado' && !m.leido_en);
