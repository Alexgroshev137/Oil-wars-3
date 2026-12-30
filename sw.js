/* Oil Wars — service worker: offline-first cache for the PWA shell */
const CACHE = "oilwars-v2.0.1";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./util.js",
  "./mapgen.js",
  "./engine.js",
  "./ai.js",
  "./render.js",
  "./ui.js",
  "./tower.svg",
  "./capital.png",
  "./nature.js",
  "./magic.js",
  "./rt.js",
  "./ai2.js",
  "./terrain-mountain.png",
  "./terrain-mountain-1.png",
  "./terrain-mountain-2.png",
  "./terrain-mountain-3.png",
  "./terrain-mountain-4.png",
  "./terrain-lake-1.png",
  "./terrain-lake-2.png",
  "./terrain-lake-3.png",
  "./terrain-lake-4.png",

  "./terrain-lake.png",
  "./terrain-field.png",
  "./terrain-meadow.png",
  "./terrain-forest.png",
  "./next-unit.png",
  "./peasant.png",
  "./spearman.png",
  "./knight.png",
  "./paladin.png",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put("./index.html", copy));
          return resp;
        })
        .catch(() => caches.match("./index.html").then((h) => h || caches.match("./")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return resp;
      });
    })
  );
});
