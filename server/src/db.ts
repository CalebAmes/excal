import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type DB = DatabaseSync;

/**
 * Schema migrations. The index + 1 is the schema version stored in
 * PRAGMA user_version. Only ever append to this list.
 */
const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE boards (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    app_state     TEXT NOT NULL DEFAULT '{}',
    app_state_rev INTEGER NOT NULL DEFAULT 0,
    rev           INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    trashed_at    TEXT
  );
  CREATE INDEX boards_updated_at ON boards (updated_at);

  CREATE TABLE elements (
    board_id      TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    id            TEXT NOT NULL,
    rev           INTEGER NOT NULL,
    version       INTEGER NOT NULL,
    version_nonce INTEGER NOT NULL,
    idx           TEXT,
    is_deleted    INTEGER NOT NULL DEFAULT 0,
    type          TEXT NOT NULL,
    data          TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (board_id, id)
  ) WITHOUT ROWID;
  CREATE INDEX elements_board_rev ON elements (board_id, rev);

  CREATE TABLE files (
    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    mime_type  TEXT NOT NULL,
    data       BLOB NOT NULL,
    size       INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (board_id, id)
  );

  CREATE TABLE library (
    id         TEXT PRIMARY KEY DEFAULT 'default',
    items      TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
  `,
  // 2: board thumbnails (kept out of the boards table so listing stays fast)
  `
  CREATE TABLE thumbnails (
    board_id   TEXT PRIMARY KEY REFERENCES boards (id) ON DELETE CASCADE,
    mime_type  TEXT NOT NULL,
    data       BLOB NOT NULL,
    rev        INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 3: share links (the token is the credential; it names exactly one board)
  `
  CREATE TABLE share_links (
    token      TEXT PRIMARY KEY,
    board_id   TEXT NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    access     TEXT NOT NULL CHECK (access IN ('view', 'edit')),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    expires_at TEXT
  );
  CREATE INDEX share_links_board ON share_links (board_id);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/**
 * Opens (and creates or upgrades) the database. `upTo` stops the upgrade at
 * an older schema version; it exists for migration tests.
 */
export function openDatabase(file: string, upTo = MIGRATIONS.length): DB {
  if (file !== ":memory:") {
    mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db, upTo);
  return db;
}

function migrate(db: DB, upTo: number) {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const current = row.user_version;
  if (current > MIGRATIONS.length) {
    throw new Error(
      `Database schema version ${current} is newer than this server supports (${MIGRATIONS.length}). Upgrade the server.`,
    );
  }
  for (let v = current; v < Math.min(upTo, MIGRATIONS.length); v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

/** Runs fn inside one write transaction (nested calls join the outer one). */
export function transaction<T>(db: DB, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
