# Prism Web

Two entries share this folder: Prism's own web app (`index.html`, needs a Prism Server; below) and the
**direct client** (`direct.html`, `src/direct`), which needs only a Parachute hub.

## The direct client

```bash
npm run build:direct -w @prism/web    # → dist-direct/, static files; direct.html is the page
PARACHUTE_CORE=<parachute-core checkout, 0.9.1+, `bun install` done> \
  npm run test:direct -w @prism/web   # real browser, real throwaway hub and vault
```

`npm run demo:direct -w @prism/web` starts the same throwaway vault for you to try by hand.
`npm run dogfood:direct -w @prism/web -- <folder> --from <export.tar>` does it on a copy of a real vault and counts what
opens for editing; how to get the export and share it on your tailnet is at the top of `e2e-direct/dogfood.ts`.
`BUN=<path>` and `CHROMIUM=<path>` choose the programs; `VITE_PRISM_SOURCE_URL` at build time is the
"Source code" link (AGPL §13: name yours if you serve a changed copy).

| File | What it does |
|---|---|
| `hub.ts` | sign-in at the hub (OAuth, PKCE), the key and its renewal, every call to the vault |
| `DirectVaultClient.ts`, `records.ts` | the shared `VaultClient` over `/api/records` |
| `pages.ts` | history and restore, move, duplicate, Trash, files |
| `saves.ts`, `SavesPanel.tsx` | offline edits, paragraph merge, "Needs review", access that ended |
| `comments.ts` | comments and suggested edits as records beside the page |
| `live.ts` | the vault's live socket |

- **Trash is a tag** (`prism-trashed`), as in Prism with a server: Parachute's own delete removes a page's files at once.
- **Pages are Markdown**, in the forms other programs know. What the editor has no block for stands in a locked box; only a page with the live editor's comment or suggestion marks in its text opens read-only. The table and the reasons: [`docs/engineering/markdown-pages.md`](../../docs/engineering/markdown-pages.md).
- **What needs a Prism Server is left out**, not disabled: shared screens ask `hasPrismServer()` (`packages/core/src/lib/host/prismServer.ts`).

## The web app with a Prism Server

A static, installable **PWA** that mounts the same `@prism/core` UI as the Tauri
desktop app and talks directly to a Parachute vault over HTTP. Edit your vault
from any browser (mobile included); share read-only note links.

There is **no backend to run** — the browser talks straight to the vault. The
desktop-only features (AI agent, Gmail, Calendar, Matrix, Notion, GitHub sync)
degrade gracefully; this build covers the vault-native core: editor, wikilinks,
graph, dashboards, search, and full note CRUD.

## How it works

- `parachute/rest.ts` — the Parachute REST client (single source of HTTP truth).
- `parachute/HttpVaultClient.ts` — implements the `VaultClient` seam the shared
  hooks consume.
- `tauri-shim/{core,event}.ts` — Vite-aliased over `@tauri-apps/api`, so every
  direct `invoke()`/`listen()` in `@prism/core` works in the browser.
- `auth/ConnectScreen.tsx` — collects vault URL + name + token (localStorage).
- `share/ShareView.tsx` — the public `/share/:id` read-only renderer.

## Develop

```bash
npm run dev -w @prism/web      # http://localhost:5180
```

On first load, enter your vault URL (e.g. `http://localhost:1940`), vault name
(`default`), and a token. Mint a token with `parachute auth mint-token`
(scope `vault:<name>:write`).

## Build

```bash
npm run build -w @prism/web    # → apps/web/dist
```

For a hosted instance, bake in the vault it fronts so users don't have to type
the URL (the token is still entered per-device):

```bash
VITE_VAULT_URL=https://vault.example.com VITE_VAULT_NAME=default \
  npm run build -w @prism/web
```

## Deploy (free static host + tunnel)

1. **Expose your vault** from your machine/home server over HTTPS:
   - Cloudflare Tunnel: `cloudflared tunnel --url http://localhost:1940`
   - or Tailscale Funnel: `tailscale funnel 1940`
   CORS is already wide open on the vault, so no server-side change is needed.

2. **Deploy the static app** (global CDN, HTTPS, installable):
   - **Cloudflare Pages / Netlify** — build command
     `npm run build -w @prism/web`, output directory `apps/web/dist`.
     SPA deep links handled by `public/_redirects`.
   - **Vercel** — same build/output; SPA routing handled by `vercel.json`.

3. Open the deployed URL on your phone, enter the vault URL + token, and
   "Add to Home Screen" to install.

### This deployment (live)

- **App:** https://prism-5ko.pages.dev (Cloudflare Pages, project `prism`) —
  built with `VITE_VAULT_URL=https://hub.example.com` (the vault's
  existing Parachute Cloudflare tunnel) and `VITE_COLLAB_HOST=prism-collab.benjamin-7c2.workers.dev`.
- **Collab server:** `apps/collab-server` → Cloudflare Worker `prism-collab`
  (Durable Object `Document`, y-partyserver) at
  https://prism-collab.benjamin-7c2.workers.dev.

Redeploy:

```bash
npm run build -w @prism/web
npx wrangler pages deploy apps/web/dist --project-name prism --branch main   # app
npm -w @prism/collab-server run deploy                                       # collab server
```

## Sharing

`/(share|view)/<noteId>` renders a note read-only with no app chrome. It first
tries the vault's public published-note endpoint (`/vault/<name>/view/<id>`),
then falls back to an authenticated read for viewers who have access.

> **Note:** truly anonymous (no-login) sharing requires the vault to serve
> `/view` publicly. On Parachute builds where that endpoint requires auth, share
> links only resolve for viewers who already have a stored connection. Enabling
> public view on the vault unblocks anonymous sharing with no app changes.

## Real-time collaboration (CRDT) — hardened

A note is shared for live editing via the **Share** button (tab bar, desktop +
mobile) or by opening `/collab/<noteId>`. Editing is a Yjs CRDT synced through a
hosted **y-partyserver** Worker (`apps/collab-server`, one Durable Object per
note). Presence carets via CollaborationCaret. The owner seeds content from the
vault and persists changes back (debounced).

**Access control (capability links).** The Worker rejects every connection that
doesn't carry a valid, unexpired grant signed for that exact room:

- The owner's app mints a grant on the fly using its vault token; the Share
  button bakes one into a copyable link (`/collab/<id>?t=<grant>`).
- The Worker only mints a grant after verifying the requester's token against
  the vault — so only people with vault access can create share links.
- A grant authorizes **one note's** room and expires (30 days). A guessed note
  id, a grant for another note, or no grant all fail closed. The vault REST API
  itself remains JWT-only, so the rest of the graph is never exposed via collab.

**Persistence to Parachute.** All collab saves route through the Worker's
`/save` endpoint (authed by the per-note grant). The Worker derives the note id
*from the grant* and writes only that note to Parachute using its own vault
token — so edits land in the vault **regardless of who's connected** (even
token-less collaborators), and a collaborator can never write any other note.
The Yjs doc is also persisted in the Durable Object (onLoad/onSave) so live
state survives disconnects. The client resyncs periodically (`resyncInterval`)
so dropped updates self-heal rather than silently diverging.

**Deploy notes.** The Worker needs:
- `wrangler secret put COLLAB_SECRET` — HMAC key for signing grants (without it,
  all connections are rejected — fail-closed).
- `wrangler secret put VAULT_TOKEN` — a vault write token; the Worker uses it to
  persist collab edits to Parachute server-side.
- `vars.VAULT_URL` / `vars.VAULT_NAME` in `wrangler.jsonc` — the trusted vault
  used to validate owner tokens and as the persistence target.

If `VITE_COLLAB_HOST` is unset, the client falls back to peer-to-peer y-webrtc
(public signaling, no gating) — set it to the deployed Worker for the hardened,
durable path.
