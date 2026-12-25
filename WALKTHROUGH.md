# Walkthrough: the Parachute-native direct client

**What to judge:** does this feel like Parachute's own page editor? Look at the connect card, the account menu and the read-only notice, on a desktop and on a phone.

**Run it:** `PARACHUTE_CORE=<parachute-core checkout, bun install done> npm run demo:direct -w @prism/web`
It prints the address to open and the file with two made-up logins. Ctrl-C deletes everything.
**Pictures:** `cd apps/web && PRISM_SHOTS=1 PARACHUTE_CORE=… npx playwright test -c playwright.direct.config.ts walkthrough` writes them to `walkthrough/` (not in git).

1. **Connect.** Show `walkthrough/01-connect.png`, a first visit with no hub filled in.
   "You connect to your own Parachute hub. There is no Prism server in between."
2. **Where you are.** Show `walkthrough/02-connected.png`, the menu at the bottom left.
   "The account menu says which vault and hub this is, and signs you out. Things that need a server, like messages, are simply not here."
3. **A page it can't safely save.** Show `walkthrough/03-read-only.png`, the notice in line with the title.
   "This page has comments, which Markdown can't hold. So it opens read-only and says why."
4. **History.** Show `walkthrough/05-history.png`, then `walkthrough/06-version.png`.
   "Every earlier version is in the vault. You see what changed, and one button puts it back."
5. **Trash.** Show `walkthrough/08-trash.png`.
   "Deleted pages go to the Trash with everything inside them, and come back whole."
6. **Access ends.** Show `walkthrough/10-access-ended.png`, bottom right.
   "If your access runs out, it says so. New words wait on this device until you connect again."
7. **On a phone.** Show `walkthrough/11-phone-connect.png`, `walkthrough/12-phone-account.png`, then `walkthrough/13-phone-read-only.png`.
   "The same three screens on a phone. Nothing is cut off and nothing covers a button."
