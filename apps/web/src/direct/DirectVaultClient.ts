/** Prism's data seam over Parachute's own HTTP API (`/api/records`, 0.9.1+), as the signed-in person. */
import { LIST_DEFAULT_LIMIT, VaultRequestError, type Note, type NoteTreeEntry, type VaultClient, type VaultGraph, type VaultLink } from "@prism/core/shell";
import { cacheMark } from "../offline/readCache";
import { moved, scope, stay, vault } from "./hub";
import { about, current, forgetPage, hold, keepPage, type Hold, onlyThese, pageKey, readOr, readPage, standing } from "./offline";
import { pagesOver } from "./pages";
import { toNote, type Rec } from "./records";
import { kept, park, save, unsent } from "./saves";

const PAGE = 1000; // the most one list call returns
const query = (q: Record<string, string | number | boolean | undefined>) => `?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`;
/** What each page looked like when last read: the base for editors that don't name their own. Under who read it, where and
 *  with what access, like the kept pages, and with the cache's generation: once that was cleared, the text counts for nothing. */
const seen = new Map<string, { note: Note; at: number; generation: string }>();
const before = (id: string, whose = scope()): Note | undefined => { const last = seen.get(`${whose}|${id}`); return last && (last.generation === cacheMark().generation ? last.note : { ...last.note, content: "" }); };
function see({ at, mark }: Hold, note: Note, asked = mark.at): Note {
  const key = `${at}|${note.id}`, now = cacheMark().generation, last = seen.get(key), counts = last?.generation === now;
  if (counts && last!.at > asked && last!.note.updatedAt! > note.updatedAt!) return last!.note; // an answer from before a save may land after it
  if (!counts || mark.generation === now) seen.set(key, { note, at: Date.now(), generation: mark.generation });
  return note;
}
/** This device just wrote it. `held`: taken when the write began, not when it ends. */
const remember = (held: Hold, note: Note) => { see(held, note); void keepPage(held, note); return note; };

async function list(filters: Record<string, string | boolean | undefined>, limit: number, offset = 0): Promise<Rec[]> {
  const rows: Rec[] = [];
  while (rows.length < limit) {
    const size = Math.min(PAGE, limit - rows.length);
    const page = await vault<Rec[]>("GET", `/records${query({ ...filters, sort: "desc", limit: size, offset: offset + rows.length })}`);
    rows.push(...page);
    if (page.length < size) break;
  }
  return rows;
}
/** Prism says "tag" for both; the vault keeps types and plain tags apart and refuses the wrong word. */
const byTag = async (tag: string | undefined, filters: Record<string, string | boolean | undefined>, limit: number, offset?: number) => {
  if (!tag) return list(filters, limit, offset);
  try { return await list({ ...filters, tag }, limit, offset); }
  catch (e) { if (e instanceof VaultRequestError && e.status === 422) return list({ ...filters, type: tag }, limit, offset); throw e; }
};

type LinkItem = { id?: string; relationship: string; fields?: unknown };
async function linksOf(id: string, direction: "out" | "in"): Promise<VaultLink[]> {
  const out: VaultLink[] = [];
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const r: { links?: { items: LinkItem[]; next_offset?: number } } = await about(id, "GET", query({ include_body: false, include_links: JSON.stringify({ direction, limit: 100, offset }) }));
    for (const l of r.links?.items ?? []) if (l.id) out.push({ sourceId: direction === "out" ? id : l.id, targetId: direction === "out" ? l.id : id, relationship: l.relationship, metadata: l.fields });
    offset = r.links?.next_offset;
  }
  return out;
}
async function graph(): Promise<VaultGraph> {
  const g = await vault<VaultGraph>("GET", `/records${query({ format: "graph", include_links: true, limit: PAGE })}`);
  return { nodes: g.nodes, edges: g.edges };
}
async function tree(): Promise<NoteTreeEntry[]> {
  const rows: NoteTreeEntry[] = [];
  for (let cursor = ""; ;) {
    const page = await vault<{ records: Rec[]; next_cursor: string }>("GET", `/records${query({ cursor, limit: PAGE, include_body: false })}`);
    rows.push(...page.records.map((r) => { const { id, path, tags, metadata, updatedAt } = toNote(r); return { id, path, tags, metadata, updatedAt }; }));
    if (page.records.length < PAGE) return rows;
    cursor = page.next_cursor;
  }
}
const patch = (id: string, body: Record<string, unknown>) => about<Rec>(id, "PATCH", "", body);

const records: VaultClient = {
  scope,
  pageFormat: "markdown",

  listNotes: async (f) => (await current(() => standing(() => byTag(f?.tag, { path_prefix: f?.path, include_body: !f?.lean }, f?.limit ?? LIST_DEFAULT_LIMIT, f?.offset)))).map(toNote),
  listTree: async () => {
    const asked = Date.now(), { value, kept } = await current(() => readOr("/tree", () => standing(tree)));
    if (!kept) void onlyThese(value.map((r) => r.id), asked);
    return value;
  },
  getNote: async (id, options) => {
    const mine = options?.fresh ? null : unsent(id);
    if (mine) return mine;
    const held = hold();
    if (options?.fresh) return see(held, await readPage(id));
    const { value: read, kept } = await readOr(pageKey(id), () => readPage(id)), value = see(held, read, kept ? 0 : undefined); // a kept copy is no news
    return kept ? { ...value, _offlineCopyAt: kept } as Note : value; // the page says "Offline copy from …"
  },
  createNote: async (p) => remember(hold(), toNote(await vault<Rec>("POST", "/records", { body: p.content, path: p.path, fields: p.metadata, tags: p.tags }))),
  updateNote: async (id, p, options) => {
    if (moved() || (options?.expectedScope !== undefined && options.expectedScope !== scope())) throw new VaultRequestError(403, "You are signed in as somebody else now.");
    const { content, path, metadata } = p;
    let held = hold(), note: Note | undefined;
    if (path !== undefined || metadata !== undefined) note = remember(held, toNote(await patch(id, { path, fields: metadata, ...(p.ifUpdatedAt && content === undefined ? { if_updated_at: p.ifUpdatedAt } : { force: true }) })));
    if (content !== undefined) {
      held = hold();
      const last = before(id) ?? unsent(id) ?? (await directVaultClient.getNote(id));
      const rev = p.ifUpdatedAt ?? last.updatedAt!;
      // No text to compare with means "both sides changed everything": it asks, it never overwrites.
      note = await save(last, content, { rev, body: p.baseContent ?? (rev === last.updatedAt ? last.content : "") });
      if (!(note as { _queued?: boolean })._queued) remember(held, note);
    }
    return note ?? directVaultClient.getNote(id);
  },
  /** `save` has already put a clash on disk; the editor asks only whether its text is safe. Signed out or
   *  somebody else in another tab: the words are kept under the name of the one who typed them. */
  preserveDraft: async (id, content, audience) => {
    if (audience !== scope()) return park(audience, before(id, audience), id, content);
    if (!kept().reviews.some((r) => r.note.id === id && r.mine === content)) throw new Error("This draft is not on the device.");
  },
  hasPendingWrites: async () => kept().waiting.length + kept().reviews.length > 0,
  hasPendingWritesFor: async (id) => [...kept().waiting, ...kept().reviews].some((w) => w.note.id === id),
  deleteNote: async (id) => { const who = scope(); await about(id, "DELETE"); await forgetPage(who, id); },
  search: async (text, tags, limit) => (await byTag(tags?.[0], { search: text, include_body: true }, limit ?? 50)).map(toNote).filter((n) => (tags ?? []).every((t) => n.tags?.includes(t))),

  getTags: async () => (await Promise.all(["/tags", "/types"].map((p) => vault<Array<{ name: string; count: number }>>("GET", p)))).flat().map((t) => ({ tag: t.name, count: t.count })),
  addTags: async (id, tags) => { await patch(id, { tags: { add: tags }, force: true }); },
  removeTags: async (id, tags) => { await directVaultClient.changeTags!(id, { add: [], remove: tags }); },
  changeTags: async (id, { add, remove }) => {
    const types = new Set((await about<Rec>(id, "GET", "?include_body=false")).types ?? []);
    await patch(id, { tags: { add, remove: remove.filter((t) => !types.has(t)) }, types: { remove: remove.filter((t) => types.has(t)) }, force: true });
  },

  getLinks: async (id, relationship) => {
    const all = id ? (await Promise.all([linksOf(id, "out"), linksOf(id, "in")])).flat() : (await graph()).edges.map((e) => ({ sourceId: e.source, targetId: e.target, relationship: e.relationship }));
    return relationship ? all.filter((l) => l.relationship === relationship) : all;
  },
  createLink: async (sourceId, targetId, relationship, metadata) => {
    await patch(sourceId, { links: { add: [{ target: targetId, relationship, metadata }] }, force: true });
    return { sourceId, targetId, relationship, metadata };
  },
  deleteLink: async (sourceId, targetId, relationship) => { await patch(sourceId, { links: { remove: [{ target: targetId, relationship }] }, force: true }); },
  getGraph: graph,

  getStats: async () => { const { stats } = await vault<{ stats: { totalNotes: number; tagCount: number } }>("GET", "/vault?include_stats=true"); return { totalNotes: stats.totalNotes, tagCount: stats.tagCount }; },
  getVaultInfo: async () => { const { name, description } = await vault<{ name: string; description: string | null }>("GET", "/vault"); return { name, description }; },
  updateVaultDescription: async (description) => { await vault("PATCH", "/vault", { description }); return directVaultClient.getVaultInfo(); },
};
/** What moves, copies or trashes a group of pages works from the vault's own list, never from a kept one. */
const all: VaultClient = { ...records, ...pagesOver({ ...records, listTree: tree }) };
/** These judge for themselves whose words they are given, or only look at this device. */
const FREE = ["scope", "updateNote", "preserveDraft", "hasPendingWrites", "hasPendingWritesFor"];
export const directVaultClient = Object.fromEntries(Object.entries(all).map(([name, does]) => [name, typeof does !== "function" || FREE.includes(name) ? does : async (...a: unknown[]) => { stay(); return (does as (...a: unknown[]) => unknown)(...a); }])) as unknown as VaultClient;
