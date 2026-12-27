/**
 * The live connection for one open board (see server/LIVE.md): instant
 * changes from everyone else, who else is here, their cursors and
 * selections, and "follow" mode. Saving also goes through it while it is
 * open (same request/reply as the HTTP route). If it drops, BoardSync falls
 * back to HTTP + polling and this reconnects on its own.
 */
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { UserIdleState } from "@excalidraw/excalidraw/constants";
import { ApiError } from "./api";
import type { BoardAppState, BoardSource, ElementResult } from "./api";

export type PeerInfo = {
  peerId: string;
  name: string;
  userState?: UserIdleState;
  /** colour slot: lowest free number in the room when they joined */
  slot?: number;
};

export type PeerPointer = {
  x: number;
  y: number;
  tool: "pointer" | "laser";
  button: "up" | "down";
  selectedElementIds: Record<string, true>;
};

export type Peer = PeerInfo & { pointer?: PeerPointer };

export type LiveChanges = {
  rev: number;
  elements: ExcalidrawElement[];
  appState?: BoardAppState;
  name?: string;
};

export type SaveReply = {
  rev: number;
  results: ElementResult[];
  stale: ExcalidrawElement[];
};

type Handlers = {
  /** connected and welcomed (also after a reconnect) */
  onReady?: (rev: number) => void;
  onChanges?: (changes: LiveChanges) => void;
  /** the set of peers, a name, a cursor or a selection changed */
  onPeers?: (peers: ReadonlyMap<string, Peer>) => void;
  /** who is following me */
  onFollowers?: (peerIds: string[]) => void;
  /** the area a peer I follow is looking at */
  onBounds?: (
    from: string,
    sceneBounds: [number, number, number, number],
  ) => void;
  /** the board or the link is gone for good */
  onGone?: (reason: "deleted" | "trashed" | "link-revoked" | string) => void;
  onConnectionChange?: (connected: boolean) => void;
};

const SAVE_TIMEOUT_MS = 15_000;
/** ask the server for a sign of life this often… */
const HEARTBEAT_MS = 20_000;
/** …and give up on a connection whose last ping got no answer in this time */
const PING_ANSWER_MS = 15_000;
const MAX_RECONNECT_DELAY_MS = 30_000;
const STATUS_FOR_CODE: Record<string, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  payload_too_large: 413,
};

const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export class LiveRoom {
  readonly clientId = randomId();
  peerId: string | null = null;
  readonly peers = new Map<string, Peer>();

  private ws: WebSocket | null = null;
  private ready = false;
  private disposed = false;
  private gone = false;
  private reconnectDelay = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Map<
    string,
    {
      resolve: (reply: SaveReply) => void;
      reject: (error: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(
    private source: BoardSource,
    private name: string,
    private handlers: Handlers,
  ) {
    this.connect();
  }

  isReady = () => this.ready && this.ws?.readyState === WebSocket.OPEN;

  /** save elements over the socket; rejects like the HTTP call would */
  save = (elements: readonly ExcalidrawElement[]): Promise<SaveReply> =>
    new Promise((resolve, reject) => {
      if (!this.isReady()) {
        reject(new ApiError(0, "network", "Live connection closed"));
        return;
      }
      const reqId = randomId();
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new ApiError(0, "network", "The server didn't answer in time"));
        // an unanswered save means the connection is dead even if the
        // browser still thinks it's open (laptop slept, network changed…)
        this.drop();
      }, SAVE_TIMEOUT_MS);
      this.pending.set(reqId, { resolve, reject, timer });
      this.send({ type: "save", reqId, elements });
    });

  sendPointer = (pointer: PeerPointer) => {
    if (this.isReady()) {
      this.send({ type: "pointer", ...pointer });
    }
  };

  sendState = (userState: UserIdleState) => {
    if (this.isReady()) {
      this.send({ type: "state", userState });
    }
  };

  follow = (target: string, following: boolean) => {
    if (this.isReady()) {
      this.send({ type: "follow", target, following });
    }
  };

  sendBounds = (sceneBounds: readonly [number, number, number, number]) => {
    if (this.isReady()) {
      this.send({ type: "bounds", sceneBounds });
    }
  };

  setName = (name: string) => {
    this.name = name;
    if (this.isReady()) {
      this.send({ type: "name", name });
    }
  };

  dispose = () => {
    this.disposed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }
    this.failPending();
    this.ws?.close(1000);
    this.ws = null;
  };

  // ---------------------------------------------------------------------------

  private send(message: Record<string, unknown>) {
    this.ws?.send(JSON.stringify(message));
  }

  /**
   * Give up on the current connection now (without waiting for the browser
   * to notice) and reconnect. Saving falls back to HTTP meanwhile.
   */
  private drop() {
    const ws = this.ws;
    if (!ws) {
      return;
    }
    this.ws = null;
    this.stopHeartbeat();
    const wasReady = this.ready;
    this.ready = false;
    this.failPending();
    if (this.peers.size) {
      this.peers.clear();
      this.handlers.onPeers?.(this.peers);
    }
    if (wasReady) {
      this.handlers.onConnectionChange?.(false);
    }
    try {
      ws.close();
    } catch {
      // already closing
    }
    this.scheduleReconnect();
  }

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastHeardAt = 0;

  private lastPingAt = 0;

  private startHeartbeat() {
    this.stopHeartbeat();
    this.lastHeardAt = Date.now();
    this.lastPingAt = 0;
    this.heartbeatTimer = setInterval(() => {
      // Dead = our last ping got no answer at all. (Not "nothing heard for
      // a while": browsers wake timers in hidden tabs only once a minute, so
      // gaps between ticks say nothing about the connection.)
      const unanswered =
        this.lastPingAt > this.lastHeardAt &&
        Date.now() - this.lastPingAt > PING_ANSWER_MS;
      if (unanswered) {
        this.drop();
      } else if (this.isReady()) {
        this.lastPingAt = Date.now();
        this.send({ type: "ping" });
      }
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** start over after a "gone" (e.g. the board came back from the trash) */
  reconnect = () => {
    this.gone = false;
    this.drop();
    if (!this.ws && !this.reconnectTimer) {
      this.connect();
    }
  };

  private connect() {
    if (this.disposed || this.gone) {
      return;
    }
    const query =
      this.source.kind === "board"
        ? `board=${encodeURIComponent(this.source.boardId)}`
        : `share=${encodeURIComponent(this.source.token)}`;
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    let ws: WebSocket;
    try {
      ws = new WebSocket(
        `${protocol}://${window.location.host}/api/live?${query}`,
      );
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.send({ type: "hello", name: this.name, clientId: this.clientId });
    };
    ws.onmessage = (event) => {
      this.lastHeardAt = Date.now();
      let message: any;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      this.onMessage(message);
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) {
        return;
      }
      this.stopHeartbeat();
      const wasReady = this.ready;
      this.ready = false;
      this.ws = null;
      this.failPending();
      if (this.peers.size) {
        this.peers.clear();
        this.handlers.onPeers?.(this.peers);
      }
      if (wasReady) {
        this.handlers.onConnectionChange?.(false);
      }
      if (event.code === 4404) {
        this.gone = true;
        return;
      }
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows
    };
  }

  private scheduleReconnect() {
    if (this.disposed || this.gone || this.reconnectTimer) {
      return;
    }
    this.reconnectDelay = Math.min(
      MAX_RECONNECT_DELAY_MS,
      this.reconnectDelay ? this.reconnectDelay * 2 : 1000,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);
  }

  private failPending() {
    for (const [reqId, request] of this.pending) {
      clearTimeout(request.timer);
      request.reject(new ApiError(0, "network", "Live connection closed"));
      this.pending.delete(reqId);
    }
  }

  private onMessage(message: any) {
    switch (message?.type) {
      case "welcome": {
        this.peerId = message.peerId;
        this.peers.clear();
        for (const peer of message.peers || []) {
          this.peers.set(peer.peerId, { ...peer });
        }
        this.ready = true;
        this.reconnectDelay = 0;
        this.startHeartbeat();
        this.handlers.onConnectionChange?.(true);
        this.handlers.onPeers?.(this.peers);
        this.handlers.onReady?.(message.rev);
        break;
      }
      case "peer-joined":
      case "peer-updated": {
        const peer = message.peer as PeerInfo;
        this.peers.set(peer.peerId, {
          ...this.peers.get(peer.peerId),
          ...peer,
        });
        this.handlers.onPeers?.(this.peers);
        break;
      }
      case "peer-left": {
        this.peers.delete(message.peerId);
        this.handlers.onPeers?.(this.peers);
        break;
      }
      case "pointer": {
        const peer = this.peers.get(message.from);
        if (peer) {
          const { x, y, tool, button, selectedElementIds } = message;
          peer.pointer = { x, y, tool, button, selectedElementIds };
          this.handlers.onPeers?.(this.peers);
        }
        break;
      }
      case "changes": {
        this.handlers.onChanges?.(message as LiveChanges);
        break;
      }
      case "saved":
      case "error": {
        const request = this.pending.get(message.reqId);
        if (!request) {
          break;
        }
        this.pending.delete(message.reqId);
        clearTimeout(request.timer);
        if (message.type === "saved") {
          request.resolve(message as SaveReply);
        } else {
          request.reject(
            new ApiError(
              STATUS_FOR_CODE[message.code] ?? 400,
              message.code,
              message.message,
            ),
          );
        }
        break;
      }
      case "followers": {
        this.handlers.onFollowers?.(message.peerIds || []);
        break;
      }
      case "bounds": {
        this.handlers.onBounds?.(message.from, message.sceneBounds);
        break;
      }
      case "gone": {
        this.gone = true;
        this.handlers.onGone?.(message.reason);
        break;
      }
    }
  }
}
