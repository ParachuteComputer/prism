/**
 * Where a comment belongs, said by the words themselves (a W3C TextQuoteSelector): the page's text
 * carries no mark, and the place is found again after the page was edited or stored as Markdown.
 * https://www.w3.org/TR/annotation-model/#text-quote-selector
 *
 * From Parachute's own `packages/doc-schema/src/anchors.ts` (ParachuteComputer/parachute-surface, AGPL-3.0),
 * so a comment written here is found by Parachute's apps too. Changed here: which of several places wins.
 */
import type { Node } from "@tiptap/pm/model";

export interface TextQuoteSelector {
  type: "TextQuoteSelector";
  /** The selected text itself. */
  exact: string;
  /** Up to `contextLength` characters immediately before the selection. */
  prefix?: string;
  /** Up to `contextLength` characters immediately after the selection. */
  suffix?: string;
}

const DEFAULT_CONTEXT_LENGTH = 32;

interface TextIndex {
  /** The document's text: text nodes joined, blocks separated by "\n". */
  text: string;
  /** toPos[i] = the ProseMirror position of text[i]. */
  toPos: number[];
}

function buildTextIndex(doc: Node): TextIndex {
  let text = "";
  const toPos: number[] = [];
  let pastFirstBlock = false;
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (pastFirstBlock) {
        text += "\n";
        toPos.push(pos); // the boundary maps to the block's opening position
      }
      pastFirstBlock = true;
      return true;
    }
    if (node.isText) {
      const t = node.text ?? "";
      for (let i = 0; i < t.length; i++) toPos.push(pos + i);
      text += t;
      return false;
    }
    if (node.type.name === "hardBreak") {
      text += "\n";
      toPos.push(pos);
      return false;
    }
    if (node.isLeaf && node.isInline) {
      text += "￼"; // object replacement char for atoms (e.g. image)
      toPos.push(pos);
      return false;
    }
    return true;
  });
  return { text, toPos };
}

/**
 * Build a selector for the doc range [from, to) (ProseMirror positions).
 * Returns null when the range contains no visible text.
 */
export function createTextQuoteSelector(
  doc: Node,
  from: number,
  to: number,
  contextLength = DEFAULT_CONTEXT_LENGTH,
): TextQuoteSelector | null {
  const { text, toPos } = buildTextIndex(doc);
  let start = -1;
  let end = -1;
  for (let i = 0; i < toPos.length; i++) {
    const pos = toPos[i] ?? -1;
    if (pos >= from && start === -1) start = i;
    if (pos < to) end = i + 1;
    if (pos >= to) break;
  }
  if (start === -1 || end <= start) return null;
  const selector: TextQuoteSelector = {
    type: "TextQuoteSelector",
    exact: text.slice(start, end),
  };
  const prefix = text.slice(Math.max(0, start - contextLength), start);
  const suffix = text.slice(end, end + contextLength);
  if (prefix) selector.prefix = prefix;
  if (suffix) selector.suffix = suffix;
  return selector;
}

/** How many characters two texts share, from the start or (`end`) from the end. */
function shared(a: string, b: string, end = false): number {
  let n = 0;
  while (n < a.length && n < b.length && (end ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

/**
 * Resolve a selector back to ProseMirror positions. Of several places with the same words, the one
 * whose surroundings share the most characters with the ones on record wins (Parachute's own code
 * asks for the whole context, so an edit nearby would send it to the first place). `near`: how many it
 * shares. Returns null when `exact` does not occur.
 */
export function resolveTextQuoteSelector(doc: Node, { exact, prefix = "", suffix = "" }: TextQuoteSelector): { from: number; to: number; near: number } | null {
  if (!exact) return null;
  const { text, toPos } = buildTextIndex(doc);
  let start = -1, near = -1;
  for (let at = text.indexOf(exact); at !== -1; at = text.indexOf(exact, at + 1)) {
    const end = at + exact.length, n = shared(prefix, text.slice(Math.max(0, at - prefix.length), at), true) + shared(suffix, text.slice(end, end + suffix.length));
    if (n > near) { start = at; near = n; }
  }
  const from = toPos[start], last = toPos[start + exact.length - 1];
  return from === undefined || last === undefined ? null : { from, to: last + 1, near };
}
