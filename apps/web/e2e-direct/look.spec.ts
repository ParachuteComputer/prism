/** Where things sit, in the real build: nothing covers a button, nothing runs off a phone, and the notice lines up with the page. */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { person, type Someone } from "./people";
import { connected } from "./scripted";
import { serveSite, type Site } from "./site";
import { recordsApi, startParachute, type Api, type Stack } from "./stack";

let stack: Stack, site: Site, api: Api, ana: Someone;
test.describe.configure({ mode: "serial" });
test.beforeAll(async ({ browser }) => { stack = await startParachute(); site = await serveSite(); api = recordsApi(stack); ana = await person(browser, stack, site, stack.people[0]); });
test.afterAll(async () => { await ana?.context.close(); await site?.stop(); await stack?.stop(); });

const box = async (l: Locator) => (await l.boundingBox())!;
const apart = (a: { y: number; height: number }, b: { y: number; height: number }) => a.y + a.height <= b.y || b.y + b.height <= a.y;
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const width of [1200, 390, 320]) {
  test(`connect, ${width} px: a first visit names no hub, and the button is filled`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 800 } }), page = await context.newPage();
    try {
      await page.goto(site.origin);
      await expect(page.getByLabel("Hub address")).toHaveValue("");
      await expect(page.getByLabel("Vault")).toHaveValue("default");
      const button = page.getByRole("button", { name: "Connect to Parachute" });
      const look = await button.evaluate((b) => { const probe = document.createElement("i"); probe.style.color = "var(--action-bg)"; document.body.append(probe); return [getComputedStyle(b).backgroundColor, getComputedStyle(probe).color]; });
      expect(look[0]).toBe(look[1]);
      expect(look[0]).not.toBe("rgba(0, 0, 0, 0)");
      expect(await fits(page)).toBe(true);
    } finally { await context.close(); }
  });
}

for (const width of [1200, 390, 320]) {
  test(`account menu, ${width} px: covers no button of the sidebar's foot`, async () => {
    const { page } = ana;
    await page.setViewportSize({ width, height: 800 });
    if (width < 768) await page.getByRole("navigation", { name: "Mobile workspace" }).getByRole("button", { name: "Notes" }).click();
    const trigger = page.getByRole("button", { name: "Account menu" });
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Account" }), at = await box(menu);
    const buttons = [page.getByRole("button", { name: "New page", exact: true }).last(), page.getByRole("button", { name: "Trash", exact: true }).last(), trigger];
    for (const b of buttons) expect(apart(at, await box(b))).toBe(true);
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.y).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width).toBeLessThanOrEqual(width);
    expect(await menu.evaluate((m) => [...m.querySelectorAll("*")].every((e) => e.scrollWidth <= e.clientWidth || getComputedStyle(e).display === "inline"))).toBe(true);
    await page.keyboard.press("Escape"); await expect(menu).toHaveCount(0); await expect(trigger).toBeFocused();
    if (width < 768) await page.keyboard.press("Escape");
  });
}

for (const width of [1000, 667]) {
  test(`account menu, ${width} by 330 px, long names: stays on screen, and every action can be reached`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 330 } }), page = await context.newPage();
    try {
      await connected(page, site, async () => ({ status: 503, body: "" }), { hub: `https://${"a-long-name.".repeat(12)}example`, vault: "the-garden-behind-the-old-school-house".repeat(3) });
      if (width < 768) await page.getByRole("navigation", { name: "Mobile workspace" }).getByRole("button", { name: "Notes" }).click();
      await page.getByRole("button", { name: "Account menu" }).click();
      const menu = page.getByRole("menu", { name: "Account" }), at = await box(menu);
      expect(at.y).toBeGreaterThanOrEqual(0);
      expect(apart(at, await box(page.getByRole("button", { name: "New page", exact: true }).last()))).toBe(true);
      for (const name of ["Settings", "Sign out"]) {
        const item = menu.getByRole("menuitem", { name }); await item.scrollIntoViewIfNeeded();
        const i = await box(item);
        expect(i.y).toBeGreaterThanOrEqual(at.y - 1); expect(i.y + i.height).toBeLessThanOrEqual(at.y + at.height + 1);
        await item.click({ trial: true });
      }
    } finally { await context.close(); }
  });
}

test("the read-only notice has the page's own edges at every width, and stays in view on a wide window", async () => {
  const { page } = ana;
  const rec = await api.make("Look/Noted", `A <span data-comment-id="c1">noted</span> word.\n\n${"Dig the bed.\n\n".repeat(80)}`);
  await page.setViewportSize({ width: 1200, height: 800 });
  await ana.open(rec.id);
  const notice = page.getByTestId("read-only-reason");
  for (const width of [1200, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(async () => { const [n, t] = [await box(notice), await box(page.locator(".document-page-header"))]; return [Math.abs(n.x - t.x) < 1, Math.abs(n.width - t.width) < 1]; }).toEqual([true, true]);
    expect(await fits(page)).toBe(true);
  }
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.locator(".document-writing-scroll").evaluate((e) => e.scrollTo(0, 1500));
  const gap = async () => (await box(notice)).y - (await box(page.locator(".document-writing-scroll"))).y;
  await expect.poll(async () => Math.abs(await gap()) < 1).toBe(true); // at the very top: no strip of text above it
});

for (const [what, width, height, narrow] of [["a wide window", 1200, 800, false], ["a pane as narrow as a row opened beside its table", 1200, 800, true], ["a low window", 1000, 420, false]] as const) {
  test(`the outline takes you to a heading the notice does not cover, in ${what}`, async () => {
    const { page } = ana;
    const rec = await api.make(`Look/Far ${height} ${narrow}`, `A <span data-comment-id="c1">noted</span> word.\n\n${"Dig the bed.\n\n".repeat(40)}## Far below\n\n${"Dig the bed.\n\n".repeat(60)}`);
    await page.setViewportSize({ width: 1200, height: 800 });
    await ana.open(rec.id);
    await page.setViewportSize({ width, height });
    if (narrow) await page.addStyleTag({ content: "#workspace-document { max-width: 370px; }" }); // the peek's own width in an 800 px window
    const pane = page.locator(".document-writing-scroll"), notice = page.getByTestId("read-only-reason"), heading = ana.editor.getByRole("heading", { name: "Far below" });
    await page.getByRole("button", { name: "Outline" }).click();
    await page.getByRole("navigation", { name: "Document outline" }).getByRole("button", { name: "Far below" }).click();
    await expect(heading).toBeInViewport();
    await page.getByRole("button", { name: "Outline" }).click(); // and it is the section being read
    await expect(page.getByRole("navigation", { name: "Document outline" }).getByRole("button", { name: "Far below" })).toHaveAttribute("aria-current", "location");
    await page.keyboard.press("Escape");
    const [p, n, h] = [await box(pane), await box(notice), await box(heading)];
    expect(h.y).toBeGreaterThanOrEqual(Math.max(p.y, n.y + n.height));
    expect(n.y + n.height < p.y || n.height <= p.height / 4 + 1).toBe(true); // it stays only where it leaves the page room
  });
}
