/** Comments and suggestions of a page as records in the vault (their shape: `@prism/core` lib/comments/pageComments.ts). */
import { COMMENT_TAG, type PageComment, type PageComments } from "@prism/core/shell";
import { session, vault } from "./hub";
import type { Rec } from "./records";

const at = (id: string) => `/records/${encodeURIComponent(id)}`;
interface Fields { page?: string; status?: PageComment["status"]; anchor?: PageComment["anchor"]; reply_to?: string; replacement?: string }
type Stamped = Rec & { createdBy?: string; createdVia?: string };

/** Who wrote it, from the vault's own stamp: another program by its key's name, a person as far as the vault says. */
function author(r: Stamped): { author: string; mine: boolean } {
  const key = /^key:(.+)$/.exec(r.createdVia ?? "")?.[1], me = r.createdBy === session()?.user;
  if (key && key !== "Prism") return { author: key, mine: false };
  return me ? { author: "You", mine: true } : { author: "Somebody else", mine: false };
}
const rows = async (page: string): Promise<Stamped[]> => {
  const out: Stamped[] = [];
  for (let offset = 0; ; offset += 500) {
    const more = await vault<Stamped[]>("GET", `/records?${new URLSearchParams({ tag: COMMENT_TAG, "fields[page]": page, include_body: "true", sort: "asc", limit: "500", offset: String(offset) })}`);
    out.push(...more.filter((r) => r.fields?.page === page));
    if (more.length < 500) return out;
  }
};

export const comments: PageComments = {
  list: async (page) => (await rows(page)).map((r): PageComment => {
    const f = (r.fields ?? {}) as Fields;
    return { id: r.id, text: r.body ?? "", status: f.status ?? "open", anchor: f.anchor, replyTo: f.reply_to, replacement: f.replacement, createdAt: Date.parse(r.createdAt), ...author(r) };
  }),
  add: async (page, { text, anchor, replyTo, replacement }) => {
    const fields: Fields = { page, status: "open", anchor, reply_to: replyTo, replacement };
    await vault("POST", "/records", { body: text, fields, tags: [COMMENT_TAG], links: [{ target: page, relationship: "comment-on" }] });
  },
  setStatus: async (id, status) => { await vault("PATCH", at(id), { fields: { status }, force: true }); },
  remove: async (ids) => { for (const id of ids) await vault("DELETE", at(id)); },
};
/** A page deleted for good takes what was said about it along. */
export const forget = async (page: string): Promise<void> => comments.remove((await rows(page)).map((r) => r.id));
