import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION } from "../src/db.ts";
import { setup } from "./helpers.ts";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("openapi.json documents every route, and every documented route exists", async () => {
  const { app, call, newBoard } = setup();
  const doc = (await call("GET", "/api/openapi.json")).data;
  assert.equal(doc.openapi, "3.1.0");
  const id = await newBoard({ elements: [{ type: "rectangle", id: "el" }] });
  await call("PUT", `/api/boards/${id}/files/f`, new Uint8Array([1]), { "Content-Type": "image/png" });
  await call("PUT", `/api/boards/${id}/thumbnail`, new Uint8Array([1]), { "Content-Type": "image/png" });
  const token = (await call("POST", `/api/boards/${id}/shares`, { access: "edit" })).data.share.token as string;

  const documented: string[] = [];
  for (const [p, item] of Object.entries<any>(doc.paths)) {
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      if (!item[method]) continue;
      documented.push(`${method.toUpperCase()} ${p}`);
      const url = p.replace("{id}", id).replace("{elementId}", "el").replace("{fileId}", "f").replace("{token}", token);
      const body = ["post", "put", "patch"].includes(method) ? {} : undefined;
      const r = await call(method.toUpperCase(), url, body);
      // the route exists if the reply is not the generic "no API endpoint" 404
      assert.ok(!(r.status === 404 && /no API endpoint/.test(r.data?.error?.message)), `${method} ${p} is not routed`);
    }
  }
  // the other way round: every route the app really has is documented
  const routed = app.routes
    .filter((r) => r.method !== "ALL" && r.path.startsWith("/api/") && !r.path.includes("*"))
    .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, "{$1}")}`);
  assert.ok(routed.length > 20);
  assert.deepEqual([...new Set(routed)].sort(), [...documented].sort());

  // routes a share link's visitor uses are marked as needing no API token, and only those
  const open = Object.entries<any>(doc.paths).flatMap(([p, item]) =>
    ["get", "post", "put", "patch", "delete"].filter((m) => item[m]?.security?.length === 0).map((m) => `${m.toUpperCase()} ${p}`),
  );
  assert.deepEqual(open.sort(), [
    "GET /api/health",
    "GET /api/shares/{token}",
    "GET /api/shares/{token}/elements",
    "GET /api/shares/{token}/files/{fileId}",
    "PATCH /api/shares/{token}",
    "POST /api/shares/{token}/elements",
    "PUT /api/shares/{token}/files/{fileId}",
    "PUT /api/shares/{token}/thumbnail",
  ]);

  assert.deepEqual(documented.sort(), [
    "DELETE /api/boards/{id}",
    "DELETE /api/boards/{id}/elements/{elementId}",
    "DELETE /api/boards/{id}/thumbnail",
    "DELETE /api/shares/{token}",
    "GET /api/boards",
    "GET /api/boards/{id}",
    "GET /api/boards/{id}/elements",
    "GET /api/boards/{id}/export",
    "GET /api/boards/{id}/files",
    "GET /api/boards/{id}/files/{fileId}",
    "GET /api/boards/{id}/shares",
    "GET /api/boards/{id}/thumbnail",
    "GET /api/health",
    "GET /api/library",
    "GET /api/openapi.json",
    "GET /api/shares/{token}",
    "GET /api/shares/{token}/elements",
    "GET /api/shares/{token}/files/{fileId}",
    "PATCH /api/boards/{id}",
    "PATCH /api/shares/{token}",
    "POST /api/boards",
    "POST /api/boards/{id}/duplicate",
    "POST /api/boards/{id}/elements",
    "POST /api/boards/{id}/restore",
    "POST /api/boards/{id}/shares",
    "POST /api/shares/{token}/elements",
    "PUT /api/boards/{id}/files/{fileId}",
    "PUT /api/boards/{id}/thumbnail",
    "PUT /api/library",
    "PUT /api/shares/{token}/files/{fileId}",
    "PUT /api/shares/{token}/thumbnail",
  ]);
});

test("database: WAL mode, foreign keys, schema version", () => {
  const { db } = setup();
  assert.equal((db.prepare("PRAGMA journal_mode").get() as any).journal_mode, "wal");
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as any).foreign_keys, 1);
  assert.equal((db.prepare("PRAGMA user_version").get() as any).user_version, SCHEMA_VERSION);
});

test("the real server starts, serves over HTTP and persists to DB_PATH", async (t) => {
  const { dir } = setup();
  const dbPath = path.join(dir, "nested", "real.db");
  const start = () =>
    new Promise<{ url: string; stop: () => Promise<void> }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/index.ts"], {
        cwd: SERVER_DIR,
        env: { ...process.env, PORT: "0", HOST: "127.0.0.1", DB_PATH: dbPath, API_TOKEN: "", STATIC_DIR: "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stderr.on("data", (d) => (err += d));
      child.stdout.on("data", (d) => {
        out += d;
        const m = /listening on (http:\/\/[\d.]+:\d+)/.exec(out);
        if (m) {
          resolve({
            url: m[1],
            stop: () =>
              new Promise((done) => {
                if (child.exitCode !== null || child.signalCode !== null) return done();
                child.on("exit", () => done());
                child.kill("SIGTERM");
              }),
          });
        }
      });
      child.on("exit", (code) => reject(new Error(`server exited early (${code}): ${err}`)));
    });

  const first = await start();
  t.after(() => first.stop());
  const created = await fetch(`${first.url}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Persisted", elements: [{ type: "ellipse", id: "e" }] }),
  });
  assert.equal(created.status, 201);
  const { board } = (await created.json()) as any;
  const bytes = randomBytes(2_000_000); // larger than the default 1 MB limits of many frameworks
  const put = await fetch(`${first.url}/api/boards/${board.id}/files/big`, {
    method: "PUT",
    headers: { "Content-Type": "image/png" },
    body: bytes,
  });
  assert.equal(put.status, 201);
  await first.stop();

  const second = await start();
  try {
    const res = await fetch(`${second.url}/api/boards/${board.id}`);
    const data = (await res.json()) as any;
    assert.equal(data.board.name, "Persisted");
    assert.deepEqual(data.elements.map((e: any) => e.id), ["e"]);
    const file = await fetch(`${second.url}/api/boards/${board.id}/files/big`);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  } finally {
    await second.stop();
  }
});
