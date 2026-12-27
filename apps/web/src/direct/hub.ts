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

/** Is this address the hub's answer to a sign-in begun in this tab? */
export const comesBack = () => { const q = new URLSearchParams(location.search), begun = get<Attempt>(sessionStorage, ATTEMPT); return (q.has("code") || q.has("error")) && !!begun && q.get("state") === begun.state; };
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

interface Heard { ok: boolean; status: number; said: { access_token?: string; refresh_token?: string; expires_in: number; error?: string } | null }
/** The hub's answer to one question for a key. Nothing is written yet. */
async function hear(who: Pick<Session, "hub" | "clientId">, grant: Record<string, string>, signal: AbortSignal): Promise<Heard> {
  const r = await fetch(`${who.hub}/oauth/token`, { method: "POST", signal, body: new URLSearchParams({ client_id: who.clientId, ...grant }) });
  return { ok: r.ok, status: r.status, said: (await r.json().catch(() => null)) as Heard["said"] };
}
/** What an answer comes to: the key in it is this person's, or their access is over, or it says nothing yet. */
async function take(who: Pick<Session, "hub" | "vault" | "clientId"> & { user?: string }, grant: Record<string, string>, signal: AbortSignal, heard?: Heard): Promise<Session> {
  const r = heard ?? (await hear(who, grant, signal)), said = r.said;
  /** Given up, and the lock may be another's by now? Nothing of this answer is written. A sign-in's key is then nobody's: ended. */
  const inTurn = () => { if (!signal.aborted) return; if (!renewing && said?.refresh_token) void revoke(who, said.refresh_token); throw new VaultRequestError(LATE, NO_KEY); };
  // Connected again, or signed out, in another tab while the hub was thinking: this answer is about a
  // grant nobody holds any more, and touches nothing.
  const now = session(), renewing = grant.grant_type === "refresh_token";
  if (renewing && now?.refresh !== grant.refresh_token) {
    if (said?.refresh_token && now?.clientId !== who.clientId) void revoke(who, said.refresh_token); // a key nobody holds is no key left open
    const same = now && now.hub === who.hub && now.vault === who.vault && now.user === who.user; // nobody is handed another person's key
    if (same && good(now)) return now;
    throw new VaultRequestError(same ? 503 : 401, same ? "The key changed meanwhile." : "Signed out.");
  }
  inTurn();
  if (!r.ok || !said?.access_token) {
    const over = !r.ok && OVER.includes(said?.error ?? "");
    if (over && renewing) { void clearReadCache(); localStorage.setItem(SESSION, JSON.stringify({ ...now, ended: true })); window.dispatchEvent(new Event("storage")); }
    throw new VaultRequestError(over ? 401 : 503, r.ok ? CUT : `The hub did not give a key (${said?.error ?? r.status}).`);
  }
  const claims = claimsOf(said.access_token);
  const next: Session = { hub: who.hub, vault: who.vault, clientId: who.clientId, access: said.access_token, refresh: said.refresh_token ?? grant.refresh_token!, expires: Date.now() + said.expires_in * 1000, user: claims.sub };
  const before = scope();
  if (!renewing) await clearReadCache(); // access given anew: nothing kept under what was given before is shown again
  inTurn();
  localStorage.setItem(SESSION, JSON.stringify(next));
  if (renewing && scope() !== before) { void clearReadCache(); window.dispatchEvent(new Event("storage")); } // renewed with other access than this page was read with: say so
  remember(next);
  localStorage.setItem(LAST, JSON.stringify({ hub: next.hub, vault: next.vault }));
  return next;
}

/** Renewed inside one turn of the lock, a minute at most. A refresh token works once, but a hub takes the one just used again
 *  within half a minute (and only that once): lost, or silent for ten seconds, it is asked a second time. The first may still answer.
 *  With two answers the second counts: giving it, the hub ended the first one's token. So the first is held longer than the second was asked after it. Whichever is not needed is broken off, for
 *  the same token reaching the hub later would end the access. */
const renew = (s: Session): Promise<Session> => inTime(async (signal) => {
  const grant = { grant_type: "refresh_token", refresh_token: s.refresh }, begun = Date.now(), wait = (ms: number) => new Promise<null>((go) => setTimeout(go, ms, null));
  const ask = () => { const off = new AbortController(); signal.addEventListener("abort", () => off.abort()); const all = hear(s, grant, off.signal); return { off, all, some: all.catch(() => null) }; }; // (AbortSignal.any: Safari only since 17.4)
  const key = (h: Heard | null) => !!h?.said?.access_token, settles = (h: Heard | null): h is Heard => key(h) || OVER.includes(h?.said?.error ?? "");
  const when = (q: Promise<Heard | null>) => new Promise<Heard>((go) => void q.then((h) => { if (settles(h)) go(h); }));
  const first = ask(), one = await Promise.race([first.some, wait(10_000)]);
  // A key or a refusal: that is it. (A 5xx or an answer with no key: the hub may have used the token all the same.)
  if (one && (key(one) || (!one.ok && one.status < 500))) return take(s, grant, signal, one);
  // Not asked again: a token this device no longer holds, or too late for the hub (a phone that slept): that would end the access.
  if (session()?.refresh !== s.refresh || Date.now() - begun > 15_000) return take(s, grant, signal, await first.all);
  const second = ask(), both = Promise.all([first.some, second.some]);
  const two = await Promise.race([when(second.some), when(first.some).then(() => wait(Math.min(12_000, 55_000 - (Date.now() - begun)))), both.then(([, b]) => b)]);
  if (settles(two)) { first.off.abort(); return take(s, grant, signal, two); }
  const late = await Promise.race([first.some, wait(0)]);
  if (settles(late)) { second.off.abort(); return take(s, grant, signal, late); }
  return take(s, grant, signal, await second.all);
}, undefined, NO_KEY);
/** A key good for the next half minute. One tab renews at a time. Nobody holds the lock, or waits for it, longer than a minute, and what comes after that is not written. */
export async function key(refused?: string): Promise<string> {
  const now = session();
  if (now?.ended) throw new VaultRequestError(401, "Your access ended."); // until connected again; the old key may still open the vault for some minutes
  if (good(now, refused)) return now!.access;
  return navigator.locks.request("prism-direct:key", { signal: AbortSignal.timeout(60_000) }, async () => {
    const s = session();
    if (!s || s.ended) throw new VaultRequestError(401, s ? "Your access ended." : "Signed out.");
    return good(s, refused) ? s.access : (await renew(s)).access;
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
/** At the end of a refusal whose words did not all come. */
export const BROKE_OFF = " (broke off)";
const NO_KEY = "The hub did not answer.", CUT = "The hub's answer held no key.";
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
  const parts = r.body && partsOf(r), reading = async () => { if (parts) for (let part = await parts.next(); !part.done; part = await parts.next()) text += words.decode(part.value, { stream: true }); text += words.decode(); return true; };
  // The status decides, not the words: a refusal stands whether they come or not. Why a write was refused is waited for a moment.
  let whole = true;
  if (r.ok) await reading();
  else if ([401, 403, 404, 410].includes(r.status)) parts?.stop();
  else { whole = await Promise.race([reading().catch(() => false), new Promise<boolean>((go) => setTimeout(go, 5_000, false))]); if (!whole) parts?.stop(); }
  // Read for somebody who is gone, or with access that ended meanwhile: nobody's any more, on screen or on the device.
  if (method === "GET" && (scope() !== who || session()?.ended)) throw new VaultRequestError(401, "Your access ended.");
  if (!whole && r.status >= 500) throw new VaultRequestError(LATE, "The vault's answer broke off."); // it fell over while it spoke: no answer, and no refusal
  if (!r.ok) throw new VaultRequestError(r.status, `${method} ${path.split("?")[0]}: ${r.status} ${text.slice(0, 300)}${whole ? "" : BROKE_OFF}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
