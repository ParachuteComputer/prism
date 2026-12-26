/**
 * A throwaway Parachute (hub + vault, straight from a parachute-core checkout) on free loopback ports,
 * in its own temp home, with two made-up people. Everything it starts is one process group; `stop()`
 * ends the group and deletes the home. It never sees the machine's own Parachute: the child gets a
 * clean environment, its own HOME and its own ports.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const freePort = () => new Promise<number>((ok, no) => { const s = createServer(); s.on("error", no); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as AddressInfo; s.close(() => ok(port)); }); });
export const portOpen = (port: number) => new Promise<boolean>((ok) => { const c = connect(port, "127.0.0.1"); c.on("connect", () => { c.destroy(); ok(true); }); c.on("error", () => ok(false)); });

export interface Person { name: string; password: string }
export interface Stack { work: string; hub: string; vaultOrigin: string; vault: string; people: [Person, Person]; agent: string; admin: string; ports: number[]; /** Nobody gets through to the hub, or everybody again. */ cut(yes: boolean): void; /** Page saves that went over the wire so far. */ saves(): number; stop(): Promise<void> }
/** A record as the vault answers it. */
export interface Rec { id: string; path: string; body: string; fields: Record<string, unknown>; tags: string[]; types: string[]; updatedAt: string; lastUpdatedBy?: string }

function coreDir(): string {
  const dir = process.env.PARACHUTE_CORE;
  if (!dir || !existsSync(join(dir, "packages/cli/bin/parachute"))) throw new Error("Set PARACHUTE_CORE to a parachute-core checkout (0.9.1 or newer) where `bun install` has run.");
  return dir;
}

/** The hub's own address, in front of the port it listens on: a wire that can be cut. */
async function wire(to: () => number) {
  const open = new Set<Socket>(); let gone = false, saves = 0;
  const server = createServer((from) => {
    if (gone) { from.destroy(); return; }
    const on = connect(to(), "127.0.0.1");
    from.on("data", (d) => { if (d.toString("latin1").startsWith("PATCH /")) saves++; });
    for (const [a, b] of [[from, on], [on, from]] as const) { open.add(a); a.on("error", () => b.destroy()); a.on("close", () => { open.delete(a); b.destroy(); }); a.pipe(b); }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const cut = (yes: boolean) => { gone = yes; if (yes) for (const s of open) s.destroy(); };
  return { port: (server.address() as AddressInfo).port, cut, saves: () => saves, stop: () => new Promise<void>((r) => { cut(true); server.close(() => r()); }) };
}

export async function startParachute(again = true): Promise<Stack> {
  const core = coreDir(), work = mkdtempSync(join(tmpdir(), "prism-direct-run."));
  const home = join(work, "home"), ph = join(work, "parachute");
  mkdirSync(home); mkdirSync(ph);
  const front = await wire(() => ports[0]), ports = [await freePort(), await freePort()] as const;
  const hub = `http://127.0.0.1:${front.port}`, vaultOrigin = `http://127.0.0.1:${ports[1]}`;
  const bun = realpathSync(process.env.BUN ?? execFileSync("bash", ["-lc", "command -v bun"]).toString().trim());
  const env = { PATH: `${dirname(bun)}:/usr/bin:/bin`, HOME: home, PARACHUTE_HOME: ph, PARACHUTE_HUB_ORIGIN: hub, PARACHUTE_OFFLINE: "1", TMPDIR: work };
  const bin = join(core, "packages/cli/bin/parachute");
  const cli = (...args: string[]) => execFileSync(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] }).toString();
  // Passwords exist only in memory and, for a moment, in a 0600 file inside the temp home.
  const one = (name: string): Person => ({ name, password: randomBytes(12).toString("base64url") });
  const people: [Person, Person] = [one("ana"), one("ben")];
  const pw = join(work, "pw"); writeFileSync(pw, people[0].password, { mode: 0o600 });
  // Core 0.9.1 now and then reads the hub's WAL in the moment it is cleared away and gives up ("no scratch folder"): once more, in a new home.
  try { cli("bootstrap", "--embedded", "--home", ph, "--username", people[0].name, "--password-file", pw, "--vault", "garden", "--json"); }
  catch (e) { await front.stop(); rmSync(work, { recursive: true, force: true }); if (again && String(e).includes("no scratch folder")) return startParachute(false); throw e; }
  rmSync(pw);
  const log = openSync(join(work, "serve.log"), "w");
  const child = spawn(bin, ["serve", "--embedded", "--home", ph, "--listen", `127.0.0.1:${ports[0]}`, "--vault-listen", `127.0.0.1:${ports[1]}`], { env, stdio: ["ignore", log, log], detached: true });
  const kill = (signal: NodeJS.Signals) => { try { process.kill(-child.pid!, signal); } catch { /* gone already */ } };
  const wipe = () => { kill("SIGKILL"); rmSync(work, { recursive: true, force: true }); };
  process.once("exit", wipe); // the test run itself crashed: the group and the home still go
  const stop = async () => {
    await front.stop();
    kill("SIGTERM");
    for (let i = 0; i < 60 && ((await portOpen(ports[0])) || (await portOpen(ports[1]))); i++) await sleep(250);
    wipe(); process.off("exit", wipe);
  };
  try {
    const ready = join(ph, "run/ready.json");
    for (let i = 0; i < 120 && !existsSync(ready); i++) await sleep(500);
    if (!existsSync(ready)) throw new Error(`Parachute did not start:\n${readFileSync(join(work, "serve.log"), "utf8").slice(-3000)}`);
    const admin = readFileSync(join(ph, "operator.token"), "utf8").trim();
    const made = await fetch(`${hub}/api/users`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" }, body: JSON.stringify({ username: people[1].name, password: people[1].password, assigned_vaults: ["garden"] }) });
    if (!made.ok) throw new Error(`create user: ${made.status}`);
    // The outside writer (an AI, a script): its own named key, write on this vault only.
    const agent = (JSON.parse(cli("auth", "mint-token", "--scope", "vault:garden:write", "--expires-in", "3600", "--label", "garden-agent", "--json")) as { token: string }).token;
    return { work, hub, vaultOrigin, vault: "garden", people, agent, admin, ports: [front.port, ...ports], cut: front.cut, saves: front.saves, stop };
  } catch (e) { await stop(); throw e; }
}

/** Plain HTTP on `/api/records`, as any outside program would. */
export function recordsApi(stack: Stack) {
  const call = async <T = Rec>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const r = await fetch(`${stack.vaultOrigin}/vault/${stack.vault}/api${path}`, { method, headers: { authorization: `Bearer ${stack.agent}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : null) as T };
  };
  return {
    call,
    make: async (path: string, body: string, more: Record<string, unknown> = {}) => { const r = await call("POST", "/records", { path, body, ...more }); if (r.status !== 201) throw new Error(`create ${path}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; },
    stored: async (id: string) => (await call("GET", `/records/${id}`)).body,
    write: async (rec: Rec, body: string) => { const r = await call("PATCH", `/records/${rec.id}`, { body, if_updated_at: rec.updatedAt }); if (r.status !== 200) throw new Error(`write ${rec.path}: ${r.status}`); return r.body; },
  };
}
export type Api = ReturnType<typeof recordsApi>;
