# Excalidraw self-host API

All endpoints live under `/api` and speak JSON unless noted. Boards are stored as plain, readable Excalidraw data in SQLite, so anything the browser app can do, a script or an AI tool can do too.

Base URL: the dev server is `http://localhost:3001` (the app at `http://localhost:3000` forwards `/api` to it, so `http://localhost:3000/api/...` works as well). Machine-readable description: `GET /api/openapi.json`.

## Concepts

- **Board** — one whiteboard. Has an `id` (short random string), a `name`, board-level settings (`appState`: background colour, grid), its elements and its files (images).
- **Element** — one Excalidraw shape (rectangle, text, arrow, …) in Excalidraw's own JSON format. Every element has an `id`, a `type`, a `version` (goes up by one on every edit), a `versionNonce` (random number that changes on every edit) and an `index` (a "fractional index" string that decides stacking order).
- **Deleted elements** are kept as "tombstones" (`isDeleted: true`) so other open copies of the board learn about the deletion. Normal reads hide them.
- **rev** — a per-board counter. Every write that changes something bumps the board's `rev` and stamps the changed elements with it. `GET /api/boards/:id/elements?since=<rev>` returns everything that changed after that point — this is how open browser tabs pick up changes made elsewhere (another tab, another machine, or a script).
- **Merge rule** — when a full element (one that carries a `version`) is saved, the server keeps whichever copy is newer: higher `version` wins; on a tie the lower `versionNonce` wins. This is the same rule Excalidraw's live collaboration uses, so saves from several tabs never overwrite each other wholesale.

## Errors

Errors return `{ "error": { "code": "not_found", "message": "…" } }` with an HTTP status: 400 bad input (`bad_request`, or `invalid_json` when the body does not parse), 401 not logged in (`unauthorized`, only when a token is configured), 403 not allowed (`forbidden`: a view-only share link trying to change something), 404 not found (`not_found` — also for any unknown `/api` path), 413 too large (`payload_too_large`, bodies over 50 MB). The message says exactly which field is wrong, e.g. `elements[1].x must be a number`. A batch with any invalid entry writes nothing.

## Authentication (optional)

If the server is started with `API_TOKEN` set, every `/api` request needs either the header `Authorization: Bearer <token>` or the login cookie the browser gets from `/auth/login` — except the requests of a [share link](#share-links), where the link's own token in the address is the key. Without `API_TOKEN` the API is open — only run it that way on a machine or network you trust.

- `GET /api/health` never needs the token (for monitoring).
- `GET /auth/login` shows a small sign-in form; posting the right token sets an HttpOnly cookie (`excalidraw_session`, valid one year; it holds a value derived from the token, not the token) and redirects to `/` (or to `next`, if given as a local path). `GET` or `POST /auth/logout` clears it. Without `API_TOKEN`, `/auth/login` just redirects to `/`.
- When the server also serves the web app (`STATIC_DIR`), app pages (`/`, `/b/<id>`, …) requested without a valid token or cookie redirect to `/auth/login?next=…`. Two things load without logging in: the page of a share link (`/s/<token>`), and the files of the built app itself (scripts, styles, fonts, icons, the service worker, `index.html` by name) — they are the same open-source code for everyone and hold no board data.

## Boards

| Method & path | What it does |
|---|---|
| `GET /api/boards` | List boards, most recently changed first. `?trashed=true` lists the trash instead. |
| `POST /api/boards` | Create a board. |
| `GET /api/boards/:id` | Load a board: summary, settings, elements, file list. |
| `PATCH /api/boards/:id` | Rename and/or change board settings. |
| `DELETE /api/boards/:id` | Move to trash. `?permanent=true` deletes for good (elements, files, thumbnail and share links too). |
| `POST /api/boards/:id/restore` | Take a board out of the trash. |
| `POST /api/boards/:id/duplicate` | Copy a board into a new one. |
| `GET /api/boards/:id/export` | Download as a `.excalidraw` file (opens in any Excalidraw, images included). |
| `GET /api/boards/:id/thumbnail` | The board's preview image (raw bytes). |
| `PUT /api/boards/:id/thumbnail` | Store the preview image. |
| `DELETE /api/boards/:id/thumbnail` | Remove the preview image. |
| `POST /api/boards/:id/shares` | Create a share link to the board (see [Share links](#share-links)). |
| `GET /api/boards/:id/shares` | List the board's share links. |

Board summary (returned as `board` by most endpoints):

```json
{ "id": "k3J9xQ2mPq7A", "name": "Roadmap", "createdAt": "2026-11-26T18:00:00.000Z",
  "updatedAt": "2026-11-26T18:05:00.000Z", "rev": 42, "elementCount": 17, "trashedAt": null,
  "thumbnailRev": 42, "thumbnailUpdatedAt": "2026-11-26T18:05:02.000Z", "shareCount": 1 }
```
`thumbnailRev` is the board `rev` the stored thumbnail shows: `null` means the board has no thumbnail, a value lower than `rev` means the board changed since the picture was made. `thumbnailUpdatedAt` is when the thumbnail was last stored (`null` without one); it changes with every upload. `shareCount` is the number of active share links to the board (not revoked, not expired); `0` means no link opens it.

`POST /api/boards` — body, every field optional:
```json
{ "name": "Roadmap", "elements": [ … ], "appState": { "viewBackgroundColor": "#ffffff" },
  "files": { "<fileId>": { "id": "<fileId>", "mimeType": "image/png", "dataURL": "data:image/png;base64,…" } } }
```
The body of a `.excalidraw` file is accepted as is (its `type`, `version` and `source` fields are ignored), so importing a file is one request. Elements follow the same rules as `POST /api/boards/:id/elements` below (partial elements get defaults). The array order is the stacking order: if the elements' `index` values are missing or not increasing, the server numbers them in array order. Only the stored settings are kept from `appState` (see `PATCH`). Default name: `"Untitled"`. Reply `201 { "board": {…} }` (its `rev` is 0 for an empty board, higher if elements or settings were given).

`GET /api/boards/:id` reply:
```json
{ "board": { …summary… }, "appState": { "viewBackgroundColor": "#ffffff", "gridSize": 20 },
  "elements": [ …live elements in stacking order… ], "files": [ { "id": "…", "mimeType": "image/png", "size": 12345, "createdAt": "…" } ] }
```
`?includeDeleted=true` also returns tombstones.

`PATCH /api/boards/:id` — body `{ "name"?: string, "appState"?: object }`. `appState` keys are merged into the stored settings (stored keys: `viewBackgroundColor`, `gridSize`, `gridStep`, `gridModeEnabled`; others are ignored). A settings change bumps `rev` (so it shows up in the `since` feed); a rename does not. Names are trimmed, 1–200 characters. Reply `{ "board": {…} }`.

`DELETE /api/boards/:id` replies `{ "board": {…} }` (with `trashedAt` set); with `?permanent=true` it replies `{ "deleted": true, "id": "…" }`. `POST /api/boards/:id/restore` replies `{ "board": {…} }`. A trashed board can still be read and edited.

`POST /api/boards/:id/duplicate` — body optional: `{ "name"?: string }`. Makes a new board with the same settings, live elements (same ids, stacking order and versions; tombstones are left behind), files and thumbnail, all in one step. Default name: `"<original name> (copy)"` (the original is shortened if needed to stay within 200 characters). The copy is not in the trash even if the original is, and it has no share links: links to the original keep opening the original. It keeps the original's `rev`, `thumbnailRev` and `thumbnailUpdatedAt`, so its thumbnail is exactly as current as the original's was. Reply `201 { "board": {…summary of the copy…} }`.

`GET /api/boards/:id/export` contains the live elements, the stored settings, and the images that live image elements use. `source` is the server's own address.

### Thumbnails

A thumbnail is a small preview picture of a board, shown in the board picker. The server does not draw it: the browser app renders one and uploads it; a script may do the same.

- `PUT /api/boards/:id/thumbnail?rev=<n>` — the body is the raw image bytes, with Content-Type `image/png`, `image/webp` or `image/jpeg` (anything else, or an empty body: 400). At most 2 MB (413 otherwise). `rev` is optional: the board `rev` the picture shows; it defaults to the board's current `rev`, and a value above the current `rev` is stored as the current `rev`. Replaces any earlier thumbnail. Does **not** bump the board's `rev` or `updatedAt`. Reply `{ "board": {…} }`.
- `GET /api/boards/:id/thumbnail` — the bytes with their Content-Type; 404 (the usual JSON error) if the board has none. Add a `v` query parameter that changes with the picture (e.g. `?v=<thumbnailUpdatedAt>`) and the reply may be cached for good (`Cache-Control: private, max-age=31536000, immutable`); without `v` it is `private, no-cache`.
- `DELETE /api/boards/:id/thumbnail` — removes it (no error if there was none). Reply `{ "board": {…} }`.

Deleting a board for good deletes its thumbnail too.

## Elements

| Method & path | What it does |
|---|---|
| `GET /api/boards/:id/elements` | Live elements in stacking order. |
| `GET /api/boards/:id/elements?since=<rev>` | Every element changed after `rev`, tombstones included, plus `appState` if the settings changed after `rev`. |
| `POST /api/boards/:id/elements` | Create, edit or sync elements in one batch. |
| `DELETE /api/boards/:id/elements/:elementId` | Delete one element (leaves a tombstone). |

`GET …/elements` reply: `{ "rev": 42, "name": "Roadmap", "elements": [ … ], "appState": { … } }` (without `since`, `appState` is always there; with `since` it is present only when it changed after that rev). `name` is the board's current name and is always included, with or without `since`, because renames do not bump `rev` — this is how open tabs learn about a rename. Keep the returned `rev` and pass it as `since` next time.

`POST /api/boards/:id/elements` — body `{ "elements": [ … ] }`. Each element is handled one of two ways:

1. **Sync (full element, has a numeric `version`)** — what the browser app sends. Stored exactly as given if it is newer than the stored copy by the merge rule, otherwise ignored and reported as `stale`.
2. **Edit or create (no `version`)** — meant for scripts and AI tools.
   - If an element with that `id` exists, the given fields are merged into it, its `version` is bumped, `versionNonce` and `updated` are refreshed. Example — move a shape: `{ "id": "abc", "x": 100, "y": 40 }`.
   - Otherwise a new element is created. `type` is required (`rectangle`, `diamond`, `ellipse`, `text`, `line`, `arrow`, `freedraw`, `image`, `frame`, `magicframe`, `embeddable`, `iframe`); `id`, `index` (placed on top of everything) and all the standard fields get defaults (black 2px solid stroke, transparent fill, roughness 1, opacity 100). Shapes without a size are 100×100. Text elements get font size 20, Excalifont, left/top aligned, and an estimated width/height (the app re-measures); lines and arrows get `points` from `width`/`height` if none are given (100×0 if neither), and `width`/`height` from `points` if only points are given. Arrows end with an arrowhead. Images need `fileId` (upload the file first). Example — add a labelled box: `{ "type": "rectangle", "x": 0, "y": 0, "width": 200, "height": 100 }` then `{ "type": "text", "x": 20, "y": 40, "text": "Hello" }`.
   - Text placed **inside** a shape: give it `containerId` (the shape's id, which may be created in the same batch). The shape's `boundElements` is updated for you, the text is centred in it unless you give `x`/`y`. Arrows with `startBinding`/`endBinding` `{ "elementId": "…" }` are likewise registered on the target shape.
   - Text elements need non-empty `text`: creating one with missing, empty or whitespace-only `text`, or editing one to such a value, is rejected with 400 (`elements[i].text must not be empty`), because Excalidraw deletes empty text when it loads a board. Delete it instead. Full elements (with `version`) are not affected.
   - `{ "id": "abc", "isDeleted": true }` deletes an element (text inside it goes too). An element that was deleted can be created again by sending its `id` with a `type`.

   Tip for scripts: to edit an element you fetched, send only the fields you change (no `version`). If you send a full element back with the same `version`, it is reported `unchanged` and your edit is ignored.

Reply:
```json
{ "rev": 43,
  "results": [ { "id": "abc", "status": "created" | "updated" | "unchanged" | "stale" } ],
  "stale": [ …the server's current copy of every element reported "stale"… ] }
```
`results` has one entry per element sent, in order, plus an `updated` entry for any shape the server changed as a side effect (a container that gained a label, the label of a deleted shape). `rev` only goes up if something changed.

`DELETE /api/boards/:id/elements/:elementId` replies in the same shape (`{ rev, results, stale }`); 404 if the board has no element with that id.

## Files (images)

| Method & path | What it does |
|---|---|
| `GET /api/boards/:id/files` | List: `{ "files": [ { "id", "mimeType", "size", "createdAt" } ] }` |
| `GET /api/boards/:id/files/:fileId` | The raw image bytes, with its content type. |
| `PUT /api/boards/:id/files/:fileId` | Store an image: either raw bytes with an `image/*` Content-Type, or JSON `{ "mimeType", "dataURL" }` (`mimeType` defaults to the data URL's). Reply `201 { "file": { "id", "mimeType", "size", "createdAt" } }`, or `200` when the id already existed (the file is replaced; saving the same id again is harmless). File ids: 1–200 of `A-Z a-z 0-9 _ - .` |

An image on the canvas is an element of `type: "image"` whose `fileId` names one of these files.

## Share links

A share link opens **one board** for anyone who has the link — no `API_TOKEN`, no login. There are two kinds:

- **view** — read the board: its name, settings, elements and images. Always shows the board as it is now.
- **edit** — the same, plus change the board's elements, settings and images (and refresh its thumbnail).

A board can have several links, and each can be revoked on its own. The link to hand out is the server's address followed by the share's `path`, e.g. `https://draw.example.com/s/nT5x…`; that page is the web app showing the shared board. The same token works for scripts through the `/api/shares/<token>/…` endpoints below.

The token (43 characters: 32 random bytes) **is** the key: treat a link like a password for that board, and revoke it if it got into the wrong hands. Links do not expire on their own.

### Managing links (owner)

These need the normal authentication when `API_TOKEN` is set.

| Method & path | What it does |
|---|---|
| `POST /api/boards/:id/shares` | Create a link. Body `{ "access": "view" }` or `{ "access": "edit" }`. Reply `201 { "share": {…} }`. 400 if `access` is anything else, 404 if there is no such board. |
| `GET /api/boards/:id/shares` | `{ "shares": [ … ] }` — the board's active links, newest first. `?all=true` also lists revoked and expired ones. |
| `DELETE /api/shares/:token` | Revoke a link, at once and for good. Reply `{ "share": {…} }` with `revokedAt` set; revoking again changes nothing and returns the same. 404 if there is no such link. |

A share:

```json
{ "token": "nT5xQ0vYw3kq_-AbCdEfGhIjKlMnOpQrStUvWxYz012", "access": "view",
  "createdAt": "2026-11-27T10:00:00.000Z", "revokedAt": null, "expiresAt": null,
  "path": "/s/nT5xQ0vYw3kq_-AbCdEfGhIjKlMnOpQrStUvWxYz012" }
```
`expiresAt` is always `null` for now: there is no way to set an expiry yet (the server would honour one).

### Using a link (anyone who has it)

None of these need `API_TOKEN` or the login cookie; the token in the address is checked instead, and it only ever reaches its own board.

| Method & path | Link kind | What it does |
|---|---|---|
| `GET /api/shares/:token` | view, edit | Load the board: `{ "share": { "access": "view" }, "board": { "name", "rev", "updatedAt", "elementCount" }, "appState": {…}, "elements": [ …live, in stacking order… ], "files": [ { "id", "mimeType", "size", "createdAt" } ] }`. Like `GET /api/boards/:id`, without the board's id, and `files` lists only the pictures of images that are on the board now. |
| `GET /api/shares/:token/elements` | view, edit | Same as `GET /api/boards/:id/elements`, including `?since=<rev>`: `{ "rev", "name", "elements", "appState"? }` — except that deleted elements in the `since` feed are bare skeletons (see below). |
| `GET /api/shares/:token/files/:fileId` | view, edit | The raw image bytes, if an image on the board uses that file now; 404 otherwise. |
| `POST /api/shares/:token/elements` | edit | Same body, rules and reply as `POST /api/boards/:id/elements` (full elements are merged, partial ones edit or create), except for deleted elements (see below). |
| `PATCH /api/shares/:token` | edit | Change board settings: body `{ "appState": {…} }`, reply `{ "board": { "name", "rev", "updatedAt", "elementCount" } }`. A `name` in the body is refused with 403: visitors cannot rename the board. |
| `PUT /api/shares/:token/files/:fileId` | edit | Store an image, same as `PUT /api/boards/:id/files/:fileId`. |
| `PUT /api/shares/:token/thumbnail` | edit | Store the board's preview image, same as `PUT /api/boards/:id/thumbnail` (`?rev=` included). Reply `{ "ok": true }`. |

### What a link can and cannot see

A link shows the board **as it is now**. What has been deleted from the board is out of a visitor's reach — also when it was deleted before the link was made — while the owner's own routes (`/api/boards/…`) keep returning everything as before.

- **Deleted elements.** `GET /api/shares/:token` and `…/elements` without `since` return live elements only. The `since` feed has to tell a visitor's open copy that an element is gone, so it still lists deleted elements, but only as a skeleton: the element's `id`, `type`, `version`, `versionNonce`, `index`, `updated` and `isDeleted: true`. Every other field is a fixed neutral value (position and size 0, default colours, `text: ""`, `points: [[0,0],[0,0]]` for lines and arrows and `[]` for freedraw, `fileId: null`, no link, groups, bindings or custom data). The same goes for deleted elements in the `stale` list of a `POST …/elements` reply.
- **Images.** Only the file of an image element that is on the board now can be listed or fetched. The picture of a deleted image, or an uploaded file nothing uses, answers 404 exactly like a file that never existed. A file uploaded through an edit link becomes readable through links once an image element uses it (upload the file, then add the element).
- **No bringing back.** Through an edit link, a partial element (no `version`) whose `id` belongs to a deleted element is refused with `404 { "error": { "code": "not_found", "message": "no element \"<id>\" on this board" } }`, and nothing from that batch is written — editing it would bring its old content back. Deleting something twice through a link therefore answers 404 the second time. A **full** element with a higher `version` is accepted as usual: that is how the app undoes its own delete, and it carries its content with it.
- **One limit, for edit links only.** A picture is hidden by the rule above only while no image on the board uses it, and an edit link can add image elements. So someone with an edit link who knows a hidden picture's file id (because they saw the image before it was deleted, or because the id is easy to guess, like `logo`) can add an image element with that `fileId`, and the picture is readable through the board's links again. Ids the app gives to uploads are long hashes of the picture and cannot be guessed, and deleted elements no longer reveal them. A view link cannot do this. If a deleted picture must stay out of reach of people who hold an edit link, revoke that link.

What to expect:

- A **view** link that tries any of the "edit" requests gets `403 { "error": { "code": "forbidden", "message": "This link is view-only" } }`.
- A link that does not work gets `404 { "error": { "code": "not_found", "message": "This link doesn't work (any more)" } }` on every one of these requests. The reply is the same whether the token never existed, the link was revoked or has expired, or its board is in the trash, so it does not tell a stranger which. (A request for an image the board does not have is also a 404, with a different message.)
- Moving a board to the trash switches its links off; restoring the board switches them on again. Deleting the board for good deletes them. Revoking cannot be undone — make a new link instead.
- Through a link there is no way to list, create, rename, duplicate, export, trash or delete boards, to see the board's id or its other links, to delete single elements by address (send `{ "id": "…", "isDeleted": true }` in a batch instead), or to reach the shape library: all of that stays with the owner. An edit link can still empty or redraw the whole board it belongs to, so hand those out with the same care as the board itself.
- JSON replies to these requests — and the owner's replies that carry tokens (creating, listing, revoking) — are sent with `Cache-Control: no-store`, and the `/s/<token>` page with `Referrer-Policy: no-referrer`, so the token is not kept by caches or passed on to other sites.
- If the server runs without `API_TOKEN`, the whole API is open anyway; share links then only matter as a way to show someone a single board.

## Live updates

`GET /api/live?board=<id>` (owner, same authentication as the rest of the API) or `GET /api/live?share=<token>` (share link) upgrades to a WebSocket. Everyone with the same board open is in one room: the server pushes every change to the board to all of them right after it is stored — whether it came over the socket, from `POST …/elements`, `PATCH`, `DELETE …/elements/:id`, or a script — and relays cursors, selections, names and "following". Share connections get deleted elements as skeletons, as in the share routes. The socket is an addition, not a second store: the database stays the only source of truth, and a client that reconnects catches up with `GET …/elements?since=<rev>`. The message format, limits and close codes are in [LIVE.md](./LIVE.md).

## Library

| Method & path | What it does |
|---|---|
| `GET /api/library` | `{ "libraryItems": [ … ], "updatedAt": "…" }` (`[]` and `null` before the first save) |
| `PUT /api/library` | Replace the library: body `{ "libraryItems": [ … ] }`; replies like `GET` |

## Other

- `GET /api/health` → `{ "ok": true }`
- `GET /api/openapi.json` → OpenAPI 3 description of everything above.
