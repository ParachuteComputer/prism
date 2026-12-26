/** The build, where `npm run build:direct` puts it. */
export const BUILT = fileURLToPath(new URL("../dist-direct", import.meta.url));
/** Serves the built direct client (`dist-direct`) as plain static files on loopback: there is no app server. */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".webmanifest": "application/manifest+json" };
export interface Site { origin: string; requests: string[]; /** No connection gets through, or all again. */ cut(yes: boolean): void; stop(): Promise<void> }
/** As some hosts do: `pretty` sends /direct.html on to /direct, `startPage` answers a missing file with the start page and 200. */
export async function serveSite(dir = BUILT, { pretty = false, startPage = false } = {}): Promise<Site> {
  if (!existsSync(join(dir, "direct.html"))) throw new Error("Build the direct client first: npm run build:direct -w @prism/web");
  const requests: string[] = [];
  const server = createServer((q, s) => {
    const path = normalize(decodeURIComponent(new URL(q.url ?? "/", "http://x").pathname));
    const file = join(dir, path === "/" || (pretty && path === "/direct") ? "direct.html" : path);
    requests.push(path);
    if (pretty && path === "/direct.html") { s.writeHead(308, { location: "/direct" }).end(); return; }
    if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
      if (startPage) { s.writeHead(200, { "content-type": "text/html" }); createReadStream(join(dir, "direct.html")).pipe(s); } else s.writeHead(404).end();
      return;
    }
    s.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(s);
  });
  let gone = false; server.on("connection", (c) => { if (gone) c.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, cut: (yes) => { gone = yes; if (yes) server.closeAllConnections(); }, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
