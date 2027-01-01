/**
 * Keeps the app on the device, so that the board opens on a site without a connection. The board's timetable is
 * kept by the page itself (src/lib/kept.ts). vite.config.ts fills in the two names below when it builds.
 */
const FILES = __FILES__;
const SHELF = "heatguard-" + __VERSION__;
const HOME = new URL("./", self.location.href).pathname;
/** Long enough for a slow connection, and short enough to wait for. */
const PATIENCE_MS = 4000;

self.addEventListener("install", (event) => {
  const all = [HOME, ...FILES.map((file) => HOME + file)].map((path) => new Request(path, { cache: "reload" }));
  event.waitUntil(caches.open(SHELF).then((shelf) => shelf.addAll(all)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names.filter((name) => name.startsWith("heatguard-") && name !== SHELF).map((name) => caches.delete(name)),
      ))
      .then(() => self.clients.claim()),
  );
});

/** From the server, so that a new version shows at once. The kept page if no good answer comes in time. */
async function page(request) {
  const kept = await caches.match(HOME);
  if (!kept) return fetch(request);
  const late = new Promise((done) => setTimeout(done, PATIENCE_MS));
  const answer = await Promise.race([fetch(request).catch(() => null), late]);
  return answer?.ok ? answer : kept;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin || !pathname.startsWith(HOME)) return;
  if (request.mode === "navigate") event.respondWith(page(request));
  else if (FILES.includes(pathname.slice(HOME.length))) {
    event.respondWith(caches.match(request).then((kept) => kept ?? fetch(request)));
  }
});
