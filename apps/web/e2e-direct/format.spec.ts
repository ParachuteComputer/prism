/**
 * A stored page through the editor and back (packages/core/src/lib/markdown/pageMarkdown.ts), in a real
 * browser: a page that opens for editing comes back the same, one that wouldn't opens read-only.
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { cases, samplePage } from "./sample";

type Codec = typeof import("@prism/core/page-markdown") & Pick<typeof import("@tiptap/core"), "generateHTML" | "generateJSON"> & { collabExtensions: () => never };
const web = fileURLToPath(new URL("..", import.meta.url));
let page: Page;

test.beforeAll(async ({ browser }) => {
  const esbuild = createRequire(createRequire(`${web}package.json`).resolve("vite"))("esbuild") as { build(o: object): Promise<{ outputFiles: Array<{ text: string }> }> };
  const built = await esbuild.build({ stdin: { contents: 'export * from "@prism/core/page-markdown"; export { generateHTML, generateJSON } from "@tiptap/core"; export { collabExtensions } from "@prism/core/editor-schema";', resolveDir: web }, bundle: true, format: "iife", globalName: "codec", write: false, platform: "browser", loader: { ".css": "empty" }, logLevel: "error" });
  page = await browser.newPage();
  await page.addScriptTag({ content: built.outputFiles[0]!.text });
});

/** What opening a page does, and what is stored when every block is written anew / when nobody touched it. */
const trip = (body: string) => page.evaluate((body) => {
  const { readPage, writePage, unsafePage, isHtmlPage, generateHTML, generateJSON, collabExtensions } = (window as never as { codec: Codec }).codec;
  const editor = (text: string) => generateHTML(generateJSON(readPage(text) || "<p></p>", collabExtensions()), collabExtensions());
  const html = editor(body), fresh = writePage(html, "");
  return { why: unsafePage(body), same: editor(fresh) === html, fresh, untouched: isHtmlPage(body) ? null : writePage(html, body) };
}, body);
/** The page stored after one edit in the editor. */
const edited = (body: string, from: string, to: string) => page.evaluate(({ body, from, to }) => {
  const { readPage, writePage, generateHTML, generateJSON, collabExtensions } = (window as never as { codec: Codec }).codec;
  const html = generateHTML(generateJSON(readPage(body), collabExtensions()), collabExtensions());
  if (!html.includes(from)) throw new Error(`not on the page: ${from}`);
  return writePage(html.replace(from, to), body);
}, { body, from, to });

/** These can't make the trip: they open read-only, and the reason names what is in the way. */
const GUARDED: Record<string, string> = {
  "HTML page: comment anchor": "comments anchored in the text",
  "Markdown with a comment anchor": "comments anchored in the text",
  "HTML page: suggested edit": "suggested edits",
  "hidden HTML comment": "a hidden HTML comment",
  "keyboard keys, superscript": "keyboard keys",
  "embedded frame": "an embedded frame",
  "front matter": "a settings block (front matter) at the top",
  "front matter, Windows line ends": "a settings block (front matter) at the top",
  "footnote with an address": "a footnote that would turn into a link",
  "repeated spaces": "code with several spaces in a row",
  "maths": "a mathematical formula",
  "formula with a backslash": "a mathematical formula",
};

for (const [name, body] of Object.entries(cases)) {
  test(`${name}: ${GUARDED[name] ? "read-only" : "comes back the same"}`, async () => {
    const t = await trip(body);
    expect(t.why).toBe(GUARDED[name] ?? null);
    if (t.why) return;
    expect(t.same).toBe(true);
    if (t.untouched !== null) expect(t.untouched).toBe(body.replace(/\r\n?/g, "\n"));
  });
}

test("one paragraph edited on a real page: only that line moves", async () => {
  expect(await edited(samplePage, "Ask about the gate.", "Ask about the gate and the lock.")).toBe(samplePage.replace("the gate.", "the gate and the lock."));
});
test("a wiki link keeps its label when its own block is edited: table, callout, quote", async () => {
  const table = cases["wiki link with a label, in a table"]!, callout = cases["wiki link with a label, in a callout"]!, quote = cases["callout as a quote"]!;
  expect(await edited(table, "[[Peas]]", "[[Peas]] too")).toBe(table.replace("[[Peas]]", "[[Peas]] too"));
  expect(await edited(callout, "See ", "Look at ")).toBe(callout.replace("See ", "Look at "));
  expect(await edited(quote, "See ", "Look at ")).toBe(quote.replace("See ", "Look at "));
});
test("what shows nowhere on the page survives an edit beside it", async () => {
  expect(await edited("Peas first.\n\n[f]: https://example.org/fence\n", "Peas first.", "Peas last.")).toBe("Peas last.\n\n[f]: https://example.org/fence\n");
  expect(await edited("* One\r\n* Two\r\n\r\nLast.\r\n", "Last", "End")).toBe("* One\n* Two\n\nEnd.\n");
});
