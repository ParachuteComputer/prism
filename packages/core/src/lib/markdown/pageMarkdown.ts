/**
 * A page kept as Markdown: the editor's HTML ⇄ the text the vault stores. Which block is written
 * how, and why, is docs/engineering/markdown-pages.md.
 *
 *   read    Markdown → the HTML the editor opens (portable.ts). A part the editor has no block for
 *           is a locked box with its source in it, so the rest of the page can still be edited.
 *   write   the editor's HTML → Markdown. Every block is read back before it is accepted; one that
 *           would come back different is stored as one line of HTML instead. So a save never drops
 *           anything. Blocks nobody touched keep the exact text they had (`stored`).
 *   unsafe  why a stored page can't make the trip (it then opens read-only), or null
 *
 * Browser only (it uses the DOM). Loaded with the editor, never by the app shell.
 */
import { getSchema, type Extension } from "@tiptap/core";
import { DOMParser as Reader, DOMSerializer } from "@tiptap/pm/model";
import type { Token } from "marked";
import { diffIndices } from "node-diff3";
import TurndownService from "turndown";
import { collabExtensions } from "../../editor/collabSchema";
import { embedFor } from "../media/embeds";
import { merge3, resolveMerge } from "../sync/merge3";
import { KEYS, markdownExtensions, withBoldCode } from "./markdownSchema";
import { boxed as inBoxes, calloutHead, keptBlock, lexer, parse, render, toPrism } from "./portable";

type Json = { type?: string; attrs?: Record<string, unknown>; marks?: Json[]; content?: Json[]; text?: string };

/** The schema of a page stored as Markdown: Prism's own, and how things were written. */
export const pageExtensions = [...collabExtensions().map((e) => (e.name === "starterKit" ? withBoldCode(e as Extension) : e)), ...markdownExtensions()];
const schema = getSchema(pageExtensions), reader = Reader.fromSchema(schema), printer = DOMSerializer.fromSchema(schema);
const opened = (html: string) => reader.parse(parse(html || "<p></p>"));
/** The HTML of the page once the editor has it. */
export const reopened = (html: string): string => {
  const body = parse("");
  body.appendChild(printer.serializeFragment(opened(html).content, { document: body.ownerDocument }));
  return body.innerHTML;
};

const escaped = (text: string): string => { const p = document.createElement("p"); p.textContent = text; return p.innerHTML; };
const lf = (text: string): string => text.replace(/\r\n?/g, "\n");
// ── reading ─────────────────────────────────────────────────────────────────

/** Is the whole body HTML (what Prism's server stores)? A Markdown page may BEGIN with an HTML block. */
export function isHtmlPage(body: string): boolean {
  if (!body.trim().startsWith("<")) return false;
  return lexer(body).every((t) => t.type === "html" || t.type === "space");
}

/** Comments and suggested edits written into the text: these stay visible, and make the page read-only (`unsafePage`). */
const ANCHORED = /data-comment-id|data-suggestion|<(?:ins|del)\s[^>]*data-/;
const VOID = /^(?:area|br|col|hr|img|input|link|meta|source|wbr)$/i;
/** Top-level blocks; what stands between an opening and its closing tag (`<details>` … `</details>`) is one. */
function groups(tokens: Token[]): Token[][] {
  const out: Token[][] = [];
  let open: Token[] = [], depth = 0;
  for (const token of tokens) {
    open.push(token);
    if (token.type === "html") for (const [, close, tag, self] of token.raw.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g)) if (!self && !VOID.test(tag!)) depth += close ? -1 : 1;
    if (depth <= 0) { out.push(open); open = []; depth = 0; }
  }
  return [...out, ...open.map((t) => [t])]; // never closed: each for itself
}

const checked = new Map<string, boolean>();
/** Does the editor keep all of this? */
function fits(html: string): boolean {
  let ok = checked.get(html);
  if (ok === undefined) {
    ok = ANCHORED.test(html) || !lost(html, reopened(html));
    if (checked.size > 2000) checked.clear();
    checked.set(html, ok);
  }
  return ok;
}

/** One top-level block of a stored page: its text, with the empty lines after it, and what the editor opens for it. */
interface Entry { raw: string; html: string }
function entries(text: string): Entry[] {
  const out: Entry[] = [];
  const settings = /^---\n(?=[\w"'#-][^\n]*(?::|\n)|---)(?:[\s\S]*?\n)?---[ \t]*(?:\n+|$)/.exec(text)?.[0];
  if (settings) out.push({ raw: settings, html: keptBlock(settings.trimEnd()) });
  const body = text.slice(settings?.length ?? 0);
  let at = 0;
  /** The reader hands out no token for `[name]: address`; it is what stands between two others. */
  const between = (end: number) => { if (end > at) out.push({ raw: body.slice(at, end), html: "" }); at = end; };
  for (const g of groups(lexer(body))) {
    const start = Math.max(at, body.indexOf(g[0]!.raw, at));
    between(start);
    for (const t of g) at = Math.max(at, body.indexOf(t.raw, at)) + t.raw.length;
    const raw = body.slice(start, at);
    if (!raw.trim() && out.length) { out[out.length - 1]!.raw += raw; continue; }
    let html = toPrism(render(g));
    if (!fits(html)) html = toPrism(render(inBoxes(g)));
    out.push({ raw, html: fits(html) ? html : keptBlock(raw.replace(/^\n+|\s+$/g, "")) });
  }
  between(body.length);
  return out;
}

export function readPage(body: string): string {
  const text = lf(body);
  if (!text.trim()) return "";
  if (!isHtmlPage(text)) return entries(text).map((e) => e.html).join("");
  return Array.from(parse(text).childNodes).map((n) => {
    const html = n.nodeType === Node.COMMENT_NODE ? `<!--${n.textContent}-->` : n instanceof Element ? n.outerHTML : escaped(n.textContent!), open = toPrism(html);
    return !html.trim() || (n.nodeType !== Node.COMMENT_NODE && fits(open)) ? open : keptBlock(html);
  }).join("");
}

/** A stored page to look at (or to open): a locked part shows its source; raised, lowered and key-cap text looks like what it is. */
export function showPage(body: string): string {
  const page = parse(readPage(body));
  page.querySelectorAll<HTMLElement>('[data-type="kept"]').forEach((k) => {
    const source = k.dataset.source ?? "", tag = KEYS.exec(source);
    if (/^(?:\s*<!--[\s\S]*?-->)+\s*$/.test(source)) k.replaceChildren();
    else if (tag) k.innerHTML = source;
    else if (k.nodeName === "DIV") k.innerHTML = `<pre>${escaped(source)}</pre>`;
    else k.textContent = source;
  });
  return page.innerHTML;
}

// ── comparing ───────────────────────────────────────────────────────────────

/** Signs that Markdown can't put around a space at their edge: whether the space is bold is nobody's business. */
const EDGELESS = new Set(["bold", "italic", "strike", "highlight", "underline", "textColor"]);
/** The editor's own view of some HTML. Empty paragraphs, unset attributes and (unless `exact`) how a thing was written don't count. */
function shape(html: string, exact = false): string {
  const clean = (n: Json): Json => {
    const attrs = Object.fromEntries(Object.entries(n.attrs ?? {}).filter(([k, v]) => v !== null && v !== undefined && (exact || (k !== "soft" && k !== "marker"))).sort(([a], [b]) => (a < b ? -1 : 1)));
    const marks = n.marks?.map(clean).sort((a, b) => (a.type! < b.type! ? -1 : 1));
    return {
      type: n.type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(marks?.length ? { marks } : {}), ...(n.text !== undefined ? { text: n.text } : {}),
      ...(n.content ? { content: (n.type === "codeBlock" ? joined : trimmed)(n.content.filter((c) => n.type !== "doc" || c.type !== "paragraph" || c.content?.length).map(clean)) } : {}),
    };
  };
  const joined = (content: Json[]): Json[] => {
    const out: Json[] = [];
    for (const c of content) {
      const pieces = c.text !== undefined && c.marks ? /^(\s*)([\s\S]*?)(\s*)$/.exec(c.text)!.slice(1).map((text, i): Json => { const marks = i === 1 ? c.marks! : c.marks!.filter((m) => !EDGELESS.has(m.type!)); return { type: "text", ...(marks.length ? { marks } : {}), text }; }).filter((p) => p.text) : [c];
      for (const p of pieces) {
        const last = out[out.length - 1];
        if (p.text !== undefined && last?.text !== undefined && JSON.stringify(last.marks) === JSON.stringify(p.marks)) last.text += p.text; else out.push({ ...p });
      }
    }
    return out;
  };
  /** A space at the edge of a line shows nowhere. */
  const trimmed = (content: Json[]): Json[] => {
    const all = joined(content), line = (c: Json | undefined) => !c || c.type === "hardBreak";
    return all.map((c, i) => (c.text === undefined ? c : { ...c, text: c.text.replace(line(all[i - 1]) ? /^\s+/ : /^$/, "").replace(line(all[i + 1]) ? /\s+$/ : /^$/, "") })).filter((c) => c.text !== "");
  };
  return JSON.stringify(clean(opened(html).toJSON() as Json));
}

// ── writing ─────────────────────────────────────────────────────────────────

const el = (n: unknown) => n as HTMLElement;
/** One line, so that Markdown reads it as one HTML block whatever is inside. */
const oneLine = (node: HTMLElement): string => node.outerHTML.replace(/\n/g, "&#10;").replace(/ data-again=""/g, "");
const elements = (n: Element) => Array.from(n.children) as HTMLElement[];
const only = (n: HTMLElement, ...names: string[]) => Array.from(n.attributes).every((a) => names.includes(a.name));
/** An address that needs no `<>` around it. */
const PLAIN_URL = /^[^\s<>()\\]+$/;

/** Can this table be a Markdown table? One header row, one line per cell, no merged, sized or coloured cells. */
function plainTable(table: HTMLElement): boolean {
  return Array.from(table.querySelectorAll("tr")).every((row, r) =>
    Array.from(row.children).every((cell) =>
      cell.nodeName === (r === 0 ? "TH" : "TD") &&
      (cell.getAttribute("colspan") ?? "1") === "1" && (cell.getAttribute("rowspan") ?? "1") === "1" &&
      !cell.hasAttribute("colwidth") && !cell.hasAttribute("data-cell-color") &&
      cell.children.length <= 1 && (!cell.firstElementChild || cell.firstElementChild.nodeName === "P")));
}

/** The words of a paragraph that is bold from end to end, without the bold; null for any other. */
function boldLine(p: HTMLElement | undefined): string | null {
  if (!p || p.nodeName !== "P" || p.attributes.length || !p.textContent!.trim() || p.querySelector("br")) return null;
  const copy = p.cloneNode(true) as HTMLElement, words = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) if (words.currentNode.textContent!.trim() && !words.currentNode.parentElement!.closest("strong")) return null;
  copy.querySelectorAll("strong").forEach((s) => s.replaceWith(...Array.from(s.childNodes)));
  return copy.innerHTML;
}

/**
 * How a block is tried, plainest first: `light` escapes only what is likely to be read as a sign,
 * `strict` all of it, `tags` also writes bold and the like as HTML tags (`**"so"**far` is no bold).
 */
type Style = "light" | "strict" | "tags";
const STYLES: Style[] = ["light", "strict", "tags"];

function converter(bullet: "-" | "*", style: Style): TurndownService {
  const inside = (n: Element) => writeBlocks(elements(n), style !== "light");
  const boxed = (open: string, content: string, close: string) => `\n\n${open}\n\n${content ? `${content}\n\n` : ""}${close}\n\n`;
  /** A block with a shape of its own; null = one for the rules below. */
  const piece = (n: HTMLElement): string | null => {
    const d = n.dataset;
    if (n.nodeName === "DETAILS") {
      const summary = n.querySelector<HTMLElement>(":scope > summary"), words = (summary?.innerHTML ?? "").replace(/ data-soft=""/g, "").replace(/\n/g, "&#10;"), level = d.headingLevel;
      const body = n.cloneNode(true) as HTMLElement; body.querySelector(":scope > summary")?.remove();
      const more = (["open", "data-block-color"] as const).map((a) => (n.hasAttribute(a) ? ` ${a}${n.getAttribute(a) ? `="${n.getAttribute(a)}"` : ""}` : "")).join("");
      return boxed(`<details${more}>\n<summary>${level ? `<h${level}>${words}</h${level}>` : words}</summary>`, inside(body), "</details>");
    }
    if (n.nodeName === "IMG") {
      if (d.caption) {
        const image = n.cloneNode(false) as HTMLElement; delete image.dataset.caption;
        const words = document.createElement("figcaption"); words.textContent = d.caption;
        return `\n\n<figure>${oneLine(image)}${oneLine(words)}</figure>\n\n`;
      }
      if (only(n, "src", "alt", "width") && n.hasAttribute("width") && PLAIN_URL.test(n.getAttribute("src")!)) return `![${t.escape(n.getAttribute("alt") ?? "")}|${n.getAttribute("width")}](${n.getAttribute("src")})`;
      return only(n, "src", "alt", "title") ? null : `\n\n${oneLine(n)}\n\n`;
    }
    if (n.nodeName !== "DIV") return null;
    if (d.type === "kept" && !("again" in d)) return `\n\n${d.source}\n\n`;
    if (d.type === "toc") return "\n\n[TOC]\n\n";
    if (d.type === "columns") return boxed('<div class="columns">', elements(n).map((c) => boxed(`<div class="column"${c.dataset.colWidth ? ` style="flex-grow: ${c.dataset.colWidth}"` : ""}>`, inside(c), "</div>").trim()).join("\n\n"), "</div>");
    if (d.type === "embed" && !d.height && embedFor(d.url!) && PLAIN_URL.test(d.url!)) return `\n\n![](${d.url})\n\n`;
    if (d.type === "callout") {
      const title = boldLine(elements(n)[0]), body = n.cloneNode(true) as HTMLElement;
      if (title !== null) body.firstElementChild!.remove();
      const head = calloutHead(d.emoji ?? "", d.blockColor ?? null, d.marker ?? null), words = title === null ? "" : ` ${t.turndown(title)}`;
      return `\n\n${`${head}${words}\n${inside(body)}`.trimEnd().replace(/^/gm, "> ").replace(/^> $/gm, ">")}\n\n`;
    }
    return d.type || d.prismDatabase ? `\n\n${oneLine(n)}\n\n` : null;
  };
  const inline = (n: HTMLElement): string | null => (n.nodeName !== "SPAN" || !n.dataset.type ? null : n.dataset.type === "kept" ? n.dataset.source! : n.outerHTML);
  const t: TurndownService = new TurndownService({
    headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: bullet, hr: "---", emDelimiter: "*", br: "\\",
    blankReplacement: ((_c: string, n: HTMLElement) => piece(n) ?? inline(n) ?? (/^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE)$/.test(n.nodeName) ? "\n\n" : "")) as never,
  });
  const escape = t.escape.bind(t);
  t.escape = (s: string) => {
    let out = escape(s)
      .replace(/\\\[\\\[([^\n]*?)\\\]\\\]/g, (_m, inner: string) => `[[${inner.replace(/\\([_*[\]])/g, "$1")}]]`) // a wiki link is the vault's own syntax
      .replace(/\\\[\^([\w-]+)\\\]/g, "[^$1]") // a footnote's mark: plain text to Prism, a footnote to other readers
      .replace(/(\w)\\_(?=\w)/g, "$1_")
      .replace(/<(?=[a-zA-Z/!?])/g, "\\<")
      .replace(/&(?=#?\w+;)/g, "\\&")
      .replace(/==(?=\S)|(?<=\S)==/g, "\\==");
    if (style === "light") return out.replace(/~~/g, "\\~\\~").replace(/\\\[((?:\\.|[^\\[\]\n])*)\\\](?![([:])/g, "[$1]");
    out = out.replace(/[~$]/g, "\\$&").replace(/\b(https?|ftp):(?=\/\/)/g, "$1\\:").replace(/\bwww\./g, "www\\.").replace(/(?<=\w)@(?=\w)/g, "\\@");
    return out;
  };
  t.addRule("piece", { filter: ((n: unknown) => piece(el(n)) !== null) as never, replacement: (_c, n) => piece(el(n))! });
  t.addRule("inlinePiece", { filter: ((n: unknown) => inline(el(n)) !== null) as never, replacement: (_c, n) => inline(el(n))! });
  // Marks Markdown has no sign for: the tag, with Markdown inside it.
  t.addRule("inlineTag", {
    filter: ((n: unknown) => /^(U|MARK)$/.test(el(n).nodeName) || (el(n).nodeName === "SPAN" && !el(n).dataset.type && el(n).attributes.length > 0)) as never,
    replacement: (content, n) => {
      if (el(n).nodeName === "MARK" && !el(n).attributes.length && style !== "tags") return `==${content}==`;
      if (el(n).dataset.textColor && el(n).attributes.length === 1) return `<span style="color:${el(n).dataset.textColor}">${content}</span>`;
      const open = (el(n).cloneNode(false) as HTMLElement).outerHTML, cut = open.lastIndexOf("</");
      return open.slice(0, cut) + content + open.slice(cut);
    },
  });
  t.addRule("lineEnd", { filter: "br", replacement: (_c, n) => (el(n).dataset.soft === undefined ? "\\\n" : "\n") });
  t.addRule("fence", {
    filter: "pre",
    replacement: (_c, n) => {
      const code = n.textContent ?? "", fence = "`".repeat(Math.max(3, ...Array.from(code.matchAll(/^ *(`{3,})/gm), (m) => m[1]!.length + 1)));
      return `\n\n${fence}${/language-(\S+)/.exec(el(n).firstElementChild?.className ?? "")?.[1] ?? ""}\n${code}${code ? "\n" : ""}${fence}\n\n`;
    },
  });
  t.addRule("quote", { filter: "blockquote", replacement: (content) => `\n\n${content.trim().replace(/^/gm, "> ").replace(/^> $/gm, ">")}\n\n` });
  t.addRule("strike", { filter: ["s", "del"] as never, replacement: (c) => (style === "tags" ? `<s>${c}</s>` : `~~${c}~~`) });
  if (style === "tags") for (const tag of ["strong", "em"] as const) t.addRule(tag, { filter: tag, replacement: (c) => `<${tag}>${c}</${tag}>` });
  t.addRule("bareLink", { filter: ((n: unknown) => el(n).nodeName === "A" && el(n).getAttribute("href") === el(n).textContent && /^https?:\/\/[^\s<>]+$/.test(el(n).textContent ?? "")) as never, replacement: (_c, n) => `<${el(n).textContent}>` });
  // Lists stay tight: `- one`, nested items indented to the item's own text.
  t.addRule("item", {
    filter: "li",
    replacement: (content, n) => {
      const li = el(n), list = li.parentElement!;
      const ordered = list.nodeName === "OL";
      const mark = ordered ? `${Number(list.getAttribute("start") ?? 1) + Array.from(list.children).indexOf(li)}${bullet === "-" ? "." : ")"} ` : `${bullet} `;
      const box = li.dataset.type === "taskItem" ? `[${li.dataset.checked === "true" ? "x" : " "}] ` : "";
      const body = content.trim().replace(/^\\\[([ xX])\\\] /, "[$1] ").replace(/\n{2,}(?=(?:[-*]|\d+[.)]) )/g, "\n").replace(/\n(?!\n|$)/g, `\n${" ".repeat(mark.length)}`);
      return `${mark}${box}${body}${li.nextElementSibling ? "\n" : ""}`;
    },
  });
  t.addRule("checkbox", { filter: ((n: unknown) => el(n).nodeName === "LABEL" && !!el(n).closest('li[data-type="taskItem"]')) as never, replacement: () => "" });
  t.addRule("table", {
    filter: "table",
    replacement: (_c, n) => {
      const table = el(n);
      if (!plainTable(table)) return `\n\n${oneLine(table)}\n\n`;
      const rows = Array.from(table.querySelectorAll("tr")).map((row) => Array.from(row.children).map((c) => {
        const cell = c as HTMLElement;
        const align = cell.style.textAlign || cell.getAttribute("align") || "";
        const md = t.turndown((cell.firstElementChild ?? cell).innerHTML || " ").replace(/\\?\n/g, "<br>").replace(/\|/g, "\\|");
        return { md, align };
      }));
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const rule = rows[0]!.map(({ align }) => (align === "center" ? ":-:" : align === "right" ? "--:" : align === "left" ? ":--" : "---"));
      return `\n\n${[line(rows[0]!.map((c) => c.md)), line(rule), ...rows.slice(1).map((r) => line(r.map((c) => c.md)))].join("\n")}\n\n`;
    },
  });
  return t;
}
const writers = new Map(STYLES.flatMap((style) => (["-", "*"] as const).map((bullet) => [style + bullet, converter(bullet, style)])));

const MARKS = "strong,em,s,u,mark,a,code,span:not([data-type])";
/** The editor nests bold, colour and the like in one fixed order, cutting the outer ones up. Put the longest outside: `==a **b**==`. */
function nest(line: HTMLElement): void {
  interface Leaf { node: Node; marks: Map<string, Element> }
  const leaves: Leaf[] = [];
  const walk = (node: Node, marks: Map<string, Element>) => {
    if (!(node instanceof Element) || !node.matches(MARKS)) { leaves.push({ node, marks }); return; }
    const more = new Map(marks).set((node.cloneNode(false) as Element).outerHTML, node);
    node.childNodes.forEach((c) => walk(c, more));
  };
  line.childNodes.forEach((c) => walk(c, new Map()));
  const build = (into: Node, some: Leaf[], done: string[]): void => {
    for (let i = 0; i < some.length;) {
      const run = (k: string) => { let n = i; while (some[n]?.marks.has(k)) n++; return n; };
      const left = [...some[i]!.marks.keys()].filter((k) => !done.includes(k)), code = left.length > 1 ? "<code></code>" : ""; // code is always innermost
      const best = left.filter((k) => k !== code).reduce<[string, number] | null>((top, k) => (!top || run(k) > top[1] ? [k, run(k)] : top), null);
      if (!best) { into.appendChild(some[i++]!.node); continue; }
      const mark = some[i]!.marks.get(best[0])!.cloneNode(false);
      build(mark, some.slice(i, best[1]), [...done, best[0]]);
      into.appendChild(mark); i = best[1];
    }
  };
  line.replaceChildren(); build(line, leaves, []);
}

const known = new Map<string, string>();
/** One block as Markdown, or as its own line of HTML when Markdown would change it. */
function writeBlock(block: HTMLElement, bullet: "-" | "*", strict: boolean): string {
  const html = block.outerHTML, key = `${strict}${bullet}${html}`;
  let md = known.get(key);
  if (md === undefined) {
    const same = shape(html), tidy = parse(html);
    tidy.querySelectorAll<HTMLElement>("p,h1,h2,h3,h4,h5,h6,summary").forEach(nest);
    md = STYLES.slice(strict ? 1 : 0).map((style) => () => writers.get(style + bullet)!.turndown(tidy)).reduce<string | undefined>((done, next) => { if (done !== undefined) return done; const text = next(); return shape(readPage(text)) === same ? text : undefined; }, undefined) ?? oneLine(block);
    if (known.size > 2000) known.clear();
    known.set(key, md);
  }
  return md;
}
const isList = (n: Element) => /^(UL|OL)$/.test(n.nodeName);
/** `last`: the sign of the list just above, if there is one. Two lists in a row would read as one, so the second takes the other sign. */
function writeEach(all: HTMLElement[], strict: boolean, last: "-" | "*" | null = null): string[] {
  return all.map((block) => {
    const bullet: "-" | "*" = isList(block) && last === "-" ? "*" : "-", md = writeBlock(block, bullet, strict);
    if (md.trim()) last = isList(block) ? bullet : null;
    return md;
  }).filter((md) => md.trim());
}
const writeBlocks = (all: HTMLElement[], strict: boolean): string => writeEach(all, strict).join("\n\n");

/** The editor's HTML as Markdown, in one fixed style. `strict`: `[a]` may be a link of this page. */
function writeFresh(html: string, strict: boolean): string {
  const all = elements(parse(html)), page = writeBlocks(all, strict);
  if (!page) return "";
  if (shape(readPage(page)) === shape(html)) return `${page}\n`;
  // Blocks that are fine alone but not side by side: keep every block as its own HTML line.
  return `${all.map(oneLine).join("\n\n")}\n`;
}
const linksIn = (text: string) => Object.keys(lexer(text).links).length > 0;
/**
 * What changed between `base` and `mine` (both in our style), done to `was` (the same text in its
 * writer's own style): line by line, and word by word within a line. Null when they don't line up.
 */
function carry(base: string, mine: string, was: string, by: RegExp | string = "\n"): string | null {
  const [a, b, c] = [base, mine, was].map((text) => text.split(by)) as [string[], string[], string[]];
  if (a.length !== c.length) return null;
  for (const { buffer1: [at, gone], buffer2: [from, come] } of diffIndices(a, b).reverse()) {
    const fresh = b.slice(from, from + come);
    c.splice(at, gone, ...(by === "\n" && gone === come ? fresh.map((line, i) => carry(a[at + i]!, line, c[at + i]!, /(\s+)/) ?? line) : fresh));
  }
  return c.join(typeof by === "string" ? by : "");
}
/** The blocks of a page; an empty paragraph is only where somebody may type next. */
const blocksOf = (html: string) => elements(parse(html)).filter((e) => e.nodeName !== "P" || e.childNodes.length);

/** Front matter is front matter only at the very top: it goes back there, and a second one is kept as HTML. */
function settingsFirst(html: string, stored: string): string {
  if (!html.includes('data-source="---')) return html;
  const page = parse(html), all = elements(page).filter((e) => e.dataset.type === "kept" && /^---\n/.test(e.dataset.source!));
  const first = all.find((e) => stored.startsWith(e.dataset.source!)) ?? all[0]; // the page's own, before a pasted one
  if (first) page.prepend(first);
  for (const e of all) if (e !== first) e.dataset.again = "";
  return page.innerHTML;
}

/**
 * The page to store. `stored` is the text the editor opened. A block that is still the same keeps
 * its exact text, and in one that changed the lines around the change do: a save never restyles
 * somebody else's words (which would also make every later merge clash). Lines that show nowhere,
 * such as `[name]: address`, stay where they are.
 */
export function writePage(edited: string, stored: string): string {
  const html = settingsFirst(edited, lf(stored));
  const source = lf(stored), strict = linksIn(source);
  if (!source.trim() || isHtmlPage(source)) return writeFresh(html, strict);
  const old = entries(source).map((e) => ({ ...e, blocks: blocksOf(reopened(e.html)) })), now = blocksOf(html);
  const from = old.flatMap((e) => e.blocks.map((b) => shape(b.outerHTML, true)));
  // Where each old block stands now, or nowhere.
  const place = from.map((_b, i) => i);
  for (const { buffer1: [at, gone], buffer2: [, come] } of diffIndices(from, now.map((b) => shape(b.outerHTML, true)))) for (let i = at; i < place.length; i++) place[i] = i < at + gone ? NaN : place[i]! + come - gone;

  /** `at`: which old block's place it stands in; a new one has none. */
  const parts: Array<{ text: string; at?: number }> = [];
  let next = 0, sign: "-" | "*" | null = null, changed: Array<(typeof old)[number] & { at: number }> = [];
  /** New text for the blocks up to `end`, which stand where the `changed` ones stood. */
  const write = (end: number) => {
    const fresh = now.slice(next, end), shown = changed.filter((e) => e.blocks.length);
    const pairs = shown.length === fresh.length && shown.every((e) => e.blocks.length === 1);
    let n = 0;
    const add = () => { for (const md of writeEach(fresh, strict, sign)) parts.push({ text: `${md}\n\n` }); };
    if (!pairs && shown.length) add();
    for (const e of changed) {
      if (!e.blocks.length) { parts.push({ text: e.raw, at: e.at }); continue; }
      if (!pairs) continue;
      const block = fresh[n++]!, [md = ""] = writeEach([block], strict, sign), was = e.raw.trimEnd();
      const base = writeEach(e.blocks, strict, sign)[0] ?? "", tries = [() => carry(base, md, was), () => resolveMerge(merge3(md, base, was), () => "mine")];
      const kept = tries.reduce<string | null>((done, next) => { const text = done ?? next(); return text !== null && (done !== null || shape(readPage(text)) === shape(block.outerHTML)) ? text : null; }, null);
      parts.push({ text: (kept ?? md) + e.raw.slice(was.length), at: e.at });
      sign = null;
    }
    if (!pairs && !shown.length) add();
    next = end; changed = [];
  };
  let i = 0;
  for (const [at, e] of old.entries()) {
    const mine = place.slice(i, i += e.blocks.length);
    if (!mine.length || mine.some((p, k) => Number.isNaN(p) || p !== mine[0]! + k)) { changed.push({ ...e, at }); continue; }
    write(mine[0]!);
    parts.push({ text: e.raw, at }); next = mine[0]! + mine.length;
    sign = isList(e.blocks[e.blocks.length - 1]!) ? (/^\s*[*+]/.test(e.raw) ? "*" : "-") : null;
  }
  write(now.length);
  /** Neighbours stay as close as they stood; anything new has an empty line around it (`loose`: every changed one too). */
  const page = (loose: boolean): string => {
    const own = (p: (typeof parts)[number] | undefined) => p?.at !== undefined && (!loose || p.text === old[p.at]!.raw), last = parts[parts.length - 1];
    const text = parts.map((p, k) => (p === last || (own(p) && own(parts[k + 1]) && parts[k + 1]!.at === p.at! + 1) ? p.text : `${p.text.replace(/\n+$/, "")}\n\n`)).join("");
    return last?.text === old[old.length - 1]!.raw || !text.trim() ? text : text.trimEnd() + (/\n+$/.exec(source)?.[0] ?? "\n");
  };
  /** Written anew, with the lines that show nowhere at the end. */
  const withHidden = (): string => {
    const fresh = writeFresh(html, strict), all = [fresh.trimEnd(), ...old.filter((e) => !e.blocks.length && e.raw.trim()).map((e) => e.raw.trim())].join("\n\n") + "\n";
    return shape(readPage(all)) === want ? all : fresh;
  };
  const want = shape(html), out = [false, true].map(page).find((text) => shape(readPage(text)) === want) ?? withHidden();
  return /\r\n/.test(stored) && !/(^|[^\r])\n/.test(stored) ? out.replace(/\n/g, "\r\n") : out;
}

// ── the guard ───────────────────────────────────────────────────────────────

const SAME_TAG: Record<string, string> = { B: "STRONG", I: "EM", DEL: "S", STRIKE: "S" };
/** Tags that only group; the editor adds and removes them freely. */
const LOOSE = new Set(["BODY", "P", "TBODY", "THEAD", "COLGROUP", "COL", "LABEL", "INPUT"]);
const NAMES: Record<string, string> = { "#comment": "a hidden HTML comment", IFRAME: "an embedded frame", SUP: "superscript", SUB: "subscript", KBD: "keyboard keys", DL: "a definition list", SCRIPT: "a script", STYLE: "a style sheet", VIDEO: "a video tag", AUDIO: "an audio tag" };

function inventory(html: string): { text: string; things: string[] } {
  const body = parse(html), things: string[] = [];
  body.querySelectorAll<HTMLElement>('[data-type="kept"]').forEach((k) => { things.push(`#kept=${k.dataset.source}`); k.remove(); });
  const walk = (node: Node) => {
    if (node.nodeType === Node.COMMENT_NODE) things.push("#comment");
    if (node instanceof Element) {
      const tag = SAME_TAG[node.nodeName] ?? node.nodeName;
      if (!LOOSE.has(tag)) things.push(tag);
      for (const { name, value } of Array.from(node.attributes)) {
        const table = /^(TABLE|COL|TH|TD)$/.test(tag);
        if (tag === "INPUT" || tag === "LABEL" || tag === "COL" || (table && /^(style|colspan|rowspan)$/.test(name) && (name === "style" ? /^\s*min-width/.test(value) : value === "1"))) continue;
        if ((tag === "A" && /^(target|rel)$/.test(name)) || (tag === "MARK" && name === "style" && node.hasAttribute("data-color"))) continue;
        const side = /^T[HD]$/.test(tag) ? (name === "align" ? value : /^text-align:\s*(\w+);?$/.exec(name === "style" ? value : "")?.[1]) : undefined;
        if (side) { things.push(`${tag} ${side}`); continue; }
        things.push(`${tag} ${name}=${name === "style" ? (node as HTMLElement).style.cssText || value : value}`);
      }
    }
    node.childNodes.forEach(walk);
  };
  walk(body);
  return { text: (body.textContent ?? "").replace(/\s+/g, ""), things };
}

/** The first thing in `before` that is not in `after`, in words for a person; null = nothing is lost. */
function lost(before: string, after: string): string | null {
  const a = inventory(before), b = inventory(after);
  if (a.text !== b.text) return "text the editor can’t show";
  const have = new Map<string, number>();
  for (const thing of b.things) have.set(thing, (have.get(thing) ?? 0) + 1);
  for (const thing of a.things) {
    const n = have.get(thing) ?? 0;
    if (!n) return NAMES[thing] ?? `formatting the editor can’t keep (${thing.toLowerCase()})`;
    have.set(thing, n - 1);
  }
  return null;
}

/** Why this stored page must not be edited here, in words for a person; null = safe. */
export function unsafePage(stored: string): string | null {
  const body = lf(stored);
  if (!body.trim()) return null;
  const html = readPage(body);
  if (/data-comment-id/.test(html)) return "comments anchored in the text";
  if (ANCHORED.test(html)) return "suggested edits";
  const back = readPage(writeFresh(reopened(html), linksIn(body)));
  return shape(back) === shape(html) ? null : lost(html, back) ?? "formatting the editor can’t keep";
}

/** What stands locked on an editable page, one word per box (for counting, never the text itself). */
export function lockedParts(stored: string): string[] {
  return Array.from(parse(readPage(stored)).querySelectorAll<HTMLElement>('[data-type="kept"]')).map(({ dataset: { source = "" } }) =>
    /^<!--/.test(source) ? "HTML comment" : /^---\n/.test(source) ? "front matter" : /^\$/.test(source) ? "formula" : /^\s*\[\^/.test(source) ? "footnote" : /^\s*[`~]/.test(source) ? "code" : /^\[?!\[/.test(source) ? "picture" : `<${/<([a-z][\w-]*)/i.exec(source)?.[1]?.toLowerCase() ?? "other"}>`);
}
