# Live collaboration protocol (WebSocket)

One WebSocket per open board tab: `GET /api/live?board=<boardId>` (owner) or `GET /api/live?share=<token>` (share link visitor), upgraded to WebSocket on the same port as the API. Messages are JSON objects with a `type`.

## Connecting
- Owner: same auth as the API (API_TOKEN cookie or `Authorization: Bearer`; browsers send the login cookie with the upgrade). Share: the token is the credential (view or edit scope, same rules as the HTTP share routes). Unknown/revoked/trashed → the upgrade is refused with HTTP 404 (share) / 401 (no auth) / 404 (unknown board).
- Cross-site protection: if the request has an `Origin` header, its host must equal the request's `Host` (or be in ALLOWED_ORIGINS); otherwise refuse with 403.
- `?board=` and `?share=` together, or neither → 400. The owner connecting to a board in the trash → 404 (as for a share link). Any other path than `/api/live` does not upgrade (404). Refusals are plain HTTP replies with the API's JSON error body.
- Room limits (a refused socket is accepted and then closed with 4429, since browsers cannot read the status of a refused upgrade):
  - at most 20 sockets per board that have not said `hello` yet — counted for share links and for the owner apart, so visitors' idle sockets cannot keep the owner out; the 21st is closed at once;
  - at most 50 peers per board through share links: a share socket whose `hello` would be the 51st peer is closed with 4429 instead of `welcome`;
  - the owner's sockets are refused only when the room already has 100 peers.
- After connecting, the client sends `hello`; the server answers `welcome`. A connection that has not sent `hello` within 10 s is closed with 4400. Until its `hello` a connection is not a peer: it is not listed, and gets no `changes` or relayed messages.

## Client → server
- `{type:"hello", name: string (1–50 chars, trimmed), clientId: string (random per tab, ≤64 chars)}` — must be first; anything else before it → close 4400. A name longer than 50 characters (after trimming) is cut to 50, not refused; an empty name or a missing/too long clientId → 4400. The server keeps clientId but does not use it yet.
- `{type:"save", reqId: string, elements: [...]}` — exactly the body of `POST …/elements` (same validation, merge rule, scope: view links → error). Reply `{type:"saved", reqId, rev, results, stale}` (same shapes as the HTTP reply, stale skeletonised for share scopes) or `{type:"error", reqId, code, message}` (same codes as HTTP: bad_request, forbidden, not_found, payload_too_large; internal_error if the server fails). `reqId` is echoed exactly as sent. Before each save the server checks again that the link (share connections) and the board are still usable; if not, the answer is `gone` instead.
- `{type:"pointer", x, y, tool: "pointer"|"laser", button: "up"|"down", selectedElementIds: {id:true,...}}` — ephemeral, relayed to the room, never stored. Server may drop if sent faster than ~60/s. A pointer frame over 16 KB is dropped whole. Relayed in normalised form: x and y must be numbers (else the message is dropped), tool is "laser" or else "pointer", button "down" or else "up", selectedElementIds keeps only entries that are `true`, with ids of at most 64 characters, and at most 1000 of them. Pointer messages are skipped for a recipient that has more than 1 MB of unsent data.
- `{type:"state", userState: "active"|"away"|"idle"}` — relayed.
- `{type:"follow", target: peerId, following: boolean}` — "I start/stop following peer X"; relayed to X only as `{type:"followers", peerIds:[...]}` (the peers currently following X; sent to X whenever that set changes, also when a follower leaves). A peer follows at most one peer: following another replaces the first (both are told). Following yourself or an unknown peerId is ignored; so is `following:false` for a peer you don't follow. When the followed peer leaves, its followers simply stop following (they see `peer-left`).
- `{type:"bounds", sceneBounds: [x1,y1,x2,y2]}` — the sender's visible area (exactly 4 finite numbers, else ignored); relayed only to peers currently following the sender as `{type:"bounds", from, sceneBounds}`. Shares the pointer rate limit.
- `{type:"name", name}` — change display name (same trimming as hello; empty is ignored); relayed as `peer-updated`. `state` with an unknown value is ignored; `state`/`name` that change nothing are not relayed.
- Rate limit for `name`, `state` and `follow`: 10/s per connection with bursts of 20. Name and state changes beyond it are not lost but folded: the latest name+state goes out as one `peer-updated` when the next slot frees up (nothing, if it ended where it started). `follow` messages beyond it are dropped.
- `{type:"ping"}` — app-level heartbeat (only after hello; before it, like anything else, it closes 4400). The server answers `{type:"pong"}` to that connection only, at once. Browsers cannot see the protocol-level pings, so the app pings every 20 s and treats a ping that gets no answer within about 15 s (checked at the next 20 s tick) as a dead connection (then reconnects). Pings have their own rate limit (1/s, bursts of 5) so that other messages can never use up a pong; a client pinging at most once every 5 s is always answered.
- Messages over 50 MB → close 1009. Unknown types, and after hello anything that is not a JSON object → ignored.

## Server → client
- `{type:"welcome", peerId, slot, rev, access: "owner"|"view"|"edit", peers:[{peerId, name, userState, slot}]}` — peerId is server-assigned (short random), the room's current members excluding yourself.
- `{type:"peer-joined", peer:{peerId,name,userState,slot}}`, `{type:"peer-left", peerId}`, `{type:"peer-updated", peer:{peerId,name,userState,slot}}`.
- `slot` (in welcome for yourself, and in every peer object): a colour slot, so every viewer gives each peer the same, clearly different colour. It is the lowest whole number ≥ 0 that no other peer of the room had when this one said hello; it stays the same while the connection lasts and is free again after it leaves (a reconnect may get a different slot).
- `{type:"pointer", from: peerId, x, y, tool, button, selectedElementIds}`.
- `{type:"changes", rev, elements:[...], appState?: {...}, name?: string}` — pushed to every connection in the room after ANY successful write to the board, however it came in (socket save, HTTP POST/PATCH/DELETE element, a script, another share link): the elements written (stored copies; tombstones skeletonised for share-scoped recipients exactly like the HTTP share routes; nothing for files), `appState` when settings changed, `name` when renamed. A settings change or rename (PATCH) comes as `{type:"changes", rev, elements: [], appState?, name?}`; `appState` is the board's whole stored settings object, and a rename alone does not bump `rev` (so `rev` is the current one). A write that changed nothing (all stale/unchanged, a PATCH with the same values) sends nothing. Not sent back to the connection whose `save` caused it. `rev` = the board rev after that write.
- `{type:"followers", peerIds}`, `{type:"bounds", from, sceneBounds}` (see above).
- `{type:"pong"}` — the answer to `ping`.
- `{type:"gone", reason: "deleted"|"trashed"|"link-revoked"}` then close 4404 — when the board is deleted/trashed or (for share connections) their link is revoked/expires.
- Server pings every 25 s; connections that don't pong within 60 s are closed (any message counts as a sign of life too). The same round re-checks share links, so an expired link is dropped within about 25 s.
- Server shutdown (SIGTERM/SIGINT): every socket is closed with 1001.

## Close codes
| code | meaning |
|---|---|
| 1001 | server shutting down |
| 1009 | message too big (over 50 MB) |
| 4400 | no/invalid `hello`, or none within 10 s |
| 4404 | after `gone`: board deleted/trashed, or link revoked/expired |
| 4429 | too many connections to this board (see Room limits above) |

## Notes
- The database stays the only source of truth: a room has no state besides who is connected. Clients that reconnect catch up with `GET …/elements?since=<last rev>`.
- Rooms are per board; owner and share connections to the same board are in the same room.
