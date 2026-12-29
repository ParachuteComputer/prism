# Walkthrough: Prism as an app

**What to judge:** does it feel like one of our apps, and is signing in clear? Look at the first screen's last line and at the step through the browser.

**Run it:** `npm run build -w @prism/app && cd apps/app && cargo run --features tauri/custom-protocol`, or install the release.
**Pictures:** in `walkthrough/` (not in git). 01–06 are written by `npm run test:window -w @prism/app`, on a throwaway Parachute; 07 and 08 are a virtual phone.

1. **The first screen.** Show `walkthrough/app-01-first-screen.png`.
   "Prism is an app now. You give it your hub's address. The last line says which version this is."
2. **Sign in.** Show `walkthrough/app-02-waiting.png`, then `walkthrough/app-03-hub.png` and `walkthrough/app-04-back.png`.
   "Your own browser opens, where your passwords are. Say yes there, and go back to Prism."
3. **Your pages.** Show `walkthrough/app-05-page.png`.
   "Your vault, in its own window. Close it, open it, and you are still signed in."
4. **Which version.** Show `walkthrough/app-06-settings.png`.
   "Settings, Advanced, says the version too. It updates with the rest of the laptop."
5. **On the phone.** Show `walkthrough/app-07-phone-first.png`, then `walkthrough/app-08-phone-page.png`.
   "The same on Android. If the browser keeps loading after you approve, go back to Prism."
