/**
 * The direct client's service worker: it keeps this build's own files, so the app opens with no network,
 * and nothing else. A file is asked for and stored by its bare path from the list the build wrote
 * (vite.direct.config.ts). A hub, a vault, any other origin and any other path go to the network
 * untouched, so no answer, key or address with a sign-in code can end up here. What was read of a
 * vault is kept by the read cache (offline.ts), which signing out empties.
 */
/* global __BUILD__ */
const { version, pages, first, later, entry } = __BUILD__;
const OURS = "prism-direct-", CACHE = OURS + version;
const files = new Set([...first, ...later]);
/** The same build output under the same name is the same file: a changed one gets another name. */
const named = (path) => path.startsWith("/assets/");

/** A file of this build, or an error. A host that answers a missing file with its start page is not serving the file. */
async function get(path, fresh) {
  const r = await fetch(path, fresh ? { cache: "no-cache" } : undefined);
  const html = (r.headers.get("content-type") ?? "").includes("text/html");
  if (!r.ok || html !== path.endsWith(".html")) throw new Error(`${path}: ${r.status}`);
  // Built anew: a browser refuses to open a page from an answer that was redirected on its way.
  return new Response(await r.blob(), { status: 200, headers: r.headers });
}
const ours = async () => (await caches.keys()).filter((k) => k.startsWith(OURS));

self.addEventListener("install", (e) => e.waitUntil((async () => {
  const before = await Promise.all((await ours()).map((k) => caches.open(k)));
  const kept = async (path) => { for (const c of before) { const hit = await c.match(path); if (hit) return hit; } return undefined; };
  // Before anything is written: a host halfway through a deploy may still send the page of another build, which asks for files this one doesn't have.
  const page = await get("/direct.html", true), text = await page.clone().text();
  if (!entry.every((path) => text.includes(path))) throw new Error("direct.html is of another build");
  const cache = await caches.open(CACHE);
  await cache.put("/direct.html", page);
  // All of them or none: a build with a file missing is not installed, and the one before stays.
  await Promise.all(first.filter((path) => path !== "/direct.html").map(async (path) => cache.put(path, (named(path) && (await kept(path))) || (await get(path, !named(path))))));
})()));

/** Which version ran last: the only thing written here that is no file of the app. The order of the caches doesn't tell, for a version may never have run. */
const NOTE = "prism-direct", RAN = "/version-that-ran";
/** It takes over when no page of the version before is open (the browser's own rule), or when the only one asks before it shows anything. */
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  // The version just before stays: a tab may have begun with it a moment ago, and ask for its files yet (`before`).
  const others = (await ours().catch(() => [])).filter((k) => k !== CACHE);
  const ran = await caches.open(NOTE).then((c) => c.match(RAN)).then((r) => r?.text()).catch(() => undefined) ?? others.at(-1);
  // Not while a still newer one is filling its own, or has: the last to start tidies up.
  for (const k of others) if (k !== ran && !self.registration.installing && !self.registration.waiting) await caches.delete(k).catch(() => undefined);
  // No room for the note? Then none: an old one would name the wrong version.
  await caches.open(NOTE).then((c) => c.put(RAN, new Response(CACHE))).catch(() => caches.delete(NOTE)).catch(() => undefined);
  await self.clients.claim();
})()));
self.addEventListener("message", (e) => {
  if (e.data === "claim") e.waitUntil(self.clients.claim());
  if (e.data !== "start-now") return;
  const port = e.ports[0], agreed = new Promise((r) => { port.onmessage = () => r(true); setTimeout(() => r(false), 5_000); });
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((c) => pages.includes(new URL(c.url).pathname));
    const alone = open.length < 2;
    port.postMessage(alone);
    if (alone && (await agreed)) await self.skipWaiting(); // the page may have given up on us, and be running on the old files
  })());
});

self.addEventListener("fetch", (e) => {
  const { method, mode, url } = e.request, { origin, pathname } = new URL(url);
  if (method !== "GET" || origin !== self.location.origin) return;
  if (mode === "navigate" ? pages.includes(pathname) : files.has(pathname)) e.respondWith(serve(mode === "navigate" ? "/direct.html" : pathname));
  else if (named(pathname)) e.respondWith(before(e.request, pathname));
});
/** A file of another build: read, never stored. */
async function before(request, path) {
  for (const k of await ours()) { const hit = await (await caches.open(k)).match(path); if (hit) return hit; }
  return fetch(request);
}
async function serve(path) {
  const cache = await caches.open(CACHE), hit = await cache.match(path);
  if (hit) return hit;
  const r = await get(path);
  await cache.put(path, r.clone()).catch(() => undefined); // a full device still shows the file
  return r;
}
