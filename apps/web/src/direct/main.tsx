/** Prism's web app straight on Parachute: no Prism Server, no live-editing layer. */
import { useState } from "react";
import ReactDOM from "react-dom/client";
import { AccountProvider, App, InvalidationSourceProvider, acceptVaultFiles, PlatformProvider, runWithoutPrismServer, VaultClientProvider, initializeSettings, setServerFetch, useAgentChatStore, type InitialTab } from "@prism/core/shell";
import { build, inApp, startApp, version } from "./app";
import { directVaultClient } from "./DirectVaultClient";
import { installExternalImageProxy } from "../native/externalImages";
import { ask, belongs, finishSignIn, hubName, lastPlace, placeOf, remember, scope, session, signIn, stopSignIn } from "./hub";
import { liveSource } from "./live";
import { startOffline } from "./offline";
import { flush, gather, parkedHere } from "./saves";
import { SavesPanel, connection } from "./SavesPanel";
import { keepApp, startNewest } from "./update";
import "./direct.css";

// A file in a page is the vault's own (`/api/storage/…`): fetched with the person's key, never by address alone.
// Anything else shared UI still asks a Prism Server for gets "not here", and is listed for the tests.
acceptVaultFiles();
runWithoutPrismServer();
/** AGPL §13: where the people using this copy get its source. Whoever serves a changed copy names their own. */
const SOURCE: string = import.meta.env.VITE_PRISM_SOURCE_URL || "https://github.com/ParachuteComputer/prism";
const asked: string[] = [];
Object.assign(window, { prismServerAsked: asked, prismClient: directVaultClient });
const answer = async (input: string, init?: RequestInit): Promise<Response> => {
  if (input.startsWith("/api/storage/") && (init?.method ?? "GET") === "GET") return ask(input.slice(4));
  if (input === "/api/version") return Response.json({ license: "AGPL-3.0-only", source: SOURCE, ...(inApp && { version }) }); // Settings → Advanced → About
  asked.push(`${init?.method ?? "GET"} ${input.split("?")[0]}`); return new Response('{"error":"no Prism Server"}', { status: 404 });
};
setServerFetch(answer);

function SignIn({ problem }: { problem?: string }) {
  const [said, setSaid] = useState(problem);
  const [busy, setBusy] = useState(false), [opened, setOpened] = useState(false);
  const asks = new URLSearchParams(location.search), last = lastPlace();
  const places = new Map<string, number>(); // one line for a vault, however many people left something for it
  for (const p of parkedHere()) places.set(placeOf(p.scope), (places.get(placeOf(p.scope)) ?? 0) + p.count);
  const left = [...places].map(([at, count]) => ({ at, count }));
  return (
    <form className="direct-sign-in" onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      setBusy(true); setOpened(false); setSaid(undefined);
      signIn(String(f.get("hub")), String(f.get("vault")).trim(), () => setOpened(true)).then((how) => { if (how === "connected") location.reload(); else if (how === "stopped") setBusy(false); }).catch((x: Error) => { setSaid(!navigator.onLine ? "You are offline. Connecting needs a network." : x instanceof TypeError ? "No Parachute hub answered at that address." : x.message); setBusy(false); });
    }}>
      <h1>Connect to Parachute</h1>
      <p>Prism opens the pages in your own Parachute vault. You sign in at your hub, and this device talks to the vault directly.</p>
      <label>Hub address<input name="hub" type="url" required placeholder="https://your-hub.example" defaultValue={asks.get("hub") ?? last?.hub ?? ""} /></label>
      <label>Vault<input name="vault" required defaultValue={asks.get("vault") ?? last?.vault ?? "default"} /></label>
      <button className="direct-primary focus-ring" disabled={busy}>{!busy ? "Connect to Parachute" : opened ? "Go on in your browser, then come back" : "Opening your hub…"}</button>
      {busy && inApp && <button type="button" className="direct-secondary focus-ring" onClick={stopSignIn}>Cancel</button>}
      {said && <p role="alert">{said}</p>}
      {left.map((l) => <p key={l.at} data-testid="parked">{l.count === 1 ? "1 unsent change" : `${l.count} unsent changes`} for {l.at} {l.count === 1 ? "waits" : "wait"} on this device. Connect as whoever wrote {l.count === 1 ? "it" : "them"} to send {l.count === 1 ? "it" : "them"}.</p>)}
      <footer><span>Free software, AGPL-3.0</span><a className="focus-ring" href={SOURCE} target="_blank" rel="noopener noreferrer">Source code</a>{inApp && <span data-testid="build">{build}</span>}</footer>
    </form>
  );
}

async function start() {
  if (await startNewest()) return; // the page loads again, as the newer version
  keepApp(); startApp();
  const root = ReactDOM.createRoot(document.getElementById("root")!);
  let problem: string | undefined;
  await finishSignIn().catch((e: Error) => { problem = e.message; });
  const me = session();
  startOffline(); belongs();
  if (!me) { root.render(<SignIn problem={problem} />); return; }
  remember(me); // connected with a version that did not yet
  const send = () => { void gather(); void flush(); };
  send(); // brought together before the first page is drawn; and not left waiting for the live socket, which a network may block
  initializeSettings();
  if (inApp) Object.assign((window as never as { __PRISM_HOST__: object }).__PRISM_HOST__, { apiOrigin: me.hub }); // "Copy link" names the hub: the app's own address means nothing outside it
  useAgentChatStore.getState().bindScope(scope());
  installExternalImageProxy({ fetch: answer, apiOrigin: () => "", attachmentsOnly: true });
  const page = new URLSearchParams(location.hash.slice(1)).get("page");
  const initialTab: InitialTab | undefined = page ? { id: page, title: "Page", type: "document" } : undefined;
  window.addEventListener("online", send);
  const here = { vault: me.vault, hub: hubName(me.hub), scope: scope() }, account = connection(here);
  const live = liveSource(send);
  root.render(
    <PlatformProvider value="web">
      <VaultClientProvider client={directVaultClient}>
        <InvalidationSourceProvider source={live}>
          <AccountProvider value={account}>
            <App skipOnboarding initialTab={initialTab} />
          </AccountProvider>
        </InvalidationSourceProvider>
        <SavesPanel me={here} />
      </VaultClientProvider>
    </PlatformProvider>,
  );
}
void start();
