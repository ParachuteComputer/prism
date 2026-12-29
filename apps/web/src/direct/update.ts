/**
 * The app's own files, kept for opening without a network (worker.js), and how a new version arrives:
 * it is fetched beside the running one and starts with the next start. A page that is on screen is
 * never reloaded and never loses the files it came with.
 */
import { inApp } from "./app";
import { comesBack } from "./hub";

export type Update = "" | "ready" | "other-tabs";
let state: Update = "";
const listeners = new Set<() => void>();
const say = (next: Update) => { state = next; listeners.forEach((fn) => fn()); };
export const update = () => state;
export const onUpdate = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const hideUpdate = () => say("");

/** Not in the app: it has its files with it, and a worker would go on showing an older version's after an update. */
const workers = () => (import.meta.env.PROD && !inApp && "serviceWorker" in navigator ? navigator.serviceWorker : null);
const within = <T,>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);

/** Before anything is on screen: is a newer version waiting? Then start as that one. False: go on with this one. */
export async function startNewest(): Promise<boolean> {
  const sw = workers();
  if (!sw || comesBack()) return false; // back from the hub with a code: that comes first. Any other address starts the newest
  try {
    const waiting = (await sw.getRegistration())?.waiting;
    if (!waiting) return false;
    const taken = new Promise<true>((r) => sw.addEventListener("controllerchange", () => r(true), { once: true }));
    const { port1, port2 } = new MessageChannel();
    const alone = await within(2_000, new Promise<boolean>((r) => { port1.onmessage = (e) => r(e.data as boolean); waiting.postMessage("start-now", [port2]); }));
    if (alone) port1.postMessage("go"); // without this word nothing happens: an answer after we gave up changes nothing
    if (alone === false) say("other-tabs"); // a page of this version is open elsewhere, perhaps mid-sentence
    if (!alone) return false;
    if (!(await within(5_000, taken))) { void taken.then(() => say("ready")); return false; } // it still will, any moment
    location.reload();
    return true;
  } catch { return false; }
}

/** Keep the app's files on this device, and look for a newer version whenever somebody comes back to it. */
export function keepApp(): void {
  const sw = workers();
  if (!sw) return;
  sw.register("/direct-sw.js", { updateViaCache: "none" }).then((reg) => {
    const watch = (next: ServiceWorker | null) => next?.addEventListener("statechange", () => { if (next.state === "installed" && reg.active) say("ready"); });
    if (reg.waiting && reg.active && !state) say("ready"); // it was waiting already, and this start went on without it
    watch(reg.installing);
    reg.addEventListener("updatefound", () => watch(reg.installing));
    // Loaded while the first worker was still starting, or by a forced reload: this page has no worker yet. One is there now.
    void sw.ready.then((r) => { if (!sw.controller) r.active?.postMessage("claim"); });
    const look = () => { if (document.visibilityState === "visible" && navigator.onLine) void reg.update().catch(() => undefined); };
    document.addEventListener("visibilitychange", look);
    window.addEventListener("online", look);
  }).catch(() => undefined); // no worker (a private window, http on another machine): the app works, but only with a network
}
