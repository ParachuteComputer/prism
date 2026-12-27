/**
 * Reading without a connection: the list of pages and every page read stay on this device, in the app's
 * one read cache (offline/readCache.ts), under who read them and with what access (`scope()`). The network
 * always comes first. Signing out, connecting anew or losing access empties it; it is never a second truth:
 * edits still name the revision they were typed on, and the vault judges them.
 */
import { VaultRequestError, type Note } from "@prism/core/shell";
import { cacheDelete, cacheDeleteScope, cacheGet, cacheMark, cachePut, clearReadCache, flushPendingCacheWrites, forgetCachedNote, readThrough, reconcileCachedNotes, refusedSince, setProtectedCacheKeys, sweepReadCache } from "../offline/readCache";
import { LATE, scope, session, stay, vault } from "./hub";
import { toNote, type Rec } from "./records";

const JSON_TYPE = "application/json", GONE = [403, 404, 410];
const changedAt = (body: string) => (JSON.parse(body) as Note).updatedAt ?? "";
export const pageKey = (id: string) => `/notes/${encodeURIComponent(id)}`;

/** Ask the vault; with no answer at all, this device's copy, and when it was kept. A refusal is a refusal: what it was about goes from here too. */
export async function readOr<T>(path: string, ask: () => Promise<T>): Promise<{ value: T; kept?: string }> {
  stay(); // nor is another's copy shown
  const at = scope();
  let live: { value: T } | undefined, refused: unknown;
  try {
    const r = await readThrough(`${at}|${path}`, async () => {
      try { live = { value: await ask() }; }
      catch (e) {
        if (e instanceof VaultRequestError && e.status === LATE) throw new TypeError(e.message); // as good as no network
        if (!(e instanceof VaultRequestError) || !GONE.includes(e.status)) throw e;
        refused = e; return new Response(null, { status: e.status });
      }
      if (scope() !== at) throw new VaultRequestError(401, "Signed out."); // while the answer was on its way
      return Response.json(live.value);
    }, path.startsWith("/notes/") ? changedAt : undefined);
    if (refused) throw refused;
    return live ?? { value: (await r.json()) as T, kept: new Date(Number(r.headers.get("x-prism-cache-stored"))).toISOString() };
  } catch (e) {
    if (e instanceof VaultRequestError && e.status === 401) await clearReadCache(); // no access: no copies either, nor the lists beside them (the calendar's, searches)
    throw e;
  } finally { if (scope() !== at) await cacheDeleteScope(at); }
}

/** The vault took the change, but the page was refused meanwhile, so what it answered is not given out. To whoever only wants the page: no clear answer. */
export class Unseen extends VaultRequestError { constructor() { super(LATE, "The change was made. The page could not be read after it."); } }
/** One question to the vault about one page. A refusal takes what this device keeps of it along, whoever asked and why. An answer
 *  asked for before the page was refused is given to nobody: the vault is asked again whether, and how, the page is there now. */
export async function about<T>(id: string, method: "GET" | "POST" | "PATCH" | "DELETE", query = "", body?: unknown): Promise<T> {
  const at = scope(), mark = cacheMark(); let answer: T;
  try { answer = await vault<T>(method, `/records/${encodeURIComponent(id)}${query}`, body); }
  catch (e) {
    // To a POST, "not there" may mean what it names (a version, a file): the page itself is asked.
    if (method === "POST") { if (e instanceof VaultRequestError && GONE.includes(e.status)) await about(id, "GET", "?include_body=false").catch(() => undefined); throw e; }
    // A save refused with 403 says nothing about reading, and a version that isn't there nothing about its page.
    if (e instanceof VaultRequestError && (method !== "GET" ? GONE.slice(1) : query.startsWith("/versions/") ? [403] : GONE).includes(e.status)) await forgetPage(at, id);
    throw e;
  }
  if (method === "DELETE" || query === "/attachments" || !refusedSince(at, id, mark)) return answer; // (of a file only its row comes back)
  if (method === "GET") { const held = hold(), now = await about<T>(id, "GET", query); if (!query) void keepPage(held, toNote(now as Rec)); return now; } // the caller's own mark is from before the refusal
  await about(id, "GET", "?include_body=false").catch(() => { throw new Unseen(); }); return answer; // a change is not made twice
}
export const readPage = async (id: string) => toNote(await about<Rec>(id, "GET"));

/** Who is here and where the cache stands, taken when a write begins: what it brings back is kept only if both still hold. */
export const hold = () => ({ at: scope(), mark: cacheMark() });
export type Hold = ReturnType<typeof hold>;
/** The page as the vault has it now, because this device just wrote it. */
export async function keepPage({ at, mark }: Hold, note: Note): Promise<void> {
  const key = `${at}|${pageKey(note.id)}`, plain = Object.fromEntries(Object.entries(note).filter(([k]) => !k.startsWith("_")));
  if (at && scope() === at && !session()?.ended) await cachePut(key, JSON.stringify(plain), JSON_TYPE, mark, changedAt);
  if (scope() !== at) await cacheDelete(key);
}
/** THE way a save goes to the vault, whoever makes it (typing, a waiting save, an answered question, a tag, an older version put back):
 *  what came back is what this device keeps. */
export async function saved<T extends Note>(send: () => Promise<T>, held = hold()): Promise<T> { const note = await send(); void keepPage(held, note); return note; }
/** The same for a page that goes along with another (a move, the Trash): one that is not kept here is not kept for that. */
export async function savedAlong(id: string, send: () => Promise<Rec>): Promise<void> { const held = hold(), note = toNote(await send()); void cacheGet(`${held.at}|${pageKey(id)}`).then((there) => (there ? keepPage(held, note) : undefined)); }
const others = new BroadcastChannel("prism-direct:refused"); // a tab may have asked for the page before this one was refused it
others.onmessage = (e: MessageEvent<{ at: string; id: string }>) => void forgetHere(e.data.at, e.data.id);
/** The copy of the page, its row in the kept list, and its event in the calendar's own list. */
function forgetHere(at: string, id: string): Promise<void> {
  const listed = `prism:calendar-listing:${at}`, now = localStorage.getItem(listed);
  try { if (now?.includes(id)) { const all = JSON.parse(now) as { events: { vaultNoteId?: string }[] }; localStorage.setItem(listed, JSON.stringify({ ...all, events: all.events.filter((e) => e.vaultNoteId !== id) })); } } catch { localStorage.removeItem(listed); }
  return forgetCachedNote(at, id);
}
export const forgetPage = (at: string, id: string): Promise<void> => { others.postMessage({ at, id }); return forgetHere(at, id); };
/** A list as it stands when it lands, wherever it is kept then: without a page refused meanwhile, … */
export async function standing<T extends { id: string }>(ask: () => Promise<T[]>): Promise<T[]> {
  const at = scope(), mark = cacheMark();
  return (await ask()).filter((r) => !refusedSince(at, r.id, mark));
}
/** … and asked for once more if the cache was cleared while it was on its way. */
export async function current<T>(ask: () => Promise<T>): Promise<T> {
  const { generation } = cacheMark(), answer = await ask();
  return generation === cacheMark().generation ? answer : ask();
}
/** The vault's list is what this person may see now: a page it no longer names is not kept, unless it was kept since the list was asked for. */
export const onlyThese = (ids: Iterable<string>, askedAt: number) => reconcileCachedNotes(scope(), new Set(ids), askedAt);

/** At the start of the app. Nobody signed in: nothing stays, whatever an earlier tab left behind. */
export function startOffline(): void {
  setProtectedCacheKeys([]); // no page is pinned here: the cache may always make room
  let at = scope();
  if (at) void sweepReadCache(); else void clearReadCache();
  // Another tab signed out, or in as somebody else, and perhaps out again: what this one still holds in hand goes too.
  window.addEventListener("storage", () => {
    const was = at; at = scope();
    if (at === was) return;
    // All of it, with the lists beside the pages (calendar, searches). At worst whoever is here now reads a page once more.
    if (!at || was) void clearReadCache();
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && at && scope() === at) void flushPendingCacheWrites(); }); // a phone may end the app now
}
