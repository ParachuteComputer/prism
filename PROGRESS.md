# Prism as an app (T-1617)

**Done**
- `apps/app`: a Tauri shell around the direct client (Linux, Android). Signs in through the browser, opens links there, keeps files in Downloads.
- The page (`apps/web/src/direct`): the build line, sign-in in the app, Cancel, saved files, Android's Back.
- `npm run test:window -w @prism/app`: the Linux window on a throwaway Parachute, start to finish.
- Arch and Android packaging; the release APK builds.

**Next**
- The release script (uni-ops) for an app in a subfolder built with npm; `release build prism`.
- The direct client's own tests; docs; a fresh review; the PR.

**Open**
- See the PR.
