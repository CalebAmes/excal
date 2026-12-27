import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { WebSocket } from "ws";
import { openDatabase } from "../src/db.ts";
import { sessionValue, SESSION_COOKIE } from "../src/auth.ts";
import { startServer } from "../src/server.ts";
import type { ServerOptions } from "../src/server.ts";
import { fullElement } from "./helpers.ts";

type Msg = Record<string, any>;

/** A real server on a free port and a temp database, closed when the test file finishes. */
async function liveSetup(opts: Partial<ServerOptions> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "excalidraw-live-test-"));
  const db = openDatabase(path.join(dir, "test.db"));
  let port = 0;
  const srv = await new Promise<ReturnType<typeof startServer>>((resolve) => {
    const s = startServer({ db, port: 0, host: "127.0.0.1", ...opts }, (info) => {
      port = info.port;
      resolve(s);
    });
  });
  after(async () => {
    await srv.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = () => `http://127.0.0.1:${port}`;
  const auth: Record<string, string> = opts.apiToken ? { Authorization: `Bearer ${opts.apiToken}` } : {};

  async function call(method: string, url: string, body?: unknown) {
    const res = await fetch(base() + url, {
      method,
      headers: { ...auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get("Content-Type") || "";
    return { status: res.status, data: (type.includes("json") ? await res.json() : await res.text()) as any };
  }
  async function newBoard(body: unknown = {}) {
    const r = await call("POST", "/api/boards", body);
    assert.equal(r.status, 201);
    return r.data.board.id as string;
  }
  async function newShare(boardId: string, access: "view" | "edit") {
    return (await call("POST", `/api/boards/${boardId}/shares`, { access })).data.share.token as string;
  }

  /** Opens a socket; resolves with a Client, or with the refusal's HTTP status. */
  function open(query: string, headers: Record<string, string> = auth, wsOpts: Record<string, unknown> = {}) {
    return new Promise<Client | { status: number; body: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/live?${query}`, { headers, ...wsOpts });
      const client = new Client(ws);
      ws.on("open", () => resolve(client));
      ws.on("unexpected-response", (_req, res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      ws.on("error", reject);
    });
  }
  async function connect(query: string, headers?: Record<string, string>, wsOpts?: Record<string, unknown>) {
    const c = await open(query, headers, wsOpts);
    if (!(c instanceof Client)) throw new Error(`refused with ${c.status}: ${c.body}`);
    return c;
  }
  /** Connects and says hello; resolves once welcome arrived. */
  async function join(query: string, name = "Someone", headers?: Record<string, string>) {
    const c = await connect(query, headers);
    c.send({ type: "hello", name, clientId: Math.random().toString(36).slice(2) });
    c.welcome = await c.next("welcome");
    return c;
  }
  return { srv, db, base, call, newBoard, newShare, open, connect, join, port: () => port };
}

class Client {
  ws: WebSocket;
  queue: Msg[] = [];
  waiters: (() => void)[] = [];
  closed: { code: number; reason: string } | null = null;
  welcome: Msg = {};
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (d) => {
      this.queue.push(JSON.parse(String(d)));
      this.wake();
    });
    ws.on("close", (code, reason) => {
      this.closed = { code, reason: String(reason) };
      this.wake();
    });
    ws.on("error", () => {});
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }
  private changed(ms: number) {
    return new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), ms);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve(true);
      });
    });
  }
  send(msg: unknown) {
    this.ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  /** The next message of this type (earlier ones of other types stay queued). */
  async next(type: string, ms = 2000): Promise<Msg> {
    const end = Date.now() + ms;
    for (;;) {
      const i = this.queue.findIndex((m) => m.type === type);
      if (i >= 0) return this.queue.splice(i, 1)[0];
      if (this.closed) throw new Error(`closed (${this.closed.code}) while waiting for ${type}`);
      if (!(await this.changed(end - Date.now()))) {
        throw new Error(`no ${type} within ${ms} ms; queue: ${JSON.stringify(this.queue).slice(0, 300)}`);
      }
    }
  }
  /** Asserts no message of this type arrives within ms. */
  async none(type: string, ms = 150) {
    await new Promise((r) => setTimeout(r, ms));
    assert.equal(this.queue.filter((m) => m.type === type).length, 0, `unexpected ${type}: ${JSON.stringify(this.queue)}`);
  }
  async waitClosed(ms = 2000) {
    const end = Date.now() + ms;
    while (!this.closed) {
      if (!(await this.changed(end - Date.now()))) throw new Error("not closed");
    }
    return this.closed;
  }
  close() {
    this.ws.close();
  }
}

const rect = (id: string, version = 1, extra: Record<string, unknown> = {}) =>
  fullElement(id, version, version * 1000, extra);

// --- handshake and access ------------------------------------------------------

test("handshake: owner without API_TOKEN; share links; unknown board, dead link, bad requests", async () => {
  const t = await liveSetup();
  const id = await t.newBoard({ name: "B" });
  const owner = await t.join(`board=${id}`, "Owner");
  assert.equal(owner.welcome.access, "owner");
  assert.equal(owner.welcome.rev, 0);
  assert.deepEqual(owner.welcome.peers, []);
  assert.match(owner.welcome.peerId, /^[\w-]{4,}$/);

  const view = await t.join(`share=${await t.newShare(id, "view")}`);
  assert.equal(view.welcome.access, "view");
  const edit = await t.join(`share=${await t.newShare(id, "edit")}`);
  assert.equal(edit.welcome.access, "edit");

  assert.equal(((await t.open("board=nope")) as any).status, 404);
  const dead = (await t.open("share=not-a-token")) as any;
  assert.equal(dead.status, 404);
  assert.equal(JSON.parse(dead.body).error.code, "not_found");
  assert.equal(((await t.open("")) as any).status, 400);
  assert.equal(((await t.open(`board=${id}&share=x`)) as any).status, 400);

  // other paths do not upgrade
  const other = await new Promise<number>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${t.port()}/api/boards`);
    ws.on("unexpected-response", (_q, res) => resolve(res.statusCode!));
    ws.on("error", () => resolve(-1));
  });
  assert.equal(other, 404);

  // a revoked link and a trashed board refuse new connections
  const token = await t.newShare(id, "edit");
  await t.call("DELETE", `/api/shares/${token}`);
  assert.equal(((await t.open(`share=${token}`)) as any).status, 404);
  const id2 = await t.newBoard();
  const token2 = await t.newShare(id2, "view");
  await t.call("DELETE", `/api/boards/${id2}`);
  assert.equal(((await t.open(`share=${token2}`)) as any).status, 404);
  assert.equal(((await t.open(`board=${id2}`)) as any).status, 404);
  [owner, view, edit].forEach((c) => c.close());
});

test("handshake with API_TOKEN: bearer or login cookie for the owner, share links need neither", async () => {
  const t = await liveSetup({ apiToken: "s3cret" });
  const id = await t.newBoard();
  assert.equal(((await t.open(`board=${id}`, {})) as any).status, 401);
  assert.equal(((await t.open(`board=${id}`, { Authorization: "Bearer wrong" })) as any).status, 401);
  assert.equal(((await t.open("board=nope", {})) as any).status, 401, "no board ids are confirmed without auth");
  const bearer = await t.join(`board=${id}`, "A", { Authorization: "Bearer s3cret" });
  assert.equal(bearer.welcome.access, "owner");
  const cookie = await t.join(`board=${id}`, "B", { Cookie: `x=1; ${SESSION_COOKIE}=${sessionValue("s3cret")}` });
  assert.equal(cookie.welcome.access, "owner");
  assert.equal(((await t.open(`board=${id}`, { Cookie: `${SESSION_COOKIE}=wrong` })) as any).status, 401);
  const link = await t.join(`share=${await t.newShare(id, "view")}`, "V", {});
  assert.equal(link.welcome.access, "view");
  [bearer, cookie, link].forEach((c) => c.close());
});

test("origin check: same host or ALLOWED_ORIGINS only", async () => {
  const t = await liveSetup({ allowedOrigins: ["http://app.example"] });
  const id = await t.newBoard();
  const host = `127.0.0.1:${t.port()}`;
  const same = await t.join(`board=${id}`, "A", { Origin: `http://${host}` });
  const listed = await t.join(`board=${id}`, "B", { Origin: "http://app.example" });
  const bad = (await t.open(`board=${id}`, { Origin: "http://evil.example" })) as any;
  assert.equal(bad.status, 403);
  assert.equal(((await t.open(`board=${id}`, { Origin: "null" })) as any).status, 403);
  const token = await t.newShare(id, "edit");
  assert.equal(((await t.open(`share=${token}`, { Origin: `http://evil.example` })) as any).status, 403);
  same.close();
  listed.close();
});

test("hello must come first, with a name and a clientId; names are trimmed and cut to 50", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.connect(`board=${id}`);
  a.send({ type: "pointer", x: 1, y: 1 });
  assert.equal((await a.waitClosed()).code, 4400);
  const b = await t.connect(`board=${id}`);
  b.send({ type: "hello", name: "   ", clientId: "c" });
  assert.equal((await b.waitClosed()).code, 4400);
  const c = await t.connect(`board=${id}`);
  c.send("not json");
  assert.equal((await c.waitClosed()).code, 4400);
  const d = await t.connect(`board=${id}`);
  d.send({ type: "hello", name: "x", clientId: "c".repeat(65) });
  assert.equal((await d.waitClosed()).code, 4400);

  const e = await t.join(`board=${id}`, "  " + "n".repeat(80) + "  ");
  const f = await t.join(`board=${id}`, "F");
  assert.equal(f.welcome.peers[0].name, "n".repeat(50));
  e.close();
  f.close();
});

test("hello timeout closes silent connections", async () => {
  const t = await liveSetup({ live: { helloTimeout: 100 } });
  const id = await t.newBoard();
  const a = await t.connect(`board=${id}`);
  assert.equal((await a.waitClosed()).code, 4400);
});

// --- presence ----------------------------------------------------------------------

test("presence: welcome lists peers; peer-joined, peer-updated (state, name), peer-left", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`, "Ann");
  const b = await t.join(`share=${await t.newShare(id, "view")}`, "Bob");
  assert.deepEqual(b.welcome.peers, [{ peerId: a.welcome.peerId, name: "Ann", userState: "active", slot: 0 }]);
  const joined = await a.next("peer-joined");
  assert.deepEqual(joined.peer, { peerId: b.welcome.peerId, name: "Bob", userState: "active", slot: 1 });

  b.send({ type: "state", userState: "away" });
  assert.deepEqual((await a.next("peer-updated")).peer, { peerId: b.welcome.peerId, name: "Bob", userState: "away", slot: 1 });
  b.send({ type: "state", userState: "sleeping" }); // invalid: ignored
  b.send({ type: "name", name: "  Bobby " });
  assert.deepEqual((await a.next("peer-updated")).peer, { peerId: b.welcome.peerId, name: "Bobby", userState: "away", slot: 1 });
  await b.none("peer-updated");
  b.send({ type: "no-such-type" }); // ignored, connection stays
  b.close();
  assert.equal((await a.next("peer-left")).peerId, b.welcome.peerId);

  // a board's room is only that board
  const other = await t.newBoard();
  const c = await t.join(`board=${other}`, "Cy");
  assert.deepEqual(c.welcome.peers, []);
  await a.none("peer-joined");
  a.close();
  c.close();
});

test("colour slots: lowest free number at join, stable while connected, freed on leave, per room", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`, "A");
  const b = await t.join(`share=${await t.newShare(id, "view")}`, "B");
  const c = await t.join(`board=${id}`, "C");
  assert.deepEqual([a.welcome.slot, b.welcome.slot, c.welcome.slot], [0, 1, 2]);
  assert.deepEqual(c.welcome.peers.map((p: Msg) => [p.name, p.slot]), [["A", 0], ["B", 1]]);
  assert.equal((await a.next("peer-joined")).peer.slot, 1);
  assert.equal((await a.next("peer-joined")).peer.slot, 2);
  b.close();
  await a.next("peer-left");
  await c.next("peer-left");
  // the freed slot is taken by the next one; the others keep theirs
  const d = await t.join(`board=${id}`, "D");
  assert.equal(d.welcome.slot, 1);
  assert.deepEqual(d.welcome.peers.map((p: Msg) => [p.name, p.slot]).sort(), [["A", 0], ["C", 2]]);
  assert.equal((await c.next("peer-joined")).peer.slot, 1);
  const e = await t.join(`board=${id}`, "E");
  assert.equal(e.welcome.slot, 3);
  // slots stay on updates
  a.send({ type: "name", name: "A2" });
  assert.deepEqual((await c.next("peer-updated")).peer.slot, 0);
  // another board counts from 0
  const other = await t.join(`board=${await t.newBoard()}`, "O");
  assert.equal(other.welcome.slot, 0);
  [a, c, d, e, other].forEach((x) => x.close());
});

// --- saving and changes ------------------------------------------------------------------

test("save: saved to the sender, changes to the others (not back to the sender)", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`, "A");
  const b = await t.join(`board=${id}`, "B");
  const e = await t.join(`share=${await t.newShare(id, "edit")}`, "E");

  a.send({ type: "save", reqId: "r1", elements: [rect("r1", 1)] });
  const saved = await a.next("saved");
  assert.deepEqual(saved, { type: "saved", reqId: "r1", rev: 1, results: [{ id: "r1", status: "created" }], stale: [] });
  for (const c of [b, e]) {
    const ch = await c.next("changes");
    assert.equal(ch.rev, 1);
    assert.equal(ch.elements.length, 1);
    assert.equal(ch.elements[0].id, "r1");
    assert.equal(ch.elements[0].version, 1);
  }
  await a.none("changes");

  // a share link's edit goes to the owner
  e.send({ type: "save", reqId: 7, elements: [rect("r1", 2, { x: 50 })] });
  assert.equal((await e.next("saved")).rev, 2);
  const ch = await a.next("changes");
  assert.equal(ch.elements[0].x, 50);
  await b.next("changes");
  await e.none("changes");

  // stale: the stored copy comes back in saved.stale, nothing changed, no changes pushed
  b.send({ type: "save", reqId: "old", elements: [rect("r1", 1)] });
  const st = await b.next("saved");
  assert.equal(st.rev, 2);
  assert.deepEqual(st.results, [{ id: "r1", status: "stale" }]);
  assert.equal(st.stale[0].version, 2);
  await a.none("changes");

  // invalid saves: same codes as HTTP, nothing written
  b.send({ type: "save", reqId: "bad", elements: [{ id: "x" }] });
  const err = await b.next("error");
  assert.equal(err.reqId, "bad");
  assert.equal(err.code, "bad_request");
  b.send({ type: "save", reqId: "noel" });
  assert.equal((await b.next("error")).code, "bad_request");
  b.send({ type: "save", reqId: "notarray", elements: {} });
  assert.equal((await b.next("error")).code, "bad_request");
  await a.none("changes");

  // what the sockets saw is what the database has
  const r = await t.call("GET", `/api/boards/${id}/elements`);
  assert.equal(r.data.rev, 2);
  assert.equal(r.data.elements[0].x, 50);
  [a, b, e].forEach((c) => c.close());
});

test("a view link cannot save", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const owner = await t.join(`board=${id}`);
  const v = await t.join(`share=${await t.newShare(id, "view")}`);
  v.send({ type: "save", reqId: "x", elements: [rect("v", 1)] });
  const err = await v.next("error");
  assert.deepEqual([err.reqId, err.code], ["x", "forbidden"]);
  await owner.none("changes");
  assert.equal((await t.call("GET", `/api/boards/${id}/elements`)).data.rev, 0);
  owner.close();
  v.close();
});

test("HTTP writes (scripts) are pushed to every connection: POST, PATCH settings, rename, DELETE element", async () => {
  const t = await liveSetup();
  const id = await t.newBoard({ name: "Before" });
  const token = await t.newShare(id, "edit");
  const a = await t.join(`board=${id}`);
  const v = await t.join(`share=${await t.newShare(id, "view")}`);

  await t.call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "box", type: "rectangle", x: 1 }] });
  for (const c of [a, v]) {
    const ch = await c.next("changes");
    assert.equal(ch.rev, 1);
    assert.equal(ch.elements[0].id, "box");
    assert.equal(ch.appState, undefined);
  }

  await t.call("PATCH", `/api/boards/${id}`, { appState: { viewBackgroundColor: "#ffeeee" } });
  for (const c of [a, v]) {
    const ch = await c.next("changes");
    assert.equal(ch.rev, 2);
    assert.deepEqual(ch.elements, []);
    assert.equal(ch.appState.viewBackgroundColor, "#ffeeee");
    assert.equal(ch.name, undefined);
  }

  await t.call("PATCH", `/api/boards/${id}`, { name: "After" });
  for (const c of [a, v]) {
    const ch = await c.next("changes");
    assert.equal(ch.name, "After");
    assert.equal(ch.appState, undefined);
    assert.equal(ch.rev, 2); // renaming does not change the rev
  }
  // a PATCH that changes nothing sends nothing
  await t.call("PATCH", `/api/boards/${id}`, { name: "After" });
  await a.none("changes");

  // an edit link's HTTP writes too
  await t.call("PATCH", `/api/shares/${token}`, { appState: { gridModeEnabled: true } });
  assert.equal((await a.next("changes")).appState.gridModeEnabled, true);
  await v.next("changes");

  await t.call("DELETE", `/api/boards/${id}/elements/box`);
  const ch = await a.next("changes");
  assert.equal(ch.elements[0].isDeleted, true);
  assert.equal((await v.next("changes")).elements[0].isDeleted, true);
  a.close();
  v.close();
});

test("tombstones: share connections get skeletons, the owner full elements", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const owner = await t.join(`board=${id}`);
  const v = await t.join(`share=${await t.newShare(id, "view")}`);
  const e = await t.join(`share=${await t.newShare(id, "edit")}`);
  await t.call("POST", `/api/boards/${id}/elements`, {
    elements: [
      { id: "box", type: "rectangle", link: "https://secret.example" },
      { id: "label", type: "text", text: "Secret words", containerId: "box" },
    ],
  });
  for (const c of [owner, v, e]) await c.next("changes");

  // deleting the box deletes its text too
  owner.send({ type: "save", reqId: "d", elements: [{ id: "box", isDeleted: true }] });
  await owner.next("saved");
  const skeletons = (await t.call("GET", `/api/shares/${await t.newShare(id, "view")}/elements?since=1`)).data.elements;
  for (const c of [v, e]) {
    const ch = await c.next("changes");
    assert.deepEqual(
      [...ch.elements].sort((x: Msg, y: Msg) => x.id.localeCompare(y.id)),
      [...skeletons].sort((x: Msg, y: Msg) => x.id.localeCompare(y.id)),
    );
    const text = JSON.stringify(ch);
    assert.ok(!text.includes("Secret words") && !text.includes("secret.example"), text);
    assert.ok(ch.elements.every((el: Msg) => el.isDeleted === true));
  }
  // the owner (here through HTTP DELETE, so the owner's socket gets it too) sees full content
  const owner2 = await t.join(`board=${id}`);
  await t.call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "t2", type: "text", text: "Hidden later" }] });
  await owner2.next("changes");
  await t.call("DELETE", `/api/boards/${id}/elements/t2`);
  const full = await owner2.next("changes");
  assert.equal(full.elements[0].text, "Hidden later");
  assert.equal(full.elements[0].isDeleted, true);
  await v.next("changes"); // t2 created: a view link sees the live text
  const vis = await v.next("changes"); // t2 deleted: only the skeleton
  assert.equal(vis.elements[0].isDeleted, true);
  assert.ok(!JSON.stringify(vis).includes("Hidden later"));

  // stale copies in saved are skeletons for share links as well
  e.send({ type: "save", reqId: "s", elements: [rect("t2", 1, { type: "text", text: "x" })] });
  const saved = await e.next("saved");
  assert.equal(saved.results[0].status, "stale");
  assert.ok(!JSON.stringify(saved).includes("Hidden later"));
  [owner, owner2, v, e].forEach((c) => c.close());
});

// --- ephemeral messages ----------------------------------------------------------------

test("pointer and selection are relayed to the room, never stored", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const b = await t.join(`share=${await t.newShare(id, "view")}`);
  b.send({ type: "pointer", x: 10, y: 20.5, tool: "laser", button: "down", selectedElementIds: { e1: true, e2: false }, extra: "dropped" });
  const p = await a.next("pointer");
  assert.deepEqual(p, {
    type: "pointer",
    from: b.welcome.peerId,
    x: 10,
    y: 20.5,
    tool: "laser",
    button: "down",
    selectedElementIds: { e1: true },
  });
  await b.none("pointer");
  b.send({ type: "pointer", x: "nope", y: 1 });
  await a.none("pointer");
  assert.equal((await t.call("GET", `/api/boards/${id}/elements`)).data.rev, 0);
  a.close();
  b.close();
});

test("pointer messages faster than the cap are dropped", async () => {
  const t = await liveSetup({ live: { pointerRate: 5 } });
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const b = await t.join(`board=${id}`);
  for (let i = 0; i < 30; i++) b.send({ type: "pointer", x: i, y: 0, tool: "pointer", button: "up", selectedElementIds: {} });
  await new Promise((r) => setTimeout(r, 300));
  const got = a.queue.filter((m) => m.type === "pointer").length;
  assert.ok(got >= 5 && got <= 8, `got ${got} pointer messages`);
  a.close();
  b.close();
});

test("follow: the target gets the list of followers; bounds go only to followers", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const leader = await t.join(`board=${id}`, "Leader");
  const f1 = await t.join(`board=${id}`, "F1");
  const f2 = await t.join(`share=${await t.newShare(id, "view")}`, "F2");
  const other = await t.join(`board=${id}`, "Other");
  const L = leader.welcome.peerId;

  f1.send({ type: "follow", target: L, following: true });
  assert.deepEqual((await leader.next("followers")).peerIds, [f1.welcome.peerId]);
  f2.send({ type: "follow", target: L, following: true });
  assert.deepEqual([...(await leader.next("followers")).peerIds].sort(), [f1.welcome.peerId, f2.welcome.peerId].sort());

  leader.send({ type: "bounds", sceneBounds: [0, 0, 800, 600] });
  for (const f of [f1, f2]) assert.deepEqual(await f.next("bounds"), { type: "bounds", from: L, sceneBounds: [0, 0, 800, 600] });
  await other.none("bounds");
  await leader.none("bounds");
  await other.none("followers");
  leader.send({ type: "bounds", sceneBounds: [0, 0, "x", 1] }); // invalid: ignored
  await f1.none("bounds");

  f1.send({ type: "follow", target: L, following: false });
  assert.deepEqual((await leader.next("followers")).peerIds, [f2.welcome.peerId]);
  leader.send({ type: "bounds", sceneBounds: [1, 1, 2, 2] });
  await f2.next("bounds");
  await f1.none("bounds");

  // a follower that leaves is taken off the list
  f2.close();
  assert.deepEqual((await leader.next("followers")).peerIds, []);
  // following oneself or an unknown peer does nothing
  other.send({ type: "follow", target: other.welcome.peerId, following: true });
  other.send({ type: "follow", target: "nobody", following: true });
  await other.none("followers");
  [leader, f1, other].forEach((c) => c.close());
});

test("app-level ping: pong to the sender only; floods are capped, a normal heartbeat never is", async () => {
  const t = await liveSetup({ live: { controlRate: 10 } });
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const b = await t.join(`board=${id}`);
  a.send({ type: "ping" });
  assert.deepEqual(await a.next("pong"), { type: "pong" });
  await b.none("pong");
  // a name flood empties the control bucket, pings still get answered
  for (let i = 0; i < 100; i++) a.send({ type: "name", name: "N" + (i % 2) });
  await new Promise((r) => setTimeout(r, 1100));
  a.send({ type: "ping" });
  await a.next("pong");
  // a ping flood gets a few pongs, not one per ping
  a.queue.length = 0;
  for (let i = 0; i < 200; i++) a.send({ type: "ping" });
  await new Promise((r) => setTimeout(r, 300));
  const pongs = a.queue.filter((m) => m.type === "pong").length;
  assert.ok(pongs >= 1 && pongs <= 6, `${pongs} pongs`);
  // a ping before hello is not a hello: 4400
  const c = await t.connect(`board=${id}`);
  c.send({ type: "ping" });
  assert.equal((await c.waitClosed()).code, 4400);
  a.close();
  b.close();
});

// --- the room goes away ----------------------------------------------------------------

test("revoking a link, trashing or deleting the board: gone, then close 4404", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const t1 = await t.newShare(id, "edit");
  const t2 = await t.newShare(id, "view");
  const owner = await t.join(`board=${id}`);
  const s1 = await t.join(`share=${t1}`);
  const s2 = await t.join(`share=${t2}`);
  await owner.next("peer-joined");
  await owner.next("peer-joined");

  await t.call("DELETE", `/api/shares/${t1}`);
  assert.deepEqual(await s1.next("gone"), { type: "gone", reason: "link-revoked" });
  assert.equal((await s1.waitClosed()).code, 4404);
  assert.equal((await owner.next("peer-left")).peerId, s1.welcome.peerId);
  await s2.none("gone");

  await t.call("DELETE", `/api/boards/${id}`);
  for (const c of [owner, s2]) {
    assert.equal((await c.next("gone")).reason, "trashed");
    assert.equal((await c.waitClosed()).code, 4404);
  }

  await t.call("POST", `/api/boards/${id}/restore`);
  const again = await t.join(`board=${id}`);
  await t.call("DELETE", `/api/boards/${id}?permanent=true`);
  assert.equal((await again.next("gone")).reason, "deleted");
  assert.equal((await again.waitClosed()).code, 4404);
});

test("an expired link is dropped at the next keep-alive round", async () => {
  const t = await liveSetup({ live: { pingInterval: 50 } });
  const id = await t.newBoard();
  const token = await t.newShare(id, "edit");
  const s = await t.join(`share=${token}`);
  t.db.prepare("UPDATE share_links SET expires_at = ? WHERE token = ?").run(new Date(Date.now() - 1000).toISOString(), token);
  assert.equal((await s.next("gone")).reason, "link-revoked");
  assert.equal((await s.waitClosed()).code, 4404);
});

// --- limits --------------------------------------------------------------------------------

/** Connects and says hello, resolving with the close code if refused, else the client. */
async function tryJoin(t: Awaited<ReturnType<typeof liveSetup>>, query: string) {
  const c = await t.connect(query);
  c.send({ type: "hello", name: "N", clientId: Math.random().toString(36).slice(2) });
  try {
    c.welcome = await c.next("welcome");
    return c;
  } catch {
    return (await c.waitClosed()).code;
  }
}

test("connection cap per board: share visitors over the cap get 4429, the owner still gets in", async () => {
  const t = await liveSetup({ live: { maxPerBoard: 3 } });
  const id = await t.newBoard();
  const token = await t.newShare(id, "view");
  const list = [await t.join(`share=${token}`), await t.join(`share=${token}`), await t.join(`share=${token}`)];
  assert.equal(await tryJoin(t, `share=${token}`), 4429);
  // the owner is not locked out by visitors, up to twice the cap
  const owners = [];
  for (let i = 0; i < 3; i++) owners.push(await t.join(`board=${id}`));
  assert.equal(await tryJoin(t, `board=${id}`), 4429);
  // other boards are not affected, and a freed place can be taken again
  const elsewhere = await t.join(`share=${await t.newShare(await t.newBoard(), "view")}`);
  owners[0].close();
  await owners[1].next("peer-left");
  const again = await t.join(`board=${id}`);
  [...list, ...owners, elsewhere, again].forEach((c) => c.close());
});

test("sockets that never say hello cannot fill a room", async () => {
  const t = await liveSetup({ live: { maxPerBoard: 3, maxPending: 2 } });
  const id = await t.newBoard();
  const token = await t.newShare(id, "edit");
  const pending = [await t.connect(`share=${token}`), await t.connect(`share=${token}`)];
  const third = await t.connect(`share=${token}`);
  assert.equal((await third.waitClosed()).code, 4429);
  assert.equal(pending[0].closed, null);
  // the owner is not blocked by visitors' pending sockets
  const a = await t.join(`board=${id}`);
  // once those time out or leave, visitors get in again
  pending.forEach((c) => c.close());
  await Promise.all(pending.map((c) => c.waitClosed()));
  await new Promise((r) => setTimeout(r, 50));
  const b = await t.join(`share=${token}`);
  a.close();
  b.close();
});

test("huge pointer frames are dropped, selections are capped", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const v = await t.join(`share=${await t.newShare(id, "view")}`);
  const huge: Record<string, boolean> = {};
  for (let i = 0; i < 2000; i++) huge["id" + i + "_" + "x".repeat(200)] = true;
  v.send({ type: "pointer", x: 1, y: 1, tool: "pointer", button: "up", selectedElementIds: huge });
  await a.none("pointer", 200);
  // under the frame limit: at most 1000 ids, none longer than 64 characters
  const many: Record<string, boolean> = { ["y".repeat(65)]: true };
  for (let i = 0; i < 1200; i++) many["e" + i] = true;
  v.send({ type: "pointer", x: 2, y: 2, tool: "pointer", button: "up", selectedElementIds: many });
  const p = await a.next("pointer");
  const ids = Object.keys(p.selectedElementIds);
  assert.equal(ids.length, 1000);
  assert.ok(ids.every((k) => k.length <= 64));
  a.close();
  v.close();
});

test("name/state floods are rate-limited and coalesced; the last value always arrives", async () => {
  const t = await liveSetup({ live: { controlRate: 10 } });
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const m = await t.join(`board=${id}`, "M");
  await a.next("peer-joined");
  for (let i = 0; i < 500; i++) m.send({ type: "name", name: "N" + (i % 2) });
  for (let i = 0; i < 500; i++) m.send({ type: "state", userState: i % 2 ? "away" : "active" });
  m.send({ type: "name", name: "Final" });
  // the burst (20) goes out at once; the rest is folded into the next message, ~100 ms later
  await new Promise((r) => setTimeout(r, 800));
  const updates = a.queue.filter((x) => x.type === "peer-updated");
  assert.ok(updates.length >= 2 && updates.length <= 25, `${updates.length} peer-updated`);
  assert.deepEqual(updates[updates.length - 1].peer, { peerId: m.welcome.peerId, name: "Final", userState: "away", slot: 1 });
  // repeating the current values sends nothing
  a.queue.length = 0;
  for (let i = 0; i < 30; i++) m.send({ type: "state", userState: "away" });
  m.send({ type: "name", name: "Final" });
  await a.none("peer-updated", 300);
  a.close();
  m.close();
});

test("a connection that does not answer pings is closed", async () => {
  const t = await liveSetup({ live: { pingInterval: 40, pongTimeout: 150 } });
  const id = await t.newBoard();
  const alive = await t.join(`board=${id}`);
  const silent = await t.connect(`board=${id}`, undefined, { autoPong: false });
  silent.send({ type: "hello", name: "Silent", clientId: "s" });
  const w = await silent.next("welcome");
  assert.equal((await alive.next("peer-joined")).peer.peerId, w.peerId);
  await silent.waitClosed(2000);
  assert.equal((await alive.next("peer-left")).peerId, w.peerId);
  // the one that answers stays
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(alive.closed, null);
  alive.close();
});

test("a message over the size limit closes the socket with 1009", async () => {
  const t = await liveSetup({ bodyLimit: 10_000 });
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  a.send({ type: "save", reqId: "big", elements: [rect("big", 1, { customData: { blob: "x".repeat(20_000) } })] });
  assert.equal((await a.waitClosed()).code, 1009);
  assert.equal((await t.call("GET", `/api/boards/${id}/elements`)).data.rev, 0);
});

test("closing the server closes the sockets with 1001", async () => {
  const t = await liveSetup();
  const id = await t.newBoard();
  const a = await t.join(`board=${id}`);
  const closing = t.srv.close();
  assert.equal((await a.waitClosed()).code, 1001);
  await closing;
});
