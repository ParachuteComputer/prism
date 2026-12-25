/**
 * Bring an open editor to a newer version of its page, touching only what differs, so the
 * caret, the selection and the undo history of everything else stay where they are.
 * Not an edit: no `update` event, not undoable.
 */
import { createDocument, type Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { diffIndices } from "node-diff3";

const blocksOf = (doc: Node) => {
  const out: Array<{ node: Node; at: number; key: string }> = [];
  // An empty paragraph is where somebody is about to type; the stored page has none.
  doc.forEach((node, at) => { if (node.type.name !== "paragraph" || node.childCount) out.push({ node, at, key: JSON.stringify(node.toJSON()) }); });
  return out;
};

export function putPage(editor: Editor, html: string): void {
  const now = blocksOf(editor.state.doc);
  const next = blocksOf(createDocument(html, editor.schema) as Node);
  const tr = editor.state.tr;
  const changes = diffIndices(now.map((b) => b.key), next.map((b) => b.key)).reverse(); // last first: earlier positions stay true
  for (const { buffer1: [start, count], buffer2: [from, size] } of changes) {
    const nodes = next.slice(from, from + size).map((b) => b.node);
    const old = now[start];
    if (count === 1 && size === 1 && old!.node.isTextblock && old!.node.sameMarkup(nodes[0]!)) {
      // One paragraph changed: replace only the words that differ.
      const a = old!.node.content, b = nodes[0]!.content;
      const head = a.findDiffStart(b), tail = a.findDiffEnd(b);
      if (head === null || !tail) continue;
      const overlap = Math.max(0, head - Math.min(tail.a, tail.b));
      tr.replace(old!.at + 1 + head, old!.at + 1 + tail.a + overlap, nodes[0]!.slice(head, tail.b + overlap));
      continue;
    }
    const last = now[start + count - 1];
    const at = old?.at ?? (last ? last.at + last.node.nodeSize : 0);
    const end = count ? last!.at + last!.node.nodeSize : at;
    if (nodes.length) tr.replaceWith(at, end, nodes); else tr.delete(at, end);
  }
  if (tr.docChanged) editor.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
}
