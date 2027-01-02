// sw-v162
var PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./js/runtime.js",
  "./js/ui_kit.js",
  "./js/prompts.js",
  "./js/gemini_client.js",
  "./js/pdf_split.js",
  "./js/pdf_vault.js",
  "./js/post_render.js",
  "./js/lightbox_gestures.js",
  "./js/quiz_reels.js",
  "./js/upload_staged.js",
  "./js/library_ui.js",
  "./js/chapters_ui.js",
  "./js/queue_ui.js",
  "./app.js"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open("xstudy-v162").then(function (cache) {
      return cache.addAll(PRECACHE_ASSETS);
    }).catch(function () {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);
  if (event.request.method === "GET" && url.origin === location.origin) {
    if (event.request.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith(".html")) {
      event.respondWith(
        fetch(event.request, { cache: "no-cache" }).catch(function () {
          return fetch(event.request);
        })
      );
    } else {
      event.respondWith(fetch(event.request));
    }
  }
});
