import { randomBytes } from "node:crypto";
import type { Browser, Locator, Page } from "@playwright/test";
import type { Site } from "./site";
import { sleep, type Person, type Stack } from "./stack";

/** From the client's own connect screen through the hub's own pages, back to the app. */
export async function connect(page: Page, stack: Stack, site: Site, who: Person): Promise<void> {
  if (!page.url().startsWith(site.origin) || !(await page.getByRole("button", { name: "Connect to Parachute" }).count())) await page.goto(`${site.origin}/?hub=${encodeURIComponent(stack.hub)}&vault=${stack.vault}`);
  await page.getByRole("button", { name: "Connect to Parachute" }).click();
  await throughHub(page, stack, site, who);
}
/** Connected, asked of one document in one go: two questions could be answered by the page being left and the hub's. */
const inside = (page: Page, site: Site) => page.evaluate((origin) => location.origin === origin && !!document.querySelector('[data-testid="direct-bar"]') && !document.querySelector('[data-testid="ended"]'), site.origin).catch(() => false);
export async function throughHub(page: Page, stack: Stack, site: Site, who: Person): Promise<void> {
  const has = (what: string | Locator) => (typeof what === "string" ? page.locator(what) : what).count().catch(() => 0);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  /** One box or button of one page, proved to be the hub's. It stays that page's: if another page takes
   *  over, using it fails, where a selector would go on in whatever page is there by then. */
  const ofHub = async (what: Locator) => {
    const it = (await what.elementHandle())!, from = await it.evaluate((el) => el.ownerDocument.location.origin);
    if (from !== new URL(stack.hub).origin) throw new Error(`Not the hub: ${from}`);
    return it;
  };
  /** Fill, press, then wait until that page is really gone: a form answered twice waits for boxes that never come back. */
  const answer = async (boxes: Array<[Locator, string]>, what: Locator) => {
    const filled = await Promise.all(boxes.map(async ([box, text]) => [await ofHub(box), text] as const)), pressed = await ofHub(what);
    for (const [box, text] of filled) await box.fill(text);
    await pressed.evaluate((el) => { el.ownerDocument.documentElement.dataset.answered = "yes"; });
    await pressed.click();
    await page.waitForFunction(() => !document.documentElement?.dataset.answered);
  };
  for (let i = 0; i < 60; i++) {
    await page.waitForLoadState("load").catch(() => undefined);
    if (page.url().startsWith(site.origin)) { if (await inside(page, site)) return; await sleep(250); continue; }
    const passwords = page.locator('input[type="password"]'), signIn = page.getByRole("link", { name: "Sign in", exact: true });
    if (await has('input[name="new_password"]')) { // an invited person picks their own password first
      const next = randomBytes(12).toString("base64url"), old = who.password;
      who.password = next;
      await answer([[passwords.nth(0), old], [passwords.nth(1), next], [passwords.nth(2), next]], button("Change password"));
    } else if (await has('input[name="password"]')) await answer([[page.locator('input[name="username"]'), who.name], [page.locator('input[name="password"]'), who.password]], button("Sign in"));
    else if (await has(button("Approve"))) await answer([], button("Approve"));
    else if (await has(signIn)) await answer([], signIn.first());
    else await sleep(300);
  }
  throw new Error(`Never came back from the hub: ${page.url().split("?")[0]}`);
}

/** WebKit writes this console line, which Playwright counts as a page error, for every fetch to another
 *  origin that comes to nothing: the page was left meanwhile, or a test cut the connection. Nothing was
 *  thrown; a fetch whose failure the app doesn't handle still counts, as an unhandled rejection. */
const CANCELLED = /^Fetch API cannot load http: \/\S+ due to access control checks\.$/;

export type Someone = Awaited<ReturnType<typeof person>>;
/** A person in their own browser, signed in, with every request it makes on record. */
export async function person(browser: Browser, stack: Stack, site: Site, who: Person, viewport = { width: 1200, height: 800 }) {
  const context = await browser.newContext({ viewport }), page = await context.newPage();
  const requests: string[] = [], errors: string[] = [];
  context.on("request", (r) => requests.push(`${r.method()} ${r.url().split("?")[0]}`));
  page.on("websocket", (w) => requests.push(`WS ${w.url().split("?")[0]}`));
  // What the page itself threw, told by the page, the same way in every engine.
  await context.exposeBinding("pageThrew", (_from, what: string) => { errors.push(what); });
  await context.addInitScript(() => {
    const tell = (what: unknown) => void (window as never as { pageThrew(w: string): Promise<void> }).pageThrew(String(what)).catch(() => {});
    // "ResizeObserver loop…" is a browser's notice, not an error (clientErrors.ts in packages/core leaves it out too).
    addEventListener("error", (e) => { if (e instanceof ErrorEvent && !e.message.startsWith("ResizeObserver loop")) tell(e.error ?? e.message); });
    addEventListener("unhandledrejection", (e) => tell(`unhandled: ${String(e.reason)}`));
  });
  page.on("pageerror", (e) => { if (!CANCELLED.test(String(e))) errors.push(String(e)); });
  await connect(page, stack, site, who);
  const id = await page.evaluate(() => (JSON.parse(localStorage.getItem("prism-direct:session")!) as { user: string }).user);
  const editor = page.locator(".prose-editor");
  return {
    who, id, context, page, requests, errors, editor,
    open: async (record: string) => { await page.goto(`${site.origin}/#page=${record}`); await page.reload(); await editor.waitFor(); await sleep(1500); },
    /** Click at the end of a paragraph and type. */
    type: async (paragraph: string, text: string) => { await editor.locator(":scope > *", { hasText: paragraph }).first().click(); await page.keyboard.press("End"); await page.keyboard.type(text, { delay: 15 }); },
    text: async () => (await editor.innerText()).replace(/\n{2,}/g, "\n").trim(),
    offline: (yes: boolean) => context.setOffline(yes),
  };
}

/** Out through the account menu at the foot of the sidebar. */
export async function signOut(page: Page): Promise<void> { await page.getByRole("button", { name: "Account menu" }).click(); await page.getByRole("menuitem", { name: "Sign out" }).click(); }

/** Wait for something to become true; says what never happened. (A hang guard, not a measurement.) */
export async function until<T>(what: string, fn: () => T | Promise<T>, ms = 20_000): Promise<T> {
  let last: unknown;
  for (const end = Date.now() + ms; Date.now() < end;) {
    try { const now = await fn(); if (now) return now; last = now; } catch (e) { last = e; }
    await sleep(100);
  }
  throw new Error(`Never happened: ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
