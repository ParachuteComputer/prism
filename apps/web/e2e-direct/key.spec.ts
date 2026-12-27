/**
 * Renewing the key, against a scripted hub: what ends a person's access, what only delays them, and what
 * an answer that comes too late may touch. The built client in a real browser; no Parachute is started.
 */
import { expect, test, type Page } from "@playwright/test";
import { connected, held, jwt, put, stored, type Answer } from "./scripted";
import { serveSite, type Site } from "./site";

test.use({ serviceWorkers: "block" }); // in WebKit no request of a page with a worker can be answered here
let site: Site;
test.beforeAll(async () => { site = await serveSite(); });
test.afterAll(async () => { await site?.stop(); });

/** One read with the app's own client: its status, "no answer" for a failed fetch, or "ok". */
const read = (page: Page) => page.evaluate(async () => {
  try { await (window as never as { prismClient: { listTree(): Promise<unknown> } }).prismClient.listTree(); return "ok"; }
  catch (e) { const x = e as { status?: number }; return x.status ?? (e instanceof TypeError ? "no answer" : String(e)); }
});

for (const [what, status, body, ended] of [
  ["400 invalid_grant", 400, '{"error":"invalid_grant"}', true],
  ["401 invalid_client", 401, '{"error":"invalid_client"}', true],
  ["400 temporarily_unavailable", 400, '{"error":"temporarily_unavailable"}', false],
  ["403 from a proxy", 403, "<h1>Forbidden</h1>", false],
  ["404 from a proxy", 404, "not found", false],
  ["408", 408, "", false],
  ["429", 429, "{}", false],
  ["502", 502, "<h1>Bad gateway</h1>", false],
  ["200 that is no key", 200, "<h1>Sign in to the Wi-Fi</h1>", false],
] as const) {
  test(`renewal answered ${what}: ${ended ? "access ended" : "only later"}`, async ({ page }) => {
    await connected(page, site, async () => ({ status, body }));
    await put(page, held());
    // A readable answer, not a failed fetch: 401 stops sending until the person connects again, 503 tries again by itself.
    expect(await read(page)).toBe(ended ? 401 : 503);
    expect(await stored(page)).toEqual(held(ended ? { ended: true } : {}));
    await expect(page.getByTestId("ended")).toHaveCount(ended ? 1 : 0);
  });
}

const fresh = held({ access: jwt("ana").replace(/x$/, "new"), refresh: "r2", expires: Date.now() + 3_600_000 });
const ben = held({ access: jwt("ben"), refresh: "r9", user: "ben", expires: Date.now() + 3_600_000 });
const REFUSED: Answer = { status: 400, body: '{"error":"invalid_grant"}' };
const RENEWED: Answer = { status: 200, body: JSON.stringify({ access_token: jwt("ana"), refresh_token: "r1b", expires_in: 900 }) };
for (const [what, late, now, says] of [
  ["refusal, after connecting again", REFUSED, fresh, "ok"],
  ["key, after connecting again", RENEWED, fresh, "ok"],
  ["refusal, after somebody else connected", REFUSED, ben, 401],
  ["key, after somebody else connected", RENEWED, ben, 401],
  ["key, after the session is gone", RENEWED, null, 401],
] as const) {
  test(`a late ${what}: the session that is there now stays as it is`, async ({ page }) => {
    let answer!: (a: Answer) => void, asked = false;
    const waiting = new Promise<Answer>((r) => { answer = r; });
    const keys = await connected(page, site, () => { asked = true; return waiting; });
    const ended: string[] = []; page.on("request", (r) => { if (r.url().endsWith("/oauth/revoke")) ended.push(new URLSearchParams(r.postData() ?? "").get("token") ?? ""); });
    await put(page, held());
    const reading = read(page);
    await expect.poll(() => asked).toBe(true);
    await put(page, now); // another tab came back from the hub meanwhile
    keys.length = 0;
    answer(late);
    expect(await reading).toBe(says);
    expect(await stored(page)).toEqual(now);
    if (says === "ok") expect(keys).toContain(`Bearer ${fresh.access}`);
    else expect(keys).toEqual([]); // Ana's read never goes out with Ben's key
    if (!now) await expect.poll(() => ended).toEqual(["r1b"]); // the late key is nobody's: it is ended at the hub
  });
}

test("a renewal the hub never answers is given up after a minute, and another tab gets the key", async ({ page, context }) => {
  /** Tags are kept nowhere: only the vault's answer will do. */
  const tags = (p: Page) => p.evaluate(() => (window as never as { prismClient: { getTags(): Promise<unknown> } }).prismClient.getTags().then(() => 200, (e: { status?: number }) => e.status));
  let asked = 0; const other = await context.newPage();
  await connected(page, site, () => { asked++; return new Promise<Answer>(() => undefined); });
  await connected(other, site, async () => RENEWED);
  await context.clock.install(); for (const p of [page, other]) await p.reload(); // both under the test's clock
  await page.getByRole("button", { name: "Account menu" }).waitFor(); await other.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const first = tags(page); await expect.poll(() => asked).toBe(1);
  await context.clock.fastForward(11_000); await expect.poll(() => asked).toBe(2); // once more, while the hub still takes the same token again
  const second = tags(other); await expect.poll(() => other.evaluate(async () => (await navigator.locks.query()).pending?.filter((l) => l.name === "prism-direct:key").length ?? 0)).toBeGreaterThan(0); // it waits its turn
  await context.clock.fastForward(51_000);
  expect(await first).toBe(504); expect(asked).toBe(2); await second;
  const said: unknown[] = []; void tags(other).then((s) => said.push(s));
  await expect.poll(() => said, { timeout: 15_000 }).toEqual([200]);
  expect((await stored(other))!.refresh).toBe("r1b");
});

for (const [what, again, want] of [["the second question stays without one", null, "r1b"], ["the second gets one too: that is the token the hub still takes", "r1c", "r1c"]] as const) test(`a hub that takes 45 seconds: its key is taken; ${what}`, async ({ page, context }) => {
  let answer!: (a: Answer) => void, asked = 0; const slow = new Promise<Answer>((r) => { answer = r; }), broken: string[] = [];
  page.on("requestfailed", (r) => { if (r.url().endsWith("/oauth/token")) broken.push(r.url()); });
  await connected(page, site, () => (++asked === 1 ? slow : again ? slow.then(() => ({ status: 200, body: JSON.stringify({ access_token: jwt("ana"), refresh_token: again, expires_in: 900 }) })) : new Promise<Answer>(() => undefined)));
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1);
  await context.clock.fastForward(11_000); await expect.poll(() => asked).toBe(2);
  const heard = page.waitForResponse((r) => r.url().endsWith("/oauth/token")); await context.clock.fastForward(34_000); answer(RENEWED); await heard;
  if (!again) await context.clock.fastForward(11_000); // the first key is held a moment, for the second to come
  expect(await reading).toBe("ok"); expect((await stored(page))!.refresh).toBe(want);
  if (!again) await expect.poll(() => broken.length).toBe(1); // the silent one is broken off: getting through later, it would end the key just taken
});

test("a hub that says after 25 seconds that access is over is heard, though the second question stays silent", async ({ page, context }) => {
  let answer!: (a: Answer) => void, asked = 0; const slow = new Promise<Answer>((r) => { answer = r; });
  await connected(page, site, () => (++asked === 1 ? slow : new Promise<Answer>(() => undefined)));
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1); await context.clock.fastForward(11_000); await expect.poll(() => asked).toBe(2);
  const heard = page.waitForResponse((r) => r.url().endsWith("/oauth/token")); await context.clock.fastForward(14_000); answer(REFUSED); await heard; await context.clock.fastForward(13_000);
  expect(await reading).toBe(401); expect((await stored(page))!.ended).toBe(true);
});

test("a second question that got its key breaks the first one off: reaching the hub later, it would end that key", async ({ page, context }) => {
  let asked = 0; const broken: string[] = []; page.on("requestfailed", (r) => { if (r.url().endsWith("/oauth/token")) broken.push(r.url()); });
  await connected(page, site, () => (++asked === 1 ? new Promise<Answer>(() => undefined) : Promise.resolve(RENEWED)));
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1); await context.clock.fastForward(11_000);
  expect(await reading).toBe("ok"); expect((await stored(page))!.refresh).toBe("r1b"); await expect.poll(() => broken.length).toBe(1);
});

test("a phone that slept past the hub's half minute doesn't ask again: the first answer is waited for", async ({ page, context }) => {
  let answer!: (a: Answer) => void, asked = 0; const waiting = new Promise<Answer>((r) => { answer = r; });
  await connected(page, site, () => (++asked === 1 ? waiting : Promise.resolve(REFUSED)));
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1); await context.clock.fastForward(40_000);
  answer(RENEWED); expect(await reading).toBe("ok"); expect(asked).toBe(1); expect((await stored(page))!.refresh).toBe("r1b");
});

test("a hub that falls over while it answers may have used the token: it is asked again at once", async ({ page }) => {
  let asked = 0; await connected(page, site, async () => (++asked === 1 ? { status: 502, body: "<h1>Bad gateway</h1>" } : RENEWED));
  await put(page, held()); expect(await read(page)).toBe("ok"); expect(asked).toBe(2); expect((await stored(page))!.refresh).toBe("r1b");
});

for (const [what, late, now] of [["key", RENEWED, "r1"], ["refusal", REFUSED, "r1"]] as const) test(`a ${what} that comes after its turn is over changes nothing`, async ({ page, context }) => {
  let answer!: (a: Answer) => void, asked = 0; const waiting = new Promise<Answer>((r) => { answer = r; });
  await connected(page, site, () => { asked++; return waiting; });
  // Not even one the browser hands over although it was broken off.
  await page.addInitScript(() => { const real = window.fetch; window.fetch = async (at, init) => {
    if (!String(at).endsWith("/oauth/token")) return real(at, init);
    const r = await real(at, { ...init, signal: undefined }), json = r.json.bind(r); r.json = async () => { const said: unknown = await json(); setTimeout(() => { document.body.dataset.heard = String(Number(document.body.dataset.heard ?? 0) + 1); }); return said; }; return r;
  }; });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const first = read(page); await expect.poll(() => asked).toBe(1);
  await context.clock.fastForward(11_000); await expect.poll(() => asked).toBe(2); await context.clock.fastForward(51_000); await first;
  answer(late); await expect(page.locator("body")).toHaveAttribute("data-heard", "2"); // both read to the end, and what followed on them done
  const s = await stored(page); expect(s?.refresh).toBe(now); expect(s?.ended).toBeUndefined();
});

test("somebody else's key never goes to this hub's live socket", async ({ page }) => {
  let answer!: (a: Answer) => void, asked = false;
  const waiting = new Promise<Answer>((r) => { answer = r; }), sent: string[] = [];
  let closed = false;
  await page.routeWebSocket((url) => url.pathname.endsWith("/api/subscribe"), (ws) => { ws.onMessage((m) => { sent.push(String(m)); }); ws.onClose(() => { closed = true; }); });
  await connected(page, site, () => { asked = true; return waiting; }, { expires: 0 });
  await expect.poll(() => asked).toBe(true);
  await put(page, { ...ben, hub: "https://other.example" });
  answer(RENEWED);
  await expect.poll(() => closed || sent.length > 0).toBe(true);
  expect(sent).toEqual([]);
});

test("unsent words name the vault as it is written, one line for each vault", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(String(e)));
  const names = ["100% garden", "a%20b", "Jardín 庭", "one:two"];
  await page.addInitScript((all) => {
    for (const s of all) localStorage.setItem(`prism-direct:saves:${s}`, JSON.stringify({ waiting: [{ key: "k", note: { id: "n" }, mine: "x", base: { rev: "", body: "" } }], reviews: [] }));
  }, [...names.map((n) => `direct:https://hub.example:8443:${n}:ana`), "direct:https://hub.example:garden:ana", "direct:https://hub.example:garden:ben"]);
  await page.goto(site.origin);
  const at = (await page.getByTestId("parked").allTextContents()).map((t) => /^(\d unsent changes? for .*) waits? on/.exec(t)?.[1]).sort();
  expect(at).toEqual([...names.map((n) => `1 unsent change for ${n} at hub.example:8443`), "2 unsent changes for garden at hub.example"].sort());
  expect(errors).toEqual([]);
});
