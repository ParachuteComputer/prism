# Walkthrough: the Parachute-native direct client

**What to judge:** can you trust it on a phone with no network, and does history say who? Look at the bar at the bottom of the phone pictures and at the names in the history list.

**Run it:** `PARACHUTE_CORE=<parachute-core checkout, bun install done> npm run demo:direct -w @prism/web`
It prints the address to open and the file with two made-up logins. Ctrl-C deletes everything.
**Pictures:** `cd apps/web && npm run build:direct && PRISM_SHOTS=1 PARACHUTE_CORE=… npx playwright test -c playwright.direct.config.ts walkthrough` writes them to `walkthrough/` (not in git). The phone pictures are a phone-sized window, without a phone's keyboard.

1. **Connect.** Show `walkthrough/01-connect.png`, then `walkthrough/02-connected.png`, the menu at the bottom left.
   "You connect to your own Parachute hub. There is no Prism server in between."
2. **A page it can't safely save.** Show `walkthrough/03-read-only.png`, the notice in line with the title.
   "This page has comments, which Markdown can't hold. So it opens read-only and says why."
3. **History.** Show `walkthrough/04-history.png`, then `walkthrough/05-version.png`.
   "History says who: you, the Garden helper, another app. You see what changed, and you can put it back."
4. **On a phone with no network.** Show `walkthrough/06-phone-offline.png`, `walkthrough/07-phone-offline-edit.png`, then `walkthrough/10-phone-sent.png`.
   "With no network it still opens, and the pages you read are there. Keep writing: the words go to the vault when you are back."
5. **The end of a page.** Show `walkthrough/08-phone-end-of-page.png`, and the same in grey, `walkthrough/09-phone-greyscale.png`.
   "The bar at the bottom no longer covers the last line."
6. **Signed out.** Show `walkthrough/11-phone-signed-out.png`.
   "Sign out, and the pages are gone from the phone. Words not sent yet stay for you. The app still opens, and asks you to connect."
