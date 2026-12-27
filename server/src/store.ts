import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type { DB } from "./db.ts";
import { transaction } from "./db.ts";
import {
  applyEdit,
  bump,
  forVisitor,
  compareForSync,
  isObject,
  isSyncElement,
  isValidIndex,
  toStoredSyncElement,
  validateIncoming,
  withDefaults,
} from "./elements.ts";
import type { Element, Json, SyncOutcome } from "./elements.ts";
import { ApiError, badRequest, notFound } from "./errors.ts";
import { newBoardId, newShareToken } from "./ids.ts";

export type BoardSummary = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  rev: number;
  elementCount: number;
  trashedAt: string | null;
  /** The board rev the stored thumbnail shows; null when there is no thumbnail. */
  thumbnailRev: number | null;
  /** When the thumbnail was last stored (changes with every upload); null when there is none. */
  thumbnailUpdatedAt: string | null;
  /** How many share links to this board are active (not revoked, not expired). */
  shareCount: number;
};

/** What a visitor on a share link is told about the board: no id, nothing about the owner's other data. */
export type SharedBoardInfo = Pick<BoardSummary, "name" | "rev" | "updatedAt" | "elementCount">;

export type ShareAccess = "view" | "edit";

export type Share = {
  token: string;
  access: ShareAccess;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
  /** The web app address of the link, to be put after the server's own address. */
  path: string;
};

/**
 * What a request may touch: one board, and whether it may change it.
 * `visitor` is set for requests that come through a share link: those see the
 * board as it is now, and nothing of what was deleted from it (deleted
 * elements only as skeletons, no files that no live image uses).
 */
export type Scope = { boardId: string; canEdit: boolean; visitor: boolean };

export type FileInfo = { id: string; mimeType: string; size: number; createdAt: string };

export type BatchResult = {
  rev: number;
  results: { id: string; status: SyncOutcome }[];
  stale: Element[];
};

type BoardRow = {
  id: string;
  name: string;
  app_state: string;
  app_state_rev: number;
  rev: number;
  created_at: string;
  updated_at: string;
  trashed_at: string | null;
  element_count: number;
  thumbnail_rev: number | null;
  thumbnail_updated_at: string | null;
  share_count: number;
};

type ShareRow = {
  token: string;
  board_id: string;
  access: ShareAccess;
  created_at: string;
  revoked_at: string | null;
  expires_at: string | null;
};

/** Board settings kept on the server, with their expected types. */
const APP_STATE_KEYS: Record<string, (v: unknown) => boolean> = {
  viewBackgroundColor: (v) => typeof v === "string",
  gridSize: (v) => v === null || (typeof v === "number" && Number.isFinite(v) && v > 0),
  gridStep: (v) => typeof v === "number" && Number.isInteger(v) && v > 0,
  gridModeEnabled: (v) => typeof v === "boolean",
};

export const DEFAULT_BOARD_NAME = "Untitled";
const MAX_NAME_LENGTH = 200;
const FILE_ID = /^[A-Za-z0-9_.-]{1,200}$/;
const COPY_SUFFIX = " (copy)";
export const THUMBNAIL_TYPES = ["image/png", "image/webp", "image/jpeg"];
export const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

/** The one answer for every share link that cannot be used, whatever the reason. */
export const DEAD_LINK_MESSAGE = "This link doesn't work (any more)";

/** SQL: the share link row `s` is neither revoked nor expired. */
const SHARE_ACTIVE = "s.revoked_at IS NULL AND (s.expires_at IS NULL OR julianday(s.expires_at) > julianday('now'))";

/** SQL: the file row `f` is the picture of an image element that is on the board now. */
const FILE_IN_USE = `f.id IN (
        SELECT json_extract(e.data, '$.fileId') FROM elements e
        WHERE e.board_id = f.board_id AND e.is_deleted = 0 AND e.type = 'image')`;

const SUMMARY_COLUMNS = `
        b.*, (SELECT COUNT(*) FROM elements e WHERE e.board_id = b.id AND e.is_deleted = 0) AS element_count,
        (SELECT t.rev FROM thumbnails t WHERE t.board_id = b.id) AS thumbnail_rev,
        (SELECT t.updated_at FROM thumbnails t WHERE t.board_id = b.id) AS thumbnail_updated_at,
        (SELECT COUNT(*) FROM share_links s WHERE s.board_id = b.id AND ${SHARE_ACTIVE}) AS share_count`;

const nowIso = () => new Date().toISOString();

/** Keeps the known board settings, checking their types. */
export function pickAppState(input: unknown, where = "appState"): Json {
  if (input === undefined || input === null) return {};
  if (!isObject(input)) throw badRequest(`${where} must be an object`);
  const out: Json = {};
  for (const [key, check] of Object.entries(APP_STATE_KEYS)) {
    if (input[key] === undefined) continue;
    if (!check(input[key])) throw badRequest(`${where}.${key} has an invalid value`);
    out[key] = input[key];
  }
  return out;
}

export function checkName(name: unknown): string {
  if (typeof name !== "string") throw badRequest("name must be a string");
  const trimmed = name.trim();
  if (!trimmed) throw badRequest("name must not be empty");
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw badRequest(`name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return trimmed;
}

/** "Roadmap" -> "Roadmap (copy)", shortened if needed to stay within the name limit. */
export function copyName(name: string): string {
  let base = name.slice(0, MAX_NAME_LENGTH - COPY_SUFFIX.length);
  // do not leave half of a two-unit character (e.g. an emoji) at the cut
  if (/[\uD800-\uDBFF]$/.test(base)) base = base.slice(0, -1);
  return base.trimEnd() + COPY_SUFFIX;
}

export function checkFileId(id: string) {
  if (!FILE_ID.test(id)) {
    throw badRequest("file id must be 1-200 characters: letters, digits, '_', '-' or '.'");
  }
}

/** Decodes a data: URL into bytes + mime type. */
export function decodeDataURL(dataURL: unknown, where = "dataURL") {
  if (typeof dataURL !== "string") throw badRequest(`${where} must be a string`);
  const match = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(dataURL);
  if (!match) throw badRequest(`${where} is not a data: URL`);
  const mimeType = match[1] || "text/plain";
  const isBase64 = match[2].split(";").includes("base64");
  const bytes = isBase64
    ? Buffer.from(match[3], "base64")
    : Buffer.from(decodeURIComponent(match[3]), "utf8");
  return { mimeType, bytes };
}

export function checkImageMime(mimeType: unknown, where = "mimeType"): string {
  if (typeof mimeType !== "string" || !/^image\/[\w.+-]+$/i.test(mimeType)) {
    throw badRequest(`${where} must be an image type such as image/png`);
  }
  return mimeType.toLowerCase();
}

/**
 * What the store tells listeners after a write has been committed. `origin`
 * is whatever the caller passed in to say who made the change (the live hub
 * passes its connection, so a socket's own save is not echoed back to it).
 */
export type StoreEvent =
  | { type: "elements"; boardId: string; rev: number; elements: Element[]; origin?: unknown }
  | { type: "board"; boardId: string; rev: number; name?: string; appState?: Json; origin?: unknown }
  | { type: "trashed" | "restored" | "deleted"; boardId: string }
  | { type: "share-revoked"; boardId: string; token: string };

export type StoreListener = (event: StoreEvent) => void;

export function createStore(db: DB) {
  const listeners = new Set<StoreListener>();
  /** Tells every listener; a listener that throws does not undo the write or stop the others. */
  const emit = (event: StoreEvent) => {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        console.error(err);
      }
    }
  };

  const q = {
    board: db.prepare(`
      SELECT ${SUMMARY_COLUMNS} FROM boards b WHERE b.id = ?`),
    listLive: db.prepare(`
      SELECT ${SUMMARY_COLUMNS} FROM boards b WHERE b.trashed_at IS NULL ORDER BY b.updated_at DESC, b.id`),
    listTrashed: db.prepare(`
      SELECT ${SUMMARY_COLUMNS} FROM boards b WHERE b.trashed_at IS NOT NULL ORDER BY b.trashed_at DESC, b.id`),
    insertBoard: db.prepare(`
      INSERT INTO boards (id, name, app_state, app_state_rev, rev, created_at, updated_at)
      VALUES (?, ?, ?, 0, 0, ?, ?)`),
    setName: db.prepare("UPDATE boards SET name = ?, updated_at = ? WHERE id = ?"),
    setAppState: db.prepare(
      "UPDATE boards SET app_state = ?, rev = rev + 1, app_state_rev = rev + 1, updated_at = ? WHERE id = ?",
    ),
    setRev: db.prepare("UPDATE boards SET rev = ?, updated_at = ? WHERE id = ?"),
    setTrashed: db.prepare("UPDATE boards SET trashed_at = ? WHERE id = ?"),
    deleteBoard: db.prepare("DELETE FROM boards WHERE id = ?"),

    element: db.prepare("SELECT data FROM elements WHERE board_id = ? AND id = ?"),
    liveElements: db.prepare(
      "SELECT data FROM elements WHERE board_id = ? AND is_deleted = 0 ORDER BY idx IS NULL, idx, id",
    ),
    allElements: db.prepare(
      "SELECT data FROM elements WHERE board_id = ? ORDER BY idx IS NULL, idx, id",
    ),
    elementsSince: db.prepare(
      "SELECT data FROM elements WHERE board_id = ? AND rev > ? ORDER BY idx IS NULL, idx, id",
    ),
    topIndexes: db.prepare(
      "SELECT idx FROM elements WHERE board_id = ? AND idx IS NOT NULL ORDER BY idx DESC",
    ),
    upsertElement: db.prepare(`
      INSERT INTO elements (board_id, id, rev, version, version_nonce, idx, is_deleted, type, data, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (board_id, id) DO UPDATE SET
        rev = excluded.rev, version = excluded.version, version_nonce = excluded.version_nonce,
        idx = excluded.idx, is_deleted = excluded.is_deleted, type = excluded.type,
        data = excluded.data, updated_at = excluded.updated_at`),

    listFiles: db.prepare(
      "SELECT id, mime_type, size, created_at FROM files WHERE board_id = ? ORDER BY created_at, id",
    ),
    file: db.prepare("SELECT mime_type, data, size, created_at FROM files WHERE board_id = ? AND id = ?"),
    filesInUse: db.prepare(`
      SELECT f.id, f.mime_type, f.size, f.created_at FROM files f
      WHERE f.board_id = ? AND ${FILE_IN_USE} ORDER BY f.created_at, f.id`),
    fileInUse: db.prepare(`
      SELECT f.mime_type, f.data, f.size, f.created_at FROM files f
      WHERE f.board_id = ? AND f.id = ? AND ${FILE_IN_USE}`),
    fileExists: db.prepare("SELECT 1 FROM files WHERE board_id = ? AND id = ?"),
    upsertFile: db.prepare(`
      INSERT INTO files (board_id, id, mime_type, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (board_id, id) DO UPDATE SET
        mime_type = excluded.mime_type, data = excluded.data, size = excluded.size`),
    filesData: db.prepare("SELECT id, mime_type, data, created_at FROM files WHERE board_id = ?"),

    thumbnail: db.prepare("SELECT mime_type, data, rev, updated_at FROM thumbnails WHERE board_id = ?"),
    upsertThumbnail: db.prepare(`
      INSERT INTO thumbnails (board_id, mime_type, data, rev, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (board_id) DO UPDATE SET
        mime_type = excluded.mime_type, data = excluded.data, rev = excluded.rev, updated_at = excluded.updated_at`),
    deleteThumbnail: db.prepare("DELETE FROM thumbnails WHERE board_id = ?"),

    // duplicate: rows are copied inside SQLite, so image bytes never pass through JS
    copyBoard: db.prepare(`
      INSERT INTO boards (id, name, app_state, app_state_rev, rev, created_at, updated_at)
      SELECT ?, ?, app_state, app_state_rev, rev, ?, ? FROM boards WHERE id = ?`),
    copyElements: db.prepare(`
      INSERT INTO elements (board_id, id, rev, version, version_nonce, idx, is_deleted, type, data, updated_at)
      SELECT ?, id, rev, version, version_nonce, idx, is_deleted, type, data, updated_at
      FROM elements WHERE board_id = ? AND is_deleted = 0`),
    copyFiles: db.prepare(`
      INSERT INTO files (board_id, id, mime_type, data, size, created_at)
      SELECT ?, id, mime_type, data, size, created_at FROM files WHERE board_id = ?`),
    copyThumbnail: db.prepare(`
      INSERT INTO thumbnails (board_id, mime_type, data, rev, updated_at)
      SELECT ?, mime_type, data, rev, updated_at FROM thumbnails WHERE board_id = ?`),

    share: db.prepare("SELECT * FROM share_links WHERE token = ?"),
    // a link works only while it is active and its board is not in the trash
    liveShare: db.prepare(`
      SELECT s.board_id, s.access FROM share_links s JOIN boards b ON b.id = s.board_id
      WHERE s.token = ? AND ${SHARE_ACTIVE} AND b.trashed_at IS NULL`),
    activeShares: db.prepare(
      `SELECT s.* FROM share_links s WHERE s.board_id = ? AND ${SHARE_ACTIVE} ORDER BY s.created_at DESC, s.rowid DESC`,
    ),
    allShares: db.prepare("SELECT * FROM share_links WHERE board_id = ? ORDER BY created_at DESC, rowid DESC"),
    insertShare: db.prepare("INSERT INTO share_links (token, board_id, access, created_at) VALUES (?, ?, ?, ?)"),
    revokeShare: db.prepare("UPDATE share_links SET revoked_at = ? WHERE token = ? AND revoked_at IS NULL"),

    library: db.prepare("SELECT items, updated_at FROM library WHERE id = 'default'"),
    putLibrary: db.prepare(`
      INSERT INTO library (id, items, updated_at) VALUES ('default', ?, ?)
      ON CONFLICT (id) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at`),
  };

  const toSummary = (row: BoardRow): BoardSummary => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rev: row.rev,
    elementCount: row.element_count,
    trashedAt: row.trashed_at,
    thumbnailRev: row.thumbnail_rev,
    thumbnailUpdatedAt: row.thumbnail_updated_at,
    shareCount: row.share_count,
  });

  const toShare = (row: ShareRow): Share => ({
    token: row.token,
    access: row.access,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    expiresAt: row.expires_at,
    path: `/s/${row.token}`,
  });

  const toFileInfo = (r: { id: string; mime_type: string; size: number; created_at: string }): FileInfo => ({
    id: r.id,
    mimeType: r.mime_type,
    size: r.size,
    createdAt: r.created_at,
  });

  function boardRow(id: string): BoardRow {
    const row = q.board.get(id) as BoardRow | undefined;
    if (!row) throw notFound(`board "${id}" not found`);
    return row;
  }

  const parseRows = (rows: unknown[]) =>
    rows.map((r) => JSON.parse((r as { data: string }).data) as Element);

  function loadElement(boardId: string, id: string): Element | null {
    const row = q.element.get(boardId, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Element) : null;
  }

  function writeElement(boardId: string, el: Element, rev: number, at: string) {
    q.upsertElement.run(
      boardId,
      el.id,
      rev,
      el.version,
      el.versionNonce,
      typeof el.index === "string" ? el.index : null,
      el.isDeleted ? 1 : 0,
      el.type,
      JSON.stringify(el),
      at,
    );
  }

  function storeFile(boardId: string, fileId: string, mimeType: string, bytes: Uint8Array, createdAt = nowIso()) {
    const existed = !!q.fileExists.get(boardId, fileId);
    q.upsertFile.run(boardId, fileId, mimeType, bytes, bytes.byteLength, createdAt);
    return existed;
  }

  /**
   * Create / edit / sync a batch of elements in one transaction.
   * Everything is validated first; nothing is written if any entry is invalid.
   */
  function applyBatchTx(boardId: string, inputs: unknown, visitor = false): BatchResult & { written: Element[] } {
    if (!Array.isArray(inputs)) throw badRequest("elements must be an array");
    inputs.forEach((el, i) => validateIncoming(el, `elements[${i}]`));
    const entries = inputs as Json[];

    return transaction(db, () => {
      const board = boardRow(boardId);
      const work = new Map<string, Element>(); // current state of every element touched
      const changed = new Set<string>();
      const results: BatchResult["results"] = [];
      const stale: Element[] = [];
      const toolTouched: string[] = [];
      const unplacedText = new Set<string>(); // bound text created without x/y
      const createdHere = new Set<string>(); // created by this batch: no version bump needed

      const load = (id: string) => work.get(id) ?? loadElement(boardId, id);
      const put = (el: Element) => {
        work.set(el.id, el);
        changed.add(el.id);
        noteIndex(el.index);
      };

      // new elements go on top of everything (including what this batch adds)
      let dbTop: string | null | undefined;
      let batchTop: string | null = null;
      function noteIndex(idx: unknown) {
        if (isValidIndex(idx) && (batchTop === null || idx > batchTop)) batchTop = idx;
      }
      function nextIndex(): string {
        if (dbTop === undefined) {
          dbTop = null;
          for (const row of q.topIndexes.iterate(boardId) as Iterable<{ idx: string }>) {
            if (isValidIndex(row.idx)) {
              dbTop = row.idx;
              break;
            }
          }
        }
        const base = dbTop === null ? batchTop : batchTop === null || dbTop > batchTop ? dbTop : batchTop;
        const key = generateKeyBetween(base, null);
        batchTop = key;
        return key;
      }

      entries.forEach((input, i) => {
        const where = `elements[${i}]`;
        if (isSyncElement(input)) {
          const incoming = toStoredSyncElement(input);
          const stored = load(incoming.id);
          const status = compareForSync(stored, incoming);
          createdHere.delete(incoming.id);
          if (status === "created" || status === "updated") put(incoming);
          if (status === "stale" && stored) stale.push(stored);
          results.push({ id: incoming.id, status });
          return;
        }

        const id = input.id as string | undefined;
        const stored = id ? load(id) : null;
        if (visitor && stored?.isDeleted) {
          // Editing a deleted element would bring its old content back, so for a
          // visitor it is simply not there. (A full element with a newer
          // version, as the app sends to undo its own delete, is handled above.)
          throw notFound(`no element "${id}" on this board`);
        }
        let el: Element;
        let status: SyncOutcome;
        if (stored && stored.isDeleted && input.isDeleted === true) {
          results.push({ id: stored.id, status: "unchanged" });
          return;
        }
        if (stored && !(stored.isDeleted && input.isDeleted === undefined)) {
          el = applyEdit(stored, input);
          status = "updated";
        } else {
          if (typeof input.type !== "string") {
            throw badRequest(
              stored
                ? `${where}: element "${id}" was deleted; include "type" to create it again`
                : id
                  ? `${where}: no element "${id}" on this board; include "type" to create it`
                  : `${where}.type is required to create an element`,
            );
          }
          el = withDefaults(input);
          if (stored) el.version = stored.version + 1; // re-created over a tombstone
          if (input.index === undefined || input.index === null) el.index = nextIndex();
          if (el.type === "text" && el.containerId && input.x === undefined && input.y === undefined) {
            unplacedText.add(el.id);
          }
          status = "created";
          createdHere.add(el.id);
        }
        if (
          el.type === "text" &&
          !el.isDeleted &&
          (status === "created" || input.text !== undefined) &&
          String(el.text ?? "").trim() === ""
        ) {
          // Excalidraw deletes empty text elements when it loads a board
          throw badRequest(`${where}.text must not be empty`);
        }
        put(el);
        toolTouched.push(el.id);
        results.push({ id: el.id, status });
      });

      // Keep containers and bound text / arrows consistent for tool edits.
      const reported = new Set(results.map((r) => r.id));
      const touchRelated = (id: string, change: (el: Element) => Element | null) => {
        const target = load(id);
        if (!target || target.isDeleted) return null;
        const next = change(target);
        if (!next) return target;
        put(createdHere.has(id) ? next : bump(next));
        if (!reported.has(id)) {
          reported.add(id);
          results.push({ id, status: "updated" });
        }
        return work.get(id)!;
      };
      const addBound = (targetId: unknown, type: "text" | "arrow", id: string) =>
        typeof targetId === "string" && targetId !== id
          ? touchRelated(targetId, (t) => {
              const list = Array.isArray(t.boundElements) ? (t.boundElements as { id: string }[]) : [];
              if (list.some((b) => b.id === id)) return null;
              return { ...t, boundElements: [...list, { type, id }] };
            })
          : null;

      for (const id of toolTouched) {
        const el = work.get(id)!;
        if (el.isDeleted) {
          // deleting a shape also deletes the text inside it
          for (const b of (el.boundElements as { id: string; type: string }[] | null) ?? []) {
            if (b.type === "text") {
              touchRelated(b.id, (t) => (t.containerId === id ? { ...t, isDeleted: true } : null));
            }
          }
          continue;
        }
        if (el.type === "text" && el.containerId) {
          const container = addBound(el.containerId, "text", id);
          if (container && unplacedText.has(id)) {
            const w = Number(el.width) || 0;
            const h = Number(el.height) || 0;
            work.set(id, {
              ...el,
              x: Number(container.x) + (Number(container.width) - w) / 2,
              y: Number(container.y) + (Number(container.height) - h) / 2,
            });
          }
        }
        if (el.type === "arrow" || el.type === "line") {
          for (const key of ["startBinding", "endBinding"]) {
            const b = el[key];
            if (isObject(b)) addBound(b.elementId, "arrow", id);
          }
        }
      }

      let rev = board.rev;
      const written: Element[] = [];
      if (changed.size > 0) {
        rev = board.rev + 1;
        const at = nowIso();
        for (const id of changed) {
          writeElement(boardId, work.get(id)!, rev, at);
          written.push(work.get(id)!);
        }
        q.setRev.run(rev, at, boardId);
      }
      return { rev, results, stale: visitor ? forVisitor(stale) : stale, written };
    });
  }

  /** applyBatchTx, then tells listeners what was written. `origin`: see StoreEvent. */
  function applyBatch(boardId: string, inputs: unknown, visitor = false, origin?: unknown): BatchResult {
    const { written, ...result } = applyBatchTx(boardId, inputs, visitor);
    if (written.length > 0) emit({ type: "elements", boardId, rev: result.rev, elements: written, origin });
    return result;
  }

  return {
    listBoards(trashed = false): BoardSummary[] {
      const rows = (trashed ? q.listTrashed : q.listLive).all() as BoardRow[];
      return rows.map(toSummary);
    },

    getBoardSummary(id: string): BoardSummary {
      return toSummary(boardRow(id));
    },

    getBoard(id: string, includeDeleted = false) {
      const row = boardRow(id);
      return {
        board: toSummary(row),
        appState: JSON.parse(row.app_state) as Json,
        elements: parseRows((includeDeleted ? q.allElements : q.liveElements).all(id)),
        files: (q.listFiles.all(id) as any[]).map(toFileInfo),
      };
    },

    createBoard(body: Json): BoardSummary {
      const name = body.name === undefined ? DEFAULT_BOARD_NAME : checkName(body.name);
      const appState = pickAppState(body.appState);
      let elements = body.elements ?? [];
      if (!Array.isArray(elements)) throw badRequest("elements must be an array");
      const files = body.files ?? {};
      if (!isObject(files)) throw badRequest("files must be an object keyed by file id");
      const decodedFiles = Object.entries(files).map(([key, f]) => {
        const where = `files["${key}"]`;
        if (!isObject(f)) throw badRequest(`${where} must be an object`);
        const id = typeof f.id === "string" ? f.id : key;
        checkFileId(id);
        const { mimeType, bytes } = decodeDataURL(f.dataURL, `${where}.dataURL`);
        const created = typeof f.created === "number" && Number.isFinite(f.created) ? new Date(f.created) : null;
        return {
          id,
          mimeType: checkImageMime(f.mimeType ?? mimeType, `${where}.mimeType`),
          bytes,
          createdAt: created && !isNaN(created.getTime()) ? created.toISOString() : nowIso(),
        };
      });

      // An imported file's array order is its stacking order. If its indices
      // are missing or out of order, number the elements in array order.
      const indices = elements.map((e) => (isObject(e) ? e.index : undefined));
      const ordered = indices.every((k, i) => isValidIndex(k) && (i === 0 || k > (indices[i - 1] as string)));
      if (!ordered && elements.length > 0) {
        const keys = generateNKeysBetween(null, null, elements.length);
        elements = elements.map((e, i) => (isObject(e) ? { ...e, index: keys[i] } : e));
      }

      return transaction(db, () => {
        const id = newBoardId();
        const at = nowIso();
        q.insertBoard.run(id, name, JSON.stringify(appState), at, at);
        for (const f of decodedFiles) storeFile(id, f.id, f.mimeType, f.bytes, f.createdAt);
        if ((elements as unknown[]).length > 0) applyBatchTx(id, elements); // a new board: nobody to tell
        if (Object.keys(appState).length > 0) {
          q.setAppState.run(JSON.stringify(appState), at, id);
        }
        return toSummary(boardRow(id));
      });
    },

    /** Subscribes to committed writes; returns the unsubscribe function. */
    onChange(fn: StoreListener): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    patchBoard(id: string, body: Json, origin?: unknown): BoardSummary {
      const name = body.name === undefined ? undefined : checkName(body.name);
      const patch = pickAppState(body.appState);
      const event: Extract<StoreEvent, { type: "board" }> = { type: "board", boardId: id, rev: 0, origin };
      const summary = transaction(db, () => {
        const row = boardRow(id);
        const at = nowIso();
        if (name !== undefined && name !== row.name) {
          q.setName.run(name, at, id);
          event.name = name;
        }
        const current = JSON.parse(row.app_state) as Json;
        const next = { ...current, ...patch };
        if (JSON.stringify(next) !== JSON.stringify(current)) {
          q.setAppState.run(JSON.stringify(next), at, id);
          event.appState = next;
        }
        return toSummary(boardRow(id));
      });
      event.rev = summary.rev;
      if (event.name !== undefined || event.appState !== undefined) emit(event);
      return summary;
    },

    trashBoard(id: string): BoardSummary {
      const summary = transaction(db, () => {
        const row = boardRow(id);
        if (!row.trashed_at) q.setTrashed.run(nowIso(), id);
        return toSummary(boardRow(id));
      });
      emit({ type: "trashed", boardId: id });
      return summary;
    },

    restoreBoard(id: string): BoardSummary {
      const summary = transaction(db, () => {
        boardRow(id);
        q.setTrashed.run(null, id);
        return toSummary(boardRow(id));
      });
      emit({ type: "restored", boardId: id });
      return summary;
    },

    deleteBoardPermanently(id: string) {
      transaction(db, () => {
        boardRow(id);
        q.deleteBoard.run(id);
      });
      emit({ type: "deleted", boardId: id });
    },

    /**
     * Copies a board (settings, live elements, files, thumbnail) into a new
     * one. The copy keeps the source's rev numbers (and the thumbnail's time),
     * so its thumbnail is exactly as current or as outdated as the source's was.
     */
    duplicateBoard(id: string, body: Json): BoardSummary {
      const given = body.name === undefined ? undefined : checkName(body.name);
      return transaction(db, () => {
        const source = boardRow(id);
        const copyId = newBoardId();
        const at = nowIso();
        q.copyBoard.run(copyId, given ?? copyName(source.name), at, at, id);
        q.copyElements.run(copyId, id);
        q.copyFiles.run(copyId, id);
        q.copyThumbnail.run(copyId, id);
        return toSummary(boardRow(copyId));
      });
    },

    getThumbnail(boardId: string) {
      boardRow(boardId);
      const row = q.thumbnail.get(boardId) as
        | { mime_type: string; data: Uint8Array; rev: number; updated_at: string }
        | undefined;
      if (!row) throw notFound(`board "${boardId}" has no thumbnail`);
      return { mimeType: row.mime_type, data: row.data, rev: row.rev, updatedAt: row.updated_at };
    },

    /** Stores the board's preview image. Does not touch the board's rev or updatedAt. */
    putThumbnail(boardId: string, mimeType: string, bytes: Uint8Array, rev?: number): BoardSummary {
      if (!THUMBNAIL_TYPES.includes(mimeType)) {
        throw badRequest(`Content-Type must be one of ${THUMBNAIL_TYPES.join(", ")}`);
      }
      if (bytes.byteLength === 0) throw badRequest("thumbnail is empty");
      if (bytes.byteLength > MAX_THUMBNAIL_BYTES) {
        throw new ApiError(413, "payload_too_large", "thumbnail must be at most 2 MB");
      }
      return transaction(db, () => {
        const row = boardRow(boardId);
        // a picture cannot show a rev the board has not reached yet
        const shown = rev === undefined ? row.rev : Math.min(rev, row.rev);
        q.upsertThumbnail.run(boardId, mimeType, bytes, shown, nowIso());
        return toSummary(boardRow(boardId));
      });
    },

    deleteThumbnail(boardId: string): BoardSummary {
      return transaction(db, () => {
        boardRow(boardId);
        q.deleteThumbnail.run(boardId);
        return toSummary(boardRow(boardId));
      });
    },

    /** What a share link shows of a board: live elements, and the files those use. */
    getBoardForVisitor(id: string) {
      const row = boardRow(id);
      return {
        board: toSummary(row),
        appState: JSON.parse(row.app_state) as Json,
        elements: parseRows(q.liveElements.all(id)),
        files: (q.filesInUse.all(id) as any[]).map(toFileInfo),
      };
    },

    getElements(id: string, since?: number, visitor = false) {
      const row = boardRow(id);
      if (since === undefined) {
        return {
          rev: row.rev,
          name: row.name,
          elements: parseRows(q.liveElements.all(id)),
          appState: JSON.parse(row.app_state) as Json,
        };
      }
      const changed = parseRows(q.elementsSince.all(id, since));
      const out: { rev: number; name: string; elements: Element[]; appState?: Json } = {
        rev: row.rev,
        name: row.name,
        elements: visitor ? forVisitor(changed) : changed,
      };
      if (row.app_state_rev > since) out.appState = JSON.parse(row.app_state) as Json;
      return out;
    },

    applyBatch,

    deleteElement(boardId: string, elementId: string): BatchResult {
      boardRow(boardId);
      if (!loadElement(boardId, elementId)) {
        throw notFound(`element "${elementId}" not found on board "${boardId}"`);
      }
      return applyBatch(boardId, [{ id: elementId, isDeleted: true }]);
    },

    listFiles(boardId: string): FileInfo[] {
      boardRow(boardId);
      return (q.listFiles.all(boardId) as any[]).map(toFileInfo);
    },

    /** For a visitor only the picture of an image that is on the board now exists. */
    getFile(boardId: string, fileId: string, visitor = false) {
      boardRow(boardId);
      const row = (visitor ? q.fileInUse : q.file).get(boardId, fileId) as
        | { mime_type: string; data: Uint8Array; size: number; created_at: string }
        | undefined;
      if (!row) throw notFound(`file "${fileId}" not found on board "${boardId}"`);
      return { mimeType: row.mime_type, data: row.data };
    },

    putFile(boardId: string, fileId: string, mimeType: string, bytes: Uint8Array) {
      checkFileId(fileId);
      return transaction(db, () => {
        boardRow(boardId);
        const existed = storeFile(boardId, fileId, mimeType, bytes);
        const row = (q.listFiles.all(boardId) as any[]).find((r) => r.id === fileId);
        return { file: toFileInfo(row), created: !existed };
      });
    },

    exportBoard(id: string) {
      const row = boardRow(id);
      const elements = parseRows(q.liveElements.all(id));
      const used = new Set(
        elements.filter((e) => e.type === "image" && typeof e.fileId === "string").map((e) => e.fileId),
      );
      const files: Record<string, { id: string; mimeType: string; dataURL: string; created: number }> = {};
      for (const f of q.filesData.all(id) as { id: string; mime_type: string; data: Uint8Array; created_at: string }[]) {
        if (!used.has(f.id)) continue;
        files[f.id] = {
          id: f.id,
          mimeType: f.mime_type,
          dataURL: `data:${f.mime_type};base64,${Buffer.from(f.data).toString("base64")}`,
          created: Date.parse(f.created_at),
        };
      }
      return { name: row.name, elements, appState: JSON.parse(row.app_state) as Json, files };
    },

    createShare(boardId: string, access: unknown): Share {
      if (access !== "view" && access !== "edit") throw badRequest('access must be "view" or "edit"');
      return transaction(db, () => {
        boardRow(boardId);
        const token = newShareToken();
        q.insertShare.run(token, boardId, access, nowIso());
        return toShare(q.share.get(token) as ShareRow);
      });
    },

    /** Newest first. Revoked and expired links are left out unless `all` is set. */
    listShares(boardId: string, all = false): Share[] {
      boardRow(boardId);
      return ((all ? q.allShares : q.activeShares).all(boardId) as ShareRow[]).map(toShare);
    },

    /** Revoking twice is harmless: the first time stands. */
    revokeShare(token: string): Share {
      let boardId = "";
      const share = transaction(db, () => {
        const row = q.share.get(token) as ShareRow | undefined;
        if (!row) throw notFound("share link not found");
        boardId = row.board_id;
        q.revokeShare.run(nowIso(), token);
        return toShare(q.share.get(token) as ShareRow);
      });
      emit({ type: "share-revoked", boardId, token });
      return share;
    },

    /**
     * Turns a share token into what it may touch. An unknown, revoked or
     * expired link and a link to a board in the trash all fail the same way,
     * so the reply does not tell them apart.
     */
    resolveShare(token: string): Scope {
      const row = q.liveShare.get(token) as { board_id: string; access: ShareAccess } | undefined;
      if (!row) throw notFound(DEAD_LINK_MESSAGE);
      return { boardId: row.board_id, canEdit: row.access === "edit", visitor: true };
    },

    getLibrary() {
      const row = q.library.get() as { items: string; updated_at: string } | undefined;
      return {
        libraryItems: row ? (JSON.parse(row.items) as unknown[]) : [],
        updatedAt: row ? row.updated_at : null,
      };
    },

    putLibrary(items: unknown) {
      if (!Array.isArray(items)) throw badRequest("libraryItems must be an array");
      const at = nowIso();
      q.putLibrary.run(JSON.stringify(items), at);
      return { libraryItems: items, updatedAt: at };
    },
  };
}

export type Store = ReturnType<typeof createStore>;
