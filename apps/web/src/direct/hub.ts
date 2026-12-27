/**
 * Sign-in at a Parachute hub, as yourself: OAuth authorization code + PKCE, with this app
 * registering itself. The key belongs to the person, reaches one vault, lasts 15 minutes and
 * is renewed; the hub can end it. There is no Prism Server and no shared key.
 */
import { VaultRequestError } from "@prism/core/shell";
import { clearReadCache } from "../offline/readCache";

interface Session { hub: string; vault: string; clientId: string; access: string; refresh: string; expires: number; user: string; ended?: boolean }
interface Attempt { hub: string; vault: string; clientId: string; verifier: string; state: string; hash: string }

const SESSION = "prism-direct:session", MINE = "prism-direct:keys", ATTEMPT = "prism-direct:sign-in", LAST = "prism-direct:last";
const get = <T,>(store: Storage, key: string): T | null => { try { return JSON.parse(store.getItem(key) ?? "null") as T | null; } catch { return null; } };
export const session = () => get<Session>(localStorage, SESSION);
/** Where this device connected last: filled in for the next time. */
export const lastPlace = () => get<{ hub: string; vault: string }>(localStorage, LAST);
/** The names this app had at hubs, on this device: each sign-in makes a new one. No secret, and no other app can take one. */
export const ownKey = (clientId: string) => { const s = session(); return !!s && (clientId === s.clientId || (get<string[]>(localStorage, MINE) ?? []).includes(`${s.hub} ${clientId}`)); };
export function remember(s: Session): void {
  const all = get<string[]>(localStorage, MINE) ?? [], it = `${s.hub} ${s.clientId}`;
  try { if (!all.includes(it)) localStorage.setItem(MINE, JSON.stringify([...all, it].slice(-100))); } catch { /* full: older versions then name the app */ }
}
/** The hub as a person reads it: its name, without the scheme. */
export const hubName = (hub: string) => { try { return new URL(hub).host; } catch { return hub; } };

interface Claims { sub: string; scope?: string; permissions?: Record<string, unknown> }
const claimsOf = (access: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(access.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))) as Claims;
/** What marks a scope as held to less than the whole vault: `~["read"]`, encoded. */
export const NARROWER = "~%5B";
let known = { of: "", grant: "" };
/** What this key opens, when that is less than reading and writing the whole vault: only some types, or no writing. */
function grantOf(s: Session): string {
  const of = `${s.vault} ${s.access}`;
  if (known.of === of) return known.grant;
  let less: unknown[] = ["?"]; // a key that can't be read is never taken for a whole one
  try {
    const { scope: may = "", permissions } = claimsOf(s.access), verbs = may.split(" ").filter((v) => v.startsWith(`vault:${s.vault}:`)).map((v) => v.slice(v.lastIndexOf(":") + 1)).sort();
    const held = permissions && Object.keys(permissions).length ? [permissions] : [];
    less = held.length || !verbs.some((v) => v === "write" || v === "admin") ? [...verbs, ...held] : [];
    if (!verbs.length) less = ["?", ...held];
  } catch { /* stays "?" */ }
  known = { of, grant: less.length ? `~${encodeURIComponent(JSON.stringify(less))}` : "" };
  return known.grant;
}
/** Who, where and with what access, as one string: drafts and caches of two people never mix, and what was
 *  read with wider access is not there for the same person with less. */
export const scope = () => { const s = session(); return s ? `direct:${s.hub}:${s.vault}:${s.user}${grantOf(s)}` : ""; };
/** The person at a vault, whatever their access. */
export const personOf = (of: string) => { const i = of.lastIndexOf(NARROWER); return i < 0 ? of : of.slice(0, i); };
/** A tab belongs to whom it started with: all it holds in memory (lists, pages, pictures) is theirs. Once another tab connects as
 *  somebody else or to another vault, or the access changes, it reads and changes nothing more until it is loaded again. */
let own: string | undefined;
export const belongs = () => { own = scope(); };
export const moved = () => !!own && !!scope() && scope() !== own;
/** What a tab's own words are filed under, whoever is connected now. */
export const whose = () => own ?? scope();
export function stay(): void { if (moved()) throw new TypeError("This tab began with another sign-in. Reload it."); } // like no network: what is on screen stays
/** May this key read every page of the vault (writing or not)? A key held to some types may not. */
export const readsAll = () => { const s = session(), less = s ? grantOf(s) : ""; return !!s && (!less || (JSON.parse(decodeURIComponent(less.slice(1))) as unknown[]).every((v) => v === "read" || v === "write" || v === "admin")); };
/** A scope as a person reads it: "garden at hub.example". The vault's name stands in it as written. */
export const placeOf = (of: string) => { const m = /^direct:(https?:\/\/(?:\[[^\]]+\]|[^/:]+)(?::\d+)?):(.+):[^:]*$/.exec(of); return m ? `${m[2]!} at ${hubName(m[1]!)}` : "another vault"; };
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
  await inTime((signal) => take(attempt, { grant_type: "authorization_code", code: query.get("code")!, redirect_uri: redirect(), code_verifier: attempt.verifier }, signal), undefined, NO_KEY);
}

/** The hub's own words for "this grant is over" (RFC 6749 §5.2). Any other refusal, a proxy's page or a
 *  busy hub says nothing about it: the key is asked for again later. */
const OVER = ["invalid_grant", "invalid_client", "unauthorized_client"];
const good = (s: Session | null, refused?: string) => s && s.access !== refused && s.expires - 30_000 > Date.now();

const revoke = (who: Pick<Session, "hub" | "clientId">, token: string) => fetch(`${who.hub}/oauth/revoke`, { method: "POST", body: new URLSearchParams({ client_id: who.clientId, token }), signal: AbortSignal.timeout(5_000), keepalive: true }).then(() => undefined, () => undefined);

async function take(who: Pick<Session, "hub" | "vault" | "clientId"> & { user?: string }, grant: Record<string, string>, signal: AbortSignal): Promise<Session> {
  const r = await fetch(`${who.hub}/oauth/token`, { method: "POST", signal, body: new URLSearchParams({ client_id: who.clientId, ...grant }) });
  const said = (await r.json().catch(() => null)) as { access_token?: string; refresh_token?: string; expires_in: number; error?: string } | null;
  // Connected again, or signed out, in another tab while the hub was thinking: this answer is about a
  // grant nobody holds any more, and touches nothing.
  const now = session(), renewing = grant.grant_type === "refresh_token";
  if (renewing && now?.refresh !== grant.refresh_token) {
    if (said?.refresh_token && now?.clientId !== who.clientId) void revoke(who, said.refresh_token); // a key nobody holds is no key left open
    const same = now && now.hub === who.hub && now.vault === who.vault && now.user === who.user; // nobody is handed another person's key
    if (same && good(now)) return now;
    throw new VaultRequestError(same ? 503 : 401, same ? "The key changed meanwhile." : "Signed out.");
  }
  if (!r.ok || !said?.access_token) {
    const over = !r.ok && OVER.includes(said?.error ?? "");
    if (over && renewing) { void clearReadCache(); localStorage.setItem(SESSION, JSON.stringify({ ...now, ended: true })); window.dispatchEvent(new Event("storage")); }
    throw new VaultRequestError(over ? 401 : 503, `The hub did not give a key (${said?.error ?? r.status}).`);
  }
  const claims = claimsOf(said.access_token);
  const next: Session = { hub: who.hub, vault: who.vault, clientId: who.clientId, access: said.access_token, refresh: said.refresh_token ?? grant.refresh_token!, expires: Date.now() + said.expires_in * 1000, user: claims.sub };
  const before = scope();
  if (!renewing) await clearReadCache(); // access given anew: nothing kept under what was given before is shown again
  localStorage.setItem(SESSION, JSON.stringify(next));
  if (renewing && scope() !== before) { void clearReadCache(); window.dispatchEvent(new Event("storage")); } // renewed with other access than this page was read with: say so
  remember(next);
  localStorage.setItem(LAST, JSON.stringify({ hub: next.hub, vault: next.vault }));
  return next;
}

/** A key good for the next half minute. One tab renews at a time: a refresh token works once. Nobody holds the lock, or waits for it, longer than a minute. */
export async function key(refused?: string): Promise<string> {
  const now = session();
  if (now?.ended) throw new VaultRequestError(401, "Your access ended."); // until connected again; the old key may still open the vault for some minutes
  if (good(now, refused)) return now!.access;
  return navigator.locks.request("prism-direct:key", { signal: AbortSignal.timeout(60_000) }, async () => {
    const s = session();
    if (!s || s.ended) throw new VaultRequestError(401, s ? "Your access ended." : "Signed out.");
    // Given up after a minute, not broken off: a new key that comes later is still taken, for the old one works no more. (Broken off
    // after four: one renewal a minute, and a browser keeps six connections to a hub.)
    return good(s, refused) ? s.access : (await inTime(() => take(s, { grant_type: "refresh_token", refresh_token: s.refresh }, AbortSignal.timeout(240_000)), undefined, NO_KEY)).access;
  }).catch((e) => { throw e instanceof DOMException && e.name === "TimeoutError" ? new VaultRequestError(LATE, NO_KEY) : e; });
}

export async function signOut(): Promise<void> {
  // Not after a renewal the hub may never answer: `take` finds the session gone and puts nothing back.
  const s = session();
  localStorage.removeItem(SESSION);
  await clearReadCache(); // what the app remembers of this vault here: pages, searches, open folders, the calendar. Before the hub, which may not answer
  // A renewal under way may still end within a moment, and its key be ended with this one.
  await navigator.locks.request("prism-direct:key", { signal: AbortSignal.timeout(5_000) }, async () => undefined).catch(() => undefined);
  if (s) await revoke(s, s.refresh);
  location.assign(location.pathname);
}

/** No answer in time: the request may have been done, or not. */
export const LATE = 504;
const NO_KEY = "The hub did not answer.";
/** The one time limit of every request to the vault or for a key, on its beginning and on each part of its answer: a minute
 *  without a word (longer for much to send on a slow line) is no answer, and nothing waits behind it for good. A race, not
 *  only the signal: a request to the vault may be waiting for its key. */
async function inTime<T>(work: (signal: AbortSignal) => Promise<T>, body?: BodyInit, late = "The vault did not answer."): Promise<T> {
  const over = new AbortController(), size = typeof body === "string" ? body.length : body instanceof FormData ? [...body.values()].reduce((n, v) => n + (typeof v === "string" ? v.length : v.size), 0) : 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<never>((_, no) => { timer = setTimeout(() => { no(new VaultRequestError(LATE, late)); over.abort(); }, 60_000 + size / 10); });
  try { return await Promise.race([work(over.signal), silence]); } finally { clearTimeout(timer); }
}
/** An answer's parts, each in time. */
function partsOf(r: Response) {
  const from = r.body!.getReader(), stop = () => void from.cancel().catch(() => undefined);
  return { stop, next: () => inTime(() => from.read()).catch((e) => { stop(); throw e; }) };
}

interface Init { method?: string; headers?: Record<string, string>; body?: BodyInit }
/** As the signed-in person. No answer at all rejects with fetch's own TypeError. */
const request = (path: string, init: Init): Promise<Response> => inTime(async (signal) => {
  stay();
  const who = scope(); // a call begun by one person never goes out with another's key
  const mine = (token: string) => { if (scope() !== who) throw new VaultRequestError(401, "Signed out."); return token; };
  const send = (token: string) => fetch(`${vaultUrl()}/api${path}`, { ...init, signal, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  const token = mine(await key());
  const r = await send(token);
  return r.status === 401 ? send(mine(await key(token))) : r;
}, init.body);
/** One request whose answer is read elsewhere (a file). */
export async function ask(path: string, init: Init = {}): Promise<Response> {
  const r = await request(path, init);
  if (!r.body) return r;
  const { next, stop } = partsOf(r);
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ pull: async (to) => { const { done, value } = await next(); if (done) to.close(); else to.enqueue(value); }, cancel: stop });
  return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
}
/** One call to the vault's record API: JSON in, JSON out, a refusal as an error that carries its status and words. */
export async function vault<T>(method: string, path: string, json?: unknown): Promise<T> {
  const who = scope(), form = json instanceof FormData, body = json === undefined || form ? json : JSON.stringify(json);
  const r = await request(path, { method, body, headers: form || body === undefined ? {} : { "content-type": "application/json" } }), words = new TextDecoder();
  let text = "";
  if (r.body) { const { next } = partsOf(r); for (let part = await next(); !part.done; part = await next()) text += words.decode(part.value, { stream: true }); }
  text += words.decode();
  // Read for somebody who is gone, or with access that ended meanwhile: nobody's any more, on screen or on the device.
  if (method === "GET" && (scope() !== who || session()?.ended)) throw new VaultRequestError(401, "Your access ended.");
  if (!r.ok) throw new VaultRequestError(r.status, `${method} ${path.split("?")[0]}: ${r.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
