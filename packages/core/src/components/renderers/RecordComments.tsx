/**
 * Comments and suggested edits where they are records beside the page (`VaultClient.pageComments`):
 * the same sidebar, cards and marks the live document has, fed from the records. The page's own text
 * is never touched, except when somebody accepts a suggestion.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { X } from "lucide-react";
import type { Thread } from "../../editor/comments";
import { createTextQuoteSelector, resolveTextQuoteSelector, type TextQuoteSelector } from "../../lib/comments/anchors";
import { COMMENT_TAG, threadsOf, type NewPageComment, type PageComment, type PageComments } from "../../lib/comments/pageComments";
import { CommentsRowButton, CommentsSidebar, type CommentCommandActions } from "./CommentsSidebar";
import { PageDiscussion } from "./PageDiscussion";

// ── the marks ───────────────────────────────────────────────────────────────

type Place = { id: string; from: number; to: number; suggestion: boolean };
const marks = new PluginKey<Place[]>("recordComments");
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
        apply: (tr, old) => (tr.getMeta(marks) as Place[] | undefined) ?? (tr.docChanged ? old.map((p) => ({ ...p, from: tr.mapping.map(p.from, 1), to: tr.mapping.map(p.to, -1) })).filter((p) => p.from < p.to) : old),
      },
      props: {
        decorations: (state) => DecorationSet.create(state.doc, (marks.getState(state) ?? []).map((p) => Decoration.inline(p.from, p.to, { class: p.suggestion ? "prism-comment-anchor prism-comment-anchor-suggestion" : "prism-comment-anchor", "data-thread": p.id }))),
        handleClick: (_view, _pos, event) => { const id = (event.target as HTMLElement | null)?.closest?.("[data-thread]")?.getAttribute("data-thread"); if (id) onActivate(id); return false; },
      },
    })];
  },
});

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
    const places = all.flatMap((c) => { const at = c.status === "open" && c.anchor ? resolveTextQuoteSelector(editor.state.doc, c.anchor) : null; return at ? [{ id: c.id, ...at, suggestion: c.replacement !== undefined }] : []; });
    editor.view.dispatch(editor.state.tr.setMeta(marks, places).setMeta("addToHistory", false));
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
        const at = (marks.getState(editor.state) ?? []).find((p) => p.id === t.id);
        if (!at || editor.state.doc.textBetween(at.from, at.to, "\n", "\ufffc") !== t.quote) throw new Error("These words have changed since. Edit the page yourself, or decline.");
        editor.view.dispatch(t.replacement ? editor.state.tr.insertText(t.replacement, at.from, at.to) : editor.state.tr.delete(at.from, at.to));
        await run(() => store.setStatus(t.id, "accepted"));
      },
    } : {}),
  }, [store, run, noteId, all, editable, editor]);

  if (!store) return null;
  const begin = (kind: Draft["kind"]) => () => {
    if (!editor) return;
    const { from, to, $from, $to } = editor.state.selection, anchor = createTextQuoteSelector(editor.state.doc, from, to);
    if (!anchor) return;
    if (kind === "suggest" && !$from.sameParent($to)) { setOpen(true); return; }
    const at = editor.view.coordsAtPos(to);
    setDraft({ kind, anchor, top: Math.min(at.bottom + 6, window.innerHeight - 190), left: Math.max(8, Math.min(at.left, window.innerWidth - 288)) });
  };
  const oneParagraph = !!editor && editor.state.selection.$from.sameParent(editor.state.selection.$to);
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
    onSuggest: oneParagraph ? begin("suggest") : undefined,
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
    send({ anchor: draft.anchor, ...(suggest ? { text: "", replacement: text.replace(/\s*\n\s*/g, " ") } : { text: text.trim() }) }).catch((e: Error) => { setFailure(e.message); setBusy(false); });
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
