import { randomBytes } from "node:crypto";
import type { Browser, Locator, Page, Request, Route } from "@playwright/test";
import type { Site } from "./site";
import { sleep, type Person, type Stack } from "./stack";

/** From the client's own connect screen through the hub's own pages, back to the app. */
export async function connect(page: Page, stack: Stack, site: Site, who: Person): Promise<void> {
  if (!at(page, site.origin) || !(await page.getByRole("button", { name: "Connect to Parachute" }).count())) await page.goto(`${site.origin}/?hub=${encodeURIComponent(stack.hub)}&vault=${stack.vault}`);
  await page.getByRole("button", { name: "Connect to Parachute" }).click();
  await throughHub(page, stack, site, who);
}
/** Is the page at this origin? As the browser says, not the page: its own scripts can't change the answer.
 *  With the slash, so that a longer port, a name before an "@", blob:, data: and about: are all somewhere else. */
const at = (page: Page, origin: string) => page.url().startsWith(`${origin}/`);
const notHub = (url: string) => new Error(`Not the hub: ${/^\w+:\/\/[^/?#]*/.exec(url)?.[0] ?? url.split(":")[0]}`);
/** Connected, asked of one document in one go: two questions could be answered by the page being left and the hub's. */
const inside = (page: Page, site: Site) => page.evaluate((origin) => location.origin === origin && !!document.querySelector('[data-testid="direct-bar"]') && !document.querySelector('[data-testid="ended"]'), site.origin).catch(() => false);

/**
 * THE RULE for passwords and presses on the way through the hub. It is held here and nowhere else;
 * hub-rule.spec.ts tries every way round it.
 *  1. A password is typed, and a button or link pressed, only in a page the browser says is at the hub's
 *     own origin (scheme, host and port), and only in that very page: if another takes over, nothing is.
 *  2. From then until the walk has moved on, what that page sends, by form, button, link or script, goes to
 *     the hub's origin, or to the client's, the one place the hub sends people back to. To any other it is
 *     stopped before it leaves. It opens no window, and no page inside itself, that could do it instead.
 *  3. The same for every redirect, but for a link's: a link carries nothing, and where it ends 1 holds again.
 *  4. If anything goes wrong, 2 stays in force.
 */
async function answerHub(page: Page, hub: string, client: string, boxes: Array<[Locator, string]>, press: Locator): Promise<void> {
  const within = (url: string | undefined, ...origins: string[]) => origins.some((origin) => !!url?.startsWith(`${origin}/`));
  let refuse!: (why: Error) => void; const refused = new Promise<never>((_ok, no) => { refuse = no; }); refused.catch(() => undefined);
  const [button, ...inputs] = await Promise.all([press, ...boxes.map(([box]) => box)].map(async (l) => (await l.elementHandle())!));
  // Asked after the elements are in hand: they are this page's, and die with it.
  if (!within(page.url(), hub)) throw notHub(page.url());

  const context = page.context(), others = context.pages().filter((p) => p !== page);
  const guard = async (route: Route) => {
    const r = route.request(); let from: Page | undefined, frame = "", inner = true;
    try { from = r.frame().page(); frame = r.frame().url(); inner = !!r.frame().parentFrame(); } catch { /* a new window's first request: it has no page yet */ }
    // Other tabs, and the client once it is back, go where they like.
    if ((from && others.includes(from)) || within(frame, client) || within(r.headers().referer, client)) return route.fallback();
    if (within(r.url(), hub, client) && !(r.isNavigationRequest() && (inner || from !== page))) return route.fallback();
    refuse(notHub(r.url())); await route.abort();
  };
  const failed = (r: Request) => { if (r.isNavigationRequest() && r.redirectedFrom() && !within(r.url(), hub, client)) refuse(notHub(r.url())); };
  // Redirects never reach `guard`, nor do sockets: the browser itself holds the page, and any empty one it makes, to this.
  const policy = `default-src ${hub} ${client} data: 'unsafe-inline' 'unsafe-eval'; worker-src 'none'; form-action ${hub} ${client}`;
  await page.route("**/*", guard); await context.route("**/*", guard); context.on("requestfailed", failed); // the page's own routes would go before the context's
  if (page.frames().length > 1) throw new Error("Not the hub: another page inside it");
  await button!.evaluate((_el, content) => {
    const meta = document.createElement("meta"); meta.httpEquiv = "Content-Security-Policy"; meta.content = content; document.head.append(meta);
    // Only this policy: what the page breaks of its own is its own affair.
    document.addEventListener("securitypolicyviolation", (e) => { if (e.originalPolicy.includes("worker-src 'none'; form-action")) document.documentElement.dataset.refused = e.blockedURI || "a form"; });
    document.documentElement.dataset.answered = "yes";
  }, policy);
  // Waited for until that page is really gone: a form answered twice waits for boxes that never come back.
  const gone = page.waitForFunction(() => { const d = document.documentElement?.dataset; return d?.refused ? { to: d.refused } : !!d && !d.answered; }).then((h) => h.jsonValue()).then((end) => { if (typeof end === "object") refuse(notHub(end.to)); });
  const go = async () => { for (const [i, [, text]] of boxes.entries()) await inputs[i]!.fill(text); await button!.click(); };
  await Promise.race([Promise.all([gone, go()]), refused]); await Promise.race([refused, sleep(0)]);
  context.off("requestfailed", failed); await context.unroute("**/*", guard); await page.unroute("**/*", guard); // not in a `finally`: see 4
}

export async function throughHub(page: Page, stack: Stack, site: Site, who: Person): Promise<void> {
  const has = (what: string | Locator) => (typeof what === "string" ? page.locator(what) : what).count().catch(() => 0);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const answer = (boxes: Array<[Locator, string]>, press: Locator) => answerHub(page, stack.hub, site.origin, boxes, press);
  for (let i = 0; i < 60; i++) {
    await page.waitForLoadState("load").catch(() => undefined);
    if (at(page, site.origin)) { if (await inside(page, site)) return; await sleep(250); continue; }
    if (!at(page, stack.hub)) throw notHub(page.url());
    const passwords = page.locator('input[type="password"]'), signIn = page.getByRole("link", { name: "Sign in", exact: true });
    if (await has('input[name="new_password"]')) { // an invited person picks their own password first
      const next = randomBytes(12).toString("base64url");
      await answer([[passwords.nth(0), who.password], [passwords.nth(1), next], [passwords.nth(2), next]], button("Change password"));
      who.password = next;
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
