import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setup } from "./helpers.ts";

test("without API_TOKEN the API is open", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/api/boards")).status, 200);
  // login page just sends you to the app
  const r = await call("GET", "/auth/login");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "/");
});

test("with API_TOKEN: bearer header", async () => {
  const { call } = setup({ apiToken: "s3cret" });
  const no = await call("GET", "/api/boards");
  assert.equal(no.status, 401);
  assert.equal(no.data.error.code, "unauthorized");
  assert.equal((await call("GET", "/api/boards", undefined, { Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await call("GET", "/api/boards", undefined, { Authorization: "Bearer s3cret" })).status, 200);
  assert.equal((await call("POST", "/api/boards", {}, { Authorization: "Bearer s3cret" })).status, 201);
  assert.equal((await call("POST", "/api/boards", {})).status, 401);
  // health stays open for monitoring
  assert.equal((await call("GET", "/api/health")).status, 200);
});

test("with API_TOKEN: login form sets a cookie, logout clears it", async () => {
  const { app, call } = setup({ apiToken: "s3cret" });
  const page = await call("GET", "/auth/login?next=/b/abc");
  assert.equal(page.status, 200);
  assert.match(page.data, /<form method="post" action="\/auth\/login">/);
  assert.match(page.data, /value="\/b\/abc"/);

  const wrong = await app.request("/auth/login", {
    method: "POST",
    body: new URLSearchParams({ token: "nope" }),
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("Set-Cookie"), null);

  const ok = await app.request("/auth/login", {
    method: "POST",
    body: new URLSearchParams({ token: "s3cret", next: "/b/abc" }),
  });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("Location"), "/b/abc");
  const setCookie = ok.headers.get("Set-Cookie")!;
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.ok(!setCookie.includes("s3cret"), "cookie must not contain the token itself");
  const cookie = setCookie.split(";")[0];

  assert.equal((await call("GET", "/api/boards", undefined, { Cookie: cookie })).status, 200);
  assert.equal((await call("GET", "/api/boards", undefined, { Cookie: "excalidraw_session=forged" })).status, 401);

  // open redirects are refused
  const evil = await app.request("/auth/login", {
    method: "POST",
    body: new URLSearchParams({ token: "s3cret", next: "//evil.example" }),
  });
  assert.equal(evil.headers.get("Location"), "/");

  const out = await app.request("/auth/logout", { method: "POST", headers: { Cookie: cookie } });
  assert.equal(out.status, 303);
  assert.match(out.headers.get("Set-Cookie")!, /excalidraw_session=;.*Max-Age=0/);
});

function makeStaticDir(dir: string) {
  const root = path.join(dir, "dist");
  mkdirSync(path.join(root, "assets"), { recursive: true });
  writeFileSync(path.join(root, "index.html"), "<!doctype html><title>app</title>");
  writeFileSync(path.join(root, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(path.join(root, "sw.js"), "/* service worker */");
  writeFileSync(path.join(root, "manifest.webmanifest"), "{}");
  writeFileSync(path.join(dir, "secret.txt"), "outside");
  return root;
}

test("STATIC_DIR: files, SPA fallback, API untouched", async () => {
  const s = setup();
  const { call } = setup({ staticDir: makeStaticDir(s.dir) });

  const index = await call("GET", "/");
  assert.equal(index.status, 200);
  assert.match(index.headers.get("Content-Type")!, /text\/html/);
  assert.equal(index.headers.get("Cache-Control"), "no-cache");
  assert.match(index.data, /<title>app<\/title>/);

  const js = await call("GET", "/assets/index-abc123.js");
  assert.equal(js.status, 200);
  assert.match(js.headers.get("Content-Type")!, /javascript/);
  assert.equal(js.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(js.data, "console.log(1)");

  // app routes fall back to index.html
  const spa = await call("GET", "/b/k3J9xQ2mPq7A");
  assert.equal(spa.status, 200);
  assert.match(spa.data, /<title>app<\/title>/);
  const missingAsset = await call("GET", "/assets/missing.js");
  assert.equal(missingAsset.headers.get("Cache-Control"), "no-cache");

  // no escaping the folder
  for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]) {
    const r = await call("GET", p);
    assert.ok(!String(r.data).includes("outside"), p);
  }

  // /api is never the SPA
  const api = await call("GET", "/api/unknown");
  assert.equal(api.status, 404);
  assert.equal(api.data.error.code, "not_found");
  assert.equal((await call("GET", "/api/health")).status, 200);
  const head = await call("HEAD", "/");
  assert.equal(head.status, 200);
});

test("no STATIC_DIR: non-API paths are 404", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/")).status, 404);
});

test("STATIC_DIR with API_TOKEN: app pages redirect to login", async () => {
  const s = setup();
  const { call } = setup({ staticDir: makeStaticDir(s.dir), apiToken: "t" });
  const r = await call("GET", "/b/xyz?x=1");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "/auth/login?next=%2Fb%2Fxyz%3Fx%3D1");
  const ok = await call("GET", "/b/xyz", undefined, { Authorization: "Bearer t" });
  assert.equal(ok.status, 200);
  // the login page itself is reachable
  assert.equal((await call("GET", "/auth/login")).status, 200);
});

test("STATIC_DIR with API_TOKEN: a share link's page and the app's own files load without a login", async () => {
  const s = setup();
  const { app, call } = setup({ staticDir: makeStaticDir(s.dir), apiToken: "t" });

  // the page of a share link: the app itself, whatever the token (the app asks the API about it)
  for (const p of ["/s/x", "/s/nT5xQ0vYw3kq_-AbCdEfGhIjKlMnOpQrStUvWxYz012", "/s/x?y=1", "/s/x/y", "/s/%2e%2e%2fsecret.txt"]) {
    const page = await call("GET", p);
    assert.equal(page.status, 200, p);
    assert.equal(page.headers.get("Location"), null, p);
    assert.match(page.headers.get("Content-Type")!, /text\/html/);
    assert.match(page.data, /<title>app<\/title>/, p);
    assert.equal(page.headers.get("Referrer-Policy"), "no-referrer", p); // the token must not travel in Referer headers
    assert.equal(page.headers.get("Cache-Control"), "no-cache", p);
  }
  const head = await app.request("/s/x", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Referrer-Policy"), "no-referrer");

  // files of the built app: public code, needed by the share page
  const js = await call("GET", "/assets/index-abc123.js");
  assert.equal(js.status, 200);
  assert.equal(js.data, "console.log(1)");
  assert.equal(js.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(js.headers.get("Referrer-Policy"), null);
  assert.equal((await app.request("/assets/index-abc123.js", { method: "HEAD" })).status, 200);
  for (const p of ["/sw.js", "/manifest.webmanifest"]) {
    const r = await call("GET", p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("Cache-Control"), "no-cache", p);
  }
  // index.html by its file name is such a file too (the app's service worker fetches it)
  const shell = await call("GET", "/index.html");
  assert.equal(shell.status, 200);
  assert.match(shell.data, /<title>app<\/title>/);

  // the owner's pages, and anything that is not a file, still ask for a login
  for (const p of ["/", "/new", "/b/xyz", "/s", "/s/", "/share/x", "/assets", "/assets/", "/assets/missing.js", "/favicon.ico"]) {
    const r = await call("GET", p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get("Location"), `/auth/login?next=${encodeURIComponent(p)}`, p);
  }
  // no way out of the folder, logged in or not
  for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/s/..%2f..%2fsecret.txt"]) {
    const r = await call("GET", p);
    assert.ok(!String(r.data).includes("outside"), p);
  }
  // the API is not opened by any of this
  assert.equal((await call("GET", "/api/boards")).status, 401);
  assert.equal((await call("GET", "/api/s/x")).status, 401);

  // logged in, every page loads as before
  for (const p of ["/", "/b/xyz", "/s/x", "/assets/index-abc123.js"]) {
    assert.equal((await call("GET", p, undefined, { Authorization: "Bearer t" })).status, 200, p);
  }
});

test("STATIC_DIR without API_TOKEN: /s/<token> is the app page, sent with Referrer-Policy: no-referrer", async () => {
  const s = setup();
  const { call } = setup({ staticDir: makeStaticDir(s.dir) });
  const page = await call("GET", "/s/sometoken");
  assert.equal(page.status, 200);
  assert.match(page.data, /<title>app<\/title>/);
  assert.equal(page.headers.get("Referrer-Policy"), "no-referrer");
  // other pages are served without that header
  assert.equal((await call("GET", "/b/xyz")).headers.get("Referrer-Policy"), null);
  // and without STATIC_DIR there is no page at all
  const { call: apiOnly } = setup({ apiToken: "t" });
  assert.equal((await apiOnly("GET", "/s/sometoken")).status, 404);
});

test("ALLOWED_ORIGINS enables CORS for those origins only", async () => {
  const { app } = setup({ allowedOrigins: ["https://tools.example"] });
  const ok = await app.request("/api/boards", { headers: { Origin: "https://tools.example" } });
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "https://tools.example");
  const other = await app.request("/api/boards", { headers: { Origin: "https://other.example" } });
  assert.equal(other.headers.get("Access-Control-Allow-Origin"), null);
  const pre = await app.request("/api/boards", {
    method: "OPTIONS",
    headers: { Origin: "https://tools.example", "Access-Control-Request-Method": "POST" },
  });
  assert.equal(pre.status, 204);

  const { app: noCors } = setup();
  const r = await noCors.request("/api/boards", { headers: { Origin: "https://tools.example" } });
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
});
