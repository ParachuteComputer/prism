/**
 * Prism as an app of its own (apps/app): the same page in a window instead of a browser tab. Its program does three things for the page:
 * it signs in through the person's own browser, opens links there (nothing to do here), and keeps files in Downloads.
 */
import { showMessage, useUIStore } from "@prism/core/shell";
import { about } from "../../../app/src/build";

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
const program = (window as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__;
/** In the app? In a browser all of this file is idle. */
export const inApp = !!program;
/** What a command refuses with is plain words. */
const run: Invoke = (cmd, args) => program!.invoke<never>(cmd, args).catch((e: unknown) => { throw new Error(typeof e === "string" ? e : "The app did not answer."); });

/** "Prism 2026.1229.1240 · 1a2b3c4 · built 2026-12-29 12:40" */
export const build = about("Prism");
/** The same without the name, for Settings → Advanced → About. */
export const version = build.replace(/^Prism,? /, "");

/** Where the hub sends the browser back to: listened to from now on. An earlier sign-in still waiting is over. */
export const wayBack = () => run<string>("way_back");
/** The hub's page in the person's browser, and the query it came back with. Null: they stopped waiting. */
export const throughBrowser = (url: string, state: string) => run<string | null>("through_browser", { url, state });
export const stopWaiting = () => run<void>("stop_waiting");

/** A download the page starts itself (`downloadBlob` in core, and its like) is a link to a blob, pressed: a web view does nothing with it. */
function keepFiles(): void {
  document.addEventListener("click", (e) => {
    const link = (e.target as Element | null)?.closest?.("a[download]") as HTMLAnchorElement | null;
    if (!link?.href.startsWith("blob:")) return;
    e.preventDefault();
    const { href, download } = link;
    void (async () => {
      const file = await (await fetch(href)).blob();
      const data = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] ?? ""); r.onerror = () => no(r.error); r.readAsDataURL(file); });
      const name = await run<string>("save_file", { name: download, mime: file.type.split(";")[0] || "application/octet-stream", data });
      await showMessage(`“${name}” is in your Downloads.`, "Saved");
    })().catch((x: Error) => showMessage(x.message, "Not saved"));
  }, true);
}

/** Android's Back (MainActivity.kt): closes what is on top, or goes to the page before. False: there is nothing left to go back to. */
function goBack(): boolean {
  const top = [...document.querySelectorAll("dialog")].filter((d) => d.open).pop();
  if (top) { if (top.dispatchEvent(new Event("cancel", { cancelable: true }))) top.close(); return true; }
  const picture = document.querySelector<HTMLElement>(".prism-lightbox-close");
  if (picture) { picture.click(); return true; }
  const sheet = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]:not(dialog), .db-peek')].pop(); // drawn as a dialog, or a row's page beside its table: closes at Escape, unless it is busy
  if (sheet) { sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); return true; }
  const { activeTabId, navBack } = useUIStore.getState();
  navBack(); // does nothing when the pages before are all closed
  return useUIStore.getState().activeTabId !== activeTabId;
}

export function startApp(): void {
  if (!inApp) return;
  keepFiles();
  Object.assign(window, { prismBack: goBack });
}
