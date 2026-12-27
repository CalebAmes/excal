/**
 * Keeps one open board in sync with the server.
 *
 * - Local edits are sent as changed elements only (debounced). The server
 *   merges them element by element with the same rule Excalidraw's live
 *   collaboration uses (higher version wins, tie → lower versionNonce), so two
 *   tabs or machines never overwrite each other's whole board.
 * - Changes made elsewhere (another tab, another machine, a script using the
 *   API) are picked up by polling `/elements?since=<rev>` and merged in with
 *   Excalidraw's own `reconcileElements`.
 *
 * When live collaboration is added, the polling half can be replaced by a
 * socket without changing the storage format.
 */
import { CaptureUpdateAction, reconcileElements } from "@excalidraw/excalidraw";
import {
  clearAppStateForDatabase,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { getDataURL } from "@excalidraw/excalidraw/data/blob";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";
import { newElementWith } from "@excalidraw/excalidraw/element/mutateElement";
import { getSceneVersion } from "@excalidraw/excalidraw/element";
import { isInvisiblySmallElement } from "@excalidraw/excalidraw/element/sizeHelpers";
import { randomInteger } from "@excalidraw/excalidraw/random";
import { isInitializedImageElement } from "@excalidraw/excalidraw/element/typeChecks";
import type {
  ExcalidrawElement,
  FileId,
} from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import { FileManager, updateStaleImageStatuses } from "../data/FileManager";
import { api, ApiError, isNetworkError } from "./api";
import type { BoardAppState, RemoteBoard } from "./api";
import type { LiveChanges, LiveRoom } from "./LiveRoom";
import { savePrefsAndView } from "./localPrefs";
import { saveThumbnail } from "./thumbnails";

const SAVE_DEBOUNCE_MS = 400;
const SAVE_MAX_WAIT_MS = 2000;
const POLL_INTERVAL_MS = 2500;
/** with people on the board: send edits this quickly… */
const LIVE_SAVE_DEBOUNCE_MS = 60;
/** …and at least this often while someone keeps dragging */
const LIVE_SAVE_MAX_WAIT_MS = 150;
/** with a live connection, still look for missed changes this often */
const LIVE_SAFETY_POLL_MS = 30_000;
const PREFS_SAVE_MS = 500;
const MAX_ELEMENTS_PER_REQUEST = 500;
const MAX_RETRY_DELAY_MS = 30_000;
/** redraw the board's preview picture this long after a save… */
const THUMBNAIL_IDLE_MS = 3000;
/** …but not more often than this */
const THUMBNAIL_MIN_INTERVAL_MS = 15_000;
const THUMBNAIL_AFTER_LOAD_MS = 4000;
/** the server's limit for board names */
const MAX_NAME_LENGTH = 200;
/** browsers refuse keepalive requests with bigger bodies */
const KEEPALIVE_MAX_BYTES = 60_000;

export type SyncStatus = "saved" | "saving" | "offline" | "error";

export type SyncState = {
  status: SyncStatus;
  name: string;
  /** the board is in the trash */
  trashed: boolean;
  /** the board has working share links */
  shared: boolean;
  lastSavedAt: number | null;
  error: string | null;
};

const versionKey = (element: ExcalidrawElement) =>
  `${element.version}:${element.versionNonce}`;

/** order-independent serialisation, for "did the settings change" checks */
const stableKey = (obj: Record<string, unknown>) =>
  JSON.stringify(
    Object.keys(obj)
      .sort()
      .map((key) => [key, obj[key]]),
  );

const boardAppStateOf = (appState: Partial<AppState>) =>
  clearAppStateForDatabase(appState) as Record<string, unknown>;

export class BoardSync {
  readonly remote: RemoteBoard;
  /** opened through a view-only link: never send anything */
  readonly readOnly: boolean;
  /** only the owner renames a board */
  readonly canRename: boolean;
  readonly fileManager: FileManager;

  private excalidrawAPI: ExcalidrawImperativeAPI;
  /**
   * element id → snapshot of the copy the server has, as far as we know.
   * Always a copy: Excalidraw mutates scene elements in place, so keeping the
   * live object would make every later edit look "already saved".
   */
  private synced = new Map<string, ExcalidrawElement>();

  private remember(element: ExcalidrawElement) {
    this.synced.set(element.id, { ...element });
  }
  /** we've seen every server change up to this rev */
  private lastRev: number;
  private savedAppStateKey: string;
  private savedName: string;

  private queue: Promise<unknown> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private prefsTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbnailTimer: ReturnType<typeof setTimeout> | null = null;
  private lastThumbnailAt = 0;
  private lastSceneVersion = -1;
  private live: LiveRoom | null = null;
  private lastPullAt = 0;
  /** the board (or the link to it) no longer exists on the server */
  private gone = false;
  /** highest board rev the server has told us about */
  private latestRev = 0;
  private disposed = false;

  private state: SyncState;
  private listeners = new Set<() => void>();

  constructor(opts: {
    remote: RemoteBoard;
    readOnly?: boolean;
    canRename?: boolean;
    excalidrawAPI: ExcalidrawImperativeAPI;
    rev: number;
    name: string;
    trashed: boolean;
    shared?: boolean;
    /** rev the stored preview picture shows (null = none yet) */
    thumbnailRev: number | null;
    /** elements exactly as the server returned them */
    serverElements: readonly ExcalidrawElement[];
    serverAppState: BoardAppState;
  }) {
    this.remote = opts.remote;
    this.readOnly = !!opts.readOnly;
    this.canRename = opts.canRename !== false;
    this.excalidrawAPI = opts.excalidrawAPI;
    this.lastRev = opts.rev;
    this.savedName = opts.name;
    // the editor fills in defaults for settings the server doesn't have yet;
    // that alone is not a change worth saving
    this.savedAppStateKey = stableKey(
      boardAppStateOf({
        ...getDefaultAppState(),
        ...(opts.serverAppState as Partial<AppState>),
      }),
    );
    for (const element of opts.serverElements) {
      this.remember(element);
    }
    this.latestRev = opts.rev;
    if (
      this.remote.source.kind === "board" &&
      (opts.thumbnailRev === null || opts.thumbnailRev < opts.rev)
    ) {
      // no preview yet, or changed since (e.g. through the API)
      this.thumbnailTimer = setTimeout(
        () => this.saveThumbnailNow(),
        THUMBNAIL_AFTER_LOAD_MS,
      );
    }
    this.state = {
      status: "saved",
      name: opts.name,
      trashed: opts.trashed,
      shared: !!opts.shared,
      lastSavedAt: null,
      error: null,
    };

    const remote = this.remote;
    this.fileManager = new FileManager({
      async getFiles(ids) {
        const loadedFiles: BinaryFileData[] = [];
        const erroredFiles = new Map<FileId, true>();
        await Promise.all(
          ids.map(async (id) => {
            try {
              const response = await fetch(remote.fileUrl(id), {
                credentials: "same-origin",
              });
              if (!response.ok) {
                throw new Error(`file ${id}: ${response.status}`);
              }
              const blob = await response.blob();
              loadedFiles.push({
                id,
                mimeType: (blob.type ||
                  "application/octet-stream") as BinaryFileData["mimeType"],
                dataURL: (await getDataURL(blob)) as DataURL,
                created: Date.now(),
                lastRetrieved: Date.now(),
              });
            } catch (error) {
              console.error(error);
              erroredFiles.set(id, true);
            }
          }),
        );
        return { loadedFiles, erroredFiles };
      },
      async saveFiles({ addedFiles }) {
        const savedFiles = new Map<FileId, BinaryFileData>();
        const erroredFiles = new Map<FileId, BinaryFileData>();
        await Promise.all(
          [...addedFiles].map(async ([id, file]) => {
            try {
              await remote.putFile(id, {
                mimeType: file.mimeType,
                dataURL: file.dataURL,
              });
              savedFiles.set(id, file);
            } catch (error) {
              console.error(error);
              erroredFiles.set(id, file);
            }
          }),
        );
        return { savedFiles, erroredFiles };
      },
    });

    this.pollTimer = setInterval(() => {
      // with a live connection, changes are pushed; poll only as a safety net
      const liveFresh =
        this.live?.isReady() &&
        Date.now() - this.lastPullAt < LIVE_SAFETY_POLL_MS;
      if (document.visibilityState === "visible" && !liveFresh) {
        this.pull();
      }
    }, POLL_INTERVAL_MS);
    window.addEventListener("offline", this.onBrowserOffline);
    window.addEventListener("online", this.onBrowserOnline);
  }

  private onBrowserOffline = () => {
    if (!this.disposed) {
      this.setState({ status: "offline", error: "No network connection" });
    }
  };

  private onBrowserOnline = () => {
    if (!this.disposed) {
      this.pull();
      this.scheduleSave();
    }
  };

  // ---------------------------------------------------------------------------
  // status, for the UI

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = () => this.state;

  private setState(patch: Partial<SyncState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  // ---------------------------------------------------------------------------
  // public API

  /** call from Excalidraw's onChange */
  onChange = (appState: AppState) => {
    if (this.disposed) {
      return;
    }
    // Say "saving" the moment something changed, not only once the request
    // is in flight — the indicator must never claim "saved" while an edit is
    // still waiting to be sent.
    const sceneVersion = getSceneVersion(
      this.excalidrawAPI.getSceneElementsIncludingDeleted(),
    );
    if (
      !this.readOnly &&
      sceneVersion !== this.lastSceneVersion &&
      this.state.status === "saved" &&
      this.collectChangedElements().length
    ) {
      this.setState({ status: "saving" });
    }
    this.lastSceneVersion = sceneVersion;
    if (!this.readOnly) {
      this.scheduleSave();
    }
    if (!this.prefsTimer) {
      this.prefsTimer = setTimeout(() => {
        this.prefsTimer = null;
        savePrefsAndView(
          this.remote.localKey,
          this.excalidrawAPI.getAppState(),
        );
      }, PREFS_SAVE_MS);
    }
  };

  /** save now (e.g. tab hidden) */
  flush = () => {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.firstPendingAt = 0;
    return this.enqueue(() => this.save());
  };

  /** fetch changes made elsewhere now (e.g. tab focused) */
  pull = () =>
    this.enqueue(async () => {
      if (!this.gone) {
        await this.fetchRemoteChanges();
      }
    });

  rename = async (name: string) => {
    const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
    if (!this.canRename || !trimmed || trimmed === this.savedName) {
      return;
    }
    this.excalidrawAPI.updateScene({
      appState: { name: trimmed },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.setState({ name: trimmed });
    await this.flush();
  };

  /** the Share dialog tells us when links were made or turned off */
  setShared = (shared: boolean) => {
    if (shared !== this.state.shared) {
      this.setState({ shared });
    }
  };

  restoreFromTrash = async () => {
    if (this.remote.source.kind === "board") {
      await api.restoreBoard(this.remote.source.boardId);
    }
    // back from the trash: live again
    this.live?.reconnect();
    this.setState({ trashed: false });
  };

  /** draw the preview picture for the boards dialog and store it */
  saveThumbnailNow = async () => {
    if (this.thumbnailTimer) {
      clearTimeout(this.thumbnailTimer);
      this.thumbnailTimer = null;
    }
    if (this.disposed || this.readOnly || this.gone) {
      return;
    }
    this.lastThumbnailAt = Date.now();
    try {
      await saveThumbnail(
        this.remote,
        this.latestRev,
        this.excalidrawAPI.getSceneElements(),
        this.excalidrawAPI.getAppState(),
        this.excalidrawAPI.getFiles(),
      );
    } catch (error) {
      // previews are a nicety; never bother the user about them
      console.warn("couldn't save board preview", error);
    }
  };

  private scheduleThumbnail() {
    if (this.thumbnailTimer || this.disposed) {
      return;
    }
    const sinceLast = Date.now() - this.lastThumbnailAt;
    this.thumbnailTimer = setTimeout(
      () => this.saveThumbnailNow(),
      Math.max(THUMBNAIL_IDLE_MS, THUMBNAIL_MIN_INTERVAL_MS - sinceLast),
    );
  }

  hasUnsavedChanges = () =>
    !this.readOnly &&
    (this.collectChangedElements().length > 0 ||
      this.appStateChanged() ||
      this.nameChanged() ||
      this.fileManager.shouldPreventUnload(
        this.excalidrawAPI.getSceneElementsIncludingDeleted(),
      ));

  /**
   * Last-chance save when the page is closing. Best effort: browsers only
   * allow small "keepalive" requests at this point.
   */
  saveOnUnload = () => {
    if (this.disposed) {
      return;
    }
    savePrefsAndView(this.remote.localKey, this.excalidrawAPI.getAppState());
    if (this.readOnly || this.gone) {
      return;
    }
    const changed = this.collectChangedElements();
    if (
      changed.length &&
      JSON.stringify({ elements: changed }).length < KEEPALIVE_MAX_BYTES
    ) {
      this.remote.saveElements(changed, { keepalive: true }).catch(() => {});
    }
  };

  loadMissingFiles = async (
    elements: readonly ExcalidrawElement[] = this.excalidrawAPI.getSceneElementsIncludingDeleted(),
  ) => {
    const present = this.excalidrawAPI.getFiles();
    const ids = [
      ...new Set(
        elements
          .filter(
            (element) =>
              isInitializedImageElement(element) &&
              !element.isDeleted &&
              !present[element.fileId] &&
              !this.fileManager.isFileTracked(element.fileId),
          )
          .map((element) => (element as { fileId: FileId }).fileId),
      ),
    ];
    if (!ids.length) {
      return;
    }
    const { loadedFiles, erroredFiles } = await this.fileManager.getFiles(ids);
    if (loadedFiles.length) {
      this.excalidrawAPI.addFiles(loadedFiles);
    }
    updateStaleImageStatuses({
      excalidrawAPI: this.excalidrawAPI,
      erroredFiles,
      elements: this.excalidrawAPI.getSceneElementsIncludingDeleted(),
    });
  };

  dispose = () => {
    this.disposed = true;
    for (const timer of [
      this.saveTimer,
      this.retryTimer,
      this.prefsTimer,
      this.thumbnailTimer,
    ]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    window.removeEventListener("offline", this.onBrowserOffline);
    window.removeEventListener("online", this.onBrowserOnline);
    this.listeners.clear();
  };

  // ---------------------------------------------------------------------------
  // internals

  private enqueue(task: () => Promise<void>) {
    const run = this.queue.then(() => (this.disposed ? undefined : task()));
    this.queue = run.catch(() => {});
    return run;
  }

  private scheduleSave() {
    const now = Date.now();
    if (!this.firstPendingAt) {
      this.firstPendingAt = now;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    // with other people on the board, send changes almost immediately
    const together = !!this.live?.isReady() && this.live.peers.size > 0;
    const delay = Math.max(
      0,
      Math.min(
        together ? LIVE_SAVE_DEBOUNCE_MS : SAVE_DEBOUNCE_MS,
        this.firstPendingAt +
          (together ? LIVE_SAVE_MAX_WAIT_MS : SAVE_MAX_WAIT_MS) -
          now,
      ),
    );
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, delay);
  }

  private collectChangedElements(): ExcalidrawElement[] {
    const scene = this.excalidrawAPI.getSceneElementsIncludingDeleted();
    const changed: ExcalidrawElement[] = scene.filter((element) => {
      const known = this.synced.get(element.id);
      if (known === undefined) {
        // never reached the server: only worth sending if it's a real shape
        return !element.isDeleted && !isInvisiblySmallElement(element);
      }
      return versionKey(known) !== versionKey(element);
    });
    // Shapes can also vanish from the scene without being marked deleted
    // (e.g. "Open" a file into this board replaces everything). Tell the
    // server they're gone, or they'd come back on the next load.
    if (this.synced.size > scene.length - changed.length) {
      const inScene = new Set(scene.map((element) => element.id));
      for (const [id, known] of this.synced) {
        if (!inScene.has(id) && !known.isDeleted) {
          changed.push({
            ...known,
            isDeleted: true,
            version: known.version + 1,
            versionNonce: randomInteger(),
            updated: Date.now(),
          });
        }
      }
    }
    return changed;
  }

  private currentAppStateKey() {
    return stableKey(boardAppStateOf(this.excalidrawAPI.getAppState()));
  }

  private appStateChanged() {
    return this.currentAppStateKey() !== this.savedAppStateKey;
  }

  private currentName() {
    return (this.excalidrawAPI.getAppState().name || "")
      .trim()
      .slice(0, MAX_NAME_LENGTH);
  }

  private nameChanged() {
    const name = this.currentName();
    return this.canRename && !!name && name !== this.savedName;
  }

  private async save() {
    if (this.readOnly || this.gone) {
      return;
    }
    const changed = this.collectChangedElements();
    const appStateChanged = this.appStateChanged();
    const nameChanged = this.nameChanged();
    const elementsForFiles =
      this.excalidrawAPI.getSceneElementsIncludingDeleted();
    const hasFilesToSave = elementsForFiles.some(
      (element) =>
        isInitializedImageElement(element) &&
        !element.isDeleted &&
        !this.fileManager.isFileTracked(element.fileId),
    );

    if (
      !changed.length &&
      !appStateChanged &&
      !nameChanged &&
      !hasFilesToSave
    ) {
      if (this.state.status !== "saved" && !this.retryTimer) {
        this.setState({ status: "saved", error: null });
      }
      return;
    }

    if (this.state.status !== "offline") {
      // while the server is unreachable, keep saying so during retries
      this.setState({ status: "saving" });
    }

    try {
      // images first, so a board never references a file the server lacks
      if (hasFilesToSave) {
        await this.fileManager.saveFiles({
          elements: elementsForFiles,
          files: this.excalidrawAPI.getFiles(),
        });
        this.markSavedImages();
      }

      for (let i = 0; i < changed.length; i += MAX_ELEMENTS_PER_REQUEST) {
        // snapshot now: the user may keep editing (in place) while this is in
        // flight, and we must remember what was actually sent
        const batch = changed
          .slice(i, i + MAX_ELEMENTS_PER_REQUEST)
          .map((element) => ({ ...element }));
        const sentById = new Map(batch.map((element) => [element.id, element]));
        const response = await this.saveBatch(batch);
        let wroteSomething = false;
        for (const result of response.results) {
          const sent = sentById.get(result.id);
          if (sent && result.status !== "stale") {
            this.remember(sent);
          }
          if (result.status === "created" || result.status === "updated") {
            wroteSomething = true;
          }
        }
        // if our batch was the only write since we last looked, we don't
        // need to download it again
        if (wroteSomething && response.rev === this.lastRev + 1) {
          this.lastRev = response.rev;
        }
        this.latestRev = Math.max(this.latestRev, response.rev);
        if (wroteSomething) {
          this.scheduleThumbnail();
        }
        if (response.stale.length) {
          this.applyRemoteElements(response.stale);
        }
      }

      if (appStateChanged || nameChanged) {
        const appState = this.excalidrawAPI.getAppState();
        const name = this.currentName();
        const boardAppState = boardAppStateOf(appState);
        const { board } = await this.remote.update({
          appState: boardAppState as BoardAppState,
          ...(nameChanged ? { name } : {}),
        });
        this.savedAppStateKey = stableKey(boardAppState);
        this.latestRev = Math.max(this.latestRev, board.rev);
        if (appStateChanged) {
          this.scheduleThumbnail();
        }
        if (nameChanged) {
          this.savedName = board.name;
          this.setState({ name: board.name });
        } else {
          // renamed elsewhere meanwhile
          this.adoptServerName(board.name);
        }
      }

      this.retryDelay = 0;
      this.setState({ status: "saved", error: null, lastSavedAt: Date.now() });
    } catch (error: any) {
      this.handleError(error, () => this.flush());
    }
  }

  private markSavedImages() {
    let didChange = false;
    const elements = this.excalidrawAPI
      .getSceneElementsIncludingDeleted()
      .map((element) => {
        if (this.fileManager.shouldUpdateImageElementStatus(element)) {
          didChange = true;
          return newElementWith(element, { status: "saved" });
        }
        return element;
      });
    if (didChange) {
      this.excalidrawAPI.updateScene({
        elements,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  }

  /**
   * The server has a different name (renamed in another tab or by a script).
   * Take it, unless this tab has a rename of its own waiting to be saved.
   */
  private adoptServerName(serverName: string | undefined) {
    if (!serverName || serverName === this.savedName) {
      return;
    }
    const localRenamePending = this.nameChanged();
    this.savedName = serverName;
    if (!localRenamePending) {
      this.excalidrawAPI.updateScene({
        appState: { name: serverName },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      this.setState({ name: serverName });
    }
  }

  private async fetchRemoteChanges() {
    try {
      this.lastPullAt = Date.now();
      const response = await this.remote.getChanges(this.lastRev);
      this.applyChanges(response);
      this.lastRev = Math.max(this.lastRev, response.rev);
      if (response.rev > this.latestRev) {
        this.latestRev = response.rev;
        this.scheduleThumbnail();
      }
      if (this.state.status === "offline" && !this.retryTimer) {
        // we're reachable again; push anything that piled up
        this.scheduleSave();
      }
    } catch (error: any) {
      if (isNetworkError(error)) {
        this.setState({ status: "offline" });
      } else if (error instanceof ApiError && error.status === 404) {
        // deleted for good, or the share link was turned off
        this.handleError(error, () => {});
      } else {
        console.error(error);
      }
    }
  }

  /** a change feed page or a live push: elements, settings, name */
  private applyChanges(changes: {
    elements: readonly ExcalidrawElement[];
    appState?: BoardAppState;
    name?: string;
  }) {
    this.adoptServerName(changes.name);
    if (changes.elements.length) {
      this.applyRemoteElements(changes.elements);
    }
    const remoteAppStateKey =
      changes.appState &&
      stableKey(boardAppStateOf(changes.appState as Partial<AppState>));
    // skip the echo of our own last save (otherwise a setting changed
    // again since then would be put back)
    if (changes.appState && remoteAppStateKey !== this.savedAppStateKey) {
      this.savedAppStateKey = stableKey(
        boardAppStateOf({
          ...boardAppStateOf(this.excalidrawAPI.getAppState()),
          ...changes.appState,
        } as Partial<AppState>),
      );
      this.excalidrawAPI.updateScene({
        appState: changes.appState as Partial<AppState> as any,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // live connection

  /** use a live connection for instant changes and saving */
  attachLive = (live: LiveRoom) => {
    this.live = live;
  };

  /** the live connection (re)opened: catch up on anything missed meanwhile */
  onLiveReady = () => {
    this.pull();
    if (this.state.status === "offline") {
      this.scheduleSave();
    }
  };

  /** a change pushed by the server (someone else's save, a script…) */
  onLivePush = (changes: LiveChanges) =>
    this.enqueue(async () => {
      if (this.gone) {
        return;
      }
      this.applyChanges(changes);
      if (changes.rev <= this.lastRev + 1) {
        this.lastRev = Math.max(this.lastRev, changes.rev);
      } else {
        // missed something in between: fetch it (idempotent)
        await this.fetchRemoteChanges();
      }
      if (changes.rev > this.latestRev) {
        this.latestRev = changes.rev;
        this.scheduleThumbnail();
      }
    });

  /** the board went to the trash, was deleted, or the link was turned off */
  onLiveGone = (reason: string) => {
    if (reason === "trashed" && this.remote.source.kind === "board") {
      // still yours and still editable; just not live while in the trash
      this.setState({ trashed: true });
      return;
    }
    this.handleError(new ApiError(404, "not_found", "gone"), () => {});
  };

  /** over the live connection if it's up, else (or if it fails) over HTTP */
  private async saveBatch(batch: readonly ExcalidrawElement[]) {
    if (this.live?.isReady()) {
      try {
        return await this.live.save(batch);
      } catch (error) {
        if (!isNetworkError(error)) {
          throw error;
        }
        // the connection died under us: don't wait for it
      }
    }
    return this.remote.saveElements(batch);
  }

  private applyRemoteElements(remoteElements: readonly ExcalidrawElement[]) {
    const local = this.excalidrawAPI.getSceneElementsIncludingDeleted();
    const localById = new Map(local.map((element) => [element.id, element]));
    for (const remote of remoteElements) {
      // a push can arrive after our own newer save of the same shape: the
      // server keeps the newer one (same merge rule), so keep remembering ours
      const known = this.synced.get(remote.id);
      const olderThanKnown =
        known &&
        (known.version > remote.version ||
          (known.version === remote.version &&
            known.versionNonce < remote.versionNonce));
      if (!olderThanKnown) {
        this.remember(remote);
      }
    }
    // skip echoes of what we already have
    const incoming = remoteElements.filter((remote) => {
      const mine = localById.get(remote.id);
      return !mine || versionKey(mine) !== versionKey(remote);
    });
    if (!incoming.length) {
      return;
    }

    // Deletions first, and without Excalidraw's loader: through a share link
    // a deleted shape arrives as an empty 0×0 shell (the server doesn't hand
    // out what was deleted), which the loader would throw away. All we need
    // from it is "this id is gone as of version N": mark our own copy deleted
    // with the remote version and keep its content (for this tab's undo).
    const appState = this.excalidrawAPI.getAppState();
    const deletedHere = new Map<string, ExcalidrawElement>();
    for (const remote of incoming) {
      const mine = localById.get(remote.id);
      if (!remote.isDeleted || !mine) {
        continue;
      }
      const localWins =
        mine.id === appState.editingTextElement?.id ||
        mine.id === appState.resizingElement?.id ||
        mine.version > remote.version ||
        (mine.version === remote.version &&
          mine.versionNonce < remote.versionNonce);
      if (!localWins) {
        deletedHere.set(mine.id, {
          ...mine,
          isDeleted: true,
          version: remote.version,
          versionNonce: remote.versionNonce,
          updated: remote.updated,
        });
      }
    }
    const localNow = deletedHere.size
      ? local.map((element) => deletedHere.get(element.id) ?? element)
      : local;

    const incomingLive = incoming.filter((remote) => !remote.isDeleted);
    const restored = incomingLive.length
      ? restoreElements(incomingLive, null)
      : [];
    const reconciled = restored.length
      ? reconcileElements(
          localNow as typeof local,
          restored as RemoteExcalidrawElement[],
          appState,
        )
      : localNow;
    if (deletedHere.size || restored.length) {
      this.excalidrawAPI.updateScene({
        elements: reconciled,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
    // anything Excalidraw refused to load (e.g. an invalid shape written by a
    // script) must not look like "removed in this tab" later, or we'd delete
    // it on the server
    const inScene = new Set(reconciled.map((element) => element.id));
    for (const remote of incomingLive) {
      if (!inScene.has(remote.id)) {
        this.synced.delete(remote.id);
      }
    }
    this.loadMissingFiles(reconciled);
    this.repairBindings();
  }

  /**
   * Merging shape by shape can leave half a link when two people touch both
   * ends at once: an arrow says it's attached to a box (or a label says it's
   * inside one), but the box's own list doesn't have it — so the arrow no
   * longer follows the box. Add the missing half back (and save it).
   */
  private repairBindings() {
    if (this.readOnly) {
      return;
    }
    const elements = this.excalidrawAPI.getSceneElementsIncludingDeleted();
    const byId = new Map(elements.map((element) => [element.id, element]));
    const missing = new Map<string, { id: string; type: "arrow" | "text" }[]>();
    const need = (
      targetId: string | null | undefined,
      from: ExcalidrawElement,
      type: "arrow" | "text",
    ) => {
      const target = targetId ? byId.get(targetId) : undefined;
      if (
        !target ||
        target.isDeleted ||
        (target.boundElements || []).some((bound) => bound.id === from.id)
      ) {
        return;
      }
      missing.set(target.id, [
        ...(missing.get(target.id) || []),
        { id: from.id, type },
      ]);
    };
    for (const element of elements) {
      if (element.isDeleted) {
        continue;
      }
      if (element.type === "arrow") {
        need((element as any).startBinding?.elementId, element, "arrow");
        need((element as any).endBinding?.elementId, element, "arrow");
      } else if (element.type === "text") {
        need((element as any).containerId, element, "text");
      }
    }
    if (!missing.size) {
      return;
    }
    this.excalidrawAPI.updateScene({
      elements: elements.map((element) => {
        const add = missing.get(element.id);
        return add
          ? newElementWith(element, {
              boundElements: [...(element.boundElements || []), ...add],
            })
          : element;
      }),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  private handleError(error: unknown, retry: () => void) {
    if (error instanceof ApiError && error.status === 404) {
      // nothing more to sync with
      this.gone = true;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      this.setState({
        status: "error",
        error:
          this.remote.source.kind !== "share"
            ? "This board no longer exists on the server."
            : this.readOnly
            ? "This link doesn't work any more."
            : "This link doesn't work any more — changes are no longer saved.",
      });
      return;
    }
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 429
    ) {
      // the server refused this save; sending it again won't help. The next
      // edit tries again.
      console.error(error);
      this.setState({ status: "error", error: error.message });
      return;
    }
    this.setState(
      isNetworkError(error)
        ? { status: "offline", error: "Can't reach the server" }
        : {
            status: "error",
            error: (error as Error)?.message || "Saving failed",
          },
    );
    this.retryDelay = Math.min(
      MAX_RETRY_DELAY_MS,
      this.retryDelay ? this.retryDelay * 2 : 2000,
    );
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      retry();
    }, this.retryDelay);
  }
}
