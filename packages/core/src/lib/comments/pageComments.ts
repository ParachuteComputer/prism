/**
 * Comments and suggested edits as records of their own, linked to the page, where the page's text is
 * plain Markdown (`VaultClient.pageComments`). Shape and why: docs/engineering/markdown-pages.md.
 *
 *   tag     prism-comment            link   comment-on → the page
 *   body    what was said (may be empty for a suggestion)
 *   fields  page, status, anchor? {type, exact, prefix, suffix}, reply_to?, replacement?
 */
import type { Thread } from "../../editor/comments";
import type { TextQuoteSelector } from "./anchors";

export const COMMENT_TAG = "prism-comment";
export type CommentStatus = "open" | "resolved" | "accepted" | "declined";
export interface PageComment {
  id: string;
  text: string;
  status: CommentStatus;
  /** The words it is about; none = the page as a whole, or an answer. */
  anchor?: TextQuoteSelector;
  /** The first comment of the thread this answers. */
  replyTo?: string;
  /** A suggested edit: what the words should become ("" = take them out). */
  replacement?: string;
  author: string;
  mine: boolean;
  createdAt: number;
}
export type NewPageComment = Pick<PageComment, "text" | "anchor" | "replyTo" | "replacement">;
export interface PageComments {
  list(pageId: string): Promise<PageComment[]>;
  add(pageId: string, comment: NewPageComment): Promise<void>;
  setStatus(id: string, status: CommentStatus): Promise<void>;
  /** The thread: the first comment and its answers. */
  remove(ids: string[]): Promise<void>;
}

export function threadsOf(all: PageComment[]): Thread[] {
  const first = all.filter((c) => !c.replyTo || !all.some((o) => o.id === c.replyTo));
  return first.map((c): Thread => ({
    id: c.id, quote: c.anchor?.exact ?? "", resolved: c.status !== "open", ...(c.anchor ? {} : { page: true }),
    ...(c.replacement !== undefined ? { replacement: c.replacement, outcome: c.status === "accepted" || c.status === "declined" ? c.status : undefined } : {}),
    comments: [c, ...all.filter((o) => o.replyTo === c.id)].filter((o) => o.text || o === c).sort((a, b) => a.createdAt - b.createdAt)
      .map((o) => ({ author: o.author, color: o.mine ? "#475569" : "#64748b", text: o.text, createdAt: o.createdAt })),
  })).sort((a, b) => Number(a.resolved) - Number(b.resolved) || (a.comments[0]?.createdAt ?? 0) - (b.comments[0]?.createdAt ?? 0));
}
