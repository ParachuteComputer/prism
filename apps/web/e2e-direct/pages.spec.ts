/**
 * Pages straight on Parachute: history and restore, move, duplicate, Trash, files, read-only pages, names
 * with dots, and who you are connected as. A real throwaway hub and vault; the outcome is read back over
 * plain HTTP, as any other program on the vault would see it.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page, type Route } from "@playwright/test";
import type { VaultClient } from "@prism/core/shell";
import { connect, person, signOut, throughHub, until, type Someone } from "./people";
import { serveSite, type Site } from "./site";
import { portOpen, recordsApi, sleep, startParachute, type Api, type Rec, type Stack } from "./stack";

test.describe.configure({ mode: "default" });
let stack: Stack, site: Site, ana: Someone, api: Api;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test.beforeAll(async ({ browser }) => {
  stack = await startParachute(); site = await serveSite(); api = recordsApi(stack);
  ana = await person(browser, stack, site, stack.people[0]);
});
test.afterAll(async () => {
  await site?.stop(); await stack?.stop();
  for (const port of stack?.ports ?? []) expect(await portOpen(port)).toBe(false);
});

/** Run something with the app's own client, in the app's page, as Ana. */
const asAna = <A, T>(fn: (c: Required<VaultClient>, a: A) => Promise<T>, arg: A): Promise<T> =>
  ana.page.evaluate(([code, a]) => (0, eval)(`(${code})`)((window as never as { prismClient: unknown }).prismClient, a) as Promise<T>, [fn.toString(), arg] as const);
/** The refusal a call ends in: its machine word, or its status, or its class. */
const refused = <A>(fn: (c: Required<VaultClient>, a: A) => Promise<unknown>, arg: A): Promise<string> =>
  ana.page.evaluate(async ([code, a]) => { try { await (0, eval)(`(${code})`)((window as never as { prismClient: unknown }).prismClient, a); return "no refusal"; } catch (e) { const x = e as { code?: string; status?: number; name?: string }; return String(x.code ?? x.status ?? x.name); } }, [fn.toString(), arg] as const);
const menu = async (page: Page, item: string | RegExp) => { await page.getByRole("button", { name: "Page actions", exact: true }).click(); await page.getByRole("menuitem", { name: item }).first().click(); };
const paths = async (prefix: string) => (await api.call<Rec[]>("GET", `/records?path_prefix=${encodeURIComponent(prefix)}&limit=100`)).body.map((r) => r.path).sort();

test("history: every version with its own text and fields; restoring puts one back and can itself be undone", async () => {
  const rec = await api.make("History/Plan", "First words.\n", { fields: { stage: "draft" }, tags: ["blue"] });
  const two = await api.write(rec, "Second words.\n");
  await api.call("PATCH", `/records/${rec.id}`, { fields: { stage: "final" }, if_updated_at: two.updatedAt });
  const list = await asAna((c, id) => c.listNoteVersions(id), rec.id);
  expect(list.total).toBeGreaterThanOrEqual(1);
  const oldest = list.versions[list.versions.length - 1]!;
  expect(oldest).toMatchObject({ op: "update", path: "History/Plan", metadata: { stage: "draft" }, contentLength: "First words.\n".length });
  expect(await asAna((c, a) => c.getNoteVersion(a.id, a.ix), { id: rec.id, ix: oldest.versionIx })).toMatchObject({ content: "First words.\n", metadata: { stage: "draft" } });
  // Somebody wrote meanwhile: the version on screen was judged against an older page, so nothing is replaced.
  expect(await refused((c, a) => c.restoreNoteVersion(a.id, a.ix, a.old), { id: rec.id, ix: oldest.versionIx, old: rec.updatedAt })).toBe("HistoryConflictError");
  const now = await api.stored(rec.id); expect(now.body).toBe("Second words.\n");
  const back = await asAna((c, a) => c.restoreNoteVersion(a.id, a.ix, a.now), { id: rec.id, ix: oldest.versionIx, now: now.updatedAt });
  expect(back).toMatchObject({ content: "First words.\n", metadata: { stage: "draft" }, tags: ["blue"], path: "History/Plan" });
  const undo = await asAna((c, id) => c.listNoteVersions(id), rec.id);
  expect(await asAna((c, a) => c.getNoteVersion(a.id, a.ix), { id: rec.id, ix: undo.versions[0]!.versionIx })).toMatchObject({ content: "Second words.\n", metadata: { stage: "final" } });
});

test("history on screen: the panel shows the versions, and Restore puts the page back while it is open", async () => {
  const rec = await api.make("History/Beds", "Dig the short bed.\n");
  await api.write(rec, "Dig the long bed.\n");
  await ana.open(rec.id);
  await menu(ana.page, /version history/i);
  await ana.page.getByRole("button", { name: /Saved|Changed|version/i }).last().click();
  await ana.page.getByRole("button", { name: /^Restore/ }).first().click();
  await ana.page.getByRole("button", { name: /^(Restore|Confirm|Yes)/ }).last().click();
  await until("restored in the vault", async () => (await api.stored(rec.id)).body === "Dig the short bed.\n");
  await until("restored on screen", async () => (await ana.text()).includes("short bed"));
});

test("move: a page takes its sub-pages along, links to it follow, a taken name and its own inside are refused", async () => {
  const top = await api.make("Move/Bed", "# Bed\n"), sub = await api.make("Move/Bed/Peas", "Peas.\n"), deep = await api.make("Move/Bed/Peas/Sowing", "Sow.\n");
  await api.make("Move/Bedding", "Not inside.\n"); await api.make("Shed/bed 2", "Taken.\n");
  const links = await api.make("Move/Links", "See [[Move/Bed]] and [[Move/Bed/Peas|the peas]].\n");
  expect(await refused((c, id) => c.movePage(id, { newPath: "Shed/Bed 2" }), top.id)).toBe("path_conflict"); // other capitals, same name to a person
  expect(await refused((c, id) => c.movePage(id, { newParentPath: "Move/Bed/Peas" }), top.id)).toBe("into_own_subtree");
  expect(await refused((c, a) => c.movePage(a.id, { newParentPath: "Shed", ifUpdatedAt: a.old }), { id: top.id, old: "2020-01-01T00:00:00.000Z" })).toBe("conflict");
  expect(await paths("Move/Bed")).toEqual(["Move/Bed", "Move/Bed/Peas", "Move/Bed/Peas/Sowing", "Move/Bedding"]);
  const r = await asAna((c, id) => c.movePage(id, { newParentPath: "Shed" }), top.id);
  expect(r).toMatchObject({ ok: true, path: "Shed/Bed" });
  expect([await api.stored(top.id), await api.stored(sub.id), await api.stored(deep.id)].map((x) => x.path)).toEqual(["Shed/Bed", "Shed/Bed/Peas", "Shed/Bed/Peas/Sowing"]);
  expect((await api.stored(links.id)).body).toBe("See [[Shed/Bed]] and [[Shed/Bed/Peas|the peas]].\n");
});

const failOnce = async (match: (r: Route) => boolean) => {
  let done = false;
  await ana.page.route("**/api/records**", (r) => { if (!done && match(r)) { done = true; return r.abort(); } return r.continue(); });
  return () => ana.page.unroute("**/api/records**");
};

test("move stopped half-way: the rest is named, and finishing it moves only the rest", async () => {
  const top = await api.make("Half/Bed", "# Bed\n"), sub = await api.make("Half/Bed/Peas", "Peas.\n");
  const heal = await failOnce((r) => r.request().method() === "PATCH" && r.request().url().includes(top.id));
  const r = await asAna((c, id) => c.movePage(id, { newParentPath: "Barn" }), top.id); await heal();
  expect(r).toMatchObject({ ok: false, moved: [{ id: sub.id }], partial: { remaining: 1, failed: { id: top.id } } });
  expect(await paths("Half/")).toEqual(["Half/Bed"]); // the page stays until everything inside has gone
  expect(await asAna((c, a) => c.movePage(a.id, { moveId: a.moveId }), { id: top.id, moveId: r.partial!.resume.moveId })).toMatchObject({ ok: true, moved: [{ id: top.id }] });
  expect(await paths("Barn/")).toEqual(["Barn/Bed", "Barn/Bed/Peas"]);
});

test("move whose answer is lost: the vault is asked where things are; still no connection, and the same move finishes it later", async () => {
  const lose = (more: (r: Route) => boolean) => { let sent = false; return ana.page.route("**/api/records**", async (r) => { if (!sent && r.request().method() === "PATCH") { sent = true; await r.fetch(); return r.abort(); } return sent && more(r) ? r.abort() : r.continue(); }); };
  const one = await api.make("Unsure/Bed", "Bed.\n"); await api.make("Unsure/Bed/Peas", "Peas.\n");
  await lose(() => false); expect(await asAna((c, id) => c.movePage(id, { newParentPath: "Sure" }), one.id)).toMatchObject({ ok: true }); await ana.page.unroute("**/api/records**");
  expect(await paths("Sure/")).toEqual(["Sure/Bed", "Sure/Bed/Peas"]);
  await lose(() => true); expect(await asAna((c, id) => c.movePage(id, { newParentPath: "Later" }), one.id)).toMatchObject({ ok: false, partial: { remaining: 2 } }); await ana.page.unroute("**/api/records**");
  expect(await paths("Sure/")).toEqual(["Sure/Bed"]);
  expect(await asAna((c, id) => c.movePage(id, { newParentPath: "Later" }), one.id)).toMatchObject({ ok: true }); expect(await paths("Later/")).toEqual(["Later/Bed", "Later/Bed/Peas"]);
  expect(await asAna((c, id) => c.movePage(id, { newParentPath: "", moveId: "Later/Bed" }), one.id)).toMatchObject({ ok: true, moved: [] }); // "Finish move" pressed once too often
});

test("Trash stopped half-way says so, and asking again finishes it", async () => {
  const top = await api.make("Stop/Barrow", "Bed.\n"); await api.make("Stop/Barrow/Peas", "Peas.\n");
  const heal = await failOnce((r) => r.request().method() === "PATCH" && r.request().url().includes(top.id));
  expect(await refused((c, id) => c.trashPage(id), top.id)).toBe("partial"); await heal();
  await asAna((c, id) => c.trashPage(id), top.id);
  expect((await api.stored(top.id)).tags).toEqual(["prism-trashed"]);
});

test("duplicate: a file keeps its ending, a title with a slash stays one name, a type stays a type, and a database's rows are not doubled", async () => {
  const csv = await api.make("Kinds/budget.csv", "a,b\n1,2\n"), project = await api.make("Kinds/food/PROJECT", "Food.\n", { fields: { title: "Food / Water" } });
  const typed = await api.make("Kinds/Typed", "One.\n", { types: ["org.example/plan"] });
  const base = await api.make("Kinds/Books", "", { fields: { prism_type: "database", prism_database: { version: 1, source: { tags: ["book"] }, views: [] } } });
  await api.make("Kinds/Books/One", "One.\n", { tags: ["book"] }); await api.make("Kinds/Books/One/Inside", "Inside.\n"); await api.make("Kinds/Books/About", "About.\n");
  const copy = (id: string) => asAna((c, a) => c.duplicatePage(a, { requestId: a }), id);
  expect((await copy(csv.id)).path).toBe("Kinds/budget (copy).csv"); expect((await copy(project.id)).path).toBe("Kinds/food/Food-Water (copy)");
  expect(await api.stored((await copy(typed.id)).id)).toMatchObject({ types: ["org.example/plan"], tags: [] });
  expect(await copy(base.id)).toMatchObject({ created: 2, rows: 1, skipped: 1 }); expect(await paths("Kinds/Books (copy)/")).toEqual(["Kinds/Books (copy)/About"]);
});

test("duplicate: the copy holds its own sub-pages, points at them, keeps its names, and has no history of comments", async () => {
  const sub = await api.make("Dup/Plan/Peas", "Back to [[Dup/Plan]].\n", { fields: { prism_order: 5 } });
  const body = `See [[Dup/Plan/Peas\\|peas]] and [[Else/Where]].\n\n<div data-page-id="${sub.id}" data-type="child-page"></div>\n\n\`\`\`html\n<div data-type="child-page" data-page-id="${sub.id}"></div>\n\`\`\`\n\nA <span data-comment-id="c1">noted</span> word.\n`;
  const top = await api.make("Dup/Plan", body, { fields: { title: "The plan", icon: "🌱", prism_locked: true }, tags: ["computer.parachute/task", "blue"] });
  const r = await asAna((c, id) => c.duplicatePage(id, { requestId: "one" }), top.id);
  expect(r).toMatchObject({ ok: true, path: "Dup/Plan (copy)", created: 2, filesPending: [] });
  const copy = await api.stored(r.id), inside = (await api.call<Rec[]>("GET", `/records?path_prefix=${encodeURIComponent("Dup/Plan (copy)/")}&include_body=true`)).body;
  expect(inside.map((p) => [p.path, p.body, p.fields])).toEqual([["Dup/Plan (copy)/Peas", "Back to [[Dup/Plan (copy)]].\n", { prism_order: 5 }]]);
  expect(copy.body).toBe(`See [[Dup/Plan (copy)/Peas\\|peas]] and [[Else/Where]].\n\n<div data-page-id="${inside[0]!.id}" data-type="child-page"></div>\n\n\`\`\`html\n<div data-type="child-page" data-page-id="${sub.id}"></div>\n\`\`\`\n\nA noted word.\n`);
  expect(copy.fields).toEqual({ title: "The plan (copy)", icon: "🌱" });
  expect(copy.tags.sort()).toEqual(["blue", "computer.parachute/task"]);
  expect((await api.stored(top.id)).body).toBe(body);
});

test("duplicate whose copy is there already, said in words that break off: asking again still makes no second one", async () => {
  const top = await api.make("Cut", "Cut.\n"); let n = 0;
  const half = createServer((_q, a) => { a.writeHead(409, { "content-type": "application/json", "content-length": "500", "access-control-allow-origin": "*" }); a.write('{"error":"'); setTimeout(() => a.destroy(), 200); });
  await new Promise<void>((r) => half.listen(0, "127.0.0.1", r));
  const route = async (r: Route) => { if (r.request().method() !== "POST" || ++n > 2) return r.fallback(); if (n === 1) { await r.fetch(); return r.abort(); } return r.continue({ url: `http://127.0.0.1:${(half.address() as AddressInfo).port}/` }); };
  await ana.context.route("**/api/records", route);
  for (let i = 0; i < 2; i++) await refused((c, id) => c.duplicatePage(id, { requestId: "cut" }), top.id);
  expect(await asAna((c, id) => c.duplicatePage(id, { requestId: "cut" }), top.id)).toMatchObject({ ok: true }); expect(n).toBe(3);
  await ana.context.unroute("**/api/records", route); half.closeAllConnections(); half.close();
  expect((await paths("Cut")).length).toBe(2); // the page and one copy
});

test("duplicate whose answer is lost: asking again finishes that copy and makes no second one", async () => {
  const top = await api.make("Lost/Plan", "One.\n"); await api.make("Lost/Plan/Sub", "Two.\n");
  let lost = false;
  await ana.page.route("**/api/records", async (r) => { if (r.request().method() === "POST" && !lost) { lost = true; await r.fetch(); return r.abort(); } return r.continue(); });
  expect(await refused((c, id) => c.duplicatePage(id, { requestId: "lost" }), top.id)).toBe("TypeError");
  expect(await asAna((c, id) => c.duplicatePage(id, { requestId: "lost" }), top.id)).toMatchObject({ ok: true, created: 2 });
  await ana.page.unroute("**/api/records");
  expect(await paths("Lost/")).toEqual(["Lost/Plan", "Lost/Plan (copy)", "Lost/Plan (copy)/Sub", "Lost/Plan/Sub"]);
});

test("Trash: a page goes with its sub-pages and its files, out of every list, and comes back whole", async () => {
  const top = await api.make("Trash/Bed", "# Bed\n\nzucchini words\n", { tags: ["blue"], fields: { stage: "x" } }), sub = await api.make("Trash/Bed/Peas", "Peas.\n");
  const file = await asAna(async (c, a) => c.uploadAttachment(a.id, new File([Uint8Array.from(atob(a.png), (x) => x.charCodeAt(0))], "bed.png", { type: "image/png" })), { id: top.id, png: PNG });
  expect((await asAna((c, id) => c.trashPage(id), top.id)).trashed.sort()).toEqual([top.id, sub.id].sort());
  expect(await asAna((c) => c.listTrash("bed"), 0)).toMatchObject({ total: 1, items: [{ id: top.id, title: "Bed", descendants: 1, canRestore: true }] });
  expect((await api.stored(top.id))).toMatchObject({ body: top.body, tags: ["blue", "prism-trashed"] });
  await asAna((c, id) => c.restoreFromTrash(id), top.id);
  for (const was of [top, sub]) { const now = await api.stored(was.id); expect([now.body, now.path, now.fields, now.tags]).toEqual([was.body, was.path, was.fields, was.tags]); }
  const kept = await fetch(`${stack.vaultOrigin}/vault/garden${file.url}`, { headers: { authorization: `Bearer ${stack.agent}` } });
  expect(kept.status).toBe(200);
  // For good: only what is in the Trash, with what went there along with it.
  expect(await refused((c, id) => c.deleteFromTrash(id), top.id)).toBe("not_in_trash");
  await asAna(async (c, id) => { await c.trashPage(id); await c.deleteFromTrash(id); }, top.id);
  for (const id of [top.id, sub.id]) expect((await api.call("GET", `/records/${id}`)).status).toBe(404);
});

test("Trash on screen: Move to Trash in the page menu, Restore in the Trash", async () => {
  const rec = await api.make("Screen/Old plan", "Old words.\n"); await ana.open(rec.id);
  await menu(ana.page, /trash/i);
  await until("in the Trash", async () => (await api.stored(rec.id)).tags.includes("prism-trashed"));
  await ana.page.getByRole("button", { name: "Trash", exact: true }).first().click();
  await ana.page.getByRole("button", { name: "Restore Old plan" }).click();
  await until("back", async () => !(await api.stored(rec.id)).tags.includes("prism-trashed"));
  await ana.page.keyboard.press("Escape");
});

test("a file: stored by the vault, named by its own address, shown with the person's key, kept by a copy", async () => {
  const rec = await api.make("Files/Bed", "Look:\n");
  const file = await asAna(async (c, a) => c.uploadAttachment(a.id, new File([Uint8Array.from(atob(a.png), (x) => x.charCodeAt(0))], "bed one.png", { type: "image/png" })), { id: rec.id, png: PNG });
  expect(file).toMatchObject({ name: "bed one.png", mimeType: "image/png", size: 70 }); expect(file.url).toMatch(/^\/api\/storage\/\d{4}-\d{2}-\d{2}\/[\w.-]+\.png$/);
  await api.write(rec, `Look:\n\n![the bed](${file.url})\n`);
  await ana.open(rec.id);
  await until("the picture is drawn", () => ana.editor.locator("img").evaluate((i: HTMLImageElement) => i.src.startsWith("blob:") && i.naturalWidth === 1));
  await ana.type("Look:", " here."); // the address on screen is a blob:, the one stored must not be
  await until("saved", async () => (await api.stored(rec.id)).body === `Look: here.\n\n![the bed](${file.url})\n`);
  const copy = await asAna((c, id) => c.duplicatePage(id, { requestId: "files" }), rec.id);
  await asAna(async (c, id) => { await c.trashPage(id); await c.deleteFromTrash(id); }, rec.id);
  await ana.open(copy.id);
  await until("the copy still shows it", () => ana.editor.locator("img").evaluate((i: HTMLImageElement) => i.naturalWidth === 1));
});

const COMMENTS = "Dig the bed.\n\nA <span data-comment-id=\"c1\">noted</span> word, <span data-comment-id=\"c2\">twice</span>.\n";
for (const [what, body, why] of [
  ["comments", COMMENTS, "comments anchored in the text"],
  ["open suggestions", "<p>Dig <span data-suggestion=\"insert\" data-suggestion-id=\"s1\" data-user=\"Ben\">the long</span> bed.</p>", "suggested edits"],
  ["formatting Markdown can't hold", "Press <kbd>Ctrl</kbd>.\n", "keyboard keys"],
  ["a formula", "$$\n\\alpha \\\\\n\\beta\n$$\n", "a mathematical formula"],
] as const) {
  test(`a page with ${what} opens read-only, says why, and is never written`, async () => {
    const rec = await api.make(`Guard/${what}`, body); await ana.open(rec.id);
    await expect(ana.page.getByTestId("read-only-reason")).toContainText(why);
    await expect(ana.editor).toHaveAttribute("contenteditable", "false");
    await ana.editor.click(); await ana.page.keyboard.type("xyz"); await sleep(2600); // longer than autosave waits
    expect(await api.stored(rec.id)).toMatchObject({ body, updatedAt: rec.updatedAt });
  });
}

test("an open page that gets its first comment from elsewhere: my words and the comment both stay, then it is read-only", async () => {
  const rec = await api.make("Guard/Later", "Dig the bed.\n\nA noted word, twice.\n"); await ana.open(rec.id);
  await ana.type("Dig the bed.", " Today.");
  await api.write(rec, COMMENTS);
  const both = COMMENTS.replace("the bed.", "the bed. Today.");
  await until("both stored", async () => (await api.stored(rec.id)).body === both);
  await ana.open(rec.id);
  await expect(ana.page.getByTestId("read-only-reason")).toBeVisible();
  expect((await api.stored(rec.id)).body).toBe(both);
});

test("a type with a dotted root name is a name like any other: listed, filtered, added, a database's source", async () => {
  const name = "computer.parachute/release-note";
  const rec = await api.make("Types/One", "One.\n", { tags: [name] }); await api.make("Types/Two", "Two.\n");
  expect(await asAna((c) => c.getTags(), 0)).toContainEqual({ tag: name, count: 1 });
  expect((await asAna((c, t) => c.listNotes({ tag: t }), name)).map((n) => n.id)).toEqual([rec.id]);
  expect((await asAna((c, t) => c.search("One", [t]), name)).map((n) => n.id)).toEqual([rec.id]);
  await ana.open(rec.id);
  await expect(ana.page.getByText(name).first()).toBeVisible();
  // In the page's own Tags row
  await ana.page.getByRole("button", { name: /add tag/i }).first().click();
  await ana.page.keyboard.type("org.example/bed"); await ana.page.keyboard.press("Enter");
  await until("added", async () => (await api.stored(rec.id)).tags.includes("org.example/bed"));
  // As the source of a new database, from the slash menu
  const page = await api.make("Types/Board", "Start.\n"); await ana.open(page.id);
  await ana.type("Start.", ""); await ana.page.keyboard.press("Enter"); await ana.page.keyboard.type("/table view"); await sleep(400); await ana.page.keyboard.press("Enter");
  const dialog = ana.page.getByRole("dialog"); await dialog.getByRole("textbox").first().fill(name);
  await dialog.getByRole("button", { name: /create|insert|add/i }).last().click();
  await until("a database over it", async () => (await api.call<Rec[]>("GET", "/records?path_prefix=Types/&limit=50")).body.some((r) => JSON.stringify(r.fields).includes(`"tags":["${name}"]`)));
});

test("a wiki link in a table and in a callout: shown by its label, opened, kept by an edit beside it", async () => {
  await api.make("Wiki/Bed two", "The second bed.\n");
  const body = "Start.\n\n| Bed | Crop |\n| --- | --- |\n| [[Wiki/Bed two\\|bed two]] | Peas |\n\n<div data-emoji=\"💡\" data-type=\"callout\"><p>See [[Wiki/Bed two|the other]].</p></div>\n";
  const rec = await api.make("Wiki/Links", body); await ana.open(rec.id);
  const links = ana.editor.locator("[data-wikilink], .wikilink"); await expect(links).toHaveCount(2);
  await ana.editor.locator("td", { hasText: "Peas" }).click(); await ana.page.keyboard.press("End"); await ana.page.keyboard.type(" early");
  await until("saved", async () => (await api.stored(rec.id)).body === body.replace("Peas", "Peas early"));
});

test("a hub too busy to renew the key is not a hub that ended it: the words wait, then go by themselves", async () => {
  const rec = await api.make("Who/Busy", "One.\n"); await ana.open(rec.id);
  let asked = 0;
  await ana.page.route("**/oauth/token", (r) => { asked++; return r.fulfill({ status: 429, headers: { "access-control-allow-origin": "*" }, body: "{}" }); });
  try {
    await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!) as object, expires: 0 })); });
    await ana.type("One.", " Patient words.");
    await expect.poll(() => asked).toBeGreaterThan(0);
    await expect(ana.page.getByTestId("waiting")).toBeVisible();
    await expect(ana.page.getByTestId("ended")).toHaveCount(0);
  } finally { await ana.page.unroute("**/oauth/token"); }
  await until("sent without being asked", async () => (await api.stored(rec.id)).body === "One. Patient words.\n", 60_000);
});

test("connected as: the vault and hub are named; access that ends says so, keeps the words, and connecting again sends them", async () => {
  const rec = await api.make("Who/Page", "One.\n"); await ana.open(rec.id);
  await ana.page.getByRole("button", { name: "Account menu" }).click();
  await expect(ana.page.getByTestId("connected-to")).toHaveText(`Connected to garden at ${new URL(stack.hub).host}`);
  // The hub ends the session: the refresh token is dead and the key has run out.
  await ana.page.evaluate(async () => {
    const k = "prism-direct:session", s = JSON.parse(localStorage.getItem(k)!) as { hub: string; clientId: string; refresh: string };
    await fetch(`${s.hub}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ client_id: s.clientId, token: s.refresh }) });
    localStorage.setItem(k, JSON.stringify({ ...s, expires: 0 }));
  });
  await ana.type("One.", " Unsent words.");
  await expect(ana.page.getByTestId("ended")).toContainText("Your access to garden ended.", { timeout: 30_000 });
  await ana.type("One.", " And these.");
  await ana.page.getByRole("button", { name: "Connect again" }).click(); // at once: autosave has not run yet
  await throughHub(ana.page, stack, site, ana.who);
  await until("every word sent", async () => (await api.stored(rec.id)).body === "One. Unsent words. And these.\n", 40_000);
});

test("another tab signs out: words typed in this one stay under the name of who typed them, and go out when they return", async () => {
  const rec = await api.make("Who/Tabs", "One.\n"); await ana.open(rec.id);
  const other = await ana.context.newPage(); await other.goto(site.origin); await signOut(other); await other.getByRole("button", { name: "Connect to Parachute" }).waitFor(); await other.close();
  await expect(ana.page.getByTestId("moved")).toContainText("You signed out in another tab.");
  await ana.type("One.", " Left behind."); await ana.page.getByRole("button", { name: "Reload" }).click();
  await expect(ana.page.getByTestId("parked")).toContainText(`1 unsent change for garden at ${new URL(stack.hub).host}`);
  expect((await api.stored(rec.id)).body).toBe("One.\n");
  await connect(ana.page, stack, site, ana.who);
  // What page those words were built on is no longer certain, so the person is asked, never overruled.
  await ana.page.getByTestId("needs-review").click(); await ana.page.getByLabel("Keep mine").check(); await ana.page.getByRole("button", { name: "Save page" }).click();
  await until("sent", async () => (await api.stored(rec.id)).body === "One. Left behind.\n");
});

test("two tabs left behind by a sign-out each keep their own words for the same page", async () => {
  const rec = await api.make("Who/Both", "One.\n\nTwo.\n"); await ana.open(rec.id);
  const second = await ana.context.newPage(); await second.goto(`${site.origin}/#page=${rec.id}`); await second.locator(".prose-editor").waitFor(); await sleep(1500);
  const third = await ana.context.newPage(); await third.goto(site.origin); await signOut(third); await third.getByRole("button", { name: "Connect to Parachute" }).waitFor();
  await ana.type("One.", " First tab."); await second.locator(".prose-editor > *", { hasText: "Two." }).first().click(); await second.keyboard.press("End"); await second.keyboard.type(" Second tab.");
  await until("both kept", () => third.evaluate(() => { const all = Object.entries(localStorage).filter(([k]) => k.startsWith("prism-direct:saves:")).map(([, v]) => v).join(); return all.includes("First tab.") && all.includes("Second tab."); }));
  await third.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("prism-direct:saves:")) localStorage.removeItem(k); });
  await second.close(); await third.close(); await ana.page.reload(); await connect(ana.page, stack, site, ana.who);
});

test("signing out with words that can't be sent asks first, and leaves no key and no page text of others behind", async () => {
  const rec = await api.make("Who/Out", "One.\n"); await ana.open(rec.id);
  await ana.offline(true); await ana.type("One.", " Offline words."); await until("waiting", () => ana.page.getByTestId("waiting").count());
  await ana.page.route("**/api/records/*", (r) => (r.request().method() === "PATCH" ? r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "{}" }) : r.continue()));
  await ana.offline(false); // only now: the words go out the moment there is a connection
  await signOut(ana.page);
  const ask = ana.page.getByRole("alertdialog"); await expect(ask).toContainText("1 change has not reached garden.");
  await ask.getByRole("button", { name: "Sign out" }).click();
  await ana.page.getByRole("button", { name: "Connect to Parachute" }).waitFor();
  const left = await ana.page.evaluate(() => Object.keys(localStorage));
  expect(left).not.toContain("prism-direct:session"); expect(left.filter((k) => k.startsWith("prism-direct:saves:"))).toHaveLength(1);
});

test("what only a Prism Server can do is not offered: no agent, messages, inbox, workspace settings, sharing or updates", async ({ browser }) => {
  const ben = await person(browser, stack, site, stack.people[1]);
  const rec = await api.make("Who/Plain", "One.\n"); await ben.open(rec.id); const page = ben.page;
  const none = async (names: RegExp, where = page.locator("body")) => { for (const role of ["button", "menuitem", "tab"] as const) expect(await where.getByRole(role, { name: names }).allTextContents()).toEqual([]); };
  const serverOnly = /\bagent\b|^messages|^inbox|automations|workspace settings|^share|^updates$|save as template|notify me/i;
  await page.getByRole("button", { name: "Tools", exact: true }).click(); await expect(page.getByRole("button", { name: "People" })).toBeVisible(); // the vault's own tools stay
  await none(serverOnly); await expect(page.getByText("Some shortcuts are unavailable")).toHaveCount(0);
  await page.getByRole("button", { name: "Page actions", exact: true }).click(); await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible(); await none(serverOnly); await page.keyboard.press("Escape");
  await menu(page, /version history/i); await expect(page.getByRole("heading", { name: "Version history" })).toBeVisible(); await none(serverOnly);
  await page.getByRole("button", { name: "Account menu" }).click(); await page.getByRole("menuitem", { name: "Settings" }).click();
  expect(await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button").allTextContents()).toEqual(["Appearance", "Advanced"]);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.keyboard.press("Control+k"); await page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("textbox")).first().fill("agent"); await sleep(400);
  expect(await page.getByRole("option", { name: /agent|inbox/i }).allTextContents()).toEqual([]); await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const bar = page.getByRole("navigation", { name: "Mobile workspace" }); await expect(bar.getByRole("button", { name: "More" })).toBeVisible(); await none(serverOnly, bar);
  await bar.getByRole("button", { name: "More" }).click(); await sleep(400); await none(serverOnly, page.getByRole("dialog").first());
  await ben.context.close();
});

test("nothing in all this went to /api/notes or to a Prism Server, and no page threw", async () => {
  expect(ana.requests.filter((r) => /\/api\/notes/.test(r))).toEqual([]);
  expect(site.requests.filter((r) => /^\/(api\/(?!storage\/)|auth|collab)/.test(r))).toEqual([]);
  expect(ana.errors).toEqual([]);
});
