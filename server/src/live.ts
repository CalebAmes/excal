/**
 * Live collaboration: one WebSocket per open board tab, one "room" per board.
 * The protocol is described in LIVE.md. A room holds nothing but who is
 * connected: every change goes through the store (and so into SQLite) first,
 * and the store's change events are what gets pushed to the room, so writes
 * made over HTTP (the app's fallback sync, scripts) show up live as well.
 */
import { randomBytes } from "node:crypto";
import { STATUS_CODES } from "node:http";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { RawData } from "ws";
import { cookieFromHeader, isOwnerRequest, SESSION_COOKIE } from "./auth.ts";
import { DEFAULT_BODY_LIMIT } from "./config.ts";
import { forVisitor, isObject } from "./elements.ts";
import type { Element, Json } from "./elements.ts";
import { ApiError, errorBody } from "./errors.ts";
import type { ErrorCode } from "./errors.ts";
import { DEAD_LINK_MESSAGE } from "./store.ts";
import type { Store, StoreEvent } from "./store.ts";

export const LIVE_PATH = "/api/live";

export type LiveOptions = {
  store: Store;
  apiToken?: string | null;
  allowedOrigins?: string[];
  /** Largest message accepted (bytes); bigger ones close the socket with 1009. */
  maxPayload?: number;
  /** How often the server pings (ms). */
  pingInterval?: number;
  /** A connection that has sent nothing (not even a pong) for this long is closed (ms). */
  pongTimeout?: number;
  /** A connection that has not sent hello this long after connecting is closed with 4400 (ms). */
  helloTimeout?: number;
  /**
   * Peers (connections that said hello) per board through share links; a
   * share connection over this is closed with 4429. The owner's connections
   * are not counted against share visitors: they are refused only once the
   * room has twice this many peers.
   */
  maxPerBoard?: number;
  /** Connections per board that have not said hello yet (counted for share links and the owner apart); more are closed with 4429. */
  maxPending?: number;
  /** Pointer and bounds messages per second a connection may send; the rest are dropped. */
  pointerRate?: number;
  /** name / state / follow messages per second a connection may send (burst: twice as many). */
  controlRate?: number;
};

type Access = "owner" | "view" | "edit";
type UserState = "active" | "away" | "idle";
type GoneReason = "deleted" | "trashed" | "link-revoked";

type Conn = {
  ws: WebSocket;
  boardId: string;
  access: Access;
  /** The share token the connection came in with (null for the owner). */
  token: string | null;
  peerId: string;
  clientId: string;
  name: string;
  userState: UserState;
  /** Colour slot: the lowest number no other peer of the room had when this one joined; kept while connected. */
  slot: number;
  /** Set by hello: only then is the connection a peer that gets messages. */
  joined: boolean;
  left: boolean;
  /** The peer this connection follows, if any. */
  following: string | null;
  lastSeen: number;
  pointer: Bucket;
  control: Bucket;
  /** For app-level pings; its own bucket, so a flood of other messages never eats a pong. */
  pings: Bucket;
  /** What the others were last told about this peer (name + state), for coalescing. */
  announced: string;
  announceTimer: NodeJS.Timeout | null;
  helloTimer: NodeJS.Timeout | null;
};

/** A token bucket: `rate` per second, holding at most `burst`. */
type Bucket = { tokens: number; at: number; rate: number; burst: number };
const bucket = (rate: number, burst: number): Bucket => ({ tokens: burst, at: Date.now(), rate, burst });
function refill(b: Bucket) {
  const now = Date.now();
  b.tokens = Math.min(b.burst, b.tokens + ((now - b.at) / 1000) * b.rate);
  b.at = now;
}
/** Takes one token if there is one. */
function take(b: Bucket): boolean {
  refill(b);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
/** ms until the next token. */
const wait = (b: Bucket) => (refill(b), Math.max(0, Math.ceil(((1 - b.tokens) / b.rate) * 1000)));

const MAX_NAME = 50;
/** Pointer frames bigger than this are dropped whole (a normal one is well under 1 KB). */
const MAX_POINTER_FRAME = 16 * 1024;
/** selectedElementIds relayed: at most this many ids, each at most MAX_ID_LENGTH long. */
const MAX_SELECTED = 1000;
const MAX_ID_LENGTH = 64;
const MAX_CLIENT_ID = 64;
/** Pointer messages are skipped for a recipient whose unsent data exceeds this. */
const POINTER_BACKLOG = 1024 * 1024;
const USER_STATES = new Set(["active", "away", "idle"]);

/** Trimmed and cut to 50 characters; null when not a string or empty. */
function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let name = v.trim();
  if (!name) return null;
  if (name.length > MAX_NAME) {
    name = name.slice(0, MAX_NAME);
    // do not leave half of a two-unit character (e.g. an emoji) at the cut
    if (/[\uD800-\uDBFF]$/.test(name)) name = name.slice(0, -1);
    name = name.trimEnd();
  }
  return name;
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function createLiveHub(opts: LiveOptions) {
  const { store } = opts;
  const apiToken = opts.apiToken || null;
  const allowedOrigins = opts.allowedOrigins ?? [];
  const pingInterval = opts.pingInterval ?? 25_000;
  const pongTimeout = opts.pongTimeout ?? 60_000;
  const helloTimeout = opts.helloTimeout ?? 10_000;
  const maxPerBoard = opts.maxPerBoard ?? 50;
  const maxPending = opts.maxPending ?? 20;
  const pointerRate = opts.pointerRate ?? 60;
  const controlRate = opts.controlRate ?? 10;

  const wss = new WebSocketServer({ noServer: true, maxPayload: opts.maxPayload ?? DEFAULT_BODY_LIMIT });
  /** boardId -> every connection to it, joined or not */
  const rooms = new Map<string, Set<Conn>>();
  let closed = false;

  // --- sending ---------------------------------------------------------------
  const sendRaw = (conn: Conn, text: string) => {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(text);
  };
  const send = (conn: Conn, msg: Json) => sendRaw(conn, JSON.stringify(msg));
  const peers = (boardId: string) => [...(rooms.get(boardId) ?? [])].filter((c) => c.joined && !c.left);
  const peerInfo = (c: Conn) => ({ peerId: c.peerId, name: c.name, userState: c.userState, slot: c.slot });
  const toOthers = (conn: Conn, msg: Json) => {
    const text = JSON.stringify(msg);
    for (const c of peers(conn.boardId)) if (c !== conn) sendRaw(c, text);
  };

  /** Tells a peer who follows it now. */
  const sendFollowers = (peerId: string | null, boardId: string) => {
    if (!peerId) return;
    const room = peers(boardId);
    const target = room.find((c) => c.peerId === peerId);
    if (!target) return;
    send(target, { type: "followers", peerIds: room.filter((c) => c.following === peerId).map((c) => c.peerId) });
  };

  // --- joining and leaving ---------------------------------------------------
  function leave(conn: Conn) {
    if (conn.left) return;
    conn.left = true;
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    if (conn.announceTimer) clearTimeout(conn.announceTimer);
    const room = rooms.get(conn.boardId);
    room?.delete(conn);
    if (room && room.size === 0) rooms.delete(conn.boardId);
    if (!conn.joined) return;
    toOthers(conn, { type: "peer-left", peerId: conn.peerId });
    sendFollowers(conn.following, conn.boardId);
    for (const c of peers(conn.boardId)) if (c.following === conn.peerId) c.following = null;
  }

  /** Sends `gone` and closes with 4404. */
  function gone(conn: Conn, reason: GoneReason) {
    send(conn, { type: "gone", reason });
    conn.ws.close(4404, reason);
    leave(conn);
  }

  /** Why the connection may no longer use the board, or null while it may. */
  function deadReason(conn: Conn): GoneReason | null {
    let trashed: boolean;
    try {
      trashed = store.getBoardSummary(conn.boardId).trashedAt !== null;
    } catch {
      return "deleted";
    }
    if (trashed) return "trashed";
    if (conn.token !== null) {
      try {
        const scope = store.resolveShare(conn.token);
        if (scope.boardId !== conn.boardId) return "link-revoked";
        // the access of a link never changes, but should it, the connection follows
        if (conn.access !== (scope.canEdit ? "edit" : "view")) return "link-revoked";
      } catch {
        return "link-revoked";
      }
    }
    return null;
  }

  /** True while the connection may go on; otherwise it has been sent `gone`. */
  function checkAlive(conn: Conn): boolean {
    const reason = deadReason(conn);
    if (reason) gone(conn, reason);
    return !reason;
  }

  // --- messages from a client -------------------------------------------------
  function hello(conn: Conn, msg: unknown) {
    const name = isObject(msg) && msg.type === "hello" ? cleanName(msg.name) : null;
    const clientId = isObject(msg) ? msg.clientId : undefined;
    if (!name || typeof clientId !== "string" || clientId.length === 0 || clientId.length > MAX_CLIENT_ID) {
      conn.ws.close(4400, "expected hello with a name and a clientId");
      leave(conn);
      return;
    }
    if (!checkAlive(conn)) return;
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    conn.helloTimer = null;
    conn.name = name;
    conn.clientId = clientId;
    const others = peers(conn.boardId);
    // share visitors cannot crowd out the owner: they count against maxPerBoard,
    // the owner's own tabs only against the hard limit of twice that
    const limit = conn.access === "owner" ? 2 * maxPerBoard : maxPerBoard;
    if (others.length >= limit) {
      conn.ws.close(4429, "too many connections to this board");
      leave(conn);
      return;
    }
    const taken = new Set(others.map((c) => c.slot));
    conn.slot = 0;
    while (taken.has(conn.slot)) conn.slot++;
    conn.joined = true;
    conn.announced = conn.name + "\n" + conn.userState;
    send(conn, {
      type: "welcome",
      peerId: conn.peerId,
      slot: conn.slot,
      rev: store.getBoardSummary(conn.boardId).rev,
      access: conn.access,
      peers: others.map(peerInfo),
    });
    toOthers(conn, { type: "peer-joined", peer: peerInfo(conn) });
  }

  function saveError(conn: Conn, reqId: unknown, code: ErrorCode, message: string) {
    send(conn, { type: "error", reqId, code, message });
  }

  function save(conn: Conn, msg: Json) {
    const reqId = msg.reqId;
    if (!checkAlive(conn)) return;
    if (conn.access === "view") return saveError(conn, reqId, "forbidden", "This link is view-only");
    if (!("elements" in msg)) return saveError(conn, reqId, "bad_request", 'save must be { "type": "save", "reqId": ..., "elements": [ ... ] }');
    try {
      const result = store.applyBatch(conn.boardId, msg.elements, conn.access !== "owner", conn);
      send(conn, { type: "saved", reqId, ...result });
    } catch (err) {
      if (err instanceof ApiError) {
        // a visitor on a share link is never told the board's id (as in the HTTP routes)
        const message = conn.access === "owner" ? err.message : err.message.replaceAll(`board "${conn.boardId}"`, "this board");
        return saveError(conn, reqId, err.code, message);
      }
      console.error(err);
      saveError(conn, reqId, "internal_error", "internal server error");
    }
  }

  function pointer(conn: Conn, msg: Json, size: number) {
    if (size > MAX_POINTER_FRAME || !take(conn.pointer)) return;
    if (!isFiniteNumber(msg.x) || !isFiniteNumber(msg.y)) return;
    const selected: Record<string, true> = {};
    if (isObject(msg.selectedElementIds)) {
      let n = 0;
      for (const [id, on] of Object.entries(msg.selectedElementIds)) {
        if (on !== true || id.length > MAX_ID_LENGTH) continue;
        selected[id] = true;
        if (++n >= MAX_SELECTED) break;
      }
    }
    const text = JSON.stringify({
      type: "pointer",
      from: conn.peerId,
      x: msg.x,
      y: msg.y,
      tool: msg.tool === "laser" ? "laser" : "pointer",
      button: msg.button === "down" ? "down" : "up",
      selectedElementIds: selected,
    });
    for (const c of peers(conn.boardId)) {
      if (c !== conn && c.ws.bufferedAmount < POINTER_BACKLOG) sendRaw(c, text);
    }
  }

  function follow(conn: Conn, msg: Json) {
    if (typeof msg.target !== "string" || typeof msg.following !== "boolean") return;
    if (!take(conn.control)) return;
    const before = conn.following;
    if (msg.following) {
      const target = peers(conn.boardId).find((c) => c.peerId === msg.target);
      if (!target || target === conn) return;
      conn.following = target.peerId;
    } else if (conn.following === msg.target) {
      conn.following = null;
    }
    if (before === conn.following) return;
    sendFollowers(before, conn.boardId);
    sendFollowers(conn.following, conn.boardId);
  }

  function bounds(conn: Conn, msg: Json) {
    const b = msg.sceneBounds;
    if (!Array.isArray(b) || b.length !== 4 || !b.every(isFiniteNumber)) return;
    if (!take(conn.pointer)) return;
    const text = JSON.stringify({ type: "bounds", from: conn.peerId, sceneBounds: b });
    for (const c of peers(conn.boardId)) if (c.following === conn.peerId) sendRaw(c, text);
  }

  /**
   * Tells the others this peer's name and state, at most `controlRate` times a
   * second: changes in between are folded into one message, and a change that
   * was undone in between sends nothing.
   */
  function announce(conn: Conn) {
    if (conn.announceTimer || conn.left) return;
    const current = conn.name + "\n" + conn.userState;
    if (current === conn.announced) return;
    if (!take(conn.control)) {
      conn.announceTimer = setTimeout(() => {
        conn.announceTimer = null;
        announce(conn);
      }, wait(conn.control));
      return;
    }
    conn.announced = current;
    toOthers(conn, { type: "peer-updated", peer: peerInfo(conn) });
  }

  function onMessage(conn: Conn, data: RawData) {
    if (conn.left) return;
    conn.lastSeen = Date.now();
    let msg: unknown = null;
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    try {
      msg = JSON.parse(buf.toString("utf8"));
    } catch {
      // not JSON: refused before hello, ignored after
    }
    if (!conn.joined) return hello(conn, msg);
    if (!isObject(msg)) return;
    switch (msg.type) {
      case "save":
        return save(conn, msg);
      case "pointer":
        return pointer(conn, msg, buf.byteLength);
      case "state":
        if (typeof msg.userState !== "string" || !USER_STATES.has(msg.userState)) return;
        conn.userState = msg.userState as UserState;
        return announce(conn);
      case "name": {
        const name = cleanName(msg.name);
        if (!name) return;
        conn.name = name;
        return announce(conn);
      }
      case "ping":
        // app-level heartbeat (browsers cannot see protocol pings): answered to the sender only
        if (take(conn.pings)) send(conn, { type: "pong" });
        return;
      case "follow":
        return follow(conn, msg);
      case "bounds":
        return bounds(conn, msg);
      default:
        return; // unknown types are ignored (room for later additions)
    }
  }

  // --- writes from anywhere -> the room ----------------------------------------
  function onStoreEvent(ev: StoreEvent) {
    const room = rooms.get(ev.boardId);
    if (!room) return;
    const all = [...room];
    switch (ev.type) {
      case "elements":
      case "board": {
        const base: Json = { type: "changes", rev: ev.rev };
        let forOwner: string;
        let forLink: string;
        if (ev.type === "elements") {
          forOwner = JSON.stringify({ ...base, elements: ev.elements });
          // deleted elements as the share routes show them: skeletons without content
          forLink = ev.elements.some((e: Element) => e.isDeleted)
            ? JSON.stringify({ ...base, elements: forVisitor(ev.elements) })
            : forOwner;
        } else {
          const msg: Json = { ...base, elements: [] };
          if (ev.appState !== undefined) msg.appState = ev.appState;
          if (ev.name !== undefined) msg.name = ev.name;
          forOwner = forLink = JSON.stringify(msg);
        }
        for (const c of all) {
          if (!c.joined || c.left || c === ev.origin) continue;
          sendRaw(c, c.access === "owner" ? forOwner : forLink);
        }
        return;
      }
      case "trashed":
      case "deleted":
        // everyone goes at once: no peer-left messages to connections that are being closed anyway
        for (const c of all) c.joined = false;
        for (const c of all) gone(c, ev.type);
        return;
      case "share-revoked":
        for (const c of all) if (c.token === ev.token) gone(c, "link-revoked");
        return;
      case "restored":
        return; // nobody is connected to a board in the trash
    }
  }
  const unsubscribe = store.onChange(onStoreEvent);

  // --- keep-alive, and links that expire ----------------------------------------
  const timer = setInterval(() => {
    const now = Date.now();
    for (const room of [...rooms.values()]) {
      for (const conn of [...room]) {
        if (now - conn.lastSeen > pongTimeout) {
          conn.ws.terminate();
          leave(conn);
          continue;
        }
        if (conn.token !== null && !checkAlive(conn)) continue;
        try {
          conn.ws.ping();
        } catch {
          // the socket is closing; its close event cleans up
        }
      }
    }
  }, pingInterval);
  timer.unref();

  // --- the HTTP upgrade ------------------------------------------------------------
  function reject(socket: Duplex, status: number, code: ErrorCode, message: string) {
    const body = JSON.stringify(errorBody(code, message));
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n` +
        "Connection: close\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n" +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
  }

  function originAllowed(origin: string, host: string | undefined): boolean {
    if (allowedOrigins.includes(origin)) return true;
    try {
      const o = new URL(origin);
      return !!host && (o.protocol === "http:" || o.protocol === "https:") && new URL(`${o.protocol}//${host}`).host === o.host;
    } catch {
      return false;
    }
  }

  /** For the node http server's 'upgrade' event. */
  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => {});
    const url = new URL(req.url ?? "/", "http://localhost");
    if (closed) return reject(socket, 503, "internal_error", "server is shutting down");
    if (url.pathname !== LIVE_PATH) return reject(socket, 404, "not_found", `no WebSocket endpoint ${url.pathname}`);
    if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
      return reject(socket, 400, "bad_request", "expected a WebSocket upgrade");
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !originAllowed(origin, req.headers.host)) {
      return reject(socket, 403, "forbidden", "this origin may not connect");
    }
    const share = url.searchParams.get("share");
    const board = url.searchParams.get("board");
    let boardId: string;
    let access: Access;
    if (share !== null && board === null) {
      try {
        const scope = store.resolveShare(share);
        boardId = scope.boardId;
        access = scope.canEdit ? "edit" : "view";
      } catch {
        return reject(socket, 404, "not_found", DEAD_LINK_MESSAGE);
      }
    } else if (board !== null && share === null) {
      const authorization = req.headers.authorization;
      const cookie = cookieFromHeader(req.headers.cookie, SESSION_COOKIE);
      if (!isOwnerRequest(apiToken, authorization, cookie)) {
        return reject(socket, 401, "unauthorized", "missing or wrong API token (send Authorization: Bearer <token>, or sign in at /auth/login)");
      }
      let trashed: boolean;
      try {
        trashed = store.getBoardSummary(board).trashedAt !== null;
      } catch {
        return reject(socket, 404, "not_found", `board "${board}" not found`);
      }
      if (trashed) return reject(socket, 404, "not_found", `board "${board}" is in the trash`);
      boardId = board;
      access = "owner";
    } else {
      return reject(socket, 400, "bad_request", "give either ?board=<id> or ?share=<token>");
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      let room = rooms.get(boardId);
      if (closed) return ws.close(1001, "server shutting down");
      // sockets that have not said hello yet are capped separately (and time out after helloTimeout)
      // (share visitors and the owner separately, so visitors cannot lock the owner out)
      if (room && [...room].filter((c) => !c.joined && (c.token === null) === (share === null)).length >= maxPending) {
        return ws.close(4429, "too many connections to this board");
      }
      if (!room) rooms.set(boardId, (room = new Set()));
      const now = Date.now();
      const conn: Conn = {
        ws,
        boardId,
        access,
        token: share,
        peerId: randomBytes(6).toString("base64url"),
        clientId: "",
        name: "",
        userState: "active",
        slot: -1,
        joined: false,
        left: false,
        following: null,
        lastSeen: now,
        pointer: bucket(pointerRate, pointerRate),
        control: bucket(controlRate, 2 * controlRate),
        pings: bucket(1, 5),
        announced: "",
        announceTimer: null,
        helloTimer: null,
      };
      room.add(conn);
      conn.helloTimer = setTimeout(() => {
        if (conn.joined || conn.left) return;
        ws.close(4400, "expected hello");
        leave(conn);
      }, helloTimeout);
      ws.on("message", (data) => {
        try {
          onMessage(conn, data);
        } catch (err) {
          console.error(err);
        }
      });
      ws.on("pong", () => {
        conn.lastSeen = Date.now();
      });
      ws.on("close", () => leave(conn));
      ws.on("error", () => {}); // e.g. too big a message: the close event follows
    });
  }

  /** Closes every connection (1001) and stops listening to the store. */
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    unsubscribe();
    for (const room of [...rooms.values()]) {
      for (const conn of room) conn.joined = false; // no peer-left messages while everyone goes
      for (const conn of [...room]) {
        conn.ws.close(1001, "server shutting down");
        leave(conn);
      }
    }
    // sockets that do not finish the closing handshake soon are cut
    setTimeout(() => {
      for (const ws of wss.clients) ws.terminate();
    }, 1000).unref();
    wss.close();
  }

  /** For tests and diagnostics: connections per board. */
  const stats = () => Object.fromEntries([...rooms].map(([id, room]) => [id, room.size]));

  return { handleUpgrade, close, stats };
}

export type LiveHub = ReturnType<typeof createLiveHub>;
