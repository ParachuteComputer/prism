/** Prism's web app straight on Parachute: no Prism Server, no live-editing layer. A spike. */
import { useState } from "react";
import ReactDOM from "react-dom/client";
import { App, InvalidationSourceProvider, PlatformProvider, VaultClientProvider, initializeSettings, setServerFetch, useAgentChatStore, type InitialTab } from "@prism/core/shell";
import { directVaultClient } from "./DirectVaultClient";
import { finishSignIn, scope, session, signIn } from "./hub";
import { liveSource } from "./live";
import { flush } from "./saves";
import { SavesPanel } from "./SavesPanel";
import "./direct.css";

// What shared UI still asks a Prism Server for gets "not here", and is listed for the spike's report.
const asked: string[] = [];
Object.assign(window, { prismServerAsked: asked, prismClient: directVaultClient });
setServerFetch(async (input, init) => { asked.push(`${init?.method ?? "GET"} ${input.split("?")[0]}`); return new Response('{"error":"no Prism Server"}', { status: 404 }); });

function SignIn({ problem }: { problem?: string }) {
  const [said, setSaid] = useState(problem);
  const asks = new URLSearchParams(location.search);
  return (
    <form className="direct-sign-in" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); signIn(String(f.get("hub")), String(f.get("vault"))).catch((x: Error) => setSaid(x.message)); }}>
      <h1>Prism</h1>
      <label>Your Parachute hub<input name="hub" type="url" required defaultValue={asks.get("hub") ?? ""} /></label>
      <label>Vault<input name="vault" required defaultValue={asks.get("vault") ?? "default"} /></label>
      <button>Sign in with Parachute</button>
      {said && <p role="alert">{said}</p>}
    </form>
  );
}

async function start() {
  const root = ReactDOM.createRoot(document.getElementById("root")!);
  let problem: string | undefined;
  await finishSignIn().catch((e: Error) => { problem = e.message; });
  const me = session();
  if (!me) { root.render(<SignIn problem={problem} />); return; }
  initializeSettings();
  useAgentChatStore.getState().bindScope(scope());
  const page = new URLSearchParams(location.hash.slice(1)).get("page");
  const initialTab: InitialTab | undefined = page ? { id: page, title: "Page", type: "document" } : undefined;
  window.addEventListener("online", () => void flush());
  const live = liveSource(() => void flush());
  root.render(
    <PlatformProvider value="web">
      <VaultClientProvider client={directVaultClient}>
        <InvalidationSourceProvider source={live}>
          <App skipOnboarding initialTab={initialTab} />
        </InvalidationSourceProvider>
        <SavesPanel vault={me.vault} />
      </VaultClientProvider>
    </PlatformProvider>,
  );
}
void start();
