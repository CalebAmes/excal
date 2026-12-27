/**
 * Small typed client for the self-host server's HTTP API (see server/API.md).
 * Same-origin: in development Vite forwards /api to the server.
 */
import type {
  ExcalidrawElement,
  FileId,
} from "@excalidraw/excalidraw/element/types";
import type { LibraryItems_anyVersion } from "@excalidraw/excalidraw/types";

export const API_BASE = "/api";

/** an error message fit for showing to the person using the app */
export const describeError = (error: unknown) =>
  isNetworkError(error)
    ? "The server isn't answering — check that it's running, then try again."
    : error instanceof ApiError && error.status === 404
    ? // the server's own wording names internal ids
      "This board no longer exists."
    : (error as Error)?.message || String(error);

export type BoardSummary = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
  elementCount: number;
  trashedAt: string | null;
  /** board rev the stored preview image shows; null = no preview yet */
  thumbnailRev: number | null;
  /** when that preview was stored (used as its cache key) */
  thumbnailUpdatedAt: string | null;
  /** number of working share links */
  shareCount?: number;
};

export type ShareAccess = "view" | "edit";

/** a link that opens one board without the server password */
export type Share = {
  token: string;
  access: ShareAccess;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
  /** "/s/<token>" */
  path: string;
};

/**
 * How this browser reaches a board: as its owner ("/b/<id>") or through a
 * share link ("/s/<token>").
 */
export type BoardSource =
  | { kind: "board"; boardId: string }
  | { kind: "share"; token: string };

/** what a board looks like once loaded, whichever way it was reached */
export type LoadedBoard = {
  access: "owner" | ShareAccess;
  board: {
    name: string;
    rev: number;
    trashedAt: string | null;
    thumbnailRev: number | null;
    /** working share links (only known to the owner) */
    shareCount: number;
  };
  appState: BoardAppState;
  elements: ExcalidrawElement[];
};

export type BoardAppState = {
  viewBackgroundColor?: string;
  gridSize?: number;
  gridStep?: number;
  gridModeEnabled?: boolean;
};

export type FileMeta = {
  id: FileId;
  mimeType: string;
  size: number;
  createdAt: string;
};

export type ElementResult = {
  id: string;
  status: "created" | "updated" | "unchanged" | "stale";
};

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** true when the request never reached the server (offline, server down) */
export const isNetworkError = (error: unknown) =>
  // fetch() itself failed or timed out
  error instanceof TypeError ||
  (error instanceof ApiError &&
    (error.code === "network" ||
      // gateway errors, or a non-JSON 5xx (e.g. the dev proxy when the API
      // server is down) — our server always answers errors with JSON
      error.status >= 502 ||
      (error.status >= 500 && error.code === "http_error")));

/** a request that hangs this long counts as "server unreachable" */
const REQUEST_TIMEOUT_MS = 15_000;

const request = async <T>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> => {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: "same-origin",
      signal: rest.keepalive ? undefined : timeout,
      ...rest,
      headers,
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch (error) {
    // fetch() failed or timed out: the server is unreachable
    throw new ApiError(
      0,
      "network",
      timeout.aborted
        ? "The server didn't answer in time"
        : "Couldn't reach the server",
    );
  }
  if (response.status === 401) {
    // a token is configured on the server and we're not logged in
    window.location.href = `/auth/login?next=${encodeURIComponent(
      window.location.pathname + window.location.search + window.location.hash,
    )}`;
    throw new ApiError(401, "unauthorized", "Not logged in");
  }
  if (!response.ok) {
    let code = "http_error";
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      code = body?.error?.code ?? code;
      message = body?.error?.message ?? message;
    } catch {
      // not JSON (e.g. proxy error page)
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
};

/**
 * The calls the editor needs for one open board. Same shape for your own
 * boards and for share links; the server decides what a link may do.
 */
export const remoteBoard = (source: BoardSource) => {
  const base =
    source.kind === "board"
      ? `/boards/${encodeURIComponent(source.boardId)}`
      : `/shares/${encodeURIComponent(source.token)}`;
  return {
    source,
    /** key for things this browser remembers per board (scroll position) */
    localKey:
      source.kind === "board"
        ? source.boardId
        : `share-${source.token.slice(0, 16)}`,

    load: async (): Promise<LoadedBoard> => {
      const data = await request<{
        share?: { access: ShareAccess };
        board: Partial<BoardSummary> & { name: string; rev: number };
        appState: BoardAppState;
        elements: ExcalidrawElement[];
      }>(base);
      return {
        access: source.kind === "share" ? data.share!.access : "owner",
        board: {
          name: data.board.name,
          rev: data.board.rev,
          trashedAt: data.board.trashedAt ?? null,
          thumbnailRev: data.board.thumbnailRev ?? null,
          shareCount: data.board.shareCount ?? 0,
        },
        appState: data.appState,
        elements: data.elements,
      };
    },

    getChanges: (since: number) =>
      request<{
        rev: number;
        /** current board name (renames don't bump rev) */
        name?: string;
        elements: ExcalidrawElement[];
        appState?: BoardAppState;
      }>(`${base}/elements?since=${since}`),

    saveElements: (
      elements: readonly ExcalidrawElement[],
      opts?: { keepalive?: boolean },
    ) =>
      request<{
        rev: number;
        results: ElementResult[];
        stale: ExcalidrawElement[];
      }>(`${base}/elements`, {
        method: "POST",
        json: { elements },
        keepalive: opts?.keepalive,
      }),

    update: (body: { name?: string; appState?: BoardAppState }) =>
      request<{ board: { name: string; rev: number } }>(base, {
        method: "PATCH",
        json: body,
      }),

    fileUrl: (fileId: string) =>
      `${API_BASE}${base}/files/${encodeURIComponent(fileId)}`,

    putFile: (fileId: string, body: { mimeType: string; dataURL: string }) =>
      request<unknown>(`${base}/files/${encodeURIComponent(fileId)}`, {
        method: "PUT",
        json: body,
      }),

    putThumbnail: (rev: number, image: Blob) =>
      request<unknown>(`${base}/thumbnail?rev=${rev}`, {
        method: "PUT",
        body: image,
        headers: { "Content-Type": image.type },
      }),

    /** only the owner can remove a preview; a no-op through a link */
    deleteThumbnail: async () => {
      if (source.kind === "board") {
        await request<unknown>(`${base}/thumbnail`, { method: "DELETE" });
      }
    },
  };
};

export type RemoteBoard = ReturnType<typeof remoteBoard>;

export const api = {
  listShares: (boardId: string) =>
    request<{ shares: Share[] }>(
      `/boards/${encodeURIComponent(boardId)}/shares`,
    ),

  createShare: (boardId: string, access: ShareAccess) =>
    request<{ share: Share }>(`/boards/${encodeURIComponent(boardId)}/shares`, {
      method: "POST",
      json: { access },
    }),

  revokeShare: (token: string) =>
    request<{ share: Share }>(`/shares/${encodeURIComponent(token)}`, {
      method: "DELETE",
    }),

  listBoards: (opts?: { trashed?: boolean }) =>
    request<{ boards: BoardSummary[] }>(
      `/boards${opts?.trashed ? "?trashed=true" : ""}`,
    ),

  createBoard: (body: {
    name?: string;
    elements?: readonly unknown[];
    appState?: Record<string, unknown>;
    files?: Record<string, unknown>;
  }) =>
    request<{ board: BoardSummary }>("/boards", { method: "POST", json: body }),

  getBoard: (id: string) =>
    request<{
      board: BoardSummary;
      appState: BoardAppState;
      elements: ExcalidrawElement[];
      files: FileMeta[];
    }>(`/boards/${encodeURIComponent(id)}`),

  updateBoard: (
    id: string,
    body: { name?: string; appState?: BoardAppState },
  ) =>
    request<{ board: BoardSummary }>(`/boards/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: body,
    }),

  /** moves to the trash, or deletes for good with `permanent` */
  deleteBoard: (id: string, opts?: { permanent?: boolean }) =>
    request<unknown>(
      `/boards/${encodeURIComponent(id)}${
        opts?.permanent ? "?permanent=true" : ""
      }`,
      { method: "DELETE" },
    ),

  duplicateBoard: (id: string) =>
    request<{ board: BoardSummary }>(
      `/boards/${encodeURIComponent(id)}/duplicate`,
      { method: "POST", json: {} },
    ),

  thumbnailUrl: (board: Pick<BoardSummary, "id" | "thumbnailUpdatedAt">) =>
    `${API_BASE}/boards/${encodeURIComponent(
      board.id,
    )}/thumbnail?v=${encodeURIComponent(board.thumbnailUpdatedAt || "")}`,

  restoreBoard: (id: string) =>
    request<{ board: BoardSummary }>(
      `/boards/${encodeURIComponent(id)}/restore`,
      { method: "POST" },
    ),

  getLibrary: () =>
    request<{
      libraryItems: LibraryItems_anyVersion;
      updatedAt: string | null;
    }>("/library"),

  putLibrary: (libraryItems: LibraryItems_anyVersion) =>
    request<unknown>("/library", { method: "PUT", json: { libraryItems } }),
};
