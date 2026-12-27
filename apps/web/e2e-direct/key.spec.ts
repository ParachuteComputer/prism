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
  const second = tags(other); await expect.poll(() => other.evaluate(async () => (await navigator.locks.query()).pending?.filter((l) => l.name === "prism-direct:key").length ?? 0)).toBeGreaterThan(0); // it waits its turn
  await context.clock.fastForward(61_000);
  expect(await first).toBe(504); await second;
  const said: unknown[] = []; void tags(other).then((s) => said.push(s));
  await expect.poll(() => said, { timeout: 15_000 }).toEqual([200]);
  expect((await stored(other))!.refresh).toBe("r1b");
});

test("a key that comes after that minute is still taken: the one before works no more", async ({ page, context }) => {
  let answer!: (a: Answer) => void, asked = 0; const late = new Promise<Answer>((r) => { answer = r; });
  await connected(page, site, () => { asked++; return late; });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const first = read(page); await expect.poll(() => asked).toBe(1);
  await context.clock.fastForward(61_000); await first;
  answer(RENEWED); await expect.poll(async () => (await stored(page))?.refresh).toBe("r1b");
  expect((await stored(page))?.ended).toBeUndefined();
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
