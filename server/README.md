# Excalidraw self-host server

The API and database behind the self-hosted Excalidraw app: boards, their elements, images, preview thumbnails, share links and the shape library, stored in one SQLite file. The full API is described in [API.md](./API.md) (and machine-readably at `GET /api/openapi.json`).

Requirements: Node.js 22.18 or newer (it runs the TypeScript sources directly and uses Node's built-in SQLite). No native modules, no build step.

## Run it

```sh
cd server
npm install

npm run dev      # restarts on code changes
npm start        # plain run
```

Both listen on `http://127.0.0.1:3001`. `node src/index.ts` works too; it only prints a warning that Node's SQLite module is experimental.

### Production

Build the web app, then let this server serve it next to the API, so everything is on one address:

```sh
# from the repository root
yarn build:app:docker                 # writes excalidraw-app/build (no excalidraw.com tracking)
cd server && npm ci --omit=dev
HOST=0.0.0.0 PORT=3001 STATIC_DIR=../excalidraw-app/build API_TOKEN='a long random string' npm start
```

Put it behind a reverse proxy with HTTPS if other machines reach it (the login cookie is marked `Secure` when the request arrives over HTTPS). Stop it with Ctrl+C or `SIGTERM`; it finishes open requests, closes live connections and closes the database cleanly.

Live collaboration runs over a WebSocket on the same port (`/api/live`, see [LIVE.md](./LIVE.md)), so a reverse proxy must pass WebSocket upgrades for that path, keep the `Host` header (the server refuses sockets whose `Origin` does not match `Host` or `ALLOWED_ORIGINS`), and not time out idle sockets in under a minute (the server pings every 25 s). Caddy (`reverse_proxy localhost:3001`) and Traefik do this by default. nginx needs it spelled out:

```nginx
location /api/live {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 120s;
}
```

If the socket cannot connect, the app keeps working and picks up changes every few seconds instead.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3001` | Port to listen on. |
| `HOST` | `127.0.0.1` | Address to listen on. `0.0.0.0` to accept connections from other machines. |
| `DB_PATH` | `server/data/excalidraw.db` | The SQLite database file. The folder is created if needed. |
| `STATIC_DIR` | – | Folder with the built web app. If set, the server serves it, and any other page address (e.g. `/b/<id>`, or `/s/<token>` for a share link) gets its `index.html`. |
| `API_TOKEN` | – | If set, the API needs `Authorization: Bearer <token>` or the login cookie from `/auth/login`. Without it, anyone who can reach the server can read and change every board. Share links are the one exception: a link opens its own board without the token (see below). |
| `ALLOWED_ORIGINS` | – | Comma-separated list of other web origins allowed to call the API from a browser (CORS) and to open live sockets. Not needed for the app itself or for scripts. |

Request bodies are limited to 50 MB.

## The database

Everything is in the one file named by `DB_PATH` (default `server/data/excalidraw.db`, which git ignores). While the server runs, SQLite also keeps `excalidraw.db-wal` and `excalidraw.db-shm` next to it; recent changes may still be in the `-wal` file, so **do not copy just the `.db` file of a running server**.

Safe backups, even while the server is running:

```sh
sqlite3 server/data/excalidraw.db ".backup 'backup-$(date +%F).db'"
# or, without the sqlite3 tool, from Node:
node -e "new (require('node:sqlite').DatabaseSync)('server/data/excalidraw.db').exec(\"VACUUM INTO 'backup.db'\")"
```

To restore, stop the server and put the backup file in place of `excalidraw.db` (remove any old `-wal`/`-shm` files next to it). Alternatively, `GET /api/boards/:id/export` downloads any single board as a `.excalidraw` file that opens in any Excalidraw.

The schema version is kept in SQLite's `user_version`; a newer server upgrades an older database automatically on start.

## Using the API from scripts

```sh
API=http://localhost:3001/api
# with API_TOKEN set, add:  -H "Authorization: Bearer $API_TOKEN"

# create a board
BOARD=$(curl -s -X POST $API/boards -H 'Content-Type: application/json' \
  -d '{"name":"Roadmap"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).board.id')

# add a box with a label inside it, and an arrow pointing at it
curl -s -X POST $API/boards/$BOARD/elements -H 'Content-Type: application/json' -d '{"elements":[
  {"id":"box","type":"rectangle","x":0,"y":0,"width":220,"height":100,"backgroundColor":"#a5d8ff"},
  {"type":"text","text":"Ship v1","containerId":"box"},
  {"type":"arrow","x":-200,"y":50,"width":190,"height":0,"endBinding":{"elementId":"box"}}
]}'

# move the box (only the fields you change)
curl -s -X POST $API/boards/$BOARD/elements -H 'Content-Type: application/json' \
  -d '{"elements":[{"id":"box","x":40}]}'

# read the board, then only what changed since a rev
curl -s $API/boards/$BOARD/elements
curl -s "$API/boards/$BOARD/elements?since=1"

# add an image: upload the bytes, then place an image element that uses them
curl -s -X PUT $API/boards/$BOARD/files/logo -H 'Content-Type: image/png' --data-binary @logo.png
curl -s -X POST $API/boards/$BOARD/elements -H 'Content-Type: application/json' \
  -d '{"elements":[{"type":"image","fileId":"logo","x":300,"y":0,"width":128,"height":128}]}'

# copy a board; give a board a preview picture for the board picker
curl -s -X POST $API/boards/$BOARD/duplicate -H 'Content-Type: application/json' -d '{"name":"Roadmap v2"}'
curl -s -X PUT $API/boards/$BOARD/thumbnail -H 'Content-Type: image/png' --data-binary @preview.png

# delete an element, import a file, export a board
curl -s -X DELETE $API/boards/$BOARD/elements/box
curl -s -X POST $API/boards -H 'Content-Type: application/json' --data-binary @drawing.excalidraw
curl -s -OJ $API/boards/$BOARD/export
```

### Share links

A share link lets anyone who has it open one board without `API_TOKEN`: a `view` link can only look, an `edit` link can also draw. Creating and revoking links is the owner's job (so those two calls need the `Authorization` header when `API_TOKEN` is set); using a link needs nothing but the link.

```sh
# create a view link ("access":"edit" for one that may change the board)
TOKEN=$(curl -s -X POST $API/boards/$BOARD/shares -H 'Content-Type: application/json' \
  -d '{"access":"view"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).share.token')
echo "http://localhost:3001/s/$TOKEN"     # the page to send someone (when the server serves the web app)

# read the board through the link: no Authorization header needed
curl -s $API/shares/$TOKEN
curl -s "$API/shares/$TOKEN/elements?since=0"

# see the board's links, then revoke this one; from then on the link answers 404
curl -s $API/boards/$BOARD/shares
curl -s -X DELETE $API/shares/$TOKEN
```

A link stops working while its board is in the trash and is deleted with the board. More in [API.md](./API.md#share-links).

## Development

```sh
npm test           # node:test suites in test/ (temporary databases, no fixed ports)
npm run typecheck  # tsc --noEmit
```

Code layout: `src/index.ts` starts the server from the environment; `src/server.ts` puts the HTTP API and the live socket on one port; `src/app.ts` has the routes; `src/live.ts` the live rooms (WebSocket, fed by the store's change events); `src/store.ts` the database reads and writes; `src/elements.ts` the element defaults, validation and merge rule; `src/db.ts` the schema and migrations; `src/openapi.ts` the API description.
