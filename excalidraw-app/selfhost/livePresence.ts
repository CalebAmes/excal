/**
 * Wires a LiveRoom to the editor: other people's cursors, selections and
 * avatars (Excalidraw's built-in collaborator layer), "follow" mode, idle /
 * away status, and instant changes into BoardSync.
 */
import { zoomToFitBounds } from "@excalidraw/excalidraw/actions/actionCanvas";
import { UserIdleState } from "@excalidraw/excalidraw/constants";
import { getVisibleSceneBounds } from "@excalidraw/excalidraw/element/bounds";
import type {
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";
import { throttleRAF } from "@excalidraw/excalidraw/utils";
import type { BoardSource } from "./api";
import type { BoardSync } from "./BoardSync";
import { LiveRoom } from "./LiveRoom";
import type { Peer } from "./LiveRoom";

/** report a cursor this often at most (same as upstream) */
const CURSOR_SYNC_MS = 33;
/** no pointer activity for this long → "idle" */
const IDLE_AFTER_MS = 60_000;

// Excalidraw derives a person's colour from a hash of their id (hue in 10°
// steps, 37 of them). Random ids often give near-identical colours, so pick
// for each colour slot a well-separated hue and search an id that hashes to
// it. Same slot → same colour for everyone.
const SLOT_HUES = [0, 21, 12, 28, 4, 17, 32, 8, 25, 14, 35, 2];
const hashToInteger = (id: string) => {
  // same as Excalidraw's (packages/excalidraw/clients.ts)
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i);
  }
  return hash;
};
const colourIds = new Map<string, string>();
const colourId = (peerId: string, slot: number | undefined) => {
  if (slot === undefined) {
    return peerId;
  }
  const key = `${peerId}#${slot}`;
  let id = colourIds.get(key);
  if (!id) {
    const hue = SLOT_HUES[slot % SLOT_HUES.length];
    id = peerId;
    for (let salt = 0; salt < 5000; salt++) {
      const candidate = `${peerId}~${salt}`;
      if (Math.abs(hashToInteger(candidate)) % 37 === hue) {
        id = candidate;
        break;
      }
    }
    colourIds.set(key, id);
  }
  return id;
};

export type LivePresence = {
  room: LiveRoom;
  /** pass to <Excalidraw onPointerUpdate> */
  onPointerUpdate: (payload: {
    pointer: { x: number; y: number; tool: "pointer" | "laser" };
    button: "down" | "up";
    pointersMap: Map<number, unknown>;
  }) => void;
  setName: (name: string) => void;
  dispose: () => void;
};

export const connectLive = (opts: {
  source: BoardSource;
  excalidrawAPI: ExcalidrawImperativeAPI;
  sync: BoardSync;
  name: string;
  /** number of other people on the board changed */
  onPeerCount: (count: number) => void;
}): LivePresence => {
  const { excalidrawAPI, sync } = opts;

  const showPeers = throttleRAF((peers: ReadonlyMap<string, Peer>) => {
    const collaborators = new Map<SocketId, Collaborator>();
    for (const peer of peers.values()) {
      const socketId = peer.peerId as SocketId;
      collaborators.set(socketId, {
        id: colourId(peer.peerId, peer.slot),
        socketId,
        username: peer.name,
        userState: peer.userState,
        pointer: peer.pointer
          ? { x: peer.pointer.x, y: peer.pointer.y, tool: peer.pointer.tool }
          : undefined,
        button: peer.pointer?.button,
        selectedElementIds: peer.pointer?.selectedElementIds as any,
      });
    }
    excalidrawAPI.updateScene({ collaborators });
  });

  let lastPeerCount = 0;
  const room = new LiveRoom(opts.source, opts.name, {
    onReady: () => sync.onLiveReady(),
    onChanges: (changes) => sync.onLivePush(changes),
    onGone: (reason) => sync.onLiveGone(reason),
    onPeers: (peers) => {
      showPeers(peers);
      if (peers.size !== lastPeerCount) {
        lastPeerCount = peers.size;
        opts.onPeerCount(peers.size);
      }
    },
    onFollowers: (peerIds) => {
      excalidrawAPI.updateScene({
        appState: { followedBy: new Set(peerIds as SocketId[]) },
      });
      sendBounds(true);
    },
    onBounds: (from, sceneBounds) => {
      const appState = excalidrawAPI.getAppState();
      // not (or no longer) following them, or following each other
      if (
        appState.userToFollow?.socketId !== from ||
        appState.followedBy.has(from as SocketId)
      ) {
        return;
      }
      excalidrawAPI.updateScene({
        appState: zoomToFitBounds({
          appState,
          bounds: sceneBounds,
          fitToViewport: true,
          viewportZoomFactor: 1,
        }).appState,
      });
    },
  });
  sync.attachLive(room);

  // follow mode: tell the server whom we follow; show our view to followers
  const sendBounds = (force = false) => {
    const appState = excalidrawAPI.getAppState();
    if (force || appState.followedBy.size > 0) {
      room.sendBounds(getVisibleSceneBounds(appState));
    }
  };
  const sendBoundsThrottled = throttleRAF(() => sendBounds());
  const unsubscribeFollow = excalidrawAPI.onUserFollow((payload) => {
    room.follow(payload.userToFollow.socketId, payload.action === "FOLLOW");
  });
  const unsubscribeScroll = excalidrawAPI.onScrollChange(() =>
    sendBoundsThrottled(),
  );

  // idle / away
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let userState = UserIdleState.ACTIVE;
  const setUserState = (next: UserIdleState) => {
    if (next !== userState) {
      userState = next;
      room.sendState(next);
    }
  };
  const onActivity = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(
      () => setUserState(UserIdleState.IDLE),
      IDLE_AFTER_MS,
    );
    if (!document.hidden) {
      setUserState(UserIdleState.ACTIVE);
    }
  };
  const onVisibility = () =>
    document.hidden ? setUserState(UserIdleState.AWAY) : onActivity();
  window.addEventListener("pointermove", onActivity, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  onActivity();

  // cursors
  let lastPointerAt = 0;
  let pointerTimer: ReturnType<typeof setTimeout> | null = null;
  let latestPointer: Parameters<LivePresence["onPointerUpdate"]>[0] | null =
    null;
  const flushPointer = () => {
    pointerTimer = null;
    if (!latestPointer) {
      return;
    }
    lastPointerAt = Date.now();
    const { pointer, button } = latestPointer;
    room.sendPointer({
      x: pointer.x,
      y: pointer.y,
      tool: pointer.tool,
      button,
      selectedElementIds: excalidrawAPI.getAppState()
        .selectedElementIds as Record<string, true>,
    });
  };
  const onPointerUpdate: LivePresence["onPointerUpdate"] = (payload) => {
    // multi-finger gestures (pinch zoom) aren't a cursor
    if (payload.pointersMap.size >= 2) {
      return;
    }
    latestPointer = payload;
    const wait = CURSOR_SYNC_MS - (Date.now() - lastPointerAt);
    if (wait <= 0) {
      flushPointer();
    } else if (!pointerTimer) {
      pointerTimer = setTimeout(flushPointer, wait);
    }
  };

  return {
    room,
    onPointerUpdate,
    setName: (name) => room.setName(name),
    dispose: () => {
      unsubscribeFollow();
      unsubscribeScroll();
      window.removeEventListener("pointermove", onActivity);
      document.removeEventListener("visibilitychange", onVisibility);
      if (idleTimer) {
        clearTimeout(idleTimer);
      }
      if (pointerTimer) {
        clearTimeout(pointerTimer);
      }
      room.dispose();
      excalidrawAPI.updateScene({ collaborators: new Map() });
    },
  };
};
