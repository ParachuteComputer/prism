/**
 * Markdown as other programs write it → the HTML Prism's editor opens. The table of what stands for
 * what, and why, is docs/engineering/markdown-pages.md. `pageMarkdown.ts` writes the other way.
 */
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { BLOCK_COLORS, isBlockColor } from "../../editor/blocks";
import { taskListsInHtml } from "../html/taskLists";
import { embedFor } from "../media/embeds";

/** A document of its own: nothing in it loads or runs. */
const inert = document.implementation.createHTMLDocument("");
export function parse(html: string): HTMLElement {
  const body = inert.createElement("body");
  body.innerHTML = html;
  return body;
}
const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "&#10;");
/** Something the editor keeps as its own source (markdownSchema.ts). */
export const keptBlock = (source: string) => `<div data-type="kept" data-source="${attr(source)}"></div>`;
const keptInline = (source: string) => `<span data-type="kept" data-source="${attr(source)}">·</span>`;

// ── callouts ────────────────────────────────────────────────────────────────

/** Kind ⇄ emoji. The first five are GitHub's; all are Obsidian's. */
const KINDS: Record<string, string> = {
  NOTE: "📝", TIP: "💡", IMPORTANT: "❗", WARNING: "⚠️", CAUTION: "🛑",
  abstract: "📋", info: "ℹ️", todo: "☑️", success: "✅", question: "❓", failure: "❌", danger: "⚡", bug: "🐛", example: "🧪", quote: "💬",
};
const ALIASES: Record<string, string> = { summary: "abstract", tldr: "abstract", hint: "TIP", check: "success", done: "success", help: "question", faq: "question", attention: "WARNING", fail: "failure", missing: "failure", error: "danger", cite: "quote" };
const OTHER = "📌";
const EMOJI = /^((?:\p{RI}\p{RI}|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*))(?:[ \t]+|$)/u;
const emojiOf = (kind: string): string => {
  const canonical = Object.keys(KINDS).find((k) => k.toLowerCase() === kind.toLowerCase()) ?? ALIASES[kind.toLowerCase()];
  return canonical ? KINDS[canonical]! : OTHER;
};
const MARKER = /^\[!([\w-]+)(?:\|([^\]\n]*))?\]([+-]?)/;

/** The `[!KIND]` a callout is written with, and the emoji beside it when no kind stands for it. */
export function calloutHead(emoji: string, color: string | null, marker: string | null): string {
  const [, kind = "", meta = "", fold = ""] = (marker && MARKER.exec(marker)) || [];
  const mine = kind && emojiOf(kind) === emoji;
  const known = Object.keys(KINDS).find((k) => KINDS[k] === emoji);
  const more = color ?? (mine && !isBlockColor(meta) ? meta : "");
  return `[!${mine ? kind : known ?? "NOTE"}${more ? `|${more}` : ""}]${mine ? fold : ""}${mine || known ? "" : ` ${emoji}`}`;
}

interface Callout extends Tokens.Generic { emoji: string; marker: string | null; color: string | null; title: Token[]; tokens: Token[] }

// ── the reader ──────────────────────────────────────────────────────────────

const INLINE_KEPT = [
  /^<!--[\s\S]*?-->/,
  /^<(kbd|sup|sub|abbr|small|ins|q|cite|var|samp|dfn|time)(?:\s(?![^>]*data-suggestion)[^>]*)?>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/,
  /^\$\$[^$]*[\n\\][^$]*\$\$/, /^\$(?=\S)[^$\n]*\\[a-zA-Z][^$\n]*\$/,
  /^(`+)(?!`)(?=[^`]*?\S\s{2,})[^`]*?[^`]\1(?!`)/, // code whose spaces a sentence would lose
];

const md = new Marked({
  gfm: true,
  extensions: [
    {
      name: "callout", level: "block",
      start: (src) => /^ {0,3}> ?\[!/m.exec(src.slice(0, (src.indexOf("\n\n") + 1 || src.length + 1) - 1))?.index, // never past this paragraph: a long page is read once
      tokenizer(src): Callout | undefined {
        if (!/^ {0,3}> ?\[!/.test(src)) return undefined;
        const lines = src.split("\n"), end = lines.findIndex((l) => !/^ {0,3}>/.test(l));
        const mine = end < 0 ? lines : lines.slice(0, end);
        const next = lines[mine.length];
        if (!mine.length || (next !== undefined && next.trim() && !/^\s*([-*+#`~|<]|\d+[.)])/.test(next))) return undefined; // a line that carries on without its `>`
        const inner = mine.map((l) => l.replace(/^ {0,3}> ?/, "")), head = MARKER.exec(inner[0]!);
        if (!head) return undefined;
        const [written, kind = "", meta = "", fold = ""] = head, color = isBlockColor(meta) ? meta : null;
        let title = inner[0]!.slice(written.length).trim(), emoji = emojiOf(kind), own = false;
        const picked = EMOJI.exec(title)?.[1];
        if (picked && kind.toLowerCase() === "note" && !fold && (!meta || color) && !Object.values(KINDS).includes(picked)) { emoji = picked; own = true; title = title.slice(picked.length).trim(); }
        const token: Callout = { type: "callout", raw: mine.join("\n") + (next === undefined ? "" : "\n"), emoji, color, marker: null, title: [], tokens: [] };
        const marker = `[!${kind}${meta && !color ? `|${meta}` : ""}]${fold}`;
        if (!own && calloutHead(emoji, null, null) !== marker) token.marker = marker;
        this.lexer.inline(title, token.title);
        this.lexer.blockTokens(inner.slice(1).join("\n"), token.tokens);
        return token;
      },
      renderer(t) {
        const c = t as Callout, title = c.title.length ? `<p><strong>${this.parser.parseInline(c.title)}</strong></p>` : "";
        return `<div data-type="callout" data-emoji="${attr(c.emoji)}"${c.color ? ` data-block-color="${c.color}"` : ""}${c.marker ? ` data-marker="${attr(c.marker)}"` : ""}>${title}${this.parser.parse(c.tokens) || (title ? "" : "<p></p>")}</div>\n`;
      },
    },
    {
      name: "toc", level: "block",
      tokenizer(src) { const m = /^\[TOC\][ \t]*(?:\n+|$)/i.exec(src); return m ? { type: "toc", raw: m[0] } : undefined; },
      renderer: () => '<div data-type="toc"></div>\n',
    },
    {
      name: "keptBlock", level: "block",
      tokenizer(src) {
        const m = /^\$\$[ \t]*\n[\s\S]*?\n\$\$[ \t]*(?:\n+|$)/.exec(src) // a formula on its own lines
          ?? /^ {0,3}\[\^[^\]\n]+\]:[^\n]*(?:\n(?!\n)[^\n]+)*(?:\n\n+(?: {4}|\t)[^\n]*(?:\n(?!\n)[^\n]+)*)+(?:\n+|$)/.exec(src) // a footnote of several paragraphs
          ?? /^ {0,3}(`{3,}|~{3,})[ \t]*[^\s`]+[ \t]+[^\n`]+\n[\s\S]*?\n {0,3}\1[`~]*[ \t]*(?:\n+|$)/.exec(src); // code with more than a language in its first line
        return m ? { type: "keptBlock", raw: m[0] } : undefined;
      },
      renderer: (t) => keptBlock(t.raw.replace(/\n+$/, "")),
    },
    {
      name: "keptInline", level: "inline",
      start: (src) => /<(?:!--|[kasiqcvdt])|\$|`/.exec(src)?.index,
      tokenizer(src) { for (const r of INLINE_KEPT) { const m = r.exec(src); if (m) return { type: "keptInline", raw: m[0] }; } return undefined; },
      renderer: (t) => keptInline(t.raw),
    },
    {
      name: "highlight", level: "inline",
      start: (src) => src.indexOf("=="),
      tokenizer(src) {
        const m = /^==(?=[^\s=])((?:(?!==)[\s\S])*?[^\s=])==(?!=)/.exec(src);
        return m ? { type: "highlight", raw: m[0], tokens: this.lexer.inlineTokens(m[1]!) } : undefined;
      },
      renderer(t) { return `<mark>${this.parser.parseInline(t.tokens!)}</mark>`; },
    },
  ],
  tokenizer: {
    // `[^1]: https://…` is a footnote, not the address of a link called "^1".
    def(src) { return /^ {0,3}\[\^/.test(src) ? undefined : (false as never); },
  },
  renderer: {
    // To the letter: marked itself drops empty last lines and adds a line break that is not in the code.
    code: ({ text, lang }) => `<pre><code${lang ? ` class="language-${attr(lang.trim())}"` : ""}>${attr(text)}</code></pre>\n`,
    text(token) {
      const inner = "tokens" in token && token.tokens ? this.parser.parseInline(token.tokens) : token.text;
      return "tokens" in token && token.tokens ? inner : inner.replace(/ ?\n(?!$)/g, '<br data-soft="">').replace(/ ?\n$/, '<br data-soft="">');
    },
  },
});
export const lexer = (text: string): TokensList => md.lexer(text);
export const render = (tokens: Token[]): string => taskListsInHtml(md.parser(tokens));
/** The same words, with every tag, picture and linked picture in them as a small locked box of its own. */
export function boxed(tokens: Token[]): Token[] {
  const inline = (all: Token[]): Token[] => all.map((t) =>
    t.type === "html" || t.type === "image" || (t.type === "link" && /[<!]/.test(t.raw)) ? { type: "keptInline", raw: t.raw } : walk(t));
  const walk = (t: Token): Token => {
    const x = { ...t } as Tokens.Generic;
    if (x.tokens) x.tokens = /^(paragraph|heading|text|strong|em|del|link|highlight)$/.test(x.type) ? inline(x.tokens) : x.tokens.map(walk);
    if (x.type === "list") x.items = (x.items as Token[]).map(walk);
    if (x.type === "table") {
      const cell = (c: Tokens.TableCell) => ({ ...c, tokens: inline(c.tokens) });
      x.header = (x.header as Tokens.TableCell[]).map(cell); x.rows = (x.rows as Tokens.TableCell[][]).map((r) => r.map(cell));
    }
    return x;
  };
  return tokens.map(walk);
}

/** Standard HTML and Markdown habits → the attributes Prism's blocks carry. */
export function toPrism(html: string): string {
  const body = parse(html);
  const all = (q: string) => Array.from(body.querySelectorAll<HTMLElement>(q));
  // <div class="columns"><div class="column">, as Pandoc writes them.
  for (const c of all("div.columns")) {
    const columns = Array.from(c.children) as HTMLElement[];
    if (columns.length < 2 || columns.length > 5 || columns.some((k) => !k.matches("div.column"))) continue;
    c.removeAttribute("class"); c.dataset.type = "columns"; c.dataset.count = String(columns.length);
    for (const k of columns) { k.removeAttribute("class"); k.dataset.type = "column"; const w = /^flex-grow:\s*([\d.]+);?$/.exec(k.getAttribute("style") ?? "")?.[1]; if (w) k.dataset.colWidth = w; }
  }
  for (const d of all("details")) {
    d.dataset.type = "toggle";
    const s = d.querySelector<HTMLElement>(":scope > summary"), h = s?.children.length === 1 && s.textContent === s.firstElementChild!.textContent ? s.firstElementChild! : null;
    if (s && h && /^H[1-3]$/.test(h.nodeName) && !h.attributes.length) { d.dataset.headingLevel = h.nodeName[1]!; s.innerHTML = h.innerHTML; }
  }
  for (const s of all("span[style], font[color]")) {
    const color = s.nodeName === "FONT" ? s.getAttribute("color")! : /^color:\s*(\w+);?$/.exec(s.getAttribute("style")!)?.[1] ?? "";
    if (s.attributes.length !== 1 || !(BLOCK_COLORS as readonly string[]).includes(color)) continue;
    const span = body.ownerDocument.createElement("span"); span.dataset.textColor = color; span.append(...Array.from(s.childNodes)); s.replaceWith(span);
  }
  for (const f of all("figure")) {
    const [img, words] = Array.from(f.children);
    if (f.children.length === 2 && img!.nodeName === "IMG" && words!.nodeName === "FIGCAPTION" && !words!.children.length && !f.attributes.length) { (img as HTMLElement).dataset.caption = words!.textContent ?? ""; f.replaceWith(img!); }
  }
  for (const i of all("p > img")) {
    const size = /^(.*)\|(\d{1,4})$/.exec(i.getAttribute("alt") ?? "");
    if (size && !i.hasAttribute("width")) { i.setAttribute("alt", size[1]!); i.setAttribute("width", size[2]!); }
    // ![](https://youtu.be/…): how Obsidian embeds a video.
    const url = i.getAttribute("src") ?? "", p = i.parentElement!;
    if (i.getAttribute("alt") || i.hasAttribute("title") || i.hasAttribute("width") || p.childNodes.length !== 1 || !embedFor(url)) continue;
    const e = body.ownerDocument.createElement("div"), a = body.ownerDocument.createElement("a");
    e.dataset.url = url; e.dataset.type = "embed"; a.href = url; a.rel = "noopener noreferrer"; a.textContent = url; e.append(a); p.replaceWith(e);
  }
  return body.innerHTML;
}
