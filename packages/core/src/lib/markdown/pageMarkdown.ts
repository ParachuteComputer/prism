/**
 * A page kept as Markdown: the editor's HTML ⇄ the text the vault stores.
 *
 *   read    Markdown → the HTML the editor opens
 *   write   the editor's HTML → Markdown. What Markdown has no word for stays as ONE line of
 *           HTML: callouts, toggles, columns, embeds, sub-pages, merged or coloured tables.
 *           Every block is read back before it is accepted; a block that would come back
 *           different is stored as its own HTML line instead. So a save never drops formatting.
 *           Blocks nobody touched keep the exact text they had (`source`).
 *   unsafe  why a stored page can't make the trip (it then opens read-only), or null
 *
 * Browser only (it uses the DOM). Loaded with the editor, never by the app shell.
 */
import { generateHTML, generateJSON } from "@tiptap/core";
import { marked } from "marked";
import TurndownService from "turndown";
import { collabExtensions } from "../../editor/collabSchema";
import { taskListsInHtml } from "../html/taskLists";
import { merge3, resolveMerge } from "../sync/merge3";

type Json = { type?: string; attrs?: Record<string, unknown>; marks?: Json[]; content?: Json[]; text?: string };

const extensions = collabExtensions();
const parse = (html: string): HTMLElement => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

const lf = (text: string): string => text.replace(/\r\n?/g, "\n");
/** `[name]: address` lines. They show nowhere on the page, so nothing else here would notice losing one. */
function definitions(body: string): string[] {
  const links = marked.lexer(body).links;
  return body.split("\n").filter((line) => { const name = /^ {0,3}\[([^\]]+)\]:/.exec(line)?.[1]; return !!name && name.toLowerCase().replace(/\s+/g, " ") in links; });
}

// ── reading ─────────────────────────────────────────────────────────────────

/** Is the whole body HTML (what Prism's server stores)? A Markdown page may BEGIN with an HTML block. */
export function isHtmlPage(body: string): boolean {
  if (!body.trim().startsWith("<")) return false;
  return marked.lexer(body).every((t) => t.type === "html" || t.type === "space");
}

export function readPage(body: string): string {
  const text = lf(body);
  if (!text.trim()) return "";
  if (isHtmlPage(text)) return text;
  return taskListsInHtml(marked.parse(text, { async: false }))
    // marked ends a code block's text with a line break that is not in the code.
    .replace(/\n<\/code><\/pre>/g, "</code></pre>")
    // A quote that starts `[!note]` is a callout to other readers, and its first line is the title: that line end counts.
    .replace(/(<blockquote>\n<p>\[![\w-]+\](?:(?!<\/p>|<br>)[^\n])*)\n/g, "$1<br>");
}

// ── comparing ───────────────────────────────────────────────────────────────

/** The editor's own view of some HTML. Empty paragraphs and unset attributes don't count. */
function shape(html: string): string {
  const clean = (n: Json): Json => {
    const attrs = Object.fromEntries(Object.entries(n.attrs ?? {}).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
    const marks = n.marks?.map(clean).sort((a, b) => (a.type! < b.type! ? -1 : 1));
    return {
      type: n.type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(marks?.length ? { marks } : {}), ...(n.text !== undefined ? { text: n.text } : {}),
      ...(n.content ? { content: n.content.filter((c) => n.type !== "doc" || c.type !== "paragraph" || c.content?.length).map(clean) } : {}),
    };
  };
  return JSON.stringify(clean(generateJSON(html || "<p></p>", extensions) as Json));
}

// ── writing ─────────────────────────────────────────────────────────────────

const el = (n: unknown) => n as HTMLElement;
/** One line, so that Markdown reads it as one HTML block whatever is inside. */
const oneLine = (node: HTMLElement): string => node.outerHTML.replace(/\n/g, "&#10;");

/** Can this table be a Markdown table? One header row, one line per cell, no merged, sized or coloured cells. */
function plainTable(table: HTMLElement): boolean {
  return Array.from(table.querySelectorAll("tr")).every((row, r) =>
    Array.from(row.children).every((cell) =>
      cell.nodeName === (r === 0 ? "TH" : "TD") &&
      (cell.getAttribute("colspan") ?? "1") === "1" && (cell.getAttribute("rowspan") ?? "1") === "1" &&
      !cell.hasAttribute("colwidth") && !cell.hasAttribute("data-cell-color") &&
      cell.children.length <= 1 && (!cell.firstElementChild || cell.firstElementChild.nodeName === "P")));
}

function converter(bullet: "-" | "*"): TurndownService {
  const t = new TurndownService({
    headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: bullet, hr: "---", emDelimiter: "*", br: "\\",
    blankReplacement: ((_c: string, n: HTMLElement) => (isPiece(n) ? `\n\n${oneLine(n)}\n\n` : n.nodeName === "SPAN" && n.dataset.type ? n.outerHTML : /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE)$/.test(n.nodeName) ? "\n\n" : "")) as never,
  });
  const escape = t.escape.bind(t);
  t.escape = (s: string) => escape(s)
    .replace(/\\\[\\\[([^\n]*?)\\\]\\\]/g, (_m, inner: string) => `[[${inner.replace(/\\([_*[\]])/g, "$1")}]]`) // a wiki link is the vault's own syntax
    .replace(/\\\[\^([\w-]+)\\\]/g, "[^$1]") // a footnote's mark: plain text to Prism, a footnote to other readers
    .replace(/\\\[!([\w-]+)\\\]/g, "[!$1]") // a quote's `[!note]`
    .replace(/(\w)\\_(?=\w)/g, "$1_")
    .replace(/<(?=[a-zA-Z/!?])/g, "\\<")
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/~~/g, "\\~\\~");
  const isPiece = (n: HTMLElement) => (n.nodeName === "DIV" && (!!n.dataset.type || n.hasAttribute("data-prism-database"))) || n.nodeName === "DETAILS";
  t.addRule("piece", { filter: ((n: unknown) => isPiece(el(n))) as never, replacement: (_c, n) => `\n\n${oneLine(el(n))}\n\n` });
  t.addRule("inlinePiece", { filter: ((n: unknown) => el(n).nodeName === "SPAN" && !!el(n).dataset.type) as never, replacement: (_c, n) => el(n).outerHTML });
  // Marks Markdown has no sign for: the tag, with Markdown inside it.
  t.addRule("inlineTag", {
    filter: ((n: unknown) => /^(U|MARK)$/.test(el(n).nodeName) || (el(n).nodeName === "SPAN" && !el(n).dataset.type && el(n).attributes.length > 0)) as never,
    replacement: (content, n) => { const open = (el(n).cloneNode(false) as HTMLElement).outerHTML; const cut = open.lastIndexOf("</"); return open.slice(0, cut) + content + open.slice(cut); },
  });
  t.addRule("quote", {
    filter: "blockquote",
    replacement: (content) => `\n\n${content.trim().replace(/^(\[![\w-]+\][^\n]*?)\\\n/, "$1\n").replace(/^/gm, "> ").replace(/^> $/gm, ">")}\n\n`,
  });
  t.addRule("strike", { filter: ["s", "del"] as never, replacement: (c) => `~~${c}~~` });
  t.addRule("bareLink", { filter: ((n: unknown) => el(n).nodeName === "A" && el(n).getAttribute("href") === el(n).textContent && /^https?:\/\/[^\s<>]+$/.test(el(n).textContent ?? "")) as never, replacement: (_c, n) => `<${el(n).textContent}>` });
  t.addRule("image", {
    filter: ((n: unknown) => el(n).nodeName === "IMG" && (el(n).hasAttribute("data-align") || el(n).hasAttribute("data-caption") || el(n).hasAttribute("width") || el(n).hasAttribute("height"))) as never,
    replacement: (_c, n) => `\n\n${oneLine(el(n))}\n\n`,
  });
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
const writers = { "-": converter("-"), "*": converter("*") };

const known = new Map<string, string>();
/** One block as Markdown, or as its own line of HTML when Markdown would change it. */
function writeBlock(block: HTMLElement, bullet: "-" | "*"): string {
  const html = block.outerHTML, key = bullet + html;
  let md = known.get(key);
  if (md === undefined) {
    md = writers[bullet].turndown(html);
    if (shape(readPage(md)) !== shape(html)) md = oneLine(block);
    if (known.size > 2000) known.clear();
    known.set(key, md);
  }
  return md;
}

/** The editor's HTML as Markdown, in one fixed style. */
function writeFresh(html: string): string {
  let last: "-" | "*" | null = null;
  const blocks: string[] = [];
  for (const block of Array.from(parse(html).children) as HTMLElement[]) {
    const list = /^(UL|OL)$/.test(block.nodeName);
    // Two lists in a row would read as one: the second takes the other marker.
    const bullet: "-" | "*" = list && last === "-" ? "*" : "-";
    const md = writeBlock(block, bullet);
    if (!md.trim()) continue;
    last = list ? bullet : null;
    blocks.push(md);
  }
  const page = blocks.length ? `${blocks.join("\n\n")}\n` : "";
  if (shape(readPage(page)) === shape(html)) return page;
  // Blocks that are fine alone but not side by side: keep every block as its own HTML line.
  return `${(Array.from(parse(html).children) as HTMLElement[]).map(oneLine).join("\n\n")}\n`;
}

/** What the editor makes of a stored page, as HTML again: whatever its schema can't hold is gone here. */
const throughEditor = (body: string): string => generateHTML(generateJSON(readPage(body) || "<p></p>", extensions), extensions);

/**
 * The page to store. `stored` is the text the editor opened: only the blocks that
 * really changed are written anew, so a save never restyles somebody else's paragraphs
 * (which would also make every later merge clash).
 */
export function writePage(html: string, stored: string): string {
  const fresh = writeFresh(html), source = lf(stored);
  if (!source.trim() || isHtmlPage(source)) return fresh;
  const before = writeFresh(throughEditor(source));
  if (before === source) return fresh;
  const kept = resolveMerge(merge3(fresh, before, source), () => "mine");
  const page = shape(readPage(kept)) === shape(html) ? kept : fresh;
  const lost = definitions(source).filter((d) => !page.includes(d));
  return lost.length ? `${page.trimEnd()}\n\n${lost.join("\n")}\n` : page;
}

// ── the guard ───────────────────────────────────────────────────────────────

const SAME_TAG: Record<string, string> = { B: "STRONG", I: "EM", DEL: "S", STRIKE: "S" };
/** Tags that only group; the editor adds and removes them freely. */
const LOOSE = new Set(["BODY", "P", "TBODY", "THEAD", "COLGROUP", "COL", "LABEL", "INPUT"]);
const NAMES: Record<string, string> = { "#comment": "a hidden HTML comment", IFRAME: "an embedded frame", SUP: "superscript", SUB: "subscript", KBD: "keyboard keys", DL: "a definition list", SCRIPT: "a script", STYLE: "a style sheet", VIDEO: "a video tag", AUDIO: "an audio tag" };

function inventory(html: string): { text: string; things: string[] } {
  const body = parse(html), things: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.COMMENT_NODE) things.push("#comment");
    // Several spaces in a row are nothing in a sentence, but part of what a piece of code says.
    if (node.nodeName === "CODE" && node.parentNode?.nodeName !== "PRE" && /\s\s|\s*\n/.test(node.textContent ?? "")) things.push(`#spaces=${node.textContent}`);
    if (node instanceof Element) {
      const tag = SAME_TAG[node.nodeName] ?? node.nodeName;
      if (!LOOSE.has(tag)) things.push(tag);
      for (const { name, value } of Array.from(node.attributes)) {
        const table = /^(TABLE|COL|TH|TD)$/.test(tag);
        if (tag === "INPUT" || tag === "LABEL" || tag === "COL" || (table && /^(style|colspan|rowspan)$/.test(name) && (name === "style" ? /^\s*min-width/.test(value) : value === "1"))) continue;
        if (tag === "A" && /^(target|rel)$/.test(name)) continue;
        things.push(`${tag} ${name}=${value}`);
      }
    }
    node.childNodes.forEach(walk);
  };
  walk(body);
  return { text: (body.textContent ?? "").replace(/\s+/g, ""), things };
}

/** A formula with line breaks or backslashes: to the editor it is a sentence, and a sentence loses both. */
function formula(body: string): boolean {
  let found = false;
  marked.walkTokens(marked.lexer(body), (t) => {
    if (t.type !== "paragraph" && t.type !== "text" && t.type !== "heading") return;
    const text = t.raw.replace(/(`+)[\s\S]*?\1/g, "");
    if (/\$\$[^$]*[\n\\][^$]*\$\$/.test(text) || /\$(?=\S)[^$\n]*\\[a-zA-Z][^$\n]*\$/.test(text)) found = true;
  });
  return found;
}

/** Why this stored page must not be edited here, in words for a person; null = safe. */
export function unsafePage(stored: string): string | null {
  const body = lf(stored);
  if (!body.trim()) return null;
  if (/^---\n(?!\n)[\s\S]*?\n---(\n|$)/.test(body)) return "a settings block (front matter) at the top";
  // `[^1]: https://…` reads as a link's address, and the mark in the text as a link.
  if (definitions(body).some((d) => d.trim().startsWith("[^"))) return "a footnote that would turn into a link";
  const html = readPage(body);
  if (/data-comment-id/.test(html)) return "comments anchored in the text";
  if (formula(body)) return "a mathematical formula";
  if (/data-suggestion|<(ins|del)\s[^>]*data-/.test(html)) return "suggested edits";
  const before = inventory(html), after = inventory(readPage(writeFresh(throughEditor(body))));
  if (before.text !== after.text) return "text the editor can’t show";
  const have = new Map<string, number>();
  for (const thing of after.things) have.set(thing, (have.get(thing) ?? 0) + 1);
  for (const thing of before.things) {
    const n = have.get(thing) ?? 0;
    if (!n) return thing.startsWith("#spaces") ? "code with several spaces in a row" : NAMES[thing] ?? `formatting the editor can’t keep (${thing.toLowerCase()})`;
    have.set(thing, n - 1);
  }
  return null;
}
