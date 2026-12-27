import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/db.ts";
import { fullElement, setup } from "./helpers.ts";

const { app, db, call, newBoard } = setup();
const PNG = { "Content-Type": "image/png" };

test("thumbnail: a new board has none", async () => {
  const created = await call("POST", "/api/boards", { name: "T" });
  assert.equal(created.data.board.thumbnailRev, null);
  assert.equal(created.data.board.thumbnailUpdatedAt, null);
  const id = created.data.board.id;
  const got = await call("GET", `/api/boards/${id}/thumbnail`);
  assert.equal(got.status, 404);
  assert.equal(got.data.error.code, "not_found");
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.thumbnailRev, null);
  const list = await call("GET", "/api/boards");
  assert.equal(list.data.boards.find((b: any) => b.id === id).thumbnailRev, null);
});

test("thumbnail: store, read back, replace, delete", async () => {
  const id = await newBoard({ elements: [{ type: "rectangle" }] });
  const before = (await call("GET", `/api/boards/${id}`)).data.board;
  assert.equal(before.rev, 1);

  const bytes = new Uint8Array(randomBytes(50_000));
  const put = await call("PUT", `/api/boards/${id}/thumbnail`, bytes, PNG);
  assert.equal(put.status, 200);
  // rev defaults to the board's current rev; the board itself is not touched
  const storedAt = put.data.board.thumbnailUpdatedAt;
  assert.ok(!isNaN(Date.parse(storedAt)) && storedAt >= before.updatedAt);
  assert.deepEqual(put.data, { board: { ...before, thumbnailRev: 1, thumbnailUpdatedAt: storedAt } });

  const res = await app.request(`/api/boards/${id}/thumbnail`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/png");
  assert.equal(res.headers.get("Content-Length"), String(bytes.length));
  assert.equal(res.headers.get("Cache-Control"), "private, no-cache");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);

  const versioned = await app.request(`/api/boards/${id}/thumbnail?v=1`);
  assert.equal(versioned.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  assert.deepEqual(new Uint8Array(await versioned.arrayBuffer()), bytes);

  // it shows up wherever the summary is returned
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.thumbnailRev, 1);
  assert.equal((await call("GET", "/api/boards")).data.boards.find((b: any) => b.id === id).thumbnailRev, 1);
  const renamed = (await call("PATCH", `/api/boards/${id}`, { name: "Renamed" })).data.board;
  assert.equal(renamed.thumbnailRev, 1);
  assert.equal(renamed.thumbnailUpdatedAt, storedAt);

  // replace with another type and an explicit rev
  const webp = new Uint8Array(randomBytes(100));
  await new Promise((r) => setTimeout(r, 5));
  const put2 = await call("PUT", `/api/boards/${id}/thumbnail?rev=0`, webp, { "Content-Type": "image/webp; foo=bar" });
  assert.equal(put2.status, 200);
  assert.equal(put2.data.board.thumbnailRev, 0);
  assert.equal(put2.data.board.rev, 1);
  assert.ok(put2.data.board.thumbnailUpdatedAt > storedAt); // every upload gets a new time, even for an older rev
  const res2 = await app.request(`/api/boards/${id}/thumbnail`);
  assert.equal(res2.headers.get("Content-Type"), "image/webp");
  assert.deepEqual(new Uint8Array(await res2.arrayBuffer()), webp);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM thumbnails WHERE board_id = ?").get(id) as any).n, 1);

  // a rev the board has not reached is stored as the current rev
  const ahead = await call("PUT", `/api/boards/${id}/thumbnail?rev=99`, webp, { "Content-Type": "image/jpeg" });
  assert.equal(ahead.data.board.thumbnailRev, 1);

  // later edits leave the thumbnail's rev behind
  await call("POST", `/api/boards/${id}/elements`, { elements: [{ type: "ellipse" }] });
  const after = (await call("GET", `/api/boards/${id}`)).data.board;
  assert.equal(after.rev, 2);
  assert.equal(after.thumbnailRev, 1);
  assert.equal(after.thumbnailUpdatedAt, ahead.data.board.thumbnailUpdatedAt);

  const del = await call("DELETE", `/api/boards/${id}/thumbnail`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.data, { board: { ...after, thumbnailRev: null, thumbnailUpdatedAt: null } });
  assert.equal((await call("GET", `/api/boards/${id}/thumbnail`)).status, 404);
  // deleting again is harmless
  assert.equal((await call("DELETE", `/api/boards/${id}/thumbnail`)).status, 200);
});

test("thumbnail: validation", async () => {
  const id = await newBoard();
  const one = new Uint8Array([1]);
  for (const type of ["image/gif", "image/svg+xml", "text/plain", "application/json"]) {
    const r = await call("PUT", `/api/boards/${id}/thumbnail`, one, { "Content-Type": type });
    assert.equal(r.status, 400, type);
    assert.match(r.data.error.message, /image\/png/);
  }
  assert.equal((await app.request(`/api/boards/${id}/thumbnail`, { method: "PUT", body: one })).status, 400);
  assert.equal((await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array(0), PNG)).status, 400);
  for (const rev of ["", "x", "-1", "1.5"]) {
    const r = await call("PUT", `/api/boards/${id}/thumbnail?rev=${rev}`, one, PNG);
    assert.equal(r.status, 400, `rev=${rev}`);
    assert.match(r.data.error.message, /rev/);
  }
  // exactly 2 MB is fine, one byte more is not
  const limit = 2 * 1024 * 1024;
  assert.equal((await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array(limit), PNG)).status, 200);
  const big = await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array(limit + 1), PNG);
  assert.equal(big.status, 413);
  assert.equal(big.data.error.code, "payload_too_large");
  assert.equal((await app.request(`/api/boards/${id}/thumbnail`)).headers.get("Content-Length"), String(limit));

  assert.equal((await call("PUT", "/api/boards/nope/thumbnail", one, PNG)).status, 404);
  assert.equal((await call("GET", "/api/boards/nope/thumbnail")).status, 404);
  assert.equal((await call("DELETE", "/api/boards/nope/thumbnail")).status, 404);
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.thumbnailRev, 0);
});

test("thumbnail: removed with a permanent delete, kept in the trash", async () => {
  const id = await newBoard();
  await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array([1, 2]), PNG);
  const trashed = await call("DELETE", `/api/boards/${id}`);
  assert.equal(trashed.data.board.thumbnailRev, 0);
  assert.equal((await call("GET", "/api/boards?trashed=true")).data.boards.find((b: any) => b.id === id).thumbnailRev, 0);
  assert.equal((await call("GET", `/api/boards/${id}/thumbnail`)).status, 200);
  assert.equal((await call("DELETE", `/api/boards/${id}?permanent=true`)).status, 200);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM thumbnails WHERE board_id = ?").get(id) as any).n, 0);
});

test("duplicate: copies settings, live elements, files and thumbnail", async () => {
  const id = await newBoard({
    name: "Roadmap",
    elements: [
      fullElement("a", 3, 11, { index: "a1" }),
      fullElement("gone", 2, 5, { index: "a2", isDeleted: true }),
      fullElement("img", 7, 9, { index: "a3", type: "image", fileId: "pic" }),
    ],
    appState: { viewBackgroundColor: "#ffc9c9", gridSize: 20 },
  });
  const picture = new Uint8Array(randomBytes(10_000));
  const unused = new Uint8Array(randomBytes(500));
  await call("PUT", `/api/boards/${id}/files/pic`, picture, { "Content-Type": "image/jpeg" });
  await call("PUT", `/api/boards/${id}/files/unused`, unused, PNG);
  const thumb = new Uint8Array(randomBytes(2000));
  await call("PUT", `/api/boards/${id}/thumbnail`, thumb, { "Content-Type": "image/webp" });
  const source = (await call("GET", `/api/boards/${id}?includeDeleted=true`)).data;
  assert.equal(source.elements.length, 3);

  const dup = await app.request(`/api/boards/${id}/duplicate`, { method: "POST" }); // no body at all
  assert.equal(dup.status, 201);
  const { board } = (await dup.json()) as any;
  assert.notEqual(board.id, id);
  assert.equal(board.name, "Roadmap (copy)");
  assert.equal(board.elementCount, 2);
  assert.equal(board.trashedAt, null);
  assert.equal(board.rev, source.board.rev);
  assert.equal(board.thumbnailRev, source.board.thumbnailRev);
  assert.equal(board.thumbnailUpdatedAt, source.board.thumbnailUpdatedAt);
  assert.ok(board.thumbnailUpdatedAt);
  assert.ok(board.createdAt >= source.board.createdAt);

  const copy = (await call("GET", `/api/boards/${board.id}?includeDeleted=true`)).data;
  assert.deepEqual(copy.board, board);
  assert.deepEqual(copy.appState, source.appState);
  // live elements exactly as they were (ids, indices, versions); no tombstones
  assert.deepEqual(copy.elements, source.elements.filter((e: any) => !e.isDeleted));
  assert.deepEqual(copy.elements.map((e: any) => [e.id, e.index, e.version, e.versionNonce]), [["a", "a1", 3, 11], ["img", "a3", 7, 9]]);
  assert.deepEqual(copy.files, source.files);
  assert.equal(copy.files.length, 2);
  const file = await app.request(`/api/boards/${board.id}/files/pic`);
  assert.equal(file.headers.get("Content-Type"), "image/jpeg");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), picture);
  const t = await app.request(`/api/boards/${board.id}/thumbnail`);
  assert.equal(t.headers.get("Content-Type"), "image/webp");
  assert.deepEqual(new Uint8Array(await t.arrayBuffer()), thumb);

  // the change feed of the copy works from the start and from its rev
  const feed = (await call("GET", `/api/boards/${board.id}/elements?since=0`)).data;
  assert.deepEqual(feed.elements.map((e: any) => e.id), ["a", "img"]);
  assert.deepEqual(feed.appState, source.appState);
  assert.deepEqual((await call("GET", `/api/boards/${board.id}/elements?since=${board.rev}`)).data.elements, []);

  // the two boards are independent
  const edit = await call("POST", `/api/boards/${board.id}/elements`, { elements: [{ id: "a", x: 500 }, { type: "ellipse", id: "new" }] });
  assert.equal(edit.data.rev, board.rev + 1);
  await call("DELETE", `/api/boards/${board.id}/thumbnail`);
  await call("PATCH", `/api/boards/${board.id}`, { appState: { viewBackgroundColor: "#000000" } });
  assert.deepEqual((await call("GET", `/api/boards/${id}?includeDeleted=true`)).data, source);
  await call("DELETE", `/api/boards/${id}?permanent=true`);
  const left = (await call("GET", `/api/boards/${board.id}`)).data;
  assert.deepEqual(left.elements.map((e: any) => e.id), ["a", "img", "new"]);
  assert.equal((await app.request(`/api/boards/${board.id}/files/pic`)).status, 200);
});

test("duplicate: name handling", async () => {
  const id = await newBoard({ name: "Plan" });
  const named = await call("POST", `/api/boards/${id}/duplicate`, { name: "  Plan B  " });
  assert.equal(named.status, 201);
  assert.equal(named.data.board.name, "Plan B");
  assert.equal(named.data.board.thumbnailRev, null);
  assert.equal(named.data.board.thumbnailUpdatedAt, null);
  assert.equal((await call("POST", `/api/boards/${id}/duplicate`, {})).data.board.name, "Plan (copy)");
  assert.equal((await call("POST", `/api/boards/${id}/duplicate`, { name: "" })).status, 400);
  assert.equal((await call("POST", `/api/boards/${id}/duplicate`, { name: 5 })).status, 400);
  assert.equal((await call("POST", `/api/boards/${id}/duplicate`, { name: "x".repeat(201) })).status, 400);
  const bad = await call("POST", `/api/boards/${id}/duplicate`, "{nope", { "Content-Type": "application/json" });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.code, "invalid_json");
  assert.equal((await call("POST", `/api/boards/${id}/duplicate`, [])).status, 400);
  assert.equal((await call("POST", "/api/boards/nope/duplicate")).status, 404);

  // the default name never goes over the 200-character limit
  const long = await newBoard({ name: "n".repeat(200) });
  const copy = (await call("POST", `/api/boards/${long}/duplicate`)).data.board;
  assert.equal(copy.name, "n".repeat(193) + " (copy)");
  assert.equal(copy.name.length, 200);
  const emoji = await newBoard({ name: "n".repeat(192) + "😀" + "zzzzzz" });
  const copy2 = (await call("POST", `/api/boards/${emoji}/duplicate`)).data.board;
  assert.equal(copy2.name, "n".repeat(192) + " (copy)"); // not cut through the middle of the emoji
});

test("duplicate: the copy of a trashed board is not trashed", async () => {
  const id = await newBoard({ name: "Old", elements: [{ type: "rectangle" }] });
  await call("DELETE", `/api/boards/${id}`);
  const copy = (await call("POST", `/api/boards/${id}/duplicate`)).data.board;
  assert.equal(copy.trashedAt, null);
  assert.equal(copy.elementCount, 1);
  const live = (await call("GET", "/api/boards")).data.boards.map((b: any) => b.id);
  assert.ok(live.includes(copy.id));
  assert.ok(!live.includes(id));
});

test("migration: a schema v1 database with boards is upgraded in place", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excalidraw-server-migrate-"));
  try {
    const file = path.join(dir, "old.db");
    // a database as the first version of the server left it
    const old = openDatabase(file, 1);
    assert.equal((old.prepare("PRAGMA user_version").get() as any).user_version, 1);
    assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name = 'thumbnails'").get(), undefined);
    const at = "2026-01-02T03:04:05.000Z";
    old.prepare(
      "INSERT INTO boards (id, name, app_state, app_state_rev, rev, created_at, updated_at) VALUES (?, ?, ?, 1, 2, ?, ?)",
    ).run("oldboard", "From v1", '{"gridSize":20}', at, at);
    const el = fullElement("e1", 4, 8, { index: "a5" });
    old.prepare(
      "INSERT INTO elements (board_id, id, rev, version, version_nonce, idx, is_deleted, type, data, updated_at) VALUES (?, ?, 2, 4, 8, 'a5', 0, 'rectangle', ?, ?)",
    ).run("oldboard", "e1", JSON.stringify(el), at);
    old.prepare("INSERT INTO files (board_id, id, mime_type, data, size, created_at) VALUES (?, 'f', 'image/png', ?, 3, ?)").run(
      "oldboard",
      new Uint8Array([7, 8, 9]),
      at,
    );
    old.close();

    const upgraded = openDatabase(file);
    try {
      assert.equal((upgraded.prepare("PRAGMA user_version").get() as any).user_version, SCHEMA_VERSION);
      assert.ok(SCHEMA_VERSION >= 2);
      const upgradedApp = createApp({ db: upgraded });
      const get = async (url: string) => (await upgradedApp.request(url)).json() as Promise<any>;
      const expected = {
        id: "oldboard", name: "From v1", createdAt: at, updatedAt: at, rev: 2, elementCount: 1, trashedAt: null, thumbnailRev: null, thumbnailUpdatedAt: null, shareCount: 0,
      };
      assert.deepEqual((await get("/api/boards")).boards, [expected]);
      const board = await get("/api/boards/oldboard");
      assert.deepEqual(board.board, expected);
      assert.deepEqual(board.appState, { gridSize: 20 });
      assert.deepEqual(board.elements, [el]);
      assert.deepEqual(board.files, [{ id: "f", mimeType: "image/png", size: 3, createdAt: at }]);
      const f = await upgradedApp.request("/api/boards/oldboard/files/f");
      assert.deepEqual(new Uint8Array(await f.arrayBuffer()), new Uint8Array([7, 8, 9]));

      // and the new features work on the old board
      const put = await upgradedApp.request("/api/boards/oldboard/thumbnail", { method: "PUT", body: new Uint8Array([1]), headers: PNG });
      assert.equal(((await put.json()) as any).board.thumbnailRev, 2);
      const dup = await upgradedApp.request("/api/boards/oldboard/duplicate", { method: "POST" });
      assert.equal(dup.status, 201);
    } finally {
      upgraded.close();
    }

    // opening it again changes nothing
    const again = openDatabase(file);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM boards").get() as any).n, 2);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM thumbnails").get() as any).n, 2);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
