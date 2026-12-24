/** Stands in for `@tauri-apps/api/core` in the direct build: page text and paths, nothing from a server. */
import type { UpdateNoteParams } from "@prism/core/shell";
import { directVaultClient as client } from "./DirectVaultClient";

/** One reader and writer for page text, the editor's own (loaded with it, not at the start). */
const pages = () => import("@prism/core/page-markdown");
const EMPTY: Record<string, unknown> = { get_service_status: [], github_sync_status: [], notion_db_sync_status: [], notion_db_list: [], ollama_list_models: [], agent_get_dispatches: [], agent_get_skills: [], ollama_status: false, get_skill_models: {}, get_full_config: {}, check_services: { parachute: true, matrix: false }, resolve_all_wikilinks: [] };

export async function invoke<T = unknown>(cmd: string, a: Record<string, unknown> = {}): Promise<T> {
  const answer = async (): Promise<unknown> => {
    if (cmd === "markdown_to_html") return (await pages()).showPage(String(a.markdown ?? ""));
    if (cmd === "html_to_markdown") return (await pages()).writePage(String(a.html ?? ""), "").trimEnd();
    if (cmd === "vault_get_paths") return (await client.listTree()).flatMap((n) => n.path ?? []);
    if (cmd === "vault_update_note") return client.updateNote(String(a.id), a as UpdateNoteParams);
    if (cmd in EMPTY) return EMPTY[cmd];
    throw new Error(`"${cmd}" needs a Prism Server.`);
  };
  return (await answer()) as T;
}
