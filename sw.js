const CACHE_NAME = "knowledgebot-studio-v16";
const APP_SHELL = ["/", "/index.html", "/styles.css?v=12", "/js/state.js?v=16", "/js/ui.js?v=16", "/js/knowledge.js?v=16", "/js/retrieval.js?v=16", "/js/chat.js?v=16", "/js/docx.js?v=16", "/js/pdf.js?v=16", "/js/main.js?v=16", "/samples/northwind-handbook.md", "/favicon.svg", "/icon-maskable.svg", "/404.html", "/manifest.json"];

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
  const url = new URL(event.request.url);
  // API answers are never cached: a stale health or retrieval response would mislead.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  event.respondWith(
    fetch(event.request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(async () => {
      const cached = await caches.match(event.request);
      if (cached) return cached;
      // Offline page loads (for example /?demo=...) fall back to the cached app shell.
      if (event.request.mode === "navigate") return (await caches.match("/")) || Response.error();
      return Response.error();
    })
  );
});
