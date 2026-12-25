/**
 * Comments and suggested edits where they are records beside the page (`VaultClient.pageComments`):
 * the same sidebar, cards and marks the live document has, fed from the records. The page's own text
 * is never touched, except when somebody accepts a suggestion.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Extension, type Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { X } from "lucide-react";
import type { Thread } from "../../editor/comments";
import { createTextQuoteSelector, resolveTextQuoteSelector, type TextQuoteSelector } from "../../lib/comments/anchors";
import { COMMENT_TAG, threadsOf, type NewPageComment, type PageComment, type PageComments } from "../../lib/comments/pageComments";
import { CommentsRowButton, CommentsSidebar, type CommentCommandActions } from "./CommentsSidebar";
import { PageDiscussion } from "./PageDiscussion";

// ── the marks ───────────────────────────────────────────────────────────────

type Place = { id: string; from: number; to: number; suggestion: boolean; /** The same words, but nothing around them says so. */ guess?: boolean };
const marks = new PluginKey<Place[]>("recordComments");
const moved = (p: Place, tr: Transaction): Place => ({ ...p, from: tr.mapping.map(p.from, 1), to: tr.mapping.map(p.to, -1) });
/** Draws where the open comments belong. Decorations only: nothing of it is in the page. */
export const RecordCommentMarks = Extension.create<{ onActivate: (id: string) => void }>({
  name: "recordCommentMarks",
  addOptions: () => ({ onActivate: () => undefined }),
  addProseMirrorPlugins() {
    const { onActivate } = this.options;
    return [new Plugin<Place[]>({
      key: marks,
      state: {
        init: () => [],
        apply: (tr, old) => (tr.getMeta(marks) as Place[] | undefined) ?? (tr.docChanged ? old.map((p) => moved(p, tr)).filter((p) => p.from < p.to) : old),
      },
      props: {
        decorations: (state) => DecorationSet.create(state.doc, (marks.getState(state) ?? []).map((p) => Decoration.inline(p.from, p.to, { class: p.suggestion ? "prism-comment-anchor prism-comment-anchor-suggestion" : "prism-comment-anchor", "data-thread": p.id }))),
        handleClick: (_view, _pos, event) => { const id = (event.target as HTMLElement | null)?.closest?.("[data-thread]")?.getAttribute("data-thread"); if (id) onActivate(id); return false; },
      },
    })];
  },
});

/** The page's words between two places, said as the anchors say them (lib/comments/anchors.ts). */
const wordsAt = (doc: Node, from: number, to: number) => doc.textBetween(from, to, "\n", (n) => (n.type.name === "hardBreak" ? "\n" : "\ufffc"));
/** Where a comment's words stand. `sure`: beside enough of what stood around them, so not just the same word elsewhere. */
function placeOf(doc: Node, { id, anchor, replacement }: PageComment, sure: boolean): Place | null {
  const at = anchor && resolveTextQuoteSelector(doc, anchor);
  if (!at || (sure && at.near < Math.min(8, (anchor.prefix ?? "").length + (anchor.suffix ?? "").length))) return null;
  return { id, from: at.from, to: at.to, suggestion: replacement !== undefined, guess: !sure };
}
const stands = (doc: Node, p: Place | undefined, c: PageComment) => !!p && !p.guess && wordsAt(doc, p.from, p.to) === c.anchor?.exact;
/** Words of one paragraph and nothing else: a chip or a locked part can't be typed anew. */
function onlyWords(editor: Editor): boolean {
  const { $from, $to, from, to } = editor.state.selection;
  return $from.parent.isTextblock && $from.sameParent($to) && !wordsAt(editor.state.doc, from, to).includes("\ufffc");
}
/** The edit that puts the new words in and leaves what stays the same alone, chips and bold included; null = it is more than words of one paragraph. */
function rewrite(state: EditorState, { from, to }: Place, now: string, wanted: string): Transaction | null {
  const { parent } = state.doc.resolve(from), code = parent.type.spec.code;
  if (!parent.isTextblock || !state.doc.resolve(from).sameParent(state.doc.resolve(to))) return null;
  // Line ends Markdown can hold: one at a time, between words, and none in a heading.
  let next = code ? wanted : parent.type.name === "heading" ? wanted.replace(/\s*\n\s*/g, " ") : wanted.replace(/[ \t]*\n\s*/g, "\n");
  if (!code && !now.startsWith("\n")) next = next.replace(/^\n/, "");
  if (!code && !now.endsWith("\n")) next = next.replace(/\n$/, "");
  const half = (s: string, i: number) => /[\udc00-\udfff]/.test(s[i] ?? ""); // never through the middle of an emoji
  let a = 0, z = 0;
  while (a < now.length && a < next.length && now[a] === next[a]) a++;
  while (a && (half(now, a) || half(next, a))) a--;
  while (z < now.length - a && z < next.length - a && now[now.length - 1 - z] === next[next.length - 1 - z]) z++;
  while (z && (half(now, now.length - z) || half(next, next.length - z))) z--;
  const come = next.slice(a, next.length - z);
  if (`${now.slice(a, now.length - z)}${come}`.includes("\ufffc")) return null;
  const start = state.doc.resolve(from + a), end = state.doc.resolve(to - z), { schema } = state;
  const signs = (start.pos === end.pos ? null : start.marksAcross(end)) ?? start.marks(), lines = code ? [come] : come.split("\n");
  return state.tr.replaceWith(start.pos, end.pos, lines.flatMap((line, i) => [...(i ? [schema.nodes.hardBreak!.create({ soft: "" })] : []), ...(line ? [schema.text(line, signs)] : [])]));
}

// ── the panel ───────────────────────────────────────────────────────────────

const ME = { name: "You", color: "#475569" };
const said = (e: unknown) => (e instanceof TypeError ? "No connection. Your words are still here." : e instanceof Error && e.message ? e.message : "That didn’t go through. Try again.");
interface Draft { kind: "comment" | "suggest"; anchor: TextQuoteSelector; top: number; left: number }

/** What a page's editor needs: a button for its row, what the selection toolbar calls, and the panel itself. */
export function useRecordComments({ store, noteId, editor, editable, phone, touch, clicked }: { store: PageComments | undefined; noteId: string; editor: Editor | null; editable: boolean; phone: boolean; touch: boolean; /** What a click on a mark calls (the marks are made before the editor is). */ clicked: { current: (id: string) => void } }) {
  const queries = useQueryClient();
  // A list by tag, as far as live updates go: a comment written anywhere refreshes it.
  const key = useMemo(() => ["vault", "notes", { tag: COMMENT_TAG, comments: noteId }], [noteId]);
  const { data } = useQuery({ queryKey: key, queryFn: () => store!.list(noteId), enabled: !!store });
  const all = useMemo<PageComment[]>(() => data ?? [], [data]), threads = useMemo(() => threadsOf(all), [all]);
  const [open, setOpen] = useState(false), [focused, setFocused] = useState<string | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  clicked.current = (id) => { setOpen(true); setFocused(id); };

  useEffect(() => {
    if (!editor || editor.isDestroyed || !marks.get(editor.state)) return;
    const here = all.filter((c) => c.status === "open" && c.anchor);
    /** A mark moves with the text. One that lost its words, or some of them, looks for them first. */
    const place = () => {
      if (editor.isDestroyed) return;
      const { doc } = editor.state, old = marks.getState(editor.state) ?? [];
      const places = here.flatMap((c) => { const was = old.find((p) => p.id === c.id); return (stands(doc, was, c) ? was : placeOf(doc, c, true) ?? was ?? (c.replacement === undefined ? placeOf(doc, c, false) : null)) ?? []; });
      if (places.length !== old.length || places.some((p, i) => p !== old[i])) editor.view.dispatch(editor.state.tr.setMeta(marks, places).setMeta("addToHistory", false));
    };
    place();
    // Words can come back (an undo), or stand in a list that was replaced as a whole by somebody's edit elsewhere in it.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      const now = marks.getState(editor.state) ?? [];
      if (!transaction.docChanged || here.every((c) => stands(editor.state.doc, now.find((p) => p.id === c.id), c))) return;
      clearTimeout(soon); soon = setTimeout(place, 300);
    };
    editor.on("transaction", changed);
    return () => { clearTimeout(soon); editor.off("transaction", changed); };
  }, [editor, all]);

  const drawer = open && phone;
  useEffect(() => { // on the window: after a comment is sent the focus is nowhere
    if (!drawer) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [drawer]);

  const run = useCallback(async (work: () => Promise<void>) => {
    try { await work(); } catch (e) { throw new Error(said(e)); } finally { void queries.invalidateQueries({ queryKey: key }); }
  }, [queries, key]);
  const actions = useMemo<CommentCommandActions | undefined>(() => store && {
    pageComment: (text) => run(() => store.add(noteId, { text })),
    reply: (threadId, text) => run(() => store.add(noteId, { text, replyTo: threadId })),
    resolve: (threadId, resolved) => run(() => store.setStatus(threadId, resolved ? "resolved" : "open")),
    remove: (threadId) => run(() => store.remove([threadId, ...all.filter((c) => c.replyTo === threadId).map((c) => c.id)])),
    canDelete: (t) => all.filter((c) => c.id === t.id || c.replyTo === t.id).every((c) => c.mine),
    decline: (threadId) => run(() => store.setStatus(threadId, "declined")),
    ...(editable && editor ? {
      accept: async (t: Thread) => {
        const comment = all.find((c) => c.id === t.id)!;
        let mark = (marks.getState(editor.state) ?? []).find((p) => p.id === t.id) ?? placeOf(editor.state.doc, comment, true) ?? undefined;
        const edit = () => {
          const { state } = editor, at = stands(state.doc, mark, comment) ? mark! : placeOf(state.doc, comment, true);
          if (editor.isDestroyed || !editor.isEditable || !at) throw new Error("These words have changed since. Edit the page yourself, or decline.");
          const tr = rewrite(state, at, t.quote, t.replacement ?? "");
          if (!tr) throw new Error("This changes more than the words of one paragraph. Edit the page yourself, or decline.");
          return tr;
        };
        edit();
        // The record first: without a connection nothing has happened yet, and Accept can be pressed again. Its place moves with the text meanwhile.
        const follow = ({ transaction }: { transaction: Transaction }) => { mark = mark && moved(mark, transaction); };
        editor.on("transaction", follow);
        try { await run(() => store.setStatus(t.id, "accepted")); } finally { editor.off("transaction", follow); }
        try { editor.view.dispatch(edit()); } catch (e) { // the page was left or changed in that moment
          await run(() => store.setStatus(t.id, "open")).catch(() => { throw new Error("It says accepted, but the new words are not in the page. Reopen it and try again."); });
          throw e;
        }
      },
    } : {}),
  }, [store, run, noteId, all, editable, editor]);

  if (!store) return null;
  const begin = (kind: Draft["kind"]) => () => {
    if (!editor) return;
    const { from, to } = editor.state.selection, anchor = createTextQuoteSelector(editor.state.doc, from, to);
    if (!anchor) return;
    const at = editor.view.coordsAtPos(to);
    setDraft({ kind, anchor, top: Math.min(at.bottom + 6, window.innerHeight - 190), left: Math.max(8, Math.min(at.left, window.innerWidth - 288)) });
  };
  const panel = <>
    <PageDiscussion composeOnly user={ME} canComment actions={actions} />
    <CommentsSidebar threads={threads} user={ME} canComment focusedThreadId={focused} actions={actions} />
  </>;
  let aside: ReactNode = null;
  if (open && !phone) aside = <aside className="record-comments" aria-label="Comments">{panel}</aside>;
  if (drawer) aside = createPortal(<>
    <div className="record-comments-behind" onClick={() => setOpen(false)} />
    <div role="dialog" aria-label="Comments" tabIndex={-1} className="collab-comments-drawer record-comments-drawer" ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true }); }}>
      <button type="button" aria-label="Close comments" className="prism-comment-icon" style={{ marginLeft: "auto" }} onClick={() => setOpen(false)}><X size={18} /></button>
      {panel}
    </div>
  </>, document.body);
  return {
    button: <CommentsRowButton threads={threads} open={open} onToggle={() => setOpen((o) => !o)} />,
    aside,
    onComment: begin("comment"),
    onSuggest: begin("suggest"),
    canSuggest: onlyWords,
    composer: draft && createPortal(<Composer draft={draft} docked={touch} send={(c) => run(() => store.add(noteId, c)).then(() => { setDraft(null); setOpen(!phone); })} close={() => { setDraft(null); editor?.commands.focus(); }} />, document.body),
  };
}

function Composer({ draft, docked, send, close }: { draft: Draft; docked: boolean; send: (c: NewPageComment) => Promise<void>; close: () => void }) {
  const suggest = draft.kind === "suggest";
  const [text, setText] = useState(suggest ? draft.anchor.exact : ""), [busy, setBusy] = useState(false), [failure, setFailure] = useState("");
  const ready = !busy && (suggest ? text !== draft.anchor.exact : !!text.trim());
  const submit = () => {
    if (!ready) return;
    setBusy(true); setFailure("");
    send({ anchor: draft.anchor, ...(suggest ? { text: "", replacement: text } : { text: text.trim() }) }).catch((e: Error) => { setFailure(e.message); setBusy(false); });
  };
  const label = suggest ? "Suggest edit" : "Comment";
  return (
    <div role="dialog" aria-label={suggest ? "Suggest an edit" : "Comment on selection"} className={`prism-comment-composer record-comment-composer${docked ? " prism-docked-composer" : ""}`} style={docked ? undefined : { top: draft.top, left: draft.left }}>
      <textarea autoFocus rows={3} className="prism-comment-input" aria-label={suggest ? "New words" : "Comment"} placeholder={suggest ? "Leave empty to take the words out" : "Add a comment…"} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") close(); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }} />
      {failure && <p role="alert">{failure}</p>}
      <div>
        <button type="button" className="prism-suggestion-choice" onClick={close}>Cancel</button>
        <button type="button" className="prism-suggestion-choice" data-primary="" disabled={!ready} onClick={submit}>{label}</button>
      </div>
    </div>
  );
}
