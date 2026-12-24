/**
 * Try the direct client by hand: a throwaway Parachute with a sample page and two people. Ctrl-C ends it and
 * deletes everything.   PARACHUTE_CORE=<checkout> npm run demo:direct -w @prism/web
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { blocksPage, remarks, samplePage } from "./sample";
import { serveSite } from "./site";
import { recordsApi, startParachute } from "./stack";

const site = await serveSite(), stack = await startParachute(), api = recordsApi(stack);
const page = await api.make("Garden/Plan", samplePage, { tags: ["computer.parachute/release-note"] });
const blocks = await api.make("Garden/Allotment", blocksPage);
for (const r of remarks(blocks.id)) await api.call("POST", "/records", r);
await api.make("Garden/Noted", "# Noted\n\nA <span data-comment-id=\"c1\">commented</span> word.\n");
const file = join(stack.work, "people.txt");
writeFileSync(file, stack.people.map((p) => `${p.name}  ${p.password}\n`).join(""), { mode: 0o600 });
console.log(`Open     ${site.origin}/?hub=${encodeURIComponent(stack.hub)}&vault=${stack.vault}\nPeople   ${file}  (ana, ben: one normal and one private window)\nEnter    another program edits Garden/Plan through HTTP\nCtrl-C   stop and delete everything`);
const keys = createInterface({ input: process.stdin });
keys.on("line", () => void api.stored(page.id).then((now) => api.write(now, `${now.body.trimEnd()}\n\nAnother program was here.\n`)).then(() => console.log("edited"), (e: unknown) => console.log(String(e))));
let ending = false;
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { if (ending) return; ending = true; keys.close(); void site.stop().then(() => stack.stop()).then(() => { console.log("stopped, all deleted"); process.exit(0); }); });
