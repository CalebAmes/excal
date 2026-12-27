# excal

excal is [Excalidraw](https://github.com/excalidraw/excalidraw) with a server you run yourself. Your boards live in one SQLite file on your machine instead of in one browser.

This is an unofficial fork of Excalidraw v0.18.1 and is not affiliated with the Excalidraw team. The editor is their work. If you want hosted boards or a company behind it, use [Excalidraw+](https://plus.excalidraw.com).

![A board in excal](docs/board.webp)

## What it adds

- **Boards.** You can have as many as you like, each with an address. There is a picker with previews, search, and a trash.
- **Saving to your server.** Changes are saved within about two seconds, along with images and the shape library.
- **Live collaboration.** Everyone who has a board open sees the same thing, with cursors and names. There is no session to start.
- **Share links.** A link can be view only or allow edits. It opens that one board and nothing else, and you can turn it off.
- **An API.** A script or an agent can do anything the app can do. It is described in [server/API.md](server/API.md).

It does not send anything to excalidraw.com. Their collaboration rooms, share links, analytics, and font CDN are switched off.

## Run it

With Docker:

```sh
git clone https://github.com/CalebAmes/excal.git
cd excal
echo "API_TOKEN=$(openssl rand -hex 24)" > .env
docker compose up -d --build
```

Then open http://localhost:8080 and sign in with the token. Without `API_TOKEN` there is no password, and anyone who can reach the port can read and change every board. The build needs about 4 GB of memory.

Everything is in `/data/excalidraw.db` in the `excalidraw-data` volume. [server/README.md](server/README.md) shows how to back it up while it is running.

To put it on a home server with an https address on your tailnet, copy `deploy/local.env.example` to `deploy/local.env`, fill it in, and run `deploy/deploy.sh <tag>`. [deploy/compose.yml](deploy/compose.yml) explains the first sign-in to Tailscale.

## Draw from a script

```sh
curl -X POST http://localhost:8080/api/boards \
  -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @diagram.excalidraw
```

That makes a board from an Excalidraw file. The board in the screenshot was made this way.

## Work on it

You need Node 22.18 or newer and Yarn 1.

```sh
yarn install
(cd server && npm install && npm run dev)    # the API, on port 3001
yarn start                                    # the app, on port 3000, in another terminal
```

The server has tests (`cd server && npm test`) and the browser tests are described in [e2e/README.txt](e2e/README.txt). [HOW-IT-WORKS.md](HOW-IT-WORKS.md) covers how saving, share links, and collaboration work, and the known gaps.

## License

[MIT](LICENSE), the same as Excalidraw. The original copyright is theirs.
