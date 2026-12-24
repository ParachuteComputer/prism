/**
 * Try the direct client on a COPY of a real vault. The copy gets its own Parachute, its own folder (only you can
 * read it) and its own addresses; the vault it came from is never opened, only an export of it is read.
 *
 *   parachute keys new prism-dogfood --vault <vault> --can export --ephemeral   (prints a key that can only export)
 *   curl -fsS -H "Authorization: Bearer <key>" http://127.0.0.1:1939/vault/<vault>/api/export -o copy.tar
 *
 *   PARACHUTE_CORE=<checkout> npm run dogfood:direct -w @prism/web -- <folder> --from copy.tar [--tailnet]
 *   … -- <folder> [--tailnet]      start the same copy again
 *   … -- <folder> --wipe           delete it
 *
 * It says how many pages open for editing and why the others don't, and opens a spread of them in a real browser.
 * It prints NUMBERS AND KINDS ONLY: never a title, a path or a word of a page.
 */
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { loadCodec, type Codec } from "./codec";
import { person } from "./people";
import { serveSite } from "./site";
import { coreDir, freePort, portOpen, program, sleep, type Rec, type Stack } from "./stack";

const args = process.argv.slice(2), flag = (name: string) => args.includes(name), from = flag("--from") ? args[args.indexOf("--from") + 1] : undefined;
const folder = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const quit = (why: string): never => { console.error(why); process.exit(2); };
if (!folder || (flag("--from") && !from)) quit("Which folder? See the top of apps/web/e2e-direct/dogfood.ts.");
const dir = folder!, mark = join(dir, "prism-dogfood"), ph = join(dir, "parachute"), login = join(dir, "login.txt"), vault = "copy";
if (existsSync(dir) && !existsSync(mark)) quit("That folder exists and is not a dogfood copy. Nothing was touched.");
if (existsSync(join(ph, "run/ready.json")) && await portOpen(Number(readFileSync(mark, "utf8")) || 1)) quit("This copy is running. Stop it first.");
if (flag("--wipe")) { rmSync(dir, { recursive: true, force: true }); console.log("Deleted the copy."); process.exit(0); }
const tar = from ? resolve(from) : null;
if (tar && !existsSync(tar)) quit("No such export.");
if (tar) rmSync(dir, { recursive: true, force: true });
else if (!existsSync(ph)) quit("No copy there yet: add --from <export.tar>.");

process.umask(0o077);
mkdirSync(join(dir, "home"), { recursive: true }); mkdirSync(ph, { recursive: true }); chmodSync(dir, 0o700);
const ports = [await freePort(), await freePort(), await freePort()] as const;
writeFileSync(mark, String(ports[0]));

// ---- addresses: loopback, or the tailnet (never Funnel, so never the public internet) ----
const tailscale = (...a: string[]) => execFileSync("tailscale", a, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const shared: number[] = [];
let hub = `http://127.0.0.1:${ports[0]}`, app = `http://127.0.0.1:${ports[2]}`;
if (flag("--tailnet")) {
  const name = (JSON.parse(tailscale("status", "--json")) as { Self: { DNSName: string } }).Self.DNSName.replace(/\.$/, "");
  const taken = new Set(Object.keys((JSON.parse(tailscale("serve", "status", "--json") || "{}") as { TCP?: object }).TCP ?? {}).map(Number));
  const free: number[] = [];
  for (let p = 8540; p < 8700 && free.length < 2; p++) if (!taken.has(p) && !(await portOpen(p))) free.push(p);
  if (free.length < 2) quit("No free port between 8540 and 8699.");
  shared.push(...free); hub = `https://${name}:${free[0]}`; app = `https://${name}:${free[1]}`;
}

const { env, bin, cli } = program(coreDir(), ph, join(dir, "home"), hub);
/** What Parachute says may name records, so it goes to a file beside the copy and never to the screen. */
const quiet = (what: string, ...a: string[]) => { try { return cli(...a); } catch (e) { writeFileSync(join(dir, "error.log"), String((e as { stderr?: Buffer }).stderr ?? e)); return quit(`${what} failed. The reason is in error.log in that folder (private: it can name records).`); } };
if (tar) {
  const pw = join(dir, "pw"); writeFileSync(pw, randomBytes(15).toString("base64url"));
  quiet("Setting up", "bootstrap", "--embedded", "--home", ph, "--username", "me", "--password-file", pw, "--vault", "empty", "--json");
  quiet("Reading the export", "restore", tar, "--as", vault);
  writeFileSync(login, `me  ${readFileSync(pw, "utf8")}\n`); rmSync(pw);
}

const log = openSync(join(dir, "serve.log"), "w");
rmSync(join(ph, "run/ready.json"), { force: true });
const child = spawn(bin, ["serve", "--embedded", "--home", ph, "--listen", `127.0.0.1:${ports[0]}`, "--vault-listen", `127.0.0.1:${ports[1]}`], { env, stdio: ["ignore", log, log], detached: true });
const site = await serveSite(undefined, ports[2]);
let ending = false;
const end = async (code: number) => {
  if (ending) return; ending = true;
  for (const p of shared) try { tailscale("serve", `--https=${p}`, "off"); } catch { console.error(`Could not take port ${p} off the tailnet: tailscale serve --https=${p} off`); }
  await site.stop(); try { process.kill(-child.pid!, "SIGTERM"); } catch { /* gone already */ }
  for (let i = 0; i < 80 && ((await portOpen(ports[0])) || (await portOpen(ports[1]))); i++) await sleep(250);
  process.exit(code);
};
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => void end(0));
child.on("exit", () => { if (!ending) { console.error("The copy's Parachute stopped. See serve.log in that folder."); void end(1); } });

const HTML = new Set("a abbr b big br center cite dd del details dfn div dl dt em figure font h1 h2 h3 h4 h5 h6 hr i iframe img ins kbd li ol p picture pre q s samp section small span strong sub summary sup svg table tbody td th thead time tr u ul var video wbr".split(" "));
/** `<name>` in a page can be somebody's name: only real HTML names are said. */
const kind = (part: string) => { const tag = /^<(.*)>$/.exec(part)?.[1]; return !tag || HTML.has(tag) ? part : "words in angle brackets"; };
const add = (into: Map<string, number>, key: string) => into.set(key, (into.get(key) ?? 0) + 1);
const say = (title: string, counts: Map<string, number>) => { if (counts.size) console.log(`${title}\n${[...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `  ${String(n).padStart(6)}  ${k}`).join("\n")}`); };

try {
  for (let i = 0; i < 240 && !existsSync(join(ph, "run/ready.json")); i++) await sleep(500);
  if (!existsSync(join(ph, "run/ready.json"))) throw new Error("Parachute did not start");
  const targets = [ports[0], ports[2]];
  shared.forEach((p, i) => tailscale("serve", "--bg", `--https=${p}`, `http://127.0.0.1:${targets[i]}`));
  const key = (JSON.parse(cli("auth", "mint-token", "--scope", `vault:${vault}:read`, "--expires-in", "7200", "--label", "count", "--json")) as { token: string }).token;
  const get = async <T>(path: string): Promise<T> => { const r = await fetch(`http://127.0.0.1:${ports[1]}/vault/${vault}/api${path}`, { headers: { authorization: `Bearer ${key}` } }); if (!r.ok) throw new Error(`the copy answered ${r.status}`); return await r.json() as T; };

  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const page = await browser.newPage(); await loadCodec(page);
  const open = new Map<string, number>(), why = new Map<string, number>(), locked = new Map<string, number>(), spread = new Map<string, Rec & { reason: string | null }>();
  let biggest: (Rec & { reason: string | null }) | undefined, changed = 0;
  for (let offset = 0; ; offset += 200) {
    const some = await get<Rec[]>(`/records?include_body=true&sort=asc&limit=200&offset=${offset}`);
    for (const rec of some) {
      const seen = await page.evaluate((body) => {
        const c = (window as never as { codec: Codec }).codec;
        const reason = c.unsafePage(body), html = c.isHtmlPage(body);
        return { reason, html, parts: c.lockedParts(body), same: reason || html ? true : c.writePage(c.reopened(c.readPage(body)), body) === body };
      }, rec.body ?? "").catch(() => ({ reason: "the reader failed", html: false, parts: [] as string[], same: true }));
      const parts = [...new Set(seen.parts.map(kind))];
      add(open, seen.reason ? "read-only" : parts.length ? "open for editing, with a locked part" : "open for editing");
      if (seen.reason) add(why, seen.reason); else for (const p of parts) add(locked, p);
      if (!seen.same) changed++;
      const one = { ...rec, reason: seen.reason }, group = seen.reason ?? (parts[0] ?? `plain, ${rec.tags[0] ? "tagged" : "untagged"}${/\n\|/.test(rec.body) ? ", table" : /- \[/.test(rec.body) ? ", to-do" : ""}`);
      if (rec.body?.trim() && !spread.has(group)) spread.set(group, one);
      if (!seen.reason && (rec.body?.length ?? 0) > (biggest?.body.length ?? 0)) biggest = one;
    }
    if (some.length < 200) break;
  }
  say("Records", open); say("Why read-only", why); say("Locked parts (pages that have one)", locked);
  console.log(`Saving a page nobody changed would alter ${changed} of them.`);
  if (biggest) spread.set("the longest", biggest);

  // The same in the client itself, signed in as a person: what the counts say is what they see, and looking writes nothing.
  const me = { name: "me", password: readFileSync(login, "utf8").trim().split(/\s+/)[1]! };
  const who = await person(browser, { hub, vault } as Stack, { ...site, origin: app }, me);
  let right = 0, wrong = 0; const chosen = [...spread.values()].slice(0, 24);
  for (const rec of chosen) {
    try {
      await who.open(rec.id);
      const shut = await who.page.getByTestId("read-only-reason").count() > 0, now = await get<Rec>(`/records/${rec.id}`);
      if (shut === !!rec.reason && now.updatedAt === rec.updatedAt) right++; else wrong++;
    } catch { wrong++; }
  }
  const writes = who.requests.filter((r) => /^(POST|PATCH|PUT|DELETE) .*\/api\//.test(r)).length;
  console.log(`Opened ${chosen.length} different ones in the client: ${right} as counted and unchanged, ${wrong} not. ${who.errors.length} page errors, ${writes} writes.`);
  await browser.close();
  console.log(`\nOpen      ${app}/?hub=${encodeURIComponent(hub)}&vault=${vault}\nSign in   as in ${login}\nStop      Ctrl-C (or end this process); the copy stays in its folder until --wipe`);
} catch (e) { writeFileSync(join(dir, "error.log"), String((e as Error).stack ?? e)); console.error("It did not finish. The reason is in error.log in that folder."); await end(1); }
