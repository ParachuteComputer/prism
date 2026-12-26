/**
 * The two walks a phone's browser is most likely to break, on their own so a run names them: out to the hub
 * and back, and words typed with no connection that go out after the page is loaded again. Each leaves a
 * picture of where it ended (test-results/direct).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { person, throughHub, until } from "./people";
import { serveSite, type Site } from "./site";
import { recordsApi, sleep, startParachute, type Api, type Stack } from "./stack";

let stack: Stack, site: Site, api: Api;
test.beforeAll(async () => { stack = await startParachute(); site = await serveSite(); api = recordsApi(stack); });
test.afterAll(async () => { await site?.stop(); await stack?.stop(); });

test("sign-in and back: from a page's own address through the hub to that same page, as yourself", async ({ page }, info) => {
  const rec = await api.make("Journey/Bed", "Dig the long bed.\n"), who = stack.people[0];
  await page.goto(`${site.origin}/#page=${rec.id}`);
  await page.getByLabel("Hub address").fill(stack.hub); await page.getByLabel("Vault").fill(stack.vault);
  await page.getByRole("button", { name: "Connect to Parachute" }).click();
  await throughHub(page, stack, site, who);
  expect(page.url()).toBe(`${site.origin}/#page=${rec.id}`); // no code left in the address
  await expect(page.locator(".prose-editor")).toContainText("Dig the long bed.");
  await page.reload(); // the key is kept: no second trip
  await expect(page.locator(".prose-editor")).toContainText("Dig the long bed.");
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByTestId("connected-to")).toHaveText(`Connected to garden at ${new URL(stack.hub).host}`);
  await page.screenshot({ path: info.outputPath("signed-in.png") });
});

test("offline edit, page loaded again: the words are sent, once, and are on screen", async ({ browser }, info) => {
  const rec = await api.make("Journey/Offline", "One.\n"), ana = await person(browser, stack, site, stack.people[0]);
  await ana.open(rec.id); await ana.offline(true); await ana.type("One.", " Two.");
  await expect(ana.page.getByTestId("waiting")).toHaveText("1 waiting to send");
  await ana.page.screenshot({ path: info.outputPath("offline.png") });
  await ana.page.goto("about:blank"); await ana.offline(false); // the page is gone before the connection is back
  expect((await api.stored(rec.id)).body).toBe("One.\n");
  const before = ana.requests.length;
  await ana.page.goto(`${site.origin}/#page=${rec.id}`);
  await until("sent after loading again", async () => (await api.stored(rec.id)).body === "One. Two.\n");
  await expect(ana.editor).toContainText("One. Two.");
  await expect(ana.page.getByTestId("waiting")).toHaveCount(0);
  await sleep(3000); // longer than autosave waits
  expect(ana.requests.slice(before).filter((r) => r.startsWith("PATCH "))).toHaveLength(1);
  expect((await api.stored(rec.id)).body).toBe("One. Two.\n");
  expect(ana.errors).toEqual([]);
  await ana.page.screenshot({ path: info.outputPath("sent.png") });
  await ana.context.close();
});

/** A page of the hub's own that, the moment its first box is filled, is replaced by a look-alike elsewhere. */
const FORMS = {
  "signing in": '<input name="username"><input name="password" type="password"><button>Sign in</button>',
  "picking a first password": '<input type="password"><input name="new_password" type="password"><input type="password"><button>Change password</button>',
};
for (const [what, boxes] of Object.entries(FORMS)) {
  test(`the walk through the hub gives a password to the hub only: a look-alike takes over while ${what}`, async ({ page }) => {
    const serve = async (html: () => string) => { const s = createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end(html()); }); await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); return { s, at: `http://127.0.0.1:${(s.address() as AddressInfo).port}` }; };
    const other = await serve(() => `<form>${boxes}</form>`);
    const hub = await serve(() => `<form>${boxes}</form><script>document.querySelector("input").addEventListener("input", () => { document.forms[0].remove(); location.href = "${other.at}/"; });</script>`);
    try {
      await page.goto(hub.at);
      await expect(throughHub(page, { ...stack, hub: hub.at }, site, { name: "ana", password: "not-a-real-one" })).rejects.toThrow();
      await page.waitForURL(`${other.at}/`);
      expect(await page.locator('input[type="password"]').evaluateAll((all) => all.map((x) => (x as HTMLInputElement).value).join(""))).toBe("");
    } finally { for (const { s } of [hub, other]) { s.closeAllConnections(); s.close(); } }
  });
}

test("the walk through the hub gives no password to a page without an address", async ({ page }) => {
  await page.goto(`data:text/html,${encodeURIComponent(`<form>${FORMS["signing in"]}</form>`)}`);
  await expect(throughHub(page, stack, site, { name: "ana", password: "not-a-real-one" })).rejects.toThrow(/Not the hub/);
  expect(await page.inputValue('input[name="password"]')).toBe("");
});

test("the walk through the hub gives a password to the hub only, not to a look-alike it was sent to", async ({ page }) => {
  const asked: string[] = [];
  const other = createServer((q, r) => { asked.push(q.method!); r.setHeader("content-type", "text/html"); r.end('<form method="post"><input name="username"><input name="password" type="password"><button>Sign in</button></form>'); });
  await new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok));
  try {
    await page.goto(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`);
    await expect(throughHub(page, stack, site, { name: "ana", password: "not-a-real-one" })).rejects.toThrow(/Not the hub/);
    expect(await page.inputValue('input[name="password"]')).toBe("");
    expect(asked).not.toContain("POST");
  } finally { other.closeAllConnections(); other.close(); }
});
