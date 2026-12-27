End-to-end browser checks for the self-hosted Excalidraw (puppeteer-core + Chrome: CHROME=/path/to/chrome when it is not in the usual place).

They drive a SEPARATE test instance — never the real one on ports 3000/3001. Start it first:
  API: cd server && PORT=3201 DB_PATH=/tmp/verify-db/excalidraw.db node --disable-warning=ExperimentalWarning src/index.ts
  App: cd excalidraw-app && VITE_APP_API_PROXY_TARGET=http://localhost:3201 VITE_APP_DEV_OPEN_BROWSER=false VITE_APP_ENABLE_ESLINT=false ../node_modules/.bin/vite --port 3200
Setup once: cd e2e && npm install

They were written on Linux. On a Mac some checks fail because they press Ctrl where the app expects Cmd.

Run everything:   ./run-all.sh            (about 25 minutes; summary per script, details in /tmp/e2e-out/<name>.txt)
                  ./run-all.sh --mouse    (same, in a real Chrome window on a throw-away X display — see "Mouse or touch" below)
                  ./run-all.sh s17 s9     (only these)
Run one:          node s17.mjs            (prints PASS/FAIL lines, then console errors, failed requests and any request to an outside host)
Screenshots land in /tmp/e2e-shots (SHOTS=dir to change). Other ports: APP=http://host:port API=http://host:port/api.

What each script covers
  s1   "/" lands on a board; New board from the boards dialog; draw; status saving -> saved; reload
  s2   two tabs, edits through the API showing live, undo/redo, unload prompt      s2c  concurrent arrow-key moves in two tabs (ROUNDS=n)
  s4   images (drop a PNG)
  s5   rename in the header, tab title, background colour, second tab, dark theme, 1024 px
  s6   library
  s7   drawing left in the browser by plain Excalidraw: the dialog opens by itself once, Import / Not now
  s8   Import file in the dialog (good file, bad file); Open/drop a file INTO a board
  s9   trash, restore, delete forever (inline confirm), trashing the board you are on
  s10  offline: stops and restarts the API on 3201 — red notice, toast in a narrow window, recovery.  RUN ALONE
  s11  reload right after an edit
  s12  missing-board page; header layout from 770 to 1400 px; trashed board opened by its URL (notice + Restore), Library pinned open
  s13  shapes a tab cannot show (zero size) made through the API while it is open; empty text is refused by the API
  s14  moving your own shape (drag, arrow keys)          s15  text typing/editing, labels made through the API
  s16  landing: no boards -> exactly one new board; most recent; last viewed; last one trashed/deleted; /new; API down -> Try again.
       Moves every board to the trash for a moment (and restores them) and stops/starts the API — RUN ALONE
  s17  boards dialog: the four ways to open it, Escape / click outside, search + Enter, open by click, rename from a card,
       duplicate, download, New board from the main menu
  s18  preview pictures: made after drawing, refreshed when the dialog opens, for boards only ever touched through the API,
       "Empty", not stale after edits, upload rate, dark theme
  s19  header details: rename by Enter / Escape / click-away, empty and very long names, tooltip, phone width (main menu -> Boards…)
  s20  keyboard: Tab order and focus ring in the dialog, Enter on cards/actions, focus never lost, Escape always closes
  s21  leaving a board the instant after an edit (New board, another card, search + Enter): nothing lost, no "Leave site?" prompt
  s22  just opening and looking at a board does not change it (no write, same "edited" time); real edits still save
  s24  share links, the owner: Share button ("Share" / "Shared"), the dialog (new view / edit link, copy, turn off with the
       question in the row, Cancel), keyboard and focus (Escape, Tab, keys never reach the editor behind), main menu and
       command palette, mark on the card in the boards dialog, a dozen links, 1024 / 900 px, dark theme, board in the trash
  s25  a VIEW link in a fresh browser: board shows, owner's changes arrive live, no tools, ~25 ways of trying to change
       something (keys, paste, drop, menus, command palette) change nothing, the page only ever sends GETs to
       /api/shares/<token>…, export still works, nothing of the token is kept in the browser
  s26  an EDIT link next to the owner's tab: draw / move / delete / text / picture saved and live both ways, background colour,
       no renaming (header, export file names), no owner controls, library stays in the visitor's browser, unload prompt,
       preview picture, welcome screen on an empty board
  s27  share links over time: turned off while open (view; edit idle and mid-drawing) → red notice, no more requests;
       reload → "This link doesn't work any more."; trash and restore; deleted for good; duplicate has no links; expiry date
       (set in the test database); every kind of dead link answers alike (body, headers, timing)
  s28  what a token can reach (API + browser): random 43-character tokens; a view token cannot write by any request; an edit
       token cannot rename or touch another board; nothing deleted can be read through a link; no reply names the board id
       or another board; files; no Referer to other sites; addresses that are almost a share link
  s29  the same on a server WITH a password and the BUILT app (starts its own server on :3301, see the top of the file):
       without the password only /api/shares/<token>… and /s/<token> answer, path tricks, a visitor cannot turn links off,
       a visitor never meets the sign-in page on a link and always meets it elsewhere, the owner signs in and shares
  s30  deleting while visitors watch (visitors are only told THAT a shape was deleted, not what it was): gone for a view and
       an edit visitor, the edit visitor's later work brings nothing back, the owner's undo restores everything whole
  s31  live socket, protocol level (no browser): Origin checks, who may connect (share tokens, trash), hello rules, malformed
       frames, pointer relay normalised / rate-limited / size-capped, name+state flood folded, a view link can't save, deleted
       content never reaches share sockets (skeletons), gone on revoke / trash / delete, room limits (visitors can't lock the owner
       out), 51 MB frame
  s32  presence, three browsers (two owners + a view link): avatars come and go (join, tab closed, reload, network cut through a
       proxy), random names, "Your name…" live + kept after reload + HTML stays text, cursors (rate ~30/s, smooth, latency),
       selections, laser pointer, away when the tab is hidden
  s33  editing with three tabs at once (two owners + an edit link): latency drawing / dragging / typing, the same shape and
       different shapes at once, then 40 random edits per tab at once (draw, move, delete, undo/redo, group, z-order, duplicate,
       text, bound arrows, colour, resize) → every tab == server (ids, versions, order, content, bindings), no echo loop, a
       dropped picture loads everywhere.  SEED=n repeats a run, OPS=n edits per tab
  s34  robustness: a half-open live socket (silent, HTTP fine), the API restarted under three tabs, a tab offline 40 s, a hidden
       tab, two tabs of one browser, quick reloads (no ghosts), 700-shape paste with people present, a script writing over HTTP
       while people draw.  Stops and starts the API on 3201 — RUN ALONE
  s35  follow mode: click an avatar, view follows scroll/zoom (also a smaller window), the followed tab knows, unfollow with the
       badge, following each other, a chain, the followed one leaves
  s36  share links live in browsers: view visitor sees changes + cursors and can never write (no save frame, forced save → error),
       a flood from a view-link socket doesn't freeze the owner, edit visitor both ways, deletions reach visitors as skeletons
       (raw frames via CDP), edit link turned off while open, board to the trash / deleted while everyone looks
  s37  looks: avatar row for 1–6 people at 1400/1024/900 px, light + dark (no overlap, "+N"), the +N list, cursor labels, follow
       badge, "Your name…" dialog, a view visitor's screen, phone width. Screenshots s37-*.png
  s38  a tab in the background for MINUTES (default 7) stays in the room without flapping and is up to date on return  (slow)
  s39  live on a server WITH a password and the BUILT app (own server on :3302): owner sockets need the password or the login
       cookie, share sockets don't; two signed-in browsers and a visitor see each other
  shots-share.mjs  not a test: screenshots of everything about share links into /tmp/ux-share
  shots.mjs  not a test: screenshots for a look-over (light/dark, 1400/1024: editor, header, dialog, trash, error pages) into /tmp/ux

Mouse or touch
  Headless Chrome always answers "hover: none", like a touch screen, so in a plain run the boards dialog shows each card's
  actions as a row under the name. (The --blink-settings=primaryHoverType… switch does not change this in Chrome 131.)
  With E2E_HEADED=1 the scripts open a real window, where the actions appear when the mouse is over a card, as on a desktop:
     E2E_HEADED=1 xvfb-run -a -s "-screen 0 1600x1200x24" node s17.mjs
  lib.mjs cardAction() hovers the card first, so the same script works both ways.

Live collaboration helpers (lib.mjs)
  peersOf(page) (the collaborators a tab shows: name, state, pointer, selection), avatars(page), waitPeers(page, n)
  recordFrames(page) -> { sent, received, raw, sockets } every WebSocket frame of the page through CDP (each parsed frame has _t, _s)
  liveSocket(query, { headers, origin }) a raw socket from node: .hello(name), .send(obj), .next(type, ms), .closed, .status
  converge(pages, boardId) waits until every tab's "id:version" list equals the server's
  netProxy(port) a TCP proxy in front of the app for one browser: freeze({ ws, http }) silences connections the way a real
    network drop does (nothing is closed), thaw(), killAll(); Vite's hot-reload socket is never touched
Helpers (lib.mjs)
  launch, newPage (records console errors, failed requests, HTTP >= 400, outside hosts), api(path, opts)
  openBoard(page, id), land(page, '/' | '/new') -> board id, editorReady, boardIdOf
  status(page) -> 'saved' | 'saving' | 'offline' | 'error' (data-status of [data-testid="board-save-status"]), waitStatus, recordStatus/statusLog
  openDialog, closeDialog, waitDialogLoaded, cards, cardOf, cardSel, cardAction(page, id, title), toggleTrash, dialogError, clickButton
  findApi / stopApi / startApi (the API process on the test port only), shot(page, name)
  share links: makeShare(boardId, 'view' | 'edit'), listShares, revokeShare, openShare(page) (the owner's dialog), shareRows,
    shareButton, visit(browser, tokenOrPath, tag) -> { ctx, page, reqs } (a visitor in a browser context of their own, every
    /api request recorded), shareReady, pageMessage (the words of a full-page message), recordApi, writes(reqs),
    commandPalette(page, text), menuItems, dropFile, pasteText, sceneKey / serverKey, addImage, legacyFiles (behave like a
    browser without save/open windows: downloads and file inputs), downloadsOf / downloaded
Notes
  - A narrow window (860 px or less) has no header, so no status icon: openBoard/editorReady allow for that.
  - "requestfailed … /b/<id> net::ERR_ABORTED" after visiting "/" is the landing page redirecting twice in dev mode; 404/500 lines are
    expected in s10, s12 and s16 (they take the API away or open a board that does not exist).
  - The built app has no window.h (the dev build's test hook): helpers that read the scene (sceneElements, sceneKey, editorReady,
    shareReady) only work against the dev server; s29 shows how to test the built app without them.
  - A visitor's tab that learns its link is dead logs one 404 (and "This link doesn't work (any more)") — expected in s27.
  - Most scripts leave a board or two behind in the test database; s16 is the only one that needs it empty and handles that itself.
    (s24–s28 and s30 delete theirs at the end: lib.mjs remembers every board made through api() — removeMadeBoards().)
    With more than about 60 boards in the test database s20 "20f" fails: its Tab walk through the boards dialog stops after 300 keys.
Files: test.png (mkpng.mjs makes it), export.excalidraw / bad.excalidraw (import tests).
