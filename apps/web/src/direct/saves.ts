/**
 * Page saves without a server in between: send with the revision the text was built on; if the
 * vault says the page moved (409), merge paragraph by paragraph and send again; if both changed
 * the same paragraph, keep both texts on this device and ask. No answer: wait here, on disk.
 * Nothing is ever forced.
 */
import { applyInPlace, discardPendingSaves, editorSaveState, flushPendingSaves, hasUnsentTyping, inferContentType, useUIStore, VaultRequestError, type Note } from "@prism/core/shell";
import { merge3, mergeClean, resolveMerge, type Choice, type Merge } from "@prism/core/merge3";
import { key, LATE, moved, personOf, readsAll, scope, session, whose } from "./hub";
import { about, readPage as read, saved, Unseen } from "./offline";
import { toNote, type Rec } from "./records";
import { noteChanged } from "./live";

interface Base { rev: string; body: string }
export interface Waiting { key: string; note: Note; mine: string; base: Base; problem?: string }
export interface Review { key: string; note: Note; mine: string; base: string; theirs: string; rev: string; from: string; merges: boolean }
interface Kept { waiting: Waiting[]; reviews: Review[] }

const tab = crypto.randomUUID();
export const EMPTY: Kept = { waiting: [], reviews: [] };
const SAVES = "prism-direct:saves:";
const place = () => SAVES + scope();
let shown: { at: string; raw: string | null; kept: Kept } = { at: "", raw: null, kept: EMPTY };
/** Always from disk: another tab may have written. The same object while nothing changed. */
export function kept(at = place()): Kept {
  const raw = localStorage.getItem(at);
  if (raw !== shown.raw || at !== shown.at) shown = { at, raw, kept: raw ? (JSON.parse(raw) as Kept) : EMPTY };
  return shown.kept;
}
const listeners = new Set<() => void>();
export function subscribe(fn: () => void): () => void { listeners.add(fn); window.addEventListener("storage", fn); return () => { listeners.delete(fn); window.removeEventListener("storage", fn); }; }
/** Throws when the device is full: the caller then still holds the text and says so. `at`: whose, fixed before any waiting. */
function keep(at: string, change: (k: Kept) => Kept): void { localStorage.setItem(at, JSON.stringify(change(kept(at)))); listeners.forEach((fn) => fn()); }

/** The kinds Prism opens in its Markdown page editor (Registry.ts). A canvas or a sheet is never merged by paragraph. */
const isText = (note: Note) => ["document", "note", "briefing", "project", "task", "bioregion-entity"].includes(inferContentType(note));
export const mergeOf = (r: Review): Merge => (r.merges ? merge3(r.mine, r.base, r.theirs) : { clean: false, parts: [{ mine: r.mine, base: r.base, theirs: r.theirs }] });

/** Send one text. Returns the page as stored, and kept here; `_merged` when it holds somebody else's edit too. */
const deliver = (at: string, w: Waiting, over = () => false) => saved(() => send(at, w, over));
async function send(at: string, w: Waiting, over: () => boolean): Promise<Note & { _merged?: boolean }> {
  let text = w.mine, rev = w.base.rev;
  // Saved after all (the person typed on until it fitted): an earlier question about it is over.
  const settled = () => { if (kept(at).reviews.some((r) => r.key === w.key)) answered(at, w.key); };
  for (let tries = 0; tries < 5; tries++) {
    if (place() !== at) throw new VaultRequestError(401, "Signed out.");
    if (over()) throw new VaultRequestError(LATE, "Not sent in time.");
    try {
      const note = toNote(await about<Rec>(w.note.id, "PATCH", "", { body: text, if_updated_at: rev }));
      if (!over()) settled(); // given up: a question under this key may be about newer words
      return text === w.mine ? note : { ...note, _merged: true };
    } catch (error) {
      if (error instanceof Unseen) { if (!over()) settled(); return { ...w.note, content: text, updatedAt: rev, ...(text === w.mine ? {} : { _merged: true }) }; } // stored: these are my words, on the revision I knew
      if (!(error instanceof VaultRequestError) || error.status !== 409) throw error;
    }
    const now = await saved(() => read(w.note.id)); // kept: "Keep theirs" sends nothing, and this is the page then
    if (over()) throw new VaultRequestError(LATE, "Not sent in time."); // given up, and sent again since: no question about it from here
    if (now.content === text) settled();
    if (now.content === text) return text === w.mine ? now : { ...now, _merged: true }; // it had landed; only the answer was lost
    const merged = now.content === w.base.body ? w.mine : isText(now) ? mergeClean(w.mine, w.base.body, now.content) : null;
    if (merged === null) {
      const review: Review = { key: w.key, note: { ...now, content: "" }, mine: w.mine, base: w.base.body, theirs: now.content, rev: now.updatedAt!, from: w.base.rev, merges: isText(now) };
      keep(at, (k) => ({ ...k, reviews: [...k.reviews.filter((r) => r.key !== w.key), review] }));
      throw new VaultRequestError(409, "Both sides changed the same paragraph.");
    }
    if (merged === now.content) { settled(); return { ...now, _merged: true }; }
    text = merged; rev = now.updatedAt!;
  }
  throw new VaultRequestError(503, "This page is changing too fast to save. Try again.");
}

export async function save(note: Note, mine: string, base: Base): Promise<Note & { _queued?: boolean; _merged?: boolean }> {
  const at = place(), direct = `${note.id}|${base.rev}|${tab}`;
  const before = [...kept().waiting].reverse().find((w) => w.note.id === note.id);
  const wait = () => {
    keep(at, (k) => {
      // The next save of the same typing replaces the one still waiting, on the same base.
      const last = k.waiting.findIndex((w) => w.note.id === note.id && w.mine === base.body);
      // Still the draft an open question is about? Then it answers to the same key, and settles or replaces that question.
      const same = k.reviews.some((r) => r.key === direct && r.base === base.body) && !k.waiting.some((w) => w.key === direct);
      const entry: Waiting = { key: same ? direct : `${note.id}|${crypto.randomUUID()}`, note: { ...note, content: "" }, mine, base };
      return { ...k, waiting: last >= 0 ? k.waiting.map((w, i) => (i === last ? { ...w, mine } : w)) : [...k.waiting, entry] };
    });
    return { ...note, content: mine, updatedAt: base.rev, _queued: true };
  };
  if (before || !navigator.onLine) { const queued = wait(); if (navigator.onLine) void flush(); return queued; }
  try { return await deliver(at, { key: direct, note, mine, base }); }
  catch (error) {
    if (error instanceof VaultRequestError && error.status === 409) throw error;
    // No answer, no access, a server fault: the text waits on this device, and says why if it can't go.
    const queued = wait();
    if (navigator.onLine) later();
    return queued;
  }
}

/**
 * Words typed by somebody who is no longer the one signed in here: they wait under their own name.
 * What page they were built on is no longer certain, so the send names a revision no page has: the
 * vault then always refuses it, and the person is asked instead of anything being overwritten.
 */
export function park(audience: string, note: Note | undefined, id: string, mine: string): void {
  // One per tab: another tab's words for the same page are other words.
  const entry: Waiting = { key: `${id}|parked|${tab}`, note: { ...(note ?? { id, path: null, metadata: null, createdAt: "", updatedAt: null, tags: null }), content: "" }, mine, base: { rev: "1970-01-01T00:00:00.000Z", body: "" } };
  keep(SAVES + audience, (k) => ({ ...k, waiting: [...k.waiting.filter((w) => w.key !== entry.key), entry] }));
}
/** What waits of this tab's own person, whoever is connected now. */
export const own = () => (whose() !== scope() ? onDisk(SAVES + whose()) : kept());
/** Read past `shown`: that remembers one place, and is what the screen compares with. */
const onDisk = (at: string): Kept => JSON.parse(localStorage.getItem(at) ?? "null") as Kept | null ?? EMPTY;
/** Whose unsent words this device holds, by the audience they belong to (for the sign-in screen). */
export function parkedHere(): Array<{ scope: string; count: number }> {
  return Object.keys(localStorage).filter((k) => k.startsWith(SAVES)).flatMap((k) => { const { waiting, reviews } = onDisk(k), count = waiting.length + reviews.length; return count ? [{ scope: k.slice(SAVES.length), count }] : []; });
}
/** Where my own unsent words from when I had other access here are. */
const elsewhere = () => { const me = scope(); return me ? parkedHere().filter((p) => p.scope !== me && personOf(p.scope) === personOf(me)) : []; };
/** They hold page text, so while I may not read those pages they are counted, not shown. */
export const fromOtherAccess = () => elsewhere().reduce((n, p) => n + p.count, 0);
/** The pages of theirs the vault said I may not read. No answer, or none yet, is not a no. */
let refused = { as: "", ids: new Set<string>() };
const nameOf = (from: string, w: { key: string; mine: string }) => JSON.stringify([from, w.key, w.mine]);
const theirs = () => elsewhere().flatMap((p) => { const { waiting, reviews } = onDisk(SAVES + p.scope); return [...waiting, ...reviews].map((w) => ({ name: nameOf(p.scope, w), id: w.note.id })); });
/** Those that can be let go, each by its place, key and text. */
export const discardable = (): string[] => (refused.as === scope() ? theirs().filter((w) => refused.ids.has(w.id)).map((w) => w.name) : []);
/** Asked once more first: the vault may let me read them by now, and then they are sent. Only what the person agreed to goes. How many of those stayed. */
export async function dropOtherAccess(agreed: string[]): Promise<number> {
  if (readsAll()) await gather();
  else await askAbout(theirs().filter((w) => agreed.includes(w.name)).map((w) => w.id));
  const go = new Set(discardable().filter((n) => agreed.includes(n)));
  for (const p of go.size ? elsewhere() : []) keep(SAVES + p.scope, (k) => ({ waiting: k.waiting.filter((w) => !go.has(nameOf(p.scope, w))), reviews: k.reviews.filter((r) => !go.has(nameOf(p.scope, r))) }));
  void flush(); void gather(); // and about any that came since
  const here = theirs().map((w) => w.name);
  return new Set(agreed.filter((n) => here.includes(n))).size;
}
/** Those of them about pages I may read now join mine, and are judged by the vault like any others. */
function join(from: string, may: (id: string) => boolean): void {
  const more = onDisk(from), mine = place();
  const joined = <T extends { key: string; mine: string; note: Note }>(all: T[], next: T[]) => [...all, ...next.filter((n) => may(n.note.id) && !all.some((a) => a.key === n.key && a.mine === n.mine)).map((n) => (all.some((a) => a.key === n.key) ? { ...n, key: `${n.note.id}|${crypto.randomUUID()}` } : n))];
  // Never in neither place. No room for both: they stay where they are, and are counted.
  try { keep(mine, (k) => ({ waiting: joined(k.waiting, more.waiting), reviews: joined(k.reviews, more.reviews) })); } catch { return; }
  const left = <T extends { key: string; mine: string; note: Note }>(all: T[], gone: T[]) => all.filter((a) => !(may(a.note.id) && gone.some((g) => g.key === a.key && g.mine === a.mine)));
  keep(from, (k) => ({ waiting: left(k.waiting, more.waiting), reviews: left(k.reviews, more.reviews) }));
}
let asking: { as: string; done: Promise<void>; more?: boolean } | undefined;
/** Whoever reads the whole vault gets all of them at once. Held to some types: page by page, as the vault lets me read
 *  each. Asked for again while that is under way (the network is back, more words came): once more when it ends. */
export function gather(): Promise<void> {
  if (moved()) return Promise.resolve(); // the tab of whoever is here now does it
  const as = scope();
  if (readsAll()) { for (const p of elsewhere()) join(SAVES + p.scope, () => true); listeners.forEach((fn) => fn()); return Promise.resolve(); }
  if (asking?.as === as) { asking.more = true; return asking.done; }
  const one: NonNullable<typeof asking> = { as, done: askAbout(theirs().map((w) => w.id)).finally(() => { if (asking !== one) return; asking = undefined; if (one.more && scope() === as) void gather(); }) };
  asking = one; return one.done;
}
/** Three at a time, so the rest of the app keeps connections to the vault. Each is sent as soon as it is mine: one that gets no answer holds up none of the others (three that get none do, for a minute). */
async function askAbout(pages: string[]): Promise<void> {
  const me = scope(), left = [...new Set(pages)]; let silent = false;
  await Promise.all([0, 1, 2].map(async () => {
    for (let id = left.shift(); id !== undefined; id = left.shift()) {
      const page = id, may = await read(page).then(() => true, (e) => (e instanceof VaultRequestError && [403, 404, 410].includes(e.status) ? false : null)); // null: no answer, or a key that wasn't good: not a no
      if (scope() !== me) return;
      silent ||= may === null;
      if (may) { for (const p of elsewhere()) join(SAVES + p.scope, (x) => x === page); void flush(); }
      const ids = new Set(refused.as === me ? refused.ids : []);
      if (may === false) ids.add(page); else ids.delete(page);
      if (session()?.ended) for (const x of left.splice(0)) ids.delete(x); // no use asking about the rest, and no old no counts for them
      refused = { as: me, ids }; listeners.forEach((fn) => fn());
    }
  }));
  if (silent && navigator.onLine && !session()?.ended) later(); // ended by the hub: signing in again asks
  listeners.forEach((fn) => fn()); // nothing left to ask about is news too
}

let again: ReturnType<typeof setTimeout> | undefined, waits = 0;
/** The vault didn't take it just now, and no event will tell us when it will: try again, ever less often. */
const later = () => { again ??= setTimeout(() => { again = undefined; void gather(); void flush(); }, Math.min(300_000, 2_000 * 2 ** waits++)); };
export const REFUSED: Record<number, string> = { 403: "You can’t edit this page any more.", 404: "This page was deleted.", 413: "This page is too big for the vault." };

/** Silence has its own limit (hub.ts). This one is for an answer that keeps coming and never ends: the lock is every tab's.
 *  Should the text still arrive, sending it again finds it there. */
const atMost = <T,>(ms: number, work: (over: () => boolean) => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined, given = false;
  return Promise.race([work(() => given), new Promise<never>((_, no) => { timer = setTimeout(() => { given = true; no(new VaultRequestError(LATE, "Not sent in time.")); }, ms); })]).finally(() => clearTimeout(timer));
};
/** Send what waits, oldest first, one tab at a time. Called when the connection is back. */
export function flush(): Promise<void> {
  return navigator.locks.request("prism-direct:flush", async () => {
    if (moved()) return;
    const at = place(), passed = new Set<string>(); // texts that can't go now; the others still do
    let retry = false;
    for (;;) {
      const next = kept(at).waiting.find((w) => !passed.has(w.key));
      if (!next) { if (retry && navigator.onLine) later(); return; }
      // No key is no page's fault: the others get none either, and each would use up the hub's patience with the same token.
      try { await key(); } catch (error) { if (navigator.onLine && !(error instanceof VaultRequestError && error.status === 401)) later(); return; }
      let done: (Note & { _merged?: boolean }) | null = null;
      try { done = await atMost(15 * 60_000, (over) => deliver(at, next, over)); }
      catch (error) {
        const status = error instanceof VaultRequestError ? error.status : 0;
        if (status === 401) return; // signed out by the hub: signing in again sends it
        if (!status || status === 408 || status === 429 || status >= 500) { if (!navigator.onLine) return; /* back online sends it */ passed.add(next.key); retry = true; continue; } // no answer, a connection that broke off, or an answer that made no sense: the next one may get through
        if (status !== 409) { // the vault said no: the text stays here
          passed.add(next.key);
          const problem = REFUSED[status] ?? `The vault refused this save (${status}).`;
          keep(at, (k) => ({ ...k, waiting: k.waiting.map((w) => (w.key === next.key ? { ...w, problem } : w)) }));
          continue;
        }
      }
      waits = 0; if (again) { clearTimeout(again); again = undefined; later(); } // it takes what waited: the rest is due soon
      // Typed on while this was being sent? What is new was built on the text just delivered. Not
      // delivered (a clash): the base stays, so the longer text clashes too and replaces the question.
      keep(at, (k) => ({ ...k, waiting: k.waiting.flatMap((w) => (w.key !== next.key ? [w] : w.mine === next.mine ? [] : [done ? { ...w, base: { rev: done._merged ? w.base.rev : done.updatedAt!, body: next.mine } } : w])) }));
      noteChanged(next.note.id);
    }
  });
}

/** This device's unsent version of a page, if it has one. */
export const unsent = (id: string): Note | null => {
  const w = [...kept().waiting].reverse().find((x) => x.note.id === id);
  return w ? { ...w.note, content: w.mine, updatedAt: w.base.rev } : null;
};
/** The person lets a text go that the vault won't take. */
export const drop = (key: string) => keep(place(), (k) => ({ ...k, waiting: k.waiting.filter((w) => w.key !== key) }));
/** A question is over. Words typed since may wait under the same key: they stay. */
const answered = (at: string, key: string) => keep(at, (k) => ({ ...k, reviews: k.reviews.filter((r) => r.key !== key) }));
const ifClash = (e: unknown) => { if (!(e instanceof VaultRequestError && e.status === 409)) throw e; };
// A word being composed (an IME, a phone's keyboard) is broken off by a page put in over it: that waits for the whole word.
let composing: EventTarget | null = null, wordEnds: ReturnType<typeof setTimeout> | undefined;
const afterWord = new Set<() => void>();
// The editor reads the finished word a moment after the event (ProseMirror: 20 ms).
const wordOver = () => { clearTimeout(wordEnds); wordEnds = setTimeout(() => { composing = null; for (const fn of [...afterWord]) { afterWord.delete(fn); fn(); } }, 100); };
window.addEventListener("compositionstart", (e) => { clearTimeout(wordEnds); composing = e.target; }, true);
window.addEventListener("compositionend", wordOver, true);
// Its box went away and no end was ever told: whoever goes on somewhere else isn't composing there any more.
window.addEventListener("focusin", (e) => { if (composing && e.target !== composing) wordOver(); }, true);

/** A question about this page is over: an open editor still parked on it goes on from the page as it is now. */
async function catchUp(id: string): Promise<void> {
  const parked = () => editorSaveState(id) === "parked";
  if (!parked()) return;
  // The newest page a question about this one has met.
  const met = () => kept().reviews.filter((q) => q.note.id === id).map((q) => q.key + q.rev).join();
  let now: Note | null, before: string;
  do {
    // Typed on since the question was shown or sent? Those words go their own way: merged, asked about or waiting.
    // Merged: the editor is no longer parked, and the page comes into it around the caret like any other change.
    while (parked() && !composing && hasUnsentTyping(id)) await flushPendingSaves(id).catch(ifClash);
    if (!parked()) return;
    // Read only now: those words may have met a page that had moved on again. Typed on, or asked again, during the read? Once more.
    before = met(); now = await read(id).catch(() => null);
  } while (!composing && (hasUnsentTyping(id) || met() !== before));
  if (!parked()) return;
  if (composing) { afterWord.add(() => void catchUp(id).then(() => noteChanged(id), () => undefined)); return; } // a failed save says so in the editor
  discardPendingSaves(id);
  // Into the open editor, not a new one: whoever is typing again must not lose the caret, and the letters after it.
  if (!now || !applyInPlace(id, now.content, now.updatedAt)) useUIStore.getState().bumpNoteRevision(id);
}
async function close(at: string, review: Review): Promise<void> {
  const id = review.note.id;
  // Only this very text: autosave may put a longer one under the same question at any moment.
  const over = (q: Review) => keep(at, (k) => ({ ...k, reviews: k.reviews.filter((r) => !(r.key === q.key && r.mine === q.mine)) }));
  over(review);
  // A longer one is there already? Judge it against the page as it is now, under a key of its own.
  const longer = kept(at).reviews.find((r) => r.key === review.key);
  if (longer) await deliver(at, { key: `${id}|${crypto.randomUUID()}`, note: longer.note, mine: longer.mine, base: { rev: longer.from, body: longer.base } }).catch(ifClash).then(() => over(longer), () => undefined); // not sent: it stays a question
  await catchUp(id);
  noteChanged(id);
}
/** Give up my side of a question. */
export const dismiss = (review: Review) => close(place(), review);

/** Save the page as the person decided. False: something changed meanwhile, look again. */
export async function decide(review: Review, choices: Choice[]): Promise<boolean> {
  const id = review.note.id, at = place();
  // Words typed since belong in "yours". A clash is the expected answer; any other failure leaves them only in the editor: stop.
  if (editorSaveState(id) === "parked") await flushPendingSaves(id).catch(ifClash);
  if (kept(at).waiting.some((w) => w.key === review.key)) return false; // the longer text waits to be sent: it will ask again
  if (!kept(at).reviews.some((r) => r.key === review.key && r.mine === review.mine && r.theirs === review.theirs)) return false;
  const text = resolveMerge(mergeOf(review), (_c, i) => choices[i]!);
  try { if (text !== review.theirs) await deliver(at, { key: `${id}|${crypto.randomUUID()}`, note: review.note, mine: text, base: { rev: review.rev, body: review.theirs } }); }
  catch (error) { if (!(error instanceof VaultRequestError && error.status === 409)) throw error; } // it moved again: a new question replaces this one
  await close(at, review);
  return true;
}
