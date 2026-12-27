/** The app's own files on the device: a new version never interrupts, a broken one is never taken, and it can be put on a home screen. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as playwright, test, type Page } from "@playwright/test";
import { controlled, network, person, until } from "./people";
import { BUILT, serveSite } from "./site";
import { recordsApi, sleep, startParachute, type Api, type Stack } from "./stack";

const expect = playwright.configure({ timeout: 20_000 }); // a cold start on a busy machine takes its time
let stack: Stack, api: Api;
test.beforeAll(async () => { stack = await startParachute(); api = recordsApi(stack); });
test.afterAll(async () => { await stack?.stop(); });

/** The same build under another version: another page, another worker. */
function newVersion(dir: string, name: string): void {
  const html = readFileSync(join(BUILT, "direct.html"), "utf8"), worker = readFileSync(join(BUILT, "direct-sw.js"), "utf8");
  writeFileSync(join(dir, "direct.html"), html.replace("<head>", `<head><meta name="version" content="${name}">`));
  writeFileSync(join(dir, "direct-sw.js"), worker.replace(/"version":"[0-9a-f]+"/, `"version":"${createHash("sha256").update(name).digest("hex").slice(0, 16)}"`));
}
const version = (page: Page) => page.evaluate(() => document.querySelector("meta[name=version]")?.getAttribute("content") ?? "first");

test("a new version while somebody types: nothing is interrupted or lost, it says so, and the next start is the new one", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), rec = await api.make("Update/Typing", "Start.\n"), ana = await person(browser, stack, moving, stack.people[0], undefined, { worker: true });
  try {
    await ana.open(rec.id); await controlled(ana.page);
    await ana.page.evaluate(() => { (window as never as { same: boolean }).same = true; });
    newVersion(dir, "second");
    await ana.type("Start.", " One");
    await ana.page.evaluate(() => { void navigator.serviceWorker.getRegistration().then((r) => r!.update()); });
    await ana.page.keyboard.type(" two three four five six seven eight nine ten", { delay: 60 });
    await expect(ana.page.getByTestId("new-version")).toContainText("A new version is ready.");
    await ana.page.keyboard.type(" eleven", { delay: 60 });
    expect(await ana.page.evaluate(() => (window as never as { same?: boolean }).same)).toBe(true);
    await expect(ana.editor).toContainText("Start. One two three four five six seven eight nine ten eleven");
    // A second tab is open: starting anew there must not take the files away from the one being typed in.
    const second = await ana.context.newPage(); await second.goto(moving.origin); await second.getByTestId("new-version").waitFor();
    await expect(second.getByTestId("new-version")).toContainText("when Prism’s other tabs are closed"); expect(await version(second)).toBe("first"); await second.close();
    await ana.page.getByTestId("new-version").getByRole("button", { name: "Update" }).click(); // words not saved yet go first
    await until("the new version", async () => (await version(ana.page).catch(() => "")) === "second");
    await expect(ana.editor).toContainText("nine ten eleven"); await expect(ana.page.getByTestId("new-version")).toHaveCount(0);
    await until("saved", async () => (await api.stored(rec.id)).body === "Start. One two three four five six seven eight nine ten eleven\n");
    // The files of the version just before are still there for a tab that began with it, network or not; older ones go.
    const old = /src="(\/assets\/[^"]+)"/.exec(readFileSync(join(BUILT, "direct.html"), "utf8"))![1]!, gone = "/assets/of-the-first.js";
    expect(await ana.page.evaluate(() => caches.keys().then((all) => all.filter((k) => k !== "prism-direct")))).toHaveLength(2);
    await ana.page.evaluate(async (p) => { const [first] = (await caches.keys()).filter((k) => k !== "prism-direct"); await (await caches.open(first!)).put(p, new Response("1", { headers: { "content-type": "text/javascript" } })); }, gone);
    expect(await ana.page.evaluate(async (all) => Promise.all(all.map(async (p) => (await fetch(p)).status)), [old, gone])).toEqual([200, 200]);
    // And without pressing anything: close, open. One that never ran came between: it is not the version before.
    const ran = await ana.page.evaluate(async () => (await (await (await caches.open("prism-direct")).match("/version-that-ran"))!.text()));
    for (const v of ["never ran", "third"]) {
      newVersion(dir, v); await ana.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));
      await until(v, () => ana.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !r!.installing && !!r!.waiting)));
    }
    await expect(ana.page.getByTestId("new-version")).toBeVisible();
    const next = await ana.context.newPage(); await ana.page.close(); await sleep(500); await next.goto(moving.origin);
    await until("the third", async () => (await version(next).catch(() => "")) === "third");
    expect(await next.evaluate(() => caches.keys())).toContain(ran);
    expect(await next.evaluate(() => caches.keys().then((all) => all.filter((k) => k !== "prism-direct")))).toHaveLength(2); expect(await next.evaluate(async (p) => (await fetch(p)).status, gone)).toBe(404);
    expect(ana.errors).toEqual([]);
  } finally { await ana.context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

for (const at of ["/?hub=https%3A%2F%2Fhub.example&vault=garden", "/?code=left-over&state=nobody"]) test(`opened at ${at}: Update brings the new version there too`, async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(moving.origin); await controlled(page); newVersion(dir, "second");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));
    await until("waiting", () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting)));
    await page.goto(moving.origin + at);
    await until("the new version", async () => (await version(page).catch(() => "")) === "second");
    if (at.includes("hub=")) { expect(new URL(page.url()).search).toBe(at.slice(1)); await expect(page.getByLabel("Hub address")).toHaveValue("https://hub.example"); }
  } finally { await context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("a new version that waits while somebody comes back from the hub: signed in first, and then told", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), ana = await person(browser, stack, moving, stack.people[0], undefined, { worker: true });
  try {
    await controlled(ana.page); newVersion(dir, "second");
    await ana.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));
    await until("waiting", () => ana.page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting)));
    // At the hub meanwhile: the page that comes back is opened by the version that runs.
    await ana.page.evaluate((k) => { const s = JSON.parse(localStorage.getItem(k)!) as { hub: string; vault: string; clientId: string }; sessionStorage.setItem("prism-direct:sign-in", JSON.stringify({ hub: s.hub, vault: s.vault, clientId: s.clientId, verifier: "v", state: "mine", hash: "" })); }, "prism-direct:session");
    await ana.page.goto(`${moving.origin}/?error=access_denied&state=mine`);
    await expect(ana.page.getByTestId("new-version")).toContainText("A new version is ready."); expect(await version(ana.page)).toBe("first");
    await ana.page.getByTestId("new-version").getByRole("button", { name: "Update" }).click();
    await until("the new version", async () => (await version(ana.page).catch(() => "")) === "second");
  } finally { await ana.context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("a broken deploy is not installed: a missing file answered with the start page leaves the version that works", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir, { startPage: true }), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(moving.origin); await controlled(page);
    newVersion(dir, "broken"); rmSync(join(dir, "theme-boot.js"));
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined, () => undefined));
    await until("tried", () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !r!.installing)));
    expect(await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting))).toBe(false);
    await network(context, false, moving); await page.reload(); await expect(page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
    expect(await version(page)).toBe("first");
  } finally { await context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("a host halfway through a deploy, with the page before: not installed, and the version that works stays", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(moving.origin); await controlled(page);
    newVersion(dir, "half"); const at = join(dir, "direct-sw.js"); writeFileSync(at, readFileSync(at, "utf8").replace(/"entry":\["\/assets\/[^"]+"/, '"entry":["/assets/direct-newer.js"'));
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined, () => undefined));
    await until("tried", () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !r!.installing)));
    expect(await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting))).toBe(false);
    expect(await page.evaluate(() => caches.keys().then((all) => all.filter((k) => k !== "prism-direct")))).toHaveLength(1);
    // Back to the first version, but with the page of a next one: the files in use are not touched.
    cpSync(join(BUILT, "direct-sw.js"), at); writeFileSync(at, `${readFileSync(at, "utf8")}\n// again`);
    writeFileSync(join(dir, "direct.html"), "<!doctype html><title>of another build</title>");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined, () => undefined));
    await until("tried again", () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !r!.installing)));
    await network(context, false, moving); await page.reload(); await expect(page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible();
  } finally { await context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("a new version that answers after the page went on without it doesn’t take over", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(moving.origin); await controlled(page); newVersion(dir, "slow");
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));
    const waiting = () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting));
    await until("waiting", waiting);
    const ask = (go: boolean) => page.evaluate((say) => navigator.serviceWorker.getRegistration().then((r) => new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = (e) => { if (say) c.port1.postMessage("go"); ok(e.data); }; r!.waiting!.postMessage("start-now", [c.port2]); })), go);
    expect(await ask(false)).toBe(true); await sleep(1500); expect(await waiting()).toBe(true);
    await ask(true); await until("taken over", async () => !(await waiting()));
  } finally { await context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("storage that fails while a new version takes over: it still notes that it ran", async ({ browser }) => {
  const dir = mkdtempSync(join(tmpdir(), "prism-direct-site.")); cpSync(BUILT, dir, { recursive: true });
  const moving = await serveSite(dir), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(moving.origin); await controlled(page);
    await page.evaluate(() => caches.open("prism-direct-stuck").then(() => undefined)); // an older one that can't be deleted
    newVersion(dir, "failing"); const at = join(dir, "direct-sw.js"); writeFileSync(at, `CacheStorage.prototype.delete = () => Promise.reject(new Error("storage"));\n${readFileSync(at, "utf8")}`);
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r!.update()).then(() => undefined));
    await until("waiting", () => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting)));
    await page.reload(); await until("the new version", async () => (await version(page).catch(() => "")) === "failing");
    const mine = `prism-direct-${createHash("sha256").update("failing").digest("hex").slice(0, 16)}`;
    await until("noted", () => page.evaluate(async (want) => (await (await (await caches.open("prism-direct")).match("/version-that-ran"))?.text()) === want, mine));
  } finally { await context.close(); await moving.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("a host that sends /direct.html on to /direct: installable, and it opens with no network at any of its addresses", async ({ browser }) => {
  const pretty = await serveSite(BUILT, { pretty: true }), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.goto(pretty.origin);
    const manifest = await page.evaluate(async () => (await (await fetch(document.querySelector<HTMLLinkElement>("link[rel=manifest]")!.href)).json()) as { start_url: string; display: string; icons: Array<{ src: string }> });
    expect(manifest).toMatchObject({ start_url: "/direct.html", display: "standalone" });
    for (const i of manifest.icons) expect((await page.request.get(pretty.origin + i.src)).headers()["content-type"]).toBe("image/png");
    await controlled(page); await network(context, false, pretty);
    for (const at of ["/", "/direct", manifest.start_url]) { await page.goto(pretty.origin + at); await expect(page.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); }
  } finally { await context.close(); await pretty.stop(); }
});
