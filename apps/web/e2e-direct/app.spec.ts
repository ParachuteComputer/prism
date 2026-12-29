/**
 * The page as it runs in the app (apps/app), with a stand-in for the app's program: it listens for the hub's answer, and "opens" the hub's
 * page in another browser. The program itself has its own tests (`npm test -w @prism/app`), and `window.ts` drives the two together.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect as playwright, test, type Browser, type Page } from "@playwright/test";
import { throughHub, until } from "./people";
import { serveSite, type Site } from "./site";
import { recordsApi, startParachute, type Api, type Stack } from "./stack";

const expect = playwright.configure({ timeout: 20_000 });
let stack: Stack, site: Site, api: Api;
test.beforeAll(async () => { stack = await startParachute(); site = await serveSite(); api = recordsApi(stack); });
test.afterAll(async () => { await site?.stop(); await stack?.stop(); });

interface Program { page: Page; asked: string[]; saved: Array<{ name: string; data: string }>; approve(): Promise<void>; end(): Promise<void> }
/** The app's window, and its program (src-tauri/src/sign_in.rs, files.rs): one way back at a time, given only to the page that names it. */
async function app(browser: Browser): Promise<Program> {
  const context = await browser.newContext(), page = await context.newPage(), asked: string[] = [], saved: Program["saved"] = [];
  let open: { server: Server; port: number; asked: boolean; end(q: string | null): void; ended: Promise<string | null> } | undefined;
  const shut = () => { open?.server.close(); open?.end(null); open = undefined; };
  const commands: Record<string, (a: Record<string, string>) => unknown> = {
    way_back: async () => {
      shut(); let end!: (q: string | null) => void; const ended = new Promise<string | null>((r) => { end = r; });
      const server = createServer((q, r) => { const u = new URL(q.url!, "http://x"); r.end("Done here"); if (u.searchParams.has("code")) end(u.search.slice(1)); });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); const { port } = server.address() as AddressInfo;
      open = { server, port, asked: false, end, ended }; return `http://127.0.0.1:${port}/callback`;
    },
    through_browser: ({ url }) => { if (!open || open.asked || new URL(new URL(url!).searchParams.get("redirect_uri")!).port !== String(open.port)) return null; open.asked = true; asked.push(url!); return open.ended; },
    stop_waiting: () => { shut(); return null; },
    save_file: ({ name, data }) => { saved.push({ name: name!, data: Buffer.from(data!, "base64").toString() }); return name; },
  };
  await page.exposeFunction("theProgram", (cmd: string, a: Record<string, string> = {}) => commands[cmd]!(a));
  await page.addInitScript(() => { Object.assign(window, { __PRISM_HOST__: { frameOrigins: [] }, __TAURI_INTERNALS__: { invoke: (c: string, a?: object) => (window as never as { theProgram(c: string, a?: object): unknown }).theProgram(c, a) } }); });
  const approve = async () => {
    const other = await browser.newContext(), tab = await other.newPage(), url = asked.at(-1)!; await tab.goto(url);
    void throughHub(tab, stack, { origin: new URL(new URL(url).searchParams.get("redirect_uri")!).origin } as never, stack.people[0]).catch(() => undefined);
    await tab.getByText("Done here").waitFor(); await other.close();
  };
  return { page, asked, saved, approve, end: async () => { shut(); await context.close(); } };
}
const connectButton = (page: Page) => page.getByRole("button", { name: "Connect to Parachute" }), waiting = (page: Page) => page.getByRole("button", { name: /Go on in your browser/ });
async function connected(browser: Browser): Promise<Program> {
  const it = await app(browser); await it.page.goto(`${site.origin}/?hub=${encodeURIComponent(stack.hub)}&vault=garden`);
  await connectButton(it.page).click(); await waiting(it.page).waitFor(); await it.approve();
  await it.page.getByTestId("direct-bar").waitFor({ state: "attached" }); return it;
}
const press = (page: Page) => page.evaluate(() => (window as never as { prismBack(): boolean }).prismBack());

test("in the app: the first screen says which build it is; Cancel works while the hub is silent, and while the browser is out", async ({ browser }) => {
  const it = await app(browser), { page } = it; let silent = true;
  await page.route("**/oauth/register", (r) => (silent ? undefined : r.continue())); // a hub behind a VPN that is off
  await page.goto(`${site.origin}/?hub=${encodeURIComponent(stack.hub)}&vault=garden`);
  await expect(page.getByTestId("build")).toHaveText("Prism, a development build"); // a release writes its version there: apps/app/src/build.json
  await connectButton(page).click(); await expect(page.getByRole("button", { name: "Opening your hub…" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click(); await expect(connectButton(page)).toBeEnabled(); expect(it.asked).toEqual([]);
  silent = false; await connectButton(page).click(); await waiting(page).waitFor(); expect(it.asked).toHaveLength(1);
  await page.getByRole("button", { name: "Cancel" }).click(); await expect(connectButton(page)).toBeEnabled(); await expect(page.getByRole("alert")).toHaveCount(0);
  // Said yes at the hub, and then Cancel, while the hub is slow to hand out the key: nobody is connected.
  await page.route("**/oauth/token", () => undefined); await connectButton(page).click(); await waiting(page).waitFor(); await it.approve();
  await page.getByRole("button", { name: "Cancel" }).click(); await expect(connectButton(page)).toBeEnabled({ timeout: 5_000 }); await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("prism-direct:session"))).toBeNull();
  await it.end();
});

test("in the app: Connect again, pressed twice, opens one page that leads back; words typed while the browser is out are kept", async ({ browser }) => {
  const plan = await api.make("Garden/Plan", "Plant the beans.\n"), it = await connected(browser), { page } = it;
  await page.goto(`${site.origin}/#page=${plan.id}`); await page.reload(); const text = page.locator(".ProseMirror").first(); await expect(text).toContainText("Plant the beans.");
  await page.evaluate(() => { const k = "prism-direct:session"; localStorage.setItem(k, JSON.stringify({ ...(JSON.parse(localStorage.getItem(k)!) as object), ended: true })); window.dispatchEvent(new Event("storage")); });
  const again = page.getByRole("button", { name: "Connect again" }), before = it.asked.length;
  let first = true; await page.route("**/oauth/register", async (r) => { if (first) { first = false; await new Promise((ok) => setTimeout(ok, 1_500)); } await r.continue().catch(() => undefined); });
  await again.click(); await page.waitForTimeout(300); await again.click();
  await until("the browser is asked", () => it.asked.length > before); await page.waitForTimeout(2_500); expect(it.asked.length - before).toBe(1);
  // The page loads again the moment the answer is there: with the words of the last second.
  await page.evaluate(() => addEventListener("pagehide", () => sessionStorage.setItem("on-screen", document.querySelector(".ProseMirror")!.textContent!)));
  await text.click(); await page.keyboard.press("End"); let typing = true;
  const loaded = page.waitForEvent("load").then(() => { typing = false; });
  let typed = 0; while (typing && typed < 400) { if (typed === 5) void it.approve().catch(() => undefined); await page.keyboard.type(` w${typed}`).then(() => typed++, () => undefined); await page.waitForTimeout(100); }
  await loaded; const seen = (await page.evaluate(() => sessionStorage.getItem("on-screen")))!; expect(seen).toContain(" w3");
  await until("all that was on the screen is in the vault", async () => (await api.stored(plan.id)).body.trim() === seen.trim(), 30_000);
  await it.end();
});

test("in the app: a file goes to the program; Back closes what is open, then goes back, then says there is nothing left", async ({ browser }) => {
  await api.make("Garden/Apples", "One.\n"); await api.make("Garden/Berries", "Two.\n"); await api.make("Garden/Dune", "Sand.\n", { tags: ["book"] });
  await api.make("Garden/Books", "", { fields: { prism_type: "database", prism_database: { version: 1, source: { tags: ["book"] }, views: [{ id: "all", name: "All", type: "table" }] } } });
   const it = await connected(browser), { page } = it;
  await page.evaluate(() => { const l = document.createElement("a"); l.href = URL.createObjectURL(new Blob(["x,y"], { type: "text/csv" })); l.download = "list.csv"; document.body.append(l); l.click(); l.remove(); });
  await expect(page.getByText("“list.csv” is in your Downloads.")).toBeVisible(); expect(it.saved).toEqual([{ name: "list.csv", data: "x,y" }]);
  expect(await press(page)).toBe(true); await expect(page.getByText("“list.csv” is in your Downloads.")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+Slash"); const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" }); await expect(keys).toBeVisible();
  expect(await press(page)).toBe(true); await expect(keys).toHaveCount(0);
  const see = (words: string) => expect(page.locator(".ProseMirror").first()).toContainText(words);
  const tree = page.getByRole("tree"), go = (name: string) => tree.getByRole("button", { name, exact: true }).click();
  await go("Garden");
  await go("Apples"); await see("One."); await go("Berries"); await see("Two.");
  expect(await press(page)).toBe(true); await see("One.");
  await go("Berries"); await see("Two."); await page.getByRole("button", { name: /^Close Apples/ }).click(); // the page before is gone: nothing to go back to
  // A row's page, opened beside its table, closes before the table does.
  await go("Books"); await page.locator("#workspace-document table").getByRole("button", { name: "Dune", exact: true }).click(); const beside = page.locator(".db-peek"); await expect(beside).toBeVisible();
  expect(await press(page)).toBe(true); await expect(beside).toHaveCount(0); await expect(page.locator("#workspace-document table")).toBeVisible();
  let left = 5; while (left-- && (await press(page))); expect(left).toBeGreaterThan(0); // it ends: Android then puts the app away
  await it.end();
});
