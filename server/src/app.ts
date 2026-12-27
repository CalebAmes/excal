import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import {
  isOwnerRequest,
  isPublicShareRequest,
  isSharePage,
  loginPage,
  safeEqual,
  safeNext,
  sessionValue,
  SESSION_COOKIE,
} from "./auth.ts";
import { DEFAULT_BODY_LIMIT } from "./config.ts";
import type { DB } from "./db.ts";
import { isObject } from "./elements.ts";
import type { Json } from "./elements.ts";
import { ApiError, badRequest, errorBody, forbidden } from "./errors.ts";
import { openApiDocument } from "./openapi.ts";
import { isAppFile, serveStatic } from "./static.ts";
import { checkImageMime, createStore, decodeDataURL, MAX_THUMBNAIL_BYTES } from "./store.ts";
import type { BoardSummary, Scope, SharedBoardInfo, Store } from "./store.ts";

export type AppOptions = {
  db: DB;
  apiToken?: string | null;
  staticDir?: string | null;
  allowedOrigins?: string[];
  bodyLimit?: number;
  /** The store to use (so the live hub can listen to the same one); made from `db` when left out. */
  store?: Store;
};

/** sharedBoardId: set once a share link's token has been resolved (see linkScope). */
type Env = { Variables: { sharedBoardId?: string } };
type Ctx = Context<Env>;
/** Says which board a request may touch, or throws (404 / 403) if it may not. */
type ScopeOf = (c: Ctx) => Scope;

async function readJson(c: Context): Promise<Json> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "request body must be valid JSON");
  }
  if (!isObject(body)) throw badRequest("request body must be a JSON object");
  return body;
}

const flag = (v: string | undefined) => v === "true" || v === "1";

/** ?since= / ?rev=: a whole number >= 0, or undefined when the parameter is absent. */
function revParam(c: Context, name: string, what: string): number | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (raw === "" || !Number.isInteger(n) || n < 0) {
    throw badRequest(`${name} must be a whole number >= 0 (${what})`);
  }
  return n;
}

const sharedBoardInfo = ({ name, rev, updatedAt, elementCount }: BoardSummary): SharedBoardInfo => ({
  name,
  rev,
  updatedAt,
  elementCount,
});

/** "Roadmap v2" -> safe Content-Disposition value. */
function attachmentHeader(name: string) {
  const file = `${name.replace(/[\/\\\x00-\x1f\x7f]/g, "_")}.excalidraw`;
  const ascii = file.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`;
}

export function createApp(opts: AppOptions) {
  const store = opts.store ?? createStore(opts.db);
  const apiToken = opts.apiToken || null;
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      // a visitor on a share link is never told the board's id, not even in an error message
      const hidden = c.get("sharedBoardId");
      const message = hidden ? err.message.replaceAll(`board "${hidden}"`, "this board") : err.message;
      return c.json(errorBody(err.code, message), err.status);
    }
    if (err instanceof HTTPException) {
      const status = err.status;
      const code = status === 413 ? "payload_too_large" : status === 401 ? "unauthorized" : status === 404 ? "not_found" : "bad_request";
      return c.json(errorBody(code, err.message || "request failed"), status);
    }
    console.error(err);
    return c.json(errorBody("internal_error", "internal server error"), 500);
  });

  if (opts.allowedOrigins && opts.allowedOrigins.length > 0) {
    app.use(
      "/api/*",
      cors({
        origin: opts.allowedOrigins,
        allowHeaders: ["Content-Type", "Authorization"],
        allowMethods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        exposeHeaders: ["Content-Disposition"],
        maxAge: 600,
      }),
    );
  }

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: opts.bodyLimit ?? DEFAULT_BODY_LIMIT,
      onError: (c) =>
        c.json(errorBody("payload_too_large", "request body is too large"), 413),
    }),
  );

  // --- authentication -----------------------------------------------------
  const expectedSession = apiToken ? sessionValue(apiToken) : null;
  const isAuthenticated = (c: Context) =>
    isOwnerRequest(apiToken, c.req.header("Authorization"), getCookie(c, SESSION_COOKIE));

  app.use("/api/*", async (c, next) => {
    if (c.req.method === "OPTIONS" || c.req.path === "/api/health") return next();
    // a share link's token is checked by its routes (see linkScope below)
    if (isPublicShareRequest(c.req.method, c.req.path)) return next();
    if (!isAuthenticated(c)) {
      return c.json(errorBody("unauthorized", "missing or wrong API token (send Authorization: Bearer <token>, or sign in at /auth/login)"), 401);
    }
    return next();
  });

  app.get("/auth/login", (c) => {
    const next = safeNext(c.req.query("next"));
    if (!apiToken) return c.redirect(next);
    return c.html(loginPage({ next }));
  });

  app.post("/auth/login", async (c) => {
    if (!apiToken) return c.redirect("/");
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const next = safeNext(form.next);
    const token = typeof form.token === "string" ? form.token : "";
    if (!safeEqual(token, apiToken)) {
      await new Promise((r) => setTimeout(r, 500)); // slow down guessing
      return c.html(loginPage({ next, error: "That token is not correct." }), 401);
    }
    setCookie(c, SESSION_COOKIE, expectedSession!, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: new URL(c.req.url).protocol === "https:",
      maxAge: 60 * 60 * 24 * 365,
    });
    return c.redirect(next, 303);
  });

  const logout = (c: Context) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.redirect(apiToken ? "/auth/login" : "/", 303);
  };
  app.get("/auth/logout", logout);
  app.post("/auth/logout", logout);

  // --- who may touch which board ------------------------------------------
  // The owner's routes name the board in the path (the token check above has
  // already happened). A share link's routes carry a token that is turned into
  // the one board it belongs to; nothing else is reachable through it.
  const ownerScope: ScopeOf = (c) => ({ boardId: c.req.param("id") ?? "", canEdit: true, visitor: false });
  const linkScope: ScopeOf = (c) => {
    const scope = store.resolveShare(c.req.param("token") ?? "");
    c.set("sharedBoardId", scope.boardId);
    return scope;
  };
  const linkEditScope: ScopeOf = (c) => {
    const scope = linkScope(c);
    if (!scope.canEdit) throw forbidden("This link is view-only");
    return scope;
  };

  // --- handlers shared by /boards/:id/… and /shares/:token/… ---------------
  // Each asks for its scope before anything else, so a link that does not work
  // (or may not write) is told so whatever else is wrong with the request.
  // Handlers that read a request body ask again right before writing, because
  // a link may have been revoked while the body was arriving.
  const getElements = (scope: ScopeOf) => (c: Ctx) => {
    const { boardId, visitor } = scope(c);
    const since = revParam(c, "since", "a rev from an earlier reply");
    return c.json(store.getElements(boardId, since, visitor));
  };

  const postElements = (scope: ScopeOf) => async (c: Ctx) => {
    scope(c);
    const body = await readJson(c);
    if (!("elements" in body)) throw badRequest('body must be { "elements": [ ... ] }');
    const { boardId, visitor } = scope(c);
    return c.json(store.applyBatch(boardId, body.elements, visitor));
  };

  const getFile = (scope: ScopeOf) => (c: Ctx) => {
    const { boardId, visitor } = scope(c);
    const file = store.getFile(boardId, c.req.param("fileId") ?? "", visitor);
    return c.body(file.data as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": file.mimeType,
      "Content-Length": String(file.data.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      // images (SVG in particular) must not run scripts when opened directly
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    });
  };

  const putFile = (scope: ScopeOf) => async (c: Ctx) => {
    scope(c);
    const type = (c.req.header("Content-Type") || "").split(";")[0].trim().toLowerCase();
    let mimeType: string;
    let bytes: Uint8Array;
    if (type === "application/json") {
      const body = await readJson(c);
      const decoded = decodeDataURL(body.dataURL);
      mimeType = checkImageMime(body.mimeType ?? decoded.mimeType);
      bytes = decoded.bytes;
    } else {
      mimeType = checkImageMime(type, "Content-Type");
      bytes = new Uint8Array(await c.req.arrayBuffer());
    }
    if (bytes.byteLength === 0) throw badRequest("file is empty");
    const { file, created } = store.putFile(scope(c).boardId, c.req.param("fileId") ?? "", mimeType, bytes);
    return c.json({ file }, created ? 201 : 200);
  };

  const putThumbnail = (scope: ScopeOf, reply: (board: BoardSummary) => object) => async (c: Ctx) => {
    scope(c);
    const rev = revParam(c, "rev", "the board rev the picture shows");
    store.getBoardSummary(scope(c).boardId); // 404 before reading the body
    const type = (c.req.header("Content-Type") || "").split(";")[0].trim().toLowerCase();
    const declared = Number(c.req.header("Content-Length"));
    if (declared > MAX_THUMBNAIL_BYTES) {
      throw new ApiError(413, "payload_too_large", "thumbnail must be at most 2 MB");
    }
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    return c.json(reply(store.putThumbnail(scope(c).boardId, type, bytes, rev)));
  };

  // --- API ----------------------------------------------------------------
  const api = new Hono<Env>();

  api.get("/health", (c) => c.json({ ok: true }));
  api.get("/openapi.json", (c) => c.json(openApiDocument));

  api.get("/boards", (c) => c.json({ boards: store.listBoards(flag(c.req.query("trashed"))) }));

  api.post("/boards", async (c) => {
    const body = await readJson(c);
    return c.json({ board: store.createBoard(body) }, 201);
  });

  api.get("/boards/:id", (c) =>
    c.json(store.getBoard(c.req.param("id"), flag(c.req.query("includeDeleted")))),
  );

  api.patch("/boards/:id", async (c) => {
    const body = await readJson(c);
    return c.json({ board: store.patchBoard(c.req.param("id"), body) });
  });

  api.delete("/boards/:id", (c) => {
    const id = c.req.param("id");
    if (flag(c.req.query("permanent"))) {
      store.deleteBoardPermanently(id);
      return c.json({ deleted: true, id });
    }
    return c.json({ board: store.trashBoard(id) });
  });

  api.post("/boards/:id/restore", (c) => c.json({ board: store.restoreBoard(c.req.param("id")) }));

  api.get("/boards/:id/export", (c) => {
    const { name, elements, appState, files } = store.exportBoard(c.req.param("id"));
    const doc = {
      type: "excalidraw",
      version: 2,
      source: new URL(c.req.url).origin,
      elements,
      appState,
      files,
    };
    c.header("Content-Disposition", attachmentHeader(name));
    return c.json(doc);
  });

  api.post("/boards/:id/duplicate", async (c) => {
    // the body is optional: an empty one means "use the default name"
    const text = await c.req.text();
    let body: unknown = {};
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        throw new ApiError(400, "invalid_json", "request body must be valid JSON");
      }
      if (!isObject(body)) throw badRequest("request body must be a JSON object");
    }
    return c.json({ board: store.duplicateBoard(c.req.param("id"), body as Json) }, 201);
  });

  api.get("/boards/:id/thumbnail", (c) => {
    const thumb = store.getThumbnail(c.req.param("id"));
    return c.body(thumb.data as Uint8Array<ArrayBuffer>, 200, {
      "Content-Type": thumb.mimeType,
      "Content-Length": String(thumb.data.byteLength),
      // with ?v=... the address names one version of the picture, so it may be kept for good
      "Cache-Control":
        c.req.query("v") !== undefined ? "private, max-age=31536000, immutable" : "private, no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  });

  api.put("/boards/:id/thumbnail", putThumbnail(ownerScope, (board) => ({ board })));

  api.delete("/boards/:id/thumbnail", (c) =>
    c.json({ board: store.deleteThumbnail(c.req.param("id")) }),
  );

  api.get("/boards/:id/elements", getElements(ownerScope));

  api.post("/boards/:id/elements", postElements(ownerScope));

  api.delete("/boards/:id/elements/:elementId", (c) =>
    c.json(store.deleteElement(c.req.param("id"), c.req.param("elementId"))),
  );

  api.get("/boards/:id/files", (c) => c.json({ files: store.listFiles(c.req.param("id")) }));

  api.get("/boards/:id/files/:fileId", getFile(ownerScope));

  api.put("/boards/:id/files/:fileId", putFile(ownerScope));

  // Replies about share links carry a token, or what one unlocks: never to be
  // stored by caches. That covers the owner's routes here and the visitor's below.
  const noStore: MiddlewareHandler<Env> = async (c, next) => {
    await next();
    if ((c.res.headers.get("Content-Type") || "").includes("application/json")) {
      c.res.headers.set("Cache-Control", "no-store");
    }
  };
  api.use("/boards/:id/shares", noStore);
  api.use("/shares/*", noStore);

  // --- share links: the owner's side ----------------------------------------
  api.post("/boards/:id/shares", async (c) => {
    const body = await readJson(c);
    return c.json({ share: store.createShare(c.req.param("id"), body.access) }, 201);
  });

  api.get("/boards/:id/shares", (c) =>
    c.json({ shares: store.listShares(c.req.param("id"), flag(c.req.query("all"))) }),
  );

  api.delete("/shares/:token", (c) => c.json({ share: store.revokeShare(c.req.param("token")) }));

  // --- share links: the visitor's side (no server token needed) -------------
  api.get("/shares/:token", (c) => {
    const scope = linkScope(c);
    const { board, appState, elements, files } = store.getBoardForVisitor(scope.boardId);
    return c.json({
      share: { access: scope.canEdit ? "edit" : "view" },
      board: sharedBoardInfo(board),
      appState,
      elements,
      files,
    });
  });

  api.patch("/shares/:token", async (c) => {
    linkEditScope(c);
    const body = await readJson(c);
    if ("name" in body) throw forbidden("Only the owner can rename this board");
    const board = store.patchBoard(linkEditScope(c).boardId, { appState: body.appState });
    return c.json({ board: sharedBoardInfo(board) });
  });

  api.get("/shares/:token/elements", getElements(linkScope));
  api.post("/shares/:token/elements", postElements(linkEditScope));
  api.get("/shares/:token/files/:fileId", getFile(linkScope));
  api.put("/shares/:token/files/:fileId", putFile(linkEditScope));
  api.put("/shares/:token/thumbnail", putThumbnail(linkEditScope, () => ({ ok: true })));

  api.get("/library", (c) => c.json(store.getLibrary()));

  api.put("/library", async (c) => {
    const body = await readJson(c);
    return c.json(store.putLibrary(body.libraryItems));
  });

  api.all("*", (c) =>
    c.json(errorBody("not_found", `no API endpoint ${c.req.method} ${c.req.path}`), 404),
  );

  app.route("/api", api);

  // --- web app --------------------------------------------------------------
  app.on(["GET", "HEAD"], "*", async (c) => {
    const p = c.req.path;
    if (!opts.staticDir || p === "/api" || p.startsWith("/api/") || p.startsWith("/auth/")) {
      return c.text("Not found", 404);
    }
    // the page of a share link: the app itself, for anyone; the token must not travel on in Referer headers
    if (isSharePage(p)) {
      return serveStatic(opts.staticDir, "/index.html", c.req.method, { "Referrer-Policy": "no-referrer" });
    }
    // The app's own files (scripts, fonts, icons, …) are the same public code
    // for everyone and a share link's visitor needs them, so only the owner's
    // pages (/, /b/<id>, …) ask for a login.
    if (!isAuthenticated(c) && !(await isAppFile(opts.staticDir, p))) {
      return c.redirect(`/auth/login?next=${encodeURIComponent(p + new URL(c.req.url).search)}`);
    }
    return serveStatic(opts.staticDir, p, c.req.method);
  });

  app.notFound((c) =>
    c.req.path.startsWith("/api")
      ? c.json(errorBody("not_found", `no API endpoint ${c.req.method} ${c.req.path}`), 404)
      : c.text("Not found", 404),
  );

  return app;
}
