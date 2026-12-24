/** Puts the editor's own Markdown reader and writer into a page as `window.codec`, for tests and counts without the app around it. */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

export type Codec = typeof import("@prism/core/page-markdown");
const web = fileURLToPath(new URL("..", import.meta.url));

export async function loadCodec(page: Page): Promise<void> {
  const esbuild = createRequire(createRequire(`${web}package.json`).resolve("vite"))("esbuild") as { build(o: object): Promise<{ outputFiles: Array<{ text: string }> }> };
  const built = await esbuild.build({ stdin: { contents: 'export * from "@prism/core/page-markdown"; export { acceptVaultFiles } from "../../packages/core/src/lib/media/attachments";', resolveDir: web }, bundle: true, format: "iife", globalName: "codec", write: false, platform: "browser", loader: { ".css": "empty" }, logLevel: "error" });
  await page.addScriptTag({ content: built.outputFiles[0]!.text });
  await page.evaluate(() => (window as never as { codec: { acceptVaultFiles(): void } }).codec.acceptVaultFiles()); // as the direct client does
}
