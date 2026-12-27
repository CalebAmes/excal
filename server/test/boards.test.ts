import assert from "node:assert/strict";
import { test } from "node:test";
import { fullElement, setup } from "./helpers.ts";

const { call, newBoard } = setup();

test("health", async () => {
  const r = await call("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true });
});

test("create board with defaults", async () => {
  const r = await call("POST", "/api/boards", {});
  assert.equal(r.status, 201);
  const b = r.data.board;
  assert.match(b.id, /^[A-Za-z0-9]{12}$/);
  assert.equal(b.name, "Untitled");
  assert.equal(b.rev, 0);
  assert.equal(b.elementCount, 0);
  assert.equal(b.trashedAt, null);
  assert.ok(!isNaN(Date.parse(b.createdAt)));
  assert.equal(b.createdAt, b.updatedAt);
});

test("create board validates input", async () => {
  assert.equal((await call("POST", "/api/boards", { name: "" })).status, 400);
  assert.equal((await call("POST", "/api/boards", { name: 5 })).status, 400);
  assert.equal((await call("POST", "/api/boards", { elements: {} })).status, 400);
  assert.equal((await call("POST", "/api/boards", { elements: [{ x: 1 }] })).status, 400);
  assert.equal((await call("POST", "/api/boards", { appState: { gridSize: "big" } })).status, 400);
  const bad = await call("POST", "/api/boards", "{not json", { "Content-Type": "application/json" });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.code, "invalid_json");
  const arr = await call("POST", "/api/boards", []);
  assert.equal(arr.status, 400);
  assert.equal(arr.data.error.code, "bad_request");
  assert.match(arr.data.error.message, /object/);
  // a failed create leaves nothing behind
  const partial = await call("POST", "/api/boards", { name: "X", elements: [{ type: "rectangle" }, { type: "nope" }] });
  assert.equal(partial.status, 400);
  assert.match(partial.data.error.message, /elements\[1\]\.type/);
  const list = await call("GET", "/api/boards");
  assert.ok(!list.data.boards.some((b: any) => b.name === "X"));
});

test("import a .excalidraw file in one request", async () => {
  const file = {
    type: "excalidraw",
    version: 2,
    source: "https://excalidraw.com",
    elements: [
      fullElement("b", 3, 5, { index: undefined }),
      fullElement("a", 2, 7, { index: undefined, isDeleted: true }),
      fullElement("c", 1, 1, { index: undefined, type: "ellipse" }),
    ],
    appState: { viewBackgroundColor: "#ffc9c9", gridSize: 20, zoom: { value: 2 }, theme: "dark" },
    files: {
      f1: { id: "f1", mimeType: "image/png", dataURL: "data:image/png;base64,iVBORw0KGgo=", created: 1700000000000 },
    },
  };
  const r = await call("POST", "/api/boards", { name: "Imported", ...file });
  assert.equal(r.status, 201);
  const id = r.data.board.id;
  assert.equal(r.data.board.elementCount, 2);
  assert.ok(r.data.board.rev >= 1);
  const board = await call("GET", `/api/boards/${id}`);
  // array order kept (indices assigned in order), tombstone hidden
  assert.deepEqual(board.data.elements.map((e: any) => e.id), ["b", "c"]);
  assert.equal(board.data.elements[0].version, 3);
  assert.equal(board.data.elements[0].versionNonce, 5);
  assert.deepEqual(board.data.appState, { viewBackgroundColor: "#ffc9c9", gridSize: 20 });
  assert.deepEqual(board.data.files, [{ id: "f1", mimeType: "image/png", size: 8, createdAt: "2023-11-14T22:13:20.000Z" }]);
  const all = await call("GET", `/api/boards/${id}?includeDeleted=true`);
  assert.deepEqual(all.data.elements.map((e: any) => e.id), ["b", "a", "c"]);
});

test("import keeps valid increasing indices as they are", async () => {
  const id = await newBoard({ elements: [fullElement("x", 1, 1, { index: "a5" }), fullElement("y", 1, 1, { index: "a7" })] });
  const b = await call("GET", `/api/boards/${id}`);
  assert.deepEqual(b.data.elements.map((e: any) => e.index), ["a5", "a7"]);
});

test("get unknown board is 404 with error body", async () => {
  const r = await call("GET", "/api/boards/doesnotexist");
  assert.equal(r.status, 404);
  assert.equal(r.data.error.code, "not_found");
  for (const [m, p] of [
    ["PATCH", "/api/boards/nope"],
    ["DELETE", "/api/boards/nope"],
    ["POST", "/api/boards/nope/restore"],
    ["GET", "/api/boards/nope/export"],
    ["GET", "/api/boards/nope/elements"],
    ["POST", "/api/boards/nope/elements"],
    ["GET", "/api/boards/nope/files"],
    ["GET", "/api/boards/nope/files/x"],
  ]) {
    const body = m === "PATCH" ? { name: "a" } : m === "POST" && p.endsWith("elements") ? { elements: [] } : undefined;
    const res = await call(m, p, body);
    assert.equal(res.status, 404, `${m} ${p}`);
  }
});

test("unknown API route is a JSON 404", async () => {
  const r = await call("GET", "/api/nothing-here");
  assert.equal(r.status, 404);
  assert.equal(r.data.error.code, "not_found");
});

test("list boards: most recently changed first", async () => {
  const a = await newBoard({ name: "A" });
  await new Promise((r) => setTimeout(r, 5));
  const b = await newBoard({ name: "B" });
  await new Promise((r) => setTimeout(r, 5));
  // touching A moves it to the top
  await call("POST", `/api/boards/${a}/elements`, { elements: [{ type: "rectangle" }] });
  const list = (await call("GET", "/api/boards")).data.boards.map((x: any) => x.id);
  assert.ok(list.indexOf(a) < list.indexOf(b));
  assert.equal(list[0], a);
});

test("patch: rename and settings", async () => {
  const id = await newBoard({ name: "Old" });
  const r1 = await call("PATCH", `/api/boards/${id}`, { name: "  New name " });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.board.name, "New name");
  assert.equal(r1.data.board.rev, 0); // renaming is not a content change

  const r2 = await call("PATCH", `/api/boards/${id}`, { appState: { viewBackgroundColor: "#000", scrollX: 5, gridModeEnabled: true } });
  assert.equal(r2.data.board.rev, 1);
  const r3 = await call("PATCH", `/api/boards/${id}`, { appState: { gridSize: 40 } });
  assert.equal(r3.data.board.rev, 2);
  const board = await call("GET", `/api/boards/${id}`);
  assert.deepEqual(board.data.appState, { viewBackgroundColor: "#000", gridModeEnabled: true, gridSize: 40 });
  // same values again: no change, no rev bump
  const r4 = await call("PATCH", `/api/boards/${id}`, { appState: { gridSize: 40 } });
  assert.equal(r4.data.board.rev, 2);

  assert.equal((await call("PATCH", `/api/boards/${id}`, { name: "" })).status, 400);
  assert.equal((await call("PATCH", `/api/boards/${id}`, { appState: "x" })).status, 400);
  assert.equal((await call("PATCH", `/api/boards/${id}`, { appState: { gridModeEnabled: "yes" } })).status, 400);
});

test("trash, list trash, restore, permanent delete", async () => {
  const id = await newBoard({ name: "Doomed", elements: [{ type: "rectangle" }] });
  await call("PUT", `/api/boards/${id}/files/img`, new Uint8Array([1, 2, 3]), { "Content-Type": "image/png" });

  const t = await call("DELETE", `/api/boards/${id}`);
  assert.equal(t.status, 200);
  assert.ok(t.data.board.trashedAt);

  const live = (await call("GET", "/api/boards")).data.boards;
  assert.ok(!live.some((b: any) => b.id === id));
  const trash = (await call("GET", "/api/boards?trashed=true")).data.boards;
  assert.deepEqual(trash.map((b: any) => b.id), [id]);

  // a trashed board can still be opened
  const got = await call("GET", `/api/boards/${id}`);
  assert.equal(got.status, 200);
  assert.ok(got.data.board.trashedAt);

  const r = await call("POST", `/api/boards/${id}/restore`);
  assert.equal(r.status, 200);
  assert.equal(r.data.board.trashedAt, null);
  assert.ok((await call("GET", "/api/boards")).data.boards.some((b: any) => b.id === id));

  const del = await call("DELETE", `/api/boards/${id}?permanent=true`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.data, { deleted: true, id });
  assert.equal((await call("GET", `/api/boards/${id}`)).status, 404);
});

test("permanent delete removes elements and files from the database", async () => {
  const s = setup();
  const id = await s.newBoard({ elements: [{ type: "rectangle" }] });
  await s.call("PUT", `/api/boards/${id}/files/img`, new Uint8Array([1]), { "Content-Type": "image/png" });
  await s.call("DELETE", `/api/boards/${id}?permanent=true`);
  const count = (sql: string) => (s.db.prepare(sql).get(id) as { n: number }).n;
  assert.equal(count("SELECT COUNT(*) AS n FROM elements WHERE board_id = ?"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM files WHERE board_id = ?"), 0);
});

test("export", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const id = await newBoard({ name: 'Road/map "2"', appState: { viewBackgroundColor: "#fff" } });
  await call("PUT", `/api/boards/${id}/files/used`, png, { "Content-Type": "image/png" });
  await call("PUT", `/api/boards/${id}/files/unused`, png, { "Content-Type": "image/png" });
  await call("POST", `/api/boards/${id}/elements`, {
    elements: [
      { type: "image", id: "img", fileId: "used", width: 10, height: 10 },
      { type: "rectangle", id: "gone" },
    ],
  });
  await call("DELETE", `/api/boards/${id}/elements/gone`);

  const r = await call("GET", `http://example.test/api/boards/${id}/export`);
  assert.equal(r.status, 200);
  const cd = r.headers.get("Content-Disposition")!;
  assert.match(cd, /^attachment; filename="Road_map _2_\.excalidraw"; filename\*=UTF-8''/);
  assert.equal(r.data.type, "excalidraw");
  assert.equal(r.data.version, 2);
  assert.equal(r.data.source, "http://example.test");
  assert.deepEqual(r.data.elements.map((e: any) => e.id), ["img"]);
  assert.deepEqual(r.data.appState, { viewBackgroundColor: "#fff" });
  assert.deepEqual(Object.keys(r.data.files), ["used"]);
  const f = r.data.files.used;
  assert.equal(f.id, "used");
  assert.equal(f.mimeType, "image/png");
  assert.equal(typeof f.created, "number");
  assert.deepEqual(new Uint8Array(Buffer.from(f.dataURL.split(",")[1], "base64")), png);

  // the export imports back as a new board
  const again = await call("POST", "/api/boards", r.data);
  assert.equal(again.status, 201);
  assert.equal(again.data.board.elementCount, 1);
  const files = await call("GET", `/api/boards/${again.data.board.id}/files/used`);
  assert.equal(files.status, 200);
});
