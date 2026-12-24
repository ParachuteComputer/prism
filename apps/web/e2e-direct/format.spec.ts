/**
 * A stored page through the editor and back (packages/core/src/lib/markdown/pageMarkdown.ts), in a real
 * browser: a page that opens for editing comes back the same, one that wouldn't opens read-only.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { foreign, locked, refused, samplePage, written } from "./sample";

type Codec = typeof import("@prism/core/page-markdown");
const web = fileURLToPath(new URL("..", import.meta.url));
let page: Page;

test.beforeAll(async ({ browser }) => {
  const esbuild = createRequire(createRequire(`${web}package.json`).resolve("vite"))("esbuild") as { build(o: object): Promise<{ outputFiles: Array<{ text: string }> }> };
  const built = await esbuild.build({ stdin: { contents: 'export * from "@prism/core/page-markdown"; export { acceptVaultFiles } from "../../packages/core/src/lib/media/attachments";', resolveDir: web }, bundle: true, format: "iife", globalName: "codec", write: false, platform: "browser", loader: { ".css": "empty" }, logLevel: "error" });
  page = await browser.newPage();
  await page.addScriptTag({ content: built.outputFiles[0]!.text });
  await page.evaluate(() => (window as never as { codec: { acceptVaultFiles(): void } }).codec.acceptVaultFiles()); // as the direct client does
});

/** What opening a page does, and what is stored when every block is written anew / when nobody touched it. */
const trip = (body: string) => page.evaluate((body) => {
  const { readPage, writePage, unsafePage, lockedParts, isHtmlPage, reopened } = (window as never as { codec: Codec }).codec;
  const editor = (text: string) => reopened(readPage(text));
  const html = editor(body), fresh = writePage(html, "");
  return { why: unsafePage(body), parts: lockedParts(body), html, fresh, again: writePage(editor(fresh), ""), untouched: isHtmlPage(body) ? null : writePage(html, body) };
}, body);
/** The page stored after one edit in the editor. */
const edited = (body: string, from: string, to: string) => page.evaluate(({ body, from, to }) => {
  const { readPage, writePage, reopened } = (window as never as { codec: Codec }).codec;
  const html = reopened(readPage(body));
  if (!html.includes(from)) throw new Error(`not on the page: ${from}`);
  return writePage(html.replace(from, to), body);
}, { body, from, to });

for (const [name, body] of Object.entries(written)) {
  test(`Prism's own: ${name}`, async () => {
    const t = await trip(body);
    expect(t.why).toBe(null);
    expect(t.parts).toEqual([]);
    expect(t.fresh).toBe(body);
  });
}
for (const [name, body] of [...Object.entries(foreign), ...Object.entries(locked).map(([n, l]) => [n, l.body] as const)]) {
  test(`from elsewhere: ${name}`, async () => {
    const t = await trip(body);
    expect(t.why).toBe(null);
    expect(t.parts).toEqual(locked[name]?.parts ?? (name.includes("every sort") ? ["HTML comment", "<iframe>"] : []));
    if (t.untouched !== null) expect(t.untouched).toBe(body);
    expect(t.again).toBe(t.fresh); // written once in Prism's style, it stays that way
    if (t.untouched !== null) expect(await edited(`${body.trimEnd()}\n\nZebra.\n`.replace(/\r?\n/g, body.includes("\r\n") ? "\r\n" : "\n"), "Zebra.", "Yak.")).toBe(`${body.trimEnd()}\n\nYak.\n`.replace(/\r?\n/g, body.includes("\r\n") ? "\r\n" : "\n"));
  });
}
for (const [name, { body, why }] of Object.entries(refused)) test(`read-only: ${name}`, async () => expect((await trip(body)).why).toBe(why));

test("one paragraph edited on a real page: only that line moves", async () => {
  expect(await edited(samplePage, "Ask about the gate.", "Ask about the gate and the lock.")).toBe(samplePage.replace("the gate.", "the gate and the lock."));
});
test("an edit inside a block leaves the lines around it as they were written", async () => {
  const table = written["table"]!, callouts = foreign["Obsidian callouts"]!, wrapped = "One long line that\nwas wrapped by _hand_\nand goes on.\n";
  expect(await edited(table, "[[Garden/Bed_two|bed two]]", "[[Garden/Bed_two|bed two]] too")).toBe(table.replace("bed two]]", "bed two]] too"));
  expect(await edited("|Bed|Crop|\n|:--|--:|\n|1|Peas and beans|\n", "Crop", "What")).toBe("| Bed | What |\n|:--|--:|\n|1|Peas and beans|\n");
  expect(await edited("At https://example.org/x  _now_ or later.\n", "later", "never")).toBe("At https://example.org/x  _now_ or never.\n");
  expect(await edited(callouts, "Yes.", "Yes, very.")).toBe(callouts.replace("Yes.", "Yes, very."));
  expect(await edited(callouts, "Water ", "Dig ")).toBe(callouts.replace("Water ", "Dig "));
  expect(await edited(wrapped, "goes on", "stops")).toBe("One long line that\nwas wrapped by _hand_\nand stops.\n");
});
test("what shows nowhere on the page survives an edit beside it", async () => {
  expect(await edited("Peas first.\n\n[f]: https://example.org/fence\n", "Peas first.", "Peas last.")).toBe("Peas last.\n\n[f]: https://example.org/fence\n");
  expect(await edited("* One\r\n* Two\r\n\r\nLast.\r\n", "Last", "End")).toBe("* One\r\n* Two\r\n\r\nEnd.\r\n");
});
test("this repository's own Markdown files open for editing, and an edit moves nothing else", async () => {
  test.setTimeout(240_000);
  const root = `${web}../../`, files = [...readdirSync(root), ...(readdirSync(`${root}docs`, { recursive: true }) as string[]).map((f) => `docs/${f}`)].filter((f) => f.endsWith(".md") && !/^BRIEF|LICENSE/.test(f));
  expect(files.length).toBeGreaterThan(20);
  for (const file of files) {
    const body = readFileSync(root + file, "utf8").replace(/\r\n/g, "\n");
    if (body.length > 200_000 || /data-comment-id|data-suggestion/.test(body)) continue;
    const { why, same, more } = await page.evaluate((body) => {
      const { readPage, writePage, unsafePage, reopened } = (window as never as { codec: Codec }).codec, html = reopened(readPage(body));
      return { why: unsafePage(body), same: writePage(html, body) === body, more: writePage(`${html}<p>Zebra</p>`, body) };
    }, body);
    expect.soft({ file, why, same, kept: more.startsWith(body.trimEnd()) }).toEqual({ file, why: null, same: true, kept: true });
  }
});
