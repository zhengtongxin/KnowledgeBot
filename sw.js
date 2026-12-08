const CACHE_NAME = "knowledgebot-studio-v13";
const APP_SHELL = ["/", "/index.html", "/styles.css?v=9", "/js/state.js?v=13", "/js/ui.js?v=13", "/js/knowledge.js?v=13", "/js/retrieval.js?v=13", "/js/chat.js?v=13", "/js/docx.js?v=13", "/js/main.js?v=13", "/samples/northwind-handbook.md", "/favicon.svg", "/manifest.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok && new URL(event.request.url).origin === self.location.origin) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(() => caches.match(event.request))
  );
});
