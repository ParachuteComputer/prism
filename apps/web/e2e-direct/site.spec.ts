/** The tests' own little web server: a bad address is refused, not fatal, and it serves its folder only. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { serveSite } from "./site";

test("the test server refuses an address it can't read and a link out of its folder", async () => {
  const work = mkdtempSync(join(tmpdir(), "prism-direct-site.")), dir = join(work, "site"), next = join(work, "site-next");
  mkdirSync(dir); mkdirSync(next); writeFileSync(join(dir, "direct.html"), "page"); writeFileSync(join(next, "x.js"), "outside"); symlinkSync(join(next, "x.js"), join(dir, "out.js"));
  const site = await serveSite(dir), port = new URL(site.origin).port;
  /** The address as written: `fetch` would tidy it first. */
  const status = (path: string) => new Promise<number>((ok, no) => { get({ host: "127.0.0.1", port, path }, (r) => { r.resume(); ok(r.statusCode!); }).on("error", no); });
  try {
    for (const [path, want] of [["/direct.html", 200], ["/%ZZ", 400], ["//", 400], ["/%00", 400], ["/out.js", 404], ["/..%2fsite-next/x.js", 404], ["/", 200]] as const) expect(await status(path), path).toBe(want);
    // Nor is the start page itself, where it answers for missing files.
    rmSync(join(dir, "direct.html")); symlinkSync(join(next, "x.js"), join(dir, "direct.html"));
    const lax = await serveSite(dir, { startPage: true });
    try { expect((await fetch(`${lax.origin}/missing`)).status).toBe(404); } finally { await lax.stop(); }
  } finally { await site.stop(); rmSync(work, { recursive: true, force: true }); }
});

test("the build's own _redirects names a page the build has", () => {
  const dir = fileURLToPath(new URL("../dist-direct/", import.meta.url));
  const targets = readFileSync(join(dir, "_redirects"), "utf8").trim().split("\n").map((line) => line.trim().split(/\s+/)[1]);
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) expect(existsSync(join(dir, target)) || existsSync(join(dir, `${target}.html`)), target).toBe(true);
});
