# How excal works

What excal adds to Excalidraw and where it is. To run it, see the [README](README.md).

## Where things are

| Where | What |
|---|---|
| `server/` | API server: Node 22 + TypeScript (run directly, no build), [Hono](https://hono.dev), Node's built-in SQLite. Own `package.json` (npm), not part of the yarn workspaces. Tests: `cd server && npm test`. |
| `excalidraw-app/selfhost/` | Everything new in the web app: landing redirect, Boards dialog, Share dialog, board sync (the same code serves your boards and share links), header, preview pictures, server library, import of the old browser drawing, per-browser preferences. |
| `excalidraw-app/App.tsx` | Routing (`/` → last board, `/new`, `/b/<id>` → editor, `/s/<token>` → a shared board) and the hooks into the editor (load, save, library, header). Upstream's browser-only mode is still there and is used only when an upstream share/collaboration link (`/#json=…`, `/#room=…`) is opened. |
| `excalidraw-app/components/App*.tsx`, `index.html`, `vite.config.mts`, `.env.*` | Small switches: board menu items, hide Excalidraw+ / collaboration / analytics, dev proxy to the API. |
| `Dockerfile`, `docker-compose.yml` | Replaced upstream's static-site container with the app + API container. |
| `packages/excalidraw/components/brandMark.ts`, `scripts/selfhost-icons.mjs` | The app's own mark (welcome screen, main menu, loading page) and the icons in `public/`, which the script writes from it: change the mark, then run `node scripts/selfhost-icons.mjs`. |
| `deploy/`, `excal` | Deploying to a home server behind Tailscale, and the command that opens it (or runs a local copy). |
| `e2e/` | Browser tests (puppeteer): saving, two tabs, script edits, images, library, imports, trash, offline, share links (what a link can and cannot reach) and more — how to run them is in `e2e/README.txt`. They need their own app/API instance on ports 3200/3201, never the dev one. |

## How saving works

Each shape is stored as its own row, exactly in Excalidraw's JSON format, with Excalidraw's `version` / `versionNonce` counters. When the browser saves, it sends only shapes whose counters changed; the server keeps whichever copy of a shape is newer — the same rule Excalidraw's live collaboration uses. Every change bumps a per-board counter (`rev`), so an open tab can ask "what changed since rev N?" every couple of seconds and merge that in. Deleted shapes are kept as markers so other tabs learn about the deletion.

## Known gaps

- A tab that's already open doesn't show shape-library items added in another tab until it's reloaded (nothing is lost).
- Preview pictures are drawn by the browser, so a board changed only through the API gets its picture the next time someone opens the Boards dialog or the board.
- Switching boards reloads the page.
- Share links: an edit link can change or empty the whole board (that is what it is for) — give it only to people you trust, and turn it off when done. Someone with an edit link who already knows a deleted picture's internal id can bring that picture back. The "Shared" marker doesn't update by itself if links are changed from another tab or a script, until the page or the Share dialog is opened again. A visitor whose link was turned off (or whose board went to the trash) has to reload once it works again.
- On phones and windows narrower than about 860 px the top-right control is hidden (no room): Boards is in the main menu, the name is only in the browser tab, and saving problems are shown as a pop-up message.
- Inherited from Excalidraw itself: after one abrupt resize across the phone/desktop width (maximize, snap) the layout catches up only on the next resize.

## How share links work

A link's address contains a long random token. The server turns the token into "this one board, may or may not edit" and then runs the same code as for your own boards, so a link can never reach anything else. A link stops working the moment you turn it off, or while its board is in the trash. Details: "Share links" in [server/API.md](server/API.md).

## How live collaboration works

Each open board keeps a WebSocket to the server (`/api/live`, same port; details in [server/LIVE.md](server/LIVE.md)). Saving goes through it, and every change to a board — from anyone, including scripts using the API — is pushed to everyone else who has it open. The database stays the only source of truth; the connection only carries changes and who-is-where. If the connection drops, the app keeps saving over plain HTTP and checks for changes every few seconds, and reconnects by itself. A reverse proxy in front of the server must pass WebSocket upgrades for `/api/live` (see server/README.md).

## Later

- **Accounts** (if ever): a `users` table and an owner on each board; the same auth middleware.
