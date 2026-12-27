/**
 * Pictures of the real build for WALKTHROUGH.md. Defines no tests unless PRISM_SHOTS=1:
 *   npm run build:direct && PRISM_SHOTS=1 PARACHUTE_CORE=… npx playwright test -c playwright.direct.config.ts walkthrough
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { controlled, namedApp, person, signOut, until, type Someone } from "./people";
import { samplePage } from "./sample";
import { serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Stack } from "./stack";

const out = fileURLToPath(new URL("../../../walkthrough/", import.meta.url));
if (process.env.PRISM_SHOTS === "1") {
  test("walkthrough pictures", async ({ browser }) => {
    test.setTimeout(300_000);
    mkdirSync(out, { recursive: true });
    const site: Site = await serveSite();
    let stack: Stack | undefined;
    try {
      stack = await startParachute();
      const shot = async (page: Page, name: string) => { await sleep(700); await page.screenshot({ path: `${out}${name}.png` }); };
      const first = await browser.newContext({ viewport: { width: 1200, height: 800 } }), start = await first.newPage();
      await start.goto(site.origin); await expect(start.getByRole("button", { name: "Connect to Parachute" })).toBeVisible(); await shot(start, "01-connect"); // a first visit: no hub is filled in
      await first.close();
      const api = recordsApi(stack), ana: Someone = await person(browser, stack, site, stack.people[0]), page = ana.page;
      const plan = await api.make("Garden/Plan", samplePage, { tags: ["computer.parachute/release-note"] });
      await api.make("Garden/Plan/Peas", "Peas.\n");
      await ana.open(plan.id); await page.getByRole("button", { name: "Account menu" }).click(); await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible(); await shot(page, "02-connected"); await page.keyboard.press("Escape");
      const noted = await api.make("Garden/Noted", "# Noted\n\nA <span data-comment-id=\"c1\">commented</span> word.\n");
      await ana.open(noted.id); await expect(page.getByTestId("read-only-reason")).toBeVisible(); await shot(page, "03-read-only");
      const now = await api.stored(plan.id); await api.write(now, samplePage.replace("Ask about the gate.", "Ask about the gate and the lock."));
      await ana.open(plan.id); await ana.type("Ask about the gate", " today"); await until("saved", async () => (await api.stored(plan.id)).body.includes(" today"));
      const token = await namedApp(ana, stack, site, "Garden helper"), then = await api.stored(plan.id);
      expect((await fetch(`${stack.vaultOrigin}/vault/garden/api/records/${plan.id}`, { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ body: `${then.body.trimEnd()}\n\nThe helper checked the lock.\n`, if_updated_at: then.updatedAt }) })).status).toBe(200);
      await ana.open(plan.id);
      await page.getByRole("button", { name: "Page actions", exact: true }).click(); await page.getByRole("menuitem", { name: /version history/i }).click();
      const history = page.locator(".prism-context-history");
      for (const who of ["You · ", "Garden helper (app) · ", "Another app · "]) await expect(history).toContainText(who);
      await shot(page, "04-history");
      await history.locator("button[class*=text-left], li button").last().click(); await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible(); await shot(page, "05-version");
      await ana.context.close();
      // On a phone's width, with no network from the first moment.
      const ben = await person(browser, stack, site, stack.people[1], { width: 390, height: 844 }, { worker: true });
      await ben.open(plan.id); await controlled(ben.page); await sleep(3000); await ben.offline(true); await ben.reopen(plan.id);
      await expect(ben.editor).toContainText("Ask about the gate"); await expect(ben.page.getByTestId("direct-bar")).toContainText("Offline"); await shot(ben.page, "06-phone-offline");
      await ben.type("Ask about the gate", " (from the garden, offline)"); await expect(ben.page.getByTestId("waiting")).toHaveText("1 waiting to send"); await shot(ben.page, "07-phone-offline-edit");
      await ben.page.locator(".document-writing-scroll").evaluate((e) => e.scrollTo(0, e.scrollHeight));
      const [bar, end] = [(await ben.page.getByTestId("direct-bar").boundingBox())!, (await ben.editor.locator(":scope > *").last().boundingBox())!]; expect(end.y + end.height).toBeLessThanOrEqual(bar.y);
      await shot(ben.page, "08-phone-end-of-page");
      await ben.page.evaluate(() => { document.documentElement.style.filter = "grayscale(1)"; }); await shot(ben.page, "09-phone-greyscale"); await ben.page.evaluate(() => { document.documentElement.style.filter = ""; });
      await ben.offline(false); await until("sent", async () => (await api.stored(plan.id)).body.includes("(from the garden, offline)")); await expect(ben.page.getByTestId("waiting")).toHaveCount(0); await shot(ben.page, "10-phone-sent");
      await ben.page.getByRole("navigation", { name: "Mobile workspace" }).getByRole("button", { name: "Notes" }).click(); await signOut(ben.page); await ben.page.getByRole("button", { name: "Connect to Parachute" }).waitFor();
      await ben.offline(true); await ben.reopen(); await ben.page.getByRole("button", { name: "Connect to Parachute" }).click(); await expect(ben.page.getByRole("alert")).toContainText("You are offline"); await shot(ben.page, "11-phone-signed-out");
      await ben.context.close();
    } finally { await site.stop(); await stack?.stop(); }
  });
}
