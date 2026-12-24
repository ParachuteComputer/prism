import type { Note } from "@prism/core/shell";

/** A record as `/api/records` answers it. */
export interface Rec { id: string; body?: string; path?: string | null; fields?: Record<string, unknown>; createdAt: string; updatedAt?: string; tags?: string[]; types?: string[] }
export const toNote = (r: Rec): Note => ({
  id: r.id, content: r.body ?? "", path: r.path ?? null, metadata: r.fields ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt ?? r.createdAt, tags: [...(r.types ?? []), ...(r.tags ?? [])],
});
