/**
 * Three-way merge of a Markdown page: the text both sides started from, mine, theirs.
 *
 * The unit is what a person thinks of as one thing: a paragraph, one list item line, one
 * table row, one fenced block, one HTML block. Edits to different units merge. Edits to the
 * same unit (or to units with nothing between them) are a clash: both texts are kept for a
 * person to choose from. Words inside one unit are never joined.
 */
import { diff3Merge } from "node-diff3";

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const OWN_LINE = /^\s*(?:[-*+]\s|\d{1,9}[.)]\s|\||#{1,6}\s|<|>)/;

const ROW = /^\s*(?:\||[-*+]\s|\d{1,9}[.)]\s)/;

/** Cut a page into units. `units.join("\n")` is the page again (with plain line breaks). */
export function splitUnits(text: string): string[] {
  const units: string[] = [];
  let open: string[] = [];
  let fence: string | null = null;
  const close = () => { if (open.length) units.push(open.join("\n")); open = []; };
  for (const line of text.split(/\r\n?|\n/)) {
    if (fence) {
      open.push(line);
      const mark = FENCE.exec(line)?.[1];
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) { fence = null; close(); }
      continue;
    }
    const mark = FENCE.exec(line)?.[1];
    if (mark) { close(); fence = mark; open.push(line); continue; }
    if (!line.trim()) { close(); units.push(line); continue; }
    // A list item, a row, a heading starts a unit; a plain line continues the one before it.
    if (OWN_LINE.test(line)) close();
    open.push(line);
  }
  close();
  return units;
}

/** One place both sides changed. `null` = that side holds nothing there (it removed the unit). */
export interface MergeClash { mine: string | null; base: string | null; theirs: string | null }
export type MergePart = string | MergeClash;
export interface Merge { clean: boolean; parts: MergePart[] }

const text = (units: string[]): string | null => (units.length ? units.join("\n") : null);

export function merge3(mine: string, base: string, theirs: string): Merge {
  const parts = diff3Merge(splitUnits(mine), splitUnits(base), splitUnits(theirs), { excludeFalseConflicts: true })
    .map((r): MergePart => (r.ok ? r.ok.join("\n") : { mine: text(r.conflict!.a), base: text(r.conflict!.o), theirs: text(r.conflict!.b) }));
  return { clean: parts.every((p) => typeof p === "string"), parts };
}

export type Choice = "mine" | "theirs" | "both";
/** The page with every clash decided. "both" keeps the two texts, theirs first. */
export function resolveMerge(merge: Merge, choose: (clash: MergeClash, index: number) => Choice): string {
  let n = 0;
  return merge.parts
    .map((part) => {
      if (typeof part === "string") return part;
      const pick = choose(part, n++);
      if (pick !== "both") return part[pick];
      const texts = [part.theirs, part.mine].filter((t) => t?.trim());
      return texts.join(texts.every((t) => ROW.test(t!)) ? "\n" : "\n\n"); // rows and items stay one table, one list
    })
    .filter((part) => part !== null)
    .join("\n");
}

/** The merged page, or null when a person has to choose. */
export function mergeClean(mine: string, base: string, theirs: string): string | null {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const merged = merge3(mine, base, theirs);
  return merged.clean ? resolveMerge(merged, () => "theirs") : null;
}
