/**
 * No network, from the first moment: the app opens, what was read is there, words wait and go out once.
 * And what must not be there: anything of a vault after signing out, anything of one person for another,
 * anything read with wider access once there is less, and anything but the app's own files in the worker's hands.
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect as playwright, test, type Page, type Route } from "@playwright/test";
import { connect, controlled, namedApp, person, signOut, throughHub, until, type Someone } from "./people";
import { jwt, scopeAt } from "./scripted";
import { BUILT, serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Api, type Stack } from "./stack";

const expect = playwright.configure({ timeout: 20_000 }); // a cold start on a busy machine takes its time
let stack: Stack, site: Site, api: Api;
test.beforeAll(async () => { stack = await startParachute(); site = await serveSite(); api = recordsApi(stack); });
test.afterAll(async () => { await site?.stop(); await stack?.stop(); });

/** Everything this origin keeps on the device, as text: every storage a page or a worker has. */
const onDevice = (page: Page) => page.evaluate(async () => {
  const all: string[] = [...Object.entries(localStorage), ...Object.entries(sessionStorage)].map((e) => e.join("="));
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    for (const store of db.objectStoreNames) all.push(JSON.stringify(await new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); })));
    db.close();
  }
  return all.join("\n");
});
const inCaches = (page: Page) => page.evaluate(async () => {
  const out: string[] = [];
  for (const name of await caches.keys()) if (name !== "prism-direct") for (const r of await (await caches.open(name)).keys()) out.push(r.url);
  return out;
});
const KEY = "prism-direct:session", GRANT = ["read", "write", { grant: "g1" }];
/** Words of this person that wait on the device since they had other access. */
const waits = (ana: Someone, r: Awaited<ReturnType<Api["make"]>>, mine: string, key: string, less?: unknown[]) => ana.page.evaluate(([at, w]) => {
  const { waiting } = JSON.parse(localStorage.getItem(at) ?? '{"waiting":[]}') as { waiting: unknown[] };
  localStorage.setItem(at, JSON.stringify({ waiting: [...waiting, w], reviews: [] }));
}, [`prism-direct:saves:${scopeAt(stack.hub, "garden", ana.id, less)}`, { key, note: { id: r.id, path: r.path, content: "" }, mine, base: { rev: r.updatedAt, body: r.body } }] as const);
/** A key that says it opens less. The throwaway hub gives whole keys only, so the vault sees the whole one, and refuses a reader's writes here. */
async function heldTo(ana: Someone, claims: Record<string, unknown>): Promise<void> {
  const whole = await ana.page.evaluate((k) => (JSON.parse(localStorage.getItem(k)!) as { access: string }).access, KEY), less = jwt(ana.id, claims);
  await ana.page.evaluate(([k, access]) => localStorage.setItem(k!, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k!)!) as object), access, expires: Date.now() + 9e6 })), [KEY, less] as const);
  await ana.context.route("**/vault/garden/api/**", (r) => (claims.permissions === undefined && r.request().method() === "PATCH"
    ? r.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: { error: "insufficient_scope" } })
    : r.continue({ headers: { ...r.request().headers(), authorization: `Bearer ${whole}` } })));
}
/** Another tab connects as somebody else: the same key under another name, for only the name matters here. */
async function somebodyElse(ana: Someone): Promise<Page> {
  const other = await ana.context.newPage(); await other.goto(`${site.origin}/theme-boot.js`);
  await other.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), user: "somebody-else" })), KEY);
  await sleep(300); return other;
}
/** The keys of the pages kept for reading, all or those that hold a text. */
const copies = (page: Page, text = "") => page.evaluate(async (t) => {
  const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open("prism-read-cache"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const all = await new Promise<Array<{ key: string; body: string }>>((ok, no) => { const r = db.transaction("bodies").objectStore("bodies").getAll(); r.onsuccess = () => ok(r.result as never); r.onerror = () => no(r.error); });
  db.close(); return all.filter((r) => r.body.includes(t)).map((r) => r.key);
}, text);
const readable = async (who: Someone, id: string, text: string) => { await who.open(id); if (who.worker) await controlled(who.page); await until("the page is kept", async () => (await onDevice(who.page)).includes(text)); };

test("opened with no network: the page read before is there, the list too, and an edit is sent once when back", async ({ browser }, info) => {
  const rec = await api.make("Cold/Bed", "Dig the long bed.\n"), ana = await person(browser, stack, site, stack.people[0], { width: 390, height: 844 }, { worker: true });
  const other = await api.make("Cold/Unread", "Never opened here.\n");
  await readable(ana, rec.id, "Dig the long bed.");
  const before = stack.saves();
  await ana.offline(true); await ana.reopen(rec.id);
  await expect(ana.editor).toContainText("Dig the long bed.");
  await expect(ana.page.getByTestId("offline-copy-notice")).toBeVisible();
  await ana.type("Dig the long bed.", " Twice.");
  await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await ana.page.screenshot({ path: info.outputPath("offline-cold.png") });
  await ana.page.getByRole("navigation", { name: "Mobile workspace" }).getByRole("button", { name: "Notes" }).click();
  await expect(ana.page.getByText("Unread", { exact: true }).first()).toBeVisible();
  await ana.reopen(rec.id); // closed once more, still with no network: the words are in the page
  await expect(ana.editor).toContainText("Dig the long bed. Twice.");
  expect((await api.stored(rec.id)).body).toBe("Dig the long bed.\n");
  await ana.reopen(other.id); // a page never read here is no empty page; and the edited one is not on screen when its words go out
  await expect(ana.page.locator("#workspace-document")).toBeVisible(); await expect(ana.editor).toHaveCount(0);
  await ana.offline(false);
  await until("sent", async () => (await api.stored(rec.id)).body === "Dig the long bed. Twice.\n");
  await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  await sleep(3000);
  expect(stack.saves() - before).toBe(1);
  // What was sent is what the next start without a network shows, although nobody read it from the vault again.
  await ana.offline(true); await ana.reopen(rec.id);
  await expect(ana.editor).toContainText("Dig the long bed. Twice.");
  await ana.context.close();
});

test("a page changed on the vault while it was edited from a cold offline start: other paragraphs merge, the same one is asked about", async ({ browser }) => {
  const one = await api.make("Clash/Merge", "One.\n\nTwo.\n"), two = await api.make("Clash/Ask", "Same.\n"), ana = await person(browser, stack, site, stack.people[0], undefined, { worker: true });
  await readable(ana, one.id, "Two."); await readable(ana, two.id, "Same.");
  await ana.offline(true);
  await api.write(one, "One.\n\nTwo, by the agent.\n"); await api.write(two, "Same, by the agent.\n");
  await ana.reopen(one.id); await ana.type("One.", " Mine."); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await ana.reopen(two.id); await ana.type("Same.", " Mine too."); await expect(ana.page.getByTestId("waiting")).toHaveText("2 waiting to send");
  await ana.offline(false);
  await until("merged", async () => (await api.stored(one.id)).body === "One. Mine.\n\nTwo, by the agent.\n");
  await ana.page.getByTestId("needs-review").click();
  await expect(ana.page.getByTestId("mine")).toHaveText("Same. Mine too."); await expect(ana.page.getByTestId("theirs")).toHaveText("Same, by the agent.");
  expect((await api.stored(two.id)).body).toBe("Same, by the agent.\n");
  await ana.page.getByRole("radio", { name: "Keep both" }).check(); await ana.page.getByRole("button", { name: "Save page" }).click();
  await until("both", async () => { const { body } = await api.stored(two.id); return body.includes("Same. Mine too.") && body.includes("Same, by the agent."); });
  await ana.context.close();
});

test("signed out: the app opens with no network, to the connect screen, and nothing of the vault is on the device", async ({ browser }) => {
  const secret = `Plum ${randomBytes(6).toString("hex")}`, rec = await api.make(`Secret/${secret} title`, `${secret} text.\n`), ana = await person(browser, stack, site, stack.people[0], undefined, { worker: true });
  await readable(ana, rec.id, `${secret} text.`);
  expect(await onDevice(ana.page)).toContain(`${secret} title`);
  await signOut(ana.page); await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  await ana.offline(true); await ana.reopen(rec.id);
  await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  expect(await onDevice(ana.page)).not.toContain(secret);
  await ana.page.getByRole("button", { name: "Connect to Parachute" }).click();
  await expect(ana.page.getByRole("alert")).toHaveText("You are offline. Connecting needs a network.");
  await ana.context.close();
});

test("signing out with no network, or with a hub that never answers, still empties the device", async ({ browser }) => {
  const secret = `Quince ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/Hang", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  await ana.context.route("**/oauth/revoke", () => undefined); // never answered
  await signOut(ana.page);
  await until("emptied before the hub answers", async () => !(await onDevice(ana.page)).includes(secret), 4_000);
  await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible({ timeout: 15_000 });
  await ana.context.close();
});

test("back from the hub through the worker: signed in, no code left anywhere; and the worker holds the app's own files only", async ({ browser }) => {
  const rec = await api.make("Cold/Back", "Back again.\n"), ana = await person(browser, stack, site, stack.people[0], undefined, { worker: true });
  await readable(ana, rec.id, "Back again.");
  await signOut(ana.page); await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  await controlled(ana.page);
  const back: string[] = []; ana.page.on("framenavigated", (f) => back.push(f.url()));
  const served = site.requests.length;
  await connect(ana.page, stack, site, stack.people[0]); // out to the hub and back to /?code=…
  expect(back.some((u) => u.startsWith(site.origin) && u.includes("code="))).toBe(true);
  expect(site.requests.slice(served).filter((p) => p === "/" || p === "/direct.html")).toEqual([]); // the worker answered, not the network
  expect(ana.page.url()).not.toContain("code=");
  await ana.open(rec.id); await expect(ana.editor).toContainText("Back again.");
  const build = JSON.parse(/= (\{"version.*\});/.exec(readFileSync(join(BUILT, "direct-sw.js"), "utf8"))![1]!) as { first: string[]; later: string[] };
  const held = await inCaches(ana.page), own = new Set([...build.first, ...build.later].map((p) => site.origin + p));
  expect(held.length).toBeGreaterThanOrEqual(build.first.length);
  expect(held.filter((u) => !own.has(u))).toEqual([]);
  // Beside them one note: which version ran.
  expect(await ana.page.evaluate(async () => { const c = await caches.open("prism-direct"), all = await c.keys(); return Promise.all(all.map(async (k) => (await (await c.match(k))!.text()).replace(/[0-9a-f]{16}$/, "")))})).toEqual(["prism-direct-"]);
  await ana.context.close();
});

test("a second person on the device, connected without the first one signing out, sees nothing of theirs", async ({ browser }) => {
  const secret = `Medlar ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/First", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0], undefined, { worker: true });
  await readable(ana, rec.id, secret);
  await waits(ana, { ...rec, id: "no-such-page" }, `${secret} and my own words\n`, "k1"); // words the vault won't take: they stay
  await ana.page.evaluate(() => history.replaceState(null, "", "/")); // not back to her page, which the second person may open for themselves
  await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), ended: true })); window.dispatchEvent(new Event("storage")); }); // "Connect again", and somebody else does
  await ana.context.clearCookies();
  await ana.page.getByRole("button", { name: "Connect again" }).click(); await throughHub(ana.page, stack, site, stack.people[1]);
  await ana.offline(true); await ana.reopen(rec.id);
  await expect(ana.page.getByTestId("direct-bar")).toContainText("Offline");
  await sleep(1500);
  expect(await ana.page.locator("body").innerText()).not.toContain("Medlar");
  await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  // The first person's unsent words are still theirs, under their name; what they had read is gone.
  const left = (await onDevice(ana.page)).split("\n").filter((l) => l.includes("Medlar"));
  expect(left.map((l) => l.startsWith("prism-direct:saves:"))).toEqual([true]);
  await ana.context.close();
});

test("the same person with less access: pages and words from before are not shown; with full access again the words go out", async ({ browser }) => {
  const secret = `Sloe ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/Wide", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0], undefined, { worker: true });
  await readable(ana, rec.id, secret);
  await ana.offline(true); await ana.type(secret, " more"); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  const key = "prism-direct:session", whole = await ana.page.evaluate((k) => localStorage.getItem(k)!, key);
  for (const claims of [{ scope: "vault:garden:read vault:garden:write", permissions: { scoped_tags: ["bed"] } }, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } }]) {
    const less = JSON.stringify({ ...(JSON.parse(whole) as object), access: jwt(ana.id, claims) });
    await ana.page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, less] as const);
    await ana.reopen(rec.id);
    await expect(ana.page.getByTestId("other-access")).toContainText("1 unsent change from when you had other access waits on this device.");
    await sleep(1000);
    expect(await ana.page.locator("body").innerText()).not.toContain("Sloe");
    await expect(ana.page.getByTestId("other-access").getByRole("button", { name: "Discard" })).toHaveCount(0); // the vault hasn't said no
    await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  }
  await ana.page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, whole] as const);
  await ana.reopen(rec.id); await expect(ana.editor).toContainText(`${secret} more`);
  await ana.offline(false);
  await until("sent", async () => (await api.stored(rec.id)).body === `${secret} more\n`);
  await ana.context.close();
});

test("words typed with less access join the whole vault's once there is full access", async ({ browser }) => {
  const rec = await api.make("Wide/Join", "Join.\n\nTwo.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(rec.id);
  // Two texts under one key, from one tab whose access changed twice: neither may go missing.
  await waits(ana, rec, "Join. Typed.\n\nTwo.\n", "k1", GRANT); await waits(ana, rec, "Join.\n\nTwo. Too.\n", "k1");
  await ana.page.reload();
  await until("sent", async () => (await api.stored(rec.id)).body === "Join. Typed.\n\nTwo. Too.\n");
  await ana.context.close();
});

test("no room to bring words together: the app opens all the same, and they are still there", async ({ browser }) => {
  const rec = await api.make("Wide/Full", "Full.\n"), ana = await person(browser, stack, site, stack.people[0]), long = `Full. ${"word ".repeat(40_000)}`;
  await ana.open(rec.id); await waits(ana, rec, long, "k1", GRANT);
  await ana.page.evaluate(() => { let n = 4_000_000; for (let s = "x".repeat(n); n > 1000;) { try { localStorage.setItem(`fill${n}`, s); } catch { /* full */ } n = Math.floor(n / 2); s = s.slice(0, n); } for (let n2 = 0, i = 0; i < localStorage.length && n2 < 60_000; i++) { const k = localStorage.key(i)!; const l = localStorage.getItem(k)!.length; if (k.startsWith("fill") && l < 70_000) { localStorage.removeItem(k); n2 += l; i = -1; } } });
  await ana.page.reload();
  await expect(ana.editor).toContainText("Full."); await expect(ana.page.getByTestId("other-access")).toContainText("1 unsent change");
  expect(await onDevice(ana.page)).toContain(long.slice(0, 1000));
  await ana.context.close();
});

test("held to some types: words about a page the vault still shows me go out, the others are counted and can be discarded", async ({ browser }) => {
  const mine = await api.make("Held/Mine", "Mine.\n"), gone = await api.make("Held/Gone", "Rowan.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(mine.id); await waits(ana, mine, "Mine. More.\n", "k1"); await waits(ana, gone, "Rowan. More.\n", "k2");
  await heldTo(ana, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } });
  await ana.context.route(`**/api/records/${gone.id}**`, (r) => r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} }));
  await ana.reopen(mine.id);
  await until("sent", async () => (await api.stored(mine.id)).body === "Mine. More.\n");
  await ana.reopen(mine.id); await expect(ana.editor).toContainText("Mine. More.");
  const again = ana.page.getByTestId("other-access"); await expect(again).toContainText("1 unsent change");
  expect(await ana.page.locator("body").innerText()).not.toContain("Rowan");
  // The vault said no to one more only after I was asked about one: that one stays.
  await waits(ana, { ...gone, id: `${gone.id.slice(0, -1)}_`, path: "Held/Later", body: "" }, "Later refused.\n", "k3");
  await again.getByRole("button", { name: "Discard" }).click(); await expect(ana.page.getByRole("alertdialog")).toContainText("Discard 1 change?"); await ana.page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await until("gone", async () => !(await onDevice(ana.page)).includes("Rowan")); expect(await onDevice(ana.page)).toContain("Later refused.");
  // Another tab discards it while I am asked: gone is gone, and nothing says it was kept.
  await again.getByRole("button", { name: "Discard" }).click(); await expect(ana.page.getByRole("alertdialog")).toBeVisible();
  await ana.page.evaluate((at) => localStorage.setItem(at, '{"waiting":[],"reviews":[]}'), `prism-direct:saves:${scopeAt(stack.hub, "garden", ana.id)}`);
  await ana.page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click(); await expect(again).toHaveCount(0);
  await sleep(1500); await expect(ana.page.getByText("not discarded")).toHaveCount(0);
  expect((await api.stored(gone.id)).body).toBe("Rowan.\n"); expect(ana.errors).toEqual([]);
  await ana.context.close();
});

test("one page the vault never answers for holds up nothing else: my other words go out, from now and from before", async ({ browser }) => {
  const [now, stuck, then] = [await api.make("Stall/Now", "Now.\n"), await api.make("Stall/Stuck", "Stuck.\n"), await api.make("Stall/Then", "Then.\n")], ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); // no app here that could send them before the vault falls silent
  await waits(ana, stuck, "Stuck. More.\n", "k1"); await waits(ana, then, "Then. More.\n", "k2"); await waits(ana, now, "Now. More.\n", "k3", GRANT);
  await heldTo(ana, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } });
  let answer = false; const asked: Route[] = [];
  await ana.context.route(`**/api/records/${stuck.id}**`, (r) => (answer ? r.fallback() : void asked.push(r)));
  await ana.context.clock.install(); await ana.reopen();
  await until("sent", async () => (await api.stored(now.id)).body === "Now. More.\n");
  await until("those from before too", async () => (await api.stored(then.id)).body === "Then. More.\n");
  await expect(ana.page.getByTestId("other-access")).toContainText("1 unsent change");
  expect((await api.stored(stuck.id)).body).toBe("Stuck.\n"); expect(await onDevice(ana.page)).toContain("Stuck. More.");
  // Asked for once, however often the connection comes back meanwhile; and a late answer is an answer.
  for (let i = 0; i < 5; i++) await ana.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await ana.page.evaluate(() => (window as never as { prismClient: { getVaultInfo(): Promise<unknown> } }).prismClient.getVaultInfo()); // whatever those asked for left before this
  expect(asked).toHaveLength(1);
  await ana.page.clock.fastForward(25_000); answer = true; await asked[0]!.fallback();
  await until("the late one", async () => (await api.stored(stuck.id)).body === "Stuck. More.\n");
  await expect(ana.page.getByTestId("other-access")).toHaveCount(0);
  await ana.context.close();
});

test("the network comes back while a question about my words is still dying on the old one: it is asked again", async ({ browser }) => {
  const rec = await api.make("Stall/Dying", "Dying.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); await waits(ana, rec, "Dying. More.\n", "k1");
  await heldTo(ana, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } });
  const asked: Route[] = [];
  await ana.context.route(`**/api/records/${rec.id}**`, (r) => (asked.push(r) > 1 ? r.fallback() : undefined));
  await ana.reopen(); await until("asked", () => asked.length === 1); await expect(ana.page.getByTestId("other-access")).toBeVisible();
  await ana.page.evaluate(() => window.dispatchEvent(new Event("online"))); await asked[0]!.abort();
  await until("sent", async () => (await api.stored(rec.id)).body === "Dying. More.\n");
  await ana.context.close();
});

test("a vault busy for a moment is asked again in seconds, however many pages my words are about", async ({ browser }) => {
  const recs = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => api.make(`Busy/${n}`, `Busy ${n}.\n`))), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); for (const [i, r] of recs.entries()) await waits(ana, r, `Busy ${i + 1}. More.\n`, `k${i}`);
  await heldTo(ana, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } });
  const busy = new Set<string>(); let on = true;
  const front = (r: Route) => { if (!on || !recs.some((x) => r.request().url().includes(x.id))) return r.fallback(); busy.add(r.request().url()); return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: {} }); };
  await ana.context.route("**/api/records/**", front);
  await ana.context.clock.install(); await ana.reopen(); await until("all asked", () => busy.size === recs.length); await expect(ana.page.getByTestId("other-access")).toBeVisible();
  await sleep(500); on = false; await ana.page.clock.fastForward(10_000);
  await until("all sent", async () => (await Promise.all(recs.map(async (r, i) => (await api.stored(r.id)).body === `Busy ${i + 1}. More.\n`))).every(Boolean));
  await ana.context.close();
});

test("access that ends while I discard: the vault did not say no again, so the words stay", async ({ browser }) => {
  const rec = await api.make("Held/Ending", "Alder.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); await waits(ana, rec, "Alder. More.\n", "k1");
  await heldTo(ana, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } });
  await ana.context.route(`**/api/records/${rec.id}**`, (r) => r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} }));
  await ana.reopen(); await ana.page.getByTestId("other-access").getByRole("button", { name: "Discard" }).click();
  const sure = ana.page.getByRole("alertdialog").getByRole("button", { name: "Discard" }); await expect(sure).toBeVisible();
  await ana.context.route("**/oauth/token", (r) => r.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, json: { error: "invalid_grant" } }));
  await ana.page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), expires: 0 })), KEY);
  await sure.click(); await expect(ana.page.getByText("1 change was not discarded")).toBeVisible();
  expect(await onDevice(ana.page)).toContain("Alder. More.");
  await ana.context.close();
});

test("after a long outage the next small fault is waited out in seconds again", async ({ browser }) => {
  const [one, two] = [await api.make("Outage/One", "One.\n"), await api.make("Outage/Two", "Two.\n")], ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); await waits(ana, one, "One. More.\n", "k1");
  let down = true, tries = 0;
  await ana.context.route("**/api/records/**", (r) => { if (!down || r.request().method() !== "PATCH") return r.fallback(); tries++; return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: {} }); });
  await ana.context.clock.install(); await ana.reopen(); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await until("tried often", async () => { await ana.page.clock.fastForward(301_000); return tries >= 10; }, 60_000); down = false; await ana.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await until("sent", async () => (await api.stored(one.id)).body === "One. More.\n"); await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  down = true;
  await ana.page.evaluate(async (id) => { const c = (window as never as { prismClient: { getNote(id: string): Promise<{ updatedAt: string }>; updateNote(id: string, p: object): Promise<unknown> } }).prismClient; await c.updateNote(id, { content: "Two. More.\n", ifUpdatedAt: (await c.getNote(id)).updatedAt }); }, two.id);
  await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send"); down = false; await ana.page.clock.fastForward(10_000);
  await until("sent too", async () => (await api.stored(two.id)).body === "Two. More.\n");
  await ana.context.close();
});

test("a hub that never answers a renewal: after a minute the page is shown from this device", async ({ browser }) => {
  const rec = await api.make("Hang/Hub", "Sorrel.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, "Sorrel.");
  await ana.page.goto(`${site.origin}/theme-boot.js`);
  await ana.page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), expires: 0 })), KEY);
  let silent = 0; await ana.context.route("**/oauth/token", () => { silent++; });
  await ana.context.clock.install(); await ana.reopen(rec.id); await until("asked", () => silent > 0); await sleep(1000);
  await ana.page.clock.fastForward(61_000);
  await expect(ana.editor).toContainText("Sorrel."); await expect(ana.page.getByText("Offline copy from")).toBeVisible();
  await ana.context.close();
});

test("deleting for good with no answer: it says it may have been done", async ({ browser }) => {
  const rec = await api.make("Hang/Trash", "Trash.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.context.clock.install(); await ana.reopen();
  await ana.page.evaluate((id) => (window as never as { prismClient: { trashPage(id: string): Promise<unknown> } }).prismClient.trashPage(id), rec.id);
  let silent = 0, down = true; await ana.context.route(`**/api/records/${rec.id}**`, (r) => { if (down) return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: {} }); if (r.request().method() === "DELETE") silent++; else return r.fallback(); });
  const press = () => ana.page.evaluate((id) => (window as never as { prismClient: { deleteFromTrash(id: string): Promise<unknown> } }).prismClient.deleteFromTrash(id).then(() => "done", (e: Error) => e.message), rec.id);
  expect(await press()).toContain("nothing was done just now"); down = false; const said = press();
  await until("asked", () => silent === 1); await ana.page.clock.fastForward(61_000);
  expect(await said).toContain("It may have been done");
  await ana.context.close();
});

test("a save the vault never answers: after a minute the others go out, and it is sent again", async ({ browser }) => {
  const stuck = await api.make("Hang/Stuck", "Stuck.\n"), next = await api.make("Hang/Next", "Next.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`);
  await waits(ana, stuck, "Stuck. More.\n", "k1"); await waits(ana, next, "Next. More.\n", "k2");
  let silent = 0;
  await ana.context.route(`**/api/records/${stuck.id}**`, (r) => (r.request().method() === "PATCH" && !silent++ ? undefined : r.fallback()));
  await ana.context.clock.install(); await ana.reopen();
  await until("asked", () => silent === 1); await expect(ana.page.getByTestId("waiting")).toHaveText("2 waiting to send");
  await ana.page.clock.fastForward(61_000);
  await until("the next one sent", async () => (await api.stored(next.id)).body === "Next. More.\n");
  await ana.page.clock.fastForward(10_000);
  await until("sent again", async () => (await api.stored(stuck.id)).body === "Stuck. More.\n");
  await ana.context.close();
});

test("a device whose storage never answers holds up one waiting save, not the others for good", async ({ browser }) => {
  const gone = await api.make("Hang/Storage", "Gone.\n"), next = await api.make("Hang/After", "After.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`);
  await waits(ana, gone, "Gone. More.\n", "k1"); await waits(ana, next, "After. More.\n", "k2");
  let refused = 0;
  await ana.context.route(`**/api/records/${gone.id}**`, (r) => { if (r.request().method() === "PATCH") refused++; return r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} }); });
  await ana.context.addInitScript(() => { IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest; }); // as some phones do after a while in the background
  await ana.context.clock.install(); await ana.reopen(); await until("refused", () => refused > 0); await sleep(1000);
  expect((await api.stored(next.id)).body).toBe("After.\n");
  await ana.page.clock.fastForward(6_000);
  await until("the next one sent", async () => (await api.stored(next.id)).body === "After. More.\n");
  await expect(ana.page.getByTestId("needs-review")).toHaveText("Needs review (1)"); // and I am told about the one that can't go
  await ana.context.close();
});

test("an answer to a save that keeps coming and never ends holds the others up for a quarter of an hour, not for good", async ({ browser }) => {
  const endless = await api.make("Hang/Endless", "Endless.\n"), next = await api.make("Hang/Behind", "Behind.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`);
  await waits(ana, endless, "Endless. More.\n", "k1"); await waits(ana, next, "Behind. More.\n", "k2");
  const lines: ServerResponse[] = [], slow = createServer((q, s) => { if (mayAsk(q, s)) return; s.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }); s.write(" "); lines.push(s); });
  await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
  await ana.context.route(`**/api/records/${endless.id}**`, (r) => (r.request().method() === "PATCH" ? r.continue({ url: `http://127.0.0.1:${(slow.address() as AddressInfo).port}/` }) : r.fallback()));
  await ana.context.clock.install(); await ana.reopen(); await until("begun", () => lines.length > 0);
  for (let i = 0; i < 16; i++) { await sleep(200); expect((await api.stored(next.id)).body).toBe("Behind.\n"); await ana.page.clock.fastForward(50_000); for (const l of lines) l.write(" "); }
  for (let i = 0; i < 3; i++) { await sleep(200); await ana.page.clock.fastForward(50_000); for (const l of lines) l.write(" "); } // never silent for a minute
  await until("the next one sent", async () => (await api.stored(next.id)).body === "Behind. More.\n");
  slow.closeAllConnections(); slow.close(); await ana.context.close();
});

for (const [how, status] of [["read afresh", 403], ["read afresh", 404], ["saved", 404], ["asked for its history", 403], ["asked for an old version", 403]] as const) {
  test(`a page the vault refuses (${status}) when it is ${how} is not kept for reading either`, async ({ browser }) => {
    const rec = await api.make(`Refused/${how} ${status}`, "Whitebeam.\n"), ana = await person(browser, stack, site, stack.people[0]);
    await readable(ana, rec.id, "Whitebeam."); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect(await copies(ana.page, "Whitebeam.")).toHaveLength(1);
    await ana.context.route(`**/api/records/${rec.id}**`, (r) => r.fulfill({ status, headers: { "access-control-allow-origin": "*" }, json: {} }));
    const said = await ana.page.evaluate(([id, how, rev]) => {
      const c = (window as never as { prismClient: { getNote(id: string, o: object): Promise<unknown>; updateNote(id: string, p: object): Promise<unknown>; listNoteVersions(id: string): Promise<unknown>; getNoteVersion(id: string, ix: number): Promise<unknown> } }).prismClient;
      return (how === "saved" ? c.updateNote(id, { metadata: { icon: "x" }, ifUpdatedAt: rev }) : how === "read afresh" ? c.getNote(id, { fresh: true }) : how === "asked for its history" ? c.listNoteVersions(id) : c.getNoteVersion(id, 0)).then(() => 200, (e: { status?: number }) => e.status);
    }, [rec.id, how, rec.updatedAt] as const);
    expect(said).toBe(status);
    expect(await copies(ana.page, "Whitebeam.")).toEqual([]);
    expect(await copies(ana.page, rec.id), "the kept list").toEqual([]); // nor named in the sidebar of an offline start
    await ana.context.close();
  });
}

for (const status of [403, 404, 502]) for (const how of ["goes silent", "breaks off"] as const) {
  test(status === 502 ? `a 502 that ${how} halfway is no answer: the kept page is shown` : `a page the vault refuses (${status}) goes from the device, though the refusal ${how} halfway through its words`, async ({ browser }) => {
    const rec = await api.make(`Refused/${how} ${status}`, "Hornbeam.\n"), ana = await person(browser, stack, site, stack.people[0]);
    await readable(ana, rec.id, "Hornbeam."); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect(await copies(ana.page, "Hornbeam.")).toHaveLength(1);
    const half = createServer((q, s) => { if (mayAsk(q, s)) return; s.writeHead(status, { "content-type": "application/json", "content-length": "500", "access-control-allow-origin": "*" }); s.write('{"error":"'); if (how === "breaks off") setTimeout(() => s.destroy(), 200); });
    await new Promise<void>((r) => half.listen(0, "127.0.0.1", r));
    await ana.context.route(`**/api/records/${rec.id}**`, (r) => r.continue({ url: `http://127.0.0.1:${(half.address() as AddressInfo).port}/` }));
    const said = await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id).then(() => "shown", (e: { status?: number }) => e.status), rec.id);
    expect(said).toBe(status === 502 ? "shown" : status);
    if (status !== 502) { expect(await copies(ana.page, "Hornbeam.")).toEqual([]); expect(await copies(ana.page, rec.id), "the kept list").toEqual([]); }
    half.closeAllConnections(); half.close(); await ana.context.close();
  });
}

test("a renewal whose answer is lost at a real hub: asked once more in time, and the access goes on", async ({ browser }) => {
  const ana = await person(browser, stack, site, stack.people[0]); await ana.context.clock.install(); await ana.page.reload();
  await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  let asked = 0; await ana.context.route("**/oauth/token", async (r) => { if (++asked > 1) return r.continue(); await r.fetch(); }); // done at the hub, and never heard of here
  const old = await ana.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k)!) as { refresh: string }; localStorage.setItem(k, JSON.stringify({ ...s, expires: 0 })); return s.refresh; }, KEY);
  const reading = ana.page.evaluate(() => (window as never as { prismClient: Client }).prismClient.getVaultInfo().then(() => 200, (e: { status?: number }) => e.status));
  await until("asked", () => asked === 1); await sleep(500); await ana.context.clock.fastForward(11_000);
  expect(await reading).toBe(200); expect(asked).toBe(3); // the third says which of the two keys the hub takes now
  const now = await ana.page.evaluate((k) => JSON.parse(localStorage.getItem(k)!) as { refresh: string; ended?: boolean }, KEY); expect(now.ended).toBeUndefined(); expect(now.refresh).not.toBe(old);
  await ana.context.close();
});

for (const [choice, text] of [["Keep mine", "Rowan. Mine.\n"], ["Keep both", "Rowan. Theirs.\n\nRowan. Mine.\n"], ["Keep theirs", "Rowan. Theirs.\n"]] as const) {
  test(`an answered question (${choice}) is what this device keeps, though nothing can be read after it`, async ({ browser }) => {
    const rec = await api.make(`Answered/${text.length}`, "Rowan.\n"), ana = await person(browser, stack, site, stack.people[0]); await readable(ana, rec.id, "Rowan.");
    let first = true, sent = false;
    await ana.context.route(`**/api/records/${rec.id}**`, async (r) => {
      if (r.request().method() !== "PATCH") return sent ? r.abort() : r.fallback(); // the network goes with the answer
      if (first) { first = false; await api.write(rec, "Rowan. Theirs.\n"); return r.continue(); }
      const a = await r.fetch(); sent = true; await r.fulfill({ response: a });
    });
    await ana.type("Rowan.", " Mine."); await ana.page.getByTestId("needs-review").click(); if (choice === "Keep theirs") sent = true; await ana.page.getByLabel(choice).check(); await ana.page.getByRole("button", { name: "Save page" }).click();
    await until("stored", async () => (await api.stored(rec.id)).body === text);
    const kept = async () => (await ana.page.evaluate(async (id) => { const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open("prism-read-cache"); r.onsuccess = () => ok(r.result); }); const all = await new Promise<Array<{ key: string; body: string }>>((ok) => { const r = db.transaction("bodies").objectStore("bodies").getAll(); r.onsuccess = () => ok(r.result as never); }); db.close(); return all.filter((x) => x.key.endsWith(`/notes/${id}`)).map((x) => (JSON.parse(x.body) as { content: string }).content); }, rec.id))[0];
    await until("kept", async () => (await kept()) === text, 8000);
    await ana.context.close();
  });
}

test("a tag, and an older version put back: what the vault answered is what this device keeps", async ({ browser }) => {
  const rec = await api.make("Answered/Tagged", "Aspen.\n"), ana = await person(browser, stack, site, stack.people[0]); await readable(ana, rec.id, "Aspen."); await api.write(rec, "Aspen, later.\n");
  await until("read anew", async () => (await copies(ana.page, "Aspen, later.")).length === 1); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await ana.context.route(`**/api/records/${rec.id}?**`, (r) => r.abort()); await ana.context.route(`**/api/records/${rec.id}`, (r) => (r.request().method() === "GET" ? r.abort() : r.fallback()));
  const kept = () => ana.page.evaluate(async (id) => { const n = await (window as never as { prismClient: { getNote(id: string): Promise<{ content: string; tags: string[] }> } }).prismClient.getNote(id); return [n.content, n.tags]; }, rec.id);
  await ana.page.evaluate((id) => (window as never as { prismClient: { addTags(id: string, t: string[]): Promise<void> } }).prismClient.addTags(id, ["autumn"]), rec.id);
  await expect.poll(kept).toEqual(["Aspen, later.\n", ["autumn"]]);
  const now = await api.stored(rec.id); await ana.page.evaluate(([id, at]) => (window as never as { prismClient: { restoreNoteVersion(id: string, ix: number, at: string): Promise<unknown> } }).prismClient.restoreNoteVersion(id!, 0, at!), [rec.id, now.updatedAt]);
  await until("put back", async () => (await api.stored(rec.id)).updatedAt !== now.updatedAt); const put = (await api.stored(rec.id)).body;
  await expect.poll(async () => (await kept())[0]).toBe(put);
  await ana.context.close();
});

test("a page moved, trashed or put back with the one above it is kept as it is now; one never opened here is not kept for that", async ({ browser }) => {
  const top = await api.make("Lane", "Top.\n"), read = await api.make("Lane/Read", "Alder.\n"), never = await api.make("Lane/Never", "Sallow.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, read.id, "Alder."); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await ana.context.route(`**/api/records/${read.id}**`, (r) => (r.request().method() === "GET" ? r.abort() : r.fallback())); // not read again: only what the change itself brought
  type Pages = { movePage(id: string, to: object): Promise<unknown>; trashPage(id: string): Promise<unknown>; restoreFromTrash(id: string): Promise<unknown> };
  const kept = () => ana.page.evaluate(async (id) => { const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open("prism-read-cache"); r.onsuccess = () => ok(r.result); }); const all = await new Promise<Array<{ key: string; body: string }>>((ok) => { const r = db.transaction("bodies").objectStore("bodies").getAll(); r.onsuccess = () => ok(r.result as never); }); db.close(); const n = JSON.parse(all.find((x) => x.key.endsWith(`/notes/${id}`))?.body ?? "{}") as { path?: string; tags?: string[] }; return [n.path, (n.tags ?? []).includes("prism-trashed")]; }, read.id);
  await ana.page.evaluate((id) => (window as never as { prismClient: Pages }).prismClient.movePage(id, { newPath: "Road" }), top.id);
  await expect.poll(kept).toEqual(["Road/Read", false]);
  await ana.page.evaluate((id) => (window as never as { prismClient: Pages }).prismClient.trashPage(id), top.id); await expect.poll(kept).toEqual(["Road/Read", true]);
  await ana.page.evaluate((id) => (window as never as { prismClient: Pages }).prismClient.restoreFromTrash(id), top.id); await expect.poll(kept).toEqual(["Road/Read", false]);
  expect(await copies(ana.page, "Sallow.")).toEqual([]); expect((await api.stored(never.id)).path).toBe("Road/Never");
  await ana.context.close();
});

/** Every kept answer waits for an idle moment: come after those, and after what they write. */
const written = (page: Page) => page.evaluate(async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((r) => { if ("requestIdleCallback" in window) requestIdleCallback(() => r()); else setTimeout(r, 60); }); // Safari has none: the app waits 50 ms there
    await new Promise<void>((done) => { const o = indexedDB.open("prism-read-cache"); o.onsuccess = () => { const t = o.result.transaction(["bodies", "index"], "readwrite"); t.objectStore("index").count(); t.oncomplete = () => { o.result.close(); done(); }; }; });
  }
});
/** WebKit asks a server that stands in for the vault first, whether it may ask (CORS). */
const mayAsk = (q: IncomingMessage, s: ServerResponse) => q.method === "OPTIONS" && !!s.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PATCH", "access-control-allow-headers": q.headers["access-control-request-headers"] ?? "" }).end();
type Client = { getNote(id: string, o?: object): Promise<unknown>; listTree(): Promise<unknown>; listNotes(f: object): Promise<unknown>; getVaultInfo(): Promise<unknown> };
/** Reads that are answered, but whose answers stay on the way until `land`. What each came to. */
async function onTheWay(ana: Someone, id: string) {
  let land!: () => void, held = 0; const landing = new Promise<void>((r) => { land = r; });
  await ana.context.route("**/api/records**", async (r) => { if (r.request().method() !== "GET") return r.fallback(); const answer = await r.fetch().catch(() => undefined); if (!answer) return r.abort().catch(() => undefined); held++; await landing; await r.fulfill({ response: answer }).catch(() => undefined); });
  const came = ana.page.evaluate((id) => { const c = (window as never as { prismClient: Client }).prismClient, say = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status); return Promise.all([say(c.getNote(id)), say(c.listTree()), say(c.listNotes({ limit: 5 }))]); }, id);
  await until("all answered", () => held >= 3); return { land, came };
}

test("an answer that lands after access ended is kept nowhere, and nothing more is asked for with the old key", async ({ browser }) => {
  const rec = await api.make("Late/Ended", "Medlar.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.waitForTimeout(1000); const { land, came } = await onTheWay(ana, rec.id);
  await ana.context.route("**/oauth/token", (r) => r.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, json: { error: "invalid_grant" } }));
  const session = (more: object) => ana.page.evaluate(([k, more]) => localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), ...more })), [KEY, more] as const);
  await session({ expires: 0 }); await ana.page.evaluate(() => (window as never as { prismClient: Client }).prismClient.getVaultInfo().catch(() => undefined));
  await expect(ana.page.getByTestId("ended")).toBeVisible();
  land(); expect(await came).toEqual([401, 401, 401]);
  await session({ expires: Date.now() + 9e6 });
  expect(await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id).then(() => 200, (e: { status?: number }) => e.status), rec.id)).toBe(401);
  await written(ana.page); expect(await copies(ana.page)).toEqual([]); // a write waits for an idle moment, two seconds at most
  await ana.context.close();
});

test("an answer from before a sign-out is not kept, though the same person is connected again when it lands", async ({ browser }) => {
  const rec = await api.make("Late/Again", "Quince.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.waitForTimeout(1000); const { land, came } = await onTheWay(ana, rec.id), first = ana.page;
  const other = await ana.context.newPage(); await other.goto(site.origin); await signOut(other); await expect(other.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); await connect(other, stack, site, stack.people[0]);
  land(); await came; await written(ana.page);
  expect((await copies(first, "Quince.")).filter((k) => k.includes("/notes/"))).toEqual([]);
  expect((await copies(first, rec.id)).some((k) => k.endsWith("|/tree"))).toBe(true); // the list is asked for anew, and that one is kept
  await ana.context.close();
});

test("a list asked for before the vault refused a page does not bring its name back", async ({ browser }) => {
  const rec = await api.make("Late/Refused", "Rue.\n"), other = await api.make("Late/Still here", "Sage.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await until("the list is kept", async () => (await copies(ana.page, rec.id)).length === 1);
  const calendar = () => ana.page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("prism:calendar-listing:")).flatMap(([, v]) => (JSON.parse(v as string) as { events: { vaultNoteId: string }[] }).events.map((e) => e.vaultNoteId)));
  await ana.page.evaluate(([a, b]) => { const c = (window as never as { prismClient: { scope(): string } }).prismClient; localStorage.setItem(`prism:calendar-listing:${c.scope()}`, JSON.stringify({ v: 1, at: Date.now(), events: [{ id: "1", vaultNoteId: a }, { id: "2", vaultNoteId: b }] })); }, [rec.id, other.id] as const);
  let land!: () => void, held = 0; const landing = new Promise<void>((r) => { land = r; });
  await ana.context.route("**/api/records?**", async (r) => { const answer = await r.fetch(); held++; await landing; await r.fulfill({ response: answer }); });
  await ana.context.route(`**/api/records/${rec.id}**`, (r) => r.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: {} }));
  const listed = ana.page.evaluate(() => (window as never as { prismClient: Client }).prismClient.listTree().then((rows) => (rows as { id: string }[]).map((r) => r.id))); await until("listed", () => held > 0);
  await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id).catch(() => undefined), rec.id);
  expect(await copies(ana.page, rec.id)).toEqual([]); expect(await calendar()).toEqual([other.id]);
  await ana.page.evaluate(() => new Promise<void>((done) => { const r = indexedDB.open("prism-read-cache"); r.onsuccess = () => { const t = r.result.transaction(["bodies", "index"], "readwrite"); t.objectStore("bodies").clear(); t.objectStore("index").clear(); t.oncomplete = () => { r.result.close(); done(); }; }; }));
  land(); const ids = await listed; expect(ids).toContain(other.id); expect(ids).not.toContain(rec.id); await written(ana.page);
  expect(await copies(ana.page, rec.id)).toEqual([]);
  expect((await copies(ana.page, other.id)).some((k) => k.endsWith("|/tree"))).toBe(true); // the rest of that answer is kept
  await ana.context.close();
});

test("a vault that answers nothing at all: after a minute the list and the page are shown from this device", async ({ browser }) => {
  const rec = await api.make("Silent", "Tansy.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, "Tansy."); await until("the list is kept", async () => (await copies(ana.page, rec.id)).some((k) => k.endsWith("|/tree")));
  let asked = 0; await ana.context.route("**/vault/garden/api/**", () => { asked++; });
  await ana.context.clock.install(); await ana.reopen(rec.id); await until("asked", () => asked > 1); await sleep(1000);
  await ana.page.clock.fastForward(61_000);
  await expect(ana.editor).toContainText("Tansy."); await expect(ana.page.getByRole("tree", { name: "Pages" }).getByRole("button", { name: "Silent", exact: true })).toBeVisible();
  await ana.context.close();
});

test("an answer from before my save does not take the saved text away again", async ({ browser }) => {
  const rec = await api.make("Late/Older", "Old.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.waitForTimeout(1000); await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id, { fresh: true }), rec.id);
  const { land, came } = await onTheWay(ana, rec.id);
  await ana.page.evaluate(([id, rev]) => (window as never as { prismClient: { updateNote(id: string, p: object): Promise<unknown> } }).prismClient.updateNote(id, { content: "New.\n", ifUpdatedAt: rev, baseContent: "Old.\n" }), [rec.id, (await api.stored(rec.id)).updatedAt] as const);
  land(); await came; await written(ana.page);
  expect((await copies(ana.page, "New.")).filter((k) => k.includes("/notes/"))).toHaveLength(1);
  // Asked for after the save, the vault's word counts, whatever its date: it may have been put back from a backup.
  await ana.context.route(`**/api/records/${rec.id}`, async (r) => { const answer = await r.fetch(); await r.fulfill({ response: answer, json: { ...(await answer.json() as object), body: "Put back.\n", updatedAt: "2020-01-01T00:00:00.000Z" } }); });
  expect(await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id).then((n) => (n as { content: string }).content), rec.id)).toBe("Put back.\n");
  await ana.context.close();
});

for (const how of ["opened", "read afresh", "searched for", "in the graph", "an old version", "tagged", "saved"] as const) test(`an answer from before the vault refused the page (${how}) is not given to anybody when it lands`, async ({ browser }) => {
  const rec = await api.make(`Late/Gone ${how}`, "Spindle.\n"), ana = await person(browser, stack, site, stack.people[0]); await api.write(rec, "Spindle, later.\n"); await sleep(1000);
  if (how === "saved") await ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id), rec.id);
  let land!: () => void, held = 0, no = false; const landing = new Promise<void>((r) => { land = r; });
  await ana.context.route("**/api/records**", async (r) => {
    if (no && r.request().url().includes(rec.id)) return r.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, json: {} });
    const answer = await r.fetch(); if (!no) { held++; await landing; } await r.fulfill({ response: answer }).catch(() => undefined);
  });
  type C = { getNote(id: string, o?: object): Promise<unknown>; search(t: string): Promise<unknown>; getGraph(): Promise<unknown>; getNoteVersion(id: string, ix: number): Promise<unknown>; addTags(id: string, t: string[]): Promise<unknown>; updateNote(id: string, p: object): Promise<unknown> };
  const came = ana.page.evaluate(([id, how, rev]) => { const c = (window as never as { prismClient: C }).prismClient;
    return (how === "opened" ? c.getNote(id) : how === "read afresh" ? c.getNote(id, { fresh: true }) : how === "searched for" ? c.search("Spindle") : how === "in the graph" ? c.getGraph() : how === "an old version" ? c.getNoteVersion(id, 0) : c.updateNote(id, how === "saved" ? { content: "My words.\n", baseContent: "Spindle, later.\n", ifUpdatedAt: rev } : { metadata: { bed: "long" } })).then((x) => JSON.stringify(x), (e: { status?: number }) => e.status); }, [rec.id, how, (await api.stored(rec.id)).updatedAt] as const);
  await until("answered", () => held > 0); no = true;
  expect(await ana.page.evaluate((id) => (window as never as { prismClient: C }).prismClient.getNote(id).then(() => 200, (e: { status?: number }) => e.status), rec.id)).toBe(403);
  land(); const got = await came; if (how === "searched for" || how === "in the graph") expect(got).not.toContain(rec.id); else if (how === "saved") { expect(got).toContain("My words."); expect(await onDevice(ana.page)).not.toContain("My words."); expect((await api.stored(rec.id)).body).toBe("My words.\n"); } // stored, and waits nowhere
  else expect(got).toBe(how === "tagged" ? 504 : 403); // made, but nothing to show
  await written(ana.page); expect(await copies(ana.page, "Spindle")).toEqual([]);
  await ana.context.close();
});

test("a page read before it was refused, and open to me again when that answer lands: the page as it is now", async ({ browser }) => {
  const rec = await api.make("Late/Back", "Before.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.page.waitForTimeout(1000); const { land, came } = await onTheWay(ana, rec.id);
  const body = () => ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id).then((n) => (n as { content: string }).content, (e: { status?: number }) => e.status), rec.id);
  const late = body(); await sleep(500);
  let status = 403; await ana.context.route(`**/api/records/${rec.id}`, (r) => (status === 403 ? r.fulfill({ status, headers: { "access-control-allow-origin": "*" }, json: {} }) : r.continue()));
  expect(await body()).toBe(403); status = 200; await api.write(rec, "Now.\n"); expect(await body()).toBe("Now.\n");
  land(); await came; expect(await late).toBe("Now.\n"); await written(ana.page);
  expect(await copies(ana.page, "Before.")).toEqual([]); expect((await copies(ana.page, "Now.")).filter((k) => k.includes("/notes/"))).toHaveLength(1);
  await ana.context.close();
});

test("another tab stored a newer text while mine waits for an idle moment: without a network the newer one is shown", async ({ browser }) => {
  const rec = await api.make("Late/Idle", "Old.\n"), ana = await person(browser, stack, site, stack.people[0]), other = await ana.context.newPage(); await other.goto(site.origin); await other.waitForTimeout(1000);
  const body = (p: Page, o?: object) => p.evaluate(([id, o]) => (window as never as { prismClient: Client }).prismClient.getNote(id as string, o as object).then((n) => (n as { content: string }).content), [rec.id, o] as const);
  await ana.page.evaluate(() => { window.requestIdleCallback = () => 0; const later = window.setTimeout; window.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => (ms === 50 ? 0 : later(fn, ms, ...a))) as never; }); // Safari has no idle callback: 50 ms there
  expect(await body(ana.page)).toBe("Old.\n"); await sleep(50);
  await other.evaluate(([id, rev]) => (window as never as { prismClient: { updateNote(id: string, p: object): Promise<unknown> } }).prismClient.updateNote(id, { content: "New.\n", baseContent: "Old.\n", ifUpdatedAt: rev }), [rec.id, (await api.stored(rec.id)).updatedAt] as const);
  await until("stored", async () => (await copies(other, "New.")).some((k) => k.includes("/notes/")));
  await ana.context.route("**/api/records/**", (r) => r.abort());
  expect(await body(ana.page)).toBe("New.\n");
  await ana.context.close();
});

test("the network goes just as a waiting save turns out to be a question: it is asked, and waits no more", async ({ browser }) => {
  const rec = await api.make("Break/Asked", "One.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); await waits(ana, rec, "One. Mine.\n", "k1"); await api.write(rec, "One. Theirs.\n");
  let clash = false; await ana.context.route(`**/api/records/${rec.id}`, async (r) => { const answer = await r.fetch(); if (r.request().method() === "PATCH") clash = true; else if (clash) await ana.page.evaluate(() => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false })); await r.fulfill({ response: answer }); });
  await ana.reopen(); await expect(ana.page.getByTestId("needs-review")).toHaveText("Needs review (1)"); await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  await ana.context.close();
});

test("a page whose save breaks off every time holds up none of the others", async ({ browser }) => {
  const [bad, one, two] = [await api.make("Break/Bad", "Bad.\n"), await api.make("Break/One", "One.\n"), await api.make("Break/Two", "Two.\n")], ana = await person(browser, stack, site, stack.people[0]);
  await ana.page.goto(`${site.origin}/theme-boot.js`); await waits(ana, bad, "Bad. More.\n", "k1"); await waits(ana, one, "One. More.\n", "k2"); await waits(ana, two, "Two. More.\n", "k3");
  let broken = true, tries = 0; await ana.context.route(`**/api/records/${bad.id}`, (r) => (broken && r.request().method() === "PATCH" ? (tries++, r.abort("connectionreset")) : r.fallback()));
  await ana.reopen(); await until("the others are sent", async () => (await api.stored(one.id)).body === "One. More.\n" && (await api.stored(two.id)).body === "Two. More.\n", 15_000);
  await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send"); expect((await api.stored(bad.id)).body).toBe("Bad.\n");
  await until("tried again", () => tries > 1); broken = false; await until("sent too", async () => (await api.stored(bad.id)).body === "Bad. More.\n");
  await ana.context.close();
});

test("an older answer in another tab, and two saves at once: the newest text is the one kept", async ({ browser }) => {
  const rec = await api.make("Late/Tabs", "Old.\n"), ana = await person(browser, stack, site, stack.people[0]), other = await ana.context.newPage(); await other.goto(site.origin); await other.waitForTimeout(1000);
  await other.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id, { fresh: true }), rec.id);
  const { land, came } = await onTheWay(ana, rec.id);
  let let1!: () => void; const first = new Promise<void>((r) => { let1 = r; }); let patches = 0;
  await ana.context.route(`**/api/records/${rec.id}`, async (r) => { if (r.request().method() !== "PATCH") return r.fallback(); if (++patches === 2) { const answer = await r.fetch(); await first; await sleep(700); return r.fulfill({ response: answer }); } const answer = await r.fetch(); await r.fulfill({ response: answer }); let1(); });
  type Writes = { prismClient: { updateNote(id: string, p: object): Promise<unknown> } };
  await other.evaluate(async (id) => { const c = (window as never as Writes).prismClient; const field = c.updateNote(id, { metadata: { bed: "long" } }); await new Promise((r) => setTimeout(r, 30)); await Promise.all([field, c.updateNote(id, { metadata: { bed: "short" } })]); }, rec.id);
  expect((await copies(other, "short")).filter((k) => k.includes("/notes/"))).toHaveLength(1);
  land(); await came; await written(ana.page);
  expect((await copies(other, "short")).filter((k) => k.includes("/notes/"))).toHaveLength(1);
  await ana.context.close();
});

type Writing = { prismClient: Client & { updateNote(id: string, p: object): Promise<unknown>; createNote(p: object): Promise<{ id: string }> } };
test("a save is what is kept: over an answer still waiting to be stored, and even where it can't be stored itself", async ({ browser }) => {
  const rec = await api.make("Late/Waiting", "Old.\n"), full = await api.make("Late/Full", "Old too.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, full.id, "Old too."); await until("kept", async () => (await copies(ana.page, "Old too.")).length > 0);
  const save = (id: string, body: string, was: string) => ana.page.evaluate(([id, content, baseContent]) => (window as never as Writing).prismClient.getNote(id!, { fresh: true }).then((n) => (window as never as Writing).prismClient.updateNote(id!, { content, baseContent, ifUpdatedAt: (n as { updatedAt: string }).updatedAt })), [id, body, was]);
  await ana.page.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { if ((a[0] as { body?: string }).body?.includes("New too.")) throw new DOMException("full", "QuotaExceededError"); return put.apply(this, a); }; });
  await save(full.id, "New too.\n", "Old too.\n"); await until("the older text is not kept as if it were the page", async () => (await copies(ana.page, "Old too.")).length === 0);
  const seen = await api.make("Late/Seen", "Seen.\n"), read = (o?: object) => ana.page.evaluate(([id, o]) => (window as never as Writing).prismClient.getNote(id as string, o as object).then((n) => (n as { content: string }).content), [seen.id, o] as const);
  await read(); await until("kept", async () => (await copies(ana.page, "Seen.")).length > 0);
  await ana.page.evaluate(() => { window.requestIdleCallback = () => 0; });
  await api.write(seen, "Seen since.\n"); expect(await read({ fresh: true })).toBe("Seen since.\n");
  await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id), rec.id); await save(rec.id, "New.\n", "Old.\n"); await until("kept", async () => (await copies(ana.page, "New.")).length > 0);
  await ana.offline(true); expect(await read()).toBe("Seen since.\n"); // the copy on the device is older than what this tab has
  expect(await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id).then((n) => (n as { content: string }).content), rec.id)).toBe("New.\n");
  await ana.context.close();
});

test("an older answer too large to store takes nothing newer away; a page read, then gone, goes with the next list however late it was stored", async ({ browser }) => {
  const rec = await api.make("Late/Room", "Old.\n"), gone = await api.make("Late/Gone", "Sorrel.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await written(ana.page); await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id, { fresh: true }), rec.id);
  let land!: () => void, held = 0; const landing = new Promise<void>((r) => { land = r; });
  await ana.context.route(`**/api/records/${rec.id}`, async (r) => { if (r.request().method() !== "GET") return r.fallback(); const answer = await r.fetch(), json = { ...(await answer.json() as object), body: "x".repeat(4.3e6) }; held++; await landing; await r.fulfill({ response: answer, json }); });
  const came = ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id).then((n) => (n as { content: string }).content), rec.id); await until("asked", () => held > 0);
  await ana.page.evaluate(([id, rev]) => (window as never as Writing).prismClient.updateNote(id!, { content: "New.\n", baseContent: "Old.\n", ifUpdatedAt: rev }), [rec.id, (await api.stored(rec.id)).updatedAt]);
  land(); expect(await came).toBe("New.\n"); await written(ana.page);
  expect((await copies(ana.page, "New.")).filter((k) => k.includes("/notes/"))).toHaveLength(1);

  await ana.page.evaluate(() => { const later: (() => void)[] = []; Object.assign(window, { idleNow: () => later.splice(0).forEach((f) => f()) }); window.requestIdleCallback = (f) => later.push(f as () => void); });
  await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id), gone.id); await sleep(20);
  let landList!: () => void, lists = 0; const landingList = new Promise<void>((r) => { landList = r; });
  await ana.context.route("**/api/records?**", async (r) => { if (lists++) return; const answer = await r.fetch(), json = await answer.json() as { records: { id: string }[] }; await landingList; await r.fulfill({ response: answer, json: { ...json, records: json.records.filter((x) => x.id !== gone.id) } }); }); // only this one list: a later one would put it right
  const list = ana.page.evaluate(() => (window as never as Writing).prismClient.listTree().then(() => 0)); await until("asked", () => lists > 0);
  await until("stored late", async () => { await ana.page.evaluate(() => (window as never as { idleNow(): void }).idleNow()); return (await copies(ana.page, "Sorrel.")).length > 0; });
  landList(); await list; await until("gone", async () => (await copies(ana.page, "Sorrel.")).length === 0, 10_000);
  await ana.context.close();
});

test("another tab connects to another vault, or anew: what this tab read before is never shown as the other's", async ({ browser }) => {
  const rec = await api.make("Late/Vaults", "First vault.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.page.waitForTimeout(1000);
  const read = (page: Page) => page.evaluate((id) => (window as never as Writing).prismClient.getNote(id).then((n) => (n as { content: string }).content, (e: Error) => `${e.name}`), rec.id);
  const answers = (text: string, updatedAt: string) => ana.context.route(`**/api/records/${rec.id}`, async (r) => { const a = await r.fetch(); await r.fulfill({ response: a, json: { ...(await a.json() as object), body: text, updatedAt } }); });
  expect(await read(ana.page)).toBe("First vault.\n"); await written(ana.page);
  // The same person connects anew, and the vault was put back from a backup meanwhile: an older date, and the vault's word.
  await answers("Put back.\n", "2020-01-02T00:00:00.000Z");
  const other = await ana.context.newPage(); await other.goto(site.origin); await signOut(other); await expect(other.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); await connect(other, stack, site, stack.people[0]);
  expect(await read(other)).toBe("Put back.\n"); await until("kept", async () => (await copies(other, "Put back.")).length === 1);
  await ana.context.setOffline(true); expect(await read(ana.page)).toBe("Put back.\n"); await ana.context.setOffline(false);
  // Another vault that holds a page with the same id.
  await answers("Second vault.\n", "2020-01-01T00:00:00.000Z");
  await other.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), user: "somebody-else" })), KEY); await other.reload();
  await expect(other.getByRole("button", { name: "Account menu" })).toBeVisible(); await expect(ana.page.getByTestId("moved")).toBeVisible();
  expect(await read(other)).toBe("Second vault.\n"); await until("kept", async () => (await copies(other, "Second vault.")).length === 1);
  // This tab still shows the first one's pages: it mixes nothing of the second into them, and changes nothing there.
  let asked = 0; ana.page.on("request", (r) => { if (r.url().includes(rec.id)) asked++; });
  for (const offline of [false, true]) { await ana.context.setOffline(offline); expect(await read(ana.page)).toBe("TypeError"); }
  await ana.context.setOffline(false);
  expect(await ana.page.evaluate((id) => (window as never as { prismClient: { deleteNote(id: string): Promise<unknown> } }).prismClient.deleteNote(id).then(() => "deleted", (e: Error) => e.name), rec.id)).toBe("TypeError");
  expect(asked).toBe(0); expect((await copies(other, "Second vault."))).toHaveLength(1);
  await ana.context.close();
});

test("somebody else connects while I am at work in this tab: a long action stops there, and words typed since are kept under my name", async ({ browser }) => {
  const root = await api.make("Late/Group", "Group.\n"), under = await Promise.all([1, 2, 3].map((n) => api.make(`Late/Group/${n}`, `Sub ${n}.\n`))), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(root.id); await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id), under[0]!.id);
  let go!: () => void, sent = 0; const held = new Promise<void>((r) => { go = r; });
  await ana.context.route("**/api/records/**", async (r) => { if (r.request().method() !== "PATCH") return r.fallback(); sent++; const a = await r.fetch(); await held; await r.fulfill({ response: a }); });
  const trashing = ana.page.evaluate((id) => (window as never as { prismClient: { trashPage(id: string): Promise<unknown> } }).prismClient.trashPage(id).then(() => "done", () => "stopped"), root.id); await until("begun", () => sent > 0);
  const begun = sent, other = await somebodyElse(ana); go();
  expect(await trashing).toBe("stopped"); expect(sent).toBe(begun);
  // The editor files its words under what the client says its audience is: this tab's own person, not the one who came.
  const kept = await ana.page.evaluate(async (id) => { const c = (window as never as { prismClient: { scope(): string; updateNote(id: string, p: object, o: object): Promise<unknown>; preserveDraft(id: string, text: string, audience: string): Promise<unknown> } }).prismClient, me = c.scope(); const said = await c.updateNote(id, { content: "Group. Mine.\n" }, { expectedScope: me }).then(() => 200, (e: { status?: number }) => e.status); await c.preserveDraft(id, "Group. Mine.\n", me); return said; }, root.id);
  expect(kept).toBe(403); expect(await onDevice(other)).toMatch(new RegExp(`prism-direct:saves:[^=]*${ana.id}[^=]*=.*Group\\. Mine\\.`));
  // The other one's words are not this tab's to show, and their sign-in not its to end.
  await other.evaluate(([at, w]) => localStorage.setItem(at as string, JSON.stringify({ waiting: [w], reviews: [] })), [`prism-direct:saves:${scopeAt(stack.hub, "garden", "somebody-else")}`, { key: "k", note: { id: "no-such-page", path: "Theirs" }, mine: "Their words.", problem: "This page was deleted.", base: { rev: root.updatedAt, body: "" } }]);
  await sleep(300); await expect(ana.page.getByTestId("moved")).toBeVisible(); await expect(ana.page.getByTestId("needs-review")).toHaveCount(0); await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  await ana.type("Group.", " Last."); // not saved yet
  await signOut(ana.page); await expect(ana.page.getByTestId("moved")).toHaveCount(0); await expect(ana.page.getByTestId("needs-review")).toHaveText("Needs review (1)"); // opened anew, as whoever is connected
  expect((await onDevice(other)).split("\n").filter((l) => l.includes(" Last.")).map((l) => l.startsWith("prism-direct:saves:") && l.includes(ana.id))).toEqual([true]);
  await ana.context.unrouteAll({ behavior: "ignoreErrors" });
  await ana.context.close();
});

test("I signed out in another tab: the last words typed here are kept under my name when I leave this one too", async ({ browser }) => {
  const rec = await api.make("Late/Signed out", "Signed out.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.open(rec.id);
  const other = await ana.context.newPage(); await other.goto(site.origin); await signOut(other); await expect(other.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  await expect(ana.page.getByTestId("moved")).toContainText("You signed out in another tab.");
  await ana.type("Signed out.", " Later."); await ana.page.getByRole("button", { name: /review saved changes/i }).first().click(); // refused, and waiting under my name
  await expect(ana.page.getByRole("alertdialog")).toContainText("They wait there until you connect again as yourself."); await ana.page.getByRole("button", { name: "OK" }).click();
  await ana.type("Later.", " And later."); await signOut(ana.page); // not saved yet
  await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  expect((await onDevice(other)).split("\n").filter((l) => l.includes(" And later.")).map((l) => l.startsWith("prism-direct:saves:") && l.includes(ana.id))).toEqual([true]);
  await ana.context.close();
});

test("somebody else connects while I am asked about signing out: their sign-in is not ended", async ({ browser }) => {
  const rec = await api.make("Late/Asked", "Asked.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.open(rec.id);
  await ana.context.route("**/api/records/**", (r) => (r.request().method() === "PATCH" ? r.abort() : r.fallback()));
  await ana.type("Asked.", " Waiting."); await expect(ana.page.getByTestId("waiting")).toBeVisible();
  await signOut(ana.page); const asked = ana.page.getByRole("alertdialog"); await expect(asked).toContainText("Sign out with unsent changes?");
  const other = await somebodyElse(ana), opened = ana.page.waitForEvent("load"); await asked.getByRole("button", { name: "Sign out" }).click(); await opened;
  expect(await other.evaluate((k) => (JSON.parse(localStorage.getItem(k) ?? "{}") as { user?: string }).user, KEY)).toBe("somebody-else");
  await ana.context.close();
});

test("my own access changes while I am asked about signing out: I am signed out all the same", async ({ browser }) => {
  const rec = await api.make("Late/Asked myself", "Myself.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.open(rec.id);
  await ana.context.route("**/api/records/**", (r) => (r.request().method() === "PATCH" ? r.abort() : r.fallback()));
  await ana.type("Myself.", " Waiting."); await expect(ana.page.getByTestId("waiting")).toBeVisible();
  await signOut(ana.page); const asked = ana.page.getByRole("alertdialog"); await expect(asked).toBeVisible();
  const other = await ana.context.newPage(); await other.goto(`${site.origin}/theme-boot.js`);
  await other.evaluate(([k, access]) => localStorage.setItem(k!, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k!)!) as object), access })), [KEY, jwt(ana.id, { permissions: ["read", "write", { grant: "g1" }] })] as const);
  await expect(ana.page.getByTestId("moved")).toContainText("Your access to garden changed.");
  await asked.getByRole("button", { name: "Sign out" }).click(); await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  expect(await other.evaluate((k) => localStorage.getItem(k), KEY)).toBeNull();
  await ana.context.close();
});

test("tidying up spares a page that was stored anew since it was judged", async ({ browser }) => {
  const rec = await api.make("Late/Anew", "Anew.\n"), old = await api.make("Late/Not anew", "Left behind.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, "Anew."); await readable(ana, old.id, "Left behind."); await ana.page.goto(`${site.origin}/theme-boot.js`);
  await ana.page.evaluate(() => localStorage.setItem("prism:cache-generation", "9.anew"));
  // As another tab would: right after the list of kept pages was read, before anything is deleted.
  await ana.context.addInitScript((id) => {
    const all = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...a: []) {
      const asked = all.apply(this, a) as IDBRequest<Array<{ key: string }>>, db = this.transaction.db;
      if (this.name === "index") asked.addEventListener("success", () => { const row = asked.result.find((r) => r.key.endsWith(`/notes/${id}`)); if (row) db.transaction("index", "readwrite").objectStore("index").put({ ...row, gen: "9.anew", stored: Date.now() }); });
      return asked;
    } as never;
  }, rec.id);
  await ana.context.route("**/api/records/**", (r) => r.abort()); // nothing brings it back but the store itself
  await ana.reopen(); await until("tidied up", async () => !(await copies(ana.page, "Left behind.")).length);
  await sleep(1000); expect(await copies(ana.page, "Anew.")).toHaveLength(1);
  await ana.context.close();
});

test("a clear the device did not carry out still counts: what was kept before it is not shown", async ({ browser }) => {
  const rec = await api.make("Late/Uncleared", "Uncleared.\n"), ana = await person(browser, stack, site, stack.people[0]);
  const by = await api.make("Late/Bystander", "Bystander.\n"); await readable(ana, by.id, "Bystander."); await readable(ana, rec.id, "Uncleared."); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  const read = () => ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id).then((n) => (n as { content: string }).content, (e: Error) => e.name), rec.id);
  await ana.context.setOffline(true); expect(await read()).toBe("Uncleared.\n");
  await ana.page.evaluate(() => localStorage.setItem("prism:cache-generation", "9.anew")); expect(await read()).toBe("TypeError");
  // The other pages from before it go when the app starts again, though nobody asks for them.
  await ana.context.setOffline(false); await ana.page.evaluate(() => localStorage.setItem("prism:cache-generation", "10.anew")); await ana.reopen();
  await until("tidied up", async () => !(await copies(ana.page, "Bystander.")).length);
  await ana.context.close();
});

test("connected as myself again in another tab: this one hears the vault again", async ({ browser }) => {
  const rec = await api.make("Late/Hears", "Hears.\n"), ana = await person(browser, stack, site, stack.people[0]); await ana.open(rec.id);
  const mine = await ana.page.evaluate((k) => localStorage.getItem(k)!, KEY), other = await somebodyElse(ana);
  stack.cut(true); await sleep(300); stack.cut(false); await sleep(2500); // the socket went, and the tab was not to open one as somebody else
  await other.evaluate(([k, v]) => localStorage.setItem(k!, v!), [KEY, mine] as const); await expect(ana.page.getByTestId("moved")).toHaveCount(0); await sleep(2500);
  await api.write(await api.stored(rec.id), "Hears again.\n");
  await expect(ana.editor.or(ana.page.getByText("This page was updated elsewhere"))).toContainText(/Hears again|updated elsewhere/);
  await ana.context.close();
});

test("a device whose storage never answers: signing out still ends the key at the hub and leaves", async ({ browser }) => {
  const ana = await person(browser, stack, site, stack.people[0]); let revoked = 0; ana.context.on("request", (r) => { if (r.url().endsWith("/oauth/revoke")) revoked++; });
  await ana.context.addInitScript(() => { IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest; }); await ana.reopen();
  // Nor does a page asked for with no network wait for ever.
  await ana.context.route("**/api/records/**", (r) => r.abort()); expect(await ana.page.evaluate(() => (window as never as Writing).prismClient.getNote("any").then(() => "", (e: Error) => e.name))).toBe("TypeError");
  await signOut(ana.page);
  await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible({ timeout: 30_000 }); expect(revoked).toBe(1);
  await ana.context.close();
});

test("a save too large to keep leaves its revision: an answer from before it is not kept in its place", async ({ browser }) => {
  const rec = await api.make("Late/Huge", "Old.\n"), ana = await person(browser, stack, site, stack.people[0]); await written(ana.page);
  await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id, { fresh: true }), rec.id); // read, not kept
  const { land, came } = await onTheWay(ana, rec.id);
  await ana.context.route(`**/api/records/${rec.id}`, async (r) => { if (r.request().method() !== "PATCH") return r.fallback(); const a = await r.fetch(); await r.fulfill({ response: a, json: { ...(await a.json() as object), body: "x".repeat(4.3e6) } }); });
  await ana.page.evaluate(([id, rev]) => (window as never as Writing).prismClient.updateNote(id!, { content: "New.\n", baseContent: "Old.\n", ifUpdatedAt: rev }), [rec.id, (await api.stored(rec.id)).updatedAt]);
  await written(ana.page); land(); await came; await written(ana.page);
  const pages = async () => (await copies(ana.page)).filter((k) => k.endsWith(`/notes/${rec.id}`));
  expect(await pages()).toEqual([]);
  // No room even for the revision: an older text still goes.
  const full = await api.make("Late/No room", "Older.\n");
  await ana.context.unroute("**/api/records**"); await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id), full.id); await until("kept", async () => (await copies(ana.page, "Older.")).length === 1);
  await ana.page.evaluate(() => { const w = window as never as { put?: typeof IDBObjectStore.prototype.put }; w.put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { this.transaction.abort(); throw new DOMException("full", "QuotaExceededError"); }; });
  await ana.page.evaluate(([id, rev]) => (window as never as Writing).prismClient.updateNote(id!, { content: "Newer.\n", baseContent: "Older.\n", ifUpdatedAt: rev }), [full.id, full.updatedAt]);
  await until("the older text went", async () => (await copies(ana.page, "Older.")).length === 0);
  await ana.page.evaluate(() => { IDBObjectStore.prototype.put = (window as never as { put: typeof IDBObjectStore.prototype.put }).put; });
  // Asked for after the save, the page is kept again.
  await ana.context.unroute(`**/api/records/${rec.id}`);
  await ana.page.evaluate((id) => (window as never as Writing).prismClient.getNote(id), rec.id); await until("kept again", async () => (await pages()).length === 1);
  // And once signed out, not even the revision is left.
  await signOut(ana.page); await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); expect(await onDevice(ana.page)).not.toContain(rec.id);
  await ana.context.close();
});

test("a list asked for before I made a page does not take that page away, nor stand over a later list", async ({ browser }) => {
  const rec = await api.make("Late/First", "First.\n"), ana = await person(browser, stack, site, stack.people[0]); await until("the list is kept", async () => (await copies(ana.page, rec.id)).length > 0);
  let land!: () => void, held = 0; const landing = new Promise<void>((r) => { land = r; });
  await ana.context.route("**/api/records?**", async (r) => { if (held) return r.fallback(); held++; const answer = await r.fetch(); await landing; await r.fulfill({ response: answer }); });
  const early = ana.page.evaluate(() => (window as never as Writing).prismClient.listTree().then(() => 0)); await until("asked", () => held > 0); await sleep(300);
  const made = await ana.page.evaluate(() => (window as never as Writing).prismClient.createNote({ content: "Made.\n", path: "Late/Made" }).then((n) => n.id));
  await ana.page.evaluate(() => (window as never as Writing).prismClient.listTree().then(() => 0)); await until("both kept", async () => (await copies(ana.page, made)).length === 2);
  land(); await early; await written(ana.page);
  expect(await copies(ana.page, made)).toHaveLength(2);
  await ana.context.close();
});

test("a page that is gone when a file is put on it is not kept", async ({ browser }) => {
  const rec = await api.make("Late/File", "Hazel.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, "Hazel.");
  await ana.context.route(`**/api/records/${rec.id}**`, (r) => r.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} }));
  await ana.page.evaluate((id) => (window as never as { prismClient: { uploadAttachment(id: string, f: File): Promise<unknown> } }).prismClient.uploadAttachment(id, new File(["x"], "x.txt", { type: "text/plain" })).catch(() => undefined), rec.id);
  expect(await copies(ana.page, rec.id)).toEqual([]);
  await ana.context.close();
});

test("a file that stops halfway ends with an error after a minute, and does not load for ever", async ({ browser }) => {
  const rec = await api.make("Half/Picture", "Half:\n\n![half](/api/storage/2026-01-01/half.png)\n"), ana = await person(browser, stack, site, stack.people[0]);
  let begun = false; const half = createServer((q, s) => { if (mayAsk(q, s)) return; s.writeHead(200, { "content-type": "image/png", "access-control-allow-origin": "*" }); s.write("half"); begun = true; });
  await new Promise<void>((r) => half.listen(0, "127.0.0.1", r));
  await ana.context.addInitScript(() => { const whole = Response.prototype.arrayBuffer; Object.assign(window, { files: [] }); Response.prototype.arrayBuffer = function () { const p = whole.call(this); p.then(() => (window as never as { files: string[] }).files.push("whole"), () => (window as never as { files: string[] }).files.push("error")); return p; }; });
  await ana.context.route("**/vault/garden/api/storage/**", (r) => r.continue({ url: `http://127.0.0.1:${(half.address() as AddressInfo).port}/` }));
  await ana.context.clock.install(); await ana.reopen(rec.id);
  await until("begun", () => begun); await sleep(500); const files = () => ana.page.evaluate(() => (window as never as { files: string[] }).files);
  expect(await files()).toEqual([]); await ana.page.clock.fastForward(61_000);
  await until("it ended", async () => (await files())[0] === "error");
  half.closeAllConnections(); half.close(); await ana.context.close();
});

test("a slow line is not a silent one: an answer that keeps coming is waited for", async ({ browser }) => {
  const rec = await api.make("Slow", "Yarrow.\n"), ana = await person(browser, stack, site, stack.people[0]), body = JSON.stringify(await api.stored(rec.id));
  let line: ServerResponse | undefined; const slow = createServer((q, s) => { if (mayAsk(q, s)) return; s.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }); s.write(" "); line = s; });
  await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
  await ana.context.clock.install(); await ana.reopen(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await ana.context.route(`**/api/records/${rec.id}`, (r) => r.continue({ url: `http://127.0.0.1:${(slow.address() as AddressInfo).port}/` }));
  const said = ana.page.evaluate((id) => (window as never as { prismClient: Client }).prismClient.getNote(id, { fresh: true }).then((n) => (n as { content: string }).content, (e: Error) => e.message), rec.id);
  await until("begun", () => !!line);
  for (const part of [body.slice(0, 9), body.slice(9)]) { await sleep(300); await ana.page.clock.fastForward(50_000); line!.write(part); }
  line!.end(); expect(await said).toBe("Yarrow.\n");
  slow.closeAllConnections(); slow.close(); await ana.context.close();
});

test("only reading from now on: my unsent words are shown to me, with the reason", async ({ browser }) => {
  const rec = await api.make("Held/Read", "Read.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(rec.id); await waits(ana, rec, "Read. My words.\n", "k1");
  await heldTo(ana, { scope: "vault:garden:read" });
  await ana.reopen(rec.id);
  await ana.page.getByTestId("needs-review").click();
  await expect(ana.page.getByRole("dialog", { name: "Needs review" })).toContainText("You can’t edit this page any more. Your text:Read. My words.");
  await expect(ana.page.getByTestId("other-access")).toHaveCount(0);
  await ana.context.close();
});

test("a save still under way when somebody else connects is not kept under their name", async ({ browser }) => {
  const rec = await api.make("Late/Save", "Damson.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(rec.id);
  let go = () => {}, seen = false; const held = new Promise<void>((r) => { go = r; });
  await ana.page.route("**/api/records/**", async (r) => { if (r.request().method() !== "PATCH") return seen ? undefined : r.continue(); const a = await r.fetch(); seen = true; // no reading after: only the save can have kept it
    await held; return r.fulfill({ response: a }); });
  await ana.type("Damson.", " more"); await until("under way", () => seen);
  const other = await somebodyElse(ana); go();
  await until("the first person's copies are gone", async () => !(await copies(other)).some((k) => k.includes(ana.id)));
  await sleep(3000); expect(await copies(other, "Damson")).toEqual([]);
  await ana.context.close();
});

test("a tab left open from the first person keeps nothing of the second, once they signed out", async ({ browser }) => {
  const rec = await api.make("Late/Tab", "Cornel.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.context.addInitScript(() => { window.requestIdleCallback = ((f: () => void) => setTimeout(f, 1900)) as never; }); // a busy phone: what was read is written later
  await ana.page.goto(site.origin); await ana.page.reload(); await expect(ana.page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await (await somebodyElse(ana)).close();
  const third = await ana.context.newPage(); await third.goto(site.origin); await third.getByRole("button", { name: "Account menu" }).click();
  await ana.page.evaluate((id) => (window as never as { prismClient: { getNote(id: string): Promise<unknown> } }).prismClient.getNote(id).then(() => undefined, () => undefined), rec.id); // refused: it is not this tab's any more
  await third.getByRole("menuitem", { name: "Sign out" }).click(); await expect(third.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  await sleep(5000); expect(await copies(third)).toEqual([]);
  await ana.context.close();
});

test("signing out while the hub never answers a renewal: the device is emptied all the same", async ({ browser }) => {
  const secret = `Service ${randomBytes(6).toString("hex")}`, rec = await api.make("Late/Renew", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  let asked = false; await ana.context.route("**/oauth/token", () => { asked = true; }); // never answered
  await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), expires: 0 })); void (window as never as { prismClient: { getTags(): Promise<unknown> } }).prismClient.getTags().catch(() => undefined); });
  await until("asked", () => asked);
  await signOut(ana.page);
  await until("emptied", async () => !(await onDevice(ana.page)).includes(secret), 4_000);
  await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible({ timeout: 20_000 });
  await ana.context.close();
});

test("access that ends takes the kept pages with it, not the words", async ({ browser }) => {
  const secret = `Bullace ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/Ended", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  await ana.page.evaluate((t) => localStorage.setItem(`prism:calendar-listing:x`, t), secret); // what else the app keeps for reading
  await ana.context.route("**/oauth/token", (r) => r.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: '{"error":"invalid_grant"}' }));
  await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), expires: 0 })); });
  await ana.type(secret, " kept"); await expect(ana.page.getByTestId("ended")).toBeVisible(); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await until("pages gone", async () => (await onDevice(ana.page)).split("\n").every((l) => !l.includes("Bullace") || l.startsWith("prism-direct:saves:")));
  await ana.context.close();
});

test("history says who: You, an app by its name, whether it was for somebody else, Another app; never an id", async ({ browser }) => {
  const rec = await api.make("Who/Wrote", "Start.\n"), ana = await person(browser, stack, site, stack.people[0]), ben = await person(browser, stack, site, stack.people[1]);
  const token = await namedApp(ana, stack, site, "Garden helper");
  const saved = async (text: string) => until(text, async () => (await api.stored(rec.id)).body.includes(text));
  await ana.open(rec.id); await ana.type("Start.", " ana"); await saved("ana");
  await ben.open(rec.id); await ben.type("Start.", " ben"); await saved("ben");
  await api.write(await api.stored(rec.id), "Start. ana ben script\n"); // a key with no name for a person to read
  const now = await api.stored(rec.id);
  expect((await fetch(`${stack.vaultOrigin}/vault/garden/api/records/${rec.id}`, { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ body: "Start. ana ben script helper\n", if_updated_at: now.updatedAt }) })).status).toBe(200);
  await ana.open(rec.id);
  await ana.page.getByRole("button", { name: "Page actions", exact: true }).click();
  await expect(ana.page.locator(".prism-page-info")).toContainText("Garden helper");
  await ana.page.getByRole("menuitem", { name: /version history/i }).click();
  const panel = ana.page.locator(".prism-context-history"), rows = panel.locator(".prism-context-history-row");
  await expect(rows).toHaveCount(5);
  const said = await rows.allInnerTexts();
  for (const [i, who] of ["Garden helper (app)", "Another app", "Prism (app), for someone else", "You"].entries()) expect(said[i], `row ${i}`).toContain(`${who} · `);
  expect(said[4]).not.toMatch(/You|Someone|Another/); // who made the page is not in its history
  expect(await panel.innerText()).not.toMatch(/key:|[0-9a-f]{8}-|garden-agent/);
  await ana.context.close(); await ben.context.close();
});

test("history: an app that calls itself Prism is not taken for me; what I wrote before connecting again still is", async ({ browser }) => {
  const rec = await api.make("Who/Posing", "Start.\n"), ana = await person(browser, stack, site, stack.people[0]), token = await namedApp(ana, stack, site, "Prism");
  await ana.open(rec.id); await ana.type("Start.", " ana"); await until("saved", async () => (await api.stored(rec.id)).body === "Start. ana\n");
  // Connected with the version before, which kept no such list; this one starts, and I sign out.
  await ana.page.goto(`${site.origin}/theme-boot.js`); await ana.page.evaluate(() => localStorage.removeItem("prism-direct:keys")); await ana.reopen();
  await signOut(ana.page); await expect(ana.page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); await connect(ana.page, stack, site, stack.people[0]); // a new key, the same person here
  const now = await api.stored(rec.id);
  expect((await fetch(`${stack.vaultOrigin}/vault/garden/api/records/${rec.id}`, { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ body: "Start. ana posing\n", if_updated_at: now.updatedAt }) })).status).toBe(200);
  // One that works for somebody else is no person either, whatever it calls itself.
  const ben = await person(browser, stack, site, stack.people[1]);
  for (const name of ["Prism", "You"]) expect((await fetch(`${stack.vaultOrigin}/vault/garden/api/records/${rec.id}`, { method: "PATCH", headers: { authorization: `Bearer ${await namedApp(ben, stack, site, name)}`, "content-type": "application/json" }, body: JSON.stringify({ body: `Start. ana posing ${name}\n`, if_updated_at: (await api.stored(rec.id)).updatedAt }) })).status).toBe(200);
  await ana.open(rec.id);
  await ana.page.getByRole("button", { name: "Page actions", exact: true }).click(); await ana.page.getByRole("menuitem", { name: /version history/i }).click();
  const rows = ana.page.locator(".prism-context-history .prism-context-history-row"); await expect(rows).toHaveCount(5);
  const said = await rows.allInnerTexts();
  for (const [i, who] of ["You (app), for someone else", "Prism (app), for someone else", "Prism (app)", "You"].entries()) expect(said[i], `row ${i}`).toContain(`${who} · `);
  await ana.context.close(); await ben.context.close();
});

test("history: an app that calls itself You, or hides that it does, is never taken for me", async ({ browser }) => {
  const rec = await api.make("Who/You", "0\n"), ana = await person(browser, stack, site, stack.people[0]);
  for (const [i, name] of ["\ufe0f\u3164", "You", "\u200bYou ", "Someone else"].entries()) {
    const token = await namedApp(ana, stack, site, name), now = await api.stored(rec.id);
    expect((await fetch(`${stack.vaultOrigin}/vault/garden/api/records/${rec.id}`, { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ body: `${i + 1}\n`, if_updated_at: now.updatedAt }) })).status).toBe(200);
  }
  await ana.open(rec.id); await ana.page.getByRole("button", { name: "Page actions", exact: true }).click();
  await expect(ana.page.locator(".prism-page-info")).toContainText("Someone else (app)");
  await ana.page.getByRole("menuitem", { name: /version history/i }).click();
  const rows = ana.page.locator(".prism-context-history .prism-context-history-row"); await expect(rows).toHaveCount(5);
  const said = await rows.allInnerTexts();
  expect(said[3]).toContain("Another app · "); expect(said[0]).toContain("Someone else (app) · "); expect(said[1]).toContain("You (app) · "); expect(said[2]).toContain("You (app) · ");
  await ana.context.close();
});

test("history where the vault doesn't say who (access to some types only): nobody is claimed", async ({ browser }) => {
  const rec = await api.make("Who/Quiet", "Start.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.context.route("**/api/writers", (r) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { writers: [] } }));
  await ana.context.route(`**/api/records/${rec.id}**`, async (r) => {
    if (r.request().method() !== "GET") return r.continue();
    const a = await r.fetch(), strip = (_k: string, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !["actor", "via", "via_kind", "lastUpdatedBy", "lastUpdatedVia"].includes(k))) : v);
    return r.fulfill({ response: a, body: JSON.stringify(await a.json(), strip) });
  });
  await api.write(rec, "Start again.\n");
  await ana.open(rec.id);
  await ana.page.getByRole("button", { name: "Page actions", exact: true }).click(); await ana.page.getByRole("menuitem", { name: /version history/i }).click();
  const panel = ana.page.locator(".prism-context-history"); await expect(panel.locator(".prism-context-history-row")).toHaveCount(2);
  expect(await panel.innerText()).not.toMatch(/You ·|Someone else|Another app|key:/);
  await ana.context.close();
});

for (const width of [390, 320]) {
  test(`the last line of a long page can be scrolled clear of the bars, ${width} px, offline with words waiting`, async ({ browser }) => {
    const rec = await api.make(`Long/${width}`, `${"Dig the bed.\n\n".repeat(60)}The end.\n`), ana = await person(browser, stack, site, stack.people[0], { width, height: 700 });
    await ana.open(rec.id); await ana.offline(true); await ana.type("Dig the bed.", " x"); await expect(ana.page.getByTestId("waiting")).toBeVisible();
    // The most the bar says: several lines on a narrow phone.
    if (width === 320) await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), ended: true })); window.dispatchEvent(new Event("storage")); });
    const bar = ana.page.getByTestId("direct-bar"), end = ana.editor.getByText("The end.");
    await expect.poll(async () => { await ana.page.locator(".document-writing-scroll").evaluate((e) => e.scrollTo(0, e.scrollHeight)); const [b, l] = [(await bar.boundingBox())!, (await end.boundingBox())!]; return l.y + l.height + 8 <= b.y; }).toBe(true);
    await end.click(); await ana.page.keyboard.press("End"); await ana.page.keyboard.type(" Really."); await expect(ana.editor).toContainText("The end. Really."); // and typed in
    await ana.context.close();
  });
}
