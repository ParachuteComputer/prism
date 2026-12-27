import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The direct client (src/direct): the same UI with no Prism Server behind it.
//   npx vite build -c vite.direct.config.ts   → dist-direct/, plain static files
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Drawing, maps, the 3D graph: megabytes few people open. Kept once used, not fetched ahead. */
const LATER = /\/(CanvasRenderer|CanvasPresentation|CommonsMap|MapRenderer|GraphCanvas3D|GraphFullscreen|BioregionEntityRenderer)\.tsx$/;
const PUBLIC = ["/theme-boot.js", "/prism-icon.svg", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"];

/** What puts it on a home screen (the manifest) and opens it without a network (src/direct/worker.js, with the list of this build's files). */
function installable(): Plugin {
  return {
    name: "prism-direct-installable",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "link", attrs: { rel: "manifest", href: "/direct.webmanifest" }, injectTo: "head" },
      { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" }, injectTo: "head" },
    ],
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const manifest = JSON.stringify({
          id: "/direct.html", name: "Prism", short_name: "Prism", description: "The pages in your own Parachute vault.",
          start_url: "/direct.html", scope: "/", display: "standalone", theme_color: "#191a1e", background_color: "#191a1e",
          icons: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        });
        // First: the page, every screen of our own, and all they need at once. Later: whatever else this build has.
        const ahead = new Set<string>();
        const add = (name: string) => {
          const chunk = bundle[name];
          if (ahead.has(name) || !chunk) return;
          ahead.add(name);
          if (chunk.type === "chunk") for (const next of [...chunk.imports, ...(chunk.viteMetadata?.importedCss ?? [])]) add(next);
        };
        for (const [name, chunk] of Object.entries(bundle)) if (chunk.type === "chunk" && (chunk.isEntry || (chunk.facadeModuleId && !chunk.facadeModuleId.includes("/node_modules/") && !LATER.test(chunk.facadeModuleId)))) add(name);
        const first = ["/direct.html", ...PUBLIC, "/direct.webmanifest", ...[...ahead].filter((n) => n.startsWith("assets/")).sort().map((n) => `/${n}`)];
        const later = Object.keys(bundle).filter((n) => n.startsWith("assets/") && !ahead.has(n)).sort().map((n) => `/${n}`);
        const html = bundle["direct.html"];
        if (html?.type !== "asset") this.error("direct.html is not in the bundle: the worker would keep no page");
        const worker = readFileSync(here("./src/direct/worker.js"), "utf8"), hash = createHash("sha256").update(worker).update(JSON.stringify([first, later])).update(html.source).update(manifest);
        for (const file of PUBLIC) hash.update(readFileSync(here(`./public${file}`)));
        // "/" and "/direct" are how static hosts also serve direct.html.
        const build = { version: hash.digest("hex").slice(0, 16), pages: ["/", "/direct", "/direct.html"], first, later, entry: [...new Set(String(html.source).match(/\/assets\/[^"']+/g) ?? [])] };
        this.emitFile({ type: "asset", fileName: "direct.webmanifest", source: manifest });
        this.emitFile({ type: "asset", fileName: "_redirects", source: "/    /direct   200\n" }); // not public/_redirects: that one sends everything to the other app's index.html
        this.emitFile({ type: "asset", fileName: "direct-sw.js", source: worker.replace("= __BUILD__", () => `= ${JSON.stringify(build)}`) });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), installable()],
  build: { outDir: "dist-direct", rollupOptions: { input: here("./direct.html") } },
  resolve: { alias: { "@tauri-apps/api/core": here("./src/direct/invoke.ts"), "@tauri-apps/api/event": here("./src/tauri-shim/event.ts") } },
});
