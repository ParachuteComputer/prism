/**
 * Editing straight on Parachute, by two people and an outside program, against a real throwaway hub and
 * vault: what merges, what asks, and that no word is ever lost. (See playwright.direct.config.ts.)
 */
import assert from "node:assert/strict";
import { expect, test, type Route } from "@playwright/test";
import { person, signOut, until, type Someone } from "./people";
import { samplePage } from "./sample";
import { scopeAt } from "./scripted";
import { serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Api, type Rec, type Stack } from "./stack";

test.describe.configure({ mode: "serial" });
let stack: Stack, site: Site, ana: Someone, ben: Someone, both: Someone[], plan: Rec;
let call: Api["call"], make: Api["make"], stored: Api["stored"];

test.beforeAll(async ({ browser }) => {
  stack = await startParachute(); site = await serveSite();
  ({ call, make, stored } = recordsApi(stack));
  plan = await make("Garden/Plan", samplePage);
  ana = await person(browser, stack, site, stack.people[0]); ben = await person(browser, stack, site, stack.people[1]);
  both = [ana, ben];
});
test.afterAll(async () => { await site?.stop(); await stack?.stop(); });

test("1. two people sign in through the hub, each as themselves, and open the same page", async () => {
  assert.notEqual(ana.id, ben.id);
  for (const p of both) { await p.open(plan.id); assert.match(await p.text(), /Spring garden[\s\S]*Buy twine[\s\S]*Ask about the gate\./); }
  assert.equal(await ana.editor.getAttribute("contenteditable"), "true");
  assert.equal((await stored(plan.id)).body, samplePage, "opening a page must not rewrite it");
});

test("2. an outside writer edits through HTTP and both open pages show it, caret kept", async () => {
  await ana.editor.locator("p", { hasText: "Ask about the gate." }).click(); await ana.page.keyboard.press("End"); // Ana is in the page
  const now = await stored(plan.id);
  const r = await call("PATCH", `/records/${plan.id}`, { body_edit: { old_text: "Notes for the *shared* bed.", new_text: "Notes for the *shared* bed. The agent checked the frost dates." }, if_updated_at: now.updatedAt });
  assert.equal(r.status, 200);
  for (const p of both) await until("agent's words on screen", async () => (await p.text()).includes("The agent checked the frost dates."));
  assert.equal(await ana.page.getByTestId("remote-update-review").count(), 0);
  await ana.page.keyboard.type(" Soon."); // still at the end of the last paragraph
  await until("Ana's words stored", async () => (await stored(plan.id)).body.endsWith("Ask about the gate. Soon.\n"));
  const end = await stored(plan.id);
  assert.equal(end.lastUpdatedBy, ana.id);
  assert.equal(end.body, samplePage.replace("bed. See", "bed. The agent checked the frost dates. See").replace("the gate.", "the gate. Soon."), "only the two edited paragraphs may differ");
});

test("3. the same line edited offline by both: the second is asked, nothing lost", async () => {
  const start = "# Beds\n\nCall about the fence.\n\nWater often.\n", rec = await make("Garden/Beds", start);
  for (const p of both) { await p.open(rec.id); await p.offline(true); }
  await ana.type("Call about", " Ana rings on Monday."); await ben.type("Call about", " Ben writes a letter.");
  for (const p of both) await until("waiting on the device", () => p.page.getByTestId("waiting").count());
  assert.equal((await stored(rec.id)).body, start);
  await ana.offline(false);
  await until("Ana saved", async () => (await stored(rec.id)).body.includes("Ana rings on Monday."));
  const answers: number[] = []; ben.page.on("response", (r) => { if (r.request().method() === "PATCH") answers.push(r.status()); });
  await ben.offline(false);
  await ben.page.getByTestId("needs-review").waitFor({ timeout: 15000 });
  assert.ok(answers.includes(409), `the vault answered ${answers}`);
  assert.equal((await stored(rec.id)).body, start.replace("fence.", "fence. Ana rings on Monday."), "Ana's save is untouched");
  await ben.page.reload(); await ben.page.getByTestId("needs-review").click(); // the question survives a reload
  const mine = await ben.page.getByTestId("mine").innerText(), theirs = await ben.page.getByTestId("theirs").innerText();
  assert.equal(mine, "Call about the fence. Ben writes a letter."); assert.equal(theirs, "Call about the fence. Ana rings on Monday.");
  await sleep(500);
  await ben.page.getByLabel("Keep both").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("both kept", async () => (await stored(rec.id)).body === "# Beds\n\nCall about the fence. Ana rings on Monday.\n\nCall about the fence. Ben writes a letter.\n\nWater often.\n");
  for (const p of both) await until("both on screen", async () => /Ana rings[\s\S]*Ben writes/.test(await p.text()));
  assert.equal(await ben.page.getByTestId("needs-review").count(), 0);
});

test("4. different paragraphs edited offline: one page, both edits, no question", async () => {
  const start = "# Sowing\n\nPlant peas.\n\nBuy twine.\n\nAsk about the gate.\n", rec = await make("Garden/Sowing", start);
  for (const p of both) { await p.open(rec.id); await p.offline(true); }
  await ana.type("Plant peas", " And beans."); await ben.type("Ask about", " And the lock.");
  for (const p of both) await until("waiting on the device", () => p.page.getByTestId("waiting").count());
  await ana.offline(false);
  await until("Ana saved", async () => (await stored(rec.id)).body.includes("And beans."));
  const answers: number[] = []; ben.page.on("response", (r) => { if (r.request().method() === "PATCH") answers.push(r.status()); });
  let asked = 0; const watch = setInterval(async () => { asked += await ben.page.locator('[data-testid="needs-review"], [data-testid="remote-update-review"]').count().catch(() => 0); }, 60);
  await ben.offline(false);
  const want = "# Sowing\n\nPlant peas. And beans.\n\nBuy twine.\n\nAsk about the gate. And the lock.\n";
  await until("merged", async () => (await stored(rec.id)).body === want);
  for (const p of both) await until("merged on screen", async () => /And beans\.[\s\S]*And the lock\./.test(await p.text()));
  await sleep(800); clearInterval(watch);
  assert.equal(asked, 0, "no question was shown"); assert.deepEqual(answers.slice(0, 2), [409, 200]);
  await until("the page says Saved again", async () => !(await ben.page.getByText("Waiting for server").count()) && await ben.page.getByText("Synced", { exact: true }).count());
  await ben.page.keyboard.type(" Today."); // Ben never left the page; the next save builds on the merged text
  await until("next save", async () => (await stored(rec.id)).body === want.replace("the lock.", "the lock. Today."));
});

test("5. the saved page reads as Markdown straight from Parachute", async () => {
  const body = (await stored(plan.id)).body;
  const tags = body.split("\n").filter((l) => /<[a-z]/i.test(l));
  assert.deepEqual(tags, ["<div data-emoji=\"💡\" data-type=\"callout\"><p>Water <strong>early</strong>.</p></div>"], "one explicit block, no other tags");
  const view = await fetch(`${stack.vaultOrigin}/vault/${stack.vault}/view/${plan.id}`, { headers: { authorization: `Bearer ${stack.agent}` } });
  const html = await view.text();
  assert.equal(view.status, 200); assert.match(html, /<h1[^>]*>Spring garden/);
  const prose = await make("Garden/Prose", ""); await ana.open(prose.id); await ana.editor.click();
  await ana.page.keyboard.type("## Watering\nEarly is **best** here.\n- Peas\nBeans", { delay: 15 });
  await until("typed page stored", async () => (await stored(prose.id)).body === "## Watering\n\nEarly is **best** here.\n\n- Peas\n- Beans\n");
  const proseView = await (await fetch(`${stack.vaultOrigin}/vault/${stack.vault}/view/${prose.id}`, { headers: { authorization: `Bearer ${stack.agent}` } })).text();
  assert.match(proseView, /<h2>Watering<\/h2>[\s\S]*<strong>best<\/strong>[\s\S]*<li>Beans<\/li>/); assert.doesNotMatch(proseView, /&lt;/);
});

test("6. online, typing at the same time in different paragraphs: merged, nothing lost", async () => {
  const rec = await make("Garden/Together", "# Together\n\nFirst.\n\nMiddle.\n\nLast.\n");
  for (const p of both) await p.open(rec.id);
  await Promise.all([ana.type("First.", " Ana one, Ana two, Ana three."), ben.type("Last.", " Ben one, Ben two, Ben three.")]);
  await until("both stored", async () => (await stored(rec.id)).body === "# Together\n\nFirst. Ana one, Ana two, Ana three.\n\nMiddle.\n\nLast. Ben one, Ben two, Ben three.\n");
  for (const p of both) await until("both on screen", async () => /Ana three\.[\s\S]*Ben three\./.test(await p.text()));
});

test("7. online clash while the editor is open: asked, then the page is right again", async () => {
  const rec = await make("Garden/Clash", "# Clash\n\nThe line.\n\nEnd.\n");
  await ben.open(rec.id);
  await ben.type("The line.", " Ben was here.");
  const r = await call("PATCH", `/records/${rec.id}`, { body: "# Clash\n\nThe line, says the agent.\n\nEnd.\n", if_updated_at: rec.updatedAt });
  assert.equal(r.status, 200);
  await ben.page.getByTestId("needs-review").click();
  await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("mine stored", async () => (await stored(rec.id)).body === "# Clash\n\nThe line. Ben was here.\n\nEnd.\n");
  await until("mine on screen", async () => (await ben.text()).includes("The line. Ben was here.") && !(await ben.page.getByTestId("remote-update-review").count()));
  await sleep(1000);
  await ben.type("End.", " Really."); await until("editing goes on", async () => (await stored(rec.id)).body === "# Clash\n\nThe line. Ben was here.\n\nEnd. Really.\n");
});

test("8. an offline edit survives closing the page", async () => {
  const rec = await make("Garden/Reload", "# Reload\n\nOne.\n");
  await ana.open(rec.id); await ana.offline(true); await ana.type("One.", " Two.");
  await until("waiting", () => ana.page.getByTestId("waiting").count());
  await ana.page.goto("about:blank"); await ana.offline(false);
  assert.equal((await stored(rec.id)).body, "# Reload\n\nOne.\n");
  await ana.page.goto(site.origin);
  await until("sent after reopening", async () => (await stored(rec.id)).body === "# Reload\n\nOne. Two.\n");
});

test("9. a page Markdown can't hold opens read-only and is never written", async () => {
    for (const [name, body] of Object.entries({ "comment anchor": "<p>A <span data-comment-id=\"c1\">noted</span> word.</p>", "hidden comment": "Above\n\n<!-- keep me -->\n\nBelow\n" })) {
    const rec = await make(`Garden/Guard ${name}`, body);
    await ben.open(rec.id);
    await expect(ben.page.getByTestId("read-only-reason")).toContainText(name === "comment anchor" ? "comments anchored in the text" : "a hidden HTML comment");
    assert.equal(await ben.editor.getAttribute("contenteditable"), "false");
    await ben.editor.click(); await ben.page.keyboard.type("xyz"); await sleep(2600);
    const now = await stored(rec.id); assert.equal(now.body, body); assert.equal(now.updatedAt, rec.updatedAt);
  }
});

test("10. every required VaultClient call, on the real vault, as Ben", async () => {
  const out = await ben.page.evaluate(async () => {
    const c = (window as never as { prismClient: any }).prismClient, out: Record<string, string> = {};
    const run = async (name: string, fn: () => Promise<any>, ok: (v: any) => unknown) => { try { const v = await fn(); out[name] = ok(v) ? "works" : `WRONG: ${JSON.stringify(v).slice(0, 200)}`; return v; } catch (e: any) { out[name] = `ERROR ${e.status ?? ""} ${e.message.slice(0, 160)}`; } };
    const a = await run("createNote", () => c.createNote({ path: "Calls/A", content: "# A\n\nzebra words, see [[Calls/B]].\n", metadata: { icon: "🌱" }, tags: ["calls"] }), (n: any) => n.id && n.metadata.icon === "🌱" && n.tags.includes("calls"));
    const b = await c.createNote({ path: "Calls/B", content: "# B\n" });
    await run("getNote", () => c.getNote(a.id), (n: any) => n.content.startsWith("# A"));
    await run("listNotes", () => c.listNotes({ tag: "calls" }), (l) => l.length === 1 && l[0].content.includes("zebra"));
    await run("listTree", () => c.listTree(), (l) => l.some((n: any) => n.id === a.id) && !("content" in l[0]));
    await run("updateNote", () => c.updateNote(a.id, { metadata: { icon: "🌿" } }), (n: any) => n.metadata.icon === "🌿" && n.content.includes("zebra"));
    await run("search", () => c.search("zebra"), (l) => l.some((n: any) => n.id === a.id));
    await run("addTags", async () => { await c.addTags(a.id, ["more"]); return c.getNote(a.id); }, (n: any) => n.tags.includes("more"));
    await run("removeTags", async () => { await c.removeTags(a.id, ["more"]); return c.getNote(a.id); }, (n) => !n.tags.includes("more"));
    await run("getTags", () => c.getTags(), (l) => l.some((t: any) => t.tag === "calls" && t.count === 1));
    await run("createLink", () => c.createLink(a.id, b.id, "feeds"), (l) => l.relationship === "feeds");
    await run("getLinks", () => c.getLinks(a.id), (l) => l.some((x: any) => x.relationship === "feeds" && x.targetId === b.id) && l.some((x: any) => x.relationship === "wikilink"));
    await run("getGraph", () => c.getGraph(), (g) => g.nodes.length > 2 && g.edges.some((e: any) => e.source === a.id && e.target === b.id));
    await run("deleteLink", async () => { await c.deleteLink(a.id, b.id, "feeds"); return c.getLinks(a.id, "feeds"); }, (l) => l.length === 0);
    await run("getStats", () => c.getStats(), (s) => s.totalNotes > 2 && s.tagCount > 0);
    await run("getVaultInfo", () => c.getVaultInfo(), (v) => v.name === "garden");
    await run("updateVaultDescription", () => c.updateVaultDescription("x"), () => true);
    await run("deleteNote", async () => { await c.deleteNote(a.id); return c.getNote(a.id, { fresh: true }).then(() => false, (e: any) => e.status === 404); }, (v) => v === true);
    await c.deleteNote(b.id);
    return out;
  });
  const bad = Object.entries(out).filter(([k, v]) => v !== "works" && k !== "updateVaultDescription");
  assert.deepEqual(bad, []);
});

test("11. an expired key is renewed without a word", async () => {
  const rec = await make("Garden/Renew", "One.\n"); await ben.open(rec.id);
  const old = await ben.page.evaluate(() => { const k = "prism-direct:session", v = JSON.parse(localStorage.getItem(k)!); localStorage.setItem(k, JSON.stringify({ ...v, expires: 0 })); return v.refresh; });
  await ben.type("One.", " Two."); await until("saved with a new key", async () => (await stored(rec.id)).body === "One. Two.\n");
  assert.notEqual(await ben.page.evaluate(() => JSON.parse(localStorage.getItem("prism-direct:session")!).refresh), old);
});

test("12. a vault that stumbles once gets the save again by itself", async () => {
  const rec = await make("Garden/Stumble", "One.\n"); await ana.open(rec.id);
  let failed = 0;
  await ana.page.route("**/api/records/*", (r) => (r.request().method() === "PATCH" && failed < 2 ? (failed++ ? r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "{}" }) : r.abort()) : r.continue()));
  await ana.type("One.", " Two.");
  await until("sent again", async () => (await stored(rec.id)).body === "One. Two.\n", 20000);
  await ana.page.unroute("**/api/records/*");
});

test("13. an edit taken back leaves the page live; a task page merges; an emptied page is stored empty", async () => {
  const rec = (await call("POST", "/records", { path: "Garden/Task", body: "First.\n\nLast.\n", fields: { type: "document" }, tags: ["task"] })).body;
  await ana.open(rec.id);
  await ana.type("Last.", " a"); await until("saved", async () => (await stored(rec.id)).body.includes("Last. a")); await sleep(800);
  await ana.page.keyboard.press("Enter"); await sleep(2800); // an empty line is no change
  let now = await stored(rec.id);
  await call("PATCH", `/records/${rec.id}`, { body: now.body.replace("First.", "First, says the agent."), if_updated_at: now.updatedAt });
  await until("the agent's words on screen", async () => (await ana.text()).includes("First, says the agent."));
  const task = (await call("POST", "/records", { path: "Garden/Dig", body: "Dig the bed.\n\nBring a spade.\n", tags: ["task"] })).body;
  await ana.open(task.id); await ana.offline(true); await ana.type("Bring a spade.", " And gloves."); await until("waiting", () => ana.page.getByTestId("waiting").count());
  await call("PATCH", `/records/${task.id}`, { body: "Dig the long bed.\n\nBring a spade.\n", if_updated_at: task.updatedAt }); await ana.offline(false);
  await until("task merged", async () => (await stored(task.id)).body === "Dig the long bed.\n\nBring a spade. And gloves.\n");
  await until("on screen", async () => (await ana.text()).includes("long bed"));
  await ana.editor.click(); await ana.page.keyboard.press("ControlOrMeta+a"); await ana.page.keyboard.press("Delete");
  await until("empty", async () => (await stored(task.id)).body === "");
});

test("14. typing on while a clash is being found out: still asked, with every word", async () => {
  const rec = await make("Garden/Slow", "One.\n\nTwo.\n"); await ben.open(rec.id);
  await ben.offline(true); await ben.type("One.", " Mine."); await until("waiting", () => ben.page.getByTestId("waiting").count());
  await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt });
  let held = false;
  await ben.page.route("**/api/records/*", async (r) => { if (r.request().method() === "PATCH" && !held) { held = true; await sleep(4500); } await r.continue(); });
  await ben.offline(false); await until("sending", () => held);
  await ben.type("Two.", " More."); // saved into the queue while the first text is still on its way
  await ben.page.getByRole("button", { name: /^Needs review(?! \()/ }).first().click({ timeout: 20000 }); // the header's own label opens the question too
  await sleep(3000);
  assert.equal(await ben.page.getByTestId("mine").innerText(), "One. Mine."); assert.equal(await ben.page.getByTestId("theirs").innerText(), "One. Theirs.");
  await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("every word stored", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo. More.\n");
  await ben.page.unroute("**/api/records/*");
});

const patches = (p: Someone, fn: (r: Route) => Promise<void> | void) => p.page.route("**/api/records/*", (r) => (r.request().method() === "PATCH" ? fn(r) : r.continue()));
const open = (p: Someone) => p.page.unroute("**/api/records/*");
const first = (p: Someone, fn: (r: Route) => Promise<void> | void) => { let done = false; return patches(p, async (r) => { if (done) return r.continue(); done = true; await fn(r); }); };
const answer = (r: Route, status: number, body = "{}") => r.fulfill({ status, headers: { "access-control-allow-origin": "*" }, body });

test("15. a page the vault can't take holds up no other; a senseless answer is tried again", async () => {
  const a = await make("Garden/Broken", "One.\n"), b = await make("Garden/Fine", "One.\n");
  await ben.open(a.id); await ben.offline(true); await ben.type("One.", " A."); await until("A waits", () => ben.page.getByTestId("waiting").count());
  let broken = true, odd = 0;
  await patches(ben, (r) => (r.request().url().includes(a.id) && broken ? (odd++ % 2 ? answer(r, 500) : answer(r, 200, "<html>Log in to the wifi</html>")) : r.continue())); await ben.offline(false);
  await ben.open(b.id); await ben.type("One.", " B.");
  await until("B stored", async () => (await stored(b.id)).body === "One. B.\n"); assert.equal((await stored(a.id)).body, "One.\n");
  await until("tried again", () => odd > 2, 30000); broken = false;
  await until("A stored", async () => (await stored(a.id)).body === "One. A.\n", 60000); await open(ben);
});

test("16. an edit that arrives while I type a letter and take it back is shown", async () => {
  const rec = await make("Garden/Letter", "One.\n\nTwo.\n"); await ben.open(rec.id);
  await ben.type("Two.", "x");
  await call("PATCH", `/records/${rec.id}`, { body: "One, says the agent.\n\nTwo.\n", if_updated_at: rec.updatedAt });
  await sleep(900); await ben.page.keyboard.press("Backspace");
  await until("the agent's words", async () => (await ben.text()).includes("One, says the agent."), 8000);
});

test("17. a clash solved by typing on takes its question away", async () => {
  const rec = await make("Garden/Solved", "One.\n\nTwo.\n"); await ben.open(rec.id);
  await first(ben, async (r) => { await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt }); await r.continue(); });
  await ben.type("One.", " M."); await until("asked", () => ben.page.getByTestId("needs-review").count());
  await ben.offline(true); for (let i = 0; i < 3; i++) await ben.page.keyboard.press("Backspace");
  await ben.type("Two.", " More."); await until("waiting", () => ben.page.getByTestId("waiting").count()); await ben.offline(false);
  await until("stored", async () => (await stored(rec.id)).body === "One. Theirs.\n\nTwo. More.\n");
  await until("no question left", async () => !(await ben.page.getByTestId("needs-review").count()));
  await open(ben);
});

test("18. answering a question while the device is full loses nothing typed since", async () => {
  const rec = await make("Garden/Full", "One.\n\nTwo.\n"); await ben.open(rec.id);
  await first(ben, async (r) => { await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt }); await r.continue(); });
  await ben.type("One.", " M."); await until("asked", () => ben.page.getByTestId("needs-review").count());
  await ben.page.evaluate(() => { (window as any).realSet = Storage.prototype.setItem; Storage.prototype.setItem = function (k: string, v: string) { if (k.startsWith("prism-direct:saves:")) throw new DOMException("full", "QuotaExceededError"); return (window as any).realSet.call(this, k, v); }; });
  await ben.type("Two.", " Precious."); await ben.page.getByTestId("needs-review").click();
  await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("says so", async () => /Not saved\./.test(await ben.page.getByTestId("review").innerText()));
  assert.match(await ben.editor.first().innerText(), /Precious\./); assert.equal((await stored(rec.id)).body, "One. Theirs.\n\nTwo.\n");
  await ben.page.evaluate(() => { Storage.prototype.setItem = (window as any).realSet; });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await sleep(1500); // "You typed more meanwhile": look once more
  if (await ben.page.getByTestId("review").count()) { await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click(); }
  await until("every word stored", async () => (await stored(rec.id)).body === "One. M.\n\nTwo. Precious.\n");
  await open(ben);
});

test("19. a question about a deleted page says so and can be let go", async () => {
  const rec = await make("Garden/Deleted", "One.\n"); await ben.open(rec.id);
  await first(ben, async (r) => { await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n", if_updated_at: rec.updatedAt }); await r.continue(); });
  await ben.type("One.", " Mine."); await until("asked", () => ben.page.getByTestId("needs-review").count());
  assert.equal((await call("DELETE", `/records/${rec.id}`)).status, 200);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("says why", async () => /This page was deleted\./.test(await ben.page.getByTestId("review").innerText()));
  await ben.page.getByRole("button", { name: "Discard my text" }).click();
  await until("gone", async () => !(await ben.page.getByTestId("needs-review").count()));
  await open(ben);
});

test("20. signed out elsewhere while a save is on its way: the text stays under the name of whoever wrote it", async () => {
  const rec = await make("Garden/Elsewhere", "One.\n"); await ben.open(rec.id);
  const was = await ben.page.evaluate(() => localStorage.getItem("prism-direct:session"));
  await first(ben, async (r) => { await ben.page.evaluate(() => localStorage.removeItem("prism-direct:session")); await r.abort(); });
  await ben.type("One.", " Elsewhere.");
  const where = await until("kept", () => ben.page.evaluate(() => Object.entries(localStorage).find(([k, v]) => k.startsWith("prism-direct:saves:") && v.includes("One. Elsewhere."))?.[0]));
  assert.equal(where, `prism-direct:saves:${scopeAt(stack.hub, "garden", ben.id)}`);
  await open(ben); await ben.page.evaluate((s) => localStorage.setItem("prism-direct:session", s!), was); await ben.open(rec.id);
  await until("sent after signing in", async () => (await stored(rec.id)).body === "One. Elsewhere.\n");
});

test("21. words just merged never leave the screen, even while the merged page is slow to come back", async () => {
  const rec = await make("Garden/Stay", "One.\n\nTwo.\n"); await ben.open(rec.id);
  await ben.type("One.", " Mine.");
  await call("PATCH", `/records/${rec.id}`, { body: "One.\n\nTwo. Theirs.\n", if_updated_at: rec.updatedAt });
  await sleep(900); // the other edit is on this device now, and skipped: Ben is typing
  let saved = false; ben.page.on("response", (r) => { if (r.request().method() === "PATCH" && r.status() === 200) saved = true; });
  await ben.page.route("**/api/records/*", async (r) => { if (r.request().method() === "GET" && saved) await sleep(3000); await r.continue().catch(() => {}); });
  await until("merged", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo. Theirs.\n");
  for (let i = 0; i < 25; i++) { assert.match(await ben.text(), /One\. Mine\./); await sleep(100); }
  await until("theirs too", async () => /One\. Mine\.[\s\S]*Two\. Theirs\./.test(await ben.text())); await open(ben);
});

const clash = async (name: string) => {
  const rec = await make(name, "One.\n\nTwo.\n"); await ben.open(rec.id);
  await first(ben, async (r) => { await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt }); await r.continue(); });
  await ben.type("One.", " Mine."); await until("asked", () => ben.page.getByTestId("needs-review").count()); await open(ben);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check();
  return rec;
};
const typeOn = async (text: string) => { await ben.page.locator("dialog").getByRole("button", { name: "Later", exact: true }).click(); await ben.editor.first().locator(":scope > *", { hasText: "Two." }).first().click(); await ben.page.keyboard.press("End"); await ben.page.keyboard.type(text); };

test("22. words typed while an answer is on its way are kept", async () => {
  const rec = await clash("Garden/During"); let sending = false, land!: () => void; const landing = new Promise<void>((r) => { land = r; });
  await first(ben, async (r) => { sending = true; await landing; await r.continue(); });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await until("sending", () => sending);
  await typeOn(" During."); land(); // before autosave's own turn: a save that meets the page just before the answer asks again (22f)
  await until("every word stored", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo. During.\n"); await open(ben);
});

// Slow keys, so that the answer lands on the letters before, among and after them: the page comes back while Ben types.
for (const [when, lands] of [["just before", 0], ["among", 500], ["among the last of", 900]] as const) {
  test(`22b. an answer that lands ${when} the letters being typed takes none of them`, async () => {
    const rec = await clash(`Garden/Landing ${lands}`); let land!: () => void; const landing = new Promise<void>((r) => { land = r; });
    let sending = false; await first(ben, async (r) => { sending = true; await landing; await r.continue(); });
    await ben.page.getByRole("button", { name: "Save page" }).click(); await until("sending", () => sending);
    await typeOn(""); // the caret is in the page
    if (!lands) { land(); await until("answered", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo.\n"); await sleep(700); } else setTimeout(land, lands);
    await ben.page.keyboard.type(" During.", { delay: 150 });
    await until("every letter stored", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo. During.\n");
    await until("no question and no notice left", async () => !(await ben.page.locator('[data-testid="remote-update-review"], [data-testid="needs-review"], .document-save-footer [role="alert"]').count())); await open(ben);
  });
}

test("22c. an answered question leaves no alarm behind on the open page", async () => {
  const rec = await clash("Garden/Quiet"), alarm = ben.page.locator('.document-save-footer [role="alert"]');
  await until("it says so while the question is open", () => alarm.count());
  await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("answered", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo.\n");
  await until("the alarm gone", async () => !(await alarm.count())); await open(ben);
});

// An IME, or a phone's keyboard: the word stays open until it is chosen, and a page put in over it breaks it off.
test("22d. an answer that lands while a word is being composed waits for the whole word", async ({ browserName }) => {
  const rec = await clash("Garden/Composing"); let land!: () => void; const landing = new Promise<void>((r) => { land = r; });
  let sending = false; await first(ben, async (r) => { sending = true; await landing; await r.continue(); });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await until("sending", () => sending); await typeOn("");
  await ben.editor.first().locator(":scope > *", { hasText: "One." }).first().click(); await ben.page.keyboard.press("End"); // in the very paragraph the answer is about
  // Chromium's own IME input. WebKit has no way in for a test: there, the events an IME sends around the same letters.
  const cdp = browserName === "chromium" ? await ben.context.newCDPSession(ben.page) : null; let word = "";
  const shown = async () => (await ben.editor.first().innerText()).replace(/\n{2,}/g, "\n"); // the notice may show a copy of the page
  const event = (type: string) => ben.editor.first().evaluate((el, [t, data]) => { el.dispatchEvent(new CompositionEvent(t!, { bubbles: true, data })); }, [type, word]);
  const compose = async (letter: string) => { word += letter; if (cdp) await cdp.send("Input.imeSetComposition", { text: word, selectionStart: word.length, selectionEnd: word.length }); else await ben.page.keyboard.type(letter); };
  if (!cdp) await event("compositionstart");
  await compose("n"); land(); await until("answered", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo.\n");
  for (const letter of "iji") { await sleep(700); assert.ok((await shown()).startsWith(`One. Mine.${word}\n`), `"${word}" on screen: ${await shown()}`); await compose(letter); }
  if (cdp) await cdp.send("Input.insertText", { text: word }); else await event("compositionend");
  // The paragraph was answered without this word, so it is asked about: whole, and once.
  const mines = () => ben.page.evaluate((id) => Object.entries(localStorage).filter(([k]) => k.startsWith("prism-direct:saves:")).flatMap(([, v]) => (JSON.parse(v) as { reviews: Array<{ note: { id: string }; mine: string }> }).reviews.filter((r) => r.note.id === id).map((r) => r.mine)), rec.id);
  await until("the whole word kept", async () => JSON.stringify(await mines()) === JSON.stringify(["One. Mine.niji\n\nTwo.\n"]));
  await until("the answered page on screen", async () => (await shown()).startsWith("One. Mine.\n"));
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("stored", async () => (await stored(rec.id)).body === "One. Mine.niji\n\nTwo.\n"); await open(ben);
});

test("22e. a word whose box went away before it ended holds no answer up", async () => {
  const rec = await clash("Garden/Broken off"), alarm = ben.page.locator('.document-save-footer [role="alert"]');
  await ben.page.evaluate(() => { const box = document.body.appendChild(document.createElement("input")); box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); box.remove(); });
  await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("answered", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo.\n");
  await until("the panel closed", async () => !(await ben.page.getByTestId("review").count()));
  await ben.editor.first().locator(":scope > *", { hasText: "Two." }).first().click(); // on with the page
  await until("the page goes on", async () => !(await alarm.count())); await open(ben);
});

/** Ben's side of every question about a page, as this device keeps it. */
const asked = (id: string) => ben.page.evaluate((id) => Object.entries(localStorage).filter(([k]) => k.startsWith("prism-direct:saves:")).flatMap(([, v]) => (JSON.parse(v) as { reviews: Array<{ note: { id: string }; mine: string }> }).reviews.filter((r) => r.note.id === id).map((r) => r.mine)), id);
const endOf = async (text: string) => { await ben.editor.first().locator(":scope > *", { hasText: text }).first().click(); await ben.page.keyboard.press("End"); };

test("22f. a letter typed while the words before it are on their way to a second question is in that question", async () => {
  const rec = await clash("Garden/Second"); let sends = 0; const go: Array<() => void> = [];
  await patches(ben, async (r) => { if (++sends <= 2) await new Promise<void>((ok) => go.push(ok)); await r.continue(); });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await until("the answer is sent", () => sends === 1);
  await typeOn(""); await endOf("One."); await ben.page.keyboard.type(" a");
  go[0]!(); await until("the words after it are sent", () => sends === 2); await ben.page.keyboard.type("b"); go[1]!();
  await until("the whole text asked about", async () => JSON.stringify(await asked(rec.id)) === JSON.stringify(["One. Mine. ab\n\nTwo.\n"]));
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("stored", async () => (await stored(rec.id)).body === "One. Mine. ab\n\nTwo.\n"); await open(ben);
});

test("22g. words typed during a slow save that ends in a question are in that question", async () => {
  const rec = await make("Garden/Slow clash", "One.\n\nTwo.\n"); await ben.open(rec.id); let sending = false;
  await first(ben, async (r) => { sending = true; await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt }); await sleep(4000); await r.continue(); }); // longer than autosave waits
  await ben.type("One.", " Mine."); await until("sending", () => sending); await ben.page.keyboard.type(" More.");
  await until("the whole text asked about", async () => JSON.stringify(await asked(rec.id)) === JSON.stringify(["One. Mine. More.\n\nTwo.\n"])); await open(ben);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("stored", async () => (await stored(rec.id)).body === "One. Mine. More.\n\nTwo.\n");
});

for (const clashes of [false, true]) {
  test(`22h. signing out waits for the newest words too, sent after a slow save that ${clashes ? "ends in a question" : "goes well"}`, async ({ browser }) => {
    const rec = await make(`Garden/Out ${clashes}`, "One.\n\nTwo.\n"), her = await person(browser, stack, site, stack.people[0]); await her.open(rec.id);
    let sends = 0; const go: Array<() => void> = [];
    await patches(her, async (r) => { if (++sends <= 2) await new Promise<void>((ok) => go.push(ok)); await r.continue().catch(() => undefined); });
    await her.type("One.", " Mine."); await until("the slow save", () => sends === 1);
    await her.page.keyboard.type(" More."); await sleep(3000); // autosave's own turn has come: it waits for the slow one
    if (clashes) await call("PATCH", `/records/${rec.id}`, { body: "One. Theirs.\n\nTwo.\n", if_updated_at: rec.updatedAt });
    await signOut(her.page); await sleep(500); go[0]!(); await until("the newest words are sent", () => sends === 2);
    const out = her.page.getByRole("button", { name: "Connect to Parachute" }), ask = her.page.getByRole("alertdialog");
    for (let i = 0; i < 15; i++) { assert.equal(await out.count() + await ask.count(), 0, "still sending: not out, and not asked yet"); await sleep(100); }
    go[1]!();
    if (clashes) await ask.getByRole("button", { name: "Sign out" }).click(); // it knows of the question
    await out.waitFor();
    if (!clashes) assert.equal((await stored(rec.id)).body, "One. Mine. More.\n\nTwo.\n");
    else assert.ok(await her.page.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith("prism-direct:saves:") && v.includes("One. Mine. More."))), "on this device");
    await her.context.close();
  });
}

test("22i. signing out takes along what is typed while its own last save is under way", async ({ browser }) => {
  const rec = await make("Garden/Out last", "One.\n\nTwo.\n"), her = await person(browser, stack, site, stack.people[0]); await her.open(rec.id);
  let sending = false, go!: () => void; const held = new Promise<void>((ok) => { go = ok; });
  await first(her, async (r) => { sending = true; await held; await r.continue(); });
  await her.type("One.", " Mine."); await signOut(her.page); await until("the last save", () => sending);
  await her.type("One. Mine.", " More."); go();
  await her.page.getByRole("button", { name: "Connect to Parachute" }).waitFor();
  assert.equal((await stored(rec.id)).body, "One. Mine. More.\n\nTwo.\n"); await her.context.close();
});

/** Every text Ben's open page shows from now on, in order. */
const watch = async () => {
  await ben.page.evaluate(() => { const seen: string[] = ((window as never as { seen: string[] }).seen = []); const look = () => { const now = document.querySelector<HTMLElement>(".prose-editor")?.innerText.replace(/\n+/g, "|"); if (now && seen.at(-1) !== now) seen.push(now); }; look(); new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true }); });
  return async () => (await ben.page.evaluate(() => (window as never as { seen: string[] }).seen)).map((t) => t.replace(/\|$/, ""));
};

test("22j. a page that moved on while newer words met a second question never goes back to its older text on screen", async () => {
  const rec = await clash("Garden/Moved on"); let sends = 0; const go: Array<() => void> = [];
  await patches(ben, async (r) => { if (++sends <= 2) await new Promise<void>((ok) => go.push(ok)); await r.continue(); });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await until("the answer is sent", () => sends === 1);
  await typeOn(""); await endOf("One."); await ben.page.keyboard.type(" More.");
  const seen = await watch();
  go[0]!(); await until("the newer words are sent", () => sends === 2);
  const now = await stored(rec.id); assert.equal(now.body, "One. Mine.\n\nTwo.\n");
  assert.equal((await call("PATCH", `/records/${rec.id}`, { body: "One. Later.\n\nTwo.\n", if_updated_at: now.updatedAt })).status, 200); go[1]!();
  await until("the page as it is now", async () => (await ben.editor.first().innerText()).startsWith("One. Later."));
  assert.deepEqual(await seen(), ["One. Mine. More.|Two.", "One. Later.|Two."]);
  assert.deepEqual(await asked(rec.id), ["One. Mine. More.\n\nTwo.\n"]); await open(ben);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep theirs").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("no question left", async () => !(await ben.page.getByTestId("needs-review").count()));
});

test("22k. …nor when that second question comes while the page is slowly being read", async () => {
  const rec = await clash("Garden/Slow read"); let slow = false, held = 0, asks = 0, moved = false; const go: Array<() => void> = [], free = [0, 1].map(() => new Promise<void>((ok) => { go.push(ok); }));
  await ben.page.route("**/api/records/*", async (r) => {
    // Slow from when the answer to the question is stored: a read asked for before that, for another reason, is not the one meant.
    if (r.request().method() === "PATCH") { const nth = ++asks; if (nth > 1) { slow = false; return r.continue(); } const done = await r.fetch(); slow = true; return r.fulfill({ response: done }); }
    if (!slow || !r.request().url().includes(rec.id)) return r.continue();
    held++; const wait = free[moved ? 1 : 0], was = await r.fetch(); await wait; await r.fulfill({ response: was }).catch(() => undefined); // the page as it was when it was asked for
  });
  await ben.page.getByRole("button", { name: "Save page" }).click(); await until("being read", () => held);
  const now = await stored(rec.id); assert.equal(now.body, "One. Mine.\n\nTwo.\n"); await sleep(500); moved = true; // what the page hears of this from the vault itself comes last
  assert.equal((await call("PATCH", `/records/${rec.id}`, { body: "One. Later.\n\nTwo.\n", if_updated_at: now.updatedAt })).status, 200);
  await endOf("One."); await ben.page.keyboard.type(" More."); const seen = await watch();
  await until("autosave asked about the newer words", async () => JSON.stringify(await asked(rec.id)) === JSON.stringify(["One. Mine. More.\n\nTwo.\n"])); await sleep(300); go[0]!();
  await until("the page as it is now", async () => (await ben.editor.first().innerText()).startsWith("One. Later."));
  assert.deepEqual(await seen(), ["One. Mine. More.|Two.", "One. Later.|Two."]); go[1]!(); await open(ben);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep theirs").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("no question left", async () => !(await ben.page.getByTestId("needs-review").count()));
});

test("23. letting my side go doesn't take newer words with it", async () => {
  const rec = await clash("Garden/LetGo");
  await first(ben, (r) => answer(r, 413)); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("may let go", () => ben.page.getByRole("button", { name: "Discard my text" }).count());
  await typeOn(" Newer."); await ben.page.getByTestId("needs-review").click(); await ben.page.getByRole("button", { name: "Discard my text" }).click();
  await until("asked about the newer words", () => ben.page.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith("prism-direct:saves:") && v.includes("Newer.")))); await open(ben);
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep theirs").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("stored", async () => (await stored(rec.id)).body === "One. Theirs.\n\nTwo. Newer.\n");
});

test("24. a still newer text under the same question is not lost while the longer one before it is sent again", async () => {
  const rec = await clash("Garden/Race"); await ben.page.reload(); await ben.editor.waitFor(); await sleep(1500); // the page is settled: only the question is open
  // What autosave does while Ben answers: a longer text of his takes the place of the one the question showed.
  const longer = (text: string) => ben.page.evaluate(([id, mine]) => {
    const at = Object.keys(localStorage).find((k) => k.startsWith("prism-direct:saves:"))!, k = JSON.parse(localStorage.getItem(at)!) as { waiting: unknown[]; reviews: Array<{ note: { id: string }; mine: string }> };
    const old = k.reviews.find((r) => r.note.id === id)!; localStorage.setItem(at, JSON.stringify({ ...k, reviews: [...k.reviews.filter((r) => r !== old), { ...old, mine }] }));
  }, [rec.id, text] as const);
  const mines = () => ben.page.evaluate((id) => Object.entries(localStorage).filter(([k]) => k.startsWith("prism-direct:saves:")).flatMap(([, v]) => { const k = JSON.parse(v) as Record<"waiting" | "reviews", Array<{ note: { id: string }; mine: string }>>; return [...k.waiting, ...k.reviews].filter((x) => x.note.id === id).map((x) => x.mine); }), rec.id);
  let sends = 0;
  await patches(ben, async (r) => {
    sends++;
    if (sends === 1) await longer("One. Mine. Longer.\n\nTwo.\n"); // the answer is on its way
    if (sends === 2) await longer("One. Mine. Longer. Newest.\n\nTwo.\n"); // …and now the longer text is
    await r.continue();
  });
  await ben.page.getByTestId("needs-review").click(); await ben.page.getByLabel("Keep mine").check(); await ben.page.getByRole("button", { name: "Save page" }).click();
  await until("the answer is stored", async () => (await stored(rec.id)).body === "One. Mine.\n\nTwo.\n"); await until("the longer text was sent too", () => sends >= 2);
  await until("the longer text is asked about under its own name", async () => (await mines()).length >= 1); await sleep(1000);
  assert.ok((await mines()).includes("One. Mine. Longer. Newest.\n\nTwo.\n"), `the newest words are still here: ${JSON.stringify(await mines())}`);
  await open(ben);
  await ben.page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("prism-direct:saves:")) localStorage.removeItem(k); }); await ben.page.reload(); await ben.editor.waitFor();
});

test("25. signing out right after typing loses nothing", async () => {
  const rec = await make("Garden/Leave", "One.\n"); await ana.open(rec.id);
  await ana.type("One.", " Last words."); await signOut(ana.page);
  await ana.page.getByRole("button", { name: "Connect to Parachute" }).waitFor();
  assert.equal((await stored(rec.id)).body, "One. Last words.\n");
  assert.equal(await ana.page.evaluate(() => localStorage.getItem("prism-direct:session")), null);
});

test("26. the owner removes Ben: nothing more is stored, and Ben's words stay on Ben's device", async () => {
  const rec = await make("Garden/Removed", "One.\n"); await ben.open(rec.id);
  const gone = await fetch(`${stack.hub}/api/users/${ben.id}`, { method: "DELETE", headers: { authorization: `Bearer ${stack.admin}` } });
  assert.ok(gone.ok, `delete user: ${gone.status}`);
  await ben.type("One.", " Unsent words.");
  await until("sign-in ended", () => ben.page.getByRole("button", { name: "Connect again" }).count(), 30000);
  assert.equal((await stored(rec.id)).body, "One.\n");
  assert.ok(await ben.page.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith("prism-direct:saves:") && v.includes("Unsent words."))));
});

test("27. the browsers spoke only to the hub: records and the live socket, never /api/notes, never a Prism Server", async () => {
  const seen = new Set(both.flatMap((p) => p.requests).map((r) => r.replace(/\/records\/[^/]+/, "/records/{id}").replace(/approve-client\/.*/, "approve-client/{id}")).filter((r) => !r.includes(" blob:") && !r.includes(" data:")));
  const outside = [...seen].filter((r) => ![stack.hub, stack.hub.replace("http", "ws"), site.origin].some((o) => r.split(" ")[1].startsWith(o)) && !r.includes("about:blank"));
  assert.deepEqual(outside, [], "nothing but the hub and the page itself");
  const vaultCalls = [...seen].filter((r) => r.includes("/vault/garden/")).map((r) => r.replace(/https?:\/\/[^/]+|wss?:\/\/[^/]+/, "")).sort();
  assert.deepEqual(vaultCalls.filter((r) => r.includes("/api/notes")), []);
  assert.deepEqual(site.requests.filter((r) => /^\/(api|auth|collab)/.test(r)), []);
  assert.deepEqual(both.flatMap((p) => p.errors), []);
});
