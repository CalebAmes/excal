import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { setup } from "./helpers.ts";

const { app, call, newBoard } = setup();

test("files: raw bytes round trip (bytes identical)", async () => {
  const id = await newBoard();
  const bytes = new Uint8Array(randomBytes(300_000));
  const put = await call("PUT", `/api/boards/${id}/files/abc123`, bytes, { "Content-Type": "image/jpeg" });
  assert.equal(put.status, 201);
  assert.equal(put.data.file.id, "abc123");
  assert.equal(put.data.file.mimeType, "image/jpeg");
  assert.equal(put.data.file.size, bytes.length);

  const res = await app.request(`/api/boards/${id}/files/abc123`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.equal(res.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);

  // saving again is harmless (200 instead of 201)
  const again = await call("PUT", `/api/boards/${id}/files/abc123`, bytes, { "Content-Type": "image/jpeg" });
  assert.equal(again.status, 200);
  assert.equal(again.data.file.createdAt, put.data.file.createdAt);

  const list = await call("GET", `/api/boards/${id}/files`);
  assert.deepEqual(list.data.files, [put.data.file]);
  const board = await call("GET", `/api/boards/${id}`);
  assert.deepEqual(board.data.files, [put.data.file]);
});

test("files: JSON dataURL upload", async () => {
  const id = await newBoard();
  const bytes = randomBytes(1000);
  const dataURL = `data:image/png;base64,${bytes.toString("base64")}`;
  const put = await call("PUT", `/api/boards/${id}/files/f-1`, { mimeType: "image/png", dataURL });
  assert.equal(put.status, 201);
  const res = await app.request(`/api/boards/${id}/files/f-1`);
  assert.equal(res.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);

  // mimeType may be left out: taken from the data URL
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  const put2 = await call("PUT", `/api/boards/${id}/files/s`, { dataURL: `data:image/svg+xml,${encodeURIComponent(svg)}` });
  assert.equal(put2.status, 201);
  const res2 = await app.request(`/api/boards/${id}/files/s`);
  assert.equal(res2.headers.get("Content-Type"), "image/svg+xml");
  assert.match(res2.headers.get("Content-Security-Policy")!, /sandbox/);
  assert.equal(await res2.text(), svg);
});

test("files: validation and 404s", async () => {
  const id = await newBoard();
  const text = await call("PUT", `/api/boards/${id}/files/x`, "hello", { "Content-Type": "text/plain" });
  assert.equal(text.status, 400);
  assert.match(text.data.error.message, /image/);
  const badUrl = await call("PUT", `/api/boards/${id}/files/x`, { dataURL: "http://nope" });
  assert.equal(badUrl.status, 400);
  const notImage = await call("PUT", `/api/boards/${id}/files/x`, { dataURL: "data:text/html,<b>x</b>" });
  assert.equal(notImage.status, 400);
  const empty = await call("PUT", `/api/boards/${id}/files/x`, new Uint8Array(0), { "Content-Type": "image/png" });
  assert.equal(empty.status, 400);
  const badId = await call("PUT", `/api/boards/${id}/files/${encodeURIComponent("a b")}`, new Uint8Array([1]), { "Content-Type": "image/png" });
  assert.equal(badId.status, 400);
  assert.equal((await call("GET", `/api/boards/${id}/files/missing`)).status, 404);
  assert.equal((await call("PUT", `/api/boards/nope/files/x`, new Uint8Array([1]), { "Content-Type": "image/png" })).status, 404);
});

test("files are per board", async () => {
  const a = await newBoard();
  const b = await newBoard();
  await call("PUT", `/api/boards/${a}/files/same`, new Uint8Array([1]), { "Content-Type": "image/png" });
  assert.equal((await call("GET", `/api/boards/${b}/files/same`)).status, 404);
});

test("body size limit gives 413", async () => {
  const s = setup({ bodyLimit: 1000 });
  const id = await s.newBoard();
  const r = await s.call("PUT", `/api/boards/${id}/files/big`, new Uint8Array(5000), { "Content-Type": "image/png" });
  assert.equal(r.status, 413);
  assert.equal(r.data.error.code, "payload_too_large");
});

test("library: empty, replace, read back", async () => {
  const empty = await call("GET", "/api/library");
  assert.deepEqual(empty.data, { libraryItems: [], updatedAt: null });
  const items = [{ id: "lib1", status: "unpublished", created: 1, elements: [{ id: "x", type: "rectangle" }] }];
  const put = await call("PUT", "/api/library", { libraryItems: items });
  assert.equal(put.status, 200);
  assert.deepEqual(put.data.libraryItems, items);
  const got = await call("GET", "/api/library");
  assert.deepEqual(got.data.libraryItems, items);
  assert.equal(got.data.updatedAt, put.data.updatedAt);
  assert.equal((await call("PUT", "/api/library", { libraryItems: "x" })).status, 400);
  assert.equal((await call("PUT", "/api/library", {})).status, 400);
});
