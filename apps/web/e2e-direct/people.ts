import { createHash, randomBytes } from "node:crypto";
import type { Browser, BrowserContext, ConsoleMessage, Locator, Page, Request, Route } from "@playwright/test";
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
 * This holds for a page that uses the browser as it is. The hub's own page is given the password anyway:
 * one that rewrites the browser's own functions, sends by WebRTC, or opened a socket to elsewhere before
 * the walk came to it, is not held.
 */
async function answerHub(page: Page, hub: string, client: string, boxes: Array<[Locator, string]>, press: Locator): Promise<void> {
  const within = (url: string | undefined, ...origins: string[]) => origins.some((origin) => !!url?.startsWith(`${origin}/`));
  let refuse!: (why: Error) => void; const refused = new Promise<never>((_ok, no) => { refuse = no; }); refused.catch(() => undefined);
  const [button, ...inputs] = await Promise.all([press, ...boxes.map(([box]) => box)].map(async (l) => (await l.elementHandle())!));
  // Asked after the elements are in hand: they are this page's, and die with it.
  if (!within(page.url(), hub)) throw notHub(page.url());

  const context = page.context(), others = context.pages().filter((p) => p !== page);
  for (const p of others) if ((await p.opener()) === page && !within(p.url(), client)) throw new Error("Not the hub: a window it opened");
  if (await page.opener()) throw new Error("Not the hub: the window that opened it can listen");
  // The walk has moved on when the browser has loaded the next page: not when this one says so.
  let moved!: () => void, left = false; const gone = new Promise<void>((ok) => { moved = () => { left = true; ok(); }; });
  const guard = async (route: Route) => {
    const r = route.request(); let from: Page | undefined, frame = "", inner = true;
    try { from = r.frame().page(); frame = r.frame().url(); inner = !!r.frame().parentFrame(); } catch { /* a new window's first request: it has no page yet */ }
    // Other tabs, and the client once it is back, go where they like.
    if ((from && others.includes(from)) || within(frame, client) || within(r.headers().referer, client)) return route.fallback();
    const moves = r.isNavigationRequest(), elsewhere = moves && (inner || from !== page);
    // A form's redirects are held by the policy, a script's change of page is not: with a password typed, only a form may leave.
    const loose = moves && !!boxes.length && r.method() !== "POST" && !left;
    if (within(r.url(), hub, client) && !elsewhere && !loose) return route.fallback();
    refuse(notHub(r.url())); await route.abort();
  };
  const failed = (r: Request) => { if (r.isNavigationRequest() && r.redirectedFrom() && !within(r.url(), hub, client)) refuse(notHub(r.url())); };
  const told = (m: ConsoleMessage) => { if (m.text().startsWith("hub rule: ")) refuse(notHub(m.text().slice(10))); };
  // Redirects never reach `guard`, nor do sockets: the browser itself holds the page, and any empty one it makes, to this.
  const policy = `default-src ${hub} ${client} data: 'unsafe-inline' 'unsafe-eval'; worker-src 'none'; form-action ${hub} ${client}`;
  await page.route("**/*", guard); await context.route("**/*", guard); context.on("requestfailed", failed); page.on("domcontentloaded", moved); page.on("console", told); // the page's own routes would go before the context's
  await button!.evaluate((_el, content) => {
    const meta = document.createElement("meta"); meta.httpEquiv = "Content-Security-Policy"; meta.content = content; document.head.append(meta);
    // Only this policy: what the page breaks of its own is its own affair.
    document.addEventListener("securitypolicyviolation", (e) => { if (e.originalPolicy.includes("worker-src 'none'; form-action")) console.debug(`hub rule: ${e.blockedURI || "a form"}`); });
  }, policy);
  if (page.frames().length > 1) throw new Error("Not the hub: another page inside it");
  const go = async () => { for (const [i, [, text]] of boxes.entries()) await inputs[i]!.fill(text); await button!.click(); };
  await Promise.race([Promise.all([go(), gone]), refused, sleep(60_000).then(() => { throw new Error("The hub's page took the press and stayed."); })]); await Promise.race([refused, sleep(0)]);
  context.off("requestfailed", failed); page.off("domcontentloaded", moved); page.off("console", told); await context.unroute("**/*", guard); await page.unroute("**/*", guard); // not in a `finally`: see 4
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

const NO_NET = "test:no-network";
/** Playwright's WebKit opens no page at all while "offline", not even one a worker answers. There the wires are
 *  cut instead, and the pages are told what a phone tells them. (That cuts everybody off: one browser at a time.) */
export async function network(context: BrowserContext, yes: boolean, ...wires: Array<{ cut(yes: boolean): void }>): Promise<void> {
  if (context.browser()!.browserType().name() !== "webkit") return context.setOffline(!yes);
  for (const w of wires) w.cut(!yes);
  for (const page of context.pages()) await page.evaluate(([k, on]) => { if (on) localStorage.removeItem(k); else localStorage.setItem(k, "1"); window.dispatchEvent(new Event(on ? "online" : "offline")); }, [NO_NET, yes] as const);
}
/** The worker has the app's files and answers for this page. */
export const controlled = (page: Page) => page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 60_000 });

/** Who has typed their password at a hub already: a hub takes only a few sign-ins a minute, so the next browser starts with that. */
const atHub = new WeakMap<Person, Awaited<ReturnType<BrowserContext["cookies"]>>>();

export type Someone = Awaited<ReturnType<typeof person>>;
/** A person in their own browser, signed in, with every request it makes on record. Without the app's worker unless
 *  a test is about it: in WebKit no request of a page that has one can be held or answered by a test. */
export async function person(browser: Browser, stack: Stack, site: Site, who: Person, viewport = { width: 1200, height: 800 }, { worker = false } = {}) {
  site.cut(false); stack.cut(false); // the test before may have ended without a network
  const context = await browser.newContext({ viewport, serviceWorkers: worker ? "allow" : "block" }), page = await context.newPage();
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
  if (worker && browser.browserType().name() === "webkit") await context.addInitScript((k) => Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => !localStorage.getItem(k) }), NO_NET);
  await context.addCookies(atHub.get(who) ?? []);
  await connect(page, stack, site, who);
  atHub.set(who, await context.cookies(stack.hub));
  const id = await page.evaluate(() => (JSON.parse(localStorage.getItem("prism-direct:session")!) as { user: string }).user);
  const editor = page.locator(".prose-editor");
  const me = {
    who, id, context, worker, page, requests, errors, editor,
    open: async (record: string) => { await me.page.goto(`${site.origin}/#page=${record}`); await me.page.reload(); await me.editor.waitFor(); await sleep(1500); },
    /** Close the tab, and open the app again, at a page or not, in a new one. */
    reopen: async (record?: string) => { const next = await context.newPage(); await me.page.close(); me.page = next; me.editor = next.locator(".prose-editor"); await next.goto(`${site.origin}/${record ? `#page=${record}` : ""}`); },
    /** Click at the end of a paragraph and type. */
    type: async (paragraph: string, text: string) => { await me.editor.locator(":scope > *", { hasText: paragraph }).first().click(); await me.page.keyboard.press("End"); await me.page.keyboard.type(text, { delay: 15 }); },
    text: async () => (await me.editor.innerText()).replace(/\n{2,}/g, "\n").trim(),
    offline: (yes: boolean) => (worker ? network(context, !yes, site, stack) : context.setOffline(yes)),
  };
  return me;
}

/** A program that asks for access under a name of its own, as an AI app does: registered, approved by the person, its own key. */
export async function namedApp(ana: Someone, stack: Stack, site: Site, name: string): Promise<string> {
  const redirect = `${site.origin}/helper`, verifier = randomBytes(32).toString("base64url");
  const { client_id } = await (await fetch(`${stack.hub}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json() as { client_id: string };
  const page = await ana.context.newPage();
  await page.goto(`${stack.hub}/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri: redirect, response_type: "code", scope: "vault:garden:read vault:garden:write", state: "s", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") })}`);
  // The hub asks nothing for a name this person has approved before.
  if (!page.url().startsWith(`${redirect}?`)) await answerHub(page, stack.hub, site.origin, [], page.getByRole("button", { name: "Approve", exact: true })); await page.waitForURL(`${redirect}?**`);
  const code = new URL(page.url()).searchParams.get("code")!; await page.close();
  return ((await (await fetch(`${stack.hub}/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id, grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: verifier }) })).json()) as { access_token: string }).access_token;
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
