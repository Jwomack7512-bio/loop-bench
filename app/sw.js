/* Loop Bench on a phone: keeps the app itself on the device so it opens without internet.
   Raise CACHE with every release. New versions are fetched in the background and used next time. */
const CACHE = "loop-bench-1.4";
const FILES = ["./", "index.html", "style.css", "app.js", "clips.js", "grid.js", "player.js", "vlc.js", "frames.js", "timeline.js", "library.js", "clip.js",
  "vendor/mediabunny.min.mjs", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png", "manifest.webmanifest"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("loop-bench-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
