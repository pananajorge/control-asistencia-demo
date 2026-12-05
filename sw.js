// Service worker mínimo para poder instalar la aplicación.
// No guarda nada en caché: siempre se carga la versión publicada y se necesita internet.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
