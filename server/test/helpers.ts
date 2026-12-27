import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";
import { createApp } from "../src/app.ts";
import type { AppOptions } from "../src/app.ts";
import { openDatabase } from "../src/db.ts";

/** A fresh app on a temp database, removed when the test file finishes. */
export function setup(opts: Omit<AppOptions, "db"> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "excalidraw-server-test-"));
  const db = openDatabase(path.join(dir, "test.db"));
  const app = createApp({ ...opts, db });
  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function call(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const init: RequestInit = { method, headers: { ...headers } };
    if (body !== undefined) {
      if (body instanceof Uint8Array || typeof body === "string") {
        init.body = body as unknown as RequestInit["body"];
      } else {
        init.body = JSON.stringify(body);
        (init.headers as Record<string, string>)["Content-Type"] = "application/json";
      }
    }
    const res = await app.request(url, init);
    const type = res.headers.get("Content-Type") || "";
    const data: any = type.includes("application/json") ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }

  async function newBoard(body: unknown = {}) {
    const r = await call("POST", "/api/boards", body);
    if (r.status !== 201) throw new Error(`create failed: ${JSON.stringify(r.data)}`);
    return r.data.board.id as string;
  }

  return { app, db, dir, call, newBoard };
}

/** A full element as the browser app would send it. */
export function fullElement(id: string, version: number, versionNonce: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "rectangle",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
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
    index: "a0",
    roundness: null,
    seed: 1,
    version,
    versionNonce,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    ...extra,
  };
}
