/**
 * Pages over Parachute itself: move, duplicate, Trash, history and files, with no server of
 * Prism's own in between. Core has no "move a tree" or "trash" call, so a group of pages is a
 * row of single writes here, in an order where stopping half-way loses nothing and the same
 * action finishes the rest. Where Core does have the call (history, restore, a batch create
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
import { session, vault } from "./hub";
import { toNote, type Rec } from "./records";
import { kept } from "./saves";

type Host = Pick<VaultClient, "getNote" | "listTree" | "listNotes" | "deleteNote">;
type Pages = Required<Pick<VaultClient, "listNoteVersions" | "getNoteVersion" | "restoreNoteVersion" | "movePage" | "duplicatePage" | "trashPage" | "listTrash" | "restoreFromTrash" | "deleteFromTrash" | "uploadAttachment" | "copyAttachments">>;

const at = (id: string) => `/records/${encodeURIComponent(id)}`;
const ALL = 50_000, BATCH = 500; // the most one batch create takes
/** The vault's own machine word for a refusal (`vault` puts the answer into the message). */
const said = (e: unknown, word: string) => e instanceof VaultRequestError && e.message.includes(`"${word}"`);
/** A refusal in the words the page dialogs show. */
function refusal(e: unknown): unknown {
  if (!(e instanceof VaultRequestError)) return e;
  if (said(e, "path_conflict")) return new PagesRequestError(409, "path_conflict", "A page with that name already exists there.");
  if (e.status === 409) return new PagesRequestError(409, "conflict", "This page changed meanwhile. Look at it again, then retry.");
  if (e.status === 404) return new PagesRequestError(404, "not_found", "This page was deleted.");
  if (e.status === 401 || e.status === 403) return new PagesRequestError(e.status, "forbidden", "You don’t have permission to change this page.");
  if (e.status === 413) return new PagesRequestError(413, "too_large", "These pages are too much for one request to the vault.");
  return new PagesRequestError(e.status, "vault", "The vault did not take this change.");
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

interface Plan { rows: number; root: { id: string; path: string }; sources: string[]; records: Array<{ id: string; path: string; body: string; fields: Record<string, unknown>; tags: string[] }>; files: string[] }
/** What each "Duplicate" click is making: sending it again can only finish that copy. */
const plans = new Map<string, Plan>();
/** Kept on a copy although a template would lose them: they say what the page is, not whose it was. */
const COPY_KEEPS = new Set(["title", "prism_order", "prism_visibility", "prism_creator", "prism_template_tags", "prism_template_props"]);

export function pagesOver(client: Host): Pages {
  const live = async (id: string): Promise<Note> => words(client.getNote(id, { fresh: true }));
  /** The pages trashed together with `id`. */
  const group = (rows: Note[], id: string) => rows.filter((r) => r.id !== id && r.metadata?.[TRASH_META.root] === id).map((r) => r.id);
  const trashed = async () => (await client.listNotes({ tag: TRASH_TAG, limit: ALL, lean: true })).filter(isTrashed);

  async function plan(id: string, withSubpages: boolean): Promise<Plan> {
    const page = await live(id);
    if (!page.path) throw new PagesRequestError(400, "no_path", "This page has no location.");
    const from = page.path, tree = await client.listTree();
    const below = withSubpages ? tree.filter((t) => isUnder(t.path, from) && !isTrashed(t)) : [];
    // A database's rows are the pages that carry its tags. A copied row would stand in the first database too, so they stay out.
    const databases: Array<{ path: string; tags: string[] }> = [], left: string[] = [];
    const source = (n: Note) => { const tags = (n.metadata?.prism_database as { source?: { tags?: unknown } } | undefined)?.source?.tags; if (n.path && Array.isArray(tags) && tags.length) databases.push({ path: n.path, tags: tags.map(String) }); };
    const sources = [page];
    source(page);
    for (const t of below.sort((a, b) => (a.path! < b.path! ? -1 : 1))) {
      if (left.some((p) => isUnder(t.path, p)) || databases.some((d) => isUnder(t.path, d.path) && d.tags.every((x) => t.tags?.includes(x)))) { left.push(t.path!); continue; }
      if (sources.length >= BATCH) throw new PagesRequestError(413, "too_large", `This page has more than ${BATCH - 1} sub-pages, the most that can be duplicated at once.`);
      const s = await live(t.id);
      sources.push(s); source(s);
    }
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
    return { rows: left.length, root: { id: records[0]!.id, path: target }, sources: sources.map((s) => s.id), records, files };
  }

  /** Moves whose first answer was lost: where the page came from. */
  const unsure = new Map<string, { from: string; to: string }>();
  const pages: Pages = {
    // ── history ───────────────────────────────────────────────────────────────
    listNoteVersions: async (id, { limit = 50, offset = 0 } = {}) => {
      const page = await vault<{ versions: Row[]; total: number }>("GET", `${at(id)}/versions?limit=${Math.min(200, limit)}&offset=${offset}`);
      return { versions: page.versions.map(version), total: page.total };
    },
    getNoteVersion: async (id, ix) => version(await vault<Row>("GET", `${at(id)}/versions/${ix}`)),
    restoreNoteVersion: async (id, ix, ifUpdatedAt) => {
      try { return toNote(await vault<Rec>("POST", `${at(id)}/restore`, { version_ix: ix, if_updated_at: ifUpdatedAt })); }
      catch (e) { throw e instanceof VaultRequestError && e.status === 409 ? new HistoryConflictError() : e; }
    },

    // ── move ──────────────────────────────────────────────────────────────────
    /** The page first (on the revision the person saw), then what is under it. Core repairs `[[links]]` to each. */
    movePage: async (id, request: MoveRequest): Promise<MoveResult> => {
      const [root, tree] = await Promise.all([live(id), client.listTree()]);
      if (!root.path) throw new PagesRequestError(400, "bad_request", "This page has no location to move.");
      const reason = protectionReason(root);
      if (reason) throw new PagesRequestError(403, "protected", reason);
      // Half done before? The page itself is there already: `moveId` is where the rest still sits.
      let from = request.moveId || root.path;
      const target = request.moveId ? root.path : normalizePagePath(request.newPath ?? movedPath(root.path, request.newParentPath ?? ""));
      if (!target) throw new PagesRequestError(400, "bad_request", "That name can’t be used for a page.");
      // …or its answer never came, and nobody could look: the same move asked for again finishes it.
      const begun = unsure.get(id);
      if (from === target && begun?.to === target) from = begun.from;
      if (from === target) throw new PagesRequestError(400, "no_change", "The page is already there.");
      if (isUnder(target, from)) throw new PagesRequestError(400, "into_own_subtree", "A page can’t move inside itself.");
      if (isProtectedPath(target)) throw new PagesRequestError(403, "protected", "That location is kept in sync by an integration.");
      const steps = planSubtreeMove([{ id, path: root.path }, ...tree.filter((t) => t.id !== id)], from, target, id);
      const moving = new Set(steps.map((s) => s.id)), goal = new Map(steps.map((s) => [s.to.toLowerCase(), s]));
      const clash = tree.find((t) => t.path && !moving.has(t.id) && t.id !== id && goal.has(t.path.toLowerCase())); // the vault itself would allow "Plan" beside "plan"
      if (clash) throw new PagesRequestError(409, "path_conflict", `A page already exists at ${clash.path}.`);
      const moved: MoveResult["moved"] = [];
      for (const s of steps) {
        try { await vault("PATCH", at(s.id), { path: s.to, ...(s.id === id ? { if_updated_at: request.ifUpdatedAt ?? root.updatedAt } : { force: true }) }); }
        catch (e) {
          const unclear = !(e instanceof VaultRequestError) || e.status >= 500;
          if (unclear) {
            // The answer was lost, not necessarily the move: look.
            if ((await client.getNote(s.id, { fresh: true }).catch(() => null))?.path === s.to) { moved.push({ id: s.id, from: s.from, to: s.to }); continue; }
            if (s.id === id) unsure.set(id, { from, to: target });
          }
          if (!moved.length && from === root.path) throw unclear ? new PagesRequestError(503, "unclear", "The vault did not answer, so this page may or may not have moved. Move it again to finish.") : refusal(e);
          const why = refusal(e);
          return { ok: false, path: target, moved, partial: { failed: { id: s.id, from: s.from, to: s.to, reason: why instanceof PagesRequestError ? why.code : "failed" }, resume: { moveId: from, newPath: target }, remaining: steps.length - moved.length } };
        }
        moved.push({ id: s.id, from: s.from, to: s.to });
      }
      unsure.delete(id);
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
        // Our own ids are taken: the first answer was lost, the copy is there.
        if (!said(e, "id_conflict")) { if (e instanceof VaultRequestError && e.status < 500) plans.delete(requestId); throw refusal(e); }
        await live(p.root.id);
      }
      plans.delete(requestId);
      const pending: string[] = [];
      for (const copy of p.files) { const done = await pages.copyAttachments(copy).catch(() => null); if (!done || done.errors) pending.push(copy); }
      return {
        ok: true, id: p.root.id, path: p.root.path, title: pageTitle(p.root.path), created: p.records.length, remaining: 0, skipped: 0, rows: p.rows, droppedTags: 0,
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
      for (const n of all) try { await vault("PATCH", at(n.id), { tags: { add: [TRASH_TAG] }, fields: { [TRASH_META.at]: when, [TRASH_META.by]: session()?.user ?? null, [TRASH_META.root]: id, [TRASH_META.path]: n.path }, force: true }); gone++; }
        catch (e) { throw gone ? new PagesRequestError(503, "partial", `${gone} of ${all.length} pages went to the Trash before the vault stopped answering. Move this page to Trash again to finish.`) : refusal(e); }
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
      for (const one of all) await words(vault("PATCH", at(one), { tags: { remove: [TRASH_TAG] }, fields: clear, force: true }));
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
      const row = await vault<{ id: string }>("POST", `${at(id)}/attachments`, { path: up.path, mimeType: up.mimeType, original_name: up.original_name ?? file.name });
      return { id: row.id, url: `/api/storage/${up.path}`, name: file.name, mimeType: up.mimeType, size: up.size };
    },
    /** A copy names the same files: tie them to it too, and they stay when the first page goes. */
    copyAttachments: async (id) => {
      const page = await live(id), named = new Set([...(page.content + JSON.stringify(page.metadata ?? {})).matchAll(FILE)].map((m) => m[1]!));
      const mine = new Set((await vault<FileRow[]>("GET", `${at(id)}/attachments`)).map((f) => f.path));
      let copied = 0, errors = 0;
      for (const path of named) {
        if (mine.has(path)) continue;
        const name = path.slice(path.indexOf("/") + 1);
        try { await vault("POST", `${at(id)}/attachments`, { path, mimeType: MIME[name.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" }); copied++; }
        catch { errors++; }
      }
      return { copied, failed: 0, skipped: 0, errors, more: false };
    },
  };
  return pages;
}

/** A version as `/api/records/:id/versions` answers it: a record's words, not a note's. */
interface Row { body?: string | null; fields?: Record<string, unknown> | null; [k: string]: unknown }
const version = ({ body, fields, ...rest }: Row): NoteVersion => toNoteVersion({ ...rest, metadata: fields, ...(body === undefined ? {} : { content: body }) });
