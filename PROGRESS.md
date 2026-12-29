# Prism as an app (T-1617)

**Done**
- `apps/app`: a Tauri shell around the direct client (Linux, Android). Signs in through the browser, opens links there, keeps files in Downloads.
- The page (`apps/web/src/direct`): the build line, sign-in in the app, Cancel, saved files, Android's Back.
- `npm run test:window -w @prism/app`: the Linux window on a throwaway Parachute, start to finish.
- Arch and Android packaging; the release APK builds.
- The release script (uni-ops) builds it: gate passed, stage only. Three rounds of review, all findings but two small ones fixed.

**Next**
- Publish from the host (the key is only there), then use it on a real phone and laptop.

**Open**
- Cancel in the second the hub hands out a key can leave that key open at the hub; it is never on this device.
- Two presses of "Connect again" within the same slow save could both stop; another press works.
- CI runs neither `test:window`, the app's own `cargo test`, nor the Android build.
