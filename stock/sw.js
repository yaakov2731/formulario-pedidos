// App de stock · service worker. Red primero (siempre la última versión publicada), caché como respaldo
// sin conexión. Nunca intercepta la API de Supabase (otro origen); sólo las letras de Google Fonts.
const VERSION = 'stock-v1';
const FUENTES = 'stock-fuentes-v1'; // aparte de VERSION: no se borra en cada publicación
const SHELL = [
  './', './index.html', './config.js', './manifest.webmanifest', './css/stock.css',
  './vendor/supabase.js', './vendor/xlsx.full.min.js',
  './js/main.js', './js/util.js', './js/api.js', './js/ui.js', './js/entrar.js', './js/pedir.js',
  './js/sugerido.js', './js/busqueda.js', './js/datos.js', './js/g-pedidos.js', './js/g-cargar.js', './js/g-recibir.js', './js/g-recibir-factura.js', './js/factura-match.js', './js/g-stock.js', './js/g-lugares.js', './js/g-catalogo.js', './js/g-categorias.js',
  './js/nucleo.js', './js/analisis.js', './js/g-ventas.js', './js/g-analisis.js', './js/g-resumen.js', './js/ventas-global.js', './js/g-merma.js', './js/g-recetas.js', './js/g-produccion.js',
  './js/g-hoy.js', './js/g-centro.js', './js/hoy.js', './js/g-decidir.js', './js/g-semaforo.js', './js/g-local.js', './js/compras-estado.js', './js/mas.js', './js/g-gasto.js', './js/g-cuentas.js', './js/g-facturas.js', './js/g-historial.js', './js/g-cargar-pago.js', './js/g-proveedores.js', './js/g-locales.js',
  './js/aviso.js', './js/mensajes.js', './js/mensajes-aviso.js', './js/mensajes-estado.js', './js/fotos.js', './js/subir-factura.js', './js/elaborados.js', './js/contar.js', './js/inventario.js', './js/stock-local.js', './js/conteo-detalle.js', './js/g-conteos.js', './js/g-control.js', './js/orden-imagen.js', './js/pagos-util.js', './js/comprobante.js', './js/pdf-texto.js', './js/hoja.js', './js/retiros.js', './js/g-sector.js', './js/g-retiros.js', './js/perdida.js', './js/g-perdida.js',
  './js/feriados.js', './js/reposicion.js', './js/g-comprar.js', './js/g-hay.js', './js/g-ajustes.js', './js/g-por-producto.js', './js/compras-impresion.js',
  './js/g-inicio.js', './js/g-costos.js', './js/costos.js', './js/fifo.js', './js/llego.js',
  './icons/icon.svg', './icons/logo-docks.svg', './icons/icon-180.png', './icons/icon-192.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== FUENTES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Letras de Google Fonts: caché primero (no cambian) para que el tema se vea igual sin conexión.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FUENTES).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone());
      return res;
    }))));
    return;
  }
  if (url.origin !== self.location.origin) return;
  const pedir = req.mode === 'navigate'
    ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    : fetch(req, { cache: 'no-cache' });
  e.respondWith(
    pedir.then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined)))
  );
});

self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
