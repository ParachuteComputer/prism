/**
 * Comments and suggested edits kept as records beside a Markdown page (src/direct/comments.ts,
 * packages/core RecordComments.tsx), by two people and an outside program on a real vault.
 */
import { expect, test, type Page } from "@playwright/test";
import { person, until, type Someone } from "./people";
import { serveSite, type Site } from "./site";
import { recordsApi, startParachute, type Api, type Rec, type Stack } from "./stack";

let stack: Stack, site: Site, ana: Someone, ben: Someone, api: Api;
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  stack = await startParachute(); site = await serveSite(); api = recordsApi(stack);
  ana = await person(browser, stack, site, stack.people[0]); ben = await person(browser, stack, site, stack.people[1]);
});
test.afterAll(async () => { await site?.stop(); await stack?.stop(); });

const BODY = "# Beds\n\nPlant peas by the wall.\n\nPlant beans by the wall.\n";
const about = async (page: string) => (await api.call<Rec[]>("GET", "/records?tag=prism-comment&include_body=true&limit=100")).body.filter((r) => r.fields.page === page);
/** Select words of a paragraph the way a person does. */
async function pick(p: Someone, paragraph: string, words: string): Promise<void> {
  await p.editor.locator(":scope > *", { hasText: paragraph }).first().evaluate((el, words) => {
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = text.nextNode(); n; n = text.nextNode()) {
      const at = n.textContent!.indexOf(words); if (at < 0) continue;
      (el.closest(".prose-editor") as HTMLElement).focus();
      getSelection()!.setBaseAndExtent(n, at, n, at + words.length); return;
    }
    throw new Error("no such words");
  }, words);
}
const bubble = (page: Page, name: string) => page.locator(".document-selection-actions").getByRole("button", { name, exact: true }).click();
const marked = (p: Someone) => p.editor.locator("[data-thread]");

test("a comment: a record beside the page, seen by the other at once, answered and resolved; the page's text is not touched", async () => {
  const rec = await api.make("Talk/Beds", BODY); await ana.open(rec.id); await ben.open(rec.id);
  await pick(ana, "Plant beans", "by the wall"); await bubble(ana.page, "Comment on selection");
  await ana.page.getByRole("textbox", { name: "Comment", exact: true }).fill("Too dry there?"); await ana.page.getByRole("dialog").getByRole("button", { name: "Comment", exact: true }).click();
  await until("stored", async () => (await about(rec.id)).length === 1);
  const [c] = await about(rec.id);
  expect(c).toMatchObject({ body: "Too dry there?", tags: ["prism-comment"], fields: { status: "open", anchor: { type: "TextQuoteSelector", exact: "by the wall", prefix: "Plant peas by the wall.\nPlant beans ".slice(-32), suffix: "." } } });
  expect((await api.call("GET", `/records/${c!.id}?include_links=true`)).body).toMatchObject({ links: expect.anything() });
  // The second "by the wall", not the first; on Ben's screen without a reload.
  await expect(marked(ben)).toHaveText("by the wall", { timeout: 20_000 });
  await expect(ben.editor.locator(":scope > *", { hasText: "beans" }).locator("[data-thread]")).toHaveCount(1);
  await marked(ben).click();
  const card = ben.page.locator("aside[aria-label=Comments]"); await expect(card).toContainText("Too dry there?");
  await card.getByRole("textbox", { name: "Reply" }).fill("I will water."); await ben.page.keyboard.press("Enter");
  await expect(ana.page.locator("aside[aria-label=Comments]")).toContainText("I will water.", { timeout: 20_000 });
  await ana.page.getByRole("button", { name: "Resolve thread" }).click();
  await until("resolved", async () => (await about(rec.id)).some((r) => r.id === c!.id && r.fields.status === "resolved"));
  await expect(marked(ana)).toHaveCount(0);
  expect(await api.stored(rec.id)).toMatchObject({ body: BODY, updatedAt: rec.updatedAt });
});

test("the mark finds its words again after the page was edited around them, here and by another program", async () => {
  const rec = await api.make("Talk/Moved", BODY); await ana.open(rec.id);
  await api.call("POST", "/records", { body: "From a script.", tags: ["prism-comment"], fields: { page: rec.id, anchor: { type: "TextQuoteSelector", exact: "beans", prefix: "Plant " } } });
  await expect(marked(ana)).toHaveText("beans", { timeout: 20_000 });
  await ana.type("Plant peas", " First."); await expect(marked(ana)).toHaveText("beans");
  await until("saved", async () => (await api.stored(rec.id)).body.includes("First."));
  await api.write(await api.stored(rec.id), "New top.\n\nThen plant beans, *many*.\n"); await ana.open(rec.id);
  await expect(marked(ana)).toHaveText("beans");
  await marked(ana).click(); await expect(ana.page.locator("aside[aria-label=Comments]")).toContainText("garden-agent");
});

test("a suggested edit: the page stays as it is until somebody accepts; words that changed since are never overwritten", async () => {
  const rec = await api.make("Talk/Suggest", BODY); await ben.open(rec.id);
  for (const [paragraph, words, instead] of [["Plant peas", "peas", "sweet peas"], ["Plant beans", "beans", "kale"]] as const) {
    await pick(ben, paragraph, words); await bubble(ben.page, "Suggest an edit to the selection");
    const box = ben.page.getByRole("textbox", { name: "New words" }); await expect(box).toHaveValue(words); await box.fill(instead);
    await ben.page.getByRole("dialog").getByRole("button", { name: "Suggest edit" }).click(); await expect(box).toHaveCount(0);
  }
  await until("both stored", async () => (await about(rec.id)).map((r) => r.fields.replacement).sort().join() === "kale,sweet peas");
  expect((await api.stored(rec.id)).body).toBe(BODY);
  await ana.open(rec.id); await expect(marked(ana)).toHaveCount(2);
  await ana.page.getByRole("button", { name: "Comments (2 open)" }).click();
  const card = (words: string) => ana.page.locator("aside[aria-label=Comments] [data-comment-id]", { hasText: words });
  await card("sweet peas").getByRole("button", { name: "Accept" }).click();
  await until("in the page", async () => (await api.stored(rec.id)).body === BODY.replace("peas", "sweet peas"));
  await until("marked accepted", async () => (await about(rec.id)).some((r) => r.fields.replacement === "sweet peas" && r.fields.status === "accepted"));
  // Its words change under the other one.
  await ana.editor.locator(":scope > *", { hasText: "Plant beans" }).first().dblclick({ position: { x: 60, y: 8 } }); await ana.page.keyboard.type("leeks");
  await card("kale").getByRole("button", { name: "Accept" }).click();
  await expect(card("kale").getByRole("alert")).toContainText("have changed since");
  await card("kale").getByRole("button", { name: "Decline" }).click();
  await until("declined", async () => (await about(rec.id)).some((r) => r.fields.replacement === "kale" && r.fields.status === "declined"));
  expect((await api.stored(rec.id)).body).not.toContain("kale");
});

const suggest = (page: string, exact: string, replacement: string, prefix = "", suffix = "") => api.call("POST", "/records", { body: "", tags: ["prism-comment"], fields: { page, status: "open", replacement, anchor: { type: "TextQuoteSelector", exact, prefix, suffix } }, links: [{ target: page, relationship: "comment-on" }] });
test("accepting changes the words and nothing beside them: over a line end, in a list somebody else edits, next to a chip, and not without a connection", async () => {
  const body = "One long **line** that\nwas wrapped by hand.\n\n- peas\n- beans\n\nPress <kbd>Ctrl</kbd> now.\n";
  const rec = await api.make("Talk/Exact", body); await ana.open(rec.id);
  await suggest(rec.id, "line that\nwas wrapped", "line that\nwas folded", "One long ", " by hand."); await suggest(rec.id, "beans", "kale", "peas\n");
  await suggest(rec.id, "Press \ufffc now", "Press \ufffc later");
  await expect(marked(ana).first()).toBeVisible({ timeout: 20_000 }); await ana.page.getByRole("button", { name: "Comments (3 open)" }).click();
  const card = (words: string) => ana.page.locator("aside[aria-label=Comments] [data-comment-id]", { hasText: words }), accept = (words: string) => card(words).getByRole("button", { name: "Accept" }).click();
  const list = ana.editor.locator("ul [data-thread]"); await expect(list).toHaveText("beans");
  await api.write(await api.stored(rec.id), body.replace("- peas", "- sweet peas")); await expect(ana.editor).toContainText("sweet peas", { timeout: 20_000 }); await expect(list).toHaveText("beans");
  await ana.offline(true); await accept("kale"); await expect(card("kale").getByRole("alert")).toContainText("No connection"); await expect(ana.editor).not.toContainText("kale");
  await ana.offline(false); await accept("kale"); await expect(card("kale")).toHaveCount(0);
  await accept("folded"); await expect(card("folded")).toHaveCount(0); await accept("later");
  const want = body.replace("- peas\n- beans", "- sweet peas\n- kale").replace("wrapped", "folded").replace("now.", "later.");
  await until("all three stored", async () => (await api.stored(rec.id)).body === want);
  await until("all accepted", async () => (await about(rec.id)).every((r) => r.fields.status === "accepted"));
  // A chip or a locked part can't be typed anew, so no edit is offered over one; and a comment is no related page.
  await ana.editor.locator("p", { hasText: "Press" }).evaluate((el) => { (el.closest(".prose-editor") as HTMLElement).focus(); getSelection()!.selectAllChildren(el); });
  const bar = ana.page.locator(".document-selection-actions"); await expect(bar.getByRole("button", { name: "Comment on selection" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Suggest an edit to the selection" })).toHaveCount(0);
  await pick(ana, "One long", "long"); await expect(bar.getByRole("button", { name: "Suggest an edit to the selection" })).toBeVisible();
  expect(await ana.page.evaluate((id) => (window as never as { prismClient: import("@prism/core/shell").VaultClient }).prismClient.getLinks(id), rec.id)).toEqual([]);
});

test("a suggestion finds its own words again, and never the same words elsewhere", async () => {
  const body = "We grow beans.\n\nFirst dig, then rake it over, and last of all sow the beans.\n"; let rec = await api.make("Talk/Again", body); await ana.open(rec.id);
  await suggest(rec.id, "the beans", "the kale\n", "First dig, then rake it over, and last of all sow ".slice(-32), "."); await expect(marked(ana)).toHaveText("the beans", { timeout: 20_000 });
  // Half of it goes and comes back.
  await pick(ana, "First dig", "beans"); await ana.page.keyboard.press("Delete"); await expect(marked(ana)).not.toHaveText("the beans"); await ana.page.keyboard.press("Control+z"); await expect(marked(ana)).toHaveText("the beans");
  await ana.page.getByRole("button", { name: "Comments (1 open)" }).click(); const accept = ana.page.getByRole("button", { name: "Accept", exact: true });
  // The page is left while Accept is on its way: the suggestion is open again, not lost.
  let go = () => undefined as void; const wait = new Promise<void>((r) => { go = r; });
  await ana.page.route("**/records/**", async (route) => { if (route.request().method() === "PATCH" && (route.request().postData() ?? "").includes("accepted")) await wait; await route.continue(); });
  const [before] = await about(rec.id); await accept.click();
  await ana.page.getByRole("button", { name: "Home", exact: true }).first().click(); await expect(ana.editor).toHaveCount(0); go();
  await until("open again", async () => { const [now] = await about(rec.id); return now!.updatedAt !== before!.updatedAt && now!.fields.status === "open"; });
  await ana.page.unroute("**/records/**"); expect((await api.stored(rec.id)).body).toBe(body);
  await ana.open(rec.id); if (!(await accept.count())) await ana.page.getByRole("button", { name: "Comments (1 open)" }).click();
  await accept.click(); await until("the words, and no stray line end", async () => (await api.stored(rec.id)).body === body.replace("the beans", "the kale"));
  // Its sentence is gone; another ends in the same word.
  rec = await api.make("Talk/Elsewhere", "We grow beans.\n"); await suggest(rec.id, "beans", "kale", "then rake it over, last of all sow ", "."); await ana.open(rec.id);
  await expect(ana.page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible({ timeout: 20_000 }); await expect(marked(ana)).toHaveCount(0);
  if (!(await accept.count())) await ana.page.getByRole("button", { name: "Comments (1 open)" }).click();
  await accept.click(); await expect(ana.page.getByRole("alert").filter({ hasText: "have changed since" })).toBeVisible(); expect((await about(rec.id))[0]!.fields.status).toBe("open");
});

test("comments are no pages: not in the tree, lists, search or tags; and a page deleted for good takes them along", async () => {
  const rec = await api.make("Talk/Gone", "Dig here.\n");
  await api.call("POST", "/records", { body: "Zebrawood note.", tags: ["prism-comment"], fields: { page: rec.id } });
  const seen = await ana.page.evaluate(async () => {
    const c = (window as never as { prismClient: import("@prism/core/shell").VaultClient }).prismClient;
    return JSON.stringify([await c.listTree!(), await c.listNotes({ limit: 500 }), await c.search("Zebrawood"), await c.getTags()]);
  });
  expect(seen).not.toContain("Zebrawood"); expect(seen).not.toContain("prism-comment"); expect(seen).toContain("Talk/Gone");
  await ana.page.evaluate(async (id) => { const c = (window as never as { prismClient: import("@prism/core/shell").VaultClient }).prismClient; await c.trashPage!(id); await c.deleteFromTrash!(id); }, rec.id);
  expect(await about(rec.id)).toEqual([]);
});

test("on a phone: the comments are a drawer, and a comment without a connection keeps its words", async ({ browser }) => {
  const rec = await api.make("Talk/Phone", BODY), phone = await person(browser, stack, site, stack.people[0], { width: 390, height: 844 });
  await phone.open(rec.id); await phone.page.getByRole("button", { name: "Comments", exact: true }).click();
  const drawer = phone.page.getByRole("dialog", { name: "Comments" }); await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Add comment" }).click(); await drawer.getByRole("textbox").first().fill("About all of it.");
  await phone.offline(true); await drawer.getByRole("button", { name: /^(Comment|Post)$/ }).click(); await expect(drawer.getByRole("alert")).toContainText("No connection");
  await phone.offline(false); await drawer.getByRole("button", { name: /^(Comment|Post)$/ }).click();
  await until("stored", async () => (await about(rec.id))[0]?.body === "About all of it.");
  await phone.page.keyboard.press("Escape"); await expect(drawer).toHaveCount(0);
  expect(phone.errors).toEqual([]); await phone.context.close();
});

test("nothing in all this asked a Prism Server, and no page threw", async () => {
  for (const p of [ana, ben]) { expect(await p.page.evaluate(() => (window as never as { prismServerAsked: string[] }).prismServerAsked.filter((r) => !r.endsWith("/api/notifications/unread")))).toEqual([]); expect(p.errors).toEqual([]); }
});
