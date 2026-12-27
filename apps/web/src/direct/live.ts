/** The vault's own live socket as Prism's invalidation channel: "this page changed" → the open views read it again. */
import type { InvalidationSource } from "@prism/core/shell";
import { key, moved, scope, session, vaultUrl } from "./hub";

type Handlers = Parameters<InvalidationSource["open"]>[0];
let current: Handlers | null = null;
/** This device changed a page itself (a waiting save went out, a question was answered). */
export const noteChanged = (id: string) => current?.onEvent({ type: "note", id, op: "upsert" });

export const liveSource = (onOpen: () => void): InvalidationSource => ({
  open(h) {
    current = h;
    let socket: WebSocket | null = null, timer: ReturnType<typeof setTimeout> | undefined, tries = 0, closed = false, parked = false;
    const rows = new Map<string, string>();
    const connect = async () => {
      clearTimeout(timer);
      if (closed || socket) return;
      parked = !session() || moved(); if (parked) return; // signed out, or somebody else connected in another tab: nothing to listen as
      const who = scope(); // the key goes only to the hub it belongs to
      const ws = socket = new WebSocket(`${vaultUrl().replace(/^http/, "ws")}/api/subscribe?snapshot=none&include_body=false`);
      ws.onopen = () => void key().then((token) => (scope() === who ? ws.send(JSON.stringify({ type: "auth", token })) : ws.close()), () => ws.close());
      ws.onmessage = (e) => {
        if (moved()) return ws.close();
        const m = JSON.parse(String(e.data)) as { type: string; done?: boolean; id?: string; note?: { id: string; path?: string; tags?: string[]; metadata?: Record<string, unknown> } };
        if (m.type === "snapshot" && m.done) { tries = 0; h.onOpen(); onOpen(); }
        else if (m.type === "remove" && m.id) { rows.delete(m.id); h.onEvent({ type: "note", id: m.id, op: "remove", tree: true }); }
        else if (m.type === "upsert" && m.note) {
          const { id, path, tags, metadata } = m.note;
          const row = JSON.stringify([path, tags, metadata?.icon, metadata?.title, metadata?.type, metadata?.prism_order]);
          h.onEvent({ type: "note", id, op: "upsert", tree: rows.get(id) !== row, tags: tags ?? [], paths: path ? [path] : [] });
          rows.set(id, row);
        }
      };
      ws.onclose = () => {
        if (socket === ws) socket = null;
        if (closed) return;
        h.onDown();
        timer = setTimeout(() => void connect(), Math.min(30_000, 500 * 2 ** tries++));
      };
    };
    const now = () => { tries = 0; void connect(); };
    const back = () => { if (parked) now(); }; // connected as this tab's own person again, in another tab
    window.addEventListener("online", now); window.addEventListener("storage", back);
    void connect();
    return () => { closed = true; clearTimeout(timer); window.removeEventListener("online", now); window.removeEventListener("storage", back); socket?.close(); if (current === h) current = null; };
  },
});
