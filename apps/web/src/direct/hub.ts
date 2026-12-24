/**
 * Sign-in at a Parachute hub, as yourself: OAuth authorization code + PKCE, with this app
 * registering itself. The key belongs to the person, reaches one vault, lasts 15 minutes and
 * is renewed; the hub can end it. There is no Prism Server and no shared key.
 */
import { VaultRequestError } from "@prism/core/shell";
import { clearReadCache } from "../offline/readCache";

interface Session { hub: string; vault: string; clientId: string; access: string; refresh: string; expires: number; user: string; ended?: boolean }
interface Attempt { hub: string; vault: string; clientId: string; verifier: string; state: string; hash: string }

const SESSION = "prism-direct:session", ATTEMPT = "prism-direct:sign-in", LAST = "prism-direct:last";
const get = <T,>(store: Storage, key: string): T | null => { try { return JSON.parse(store.getItem(key) ?? "null") as T | null; } catch { return null; } };
export const session = () => get<Session>(localStorage, SESSION);
/** Where this device connected last: filled in for the next time. */
export const lastPlace = () => get<{ hub: string; vault: string }>(localStorage, LAST);
/** The hub as a person reads it: its name, without the scheme. */
export const hubName = (hub: string) => { try { return new URL(hub).host; } catch { return hub; } };
/** Who and where, as one string: drafts and caches of two people never mix. */
export const scope = () => { const s = session(); return s ? `direct:${s.hub}:${s.vault}:${s.user}` : ""; };
export const vaultUrl = () => { const s = session(); if (!s) throw new VaultRequestError(401, "Signed out."); return `${s.hub}/vault/${encodeURIComponent(s.vault)}`; };

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const redirect = () => location.origin + location.pathname;

export async function signIn(hubAddress: string, vault: string): Promise<void> {
  const hub = new URL(hubAddress).origin;
  const made = await fetch(`${hub}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Prism", redirect_uris: [redirect()], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  });
  if (!made.ok) throw new Error(`The hub refused to register Prism (${made.status}).`);
  const attempt: Attempt = { hub, vault, clientId: ((await made.json()) as { client_id: string }).client_id, verifier: random(), state: random(), hash: location.hash };
  sessionStorage.setItem(ATTEMPT, JSON.stringify(attempt));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(attempt.verifier))));
  location.assign(`${hub}/oauth/authorize?${new URLSearchParams({ client_id: attempt.clientId, redirect_uri: redirect(), response_type: "code", scope: `vault:${vault}:read vault:${vault}:write`, code_challenge: challenge, code_challenge_method: "S256", state: attempt.state })}`);
}

/** Back from the hub with a code? Trade it for this person's key. */
export async function finishSignIn(): Promise<void> {
  const query = new URLSearchParams(location.search);
  if (!query.has("code") && !query.has("error")) return;
  const attempt = get<Attempt>(sessionStorage, ATTEMPT);
  sessionStorage.removeItem(ATTEMPT);
  history.replaceState(null, "", location.pathname + (attempt?.hash ?? "")); // back to the page that was open
  if (query.has("error")) throw new Error(query.get("error_description") ?? "The hub did not let you in.");
  if (!attempt || query.get("state") !== attempt.state) throw new Error("That sign-in was not started here. Try again.");
  await take(attempt, { grant_type: "authorization_code", code: query.get("code")!, redirect_uri: redirect(), code_verifier: attempt.verifier });
}

async function take(who: Pick<Session, "hub" | "vault" | "clientId">, grant: Record<string, string>): Promise<Session> {
  const r = await fetch(`${who.hub}/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id: who.clientId, ...grant }) });
  if (!r.ok) {
    const s = session(), later = r.status >= 500 || r.status === 408 || r.status === 429; // busy is not a refusal: the key is still good
    if (grant.grant_type === "refresh_token" && !later && s) { localStorage.setItem(SESSION, JSON.stringify({ ...s, ended: true })); window.dispatchEvent(new Event("storage")); }
    throw new VaultRequestError(later ? r.status : 401, "The hub did not give a key.");
  }
  const t = (await r.json()) as { access_token: string; refresh_token: string; expires_in: number };
  const claims = JSON.parse(atob(t.access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string };
  const next: Session = { hub: who.hub, vault: who.vault, clientId: who.clientId, access: t.access_token, refresh: t.refresh_token, expires: Date.now() + t.expires_in * 1000, user: claims.sub };
  localStorage.setItem(SESSION, JSON.stringify(next));
  localStorage.setItem(LAST, JSON.stringify({ hub: next.hub, vault: next.vault }));
  return next;
}

/** A key good for the next half minute. One tab renews at a time: a refresh token works once. */
export async function key(refused?: string): Promise<string> {
  const good = (s: Session | null) => s && s.access !== refused && s.expires - 30_000 > Date.now();
  const now = session();
  if (good(now)) return now!.access;
  return navigator.locks.request("prism-direct:key", async () => {
    const s = session();
    if (!s) throw new VaultRequestError(401, "Signed out.");
    return good(s) ? s.access : (await take(s, { grant_type: "refresh_token", refresh_token: s.refresh })).access;
  });
}

export async function signOut(): Promise<void> {
  // Under the renewal lock: a key being renewed right now must not put the session back.
  const s = await navigator.locks.request("prism-direct:key", async () => { const was = session(); localStorage.removeItem(SESSION); return was; });
  if (s) await fetch(`${s.hub}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ client_id: s.clientId, token: s.refresh }) }).catch(() => undefined);
  await clearReadCache(); // what the app remembers of this vault here: searches, open folders, the calendar
  location.assign(location.pathname);
}

/** One request to the vault, as the signed-in person. No answer at all rejects with fetch's own TypeError. */
export async function ask(path: string, init: { method?: string; headers?: Record<string, string>; body?: BodyInit } = {}): Promise<Response> {
  const who = scope(); // a call begun by one person never goes out with another's key
  const mine = (token: string) => { if (scope() !== who) throw new VaultRequestError(401, "Signed out."); return token; };
  const send = (token: string) => fetch(`${vaultUrl()}/api${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  const token = mine(await key());
  const r = await send(token);
  return r.status === 401 ? send(mine(await key(token))) : r;
}

/** One call to the vault's record API: JSON in, JSON out, a refusal as an error that carries its status and words. */
export async function vault<T>(method: string, path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const r = await ask(path, { method, ...(body === undefined ? {} : form ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const text = await r.text();
  if (!r.ok) throw new VaultRequestError(r.status, `${method} ${path.split("?")[0]}: ${r.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
