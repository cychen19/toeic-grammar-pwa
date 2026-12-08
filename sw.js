const CACHE_NAME = "toeic-grammar-cache-v1";
const CACHE_PREFIX = "toeic-grammar-cache-";

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./icons/icon.svg",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./data/index.json",
  "./data/unit_01.json"
];

function getScopeBaseUrl() {
  return new URL("./", self.location.href).href;
}

function isWithinScope(urlString) {
  try {
    const targetUrl = new URL(urlString, self.location.href);
    const scopeBase = getScopeBaseUrl();
    return targetUrl.origin === self.location.origin && targetUrl.href.startsWith(scopeBase);
  } catch (_) {
    return false;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(CORE_ASSETS);

      // Dynamically pre-cache any additional unit JSON files listed in ./data/index.json
      try {
        const indexResp = await fetch("./data/index.json", { cache: "no-store" });
        if (indexResp && indexResp.ok) {
          await cache.put("./data/index.json", indexResp.clone());
          const catalog = await indexResp.json();
          if (catalog && Array.isArray(catalog.units)) {
            const unitFiles = catalog.units
              .map((u) => u && u.file)
              .filter((f) => typeof f === "string" && isWithinScope(f));
            await Promise.allSettled(
              unitFiles.map((file) => cache.add(file))
            );
          }
        }
      } catch (_) {
        // Offline or optional extra units unavailable during install; core assets are already cached.
      }

      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Only remove older caches belonging to this PWA (preserve other PWAs on the same GitHub Pages domain)
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only handle GET requests strictly inside relative "./" scope
  if (request.method !== "GET" || !isWithinScope(request.url)) {
    return;
  }

  const requestUrl = new URL(request.url);
  const isDataJson = requestUrl.pathname.endsWith(".json");

  if (isDataJson) {
    // Network-first for JSON data so newly added units sync when online, with full offline fallback
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        } catch (_) {
          const cached = await cache.match(request);
          if (cached) return cached;
          return new Response(JSON.stringify({ error: "offline" }), {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" }
          });
        }
      })()
    );
    return;
  }

  // Stale-While-Revalidate for app shell assets under "./"
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      const networkFetch = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }

      const networkResponse = await networkFetch;
      if (networkResponse) {
        return networkResponse;
      }

      // Navigation fallback to cached ./index.html when offline
      if (request.mode === "navigate") {
        const fallback = await cache.match("./index.html");
        if (fallback) return fallback;
      }

      return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
    })()
  );
});
