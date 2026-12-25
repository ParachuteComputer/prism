/** Stands in for `@tauri-apps/api/core` in the direct build: page text and paths, nothing from a server. */
import { marked } from "marked";
import TurndownService from "turndown";
import { addTaskListRule } from "@prism/core/task-lists";
import type { UpdateNoteParams } from "@prism/core/shell";
import { directVaultClient as client } from "./DirectVaultClient";

const turndown = addTaskListRule(new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" }));
const EMPTY: Record<string, unknown> = { get_service_status: [], github_sync_status: [], notion_db_sync_status: [], notion_db_list: [], ollama_list_models: [], agent_get_dispatches: [], agent_get_skills: [], ollama_status: false, get_skill_models: {}, get_full_config: {}, check_services: { parachute: true, matrix: false }, resolve_all_wikilinks: [] };

export async function invoke<T = unknown>(cmd: string, a: Record<string, unknown> = {}): Promise<T> {
  const answer = async (): Promise<unknown> => {
    if (cmd === "markdown_to_html") return marked.parse(String(a.markdown ?? ""));
    if (cmd === "html_to_markdown") return turndown.turndown(String(a.html ?? ""));
    if (cmd === "vault_get_paths") return (await client.listTree()).flatMap((n) => n.path ?? []);
    if (cmd === "vault_update_note") return client.updateNote(String(a.id), a as UpdateNoteParams);
    if (cmd in EMPTY) return EMPTY[cmd];
    throw new Error(`"${cmd}" needs a Prism Server.`);
  };
  return (await answer()) as T;
}
