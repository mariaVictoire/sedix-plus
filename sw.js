// Garde l'application disponible même avec une connexion faible.
const CACHE = "sedix-plus-v4-10";
const FILES = ["./", "index.html", "manifest.json", "adressage.js", "donnees/estuaire.json", "relais.json", "icons/icone-192.png", "icons/icone-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => c.add(f).catch(() => {})))));   // un fichier absent ne bloque pas l'installation
  self.skipWaiting();
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  // Réseau d'abord (pour avoir la dernière version), cache si pas de connexion.
  e.respondWith(fetch(e.request).then(r => {
    const u = new URL(e.request.url), polices = /^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);   // polices et icônes gardées pour le hors-ligne
    if ((r.ok && u.origin === location.origin) || (polices && (r.ok || r.type === "opaque"))) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
