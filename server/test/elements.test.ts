import assert from "node:assert/strict";
import { test } from "node:test";
import { fullElement, setup } from "./helpers.ts";

const { call, newBoard } = setup();

const post = (id: string, elements: unknown[]) => call("POST", `/api/boards/${id}/elements`, { elements });
const live = async (id: string) => (await call("GET", `/api/boards/${id}/elements`)).data.elements as any[];

test("GET elements: rev, elements and appState", async () => {
  const id = await newBoard({ appState: { viewBackgroundColor: "#eee" } });
  const r = await call("GET", `/api/boards/${id}/elements`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { rev: 1, name: "Untitled", elements: [], appState: { viewBackgroundColor: "#eee" } });
});

test("sync: created / unchanged / updated / stale (merge rule)", async () => {
  const id = await newBoard();
  let r = await post(id, [fullElement("e1", 2, 50)]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { rev: 1, results: [{ id: "e1", status: "created" }], stale: [] });

  // identical version + nonce: unchanged, no rev bump
  r = await post(id, [fullElement("e1", 2, 50, { x: 999 })]);
  assert.deepEqual(r.data.results, [{ id: "e1", status: "unchanged" }]);
  assert.equal(r.data.rev, 1);

  // lower version: stale, server copy returned
  r = await post(id, [fullElement("e1", 1, 1, { x: 5 })]);
  assert.deepEqual(r.data.results, [{ id: "e1", status: "stale" }]);
  assert.equal(r.data.stale.length, 1);
  assert.equal(r.data.stale[0].version, 2);
  assert.equal(r.data.stale[0].x, 0);
  assert.equal(r.data.rev, 1);

  // same version, higher nonce: stored copy wins (lower nonce wins ties)
  r = await post(id, [fullElement("e1", 2, 60, { x: 5 })]);
  assert.deepEqual(r.data.results, [{ id: "e1", status: "stale" }]);

  // same version, lower nonce: incoming wins
  r = await post(id, [fullElement("e1", 2, 40, { x: 7 })]);
  assert.deepEqual(r.data.results, [{ id: "e1", status: "updated" }]);
  assert.equal(r.data.rev, 2);
  assert.equal((await live(id))[0].x, 7);

  // higher version: incoming stored whole (unknown fields kept)
  r = await post(id, [fullElement("e1", 3, 99, { x: 8, customData: { a: 1 }, futureField: [1] })]);
  assert.deepEqual(r.data.results, [{ id: "e1", status: "updated" }]);
  const [el] = await live(id);
  assert.deepEqual(el, fullElement("e1", 3, 99, { x: 8, customData: { a: 1 }, futureField: [1] }));

  // one batch that changes several elements bumps rev once
  r = await post(id, [fullElement("e2", 1, 1, { index: "a1" }), fullElement("e3", 1, 1, { index: "a2" }), fullElement("e1", 1, 1)]);
  assert.equal(r.data.rev, 4);
  assert.deepEqual(r.data.results.map((x: any) => x.status), ["created", "created", "stale"]);
  const board = await call("GET", `/api/boards/${id}`);
  assert.equal(board.data.board.rev, 4);
  assert.equal(board.data.board.elementCount, 3);
});

test("sync validation", async () => {
  const id = await newBoard();
  const cases: [unknown, RegExp][] = [
    [{ id: "a", version: "1", type: "rectangle" }, /version must be a number/],
    [{ version: 1, type: "rectangle" }, /id is required/],
    [{ id: "a", version: 1 }, /type is required/],
    [{ id: "a", version: 1, type: "rectangle", index: 5 }, /index/],
    [{ id: "a", version: 1, type: "rectangle", isDeleted: "no" }, /isDeleted/],
    [{ id: "", type: "rectangle" }, /id must be/],
    [5, /must be an object/],
  ];
  for (const [el, msg] of cases) {
    const r = await post(id, [el]);
    assert.equal(r.status, 400, JSON.stringify(el));
    assert.equal(r.data.error.code, "bad_request");
    assert.match(r.data.error.message, msg);
  }
  assert.equal((await call("POST", `/api/boards/${id}/elements`, {})).status, 400);
  assert.equal((await call("POST", `/api/boards/${id}/elements`, { elements: {} })).status, 400);
  // nothing was written by the failed batches
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.rev, 0);
});

test("a batch with one bad element writes nothing", async () => {
  const id = await newBoard();
  const r = await post(id, [{ type: "rectangle" }, { type: "rectangle", x: "left" }]);
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /elements\[1\]\.x must be a number/);
  assert.equal((await live(id)).length, 0);
});

test("stacking order: by index, elements without index last", async () => {
  const id = await newBoard();
  await post(id, [
    fullElement("z", 1, 1, { index: null }),
    fullElement("b", 1, 1, { index: "a2" }),
    fullElement("a", 1, 1, { index: "a1" }),
    fullElement("y", 1, 1, { index: null }),
  ]);
  assert.deepEqual((await live(id)).map((e) => e.id), ["a", "b", "y", "z"]);
});

test("since: change feed with tombstones and appState", async () => {
  const id = await newBoard();
  const r1 = await post(id, [{ type: "rectangle", id: "r1" }, { type: "ellipse", id: "e1" }]);
  const rev1 = r1.data.rev;
  assert.equal(rev1, 1);

  // nothing changed since rev1
  let feed = await call("GET", `/api/boards/${id}/elements?since=${rev1}`);
  assert.deepEqual(feed.data, { rev: rev1, name: "Untitled", elements: [] });

  await post(id, [{ id: "r1", x: 50 }]);
  await call("DELETE", `/api/boards/${id}/elements/e1`);
  await call("PATCH", `/api/boards/${id}`, { appState: { viewBackgroundColor: "#123456" } });

  feed = await call("GET", `/api/boards/${id}/elements?since=${rev1}`);
  assert.equal(feed.data.rev, 4);
  const byId = Object.fromEntries(feed.data.elements.map((e: any) => [e.id, e]));
  assert.equal(byId.r1.x, 50);
  assert.equal(byId.e1.isDeleted, true); // tombstone included
  assert.deepEqual(feed.data.appState, { viewBackgroundColor: "#123456" });

  // after the appState change only later element changes show up, without appState
  const rev3 = 3;
  await post(id, [{ type: "diamond", id: "d1" }]);
  feed = await call("GET", `/api/boards/${id}/elements?since=4`);
  assert.deepEqual(feed.data.elements.map((e: any) => e.id), ["d1"]);
  assert.equal(feed.data.appState, undefined);
  feed = await call("GET", `/api/boards/${id}/elements?since=${rev3}`);
  assert.ok(feed.data.appState);

  // since=0 returns everything including tombstones
  feed = await call("GET", `/api/boards/${id}/elements?since=0`);
  assert.deepEqual(feed.data.elements.map((e: any) => e.id).sort(), ["d1", "e1", "r1"]);

  for (const bad of ["-1", "abc", "1.5", ""]) {
    assert.equal((await call("GET", `/api/boards/${id}/elements?since=${bad}`)).status, 400, bad);
  }
});

test("partial create: Excalidraw defaults", async () => {
  const id = await newBoard();
  const r = await post(id, [{ type: "rectangle", x: 10, y: 20, width: 200, height: 100 }]);
  assert.equal(r.data.results[0].status, "created");
  const newId = r.data.results[0].id;
  assert.match(newId, /^[A-Za-z0-9_-]{21}$/);
  const [el] = await live(id);
  const { seed, versionNonce, updated, index, ...rest } = el;
  assert.equal(typeof seed, "number");
  assert.equal(typeof versionNonce, "number");
  assert.ok(Math.abs(updated - Date.now()) < 10_000);
  assert.equal(typeof index, "string");
  assert.deepEqual(rest, {
    id: newId,
    type: "rectangle",
    x: 10,
    y: 20,
    width: 200,
    height: 100,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    version: 1,
    isDeleted: false,
    boundElements: null,
    link: null,
    locked: false,
  });
});

test("partial create: text, arrow, line, freedraw, image, frame", async () => {
  const id = await newBoard();
  const r = await post(id, [
    { type: "text", id: "t", x: 0, y: 0, text: "Hello\nworld!" },
    { type: "arrow", id: "a", x: 0, y: 0, width: 100, height: 50 },
    { type: "line", id: "l", points: [[0, 0], [30, -10], [60, 20]] },
    { type: "freedraw", id: "f", points: [[0, 0], [5, 5]] },
    { type: "image", id: "i", fileId: "abc" },
    { type: "frame", id: "fr" },
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const els = Object.fromEntries((await live(id)).map((e) => [e.id, e]));

  const t = els.t;
  assert.equal(t.text, "Hello\nworld!");
  assert.equal(t.originalText, "Hello\nworld!");
  assert.equal(t.fontSize, 20);
  assert.equal(t.fontFamily, 5);
  assert.equal(t.textAlign, "left");
  assert.equal(t.verticalAlign, "top");
  assert.equal(t.containerId, null);
  assert.equal(t.autoResize, true);
  assert.equal(t.lineHeight, 1.25);
  assert.equal(t.height, 50); // 2 lines * 20 * 1.25
  assert.ok(t.width > 0);

  const a = els.a;
  assert.deepEqual(a.points, [[0, 0], [100, 50]]);
  assert.equal(a.startArrowhead, null);
  assert.equal(a.endArrowhead, "arrow");
  assert.equal(a.startBinding, null);
  assert.equal(a.endBinding, null);
  assert.equal(a.lastCommittedPoint, null);
  assert.equal(a.elbowed, false);

  const l = els.l;
  assert.equal(l.width, 60);
  assert.equal(l.height, 30);
  assert.equal(l.startArrowhead, null);
  assert.equal(l.endArrowhead, null);

  assert.deepEqual(els.f.pressures, []);
  assert.equal(els.f.simulatePressure, true);
  assert.equal(els.f.width, 5);

  assert.equal(els.i.fileId, "abc");
  assert.deepEqual(els.i.scale, [1, 1]);
  assert.equal(els.i.status, "saved");
  assert.equal(els.fr.name, null);

  // new elements are stacked on top, in batch order
  const order = (await live(id)).map((e) => e.id);
  assert.deepEqual(order, ["t", "a", "l", "f", "i", "fr"]);
  const r2 = await post(id, [{ type: "rectangle", id: "top" }]);
  assert.equal(r2.status, 200);
  assert.equal((await live(id)).at(-1).id, "top");
});

test("partial create lands above elements synced with high indices", async () => {
  const id = await newBoard();
  await post(id, [fullElement("hi", 1, 1, { index: "Zz" }), fullElement("bad", 1, 1, { index: "not valid!" })]);
  const r = await post(id, [{ type: "rectangle", id: "new" }]);
  assert.equal(r.status, 200);
  const order = (await live(id)).map((e) => e.id);
  // "not valid!" sorts after everything by bytes, but the new one is placed after the highest valid index
  assert.ok(order.indexOf("new") > order.indexOf("hi"));
});

test("partial edit: merge, version bump, new nonce", async () => {
  const id = await newBoard();
  await post(id, [{ type: "rectangle", id: "r", x: 0, y: 0 }]);
  const [before] = await live(id);
  const r = await post(id, [{ id: "r", x: 100, y: 40, backgroundColor: "#ffc9c9" }]);
  assert.deepEqual(r.data.results, [{ id: "r", status: "updated" }]);
  const [after] = await live(id);
  assert.equal(after.x, 100);
  assert.equal(after.y, 40);
  assert.equal(after.backgroundColor, "#ffc9c9");
  assert.equal(after.version, before.version + 1);
  assert.notEqual(after.versionNonce, before.versionNonce);
  assert.equal(after.width, before.width);
  assert.equal(after.seed, before.seed);
  assert.equal(after.index, before.index);

  // a browser copy at the old version is now stale
  const stale = await post(id, [before]);
  assert.deepEqual(stale.data.results, [{ id: "r", status: "stale" }]);
  assert.equal(stale.data.stale[0].x, 100);
});

test("partial edit of text updates originalText and size", async () => {
  const id = await newBoard();
  await post(id, [{ type: "text", id: "t", text: "a" }]);
  await post(id, [{ id: "t", text: "a much longer line" }]);
  const [t] = await live(id);
  assert.equal(t.originalText, "a much longer line");
  assert.ok(t.width > 100);
});

test("partial edit: unknown id without type is a clear 400", async () => {
  const id = await newBoard();
  const r = await post(id, [{ id: "ghost", x: 1 }]);
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /no element "ghost".*include "type"/);
  const r2 = await post(id, [{ x: 1 }]);
  assert.match(r2.data.error.message, /type is required/);
});

test("delete via isDeleted:true, via DELETE, and re-create over a tombstone", async () => {
  const id = await newBoard();
  await post(id, [{ type: "rectangle", id: "a" }, { type: "rectangle", id: "b" }]);
  let r = await post(id, [{ id: "a", isDeleted: true }]);
  assert.deepEqual(r.data.results, [{ id: "a", status: "updated" }]);
  assert.deepEqual((await live(id)).map((e) => e.id), ["b"]);
  // deleting again changes nothing
  r = await post(id, [{ id: "a", isDeleted: true }]);
  assert.deepEqual(r.data.results, [{ id: "a", status: "unchanged" }]);

  const d = await call("DELETE", `/api/boards/${id}/elements/b`);
  assert.equal(d.status, 200);
  assert.deepEqual(d.data.results, [{ id: "b", status: "updated" }]);
  assert.equal(d.data.rev, 3);
  assert.equal((await live(id)).length, 0);
  assert.equal((await call("GET", `/api/boards/${id}`)).data.board.elementCount, 0);
  const all = (await call("GET", `/api/boards/${id}?includeDeleted=true`)).data.elements;
  assert.equal(all.length, 2);
  assert.ok(all.every((e: any) => e.isDeleted));

  assert.equal((await call("DELETE", `/api/boards/${id}/elements/nope`)).status, 404);

  // editing a tombstone without type: explain
  r = await post(id, [{ id: "a", x: 5 }]);
  assert.equal(r.status, 400);
  assert.match(r.data.error.message, /was deleted/);
  // with type: created again, with a higher version than the tombstone
  const tomb = all.find((e: any) => e.id === "a");
  r = await post(id, [{ id: "a", type: "ellipse" }]);
  assert.deepEqual(r.data.results, [{ id: "a", status: "created" }]);
  const [a] = await live(id);
  assert.equal(a.type, "ellipse");
  assert.ok(a.version > tomb.version);
});

test("labelled box: text bound to a container; arrow bindings", async () => {
  const id = await newBoard();
  const r = await post(id, [
    { type: "text", id: "label", text: "Hi", containerId: "box" }, // before its container in the batch
    { type: "rectangle", id: "box", x: 0, y: 0, width: 200, height: 100 },
    { type: "arrow", id: "arr", x: 300, y: 50, width: -100, height: 0, endBinding: { elementId: "box" } },
  ]);
  assert.equal(r.status, 200);
  const els = Object.fromEntries((await live(id)).map((e) => [e.id, e]));
  assert.deepEqual(els.box.boundElements, [
    { type: "text", id: "label" },
    { type: "arrow", id: "arr" },
  ]);
  assert.equal(els.box.version, 1); // created in this batch: no extra bumps
  assert.equal(els.label.textAlign, "center");
  assert.equal(els.label.verticalAlign, "middle");
  assert.equal(els.label.x, 100 - els.label.width / 2);
  assert.equal(els.label.y, 50 - els.label.height / 2);
  assert.deepEqual(els.arr.endBinding, { focus: 0, gap: 1, elementId: "box" });

  // deleting the box deletes its label too
  const d = await call("DELETE", `/api/boards/${id}/elements/box`);
  assert.deepEqual(d.data.results.map((x: any) => x.id).sort(), ["box", "label"]);
  assert.deepEqual((await live(id)).map((e) => e.id), ["arr"]);
});

test("binding text to an existing container bumps the container", async () => {
  const id = await newBoard();
  await post(id, [{ type: "rectangle", id: "box" }]);
  const r = await post(id, [{ type: "text", id: "t", text: "x", containerId: "box" }]);
  assert.deepEqual(r.data.results, [
    { id: "t", status: "created" },
    { id: "box", status: "updated" },
  ]);
  const box = (await live(id)).find((e) => e.id === "box");
  assert.equal(box.version, 2);
  assert.deepEqual(box.boundElements, [{ type: "text", id: "t" }]);
});

test("partial element validation messages", async () => {
  const id = await newBoard();
  const cases: [unknown, RegExp][] = [
    [{ type: "hexagon" }, /type must be one of/],
    [{ type: "rectangle", width: "wide" }, /width must be a number/],
    [{ type: "rectangle", fillStyle: "dots" }, /fillStyle/],
    [{ type: "line", points: [[0]] }, /points/],
    [{ type: "text", fontSize: -3 }, /fontSize/],
    [{ type: "rectangle", groupIds: "g" }, /groupIds/],
    [{ type: "rectangle", index: "!!" }, /index/],
  ];
  for (const [el, msg] of cases) {
    const r = await post(id, [el]);
    assert.equal(r.status, 400, JSON.stringify(el));
    assert.match(r.data.error.message, msg);
  }
});

test("elements on a trashed board can still be edited", async () => {
  const id = await newBoard();
  await call("DELETE", `/api/boards/${id}`);
  const r = await post(id, [{ type: "rectangle" }]);
  assert.equal(r.status, 200);
});

test("elements replies carry the current board name; renames don't bump rev", async () => {
  const id = await newBoard({ name: "Before" });
  await post(id, [{ type: "rectangle" }]);
  const rev = (await call("GET", `/api/boards/${id}/elements`)).data.rev;
  await call("PATCH", `/api/boards/${id}`, { name: "After" });
  const full = await call("GET", `/api/boards/${id}/elements`);
  assert.equal(full.data.name, "After");
  assert.equal(full.data.rev, rev);
  const feed = await call("GET", `/api/boards/${id}/elements?since=${rev}`);
  assert.deepEqual(feed.data, { rev, name: "After", elements: [] });
});

test("scripts cannot create or edit text to be empty; full elements are not affected", async () => {
  const id = await newBoard();
  for (const el of [{ type: "text" }, { type: "text", text: "" }, { type: "text", text: "  \n " }]) {
    const r = await post(id, [{ type: "rectangle", id: "ok" }, el]);
    assert.equal(r.status, 400, JSON.stringify(el));
    assert.equal(r.data.error.message, "elements[1].text must not be empty");
  }
  assert.equal((await live(id)).length, 0); // the whole batch was rejected

  await post(id, [{ type: "text", id: "t", text: "hi" }]);
  const edit = await post(id, [{ id: "t", text: " " }]);
  assert.equal(edit.status, 400);
  assert.equal(edit.data.error.message, "elements[0].text must not be empty");
  assert.equal((await live(id))[0].text, "hi");
  // other edits and deleting still work
  assert.equal((await post(id, [{ id: "t", x: 5 }])).status, 200);
  assert.equal((await post(id, [{ id: "t", isDeleted: true }])).status, 200);

  // full elements (browser sync) are stored as sent
  const r = await post(id, [fullElement("e", 1, 1, { type: "text", text: "", originalText: "" })]);
  assert.deepEqual(r.data.results, [{ id: "e", status: "created" }]);
});
