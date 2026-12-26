/**
 * No network, from the first moment: the app opens, what was read is there, words wait and go out once.
 * And what must not be there: anything of a vault after signing out, anything of one person for another,
 * anything read with wider access once there is less, and anything but the app's own files in the worker's hands.
 */
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { connect, controlled, person, signOut, until, type Someone } from "./people";
import { jwt } from "./scripted";
import { BUILT, serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Api, type Stack } from "./stack";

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
  for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) out.push(r.url);
  return out;
});
const readable = async (who: Someone, id: string, text: string) => { await who.open(id); await controlled(who.page); await until("the page is kept", async () => (await onDevice(who.page)).includes(text)); };

test("opened with no network: the page read before is there, the list too, and an edit is sent once when back", async ({ browser }, info) => {
  const rec = await api.make("Cold/Bed", "Dig the long bed.\n"), ana = await person(browser, stack, site, stack.people[0], { width: 390, height: 844 });
  const other = await api.make("Cold/Unread", "Never opened here.\n");
  await readable(ana, rec.id, "Dig the long bed.");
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
  const before = ana.requests.length;
  await ana.offline(false);
  await until("sent", async () => (await api.stored(rec.id)).body === "Dig the long bed. Twice.\n");
  await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  await sleep(3000);
  expect(ana.requests.slice(before).filter((r) => r.startsWith("PATCH "))).toHaveLength(1);
  // What was sent is what the next start without a network shows, although nobody read it from the vault again.
  await ana.offline(true); await ana.reopen(rec.id);
  await expect(ana.editor).toContainText("Dig the long bed. Twice.");
  await ana.reopen(other.id); // a page never read here says so, and is not an empty page
  await expect(ana.page.locator("#workspace-document")).toBeVisible(); await expect(ana.editor).toHaveCount(0);
  await ana.context.close();
});

test("a page changed on the vault while it was edited from a cold offline start: other paragraphs merge, the same one is asked about", async ({ browser }) => {
  const one = await api.make("Clash/Merge", "One.\n\nTwo.\n"), two = await api.make("Clash/Ask", "Same.\n"), ana = await person(browser, stack, site, stack.people[0]);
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
  const secret = `Plum ${randomBytes(6).toString("hex")}`, rec = await api.make(`Secret/${secret} title`, `${secret} text.\n`), ana = await person(browser, stack, site, stack.people[0]);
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
  const rec = await api.make("Cold/Back", "Back again.\n"), ana = await person(browser, stack, site, stack.people[0]);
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
  await ana.context.close();
});

test("a second person on the device, connected without the first one signing out, sees nothing of theirs", async ({ browser }) => {
  const secret = `Medlar ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/First", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  await ana.offline(true); await ana.type(secret, " and my own words"); await expect(ana.page.getByTestId("waiting")).toBeVisible(); await ana.offline(false);
  await ana.page.evaluate(() => localStorage.removeItem("prism-direct:session")); // as a browser that lost it: no sign-out ran
  await ana.context.clearCookies();
  await ana.context.route("**/api/records/**", (r) => (r.request().method() === "PATCH" ? r.abort() : r.continue()));
  await ana.page.goto(`${site.origin}/?again`);
  await connect(ana.page, stack, site, stack.people[1]);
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
  const secret = `Sloe ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/Wide", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  await ana.offline(true); await ana.type(secret, " more"); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  const key = "prism-direct:session", whole = await ana.page.evaluate((k) => localStorage.getItem(k)!, key);
  for (const claims of [{ scope: "vault:garden:read" }, { scope: "vault:garden:read vault:garden:write", permissions: { scoped_tags: ["bed"] } }, { scope: "vault:garden:read vault:garden:write", permissions: { grant: "g1" } }]) {
    const less = JSON.stringify({ ...(JSON.parse(whole) as object), access: jwt(ana.id, claims) });
    await ana.page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, less] as const);
    await ana.reopen(rec.id);
    await expect(ana.page.getByTestId("other-access")).toContainText("1 unsent change from when you had other access waits on this device.");
    await sleep(1000);
    expect(await ana.page.locator("body").innerText()).not.toContain("Sloe");
    await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  }
  await ana.page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, whole] as const);
  await ana.reopen(rec.id); await expect(ana.editor).toContainText(`${secret} more`);
  await ana.offline(false);
  await until("sent", async () => (await api.stored(rec.id)).body === `${secret} more\n`);
  await ana.context.close();
});

test("words typed with less access join the whole vault's once there is full access", async ({ browser }) => {
  const rec = await api.make("Wide/Join", "Join.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(rec.id);
  await ana.page.evaluate(([user, hub, r]) => {
    const w = { key: "k1", note: { id: r!.id, path: r!.path, content: "" }, mine: "Join. Typed.\n", base: { rev: r!.updatedAt, body: r!.body } };
    localStorage.setItem(`prism-direct:saves:direct:${hub}:garden:${user}~${encodeURIComponent(JSON.stringify(["read", "write", { grant: "g1" }]))}`, JSON.stringify({ waiting: [w], reviews: [] }));
  }, [ana.id, stack.hub, rec] as const);
  await ana.page.reload();
  await until("sent", async () => (await api.stored(rec.id)).body === "Join. Typed.\n");
  await ana.context.close();
});

test("access that ends takes the kept pages with it, not the words", async ({ browser }) => {
  const secret = `Bullace ${randomBytes(6).toString("hex")}`, rec = await api.make("Secret/Ended", `${secret}\n`), ana = await person(browser, stack, site, stack.people[0]);
  await readable(ana, rec.id, secret);
  await ana.context.route("**/oauth/token", (r) => r.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: '{"error":"invalid_grant"}' }));
  await ana.page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), expires: 0 })); });
  await ana.type(secret, " kept"); await expect(ana.page.getByTestId("ended")).toBeVisible(); await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await until("pages gone", async () => (await onDevice(ana.page)).split("\n").every((l) => !l.includes("Bullace") || l.startsWith("prism-direct:saves:")));
  await ana.context.close();
});

/** A program that asks for access under a name of its own, as an AI app does: registered, approved by the person, its own key. */
async function helper(ana: Someone, name: string): Promise<string> {
  const redirect = `${site.origin}/helper`, verifier = randomBytes(32).toString("base64url");
  const { client_id } = await (await fetch(`${stack.hub}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json() as { client_id: string };
  const page = await ana.context.newPage();
  await page.goto(`${stack.hub}/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri: redirect, response_type: "code", scope: "vault:garden:read vault:garden:write", state: "s", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") })}`);
  await page.getByRole("button", { name: "Approve", exact: true }).click(); await page.waitForURL(`${redirect}?**`);
  const code = new URL(page.url()).searchParams.get("code")!; await page.close();
  return ((await (await fetch(`${stack.hub}/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id, grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }) })).json()) as { access_token: string }).access_token;
}

test("history says who: You, an agent by its name, Someone else, Another app; never an id", async ({ browser }) => {
  const rec = await api.make("Who/Wrote", "Start.\n"), ana = await person(browser, stack, site, stack.people[0]), ben = await person(browser, stack, site, stack.people[1]);
  const token = await helper(ana, "Garden helper");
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
  for (const [i, who] of ["Garden helper", "Another app", "Someone else", "You"].entries()) expect(said[i], `row ${i}`).toContain(`${who} · `);
  expect(said[4]).not.toMatch(/You|Someone|Another/); // who made the page is not in its history
  expect(await panel.innerText()).not.toMatch(/key:|[0-9a-f]{8}-|garden-agent/);
  await ana.context.close(); await ben.context.close();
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
    await ana.page.locator(".document-writing-scroll").evaluate((e) => e.scrollTo(0, e.scrollHeight));
    const bar = ana.page.getByTestId("direct-bar"), end = ana.editor.getByText("The end.");
    await expect.poll(async () => { const [b, l] = [(await bar.boundingBox())!, (await end.boundingBox())!]; return l.y + l.height <= b.y; }).toBe(true);
    await end.click(); await ana.page.keyboard.press("End"); await ana.page.keyboard.type(" Really."); await expect(ana.editor).toContainText("The end. Really."); // and typed in
    await ana.context.close();
  });
}
