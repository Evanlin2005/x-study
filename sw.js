// sw-v137
self.addEventListener("install", function (event) {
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
