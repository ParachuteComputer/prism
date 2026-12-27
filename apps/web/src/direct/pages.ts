/**
 * Pages over Parachute itself: move, duplicate, Trash, history and files, with no server of
 * Prism's own in between. Core has no "move a tree" or "trash" call, so a group of pages is a
 * row of single writes here, what is inside first and the page itself last: stopping half-way
 * loses nothing, and the same action finishes the rest. Where Core does have the call (history, restore, a batch create
 * that lands whole or not at all, files) that call is used.
 */
import {
  HistoryConflictError, VaultRequestError, toNoteVersion,
  type DuplicateRequest, type DuplicateResult, type MoveRequest, type MoveResult, type Note, type NoteTreeEntry, type NoteVersion, type VaultClient,
} from "@prism/core/shell";
import {
  PagesRequestError, TRASH_META, TRASH_TAG, copyBodyOf, fileExtension, freePagePath, isProtectedPath, isTrashed, isUnder, movedPath, normalizePagePath, pageTitle, parentOf, planSubtreeMove, protectionReason, templateKeepsKey, withoutExtension,
  type TrashListing,
} from "@prism/core/pages";
import { BROKE_OFF, LATE, session, vault } from "./hub";
import { about, saved, savedAlong } from "./offline";
import { toNote, type Rec } from "./records";
import { kept } from "./saves";
import { writer, writers, type Stamp } from "./writers";

type Host = Pick<VaultClient, "getNote" | "listTree" | "listNotes" | "deleteNote">;
type Pages = Required<Pick<VaultClient, "listNoteVersions" | "getNoteVersion" | "restoreNoteVersion" | "movePage" | "duplicatePage" | "trashPage" | "listTrash" | "restoreFromTrash" | "deleteFromTrash" | "uploadAttachment" | "copyAttachments" | "getPageActivity">>;

const ALL = 50_000, BATCH = 500; // the most one batch create takes
/** The vault's own machine word for a refusal (`vault` puts the answer into the message). */
const said = (e: unknown, word: string) => e instanceof VaultRequestError && e.message.includes(`"${word}"`);
/** No answer, or none that says whether it was done. */
const noAnswer = (e: unknown) => !(e instanceof VaultRequestError) || e.status >= 500;
/** A refusal in the words the page dialogs show. */
function refusal(e: unknown): unknown {
  if (!(e instanceof VaultRequestError)) return e;
  if (said(e, "path_conflict")) return new PagesRequestError(409, "path_conflict", "A page with that name already exists there.");
  if (e.status === 409) return new PagesRequestError(409, "conflict", "This page changed meanwhile. Look at it again, then retry.");
  if (e.status === 404) return new PagesRequestError(404, "not_found", "This page was deleted.");
  if (e.status === 401 || e.status === 403) return new PagesRequestError(e.status, "forbidden", "You don’t have permission to change this page.");
  if (e.status === 413) return new PagesRequestError(413, "too_large", "These pages are too much for one request to the vault.");
  return new PagesRequestError(e.status, "vault", noAnswer(e) ? "The vault gave no clear answer. It may have been done: look among the pages and in the Trash before you try again." : "The vault did not take this change.");
}
const words = async <T,>(work: Promise<T>): Promise<T> => { try { return await work; } catch (e) { throw refusal(e); } };

/** A record id as Core wants one from a client: a ULID. */
function ulid(): string {
  const A = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = Date.now(), head = "";
  for (let i = 0; i < 10; i++) { head = A[time % 32] + head; time = Math.floor(time / 32); }
  return head + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => A[b % 32]).join("");
}

// ── files ───────────────────────────────────────────────────────────────────
const FILE = /\/api\/storage\/(\d{4}-\d{2}-\d{2}\/[A-Za-z0-9_-][A-Za-z0-9._-]*)/g;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", webm: "video/webm", mp4: "video/mp4" };
interface FileRow { path: string; mimeType?: string; fields?: { original_name?: string } }

interface Plan { rows: number; skipped: number; root: { id: string; path: string }; sources: string[]; records: Array<{ id: string; path: string; body: string; fields: Record<string, unknown>; tags: string[] }>; files: string[] }
/** What each "Duplicate" click is making: sending it again can only finish that copy. */
const plans = new Map<string, Plan>();
/** Kept on a copy although a template would lose them: they say what the page is, not whose it was. */
const COPY_KEEPS = new Set(["title", "prism_order", "prism_visibility", "prism_creator", "prism_template_tags", "prism_template_props"]);

export function pagesOver(client: Host): Pages {
  const now = (id: string): Promise<Note> => words(client.getNote(id, { fresh: true }));
  /** The first look, before anything is written. */
  const live = (id: string): Promise<Note> => client.getNote(id, { fresh: true }).catch((e) => { throw e instanceof VaultRequestError && noAnswer(e) ? new PagesRequestError(e.status, "vault", "The vault did not answer, so nothing was done just now.") : refusal(e); });
  /** The pages trashed together with `id`. */
  const group = (rows: Note[], id: string) => rows.filter((r) => r.id !== id && r.metadata?.[TRASH_META.root] === id).map((r) => r.id);
  const trashed = async () => (await client.listNotes({ tag: TRASH_TAG, limit: ALL, lean: true })).filter(isTrashed);

  async function plan(id: string, withSubpages: boolean): Promise<Plan> {
    const page = await live(id);
    if (!page.path) throw new PagesRequestError(400, "no_path", "This page has no location.");
    const from = page.path, tree = await client.listTree();
    const below = withSubpages ? tree.filter((t) => isUnder(t.path, from) && !isTrashed(t)) : [];
    // A database's rows are the pages that carry its tags. A copied row would stand in the first database too, so rows stay out, with what is inside them.
    const databases: Array<{ path: string; tags: string[] }> = [], rows: string[] = [], copying: string[] = [];
    let skipped = 0;
    const source = (path: string, fields: Note["metadata"]) => { const tags = (fields?.prism_database as { source?: { tags?: unknown } } | undefined)?.source?.tags; if (Array.isArray(tags) && tags.length) databases.push({ path, tags: tags.map(String) }); };
    source(from, page.metadata);
    for (const t of below.sort((a, b) => (a.path! < b.path! ? -1 : 1))) {
      if (databases.some((d) => isUnder(t.path, d.path) && d.tags.every((x) => t.tags?.includes(x)))) rows.push(t.path!);
      else if (rows.some((p) => isUnder(t.path, p))) skipped++;
      else { copying.push(t.id); source(t.path!, t.metadata ?? null); }
    }
    if (copying.length + 1 > BATCH) throw new PagesRequestError(413, "too_large", `This page has ${copying.length} sub-pages. At most ${BATCH - 1} can be duplicated at once.`);
    const sources = [page];
    for (const one of copying) sources.push(await live(one));
    // The name is one path segment, and a file keeps the ending that says what it is.
    const ending = fileExtension(from.split("/").pop()!);
    const target = freePagePath(parentOf(from), `${pageTitle(from, page.metadata).replace(/\s*[/\\]+\s*/g, "-")} (copy)`, tree.map((t) => t.path && withoutExtension(t.path))).path + ending;
    const ids = new Map(sources.map((s) => [s.id, ulid()]));
    const paths = new Map(sources.map((s) => [s.path!, target + s.path!.slice(from.length)]));
    const links = { markdown: true, pageId: (x: string) => ids.get(x), path: (x: string) => paths.get(x) };
    const records = sources.map((s) => {
      const root = s === page, fields = Object.fromEntries(Object.entries(s.metadata ?? {}).filter(([k, v]) => COPY_KEEPS.has(k) || templateKeepsKey(k, v)));
      if (root) { delete fields.prism_order; if (typeof fields.title === "string") fields.title = `${fields.title} (copy)`; }
      return { id: ids.get(s.id)!, path: paths.get(s.path!)!, body: (s.content ?? "") && copyBodyOf(s, links), fields, tags: (s.tags ?? []).filter((t) => t !== TRASH_TAG) };
    });
    const files = records.filter((r) => (r.body + JSON.stringify(r.fields)).includes("/api/storage/")).map((r) => r.id);
    return { rows: rows.length, skipped, root: { id: records[0]!.id, path: target }, sources: sources.map((s) => s.id), records, files };
  }

  const pages: Pages = {
    // ── history ───────────────────────────────────────────────────────────────
    listNoteVersions: async (id, { limit = 50, offset = 0 } = {}) => {
      // A row is the page before a change, stamped by whoever made that change: who wrote a row stands on the one before it. So one more.
      const size = Math.min(199, limit), page = await about<{ versions: Row[]; total: number }>(id, "GET", `/versions?limit=${size + 1}&offset=${offset}`);
      const names = await writers(page.versions.map((v) => v.via));
      return { versions: page.versions.slice(0, size).map((v, i) => ({ ...version(v), writer: writer(page.versions[i + 1], names) })), total: page.total };
    },
    /** Who wrote the page as it is now. (Comments and shares need a Prism Server.) */
    getPageActivity: async (id) => {
      const r = await about<Rec & { lastUpdatedBy?: string; lastUpdatedVia?: string }>(id, "GET", "?include_body=false");
      return { comments: [], shares: [], sharesVisible: false, lastEditor: writer({ actor: r.lastUpdatedBy, via: r.lastUpdatedVia }, await writers([r.lastUpdatedVia])), createdAt: r.createdAt, updatedAt: r.updatedAt ?? null };
    },
    getNoteVersion: async (id, ix) => version(await about<Row>(id, "GET", `/versions/${ix}`)),
    restoreNoteVersion: async (id, ix, ifUpdatedAt) => {
      try { return await saved(async () => toNote(await about<Rec>(id, "POST", "/restore", { version_ix: ix, if_updated_at: ifUpdatedAt }))); }
      catch (e) { throw e instanceof VaultRequestError && e.status === 409 ? new HistoryConflictError() : e; }
    },

    // ── move ──────────────────────────────────────────────────────────────────
    /**
     * What is inside goes first, the page itself last: until everything has moved, the page stands where it was,
     * and the same move asked for again takes the rest. Nothing to remember. (Somebody who sends the page
     * elsewhere instead, after being told it is half moved, leaves what had gone where it went, in the tree.) (`moveId` in "Finish move" is simply where the page is going.) Core repairs `[[links]]`.
     */
    movePage: async (id, request: MoveRequest): Promise<MoveResult> => {
      const [root, tree] = await Promise.all([live(id), client.listTree()]);
      if (!root.path) throw new PagesRequestError(400, "bad_request", "This page has no location to move.");
      const reason = protectionReason(root);
      if (reason) throw new PagesRequestError(403, "protected", reason);
      // Judged once, here: the links Core repairs in this page while its sub-pages move give it newer revisions.
      if (request.ifUpdatedAt && root.updatedAt && request.ifUpdatedAt !== root.updatedAt) throw new PagesRequestError(409, "conflict", "This page changed meanwhile. Look at it again, then retry.");
      const from = root.path, target = request.moveId || normalizePagePath(request.newPath ?? movedPath(from, request.newParentPath ?? ""));
      if (!target) throw new PagesRequestError(400, "bad_request", "That name can’t be used for a page.");
      if (from === target) { if (request.moveId) return { ok: true, path: target, moved: [] }; throw new PagesRequestError(400, "no_change", "The page is already there."); }
      if (isUnder(target, from)) throw new PagesRequestError(400, "into_own_subtree", "A page can’t move inside itself.");
      if (isProtectedPath(target)) throw new PagesRequestError(403, "protected", "That location is kept in sync by an integration.");
      const steps = planSubtreeMove([{ id, path: from }, ...tree.filter((t) => t.id !== id)], from, target, id).reverse();
      const moving = new Set(steps.map((s) => s.id)), goal = new Set(steps.map((s) => s.to.toLowerCase()));
      const clash = tree.find((t) => t.path && !moving.has(t.id) && goal.has(t.path.toLowerCase())); // the vault itself would allow "Plan" beside "plan"
      if (clash) throw new PagesRequestError(409, "path_conflict", `A page already exists at ${clash.path}.`);
      const moved: MoveResult["moved"] = [];
      for (const s of steps) {
        try { await savedAlong(s.id, () => about<Rec>(s.id, "PATCH", "", { path: s.to, force: true })); }
        catch (e) {
          const unclear = noAnswer(e); // the answer was lost, not necessarily the move: look
          if (!unclear || (await client.getNote(s.id, { fresh: true }).catch(() => null))?.path !== s.to) {
            const why = refusal(e);
            if (!moved.length && !unclear) throw why;
            return { ok: false, path: target, moved, partial: { failed: { id: s.id, from: s.from, to: s.to, reason: why instanceof PagesRequestError ? why.code : "failed" }, resume: { moveId: target, newPath: target }, remaining: steps.length - moved.length } };
          }
        }
        moved.push({ id: s.id, from: s.from, to: s.to });
      }
      return { ok: true, path: target, moved };
    },

    // ── duplicate ─────────────────────────────────────────────────────────────
    /** One batch create: the whole copy is there, or none of it. Its links already point inside it. */
    duplicatePage: async (id, { requestId, withSubpages = true }: DuplicateRequest): Promise<DuplicateResult> => {
      const p = plans.get(requestId) ?? (await plan(id, withSubpages));
      plans.set(requestId, p);
      const typing = new Set(kept().waiting.map((w) => w.note.id));
      try { await vault("POST", "/records", { records: p.records }); }
      catch (e) {
        if (e instanceof VaultRequestError && e.status === 409 && e.message.endsWith(BROKE_OFF)) throw new VaultRequestError(LATE, "The vault's answer broke off."); // perhaps the word that the copy is there: asked again with the same ids
        // Our own ids are taken: the first answer was lost, the copy is there.
        if (!said(e, "id_conflict")) { if (e instanceof VaultRequestError && e.status < 500) plans.delete(requestId); throw refusal(e); }
        await now(p.root.id);
      }
      plans.delete(requestId);
      const pending: string[] = [];
      for (const copy of p.files) { const done = await pages.copyAttachments(copy).catch(() => null); if (!done || done.errors) pending.push(copy); }
      return {
        ok: true, id: p.root.id, path: p.root.path, title: pageTitle(p.root.path), created: p.records.length, remaining: 0, skipped: p.skipped, rows: p.rows, droppedTags: 0,
        privateKept: p.records.filter((r) => r.fields.prism_visibility === "private").length, sharingKept: 0, uncleaned: 0, liveIncomplete: p.sources.some((s) => typing.has(s)), filesPending: pending, filesFailed: 0,
      };
    },

    // ── Trash ─────────────────────────────────────────────────────────────────
    /**
     * Prism's Trash is a tag, not Core's delete: a deleted record keeps its text in history but
     * loses its files at once, so nothing would be left to restore them from. One write per page
     * (tag and notes together), what is inside first: stopped half-way, the page is still there
     * and doing it again finishes.
     */
    trashPage: async (id) => {
      const [root, tree] = await Promise.all([live(id), client.listTree()]);
      if (isTrashed(root)) return { rootId: id, trashed: [] };
      const inside = tree.filter((t) => t.id !== id && !!root.path && isUnder(t.path, root.path) && !isTrashed(t));
      const all: Array<Pick<NoteTreeEntry, "id" | "path" | "tags">> = [...inside, root];
      const reason = all.map((n) => protectionReason(n)).find(Boolean);
      if (reason) throw new PagesRequestError(403, "protected", reason);
      const when = new Date().toISOString();
      let gone = 0;
      for (const n of all) try { await savedAlong(n.id, () => about<Rec>(n.id, "PATCH", "", { tags: { add: [TRASH_TAG] }, fields: { [TRASH_META.at]: when, [TRASH_META.by]: session()?.user ?? null, [TRASH_META.root]: id, [TRASH_META.path]: n.path }, force: true })); gone++; }
        catch (e) {
          const why = refusal(e);
          throw gone ? new PagesRequestError(503, "partial", `${gone} of ${all.length} pages went to the Trash. ${noAnswer(e) || !(why instanceof Error) ? "Then the vault stopped answering: move this page to Trash again to finish." : `Then: ${why.message}`}`) : why;
        }
      return { rootId: id, trashed: all.map((n) => n.id) };
    },
    listTrash: async (query = ""): Promise<TrashListing> => {
      const rows = await trashed(), ids = new Set(rows.map((r) => r.id)), q = query.trim().toLowerCase();
      const items = rows
        .filter((r) => { const root = r.metadata?.[TRASH_META.root]; return !root || root === r.id || !ids.has(String(root)); })
        .filter((r) => !q || (r.path ?? "").toLowerCase().includes(q))
        .map((r) => ({ id: r.id, path: r.path, title: pageTitle(r.path, r.metadata), trashedAt: (r.metadata?.[TRASH_META.at] as string | undefined) ?? null, trashedBy: null, descendants: group(rows, r.id).length, canRestore: true, canDelete: true }))
        .sort((a, b) => (b.trashedAt ?? "").localeCompare(a.trashedAt ?? ""));
      return { items, total: items.length, retentionDays: 0, autoPurge: false };
    },
    /** The page first: stopped half-way, what is left stands in the Trash as pages of its own. */
    restoreFromTrash: async (id) => {
      const all = [id, ...group(await trashed(), id)];
      const clear = Object.fromEntries(Object.values(TRASH_META).map((k) => [k, null]));
      for (const one of all) await words(savedAlong(one, () => about<Rec>(one, "PATCH", "", { tags: { remove: [TRASH_TAG] }, fields: clear, force: true })));
      return { restored: all };
    },
    /** The vault's real delete, only for what is in the Trash now. (Its history still keeps the text; erasing that is the vault owner's own command.) */
    deleteFromTrash: async (id) => {
      if (!isTrashed(await live(id))) throw new PagesRequestError(409, "not_in_trash", "Move the page to Trash first.");
      const all = [...group(await trashed(), id), id];
      for (const one of all) await words(client.deleteNote(one));
      return { deleted: all };
    },

    // ── files ─────────────────────────────────────────────────────────────────
    /** The bytes first, then the row that ties them to the page; the page itself names the file by the vault's own address. */
    uploadAttachment: async (id, file) => {
      const form = new FormData();
      form.append("file", file, file.name);
      const up = await vault<{ path: string; size: number; mimeType: string; original_name?: string }>("POST", "/storage/upload", form);
      const row = await about<{ id: string }>(id, "POST", "/attachments", { path: up.path, mimeType: up.mimeType, original_name: up.original_name ?? file.name });
      return { id: row.id, url: `/api/storage/${up.path}`, name: file.name, mimeType: up.mimeType, size: up.size };
    },
    /** A copy names the same files: tie them to it too, and they stay when the first page goes. */
    copyAttachments: async (id) => {
      const page = await live(id), named = new Set([...(page.content + JSON.stringify(page.metadata ?? {})).matchAll(FILE)].map((m) => m[1]!));
      const mine = new Set((await about<FileRow[]>(id, "GET", "/attachments")).map((f) => f.path));
      let copied = 0, errors = 0;
      for (const path of named) {
        if (mine.has(path)) continue;
        const name = path.slice(path.indexOf("/") + 1);
        try { await about(id, "POST", "/attachments", { path, mimeType: MIME[name.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" }); copied++; }
        catch { errors++; }
      }
      return { copied, failed: 0, skipped: 0, errors, more: false };
    },
  };
  return pages;
}

/** A version as `/api/records/:id/versions` answers it: a record's words, not a note's. */
interface Row extends Stamp { body?: string | null; fields?: Record<string, unknown> | null; [k: string]: unknown }
const version = ({ body, fields, actor: _actor, via: _via, ...rest }: Row): NoteVersion => // the stamps are ids: “writer” says them in words
  toNoteVersion({ ...rest, metadata: fields, ...(body === undefined ? {} : { content: body }) });
