/** The built client over a scripted hub and an empty vault: for what a real hub cannot be made to answer. */
import type { Page } from "@playwright/test";
import type { Site } from "./site";

const HUB = "https://hub.example", KEY = "prism-direct:session";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
export const jwt = (sub: string, more: object = {}) => `x.${Buffer.from(JSON.stringify({ sub, ...more })).toString("base64url")}.x`;
/** What the app files a person's words and pages under (`scope` in hub.ts). `less`: what their access is held to. */
export const scopeAt = (hub: string, vault: string, user: string, less?: unknown[]) => `direct:${encodeURIComponent(JSON.stringify([hub, vault, user, ...(less ? [less] : [])]))}`;
export const held = (more: object = {}) => ({ hub: HUB, vault: "garden", clientId: "c1", access: jwt("ana"), refresh: "r1", expires: 0, user: "ana", ...more });
type Kept = ReturnType<typeof held> & { ended?: boolean };
export const stored = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null") as Kept | null, KEY);
export const put = (page: Page, s: object | null) => page.evaluate(([k, v]) => { if (v) localStorage.setItem(k!, v); else localStorage.removeItem(k!); }, [KEY, s && JSON.stringify(s)] as const);
export interface Answer { status: number; body: string }

/** The connected app with a good key, over a vault that answers every read with an empty list. `token` decides each renewal. */
export async function connected(page: Page, site: Site, token: (refresh: string) => Promise<Answer>, who: object = {}): Promise<string[]> {
  const keys: string[] = [];
  await page.route((url) => url.origin !== site.origin, async (r) => {
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
    if (new URL(r.request().url()).pathname === "/oauth/token") return r.fulfill({ headers: CORS, contentType: "application/json", ...(await token(new URLSearchParams(r.request().postData() ?? "").get("refresh_token") ?? "")) });
    if (new URL(r.request().url()).pathname === "/oauth/revoke") return r.fulfill({ status: 200, headers: CORS }); // carries no key of the vault's
    keys.push(r.request().headers().authorization ?? "");
    return r.fulfill({ status: 200, headers: CORS, contentType: "application/json", body: new URL(r.request().url()).searchParams.has("cursor") ? '{"records":[],"next_cursor":""}' : "[]" });
  });
  await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(k!, v!); } }, [KEY, JSON.stringify(held({ expires: Date.now() + 3_600_000, ...who }))] as const);
  await page.goto(site.origin);
  await page.getByRole("button", { name: "Account menu" }).or(page.getByTestId("direct-bar")).first().waitFor({ state: "attached" });
  return keys;
}
