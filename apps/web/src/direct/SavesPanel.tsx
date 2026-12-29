import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Choice } from "@prism/core/merge3";
import { OPEN_SAVED_CHANGES_EVENT, VaultRequestError, askConfirm, flushAllPendingSaves, reportPendingWrites, showMessage, type AccountClient } from "@prism/core/shell";
import { moved as movedOn, personOf, scope, session, signIn, signOut, whose } from "./hub";
import { hideUpdate, onUpdate, update } from "./update";
import { EMPTY, REFUSED, decide, discardable, dismiss, drop, dropOtherAccess, fromOtherAccess, kept, mergeOf, own, subscribe, type Review } from "./saves";

const LABEL: Record<Choice, string> = { mine: "Keep mine", theirs: "Keep theirs", both: "Keep both" };
const name = (r: { note: { path: string | null } }) => r.note.path?.split("/").pop() ?? "Untitled";

function Question({ review, done }: { review: Review; done: () => void }) {
  const clashes = mergeOf(review).parts.filter((p) => typeof p !== "string");
  const [choices, setChoices] = useState<Array<Choice | undefined>>([]);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const send = async () => {
    setBusy(true);
    try { if (await decide(review, choices as Choice[])) done(); else setSaid("You typed more meanwhile. Look once more."); }
    catch (e) { setSaid(`Not saved. ${e instanceof TypeError ? "No connection." : e instanceof VaultRequestError && e.status === 401 ? "Sign in again first." : (e instanceof VaultRequestError && REFUSED[e.status]) || "Something went wrong."} Both versions are still here.`); setRefused(e instanceof VaultRequestError && !!REFUSED[e.status]); }
    finally { setBusy(false); }
  };
  return (
    <section data-testid="review">
      <h2>{name(review)}</h2>
      <p>You and somebody else changed the same {clashes.length === 1 ? "paragraph" : `${clashes.length} paragraphs`}. Everything else is merged. Both versions are safe here until you choose.</p>
      {clashes.map((c, i) => (
        <fieldset key={i}>
          <legend>Change {i + 1}</legend>
          <div className="direct-sides">
            <div><b>Mine</b><pre data-testid="mine">{c.mine ?? "(removed)"}</pre></div>
            <div><b>Theirs</b><pre data-testid="theirs">{c.theirs ?? "(removed)"}</pre></div>
          </div>
          {(["mine", "theirs", ...(review.merges ? ["both"] : [])] as Choice[]).map((c2) => (
            <label key={c2}><input type="radio" name={`${review.key}-${i}`} checked={choices[i] === c2} onChange={() => setChoices((all) => { const next = [...all]; next[i] = c2; return next; })} /> {LABEL[c2]}</label>
          ))}
        </fieldset>
      ))}
      <button type="button" disabled={busy || clashes.some((_c, i) => !choices[i])} onClick={() => void send()}>Save page</button>
      {refused && <button type="button" onClick={() => void dismiss(review).catch(() => undefined)}>Discard my text</button>}
      <span role="status">{said}</span>
    </section>
  );
}

type Me = { vault: string; hub: string; scope: string };
/** A vault or a hub that never answers. */
const tooLong = () => new Promise<never>((_r, no) => setTimeout(no, 15_000));
/** The last words typed go to the vault, or wait on this device, before the page is left. */
const leave = async (then: () => void | Promise<void>): Promise<void> => {
  const kept = flushAllPendingSaves().catch((e) => { if (whose() !== scope()) return flushAllPendingSaves(); throw e; }); // refused, and filed under this tab's own person: the second look finds nothing left
  try { await Promise.race([kept, tooLong()]); } catch { return showMessage("Your last words could not be saved. Copy them first."); }
  try { await then(); } catch (e) { return showMessage(e instanceof TypeError ? "Your hub does not answer. Nothing is lost: try again in a moment." : `${(e as Error).message} Nothing is lost: your words are on this device.`); }
};

/** Whoever is connected by now: this tab's last words are filed under its own person first. */
const reload = () => {
  document.body.inert = true; // nothing is typed between the last save and the new page
  void Promise.race([flushAllPendingSaves().catch(flushAllPendingSaves), tooLong()]).then(() => location.reload(), () => { document.body.inert = false; return showMessage("Your last words could not be kept. Copy them first."); });
};

/** The sidebar's account menu: which vault and hub this is, and the way out. */
export const connection = (me: Me): AccountClient => ({
  getProfile: async () => ({ email: "", name: me.vault, avatar: null, hasPassword: false, connectedTo: `${me.vault} at ${me.hub}` }),
  // A person's name and password are the hub's business: Settings has no Account section here.
  updateProfile: async () => { throw new Error("Your account lives at your hub."); },
  changePassword: async () => { throw new Error("Your account lives at your hub."); },
  signOut: async () => {
    let gone = false;
    await leave(async () => {
      const another = () => movedOn() && personOf(scope()) !== personOf(whose()); // somebody else's sign-in is not this tab's to end: it opens as whoever is connected now. My own is, whatever its access
      if (another()) { gone = true; location.reload(); return; }
      const left = (movedOn() ? [kept(), own()] : [kept()]).reduce((n, k) => n + k.waiting.length + k.reviews.length, 0);
      if (left && !(await askConfirm({ title: "Sign out with unsent changes?", body: `${left === 1 ? "1 change has" : `${left} changes have`} not reached ${me.vault}. ${left === 1 ? "It stays" : "They stay"} on this device, and ${left === 1 ? "goes" : "go"} out when you connect again as yourself.`, confirm: "Sign out" }))) return;
      gone = true;
      if (another()) return location.reload(); // connected while the question stood
      await signOut();
    });
    return gone;
  },
});

/** Shown only when there is something to say: offline, access that ended, what still waits on this
 *  device, and the questions a merge could not answer. */
export function SavesPanel({ me }: { me: Me }) {
  const online = useSyncExternalStore((fn) => { window.addEventListener("online", fn); window.addEventListener("offline", fn); return () => { window.removeEventListener("online", fn); window.removeEventListener("offline", fn); }; }, () => navigator.onLine);
  const ended = useSyncExternalStore(subscribe, () => !!session()?.ended);
  // Another tab signed out, or in as somebody else: this one still shows the first person's pages.
  const now = useSyncExternalStore(subscribe, scope), moved = now !== me.scope;
  const all = useSyncExternalStore(subscribe, kept), { waiting, reviews } = moved ? EMPTY : all; // the words of whoever is connected now are not this tab's to show or discard
  const elsewhere = useSyncExternalStore(subscribe, fromOtherAccess), refused = useSyncExternalStore(subscribe, () => discardable().length), newer = useSyncExternalStore(onUpdate, update);
  const again = <button type="button" onClick={() => void leave(() => { const s = session()!; return signIn(s.hub, s.vault).then((how) => { if (how === "connected") reload(); }); })}>Connect again</button>;
  const bar = useRef<HTMLDivElement>(null);
  // On a phone the bar stands over the page's foot: the page then ends that much higher (direct.css).
  useLayoutEffect(() => {
    const measure = () => document.documentElement.style.setProperty("--direct-bar", `${bar.current?.offsetHeight ?? 0}px`), seen = new ResizeObserver(measure);
    measure(); seen.observe(bar.current!); return () => seen.disconnect();
  }, []);
  const dialog = useRef<HTMLDialogElement>(null);
  const stuck = waiting.filter((w) => w.problem);
  const count = reviews.length + stuck.length;
  const mine = useSyncExternalStore(subscribe, () => (moved ? own().waiting.length + own().reviews.length : 0)); // of this tab's own person: they wait for them to connect again
  useEffect(() => reportPendingWrites(waiting.length + mine, count), [waiting.length + mine, count]); // the header's and sidebar's own words
  useEffect(() => { const open = () => { if (moved) void showMessage(now && personOf(now) === personOf(me.scope) ? "Your unsent changes stay on this device. Reload this tab to go on with them." : "Your unsent changes stay on this device. They wait there until you connect again as yourself."); else dialog.current?.showModal(); }; window.addEventListener(OPEN_SAVED_CHANGES_EVENT, open); return () => window.removeEventListener(OPEN_SAVED_CHANGES_EVENT, open); }, [moved, now, me.scope]);
  useEffect(() => { if (!count) dialog.current?.close(); }, [count]);
  return (
    <>
      <div ref={bar} className="direct-bar" data-testid="direct-bar" hidden={online && !moved && !ended && !waiting.length && !count && !elsewhere && !newer}>
        {!online && <b>Offline</b>}
        {moved ? <span role="alert" data-testid="moved"><b>{!now ? "You signed out in another tab." : personOf(now) === personOf(me.scope) ? `Your access to ${me.vault} changed.` : "Another tab connected as somebody else."}</b> <button type="button" onClick={reload}>Reload</button></span>
          : ended && <span role="alert" data-testid="ended"><b>Your access to {me.vault} ended.</b> New words wait on this device. {again}</span>}
        {elsewhere > 0 && !moved && <span data-testid="other-access">{elsewhere === 1 ? "1 unsent change" : `${elsewhere} unsent changes`} from when you had other access {elsewhere === 1 ? "waits" : "wait"} on this device. {!ended && again} {refused > 0 && <button type="button" onClick={() => { const agreed = discardable(); void askConfirm({ title: refused === 1 ? "Discard 1 change?" : `Discard ${refused} changes?`, body: "Typed when you had other access. The vault doesn’t open these pages for you now, so the words can’t be shown here. Discarded words can’t be brought back.", confirm: "Discard", danger: true }).then(async (yes) => { const kept = yes ? await dropOtherAccess(agreed) : 0; if (kept) await showMessage(`${kept === 1 ? "1 change was" : `${kept} changes were`} not discarded: the vault didn’t say no again just now.`); }); }}>Discard</button>}</span>}
        {waiting.length > 0 && <b data-testid="waiting">{waiting.length} waiting to send</b>}
        {count > 0 && <button type="button" data-testid="needs-review" onClick={() => dialog.current?.showModal()}>Needs review ({count})</button>}
        {newer && <span role="status" data-testid="new-version">{newer === "ready" ? <>A new version is ready. <button type="button" onClick={() => void leave(() => location.reload())}>Update</button></> : "A new version starts when Prism’s other tabs are closed."} <button type="button" onClick={hideUpdate}>Later</button></span>}
      </div>
      <dialog ref={dialog} className="direct-dialog" aria-label="Needs review">
        {reviews.map((r) => <Question key={r.key + r.mine + r.theirs} review={r} done={() => undefined} />)}
        {stuck.map((w) => <section key={w.key}><h2>{name(w)}</h2><p>{w.problem} Your text:</p><pre>{w.mine}</pre><button type="button" onClick={() => drop(w.key)}>Discard my text</button></section>)}
        <button type="button" onClick={() => dialog.current?.close()}>Later</button>
      </dialog>
    </>
  );
}
