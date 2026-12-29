# Prism, the app

The [direct client](../web/README.md#the-direct-client) in a window of its own, for Linux and Android. No Prism Server: it talks to your Parachute
hub and vault itself. It is a separate program from Prism Client (`apps/client`), which belongs to a Prism Server.

The page is `apps/web/src/direct`, unchanged but for `app.ts`. The program around it (`src-tauri`, Tauri 2) adds only what a window can't do:

| | |
|---|---|
| `sign_in.rs` | The hub's page opens in your own browser, where your password manager is, and comes back to `http://127.0.0.1:<port>/callback`. A hub takes only http(s) addresses to come back to. The program listens there while a sign-in is open, for an answer with this sign-in's `state`; the page holds the PKCE verifier |
| `lib.rs` | The window stays on its own page; web and mail links open in your browser, anything else not at all. One copy runs at a time: two would use one renewal key twice, and the hub ends it |
| `files.rs` | A file the page makes goes to Downloads, never over one that is there |

On Android the system stops an app that is in the background. After you approve, the browser may keep loading: go back to Prism, and it finishes.

The key is kept where a browser keeps it, in the web view's own storage (on Linux `~/.local/share/computer.parachute.prism`, which only you can open).
Android's backup leaves it out.

## Build

Node 22.18+, Rust, and for Linux `webkit2gtk-4.1`; for Android the SDK (platform 36), the NDK and JDK 17.

```bash
npm ci --ignore-scripts                     # at the root
cd apps/app
npm test                                    # the program's own tests
npm run build && cargo run --features tauri/custom-protocol
packaging/arch/build                        # the Arch package, from the last commit
npm run tauri -- android build --apk --target aarch64 && packaging/android/check-release <the apk>   # unsigned
```

`PARACHUTE_CORE=<checkout> SHOTS=<folder> npm run test:window` drives the real window on a throwaway Parachute: sign in through a browser, read and
write a page, close, open again, save a file. It needs sway, grim and wtype, and shows nothing on your screen. CI doesn't run it.
The page's half has a spec that CI does run, with a stand-in for the program: `apps/web/e2e-direct/app.spec.ts`.

**Version.** `src/build.json` is empty here, and the app calls itself a development build. A release writes its version, commit and time into it, in a
checkout of its own; the first screen and Settings → Advanced show them.
