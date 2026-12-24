/** Serves the built direct client (`dist-direct`) as plain static files on loopback: there is no app server. */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
export interface Site { origin: string; requests: string[]; stop(): Promise<void> }
export async function serveSite(dir = fileURLToPath(new URL("../dist-direct", import.meta.url)), port = 0): Promise<Site> {
  if (!existsSync(join(dir, "direct.html"))) throw new Error("Build the direct client first: npm run build:direct -w @prism/web");
  const requests: string[] = [];
  const server = createServer((q, s) => {
    const path = normalize(decodeURIComponent(new URL(q.url ?? "/", "http://x").pathname));
    const file = join(dir, path === "/" ? "direct.html" : path);
    requests.push(path);
    if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) { s.writeHead(404).end(); return; }
    s.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(s);
  });
  await new Promise<void>((r, no) => { server.on("error", no); server.listen(port, "127.0.0.1", r); });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
