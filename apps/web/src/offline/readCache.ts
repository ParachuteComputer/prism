/**
 * IndexedDB read-through cache for vault GETs (notes, lists, tags, vault info),
 * used by rest.ts in BOTH modes. Network-first: online reads always revalidate
 * and refresh the entry; when offline (navigator.onLine false) or the fetch
 * fails with a network TypeError, the last good response is served instead.
 * Writes keep flowing through the outbox (offline/outbox.ts) — unrelated.
 *
 * Bounded: two stores — `bodies` (key → response text) and `index` (key →
 * {size, at}) — so eviction walks only the small index. LRU by last access,
 * capped at MAX_ENTRIES and MAX_BYTES; a single body over MAX_BODY is not cached
 * (the `/tree` projection has its own, larger limit — TREE_MAX_BODY).
 * Cleared on sign-out, on a native 401, and when the signed-in account changes.
 * One generation, new after every clear and shared by all tabs: a write carries the mark taken when its
 * request began (`cacheMark`) and is dropped if the cache was cleared, or its page refused, meanwhile.
 * Every IDB failure degrades to "no cache", never to an error — but only after the
 * connection was replaced and the read tried again (`idbRetry`): on iOS a connection dies
 * while the app is in the background, and one dead read must not mean "never saved".
 */
import { idbRetry } from "./idbRetry";
const DB_NAME = "prism-read-cache";
const MAX_ENTRIES = 300;
const MAX_BYTES = 64 * 1024 * 1024;
// 4 MB: the legacy full-vault tree list is ~16 MB on vault 0.7.9 — too heavy to
// rewrite into IndexedDB on every reload, so it (and any other huge body) is not
// cached. The lean /api/tree projection (WP7.1, ~2-3 MB raw for ~14k notes) fits.
const MAX_BODY = 4 * 1024 * 1024;
// L-1 (2026-11-08): a note LIST over 2 MB is not cached at all. Such lists (a whole tag: meetings,
// agent dispatches, people) were rewritten into IndexedDB on every refetch — 2 GB written in 3.5 h
// on the owner's Mac, on the main thread, while an agent's edit burst refetched them dozens of times.
const LIST_MAX_BODY = 2 * 1024 * 1024;
/** `<scope>|/notes` or `<scope>|/notes?…` — a note list (a single note is `/notes/<id>`). */
const isListKey = (key: string): boolean => {
  const path = key.slice(key.indexOf("|") + 1);
  return path === "/notes" || path.startsWith("/notes?");
};
// The projection grows ~170 bytes per note and crosses 4 MB at ~20–29k notes; past
// that an offline start had no sidebar at all. It gets its own limit — still inside
// the MAX_BYTES budget — and the LRU drops every other entry before a tree: a
// cached page nobody can navigate to is worth less than the list of pages.
const TREE_MAX_BODY = 16 * 1024 * 1024;
/** All cached trees together (several vaults / accounts on one device): the NEWEST are kept. Without
 *  this four 16 MB trees would be the whole shared budget and no page would stay cached. */
const TREES_MAX_BYTES = 32 * 1024 * 1024;
/** Counters for tests and diagnostics. */
export const cacheStats = { bodyWrites: 0, unchangedSkips: 0, /** Fingerprints computed to COMPARE an arriving tree with the stored one. */ compared: 0 };
/** A stored tree's fingerprint is computed after its write, not in it (megabytes hashed on the path
 *  every start waits on). The next put of that key waits for it, so "the same body again" is still seen. */
const pendingPrints = new Map<string, Promise<void>>();
function printLater(key: string, body: string, stored: number): void {
  const run = async (): Promise<void> => {
    try {
      const print = fingerprint(body);
      const db = await open();
      const t = db.transaction("index", "readwrite");
      const row = await result<IndexRow | undefined>(t.objectStore("index").get(key));
      if (row && row.stored === stored && row.size === body.length) t.objectStore("index").put({ ...row, print });
      await done(t);
    } catch {
      /* best-effort: without a print the next identical tree is simply written again */
    }
  };
  const p: Promise<void> = new Promise<void>((resolve) => idle(resolve)).then(run).finally(() => {
    if (pendingPrints.get(key) === p) pendingPrints.delete(key);
  });
  pendingPrints.set(key, p);
}
/** A cheap content fingerprint (two FNV-1a passes): "is this the body already stored?" — never a security check. */
function fingerprint(body: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b + c, 0x85ebca6b) ^ (b >>> 13);
  }
  return `${body.length}:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`;
}
/** `<scope>|/tree` (with or without a query) — the sidebar's projection. */
export const isTreeKey = (key: string): boolean => {
  const path = key.slice(key.indexOf("|") + 1);
  return path === "/tree" || path.startsWith("/tree?");
};
const USER_KEY = "prism-cache-user";
/** Cached pages are a convenience, not an archive: nothing older is ever served. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** "Available offline" pages have their own budget and never push out the tree/lists. */
const PINNED_MAX_BYTES = 200 * 1024 * 1024;
/** Device-local records that name pages, queries or events (the Calendar's last listing,
 *  `lib/calendar/meetingListing.ts`; sub-page rows waiting for a queued create, `lib/pages/subPageLink.ts`);
 *  dropped with the cache. */
const LOCAL_PREFIXES = ["prism:offline-pinned:", "prism:offline-recent:", "prism:offline-stamps:", "prism:offline-protected", "prism:recent-searches:", "prism:tree-expanded:", "prism:calendar-listing:", "prism:offline-sublinks", "prism:client-errors"];

interface IndexRow {
  key: string;
  size: number;
  at: number;
  /** When the body was last confirmed by the server (rows written before this field: `at`). */
  stored?: number;
  /** When a stored tree was asked for: one asked for earlier does not replace it. */
  asked?: number;
  /** The generation it was kept in (rows written before this field are from before the first). */
  gen?: string;
  /** No body: a text of this revision could not be kept. An answer from before it, with an older one, is not kept either. */
  rev?: string;
  /** Fingerprint of the stored body (trees only): an unchanged tree is not written again. */
  print?: string;
}
interface BodyRow {
  key: string;
  body: string;
  contentType: string;
}

// ── one generation ──
/** A count that names nothing and nobody. Not in LOCAL_PREFIXES: it must outlive a clear, or other tabs would not see that there was one. */
const GENERATION_KEY = "prism:cache-generation";
let clears = 0; // this tab's own count: it stands where localStorage does not work
function generation(): string {
  return `${clears}|${shared()}`;
}
/** The part all tabs and later starts know: it stands with every kept answer. A clear the device's storage did not carry out still counts. */
function shared(): string {
  try { return localStorage.getItem(GENERATION_KEY) ?? ""; } catch { return ""; /* private mode */ }
}
function newGeneration(): boolean {
  clears++;
  // The random end: two tabs that clear at the same moment make two generations, not one.
  try { localStorage.setItem(GENERATION_KEY, `${(parseInt(localStorage.getItem(GENERATION_KEY) ?? "", 10) || 0) + 1}.${Math.random().toString(36).slice(2, 10)}`); return true; } catch { return false; /* full, or private mode */ }
}
/** Notes the server refused, each with its place in one count. */
let refusals = 0;
const refusedAt = new Map<string, number>();
const noteKey = (scope: string, id: string) => `${scope}|/notes/${encodeURIComponent(id)}`;
/** Where the cache stood when a request began. */
export interface CacheMark { generation: string; refusals: number; at: number }
export const cacheMark = (): CacheMark => ({ generation: generation(), refusals, at: Date.now() });
/** Reads a body's revision: given one, an answer older than what was stored since it was asked for is not written over it, whichever tab stored that. */
export type RevisionOf = (body: string) => string;
/** Was this note refused after the mark? Then an answer asked for before must not name it. */
export const refusedSince = (scope: string, id: string, mark: CacheMark): boolean => (refusedAt.get(noteKey(scope, id)) ?? 0) > mark.refusals;
/** What of an answer may still be kept: nothing after a clear or its refusal; a tree without the notes refused meanwhile. */
function allowed(key: string, body: string, mark: CacheMark): string | null {
  if (mark.generation !== generation() || (refusedAt.get(key) ?? 0) > mark.refusals) return null;
  if (mark.refusals === refusals || !isTreeKey(key)) return body;
  const scope = key.slice(0, key.indexOf("|")), rows = JSON.parse(body) as { id: string }[], left = rows.filter((r) => !refusedSince(scope, r.id, mark));
  return left.length === rows.length ? body : JSON.stringify(left);
}

let dbp: Promise<IDBDatabase> | null = null;
/** Keys the LRU never evicts: pages kept "Available offline" (NP-OF-04). */
let protectedKeys = new Set<string>();
/** Until the pinned set is known (right after a reload) the LRU must not run:
 *  it would treat pinned pages as ordinary entries and could evict them. */
let protectedReady = false;
const PROTECTED_KEY = "prism:offline-protected";
try {
  const saved = JSON.parse(localStorage.getItem(PROTECTED_KEY) ?? "null") as unknown;
  if (Array.isArray(saved)) { protectedKeys = new Set(saved.filter((k): k is string => typeof k === "string")); protectedReady = true; }
} catch { /* private mode */ }
export function setProtectedCacheKeys(keys: Iterable<string>): void {
  protectedKeys = new Set(keys);
  protectedReady = true;
  try { localStorage.setItem(PROTECTED_KEY, JSON.stringify([...protectedKeys])); } catch { /* in-memory only */ }
}
/** Capability-link viewers: a short-lived copy only (the link can be revoked at any time). */
const LINK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const isLinkKey = (key: string) => key.includes('"capability:');
const maxAge = (key: string) => (isLinkKey(key) ? LINK_MAX_AGE_MS : MAX_AGE_MS);

function open(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("no indexedDB"));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("bodies", { keyPath: "key" });
        req.result.createObjectStore("index", { keyPath: "key" });
      };
      req.onsuccess = () => {
        // The browser closed the connection itself (iOS: storage process restarted): open a new one next time.
        req.result.onclose = () => { dbp = null; };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => {
      dbp = null;
    });
  }
  return dbp;
}
/**
 * One unit of cache work. A dead connection must not read as "not cached" (an offline page
 * would say it was never saved) or silently skip a delete: the connection is replaced and the
 * unit run again (`idbRetry`) before the caller falls back.
 */
function withDb<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  return idbRetry(async () => run(await open()), () => {
    const stale = dbp;
    dbp = null;
    void stale?.then((db) => db.close(), () => undefined).catch(() => undefined);
  });
}

/** For what others wait for (signing out, a refusal, a page with no network): a device whose storage doesn't answer at all holds nobody up. The work goes on. */
const soon = <T,>(work: Promise<T>, ms = 5_000): Promise<T | void> => { let timer: ReturnType<typeof setTimeout> | undefined; return Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };

function done(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    // Only `abort` carries the transaction's error (it is still null while a request's error bubbles).
    t.onabort = () => reject(t.error);
  });
}
function result<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// ── writes off the fetch's critical path (L-1) ──
// IndexedDB's put() structured-clones the body on the main thread when it is CALLED; a read-through
// used to do that in the same tick as the response. Now the write waits for idle time, and a later
// response for the same key replaces a write that has not run yet (a burst of refetches of one list
// = one write). `cacheGet` answers from a waiting write, so nothing is ever missing.
const waiting = new Map<string, { body: string; contentType: string; stored: number; mark: CacheMark; revision?: RevisionOf; /** Its turn came: gone from here because it was stored, not because it was removed. */ written?: boolean }>();
let putScheduled = false;
const idle = (fn: () => void) => {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 2_000 });
  else setTimeout(fn, 50);
};
function schedulePut(key: string, body: string, contentType: string, mark: CacheMark, revision?: RevisionOf): void {
  const before = waiting.get(key);
  if (before && (isTreeKey(key) ? before.mark.at > mark.at : revision && before.stored > mark.at && revision(before.body) > revision(body))) return;
  waiting.set(key, { body, contentType, stored: Date.now(), mark, revision });
  if (putScheduled) return;
  putScheduled = true;
  idle(() => void drainPuts());
}
async function drainPuts(): Promise<void> {
  putScheduled = false;
  // One write per idle slot; the rest wait for the next one.
  const next = waiting.entries().next();
  if (next.done) return;
  const [key, w] = next.value;
  waiting.delete(key); w.written = true;
  await cachePut(key, w.body, w.contentType, w.mark, w.revision, w.stored);
  if (waiting.size && !putScheduled) {
    putScheduled = true;
    idle(() => void drainPuts());
  }
}
/** Tests / sign-out: write everything waiting now. */
export async function flushPendingCacheWrites(): Promise<void> {
  while (waiting.size) {
    const [key, w] = waiting.entries().next().value!;
    waiting.delete(key); w.written = true;
    await cachePut(key, w.body, w.contentType, w.mark, w.revision, w.stored);
  }
}

export async function cacheGet(key: string): Promise<{ body: string; contentType: string; stored?: number } | null> {
  // A write still waiting is the answer, unless another tab has stored a newer one since that was asked for.
  const w = waiting.get(key), inHand = () => { const now = w ? allowed(key, w.body, w.mark) : null; return now === null ? null : { body: now, contentType: w!.contentType, stored: w!.stored }; };
  const mine = inHand();
  if (mine && !w!.revision && !isTreeKey(key)) return mine;
  try {
    const there = await soon(withDb(async (db) => {
      const t = db.transaction(["bodies", "index"], "readwrite");
      const row = await result<BodyRow | undefined>(t.objectStore("bodies").get(key)), idx = await result<IndexRow | undefined>(t.objectStore("index").get(key));
      if (mine && !newerThere(key, w!, idx, row)) return "mine";
      if (!row) return null;
      if (!idx || !current(idx) || Date.now() - (idx.stored ?? idx.at) > maxAge(key)) {
        // Cleared, or too old to trust offline: it is re-validated on reconnect or gone.
        t.objectStore("bodies").delete(key);
        t.objectStore("index").delete(key);
        return null;
      }
      t.objectStore("index").put({ ...idx, at: Date.now() }); // LRU touch
      return { body: row.body, contentType: row.contentType, stored: idx.stored ?? idx.at };
    }), mine ? 2_000 : 15_000);
    if (there !== "mine" && !(mine && there === undefined)) return there || null;
  } catch { /* what is in hand, if anything */ }
  return !w ? null : waiting.get(key) === w || w.written ? inHand() : cacheGet(key); // removed, or replaced, while the storage was looked at
}
/** Does what is stored stand over this answer? A list asked for later; a text (or the mark of one that could not be kept) of a newer revision, stored since the answer was asked for. */
function newerThere(key: string, w: { body: string; mark: CacheMark; revision?: RevisionOf }, idx: IndexRow | undefined, row: BodyRow | undefined): boolean {
  if (isTreeKey(key)) return !!idx?.asked && current(idx) && idx.asked > w.mark.at && idx.asked <= Date.now();
  if (!w.revision || !since(idx, w.mark)) return false;
  const there = row ? w.revision(row.body) : idx!.rev;
  return there !== undefined && there > w.revision(w.body);
}

export async function cachePut(key: string, body: string, contentType: string, mark: CacheMark = cacheMark(), revision?: RevisionOf, arrived = Date.now()): Promise<void> {
  if (body.length > (isTreeKey(key) ? TREE_MAX_BODY : isListKey(key) ? LIST_MAX_BODY : MAX_BODY)) return dropOlder(key, body, mark, arrived, revision);
  const older = revision && waiting.get(key);
  if (older && revision!(older.body) < revision!(body)) waiting.delete(key);
  try {
    return await withDb(async (db) => {
      await pendingPrints.get(key);
      // One transaction from the look to the write: nobody else's write comes between.
      const t = db.transaction(["bodies", "index"], "readwrite"), bodies = t.objectStore("bodies"), index = t.objectStore("index");
      const idx = await result<IndexRow | undefined>(index.get(key));
      const asked = isTreeKey(key) ? mark.at : undefined;
      if (newerThere(key, { body, mark, revision }, idx, revision && since(idx, mark) ? await result<BodyRow | undefined>(bodies.get(key)) : undefined)) return;
      // When the server sent the SAME body again, only its freshness is recorded. For a tree (megabytes,
      // fetched on every start and sidebar change) and, since L-1, for every key: an event-driven
      // refetch of an unchanged list or page used to rewrite the whole body.
      // Hashed only when it CAN be the same body: same length as the one stored (and that one has a print).
      const there = idx?.print && idx.size === body.length ? await result<number>(bodies.count(key)) : 0;
      const now = allowed(key, body, mark); // in the same turn as the write: a clear that comes now comes after it
      if (now === null) return;
      const at = Date.now(), stored = arrived; // when the server said it, not when there was time to write it
      if (idx && there === 1 && now === body) {
        cacheStats.compared++;
        if (idx.print === fingerprint(body)) {
          index.put({ ...idx, at, stored: Math.min(at, Math.max(idx.stored ?? 0, stored)), asked, gen: shared() });
          await done(t);
          cacheStats.unchangedSkips++;
          return;
        }
      }
      bodies.put({ key, body: now, contentType } satisfies BodyRow);
      index.put({ key, size: now.length, at, stored, asked, gen: shared() } satisfies IndexRow);
      await done(t);
      cacheStats.bodyWrites++;
      printLater(key, now, stored);
      await evict(db);
    });
  } catch {
    /* cache is best-effort */
    await dropOlder(key, body, mark, arrived, revision);
  }
}
/** Kept before the last clear, which the device did not carry out? Then it counts for nothing, and goes with the next tidying up. */
const current = (idx: IndexRow): boolean => (idx.gen ?? "") === shared();
/** Was this stored after the mark? (A time in the future is a clock put back since: it says nothing.) */
const since = (idx: IndexRow | undefined, mark: CacheMark): boolean => { if (idx && !current(idx)) return false; const stored = idx ? idx.stored ?? idx.at : 0; return stored > mark.at && stored <= Date.now(); };
/** This text of a page can't be kept: then an older one is not kept as if it were the page either, now or when it lands later. Its revision stands there instead. */
async function dropOlder(key: string, body: string, mark: CacheMark, stored: number, revision?: RevisionOf): Promise<void> {
  if (!revision) return;
  const w = waiting.get(key), at = revision(body);
  if (w && revision(w.body) < at) waiting.delete(key);
  const replace = (leaveRev: boolean) => withDb(async (db) => {
    const t = db.transaction(["bodies", "index"], "readwrite"), bodies = t.objectStore("bodies"), index = t.objectStore("index");
    const row = await result<BodyRow | undefined>(bodies.get(key)), idx = await result<IndexRow | undefined>(index.get(key));
    const there = row ? revision(row.body) : idx?.rev;
    if (there !== undefined && ((row && there === at) || (since(idx, mark) && there > at))) return;
    if (allowed(key, body, mark) === null) return; // cleared or refused meanwhile: nothing of it stays, not even this
    bodies.delete(key);
    if (leaveRev) index.put({ key, size: 0, at: Date.now(), stored, rev: at, gen: shared() } satisfies IndexRow); else index.delete(key);
    await done(t);
  });
  // Not even room for the revision: the older text goes all the same.
  try { await replace(true); } catch { await replace(false).catch(() => undefined); }
}

export async function cacheDelete(key: string): Promise<void> {
  waiting.delete(key); // a waiting write must never put back what is being removed
  try {
    return await soon(withDb(async (db) => {
      const t = db.transaction(["bodies", "index"], "readwrite");
      t.objectStore("bodies").delete(key);
      t.objectStore("index").delete(key);
      await done(t);
    }));
  } catch {
    /* ignore */
  }
}

/**
 * The server refused one note: its body goes, and its row in the cached tree, in one transaction. Of an answer
 * asked for before this, the note is not written any more, nor its row in a tree (`allowed`).
 */
export async function forgetCachedNote(scope: string, id: string): Promise<void> {
  const note = noteKey(scope, id), tree = `${scope}|/tree`;
  refusedAt.set(note, ++refusals);
  waiting.delete(note);
  try {
    return await soon(withDb(async (db) => {
      const t = db.transaction(["bodies", "index"], "readwrite"), bodies = t.objectStore("bodies"), index = t.objectStore("index");
      bodies.delete(note); index.delete(note);
      const row = await result<BodyRow | undefined>(bodies.get(tree)), idx = await result<IndexRow | undefined>(index.get(tree));
      if (row && idx) {
        const body = JSON.stringify((JSON.parse(row.body) as { id: string }[]).filter((r) => r.id !== id));
        if (body.length !== row.body.length) { bodies.put({ ...row, body }); index.put({ ...idx, size: body.length, print: undefined }); }
      }
      await done(t);
    }));
  } catch {
    /* ignore */
  }
}

async function evict(db: IDBDatabase): Promise<void> {
  const rows = await result<IndexRow[]>(db.transaction("index").objectStore("index").getAll());
  const now = Date.now();
  const expired = rows.filter((r) => !current(r) || now - (r.stored ?? r.at) > maxAge(r.key));
  const live = rows.filter((r) => !expired.includes(r)).sort((a, b) => a.at - b.at); // oldest first
  // Two budgets: pinned ("Available offline") pages count against their own hard
  // cap, everything else against the LRU — so pins never evict the tree or lists.
  const drop: IndexRow[] = [...expired];
  const trim = (set: IndexRow[], maxEntries: number, maxBytes: number) => {
    let count = set.length;
    let bytes = set.reduce((n, r) => n + r.size, 0);
    for (const r of set) {
      if (count <= maxEntries && bytes <= maxBytes) break;
      drop.push(r);
      count--;
      bytes -= r.size;
    }
  };
  // Only once the pinned set is known; expiry above never depends on it.
  // Trees have a total of their own (newest kept), so they can never be the whole shared budget.
  let treeBytes = 0;
  for (const r of live.filter((r) => isTreeKey(r.key)).sort((a, b) => (b.stored ?? b.at) - (a.stored ?? a.at))) {
    treeBytes += r.size;
    if (treeBytes > TREES_MAX_BYTES) drop.push(r);
  }
  // Trees go last: within the shared budget everything else is dropped first.
  const ordinary = live.filter((r) => !protectedKeys.has(r.key) && !drop.includes(r));
  if (protectedReady) trim([...ordinary.filter((r) => !isTreeKey(r.key)), ...ordinary.filter((r) => isTreeKey(r.key))], MAX_ENTRIES, MAX_BYTES);
  trim(live.filter((r) => protectedKeys.has(r.key)), Number.MAX_SAFE_INTEGER, PINNED_MAX_BYTES);
  if (!drop.length) return;
  const t = db.transaction(["bodies", "index"], "readwrite");
  for (const r of drop) {
    // Stored anew since it was judged? Then it stays.
    const seen = t.objectStore("index").get(r.key);
    seen.onsuccess = () => {
      const now = seen.result as IndexRow | undefined;
      if (now && (now.stored !== r.stored || now.gen !== r.gen)) return;
      t.objectStore("bodies").delete(r.key);
      t.objectStore("index").delete(r.key);
    };
  }
  await done(t);
}

/** Delete every cached entry of one audience (scope key). */
export async function cacheDeleteScope(scope: string): Promise<void> {
  for (const k of [...waiting.keys()]) if (k.startsWith(`${scope}|`) || k === scope) waiting.delete(k);
  try {
    return await soon(withDb(async (db) => {
      const keys = (await result<IDBValidKey[]>(db.transaction("index").objectStore("index").getAllKeys())) as string[];
      const hit = keys.filter((k) => k.startsWith(scope + "|"));
      if (!hit.length) return;
      const t = db.transaction(["bodies", "index"], "readwrite");
      for (const k of hit) { t.objectStore("bodies").delete(k); t.objectStore("index").delete(k); }
      await done(t);
    }));
  } catch {
    /* ignore */
  }
}

/** Delete every cached entry whose key starts with `prefix` (e.g. one note, with any query). */
export async function cacheDeletePrefix(prefix: string): Promise<void> {
  for (const k of [...waiting.keys()]) if (k.startsWith(prefix)) waiting.delete(k);
  try {
    return await withDb(async (db) => {
      const keys = (await result<IDBValidKey[]>(db.transaction("index").objectStore("index").getAllKeys())) as string[];
      const hit = keys.filter((k) => k === prefix || k.startsWith(prefix + "?"));
      if (!hit.length) return;
      const t = db.transaction(["bodies", "index"], "readwrite");
      for (const k of hit) { t.objectStore("bodies").delete(k); t.objectStore("index").delete(k); }
      await done(t);
    });
  } catch {
    /* ignore */
  }
}

/**
 * Access reconciliation (review M4): after a successful tree fetch, any cached
 * page of this audience that the tree no longer lists (access revoked, trashed,
 * deleted) is evicted — and, because list/graph responses may embed its text,
 * those are dropped too when anything was revoked. A page kept since the tree was asked for (`askedAt`) may be newer than it, and stays.
 */
export async function reconcileCachedNotes(scopePrefix: string, visibleIds: Set<string>, askedAt = Infinity): Promise<number> {
  for (const [k, w] of [...waiting]) {
    if (!k.startsWith(scopePrefix + "|") || w.stored >= askedAt) continue;
    const m = k.slice(scopePrefix.length + 1).match(/^\/notes\/([^/?]+)/);
    if (m && !decodeURIComponent(m[1]!).startsWith("offline-") && !visibleIds.has(decodeURIComponent(m[1]!))) waiting.delete(k);
  }
  try {
    return await withDb(async (db) => {
      const t = db.transaction(["bodies", "index"], "readwrite");
      const rows = await result<IndexRow[]>(t.objectStore("index").getAll()), since = new Set(rows.filter((r) => (r.stored ?? r.at) >= askedAt && (r.stored ?? r.at) <= Date.now()).map((r) => r.key));
      const mine = rows.map((r) => r.key).filter((k) => k.startsWith(scopePrefix + "|"));
      const revoked = mine.filter((k) => {
        const m = k.slice(scopePrefix.length + 1).match(/^\/notes\/([^/?]+)/);
        if (!m || since.has(k)) return false;
        const id = decodeURIComponent(m[1]!);
        return !id.startsWith("offline-") && !visibleIds.has(id);
      });
      if (!revoked.length) return 0;
      const lists = mine.filter((k) => /^\/(notes\?|notes$|graph)/.test(k.slice(scopePrefix.length + 1)));
      for (const k of [...revoked, ...lists]) { t.objectStore("bodies").delete(k); t.objectStore("index").delete(k); }
      await done(t);
      return revoked.length;
    });
  } catch {
    return 0;
  }
}

/** Expire old entries now (start-up and on reconnect). */
export async function sweepReadCache(): Promise<void> {
  try { await withDb(evict); } catch { /* ignore */ }
}

/** Remove the old URL-only service-worker API cache on upgrade/sign-out. */
export async function clearLegacyApiCache(): Promise<void> {
  try { if (typeof caches !== "undefined") await caches.delete("vault-api"); }
  catch { /* CacheStorage may be unavailable in private browsing. */ }
}

/** Drop everything (sign-out, 401, account switch). */
export async function clearReadCache(): Promise<void> {
  const noted = newGeneration(); // first, and at once: whatever is on its way belongs to the one before
  waiting.clear(); // sign-out / account change: nothing waiting is written afterwards
  protectedKeys = new Set();
  try {
    for (const key of Object.keys(localStorage)) if (LOCAL_PREFIXES.some((p) => key.startsWith(p))) localStorage.removeItem(key);
  } catch { /* private mode */ }
  if (!noted) newGeneration(); // the storage was full: now there is room, and the other tabs hear of it
  // In-memory device-local state of the previous account goes too (the sidebar's open folders).
  try { window.dispatchEvent(new Event("prism:signed-out")); } catch { /* no window */ }
  await soon(clearLegacyApiCache());
  try {
    return await soon(withDb(async (db) => {
      const t = db.transaction(["bodies", "index"], "readwrite");
      t.objectStore("bodies").clear();
      t.objectStore("index").clear();
      await done(t);
    }));
  } catch {
    /* ignore */
  }
}

/** Bind the cache to the signed-in account; a different account empties it first. */
export async function bindCacheUser(email: string | undefined): Promise<boolean> {
  if (!email) return false;
  try {
    const prev = localStorage.getItem(USER_KEY);
    const changed = !!prev && prev !== email;
    if (changed) await clearReadCache();
    localStorage.setItem(USER_KEY, email);
    return changed;
  } catch {
    /* private mode */
    return false;
  }
}

/** True when `e` means "couldn't reach the server" (vs an HTTP error). */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError;
}

/**
 * Network-first fetch with offline fallback. `doFetch` performs the real
 * request. A 2xx refreshes the cache; 403/404/410 evict the entry (the note
 * is gone or no longer visible); any other HTTP status is returned as-is.
 * Offline or TypeError → the cached response, else the original failure.
 */
export async function readThrough(key: string, doFetch: () => Promise<Response>, revision?: RevisionOf): Promise<Response> {
  const offline = typeof navigator !== "undefined" && !navigator.onLine;
  const mark = cacheMark();
  if (!offline) {
    try {
      const resp = await doFetch();
      if (resp.ok) {
        const body = await resp.text();
        const contentType = resp.headers.get("content-type") ?? "application/json";
        schedulePut(key, body, contentType, mark, revision);
        return new Response(body, { status: resp.status, statusText: resp.statusText, headers: { "content-type": contentType } });
      }
      if (resp.status === 403 || resp.status === 404 || resp.status === 410) void cacheDelete(key);
      // A share link that stopped working (revoked / expired) takes ALL of its cached pages with it.
      if (isLinkKey(key) && [401, 403, 404, 410].includes(resp.status)) void cacheDeleteScope(key.slice(0, key.indexOf("|")));
      return resp;
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      const hit = await cacheGet(key);
      if (hit) return hit2resp(hit);
      throw e;
    }
  }
  const hit = await cacheGet(key);
  if (hit) return hit2resp(hit);
  throw new TypeError("Offline and not cached");
}

function hit2resp(hit: { body: string; contentType: string; stored?: number }): Response {
  // `x-prism-cache-stored`: when this copy was saved on the device (NP-OF-02 "Offline copy from <time>").
  return new Response(hit.body, { status: 200, headers: { "content-type": hit.contentType, "x-prism-cache": "hit", ...(hit.stored ? { "x-prism-cache-stored": String(hit.stored) } : {}) } });
}
