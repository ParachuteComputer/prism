/**
 * Who wrote a version, in words. The vault stamps a write with the person it was for (`actor`) and the key
 * that made it (`via`); `GET /api/writers` names keys, not people. So the account id decides: my own hand, on this device, is
 * "You"; a program is its name with "(app)" behind it ("Another app" when it has none), and "for someone else" when the account
 * is another one, for it says of itself what it likes, also "Prism". A raw id is never shown, and where
 * the vault says nothing (it doesn't, to a caller held to some types) nothing is claimed.
 */
import type { PageActivity } from "@prism/core/shell";
import { ownKey, scope, session, vault } from "./hub";

type WriterInfo = PageActivity["lastEditor"];
export interface Stamp { actor?: unknown; via?: unknown; via_kind?: unknown }
interface Named { via: string; name: string | null; kind: string | null }
export type Names = Map<string, Named>;

/** An account at a hub. Other stamps are no person's: "operator", or a key's own label for whom it writes (`shop:42`). */
const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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

/** A name the app chose for itself, marked as one: it may call itself "You". Signs that can't be seen, or turn the line round, go. */
const named = (n: Named | undefined, kind: "agent" | "app") => {
  const name = [...(n?.name ?? "").replace(/\s+/g, " ").replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u034f\u115f\u1160\u2800\u3164\uffa0]/gu, "").replace(/ +/g, " ").trim()];
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name.slice(0, 60).join("")) ? `${name.slice(0, 60).join("")}${name.length > 60 ? "…" : ""} (${kind})` : "Another app";
};

export function writer(stamp: Stamp | undefined, names: Names): WriterInfo {
  const actor = typeof stamp?.actor === "string" ? stamp.actor : "", via = typeof stamp?.via === "string" ? stamp.via : "";
  if (!actor && !via) return NOBODY;
  const me = session()?.user, key = names.get(via), mine = !!actor && actor === me, another = !!me && !mine && ACCOUNT.test(actor);
  // By hand, in this app, on this device. No name says so: any app can call itself Prism, or You, at the hub.
  if (mine && via.startsWith("key:") && ownKey(via.slice(4))) return { kind: "person", name: null, self: true };
  if (via.startsWith("key:")) { const agent = (key?.kind ?? stamp?.via_kind) === "agent"; return { kind: agent ? "agent" : "person", name: `${named(key, agent ? "agent" : "app")}${another ? ", for someone else" : ""}`, self: false }; }
  return { kind: "person", name: mine || !actor ? "Another app" : "Someone else", self: false };
}
