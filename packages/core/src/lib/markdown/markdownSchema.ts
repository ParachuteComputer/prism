/**
 * What the editor needs besides Prism's shared schema when a page is stored as Markdown
 * (`VaultClient.pageFormat`): small notes about how something was WRITTEN, so that a save can write
 * it the same way again, and a locked box for Markdown the editor has no block for.
 *
 * Only for that host's plain editor. It is not part of `collabExtensions()`: nothing here ever
 * enters a live document, so `COLLAB_SCHEMA_VERSION` does not move.
 */
import { Extension, Node, type Extensions, type Mark } from "@tiptap/core";

const kept = (name: string, attribute: string) => ({
  default: null,
  parseHTML: (el: HTMLElement) => el.getAttribute(attribute),
  renderHTML: (a: Record<string, unknown>) => (a[name] === null || a[name] === undefined ? {} : { [attribute]: String(a[name]) }),
});

const AsWritten = Extension.create({
  name: "asWritten",
  addGlobalAttributes() {
    return [
      // A plain line end inside a paragraph (no `\`, no two spaces): shown as a line break, as Parachute's app and Obsidian do.
      { types: ["hardBreak"], attributes: { soft: { ...kept("soft", "data-soft"), keepOnSplit: false } } },
      // `[!faq]-`: a kind or fold sign the emoji alone does not say.
      { types: ["callout"], attributes: { marker: kept("marker", "data-marker") } },
      { types: ["toggle"], attributes: { open: kept("open", "open") } },
    ];
  },
});

const source = { source: { default: "", parseHTML: (el: HTMLElement) => el.getAttribute("data-source") ?? "", renderHTML: (a: Record<string, unknown>) => ({ "data-source": String(a.source) }) } };
const TITLE = "Kept exactly as written. It can be moved or deleted, not edited here.";

/** Markdown (or HTML) the editor has no block for: shown as its source, stored byte for byte. */
const KeptBlock = Node.create({
  name: "keptBlock", group: "block", atom: true, selectable: true, draggable: true,
  addAttributes: () => source,
  parseHTML: () => [{ tag: 'div[data-type="kept"]', priority: 60 }],
  renderHTML: ({ node, HTMLAttributes }) => ["div", { ...HTMLAttributes, "data-type": "kept", title: TITLE }, ["pre", String(node.attrs.source)]],
});

/** Key caps, raised and lowered text. */
export const KEYS = /^<(kbd|sup|sub)>([^<]*)<\/\1>$/;
/** The same inside a sentence. Raised, lowered and key-cap text looks like what it is. */
const KeptInline = Node.create({
  name: "keptInline", group: "inline", inline: true, atom: true, selectable: true,
  addAttributes: () => source,
  parseHTML: () => [{ tag: 'span[data-type="kept"]', priority: 60 }],
  renderHTML: ({ node, HTMLAttributes }) => {
    const m = KEYS.exec(String(node.attrs.source));
    return ["span", { ...HTMLAttributes, "data-type": "kept", title: TITLE }, m ? [m[1]!, m[2]!] : String(node.attrs.source)];
  },
  renderText: ({ node }) => String(node.attrs.source),
});

export const markdownExtensions = (): Extensions => [AsWritten, KeptBlock, KeptInline];

/** Markdown has bold code and linked code (**`a`**, [`a`](…)); the usual `code` mark would drop the bold. */
export const withBoldCode = (kit: Extension): Extension => kit.extend({
  addExtensions() { return (this.parent?.() ?? []).map((e) => (e.name === "code" ? (e as Mark).extend({ excludes: "code" }) : e)); },
});
