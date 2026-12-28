// PWA 껍데기만 캐시한다. 메시지·API는 캐시하지 않는다. 오프라인 큐는 페이지 localStorage가 맡는다.
const CACHE = "ai-room-shell-v3-1.1.1";
const SHELL = ["/", "/static/style.css", "/static/app.js", "/static/icon.svg", "/manifest.webmanifest"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) =>
    Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") return;
  e.respondWith(fetch(e.request).catch(() =>
    caches.match(e.request).then((hit) => hit || caches.match("/"))));
});
self.addEventListener("sync", (e) => {
  if (e.tag === "ai-room-offline-queue") {
    e.waitUntil(self.clients.matchAll().then((clients) =>
      clients.forEach((c) => c.postMessage({type: "flush-offline-queue"}))));
  }
});
