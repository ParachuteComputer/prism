/**
 * Who wrote a version, in words. The vault stamps a write with the person it was for (`actor`) and the key
 * that made it (`via`); `GET /api/writers` names keys, not people. So: my own hand, on this device, is "You", a program is its
 * name ("Another app" when it has none), any other person is "Someone else". A raw id is never shown, and where
 * the vault says nothing (it doesn't, to a caller held to some types) nothing is claimed.
 */
import type { PageActivity } from "@prism/core/shell";
import { ownKey, scope, session, vault } from "./hub";

type WriterInfo = PageActivity["lastEditor"];
export interface Stamp { actor?: unknown; via?: unknown; via_kind?: unknown }
interface Named { via: string; name: string | null; kind: string | null }
export type Names = Map<string, Named>;

/** What this app calls itself at every hub (hub.ts `signIn`): a page saved in Prism, on whatever device. */
export const APP = "Prism";
const NOBODY: WriterInfo = { kind: "unknown", name: null, self: false };

let last: { at: string; when: number; names: Promise<Names> } | undefined;
/** Asked again after a minute, or when a key turns up that the last answer didn't have. */
export function writers(vias: unknown[] = []): Promise<Names> {
  const at = scope(), ask = () => {
    const names = vault<{ writers: Named[] }>("GET", "/writers").then((r) => new Map(r.writers.map((w) => [w.via, w])), () => new Map() as Names);
    last = { at, when: Date.now(), names };
    return names;
  };
  if (last?.at !== at || Date.now() - last.when > 60_000) return ask();
  const { when, names } = last;
  return names.then((n) => (Date.now() - when > 5_000 && vias.some((v) => typeof v === "string" && v.startsWith("key:") && !n.has(v)) ? ask() : n));
}

export function writer(stamp: Stamp | undefined, names: Names): WriterInfo {
  const actor = typeof stamp?.actor === "string" ? stamp.actor : "", via = typeof stamp?.via === "string" ? stamp.via : "";
  if (!actor && !via) return NOBODY;
  const me = session(), named = names.get(via), client = via.startsWith("key:") ? via.slice(4) : "", mine = !!actor && actor === me?.user;
  // By hand, in this app, on this device. Any app can call itself Prism at the hub, so the name proves nothing: elsewhere it is an app's name like any other.
  if (client && (client === me?.clientId || (mine && ownKey(client)))) return { kind: "person", name: mine || !actor ? null : "Someone else", self: mine || !actor };
  if (named?.name === APP && actor && !mine) return { kind: "person", name: "Someone else", self: false };
  if (via.startsWith("key:")) return { kind: (named?.kind ?? stamp?.via_kind) === "agent" ? "agent" : "person", name: named?.name ?? "Another app", self: false };
  return { kind: "person", name: mine || !actor ? "Another app" : "Someone else", self: false };
}
