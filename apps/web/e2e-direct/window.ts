/**
 * The app (apps/app) in a real window that nobody sees, on a throwaway Parachute: it connects through a browser, opens a page, writes to it,
 * is closed and opened again, and exports one. Pictures go to SHOTS. Linux only: needs sway, grim, wtype and dbus-run-session.
 *   npm run build -w @prism/app && (cd apps/app && cargo build --locked --features tauri/custom-protocol)
 *   PARACHUTE_CORE=<checkout> SHOTS=<folder> npm run test:window -w @prism/app
 * The browser is a Chromium of its own; `xdg-open` is a stand-in that hands it the address. PROGRAM=<path> tries another build.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { throughHub, until } from "./people";
import { recordsApi, sleep, startParachute, type Rec } from "./stack";

const program = resolve(process.env.PROGRAM ?? fileURLToPath(new URL("../../app/target/debug/prism", import.meta.url)));
if (!existsSync(program)) throw new Error(`Build the app first: ${program} is not there`);
const shots = resolve(process.env.SHOTS ?? join(tmpdir(), "prism-window")); mkdirSync(shots, { recursive: true });
const box = mkdtempSync(join(tmpdir(), "prism-window.")), asked = join(box, "asked"), log = join(box, "log"), home = join(box, "home");
mkdirSync(join(box, "bin")); mkdirSync(home); chmodSync(box, 0o700);
writeFileSync(join(box, "bin/xdg-open"), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${asked}'\n`, { mode: 0o755 });
writeFileSync(join(box, "sway"), "output HEADLESS-1 resolution 1200x820\ndefault_border none\n");
const { WAYLAND_DISPLAY: _w, DISPLAY: _d, SWAYSOCK: _s, ...rest } = process.env;
const env: NodeJS.ProcessEnv = { ...rest, PATH: `${join(box, "bin")}:${process.env.PATH}`, HOME: home, XDG_RUNTIME_DIR: box, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), WLR_BACKENDS: "headless", WLR_RENDERER: "pixman", WLR_LIBINPUT_NO_DEVICES: "1", GDK_BACKEND: "wayland", WEBKIT_DISABLE_DMABUF_RENDERER: "1" };

const stack = await startParachute(), browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const desk = spawn("dbus-run-session", ["--", "sway", "-c", join(box, "sway")], { env, stdio: "ignore", detached: true });
let app: ChildProcess | undefined;
const end = async () => { app?.kill("SIGKILL"); try { process.kill(-desk.pid!, "SIGKILL"); } catch { /* gone */ } await browser.close(); await stack.stop(); rmSync(box, { recursive: true, force: true }); };
const passed = (what: string) => console.log(`✓ ${what}`);
try {
  const at = await until("a desktop", () => { const all = readdirSync(box), way = all.find((f) => /^wayland-\d+$/.test(f)), sock = all.find((f) => f.startsWith("sway-ipc.")); return way && sock && { WAYLAND_DISPLAY: way, SWAYSOCK: join(box, sock) }; });
  const inside = { ...env, ...at };
  const windows = () => (execFileSync("swaymsg", ["-t", "get_tree"], { env: inside }).toString().match(/"app_id": "(computer\.parachute\.)?prism"/g) ?? []).length;
  /** One keyboard for one run of keys: what is sent as a keyboard appears is lost. */
  const keys = async (...args: string[]) => { execFileSync("wtype", ["-s", "500", "-d", "15", ...args, "-s", "300"], { env: inside }); await sleep(700); };
  const picture = (name: string) => { execFileSync("grim", [join(shots, `${name}.png`)], { env: inside }); };
  const start = async () => {
    app = spawn(program, [], { env: inside, stdio: ["ignore", "pipe", "pipe"] });
    for (const out of [app.stdout!, app.stderr!]) out.on("data", (d: Buffer) => writeFileSync(log, d, { flag: "a" }));
    await until("a window", () => { if (app!.exitCode !== null) throw new Error("the app ended"); return windows() === 1; });
    await sleep(6_000); // the page draws after its window is there, and says nothing when it has
  };
  const api = recordsApi(stack); await api.make("Garden/Plan", "# Plan\n\nPlant the beans.\n");
  const addresses = () => (existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : []);

  await start(); picture("01-first-screen");
  // Hub address, vault, Connect.
  const connect = (hub: string, ...first: string[]) => keys(...first, "-M", "ctrl", "a", "-m", "ctrl", hub, "-k", "Tab", "-M", "ctrl", "a", "-m", "ctrl", stack.vault, "-k", "Return");
  // A hub that says nothing, as one behind a VPN that is off: Cancel, and no word of an error. The picture shows it: the web view's own words for this are not Chromium's.
  let heard = 0; const mute = createServer(() => { heard++; }); await new Promise<void>((r) => mute.listen(0, "127.0.0.1", r));
  await connect(`http://127.0.0.1:${(mute.address() as AddressInfo).port}`, "-k", "Tab"); await until("the silent hub is asked", () => heard > 0);
  await keys("-k", "Tab", "-k", "Return"); picture("01-cancelled-at-a-silent-hub"); mute.close(); mute.closeAllConnections();
  await keys("-M", "shift", "-k", "Tab", "-k", "Tab", "-k", "Tab", "-m", "shift");
  await connect(stack.hub); await until("the browser is asked", () => addresses().length === 1); await sleep(500);
  const door = (await fetch(new URL("/", new URL(addresses()[0]).searchParams.get("redirect_uri")!))).status; // 404: it listens, and that was not the way back
  await keys("-k", "Tab", "-k", "Return"); // Cancel
  const shut = await fetch(new URL(addresses()[0]).searchParams.get("redirect_uri")!).then(() => false, () => true);
  if (door !== 404 || !shut) throw new Error(`Waiting: ${door}; after Cancel ${shut ? "nobody listens" : "it still listens"}`);
  passed("Cancel ends the waiting, and nothing listens any more");
  await keys("-M", "shift", "-k", "Tab", "-k", "Tab", "-k", "Tab", "-m", "shift"); picture("02-cancelled"); await keys("-k", "Tab", "-k", "Tab", "-k", "Return"); // from the first field to the button: what was typed is still there
  const asks = new URL(await until("the browser is asked", () => addresses()[1]));
  const back = asks.searchParams.get("redirect_uri")!;
  if (asks.origin !== stack.hub || !/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(back)) throw new Error(`Asked for ${asks.origin}, back to ${back}`);
  if (asks.searchParams.get("scope") !== `vault:${stack.vault}:read vault:${stack.vault}:write`) throw new Error(`Asked for ${asks.searchParams.get("scope")}`);
  passed(`the hub's page opens in the browser, for ${asks.searchParams.get("scope")}, back to ${back}`);
  picture("02-waiting-for-the-browser");
  const person = await browser.newContext(), tab = await person.newPage();
  await tab.goto(asks.href); await tab.screenshot({ path: join(shots, "03-the-hub-in-the-browser.png") });
  void throughHub(tab, stack, { origin: new URL(back).origin } as never, stack.people[0]).catch(() => undefined);
  await tab.getByText("go back to Prism").waitFor({ timeout: 60_000 }); await tab.screenshot({ path: join(shots, "04-back-from-the-hub.png") });
  await sleep(8_000); picture("05-connected");
  passed("the browser came back");

  // The page, by its name, and a line written to it: seen in the vault.
  await keys("-M", "ctrl", "k", "-m", "ctrl"); await keys("Plan"); await sleep(2_500); picture("06-search"); await keys("-k", "Return"); await sleep(5_000); picture("07-page");
  // A new page (Ctrl+N is the app's), its name, and a line of text: seen in the vault.
  await keys("-M", "ctrl", "n", "-m", "ctrl"); await sleep(3_000); await keys("-M", "ctrl", "a", "-m", "ctrl", "Seeds", "-k", "Return"); await sleep(1_500); await keys("Sow in April."); picture("08-written");
  const made = await until("the words are in the vault", async () => (await api.call<Rec[]>("GET", "/records?include_body=true&limit=50")).body.find((r) => r.body?.includes("Sow in April.")), 30_000);
  await until("the name too", async () => (await api.stored(made!.id)).path.endsWith("Seeds"));
  passed("read from the vault, and written to it");

  app!.kill("SIGTERM"); await until("closed", () => windows() === 0);
  await start(); await sleep(3_000); picture("09-opened-again");
  await sleep(500); await keys("-M", "ctrl", ",", "-m", "ctrl"); await sleep(1_500); await keys("-k", "Tab", "-k", "Tab", "-k", "Return"); await sleep(1_000); picture("10-settings");
  if (addresses().length !== 2) throw new Error("It asked for the browser again");
  const kept = join(home, "data/computer.parachute.prism"), mode = (statSync(kept).mode & 0o777).toString(8);
  if (mode !== "700" || !readdirSync(kept).some((f) => /localstorage/i.test(f))) throw new Error(`The key's folder is ${mode}, with ${readdirSync(kept)}`);
  passed("closed and opened again: still connected, and its folder is closed to others");

  // A file the page makes is in Downloads.
  await keys("-k", "Escape"); await keys("-M", "ctrl", "k", "-m", "ctrl"); await keys("Export page"); await sleep(2_000); await keys("-k", "Return"); await sleep(1_500); 
  await keys("-k", "Tab", "-k", "Tab", "-k", "Tab", "-k", "Tab", "-k", "space"); picture("11-export"); // no images: the page alone is made here, not by a server
  await keys("-k", "Tab", "-k", "Tab", "-k", "Return"); await sleep(3_000); picture("12-saved");
  const saved = await until("a file in Downloads", () => { const f = join(home, "Downloads"); return existsSync(f) && readdirSync(f)[0]; }, 10_000);
  if (saved !== "Seeds.md" || !readFileSync(join(home, "Downloads", saved), "utf8").includes("Sow in April.")) throw new Error(`Downloads has ${saved}`);
  passed(`an exported page is in Downloads: ${saved}`);
  console.log(`Pictures: ${shots}`);
} catch (e) {
  console.error(existsSync(log) ? readFileSync(log, "utf8").slice(-3000) : "the app said nothing");
  throw e;
} finally { await end(); }
process.exit(0);
