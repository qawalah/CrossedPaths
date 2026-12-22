// Minimal service worker: makes the app installable and keeps the shell available offline.
// API calls are never cached. Only a page that loaded properly is kept: an error page saved
// here would be what people see every time they're offline.
const SHELL = "crosspaths-shell-v2";
self.addEventListener("install", e => { e.waitUntil(caches.open(SHELL).then(c => c.add("/")).catch(() => {})); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  if (e.request.mode !== "navigate") return;   // icons and the like: the browser's own cache is enough
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok && (u.pathname === "/" || u.pathname.startsWith("/pair/"))) { const c = r.clone(); e.waitUntil(caches.open(SHELL).then(k => k.put("/", c))); }
    return r;
  }).catch(() => caches.match("/").then(r => r || Response.error())));
});
