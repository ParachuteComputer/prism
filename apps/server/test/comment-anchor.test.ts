/**
 * A comment's place is the `comment` mark in the page, keyed by the thread's id. The mark used
 * to be written to HTML but never read back: any edit made outside Prism (an agent, a script,
 * another app) re-read the page, every comment lost its id, and the next save stored
 * `data-comment-id=""` in the vault: comments unpinned for good, in paragraphs nobody touched.
 */
import { test, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { collabSchema } from "../src/collab";
import { contentToYUpdate, hocuspocus, loadDocumentState, reconcileLoadedDocs, resetConversionState, resetReconcileState, storeDocumentState, yDocToHtml } from "../src/collab";
import { stopConversionWorkers } from "../src/convert/service";
import { vaultClient } from "../src/parachute";
import { installFakeVault, resetDb, type FakeVault } from "./helpers";

let fv: FakeVault;
beforeEach(() => { resetDb(); resetReconcileState(); resetConversionState(); fv = installFakeVault(); });
afterEach(async () => {
  hocuspocus.flushPendingStores();
  for (const d of [...hocuspocus.documents.values()]) await hocuspocus.unloadDocument(d);
  resetConversionState();
  fv.restore();
});
after(() => stopConversionWorkers());

const pin = (id: string, words: string, resolved = false) => `<span data-comment-id="${id}" data-resolved="${resolved}">${words}</span>`;
const PAGE = `<p>Plant ${pin("c-peas", "peas")} early.</p><p>Buy ${pin("c-twine", "twine", true)} and ${pin("c-nets", "nets")}.</p><p>Ask about the gate.</p>`;
const PINS = [["peas", "c-peas", false], ["twine", "c-twine", true], ["nets", "c-nets", false]];

/** Where each comment sits, as the open editor sees it. */
function pins(doc: Y.Doc): unknown[] {
  const out: unknown[] = [];
  yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment("default"), collabSchema()).descendants((n) => {
    for (const m of n.marks) if (m.type.name === "comment") out.push([n.text, m.attrs.id, m.attrs.resolved]);
  });
  return out;
}
const stored = (id: string) => fv.notes.get(id)!.content;

test("a stored page's comments keep their ids and resolved state when it is read back", () => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, contentToYUpdate(PAGE));
  assert.deepEqual(pins(doc), PINS);
  const once = yDocToHtml(doc), again = new Y.Doc();
  Y.applyUpdate(again, contentToYUpdate(once));
  assert.equal(yDocToHtml(again), once, "byte-stable from the first store on");
});

test("an edit made outside, while the page is open, unpins no comment on screen or in the vault", { timeout: 60_000 }, async () => {
  fv.put({ id: "open", tags: [], content: PAGE, updatedAt: "2026-02-01T00:00:00.000Z" });
  const doc = await loadDocumentState("open", new Y.Doc());
  assert.deepEqual(pins(doc), PINS);
  const now = fv.notes.get("open")!;
  await vaultClient("primary").updateNote("open", { content: now.content.replace("the gate", "the old gate"), ifUpdatedAt: now.updatedAt! });
  await reconcileLoadedDocs({ documents: new Map([["open", doc]]) });
  assert.match(yDocToHtml(doc), /the old gate/, "the outside edit is on the page");
  assert.deepEqual(pins(doc), PINS);
  // Somebody types on, and the page is saved.
  const p = new Y.XmlElement("paragraph"); p.insert(0, [new Y.XmlText("Water often.")]);
  doc.getXmlFragment("default").push([p]);
  await storeDocumentState("open", doc);
  assert.match(stored("open"), /Water often\./);
  assert.doesNotMatch(stored("open"), /data-comment-id=""/, "no empty link reaches the vault");
  for (const id of ["c-peas", "c-twine", "c-nets"]) assert.match(stored("open"), new RegExp(`data-comment-id="${id}"`));
});

test("an outside edit in the commented paragraph itself keeps its comments, and a closed page re-opened after one does too", { timeout: 60_000 }, async () => {
  fv.put({ id: "same", tags: [], content: PAGE, updatedAt: "2026-02-01T00:00:00.000Z" });
  const doc = await loadDocumentState("same", new Y.Doc());
  const now = fv.notes.get("same")!;
  await vaultClient("primary").updateNote("same", { content: now.content.replace("Buy ", "Buy more "), ifUpdatedAt: now.updatedAt! });
  await reconcileLoadedDocs({ documents: new Map([["same", doc]]) });
  assert.match(yDocToHtml(doc), /Buy more /);
  assert.deepEqual(pins(doc), PINS);
  resetReconcileState(); // a restart: nothing in memory
  const later = fv.notes.get("same")!;
  await vaultClient("primary").updateNote("same", { content: later.content.replace("early", "in March"), ifUpdatedAt: later.updatedAt! });
  const reopened = await loadDocumentState("same", new Y.Doc());
  assert.match(yDocToHtml(reopened), /in March/);
  assert.deepEqual(pins(reopened), PINS);
});
