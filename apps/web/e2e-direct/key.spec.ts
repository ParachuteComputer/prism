/**
 * Renewing the key, against a scripted hub: what ends a person's access, what only delays them, and what
 * an answer that comes too late may touch. The built client in a real browser; no Parachute is started.
 */
import { expect, test, type Page } from "@playwright/test";
import { connected, held, jwt, put, scopeAt, stored, type Answer } from "./scripted";
import { serveSite, type Site } from "./site";
import { sleep } from "./stack";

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

const keyOf = (refresh: string, iat = 0): Answer => ({ status: 200, body: JSON.stringify({ access_token: jwt("ana", { iat }), refresh_token: refresh, expires_in: 900 }) });
for (const [what, again, want] of [["the second question stays without one: the hub is asked with the first", null, "asked with r1b"], ["the second gets one made later: that is the token the hub still takes", 8, "second"], ["the second gets one made earlier: the first got there last", 6, "r1b"], ["both made in one second: the hub is asked with either", 7, "asked with either"]] as const) test(`a hub that takes 45 seconds: its key is taken; ${what}`, async ({ page, context }) => {
  let answer!: () => void, asked = 0; const slow = new Promise<void>((r) => { answer = r; }), broken: string[] = [];
  page.on("requestfailed", (r) => { if (r.url().endsWith("/oauth/token")) broken.push(r.url()); });
  await connected(page, site, async (token) => { const which = ++asked; if (which > 2) return keyOf(`asked with ${token}`); if (which === 2 && again === null) return new Promise<Answer>(() => undefined); await slow; return which === 1 ? keyOf("r1b", 7) : keyOf("second", again!); });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1);
  await context.clock.fastForward(11_000); await expect.poll(() => asked).toBe(2);
  const heard = page.waitForResponse((r) => r.url().endsWith("/oauth/token")); await context.clock.fastForward(31_000); answer(); await heard;
  if (again === null) await context.clock.fastForward(8_000); // the first key is held a moment, for the second to come
  expect(await reading).toBe("ok"); expect((await stored(page))!.refresh.replace(/^(asked with) (r1b|second)$/, again ? "$1 either" : "$&")).toBe(want); expect(asked).toBe(want.startsWith("asked") ? 3 : 2);
  if (again === null) await expect.poll(() => broken.length).toBe(1); // the silent one is broken off: getting through later, it would end the key just taken
});

test("which key counts is asked and never answered: the newest token is what the hub is asked with next, and no key to use meanwhile", async ({ page, context }) => {
  const asked: string[] = []; let silent = true;
  await connected(page, site, async (token) => { asked.push(token); if (asked.length === 1) return { status: 502, body: "" }; if (asked.length === 2) return RENEWED; return silent ? new Promise<Answer>(() => undefined) : keyOf("r1d"); });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  const tags = () => page.evaluate(() => (window as never as { prismClient: { getTags(): Promise<unknown> } }).prismClient.getTags().then(() => 200, (e: { status?: number }) => e.status)); // kept nowhere
  await put(page, held()); const reading = tags(); await expect.poll(() => asked.length).toBe(3); expect(await stored(page)).toEqual(held({ refresh: "r1b" })); await context.clock.fastForward(11_000); await expect.poll(() => asked.length).toBe(4); await context.clock.fastForward(51_000);
  expect(await reading).toBe(504); expect(await stored(page)).toEqual(held({ refresh: "r1b" }));
  silent = false; expect(await tags()).toBe(200); expect(asked).toEqual(["r1", "r1", "r1b", "r1b", "r1b"]); expect((await stored(page))!.refresh).toBe("r1d");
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

test("a hub that falls over while it answers may have used the token: it is asked again at once, and then which key counts", async ({ page }) => {
  let asked = 0; await connected(page, site, async () => (++asked === 1 ? { status: 502, body: "<h1>Bad gateway</h1>" } : RENEWED));
  await put(page, held()); expect(await read(page)).toBe("ok"); expect(asked).toBe(3); expect((await stored(page))!.refresh).toBe("r1b");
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

test("a second key is written down at once, in case the app is closed now; whoever signs out meanwhile is signed out", async ({ page, context }) => {
  const asked: string[] = [], ended: string[] = []; page.on("request", (r) => { if (r.url().endsWith("/oauth/revoke")) ended.push(new URLSearchParams(r.postData() ?? "").get("token") ?? ""); });
  await connected(page, site, async (token) => { asked.push(token); return asked.length === 1 ? { status: 502, body: "" } : RENEWED; });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); await context.clock.pauseAt(Date.now() + 60_000); const reading = read(page); // from here time passes only below: 10 ms a look
  await expect.poll(async () => { if (asked.length === 2) await context.clock.runFor(10); return (await stored(page))?.refresh; }).toBe("r1b"); expect(await stored(page)).toEqual(held({ refresh: "r1b" }));
  await put(page, null); await context.clock.runFor(3_000); await context.clock.resume();
  expect(await reading).toBe(401); expect(asked).toHaveLength(2); expect(await stored(page)).toBe(null); await expect.poll(() => ended).toEqual(["r1b"]);
});

for (const seconds of [12, 20, 28]) test(`a hub that takes ${seconds} seconds for every answer still gives a key in one turn`, async ({ page, context }) => {
  const hub = rotating(); let asked = 0; const due: Array<() => void> = [];
  await connected(page, site, async (token) => { asked++; const a = hub.ask(token); await new Promise<void>((r) => { due.push(r); }); return a; });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1); await sleep(1100); await context.clock.fastForward(9_000); await expect.poll(() => asked).toBe(2); // the hub counts in real seconds here, and makes the two keys in two of them
  await context.clock.fastForward((seconds - 10) * 1000); const heard = page.waitForResponse((r) => r.url().endsWith("/oauth/token")); due[0]!(); await heard;
  await context.clock.fastForward(9_000); due[1]!();
  expect(await reading).toBe("ok"); expect(asked).toBe(2); expect((await stored(page))!.refresh).toBe(hub.live()); expect(hub.over()).toBe(false);
});

/** A hub that keeps Parachute's rule: a token works once, the one just used for half a minute more (it then rotates the newest), anything else ends the access. */
function rotating() {
  let live = "r1", before = "", at = 0, n = 0, over = false; const said: string[] = [];
  const ask = (token: string): Answer => {
    if (!over && (token === live || (token === before && Date.now() - at <= 30_000))) { before = live; live = `n${++n}`; at = Date.now(); said.push(live); return { status: 200, body: JSON.stringify({ access_token: jwt("ana", { iat: Math.floor(at / 1000), n }), refresh_token: live, expires_in: 900 }) }; }
    over = true; return REFUSED;
  };
  return { ask, live: () => live, over: () => over };
}
for (const heard of ["never heard", "heard first", "heard last"] as const) test(`the first question stalls and reaches the hub after the second (${heard}): what is stored is the token the hub takes next`, async ({ page }) => {
  const hub = rotating(), wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); }); let asked = 0, second!: () => void; const through = new Promise<void>((r) => { second = r; });
  await connected(page, site, async () => ({ status: 500, body: "" }));
  await page.route((u) => u.pathname === "/oauth/token", async (r) => {
    if (r.request().method() === "OPTIONS") return r.fallback();
    const token = new URLSearchParams(r.request().postData() ?? "").get("refresh_token")!, which = ++asked;
    const say = (a: Answer) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "application/json", ...a }).catch(() => undefined); // broken off meanwhile
    if (which === 1) { await through; const a = hub.ask(token); if (heard !== "never heard") { await wait(heard === "heard last" ? 1200 : 0); await say(a); } return; }
    const a = hub.ask(token); if (which === 2) { second(); await wait(heard === "heard first" ? 1500 : 500); }
    await say(a);
  });
  await put(page, held()); expect(await read(page)).toBe("ok");
  const s = await stored(page); expect(hub.over()).toBe(false); expect(s!.refresh).toBe(hub.live()); expect(s!.expires).toBeGreaterThan(Date.now());
});

test("the hub's word on which key counts is lost on the way as well: asked again within its half minute, and the access goes on", async ({ page, context }) => {
  const hub = rotating(); let asked = 0;
  await connected(page, site, async (token) => { const which = ++asked, a = hub.ask(token); return which === 1 || which === 3 ? new Promise<Answer>(() => undefined) : a; });
  await context.clock.install(); await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor();
  await put(page, held()); const reading = read(page); await expect.poll(() => asked).toBe(1); await context.clock.fastForward(10_100); await expect.poll(() => asked).toBe(3);
  await context.clock.fastForward(10_100);
  expect(await reading).toBe("ok"); expect(hub.over()).toBe(false); expect((await stored(page))!.refresh).toBe(hub.live());
});

test("two hubs whose addresses, vaults and people read alike when put in a row are two places: words typed at one never go to the other", async ({ page }) => {
  const rec = { id: "p1", path: "Plan", body: "One.", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, got: string[] = []; let down = true;
  const at = { hub: "https://hub.example", vault: "8443", user: "default:alice", access: jwt("default:alice", { scope: "vault:8443:read vault:8443:write" }), expires: Date.now() + 3_600_000 };
  await connected(page, site, async () => REFUSED, at);
  await page.route((u) => u.pathname.endsWith("/api/records/p1"), async (r) => {
    if (r.request().method() === "OPTIONS") return r.fallback();
    if (r.request().method() === "PATCH") { got.push(new URL(r.request().url()).host); if (down) return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "{}" }); }
    return r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: rec });
  });
  await page.evaluate(() => (window as never as { prismClient: { updateNote(id: string, p: object): Promise<unknown> } }).prismClient.updateNote("p1", { content: "One. Mine.", baseContent: "One.", ifUpdatedAt: "2026-01-01T00:00:00.000Z" }));
  await expect(page.getByTestId("waiting")).toHaveText("1 waiting to send"); expect(new Set(got)).toEqual(new Set(["hub.example"]));
  await put(page, held({ hub: "https://hub.example:8443", vault: "default", user: "alice", access: jwt("alice", { scope: "vault:default:read vault:default:write" }), expires: Date.now() + 3_600_000 })); got.length = 0; down = false;
  await page.reload(); await page.getByRole("button", { name: "Account menu" }).waitFor(); await page.waitForTimeout(3000);
  expect(got.filter((h) => h === "hub.example:8443")).toEqual([]); await expect(page.getByTestId("waiting")).toHaveCount(0);
  await put(page, held(at)); await page.reload(); await expect.poll(() => got).toContain("hub.example"); // and they still go where they belong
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
  }, [...names.map((n) => scopeAt("https://hub.example:8443", n, "ana:ana")), scopeAt("https://hub.example", "garden", "ana"), scopeAt("https://hub.example", "garden", "ben", ["read"])]);
  await page.goto(site.origin);
  const at = (await page.getByTestId("parked").allTextContents()).map((t) => /^(\d unsent changes? for .*) waits? on/.exec(t)?.[1]).sort();
  expect(at).toEqual([...names.map((n) => `1 unsent change for ${n} at hub.example:8443`), "2 unsent changes for garden at hub.example"].sort());
  expect(errors).toEqual([]);
});
