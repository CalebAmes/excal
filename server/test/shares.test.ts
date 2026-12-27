import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.ts";
import { isPublicShareRequest } from "../src/auth.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/db.ts";
import { fullElement, setup } from "./helpers.ts";

const PNG = { "Content-Type": "image/png" };
const DEAD = { error: { code: "not_found", message: "This link doesn't work (any more)" } };
const VIEW_ONLY = { error: { code: "forbidden", message: "This link is view-only" } };

type Call = ReturnType<typeof setup>["call"];

async function newShare(call: Call, boardId: string, access: "view" | "edit", headers: Record<string, string> = {}) {
  const r = await call("POST", `/api/boards/${boardId}/shares`, { access }, headers);
  if (r.status !== 201) throw new Error(`share failed: ${JSON.stringify(r.data)}`);
  return r.data.share.token as string;
}

/** Every request a link's visitor can make, as [method, path below /api/shares/<token>, body, headers]. */
const READS: [string, string][] = [
  ["GET", ""],
  ["GET", "/elements"],
  ["GET", "/elements?since=0"],
  ["GET", "/files/pic"],
];
const WRITES: [string, string, unknown, Record<string, string>?][] = [
  ["POST", "/elements", { elements: [{ type: "rectangle", id: "added" }] }],
  ["PATCH", "", { appState: { viewBackgroundColor: "#ffc9c9" } }],
  ["PUT", "/files/new", new Uint8Array([9, 9]), PNG],
  ["PUT", "/thumbnail", new Uint8Array([5]), PNG],
];

test("owner: create, list and revoke share links", async () => {
  const { call, newBoard } = setup();
  const id = await newBoard({ name: "Plans" });

  const created = await call("POST", `/api/boards/${id}/shares`, { access: "view" });
  assert.equal(created.status, 201);
  const view = created.data.share;
  assert.match(view.token, /^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
  assert.match(view.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(view, {
    token: view.token,
    access: "view",
    createdAt: view.createdAt,
    revokedAt: null,
    expiresAt: null,
    path: `/s/${view.token}`,
  });
  assert.equal(created.headers.get("Cache-Control"), "no-store"); // the reply carries the token

  const edit = (await call("POST", `/api/boards/${id}/shares`, { access: "edit" })).data.share;
  assert.equal(edit.access, "edit");
  assert.notEqual(edit.token, view.token);
  // several links of the same kind are fine
  const view2 = (await call("POST", `/api/boards/${id}/shares`, { access: "view" })).data.share;
  assert.notEqual(view2.token, view.token);

  // bad input
  for (const body of [{}, { access: "admin" }, { access: 1 }, { access: null }, { access: "View" }]) {
    const r = await call("POST", `/api/boards/${id}/shares`, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.headers.get("Cache-Control"), "no-store");
    assert.equal(r.data.error.code, "bad_request");
    assert.match(r.data.error.message, /access must be "view" or "edit"/);
  }
  assert.equal((await call("POST", `/api/boards/${id}/shares`, "not json", { "Content-Type": "application/json" })).data.error.code, "invalid_json");
  const unknown = await call("POST", "/api/boards/nope/shares", { access: "view" });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error.code, "not_found");
  assert.equal((await call("GET", "/api/boards/nope/shares")).status, 404);

  // newest first
  const list = await call("GET", `/api/boards/${id}/shares`);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("Cache-Control"), "no-store");
  assert.equal((await call("GET", `/api/boards/${id}/shares?all=true`)).headers.get("Cache-Control"), "no-store");
  // other board replies are not affected
  assert.equal((await call("GET", `/api/boards/${id}`)).headers.get("Cache-Control"), null);
  assert.deepEqual(list.data, { shares: [view2, edit, view] });

  // revoke
  const revoked = await call("DELETE", `/api/shares/${edit.token}`);
  assert.equal(revoked.status, 200);
  assert.match(revoked.data.share.revokedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(revoked.data, { share: { ...edit, revokedAt: revoked.data.share.revokedAt } });
  assert.equal(revoked.headers.get("Cache-Control"), "no-store");
  // again: nothing changes
  await new Promise((r) => setTimeout(r, 5));
  const again = await call("DELETE", `/api/shares/${edit.token}`);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, revoked.data);

  assert.deepEqual((await call("GET", `/api/boards/${id}/shares`)).data, { shares: [view2, view] });
  for (const all of ["true", "1"]) {
    assert.deepEqual((await call("GET", `/api/boards/${id}/shares?all=${all}`)).data, {
      shares: [view2, revoked.data.share, view],
    });
  }

  const missing = await call("DELETE", "/api/shares/nope");
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error.code, "not_found");

  // a link to a board in the trash can be made and listed; it starts working when the board is restored
  await call("DELETE", `/api/boards/${id}`);
  const inTrash = await newShare(call, id, "view");
  assert.equal((await call("GET", `/api/boards/${id}/shares`)).data.shares[0].token, inTrash);
  assert.equal((await call("GET", `/api/shares/${inTrash}`)).status, 404);
  await call("POST", `/api/boards/${id}/restore`);
  assert.equal((await call("GET", `/api/shares/${inTrash}`)).status, 200);
});

test("shareCount: active links, in every board summary the owner gets", async () => {
  const { call, newBoard, db } = setup();
  const created = await call("POST", "/api/boards", { name: "Counted" });
  assert.equal(created.data.board.shareCount, 0);
  const id = created.data.board.id as string;
  const other = await newBoard();
  const a = await newShare(call, id, "view");
  const b = await newShare(call, id, "edit");
  const c = await newShare(call, id, "edit");

  const counts = async () => {
    const list = (await call("GET", "/api/boards")).data.boards;
    return [
      list.find((x: any) => x.id === id).shareCount,
      (await call("GET", `/api/boards/${id}`)).data.board.shareCount,
      (await call("PATCH", `/api/boards/${id}`, {})).data.board.shareCount,
      list.find((x: any) => x.id === other).shareCount,
    ];
  };
  assert.deepEqual(await counts(), [3, 3, 3, 0]);
  await call("DELETE", `/api/shares/${a}`);
  assert.deepEqual(await counts(), [2, 2, 2, 0]);
  db.prepare("UPDATE share_links SET expires_at = ? WHERE token = ?").run("2020-01-01T00:00:00.000Z", b);
  assert.deepEqual(await counts(), [1, 1, 1, 0]);
  db.prepare("UPDATE share_links SET expires_at = ? WHERE token = ?").run("2999-01-01T00:00:00.000Z", c);
  assert.deepEqual(await counts(), [1, 1, 1, 0]);

  // the other replies that carry a summary
  assert.equal((await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array([1]), PNG)).data.board.shareCount, 1);
  assert.equal((await call("DELETE", `/api/boards/${id}/thumbnail`)).data.board.shareCount, 1);
  assert.equal((await call("DELETE", `/api/boards/${id}`)).data.board.shareCount, 1);
  assert.equal((await call("GET", "/api/boards?trashed=true")).data.boards[0].shareCount, 1);
  assert.equal((await call("POST", `/api/boards/${id}/restore`)).data.board.shareCount, 1);
  // expired links still show with ?all=true, with their expiry
  const all = (await call("GET", `/api/boards/${id}/shares?all=true`)).data.shares;
  assert.deepEqual(all.map((s: any) => [s.token, s.expiresAt, s.revokedAt === null]), [
    [c, "2999-01-01T00:00:00.000Z", true],
    [b, "2020-01-01T00:00:00.000Z", true],
    [a, null, false],
  ]);
  assert.deepEqual((await call("GET", `/api/boards/${id}/shares`)).data.shares.map((s: any) => s.token), [c]);
});

test("view link: reads the board, without its id", async () => {
  const { call, newBoard } = setup();
  const id = await newBoard({
    name: "Shown",
    appState: { viewBackgroundColor: "#fff9db" },
    elements: [
      { type: "rectangle", id: "r1" },
      { type: "ellipse", id: "e1" },
      { type: "text", id: "t1", text: "hi" },
      { type: "image", id: "i1", fileId: "pic" },
    ],
  });
  await call("PUT", `/api/boards/${id}/files/pic`, new Uint8Array([1, 2, 3]), PNG);
  await call("DELETE", `/api/boards/${id}/elements/e1`);
  const token = await newShare(call, id, "view");
  const owner = (await call("GET", `/api/boards/${id}`)).data;

  const r = await call("GET", `/api/shares/${token}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(r.data, {
    share: { access: "view" },
    board: { name: "Shown", rev: owner.board.rev, updatedAt: owner.board.updatedAt, elementCount: 3 },
    appState: { viewBackgroundColor: "#fff9db" },
    elements: owner.elements,
    files: owner.files,
  });
  assert.deepEqual(r.data.elements.map((e: any) => e.id), ["r1", "t1", "i1"]); // live ones, stacking order
  assert.deepEqual(r.data.files.map((f: any) => [f.id, f.mimeType, f.size]), [["pic", "image/png", 3]]);
  // tombstones are not on offer here
  assert.deepEqual((await call("GET", `/api/shares/${token}?includeDeleted=true`)).data.elements.map((e: any) => e.id), ["r1", "t1", "i1"]);

  // elements: same reply as the board route
  const els = await call("GET", `/api/shares/${token}/elements`);
  assert.equal(els.status, 200);
  assert.equal(els.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(els.data, (await call("GET", `/api/boards/${id}/elements`)).data);
  assert.deepEqual(Object.keys(els.data).sort(), ["appState", "elements", "name", "rev"]);
  // the change feed has the same shape; what was deleted comes as a bare "gone" marker (see the tests below)
  const since = await call("GET", `/api/shares/${token}/elements?since=1`);
  const ownerSince = (await call("GET", `/api/boards/${id}/elements?since=1`)).data;
  assert.deepEqual({ ...since.data, elements: [] }, { ...ownerSince, elements: [] });
  assert.deepEqual(since.data.elements.map((e: any) => [e.id, e.isDeleted, e.version]), [["e1", true, ownerSince.elements[0].version]]);
  assert.deepEqual(Object.keys((await call("GET", `/api/shares/${token}/elements?since=${ownerSince.rev}`)).data).sort(), ["elements", "name", "rev"]);
  const bad = await call("GET", `/api/shares/${token}/elements?since=x`);
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("Cache-Control"), "no-store");

  // what the owner changes shows up through the link
  await call("PATCH", `/api/boards/${id}`, { name: "Renamed" });
  await call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "r1", x: 50 }] });
  const later = await call("GET", `/api/shares/${token}/elements?since=${owner.board.rev}`);
  assert.equal(later.data.name, "Renamed");
  assert.deepEqual(later.data.elements.map((e: any) => [e.id, e.x]), [["r1", 50]]);

  // files: same bytes and headers as the board route
  const viaBoard = await call("GET", `/api/boards/${id}/files/pic`);
  const file = await call("GET", `/api/shares/${token}/files/pic`);
  assert.equal(file.status, 200);
  assert.equal(file.data, viaBoard.data);
  for (const h of ["Content-Type", "Content-Length", "Cache-Control", "X-Content-Type-Options", "Content-Security-Policy"]) {
    assert.equal(file.headers.get(h), viaBoard.headers.get(h), h);
  }
  assert.equal(file.headers.get("Content-Type"), "image/png");
  const noFile = await call("GET", `/api/shares/${token}/files/nope`);
  assert.equal(noFile.status, 404);
  assert.deepEqual(noFile.data, { error: { code: "not_found", message: 'file "nope" not found on this board' } });

});

test("view link: every write is refused with 403 and changes nothing", async () => {
  const { call, newBoard } = setup();
  const id = await newBoard({ name: "Read me", elements: [{ type: "rectangle", id: "r1" }] });
  const token = await newShare(call, id, "view");
  const before = (await call("GET", `/api/boards/${id}`)).data;

  const writes: typeof WRITES = [
    ...WRITES,
    ["POST", "/elements", { elements: [{ id: "r1", isDeleted: true }] }],
    ["POST", "/elements", { elements: [fullElement("r1", 99, 1)] }],
    ["PATCH", "", { name: "Mine now" }],
    ["PATCH", "", {}],
    ["PUT", "/files/new", { dataURL: "data:image/png;base64,AAAA" }],
    // refused before anything else about the request is looked at
    ["POST", "/elements", "not json", { "Content-Type": "application/json" }],
    ["POST", "/elements", { nothing: true }],
    ["PUT", "/files/bad%20id", new Uint8Array([1]), PNG],
    ["PUT", "/files/f", new Uint8Array([1]), { "Content-Type": "text/html" }],
    ["PUT", "/thumbnail?rev=-1", new Uint8Array([1]), PNG],
    ["PUT", "/thumbnail", new Uint8Array(2 * 1024 * 1024 + 1), PNG],
  ];
  for (const [method, sub, body, headers] of writes) {
    const r = await call(method, `/api/shares/${token}${sub}`, body, headers);
    assert.equal(r.status, 403, `${method} ${sub}`);
    assert.deepEqual(r.data, VIEW_ONLY, `${method} ${sub}`);
    assert.equal(r.headers.get("Cache-Control"), "no-store");
  }
  assert.deepEqual((await call("GET", `/api/boards/${id}`)).data, before);
  assert.equal(before.board.thumbnailRev, null);
  assert.deepEqual(before.files, []);
  // still readable
  assert.equal((await call("GET", `/api/shares/${token}`)).status, 200);
});

test("edit link: writes land on its board and bump rev", async () => {
  const { call, newBoard } = setup();
  const id = await newBoard({ name: "Team board", elements: [{ type: "rectangle", id: "box", x: 0 }] });
  const token = await newShare(call, id, "edit");
  const start = (await call("GET", `/api/shares/${token}`)).data;
  assert.deepEqual(start.share, { access: "edit" });
  assert.equal(start.board.rev, 1);

  // script-style partial elements: create (with a label bound to an existing shape) and edit
  const add = await call("POST", `/api/shares/${token}/elements`, {
    elements: [{ type: "text", id: "label", text: "Hello", containerId: "box" }, { id: "box", x: 40 }],
  });
  assert.equal(add.status, 200);
  assert.equal(add.headers.get("Cache-Control"), "no-store");
  assert.equal(add.data.rev, 2);
  assert.deepEqual(add.data.results, [
    { id: "label", status: "created" },
    { id: "box", status: "updated" },
  ]);
  assert.deepEqual(add.data.stale, []);
  // full elements follow the merge rule
  const sync = await call("POST", `/api/shares/${token}/elements`, {
    elements: [fullElement("full", 3, 5, { index: "b1" }), fullElement("box", 1, 1)],
  });
  assert.equal(sync.data.rev, 3);
  assert.deepEqual(sync.data.results, [
    { id: "full", status: "created" },
    { id: "box", status: "stale" },
  ]);
  assert.equal(sync.data.stale[0].id, "box");
  // nothing changed: rev stays
  assert.equal((await call("POST", `/api/shares/${token}/elements`, { elements: [fullElement("full", 3, 5, { index: "b1" })] })).data.rev, 3);

  // the owner sees all of it on the board
  const owner = (await call("GET", `/api/boards/${id}`)).data;
  assert.equal(owner.board.rev, 3);
  assert.deepEqual(owner.elements.map((e: any) => e.id).sort(), ["box", "full", "label"]);
  const box = owner.elements.find((e: any) => e.id === "box");
  assert.equal(box.x, 40);
  assert.deepEqual(box.boundElements, [{ type: "text", id: "label" }]);

  // the same validation as the board route
  const invalid = await call("POST", `/api/shares/${token}/elements`, { elements: [{ type: "rectangle", x: "left" }] });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error.message, /elements\[0\]\.x/);
  assert.equal((await call("POST", `/api/shares/${token}/elements`, {})).status, 400);
  assert.equal((await call("POST", `/api/shares/${token}/elements`, "{", { "Content-Type": "application/json" })).data.error.code, "invalid_json");

  // settings: merged, rev bumped; the reply is the visitor's view of the board
  const patched = await call("PATCH", `/api/shares/${token}`, { appState: { viewBackgroundColor: "#e7f5ff", gridModeEnabled: true } });
  assert.equal(patched.status, 200);
  assert.equal(patched.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(patched.data, {
    board: { name: "Team board", rev: 4, updatedAt: patched.data.board.updatedAt, elementCount: 3 },
  });
  assert.deepEqual((await call("GET", `/api/boards/${id}`)).data.appState, { viewBackgroundColor: "#e7f5ff", gridModeEnabled: true });
  assert.equal((await call("PATCH", `/api/shares/${token}`, { appState: { gridStep: "x" } })).status, 400);
  assert.equal((await call("PATCH", `/api/shares/${token}`, {})).data.board.rev, 4);

  // visitors cannot rename, not even together with a valid change
  for (const body of [{ name: "Hijacked" }, { name: "Team board" }, { name: "Hijacked", appState: { gridSize: 10 } }, { name: null }]) {
    const r = await call("PATCH", `/api/shares/${token}`, body);
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.deepEqual(r.data, { error: { code: "forbidden", message: "Only the owner can rename this board" } });
  }
  const afterRename = (await call("GET", `/api/boards/${id}`)).data;
  assert.equal(afterRename.board.name, "Team board");
  assert.equal(afterRename.board.rev, 4);
  assert.equal(afterRename.appState.gridSize, undefined);

  // images: both ways of uploading, then used by an element
  const put = await call("PUT", `/api/shares/${token}/files/photo`, new Uint8Array([1, 2, 3, 4]), PNG);
  assert.equal(put.status, 201);
  assert.deepEqual(put.data, { file: { id: "photo", mimeType: "image/png", size: 4, createdAt: put.data.file.createdAt } });
  assert.equal((await call("PUT", `/api/shares/${token}/files/photo`, new Uint8Array([1, 2, 3, 4]), PNG)).status, 200);
  assert.equal((await call("PUT", `/api/shares/${token}/files/dot`, { dataURL: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" })).status, 201);
  assert.equal((await call("PUT", `/api/shares/${token}/files/bad`, new Uint8Array([1]), { "Content-Type": "text/html" })).status, 400);
  assert.equal((await call("PUT", `/api/shares/${token}/files/bad%20id`, new Uint8Array([1]), PNG)).status, 400);
  assert.deepEqual((await call("GET", `/api/boards/${id}/files`)).data.files.map((f: any) => f.id).sort(), ["dot", "photo"]);
  assert.equal((await call("GET", `/api/boards/${id}/files/photo`)).data, "\x01\x02\x03\x04");
  // a picture is on offer through a link once an image on the board uses it
  assert.equal((await call("GET", `/api/shares/${token}/files/photo`)).status, 404);
  const img = await call("POST", `/api/shares/${token}/elements`, { elements: [{ type: "image", fileId: "photo", id: "img" }] });
  assert.equal(img.data.rev, 5);
  assert.equal((await call("GET", `/api/shares/${token}/files/photo`)).data, "\x01\x02\x03\x04");
  assert.deepEqual((await call("GET", `/api/shares/${token}`)).data.files.map((f: any) => f.id), ["photo"]);

  // thumbnail: stored for the owner's board picker; the reply gives nothing away
  const thumb = await call("PUT", `/api/shares/${token}/thumbnail?rev=5`, new Uint8Array([7, 7]), PNG);
  assert.equal(thumb.status, 200);
  assert.deepEqual(thumb.data, { ok: true });
  assert.equal(thumb.headers.get("Cache-Control"), "no-store");
  const summary = (await call("GET", `/api/boards/${id}`)).data.board;
  assert.equal(summary.thumbnailRev, 5);
  assert.equal(summary.rev, 5); // a thumbnail does not bump rev
  assert.equal((await call("GET", `/api/boards/${id}/thumbnail`)).data, "\x07\x07");
  assert.equal((await call("PUT", `/api/shares/${token}/thumbnail`, new Uint8Array([1]), { "Content-Type": "image/svg+xml" })).status, 400);
  assert.equal((await call("PUT", `/api/shares/${token}/thumbnail?rev=-1`, new Uint8Array([1]), PNG)).status, 400);
  assert.equal((await call("PUT", `/api/shares/${token}/thumbnail`, new Uint8Array(2 * 1024 * 1024 + 1), PNG)).status, 413);

  // a view link to the same board sees the edit link's work
  const view = await newShare(call, id, "view");
  const seen = (await call("GET", `/api/shares/${view}`)).data;
  assert.equal(seen.board.rev, 5);
  assert.deepEqual(seen.elements.map((e: any) => e.id).sort(), ["box", "full", "img", "label"]);
});

test("a link only does what a link may: everything else under /api/shares is missing", async () => {
  const { call, newBoard } = setup();
  const id = await newBoard({ elements: [{ type: "rectangle", id: "r1" }] });
  const token = await newShare(call, id, "edit");
  const not: [string, string][] = [
    ["GET", "/export"],
    ["GET", "/files"],
    ["GET", "/thumbnail"],
    ["GET", "/shares"],
    ["POST", "/shares"],
    ["POST", "/duplicate"],
    ["POST", "/restore"],
    ["POST", ""],
    ["PUT", ""],
    ["DELETE", "/elements/r1"],
    ["DELETE", "/thumbnail"],
    ["DELETE", "/files/x"],
  ];
  for (const [method, sub] of not) {
    const r = await call(method, `/api/shares/${token}${sub}`, method === "GET" || method === "DELETE" ? undefined : {});
    assert.equal(r.status, 404, `${method} ${sub}`);
    assert.match(r.data.error.message, /no API endpoint/, `${method} ${sub}`);
  }
  assert.equal((await call("GET", "/api/shares")).status, 404);
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.elementCount, 1);
});

test("a token never reaches another board", async () => {
  const { call, newBoard } = setup();
  // two boards with the same element and file ids
  const a = await newBoard({ name: "Board A", elements: [{ type: "rectangle", id: "same", x: 1 }, { type: "ellipse", id: "onlyA" }, { type: "image", id: "imgA", fileId: "pic" }] });
  const b = await newBoard({ name: "Board B", elements: [{ type: "rectangle", id: "same", x: 2 }, { type: "diamond", id: "onlyB" }, { type: "image", id: "imgB", fileId: "secret" }] });
  await call("PUT", `/api/boards/${a}/files/pic`, new Uint8Array([0xa]), PNG);
  await call("PUT", `/api/boards/${b}/files/pic`, new Uint8Array([0xb]), PNG);
  await call("PUT", `/api/boards/${b}/files/secret`, new Uint8Array([0xb, 0xb]), PNG);
  const tokenA = await newShare(call, a, "edit");
  const tokenB = await newShare(call, b, "view");
  const bBefore = (await call("GET", `/api/boards/${b}?includeDeleted=true`)).data;

  const replies: string[] = [];
  const viaA = async (method: string, sub: string, body?: unknown, headers?: Record<string, string>) => {
    const r = await call(method, `/api/shares/${tokenA}${sub}`, body, headers);
    replies.push(JSON.stringify(r.data) + JSON.stringify([...r.headers]));
    return r;
  };

  // reads show board A only
  const got = await viaA("GET", "");
  assert.equal(got.data.board.name, "Board A");
  assert.deepEqual(got.data.elements.map((e: any) => [e.id, e.x]), [["same", 1], ["onlyA", 0], ["imgA", 0]]);
  assert.deepEqual(got.data.files.map((f: any) => f.id), ["pic"]);
  assert.deepEqual((await viaA("GET", "/elements?since=0")).data.elements.map((e: any) => e.id), ["same", "onlyA", "imgA"]);
  assert.equal((await viaA("GET", "/files/pic")).data, "\n");
  assert.equal((await viaA("GET", "/files/secret")).status, 404);

  // writes that name B's things change A (or fail), never B
  assert.deepEqual((await viaA("POST", "/elements", { elements: [{ id: "same", x: 111 }] })).data.results, [{ id: "same", status: "updated" }]);
  const stranger = await viaA("POST", "/elements", { elements: [{ id: "onlyB", x: 5 }] });
  assert.equal(stranger.status, 400); // no such element on A: "include type to create it"
  assert.equal((await viaA("POST", "/elements", { elements: [{ id: "onlyB", isDeleted: true, type: "diamond" }] })).status, 200);
  assert.equal((await viaA("PUT", "/files/secret", new Uint8Array([0xa, 0xa, 0xa]), PNG)).status, 201);
  assert.equal((await viaA("PUT", "/files/pic", new Uint8Array([0xa, 0xa]), PNG)).status, 200);
  assert.equal((await viaA("PATCH", "", { appState: { viewBackgroundColor: "#000000" } })).status, 200);
  assert.equal((await viaA("PUT", "/thumbnail", new Uint8Array([1]), PNG)).status, 200);
  // a board id or another token where the token belongs gets nowhere
  for (const notAToken of [a, b, `${tokenA}x`, tokenA.slice(0, -1), tokenA.toLowerCase(), "%2e%2e", encodeURIComponent(`../boards/${b}`)]) {
    const r = await call("GET", `/api/shares/${notAToken}/elements`);
    assert.equal(r.status, 404, notAToken);
    replies.push(JSON.stringify(r.data));
  }
  for (const sub of ["/files/nope", "/elements?since=-1", "/files/bad%20id"]) await viaA("GET", sub);
  await viaA("PUT", "/files/bad%20id", new Uint8Array([1]), PNG);
  await viaA("PATCH", "", { name: "x" });
  await viaA("PUT", "/thumbnail", new Uint8Array([]), PNG);

  // board B is exactly as it was
  assert.deepEqual((await call("GET", `/api/boards/${b}?includeDeleted=true`)).data, bBefore);
  assert.equal((await call("GET", `/api/boards/${b}/files/pic`)).data, "\x0b");
  assert.equal((await call("GET", `/api/boards/${b}/files/secret`)).data, "\x0b\x0b");
  assert.equal((await call("GET", `/api/boards/${b}/thumbnail`)).status, 404);
  // and B's link shows B, untouched by all of the above
  const viaB = (await call("GET", `/api/shares/${tokenB}`)).data;
  assert.equal(viaB.board.name, "Board B");
  assert.deepEqual(viaB.elements.map((e: any) => [e.id, e.x]), [["same", 2], ["onlyB", 0], ["imgB", 0]]);
  assert.deepEqual(viaB.files.map((f: any) => [f.id, f.size]), [["secret", 2]]);
  // while A took the changes
  const aNow = (await call("GET", `/api/boards/${a}`)).data;
  assert.equal(aNow.elements.find((e: any) => e.id === "same").x, 111);
  assert.deepEqual(aNow.files.map((f: any) => [f.id, f.size]).sort(), [["pic", 2], ["secret", 3]]);
  assert.equal(aNow.appState.viewBackgroundColor, "#000000");

  // nothing a visitor was sent names a board id (not even an error message)
  assert.ok(replies.length > 20);
  for (const text of replies) {
    assert.ok(!text.includes(a), `reply contains board A's id: ${text.slice(0, 300)}`);
    assert.ok(!text.includes(b), `reply contains board B's id: ${text.slice(0, 300)}`);
    assert.ok(!text.includes("Board B"), `reply contains board B's name: ${text.slice(0, 300)}`);
  }
});

test("unknown, revoked, expired and trashed links all answer the same 404", async () => {
  const { call, newBoard, db } = setup();
  const id = await newBoard({ name: "Gone?", elements: [{ type: "rectangle", id: "r1" }] });
  await call("PUT", `/api/boards/${id}/files/pic`, new Uint8Array([1]), PNG);
  const trashedBoard = await newBoard({ name: "In the trash" });
  await call("PUT", `/api/boards/${trashedBoard}/files/pic`, new Uint8Array([1]), PNG);

  const expire = (token: string, at: string | null) =>
    db.prepare("UPDATE share_links SET expires_at = ? WHERE token = ?").run(at, token);
  const dead: Record<string, string> = { unknown: "A".repeat(43), "not a token": "x" };
  for (const access of ["view", "edit"] as const) {
    dead[`revoked ${access}`] = await newShare(call, id, access);
    await call("DELETE", `/api/shares/${dead[`revoked ${access}`]}`);
    dead[`expired ${access}`] = await newShare(call, id, access);
    expire(dead[`expired ${access}`], new Date(Date.now() - 1000).toISOString());
    dead[`trashed ${access}`] = await newShare(call, trashedBoard, access);
  }
  // an expiry the server cannot read counts as expired
  dead["unreadable expiry"] = await newShare(call, id, "edit");
  expire(dead["unreadable expiry"], "next week");
  const live = await newShare(call, id, "edit");
  const before = (await call("GET", `/api/boards/${id}`)).data;
  await call("DELETE", `/api/boards/${trashedBoard}`);

  // requests with something else wrong with them are told about the link first
  const broken: typeof WRITES = [
    ["GET", "/elements?since=x", undefined],
    ["GET", "/files/bad%20id", undefined],
    ["POST", "/elements", "not json", { "Content-Type": "application/json" }],
    ["POST", "/elements", { elements: [{ x: "left" }] }],
    ["PATCH", "", { name: "Mine" }],
    ["PUT", "/files/bad%20id", new Uint8Array([1]), PNG],
    ["PUT", "/files/f", new Uint8Array([1]), { "Content-Type": "text/html" }],
    ["PUT", "/thumbnail?rev=-1", new Uint8Array([1]), PNG],
    ["PUT", "/thumbnail", new Uint8Array([]), { "Content-Type": "text/plain" }],
  ];
  const seen = new Set<string>();
  for (const [why, token] of Object.entries(dead)) {
    for (const [method, sub, body, headers] of [...READS.map((r) => [...r, undefined, undefined] as const), ...WRITES, ...broken]) {
      const res = await call(method, `/api/shares/${token}${sub}`, body, headers);
      const what = `${why}: ${method} ${sub}`;
      assert.equal(res.status, 404, what);
      assert.deepEqual(res.data, DEAD, what);
      assert.equal(res.headers.get("Cache-Control"), "no-store", what);
      // byte for byte the same reply whatever the reason (apart from the Date header, if any)
      seen.add(JSON.stringify([res.status, res.data, [...res.headers].filter(([k]) => k !== "date").sort()]));
    }
  }
  assert.equal(seen.size, 1, [...seen].join("\n"));
  // none of those requests wrote anything
  assert.deepEqual((await call("GET", `/api/boards/${id}`)).data, before);
  assert.equal((await call("GET", `/api/boards/${trashedBoard}`)).data.board.rev, 0);
  assert.equal((await call("GET", `/api/boards/${trashedBoard}/files/new`)).status, 404);

  // the live link next to them is fine
  assert.equal((await call("GET", `/api/shares/${live}`)).status, 200);

  // restoring the board brings its links back
  await call("POST", `/api/boards/${trashedBoard}/restore`);
  const back = await call("GET", `/api/shares/${dead["trashed view"]}`);
  assert.equal(back.status, 200);
  assert.equal(back.data.board.name, "In the trash");
  assert.deepEqual((await call("POST", `/api/shares/${dead["trashed view"]}/elements`, { elements: [] })).data, VIEW_ONLY);
  assert.equal((await call("POST", `/api/shares/${dead["trashed edit"]}/elements`, { elements: [{ type: "ellipse" }] })).data.rev, 1);

  // a link whose expiry lies ahead works; revoking is final even then
  expire(dead["expired edit"], new Date(Date.now() + 60_000).toISOString());
  assert.equal((await call("GET", `/api/shares/${dead["expired edit"]}`)).status, 200);
  expire(dead["revoked edit"], new Date(Date.now() + 60_000).toISOString());
  assert.equal((await call("GET", `/api/shares/${dead["revoked edit"]}`)).status, 404);
  // the owner still reaches the board itself while its links are dead
  assert.equal((await call("GET", `/api/boards/${id}`)).status, 200);
});

test("a link revoked while a request's body is still arriving does not write", async () => {
  const { app, call, newBoard } = setup();
  const id = await newBoard();
  const token = await newShare(call, id, "edit");
  const text = JSON.stringify({ elements: [{ type: "rectangle", id: "late" }] });
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent === 0) {
        controller.enqueue(new TextEncoder().encode(text.slice(0, 10)));
      } else {
        // by now the request has been let in (the link was fine) and is waiting for the rest of its body
        await new Promise((r) => setTimeout(r, 20));
        await call("DELETE", `/api/shares/${token}`);
        controller.enqueue(new TextEncoder().encode(text.slice(10)));
        controller.close();
      }
      sent++;
    },
  });
  const res = await app.request(`/api/shares/${token}/elements`, {
    method: "POST",
    // with a declared length the server hands the body to the route as it arrives
    headers: { "Content-Type": "application/json", "Content-Length": String(text.length) },
    body,
    duplex: "half",
  } as RequestInit);
  assert.equal(sent, 2);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), DEAD);
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.rev, 0);
});

/** A board whose owner has deleted things that must stay out of a visitor's sight. Returns what the stored copies look like. */
async function boardWithDeletedThings(call: Call, newBoard: (body?: unknown) => Promise<string>) {
  const id = await newBoard({
    name: "Cleaned up",
    elements: [
      { type: "rectangle", id: "keep", x: 10, y: 20 },
      { type: "text", id: "gone-text", text: "SECRET salary list", x: 111, y: 222, strokeColor: "#c0ffee", link: "https://SECRET.example/doc", groupIds: ["SECRET-group"] },
      { type: "rectangle", id: "gone-box", x: 333, y: 444, width: 555, height: 666, backgroundColor: "#c0ffee", customData: { note: "SECRET note" } },
      { type: "text", id: "gone-label", text: "SECRET label", containerId: "gone-box" },
      { type: "arrow", id: "gone-arrow", x: 7, y: 8, points: [[0, 0], [123, 456], [789, 12]], endBinding: { elementId: "keep" } },
      { type: "line", id: "gone-line", points: [[0, 0], [321, 654]] },
      { type: "freedraw", id: "gone-draw", points: [[0, 0], [11, 22], [33, 44]], pressures: [0.1, 0.2, 0.3] },
      { type: "image", id: "gone-image", fileId: "SECRET-picture", x: 77, width: 88, height: 99 },
      { type: "frame", id: "gone-frame", name: "SECRET frame", width: 400, height: 300 },
      { type: "embeddable", id: "gone-embed", link: "https://SECRET.example/video" },
      { type: "image", id: "live-image", fileId: "shown-picture" },
    ],
  });
  await call("PUT", `/api/boards/${id}/files/SECRET-picture`, new Uint8Array([0x53, 0x45, 0x43]), PNG);
  await call("PUT", `/api/boards/${id}/files/shown-picture`, new Uint8Array([1, 2, 3]), PNG);
  await call("PUT", `/api/boards/${id}/files/never-used`, new Uint8Array([0x53, 0x45]), PNG);
  // a full element, as the browser app would have stored and then deleted it
  await call("POST", `/api/boards/${id}/elements`, {
    elements: [fullElement("gone-full", 7, 70, { index: "c1", x: 909, strokeColor: "#c0ffee", customData: { SECRET: true }, isDeleted: true })],
  });
  const gone = ["gone-text", "gone-box", "gone-arrow", "gone-line", "gone-draw", "gone-image", "gone-frame", "gone-embed"];
  const del = await call("POST", `/api/boards/${id}/elements`, { elements: gone.map((g) => ({ id: g, isDeleted: true })) });
  assert.equal(del.status, 200);
  const stored = (await call("GET", `/api/boards/${id}/elements?since=0`)).data.elements.filter((e: any) => e.isDeleted);
  assert.deepEqual(stored.map((e: any) => e.id).sort(), [...gone, "gone-full", "gone-label"].sort());
  return { id, stored: stored as any[], rev: del.data.rev as number };
}

/** Nothing in a reply may come from the deleted things of boardWithDeletedThings(). */
function assertNoSecrets(reply: unknown, what: string) {
  const text = JSON.stringify(reply);
  for (const secret of ["SECRET", "c0ffee", "salary"]) {
    assert.ok(!text.includes(secret), `${what} contains "${secret}": ${text.slice(0, 400)}`);
  }
}

const BASE_SKELETON = {
  x: 0, y: 0, width: 0, height: 0, angle: 0,
  strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
  roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1,
  isDeleted: true, boundElements: null, link: null, locked: false,
};
const LINEAR_SKELETON = {
  points: [[0, 0], [0, 0]], lastCommittedPoint: null, startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: null,
};
const SKELETON_BY_TYPE: Record<string, object> = {
  rectangle: {},
  embeddable: {},
  text: {
    text: "", originalText: "", fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top",
    containerId: null, autoResize: true, lineHeight: 1.25,
  },
  line: LINEAR_SKELETON,
  arrow: { ...LINEAR_SKELETON, elbowed: false },
  freedraw: { points: [], pressures: [], simulatePressure: true, lastCommittedPoint: null },
  image: { fileId: null, status: "pending", scale: [1, 1], crop: null },
  frame: { name: null },
};
/** What a visitor is sent for a stored tombstone: its identity and version, nothing of its content. */
const skeletonOf = (stored: any) => ({
  ...BASE_SKELETON,
  ...SKELETON_BY_TYPE[stored.type],
  id: stored.id,
  type: stored.type,
  version: stored.version,
  versionNonce: stored.versionNonce,
  index: stored.index,
  updated: stored.updated,
});

test("through a link, deleted elements are bare skeletons: in the change feed and in 'stale' replies", async () => {
  const { call, newBoard } = setup();
  const { id, stored, rev } = await boardWithDeletedThings(call, newBoard);
  // the owner deleted all of it before any link existed
  const links = { view: await newShare(call, id, "view"), edit: await newShare(call, id, "edit") };
  const byId = (list: any[]) => Object.fromEntries(list.map((e) => [e.id, e]));
  // what is stored is the full element, so there is something to hide
  assert.equal(byId(stored)["gone-text"].text, "SECRET salary list");
  assert.equal(byId(stored)["gone-image"].fileId, "SECRET-picture");
  assert.deepEqual(byId(stored)["gone-arrow"].points, [[0, 0], [123, 456], [789, 12]]);

  for (const [kind, token] of Object.entries(links)) {
    for (const since of [0, 1, rev - 1]) {
      const feed = await call("GET", `/api/shares/${token}/elements?since=${since}`);
      assert.equal(feed.status, 200);
      const tombstones = feed.data.elements.filter((e: any) => e.isDeleted);
      assert.ok(tombstones.length >= 9, `${kind} since=${since}`);
      for (const t of tombstones) {
        // exactly the skeleton: these keys, these values, whatever the element used to be
        assert.deepEqual(t, skeletonOf(byId(stored)[t.id]), `${kind} since=${since} ${t.id}`);
      }
      assertNoSecrets(tombstones, `${kind} link, since=${since}`);
      if (since === 0) {
        assert.deepEqual(tombstones.map((t: any) => t.id).sort(), stored.map((s) => s.id).sort());
        // live elements are sent whole, in between, in stacking order
        const live = feed.data.elements.filter((e: any) => !e.isDeleted);
        assert.deepEqual(live.map((e: any) => [e.id, e.x, e.y]), [["keep", 10, 20], ["live-image", 0, 0]]);
        assert.equal(live[1].fileId, "shown-picture");
        const order = feed.data.elements.map((e: any) => e.index);
        assert.deepEqual(order, [...order].sort());
      }
    }
    // the other reads have live elements only
    for (const sub of ["", "/elements"]) {
      const r = await call("GET", `/api/shares/${token}${sub}`);
      assert.deepEqual(r.data.elements.map((e: any) => e.id), ["keep", "live-image"], `${kind} ${sub}`);
      assertNoSecrets(r.data, `${kind} link, GET ${sub}`);
    }
  }

  // "stale": an edit link that sends an older copy of a deleted element gets the skeleton back, not the content
  const older = ["gone-text", "gone-image", "gone-arrow", "gone-full"].map((g) => fullElement(g, 1, 1, { index: "a0" }));
  const sync = await call("POST", `/api/shares/${links.edit}/elements`, { elements: [...older, fullElement("keep", 0, 0)] });
  assert.equal(sync.status, 200);
  assert.deepEqual(sync.data.results.map((r: any) => r.status), ["stale", "stale", "stale", "stale", "stale"]);
  assert.deepEqual(sync.data.stale.slice(0, 4), ["gone-text", "gone-image", "gone-arrow", "gone-full"].map((g) => skeletonOf(byId(stored)[g])));
  assertNoSecrets(sync.data.stale.slice(0, 4), "stale tombstones");
  // a stale element that is on the board comes back whole, as on the board route
  assert.equal(sync.data.stale[4].id, "keep");
  assert.equal(sync.data.stale[4].x, 10);
  assert.equal(sync.data.stale[4].isDeleted, false);
  // same version and nonce as the stored tombstone: "unchanged", and still nothing to see
  const same = await call("POST", `/api/shares/${links.edit}/elements`, { elements: [fullElement("gone-full", 7, 70)] });
  assert.deepEqual(same.data, { rev, results: [{ id: "gone-full", status: "unchanged" }], stale: [] });

  // the owner's routes still give the owner everything
  const ownerFeed = (await call("GET", `/api/boards/${id}/elements?since=0`)).data.elements.filter((e: any) => e.isDeleted);
  assert.deepEqual(ownerFeed, stored);
  assert.equal(byId(ownerFeed)["gone-box"].customData.note, "SECRET note");
  const withDeleted = (await call("GET", `/api/boards/${id}?includeDeleted=true`)).data.elements;
  assert.equal(byId(withDeleted)["gone-text"].text, "SECRET salary list");
  assert.equal(byId(withDeleted)["gone-label"].text, "SECRET label");
  const ownerStale = await call("POST", `/api/boards/${id}/elements`, { elements: [fullElement("gone-text", 1, 1)] });
  assert.deepEqual(ownerStale.data.stale, [byId(stored)["gone-text"]]);
  assert.equal(ownerStale.data.stale[0].link, "https://SECRET.example/doc");

  // an element deleted while the link is in use arrives as a skeleton with the new version
  const before = (await call("GET", `/api/shares/${links.view}/elements`)).data;
  const keepLive = before.elements.find((e: any) => e.id === "keep");
  await call("DELETE", `/api/boards/${id}/elements/keep`);
  const after = (await call("GET", `/api/shares/${links.view}/elements?since=${before.rev}`)).data;
  assert.equal(after.elements.length, 1);
  assert.deepEqual(after.elements[0], {
    ...skeletonOf(keepLive),
    version: keepLive.version + 1,
    versionNonce: after.elements[0].versionNonce,
    updated: after.elements[0].updated,
  });
  assert.notEqual(after.elements[0].versionNonce, keepLive.versionNonce);
});

test("through a link, only the pictures of images that are on the board exist", async () => {
  const { call, newBoard } = setup();
  const { id } = await boardWithDeletedThings(call, newBoard);
  // a file id named by something that is not an image does not count
  await call("POST", `/api/boards/${id}/elements`, { elements: [{ type: "rectangle", id: "not-an-image", fileId: "never-used" }] });
  const links = { view: await newShare(call, id, "view"), edit: await newShare(call, id, "edit") };
  const missing = (fileId: string) => ({ error: { code: "not_found", message: `file "${fileId}" not found on this board` } });

  for (const [kind, token] of Object.entries(links)) {
    const board = (await call("GET", `/api/shares/${token}`)).data;
    assert.deepEqual(board.files.map((f: any) => [f.id, f.mimeType, f.size]), [["shown-picture", "image/png", 3]], kind);
    assert.equal((await call("GET", `/api/shares/${token}/files/shown-picture`)).data, "\x01\x02\x03", kind);
    // a deleted image's picture, and one nothing uses, answer exactly like a file that never existed
    for (const fileId of ["SECRET-picture", "never-used", "no-such-file"]) {
      const r = await call("GET", `/api/shares/${token}/files/${fileId}`);
      assert.equal(r.status, 404, `${kind} ${fileId}`);
      assert.deepEqual(r.data, missing(fileId), `${kind} ${fileId}`);
      assert.equal(r.headers.get("Cache-Control"), "no-store");
    }
  }

  // the owner still has them all
  assert.deepEqual((await call("GET", `/api/boards/${id}`)).data.files.map((f: any) => f.id).sort(), ["SECRET-picture", "never-used", "shown-picture"]);
  assert.deepEqual((await call("GET", `/api/boards/${id}/files`)).data.files.map((f: any) => f.id).sort(), ["SECRET-picture", "never-used", "shown-picture"]);
  assert.equal((await call("GET", `/api/boards/${id}/files/SECRET-picture`)).data, "SEC");
  assert.equal((await call("GET", `/api/boards/${id}/files/never-used`)).data, "SE");

  // a picture comes and goes with its image
  const files = async () => (await call("GET", `/api/shares/${links.view}`)).data.files.map((f: any) => f.id);
  await call("DELETE", `/api/boards/${id}/elements/live-image`);
  assert.deepEqual(await files(), []);
  assert.deepEqual((await call("GET", `/api/shares/${links.view}/files/shown-picture`)).data, missing("shown-picture"));
  await call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "live-image", isDeleted: false }] }); // the owner brings it back
  assert.deepEqual(await files(), ["shown-picture"]);
  assert.equal((await call("GET", `/api/shares/${links.edit}/files/shown-picture`)).status, 200);

  // an edit link's own upload: stored at once, on offer once an image uses it
  assert.equal((await call("PUT", `/api/shares/${links.edit}/files/fresh`, new Uint8Array([4, 5]), PNG)).status, 201);
  assert.deepEqual((await call("GET", `/api/shares/${links.edit}/files/fresh`)).data, missing("fresh"));
  assert.equal((await call("GET", `/api/boards/${id}/files/fresh`)).data, "\x04\x05");
  await call("POST", `/api/shares/${links.edit}/elements`, { elements: [{ type: "image", id: "fresh-image", fileId: "fresh" }] });
  assert.deepEqual(await files(), ["shown-picture", "fresh"]);
  assert.equal((await call("GET", `/api/shares/${links.view}/files/fresh`)).data, "\x04\x05");
});

test("through a link, a partial update cannot bring a deleted element back", async () => {
  const { call, newBoard } = setup();
  const { id, stored, rev } = await boardWithDeletedThings(call, newBoard);
  const view = await newShare(call, id, "view");
  const edit = await newShare(call, id, "edit");
  const gone = (elementId: string) => ({ error: { code: "not_found", message: `no element "${elementId}" on this board` } });
  const boardNow = async () => (await call("GET", `/api/boards/${id}?includeDeleted=true`)).data;
  const before = await boardNow();

  const attempts: [string, object[]][] = [
    ["gone-text", [{ id: "gone-text", isDeleted: false }]],
    ["gone-text", [{ id: "gone-text", x: 5 }]],
    ["gone-text", [{ id: "gone-text", isDeleted: true }]],
    ["gone-text", [{ id: "gone-text", type: "text", text: "mine now" }]],
    ["gone-image", [{ id: "gone-image", isDeleted: false, x: 0 }]],
    ["gone-full", [{ id: "gone-full", isDeleted: false }]],
    // one such entry refuses the whole batch
    ["gone-box", [{ type: "ellipse", id: "bystander" }, { id: "keep", x: 999 }, { id: "gone-box", isDeleted: false }]],
    // deleted earlier in the same batch: just as gone
    ["keep", [{ id: "keep", isDeleted: true }, { id: "keep", isDeleted: false }]],
  ];
  for (const [elementId, elements] of attempts) {
    const r = await call("POST", `/api/shares/${edit}/elements`, { elements });
    assert.equal(r.status, 404, JSON.stringify(elements));
    assert.deepEqual(r.data, gone(elementId), JSON.stringify(elements));
    assertNoSecrets(r.data, "refusal");
    // a view link is told it may not write at all, as ever
    assert.deepEqual((await call("POST", `/api/shares/${view}/elements`, { elements })).data, VIEW_ONLY);
  }
  assert.deepEqual(await boardNow(), before); // nothing was written, not even the valid entries of a batch
  assert.equal(before.board.rev, rev);

  // deleting through the link works once; after that the element is gone for the link too
  const del = await call("POST", `/api/shares/${edit}/elements`, { elements: [{ id: "keep", isDeleted: true }] });
  assert.deepEqual(del.data.results, [{ id: "keep", status: "updated" }]);
  assert.deepEqual((await call("POST", `/api/shares/${edit}/elements`, { elements: [{ id: "keep", isDeleted: true }] })).data, gone("keep"));

  // the app's undo still works: a full element with a higher version, carrying its own content
  const keepTombstone = (await boardNow()).elements.find((e: any) => e.id === "keep");
  const undo = await call("POST", `/api/shares/${edit}/elements`, {
    elements: [fullElement("keep", keepTombstone.version + 1, 5, { index: keepTombstone.index, x: 10, y: 20 })],
  });
  assert.deepEqual(undo.data.results, [{ id: "keep", status: "updated" }]);
  assert.deepEqual(undo.data.stale, []);
  const textTombstone = stored.find((e) => e.id === "gone-text");
  const redo = await call("POST", `/api/shares/${edit}/elements`, {
    elements: [fullElement("gone-text", textTombstone.version + 1, 5, { type: "text", text: "typed again by the visitor", index: textTombstone.index })],
  });
  assert.deepEqual(redo.data.results, [{ id: "gone-text", status: "updated" }]);
  const viaLink = (await call("GET", `/api/shares/${view}`)).data;
  assert.deepEqual(viaLink.elements.map((e: any) => e.id).sort(), ["gone-text", "keep", "live-image"]);
  assert.equal(viaLink.elements.find((e: any) => e.id === "gone-text").text, "typed again by the visitor");
  assertNoSecrets(viaLink, "board after the visitor's own re-creation");
  // and once it is on the board again, partial edits through the link work as usual
  assert.equal((await call("POST", `/api/shares/${edit}/elements`, { elements: [{ id: "keep", x: 11 }] })).status, 200);

  // an id that never existed is answered as on the board route
  const unknown = await call("POST", `/api/shares/${edit}/elements`, { elements: [{ id: "never-was", x: 1 }] });
  assert.equal(unknown.status, 400);

  // the owner can still bring a deleted element back with a partial update, content and all
  const restored = await call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "gone-box", isDeleted: false }] });
  assert.deepEqual(restored.data.results, [{ id: "gone-box", status: "updated" }]);
  const box = (await call("GET", `/api/boards/${id}`)).data.elements.find((e: any) => e.id === "gone-box");
  assert.equal(box.customData.note, "SECRET note");
  assert.equal(box.width, 555);
  assert.equal((await call("POST", `/api/boards/${id}/elements`, { elements: [{ id: "gone-line", isDeleted: true }] })).data.results[0].status, "unchanged");
});

test("duplicating a board does not copy its links; deleting it for good removes them", async () => {
  const { call, newBoard, db } = setup();
  const id = await newBoard({ name: "Original", elements: [{ type: "rectangle", id: "r1" }] });
  const view = await newShare(call, id, "view");
  const edit = await newShare(call, id, "edit");
  const keep = await newBoard({ name: "Bystander" });
  const keepToken = await newShare(call, keep, "view");
  const rows = () => (db.prepare("SELECT COUNT(*) AS n FROM share_links").get() as { n: number }).n;
  assert.equal(rows(), 3);

  const copy = (await call("POST", `/api/boards/${id}/duplicate`)).data.board;
  assert.equal(copy.shareCount, 0);
  assert.deepEqual((await call("GET", `/api/boards/${copy.id}/shares?all=true`)).data, { shares: [] });
  assert.equal(rows(), 3);
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.shareCount, 2);
  // the links still open the original, not the copy
  await call("POST", `/api/shares/${edit}/elements`, { elements: [{ type: "ellipse", id: "new" }] });
  assert.equal((await call("GET", `/api/boards/${copy.id}`)).data.board.elementCount, 1);
  assert.equal((await call("GET", `/api/shares/${view}`)).data.board.elementCount, 2);

  // moving to the trash keeps the rows; deleting for good removes them
  await call("DELETE", `/api/boards/${id}`);
  assert.equal(rows(), 3);
  assert.deepEqual((await call("DELETE", `/api/boards/${id}?permanent=true`)).data, { deleted: true, id });
  assert.equal(rows(), 1);
  for (const token of [view, edit]) {
    const r = await call("GET", `/api/shares/${token}`);
    assert.equal(r.status, 404);
    assert.deepEqual(r.data, DEAD);
    assert.equal((await call("DELETE", `/api/shares/${token}`)).status, 404);
  }
  assert.equal((await call("GET", `/api/shares/${keepToken}`)).status, 200);
});

test("with API_TOKEN: links work without it, the owner's routes do not", async () => {
  const { app, call } = setup({ apiToken: "s3cret" });
  const auth = { Authorization: "Bearer s3cret" };
  const id = (await call("POST", "/api/boards", { name: "Locked up", elements: [{ type: "rectangle", id: "r1" }, { type: "image", id: "i1", fileId: "pic" }] }, auth)).data.board.id as string;
  await call("PUT", `/api/boards/${id}/files/pic`, new Uint8Array([1, 2]), { ...PNG, ...auth });

  // making, listing and revoking links is the owner's
  for (const [method, url, body] of [
    ["POST", `/api/boards/${id}/shares`, { access: "edit" }],
    ["GET", `/api/boards/${id}/shares`, undefined],
  ] as const) {
    const r = await call(method, url, body);
    assert.equal(r.status, 401, `${method} ${url}`);
    assert.equal(r.data.error.code, "unauthorized");
  }
  const view = await newShare(call, id, "view", auth);
  const edit = await newShare(call, id, "edit", auth);
  assert.equal((await call("GET", `/api/boards/${id}/shares`, undefined, auth)).data.shares.length, 2);

  // no credentials at all: the token in the path is enough
  const got = await call("GET", `/api/shares/${view}`);
  assert.equal(got.status, 200);
  assert.equal(got.data.board.name, "Locked up");
  assert.equal((await call("GET", `/api/shares/${view}/elements?since=0`)).status, 200);
  assert.equal((await call("GET", `/api/shares/${view}/files/pic`)).data, "\x01\x02");
  assert.equal((await app.request(`/api/shares/${view}`, { method: "HEAD" })).status, 200);
  assert.deepEqual((await call("POST", `/api/shares/${view}/elements`, { elements: [] })).data, VIEW_ONLY);
  assert.equal((await call("POST", `/api/shares/${edit}/elements`, { elements: [{ type: "ellipse", id: "e1" }] })).data.rev, 2);
  assert.equal((await call("PATCH", `/api/shares/${edit}`, { appState: { gridSize: 20 } })).data.board.rev, 3);
  assert.equal((await call("PUT", `/api/shares/${edit}/files/f2`, new Uint8Array([3]), PNG)).status, 201);
  assert.deepEqual((await call("PUT", `/api/shares/${edit}/thumbnail`, new Uint8Array([3]), PNG)).data, { ok: true });
  // wrong or stale owner credentials sent along do not get in the way
  assert.equal((await call("GET", `/api/shares/${view}`, undefined, { Authorization: "Bearer wrong", Cookie: "excalidraw_session=old" })).status, 200);
  // dead links answer 404, not 401
  assert.deepEqual((await call("GET", "/api/shares/nope")).data, DEAD);
  assert.deepEqual((await call("POST", "/api/shares/nope/elements", { elements: [] })).data, DEAD);

  // a visitor cannot revoke, not even their own link
  for (const token of [view, edit, "nope"]) {
    const r = await call("DELETE", `/api/shares/${token}`);
    assert.equal(r.status, 401);
    assert.equal(r.data.error.code, "unauthorized");
  }
  assert.equal((await call("DELETE", `/api/shares/${view}`, undefined, { Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await call("GET", `/api/shares/${view}`)).status, 200);

  // a token opens nothing else: the owner's routes still want the API token
  const ownerOnly: [string, string, unknown?][] = [
    ["GET", "/api/boards"],
    ["POST", "/api/boards", {}],
    ["GET", `/api/boards/${id}`],
    ["PATCH", `/api/boards/${id}`, { name: "x" }],
    ["DELETE", `/api/boards/${id}`],
    ["POST", `/api/boards/${id}/restore`],
    ["POST", `/api/boards/${id}/duplicate`],
    ["GET", `/api/boards/${id}/export`],
    ["GET", `/api/boards/${id}/elements`],
    ["POST", `/api/boards/${id}/elements`, { elements: [] }],
    ["DELETE", `/api/boards/${id}/elements/r1`],
    ["GET", `/api/boards/${id}/files`],
    ["GET", `/api/boards/${id}/files/pic`],
    ["GET", `/api/boards/${id}/thumbnail`],
    ["DELETE", `/api/boards/${id}/thumbnail`],
    ["GET", "/api/library"],
    ["PUT", "/api/library", { libraryItems: [] }],
    ["GET", "/api/openapi.json"],
    ["GET", "/api/shares"],
    ["GET", `/api/boards/${view}`], // a share token is not a board id
    ["DELETE", `/api/shares/${edit}/elements/r1`],
  ];
  for (const [method, url, body] of ownerOnly) {
    const tries: Record<string, string>[] = [{}, { Authorization: `Bearer ${edit}` }, { Cookie: `excalidraw_session=${edit}` }];
    for (const headers of tries) {
      const r = await call(method, url, body, headers);
      assert.equal(r.status, 401, `${method} ${url}`);
    }
  }
  assert.equal((await call("GET", `/api/boards/${id}`, undefined, auth)).data.board.name, "Locked up");

  // the owner revokes; the link is dead for everyone
  const revoked = await call("DELETE", `/api/shares/${edit}`, undefined, auth);
  assert.equal(revoked.status, 200);
  assert.ok(revoked.data.share.revokedAt);
  assert.deepEqual((await call("POST", `/api/shares/${edit}/elements`, { elements: [] })).data, DEAD);
});

test("the real server over HTTP: a visitor gets the link's board and the app page, nothing else", async (t) => {
  const { dir } = setup();
  const root = path.join(dir, "dist");
  mkdirSync(path.join(root, "assets"), { recursive: true });
  writeFileSync(path.join(root, "index.html"), "<!doctype html><title>app</title>");
  writeFileSync(path.join(root, "assets", "index-abc123.js"), "console.log(1)");

  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/index.ts"], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", DB_PATH: path.join(dir, "real.db"), API_TOKEN: "s3cret", STATIC_DIR: root, ALLOWED_ORIGINS: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(
    () =>
      new Promise<void>((done) => {
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.on("exit", () => done());
        child.kill("SIGTERM");
      }),
  );
  const base = await new Promise<string>((resolve, reject) => {
    let out = "";
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => {
      out += d;
      const m = /listening on (http:\/\/[\d.]+:\d+)/.exec(out);
      if (m) resolve(m[1]);
    });
    child.on("exit", (code) => reject(new Error(`server exited early (${code}): ${err}`)));
  });
  const auth = { Authorization: "Bearer s3cret", "Content-Type": "application/json" };
  const post = async (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  const { board } = (await (await post("/api/boards", { name: "Over HTTP", elements: [{ type: "rectangle", id: "r1" }] }, auth)).json()) as any;
  const secret = (await (await post("/api/boards", { name: "Private" }, auth)).json()) as any;
  const { share } = (await (await post(`/api/boards/${board.id}/shares`, { access: "edit" }, auth)).json()) as any;
  assert.equal((await post(`/api/boards/${board.id}/shares`, { access: "edit" })).status, 401);

  // the visitor: no credentials
  const got = await fetch(`${base}/api/shares/${share.token}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("Cache-Control"), "no-store");
  const data = (await got.json()) as any;
  assert.equal(data.board.name, "Over HTTP");
  assert.equal(data.board.id, undefined);
  const wrote = await post(`/api/shares/${share.token}/elements`, { elements: [{ type: "ellipse", id: "e1" }] });
  assert.equal(((await wrote.json()) as any).rev, 2);
  assert.equal((await fetch(`${base}/api/boards`)).status, 401);
  assert.equal((await fetch(`${base}/api/boards/${board.id}`)).status, 401);
  assert.equal((await fetch(`${base}/api/shares/${share.token}`, { method: "DELETE" })).status, 401);

  // the link's page and the app's files load without a login; the owner's pages ask for one
  const page = await fetch(`${base}${share.path}`, { redirect: "manual" });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(await page.text(), /<title>app<\/title>/);
  assert.equal((await fetch(`${base}/assets/index-abc123.js`, { redirect: "manual" })).status, 200);
  const home = await fetch(`${base}/`, { redirect: "manual" });
  assert.equal(home.status, 302);
  assert.equal(home.headers.get("Location"), "/auth/login?next=%2F");

  // Paths sent exactly as written (fetch would tidy them up first): dot segments
  // and encoded slashes after a valid token must not lead to an owner route.
  const raw = (method: string, rawPath: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(base + "/", { method, path: rawPath }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on("error", reject);
      req.end();
    });
  const tok = share.token;
  for (const [method, rawPath] of [
    ["GET", `/api/shares/${tok}/../../boards`],
    ["GET", `/api/shares/${tok}/../../boards/${secret.board.id}`],
    ["GET", `/api/shares/${tok}/..%2f..%2fboards`],
    ["GET", `/api/shares/${tok}/%2e%2e/%2e%2e/boards`],
    ["GET", `/api/shares/${tok}/..\\..\\boards`],
    ["GET", `/api/shares/${tok}//boards`],
    ["GET", `/api/shares/../boards`],
    ["GET", `/api/shares/${tok}/../../library`],
    ["DELETE", `/api/shares/${tok}/../../boards/${secret.board.id}?permanent=true`],
    ["DELETE", `/api/shares/${tok}/elements/r1`],
    ["GET", `//api/boards`],
    ["GET", `/s/../api/boards`],
    ["GET", `/assets/../api/boards`],
  ] as const) {
    const r = await raw(method, rawPath);
    assert.ok([400, 401, 404, 302].includes(r.status), `${method} ${rawPath} -> ${r.status}`);
    assert.ok(!r.body.includes("Private") && !r.body.includes(secret.board.id), `${method} ${rawPath} leaked: ${r.body.slice(0, 200)}`);
  }
  const list = (await (await fetch(`${base}/api/boards`, { headers: auth })).json()) as any;
  assert.deepEqual(list.boards.map((b: any) => b.name).sort(), ["Over HTTP", "Private"]);
});

test("isPublicShareRequest: only the link routes, never DELETE", () => {
  const yes: [string, string][] = [
    ["GET", "/api/shares/tok"],
    ["HEAD", "/api/shares/tok"],
    ["PATCH", "/api/shares/tok"],
    ["GET", "/api/shares/tok/elements"],
    ["POST", "/api/shares/tok/elements"],
    ["GET", "/api/shares/tok/files/f"],
    ["PUT", "/api/shares/tok/files/f"],
    ["PUT", "/api/shares/tok/thumbnail"],
  ];
  const no: [string, string][] = [
    ["DELETE", "/api/shares/tok"],
    ["DELETE", "/api/shares/tok/elements"],
    ["GET", "/api/shares"],
    ["GET", "/api/shares/"],
    ["GET", "/api/sharesX/tok"],
    ["GET", "/api/boards/tok/shares"],
    ["POST", "/api/boards/tok/shares"],
    ["GET", "/api/boards"],
    ["GET", "/api//shares/tok"],
    ["GET", "/x/api/shares/tok"],
    ["TRACE", "/api/shares/tok"],
  ];
  for (const [m, p] of yes) assert.equal(isPublicShareRequest(m, p), true, `${m} ${p}`);
  for (const [m, p] of no) assert.equal(isPublicShareRequest(m, p), false, `${m} ${p}`);
});

test("migration: a schema v2 database with boards gains share links and keeps its data", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "excalidraw-server-migrate-"));
  try {
    const file = path.join(dir, "v2.db");
    // a database as the server before share links left it
    const old = openDatabase(file, 2);
    assert.equal((old.prepare("PRAGMA user_version").get() as any).user_version, 2);
    assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name = 'share_links'").get(), undefined);
    const at = "2026-03-04T05:06:07.000Z";
    const insertBoard = old.prepare(
      "INSERT INTO boards (id, name, app_state, app_state_rev, rev, created_at, updated_at, trashed_at) VALUES (?, ?, ?, 1, 3, ?, ?, ?)",
    );
    insertBoard.run("v2board", "From v2", '{"viewBackgroundColor":"#fff4e6"}', at, at, null);
    insertBoard.run("v2trash", "Old trash", "{}", at, at, at);
    const el = fullElement("e1", 4, 8, { index: "a5" });
    old.prepare(
      "INSERT INTO elements (board_id, id, rev, version, version_nonce, idx, is_deleted, type, data, updated_at) VALUES (?, ?, 3, 4, 8, 'a5', 0, 'rectangle', ?, ?)",
    ).run("v2board", "e1", JSON.stringify(el), at);
    old.prepare("INSERT INTO files (board_id, id, mime_type, data, size, created_at) VALUES (?, 'f', 'image/png', ?, 3, ?)").run(
      "v2board",
      new Uint8Array([7, 8, 9]),
      at,
    );
    old.prepare("INSERT INTO thumbnails (board_id, mime_type, data, rev, updated_at) VALUES (?, 'image/png', ?, 2, ?)").run(
      "v2board",
      new Uint8Array([4, 2]),
      at,
    );
    old.prepare("INSERT INTO library (id, items, updated_at) VALUES ('default', ?, ?)").run('[{"id":"lib1"}]', at);
    old.close();

    const upgraded = openDatabase(file);
    try {
      assert.equal((upgraded.prepare("PRAGMA user_version").get() as any).user_version, SCHEMA_VERSION);
      assert.ok(SCHEMA_VERSION >= 3);
      assert.deepEqual(upgraded.prepare("PRAGMA foreign_key_check").all(), []);
      const app = createApp({ db: upgraded });
      const get = async (url: string) => (await app.request(url)).json() as Promise<any>;
      const expected = {
        id: "v2board", name: "From v2", createdAt: at, updatedAt: at, rev: 3, elementCount: 1, trashedAt: null,
        thumbnailRev: 2, thumbnailUpdatedAt: at, shareCount: 0,
      };
      assert.deepEqual((await get("/api/boards")).boards, [expected]);
      assert.deepEqual((await get("/api/boards?trashed=true")).boards.map((b: any) => [b.id, b.trashedAt, b.shareCount]), [["v2trash", at, 0]]);
      const board = await get("/api/boards/v2board");
      assert.deepEqual(board.board, expected);
      assert.deepEqual(board.appState, { viewBackgroundColor: "#fff4e6" });
      assert.deepEqual(board.elements, [el]);
      assert.deepEqual(board.files, [{ id: "f", mimeType: "image/png", size: 3, createdAt: at }]);
      const f = await app.request("/api/boards/v2board/files/f");
      assert.deepEqual(new Uint8Array(await f.arrayBuffer()), new Uint8Array([7, 8, 9]));
      const t = await app.request("/api/boards/v2board/thumbnail");
      assert.deepEqual(new Uint8Array(await t.arrayBuffer()), new Uint8Array([4, 2]));
      assert.deepEqual((await get("/api/library")).libraryItems, [{ id: "lib1" }]);
      assert.deepEqual(await get("/api/boards/v2board/shares?all=true"), { shares: [] });

      // share links work on the old board
      const made = await app.request("/api/boards/v2board/shares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access: "view" }),
      });
      assert.equal(made.status, 201);
      const { share } = (await made.json()) as any;
      const shared = await get(`/api/shares/${share.token}`);
      assert.deepEqual(shared.board, { name: "From v2", rev: 3, updatedAt: at, elementCount: 1 });
      assert.deepEqual(shared.elements, [el]);
      assert.equal((await get("/api/boards/v2board")).board.shareCount, 1);
      // the table refuses what the API would never write
      assert.throws(() =>
        upgraded.prepare("INSERT INTO share_links (token, board_id, access, created_at) VALUES ('t', 'v2board', 'admin', ?)").run(at),
      );
      assert.throws(() =>
        upgraded.prepare("INSERT INTO share_links (token, board_id, access, created_at) VALUES ('t', 'no-such-board', 'view', ?)").run(at),
      );
    } finally {
      upgraded.close();
    }

    // opening it again changes nothing
    const again = openDatabase(file);
    assert.equal((again.prepare("PRAGMA user_version").get() as any).user_version, SCHEMA_VERSION);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM boards").get() as any).n, 2);
    assert.equal((again.prepare("SELECT COUNT(*) AS n FROM share_links").get() as any).n, 1);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
