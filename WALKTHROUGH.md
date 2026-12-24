# Walkthrough: the Parachute-native direct client

**What to judge:** does this feel like Parachute's own page editor? Look at the sign-in words, the account menu, the locked box and the comments beside the page.

**Run it:** `PARACHUTE_CORE=<parachute-core checkout, bun install done> npm run demo:direct -w @prism/web`
It prints the address to open and the file with two made-up logins. Ctrl-C deletes everything.
**Pictures:** `cd apps/web && PRISM_SHOTS=1 PARACHUTE_CORE=… npx playwright test -c playwright.direct.config.ts walkthrough` writes them to `walkthrough/` (not in git).

1. **Connect.** Show `walkthrough/01-connect.png`.
   "You connect to your own Parachute hub. There is no Prism server in between."
2. **Where you are.** Show `walkthrough/02-connected.png`, the menu at the bottom left.
   "The account menu says which vault and hub this is, and signs you out. Things that need a server, like messages, are simply not here."
3. **Every block is Markdown.** Show `walkthrough/11-blocks.png`, then the file itself: `parachute export`, or the page's text over HTTP.
   "Callouts, columns, toggles and to-dos are stored as Markdown other programs know. The formula at the bottom has no block here, so it stands in a locked box and the rest stays editable."
4. **Comments sit beside the page.** Show `walkthrough/12-comments.png`, press Accept.
   "A comment is its own record, tied to the words it quotes. An AI can suggest an edit the same way, and you accept or decline it."
5. **History and Trash.** Show `walkthrough/06-version.png`, then `walkthrough/08-trash.png`.
   "Every earlier version is in the vault, and deleted pages come back whole."
6. **Access ends.** Show `walkthrough/10-access-ended.png`, bottom right.
   "If your access runs out, it says so. New words wait on this device until you connect again."

**On a copy of your own vault:** `apps/web/e2e-direct/dogfood.ts` says how. It prints how many pages open for editing and never a word of them.
