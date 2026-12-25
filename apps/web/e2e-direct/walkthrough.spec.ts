/**
 * Pictures of the real build for WALKTHROUGH.md. Defines no tests unless PRISM_SHOTS=1:
 *   PRISM_SHOTS=1 PARACHUTE_CORE=… npx playwright test -c playwright.direct.config.ts walkthrough
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { person, type Someone } from "./people";
import { samplePage } from "./sample";
import { serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Stack } from "./stack";

const out = fileURLToPath(new URL("../../../walkthrough/", import.meta.url));
if (process.env.PRISM_SHOTS === "1") {
  test("walkthrough pictures", async ({ browser }) => {
    test.setTimeout(300_000);
    mkdirSync(out, { recursive: true });
    const stack: Stack = await startParachute(), site: Site = await serveSite();
    try {
      const shot = async (page: Page, name: string) => { await sleep(700); await page.screenshot({ path: `${out}${name}.png` }); };
      const start = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
      await start.goto(site.origin); await shot(start, "01-connect"); // a first visit: no hub is filled in
      await start.setViewportSize({ width: 390, height: 844 }); await shot(start, "11-phone-connect");
      const api = recordsApi(stack), ana: Someone = await person(browser, stack, site, stack.people[0]), page = ana.page;
      const plan = await api.make("Garden/Plan", samplePage, { tags: ["computer.parachute/release-note"] });
      await api.make("Garden/Plan/Peas", "Peas.\n");
      await ana.open(plan.id); await page.getByRole("button", { name: "Account menu" }).click(); await shot(page, "02-connected"); await page.keyboard.press("Escape");
      const noted = await api.make("Garden/Noted", "# Noted\n\nA <span data-comment-id=\"c1\">commented</span> word.\n");
      await ana.open(noted.id); await expect(page.getByTestId("read-only-reason")).toBeVisible(); await shot(page, "03-read-only");
      const now = await api.stored(plan.id); await api.write(now, samplePage.replace("Ask about the gate.", "Ask about the gate and the lock."));
      await ana.open(plan.id);
      await page.getByRole("button", { name: "Page actions", exact: true }).click(); await shot(page, "04-page-menu");
      await page.getByRole("menuitem", { name: /version history/i }).click(); await sleep(800); await shot(page, "05-history");
      await page.locator(".prism-context-history button[class*=text-left], .prism-context-history li button").last().click(); await shot(page, "06-version");
      await page.keyboard.press("Escape");
      await page.evaluate(() => { document.documentElement.style.filter = "grayscale(1)"; }); await shot(page, "07-greyscale");
      await page.evaluate(() => { document.documentElement.style.filter = ""; });
      await page.evaluate(async (id) => { await (window as never as { prismClient: { trashPage(id: string): Promise<void> } }).prismClient.trashPage(id); }, noted.id);
      await page.getByRole("button", { name: "Trash", exact: true }).first().click(); await shot(page, "08-trash"); await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 390, height: 844 }); await shot(page, "09-phone");
      await page.getByRole("navigation", { name: "Mobile workspace" }).getByRole("button", { name: "Notes" }).click(); await page.getByRole("button", { name: "Account menu" }).click(); await shot(page, "12-phone-account");
      await page.keyboard.press("Escape"); await expect(page.getByRole("menu", { name: "Account" })).toHaveCount(0); await page.keyboard.press("Escape"); await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
      await page.setViewportSize({ width: 1200, height: 800 });
      const held = await api.make("Garden/Held", "# Held\n\nA <span data-comment-id=\"c1\">commented</span> word.\n"); await ana.open(held.id);
      await page.setViewportSize({ width: 390, height: 844 }); await shot(page, "13-phone-read-only");
      await page.setViewportSize({ width: 1200, height: 800 }); await ana.open(plan.id);
      await page.evaluate(() => { const k = "prism-direct:session", s = JSON.parse(localStorage.getItem(k)!) as object; localStorage.setItem(k, JSON.stringify({ ...s, ended: true, refresh: "x", expires: 0 })); window.dispatchEvent(new Event("storage")); });
      await shot(page, "10-access-ended");
    } finally { await site.stop(); await stack.stop(); }
  });
}
