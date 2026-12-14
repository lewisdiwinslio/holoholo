/* Holoholo offline shell. Network first for the app's own two files, so a new version shows as soon as the phone is
   online; when it isn't, the last copy opens and the app shows the conditions saved on the phone, with their times.
   Nothing else is cached here: forecasts, notes and GitHub calls always go to the network. */
const CACHE = "holoholo-shell-v1";
const SHELL = ["./", "./index.html", "./src/phone-data.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== self.location.origin) return;
  const base = new URL("./", self.location.href).pathname;
  const p = u.pathname.startsWith(base) ? u.pathname.slice(base.length) : null;
  const shell = r.mode === "navigate" ? (p === "" || p === "index.html") : p === "src/phone-data.js";
  if (!shell) return;
  e.respondWith(fetch(r).then(res => {
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r.mode === "navigate" ? "./index.html" : r, copy)).catch(() => {}); }
    return res;
  }).catch(() => caches.match(r.mode === "navigate" ? "./index.html" : r).then(m => m || caches.match(r))));
});
