import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearAppStateForDatabase } from "@excalidraw/excalidraw/appState";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import {
  downloadIcon,
  DuplicateIcon,
  PlusIcon,
  searchIcon,
  share,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { Tooltip } from "@excalidraw/excalidraw/components/Tooltip";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { api, describeError } from "./api";
import type { BoardSummary } from "./api";
import type { BoardSync } from "./BoardSync";
import { boardPath } from "./config";
import { useKeepFocusInDialog } from "./dialogFocus";
import { boardsIcon, importIcon, pencilIcon, restoreIcon } from "./icons";
import {
  createBoardWithFiles,
  dismissLocalDrawing,
  getLocalDrawing,
  importLocalDrawing,
} from "./importLocal";
import { createAndOpenBoard } from "./Landing";
import {
  hasCurrentFormat,
  needsThumbnail,
  refreshThumbnail,
} from "./thumbnails";

import "./BoardsDialog.scss";

/** previews to (re)draw per opening of the dialog, for boards that lack one */
const MAX_THUMBNAIL_REFRESHES = 12;

const relativeTime = (iso: string) => {
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) {
    return "just now";
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }
  return new Date(iso).toLocaleDateString();
};

const IconButton = ({
  label,
  icon,
  onClick,
  danger,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) => (
  <Tooltip label={label}>
    <button
      type="button"
      className={clsx("BoardCard__action", {
        "BoardCard__action--danger": danger,
      })}
      aria-label={label}
      onClick={onClick}
    >
      {icon}
    </button>
  </Tooltip>
);

const BoardCard = ({
  board,
  isCurrent,
  isTrash,
  onRename,
  onDuplicate,
  onTrash,
  onRestore,
  onDeleteForever,
  onStalePreview,
}: {
  board: BoardSummary;
  isCurrent: boolean;
  isTrash: boolean;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onDeleteForever: () => void;
  /** the stored preview is in an old format and should be redrawn */
  onStalePreview: () => void;
}) => {
  const previewUrl =
    board.thumbnailRev !== null && board.elementCount > 0
      ? api.thumbnailUrl(board)
      : null;
  const [previewOk, setPreviewOk] = useState(false);
  const onStalePreviewRef = useRef(onStalePreview);
  onStalePreviewRef.current = onStalePreview;
  useEffect(() => {
    let cancelled = false;
    setPreviewOk(false);
    if (previewUrl) {
      hasCurrentFormat(previewUrl).then((ok) => {
        if (cancelled) {
          return;
        }
        setPreviewOk(ok);
        if (!ok) {
          onStalePreviewRef.current();
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [previewUrl]);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(board.name);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const commitRename = () => {
    setRenaming(false);
    const name = draft.trim();
    if (name && name !== board.name) {
      onRename(name);
    }
  };

  const preview = (
    <div className="BoardCard__preview">
      {previewUrl && previewOk ? (
        <span
          className="BoardCard__image"
          style={{ backgroundImage: `url("${previewUrl}")` }}
        />
      ) : previewUrl ? null /* loading, or being redrawn */ : (
        <span className="BoardCard__empty">
          {board.elementCount > 0 ? boardsIcon : "Empty"}
        </span>
      )}
      {isCurrent && <span className="BoardCard__badge">Open now</span>}
      {!!board.shareCount && !isTrash && (
        <span
          className="BoardCard__shared"
          title="Shared — people with a link can open this board"
        >
          {share} Shared
        </span>
      )}
    </div>
  );

  const meta = (
    <span className="BoardCard__meta">
      {isTrash && board.trashedAt
        ? `Trashed ${relativeTime(board.trashedAt)}`
        : `Edited ${relativeTime(board.updatedAt)}`}
    </span>
  );

  return (
    <li
      className={clsx("BoardCard", { "BoardCard--current": isCurrent })}
      data-board-id={board.id}
    >
      {isTrash ? (
        <div className="BoardCard__link">{preview}</div>
      ) : (
        <a
          className="BoardCard__link"
          href={boardPath(board.id)}
          title={`Open "${board.name}"`}
          tabIndex={-1}
        >
          {preview}
        </a>
      )}
      <div className="BoardCard__footer">
        {confirmingDelete ? (
          <div className="BoardCard__confirm">
            <span>Delete for good?</span>
            <button
              type="button"
              className="BoardCard__confirm-yes"
              onClick={onDeleteForever}
            >
              Delete
            </button>
            <button type="button" onClick={() => setConfirmingDelete(false)}>
              Cancel
            </button>
          </div>
        ) : renaming ? (
          <input
            className="BoardCard__rename"
            value={draft}
            maxLength={200}
            autoFocus
            aria-label="Board name"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                commitRename();
              } else if (event.key === "Escape") {
                setRenaming(false);
              }
            }}
          />
        ) : (
          <>
            {isTrash ? (
              <span className="BoardCard__name">{board.name}</span>
            ) : (
              <a
                className="BoardCard__name"
                href={boardPath(board.id)}
                title={board.name}
              >
                {board.name}
              </a>
            )}
            {meta}
          </>
        )}
      </div>
      {!confirmingDelete && (
        <div className="BoardCard__actions">
          {isTrash ? (
            <>
              <IconButton
                label="Restore"
                icon={restoreIcon}
                onClick={onRestore}
              />
              <IconButton
                label="Delete forever"
                icon={TrashIcon}
                danger
                onClick={() => setConfirmingDelete(true)}
              />
            </>
          ) : (
            <>
              <IconButton
                label="Rename"
                icon={pencilIcon}
                onClick={() => {
                  setDraft(board.name);
                  setRenaming(true);
                }}
              />
              <IconButton
                label="Duplicate"
                icon={DuplicateIcon}
                onClick={onDuplicate}
              />
              <Tooltip label="Download">
                <a
                  className="BoardCard__action"
                  aria-label="Download as .excalidraw file"
                  href={`/api/boards/${encodeURIComponent(board.id)}/export`}
                  download
                >
                  {downloadIcon}
                </a>
              </Tooltip>
              <IconButton
                label="Move to trash"
                icon={TrashIcon}
                danger
                onClick={onTrash}
              />
            </>
          )}
        </div>
      )}
    </li>
  );
};

/**
 * The board picker: every board with a preview; create, open, rename,
 * duplicate, download, trash and restore.
 */
export const BoardsDialog = ({
  currentBoardId,
  boardSync,
  onClose,
}: {
  currentBoardId: string | null;
  boardSync: BoardSync | null;
  onClose: () => void;
}) => {
  const [showTrash, setShowTrash] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[] | null>(null);
  const [trash, setTrash] = useState<BoardSummary[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [localDrawing, setLocalDrawing] = useState(() => getLocalDrawing());
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Start typing to search. (Excalidraw's Dialog would focus the second
  // control, which here is "Import file". A callback ref because the dialog's
  // content mounts a render later than this component, through a portal.)
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const focusSearchOnce = useCallback((input: HTMLInputElement | null) => {
    if (input && !searchInputRef.current) {
      input.focus();
    }
    searchInputRef.current = input || searchInputRef.current;
  }, []);

  // buttons and inputs in the cards come and go (rename, trash, …)
  useKeepFocusInDialog(searchInputRef, onClose);

  const refresh = useCallback(async () => {
    try {
      const [active, trashed] = await Promise.all([
        api.listBoards(),
        api.listBoards({ trashed: true }),
      ]);
      setBoards(active.boards);
      setTrash(trashed.boards);
      setError(null);
      return active.boards;
    } catch (error: any) {
      setError(`Couldn't load your boards. ${describeError(error)}`);
      return null;
    }
  }, []);

  // Previews are drawn by browsers. Redraw, one at a time, the ones that are
  // missing, out of date or in an old format (a few per opening of the
  // dialog, so a big collection catches up over time).
  const previewQueue = useRef({
    queued: new Set<string>(),
    chain: Promise.resolve(),
    closed: false,
  });
  useEffect(() => {
    const queue = previewQueue.current;
    queue.closed = false;
    return () => {
      queue.closed = true;
    };
  }, []);
  const redrawPreview = useCallback(
    (board: BoardSummary) => {
      const queue = previewQueue.current;
      if (
        board.id === currentBoardId ||
        queue.queued.has(board.id) ||
        queue.queued.size >= MAX_THUMBNAIL_REFRESHES
      ) {
        return;
      }
      queue.queued.add(board.id);
      queue.chain = queue.chain.then(async () => {
        if (queue.closed) {
          return;
        }
        try {
          const updated = await refreshThumbnail(board);
          const replace = (boards: BoardSummary[] | null) =>
            boards?.map((b) => (b.id === updated.id ? updated : b)) ?? null;
          setBoards(replace);
          setTrash((trash) => replace(trash) || []);
        } catch (error) {
          console.warn("couldn't draw board preview", error);
        }
      });
    },
    [currentBoardId],
  );

  // load the list; the open board's preview is redrawn from what's on screen
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (boardSync) {
        // what's on screen should be what the list says
        await boardSync.flush().catch(() => {});
        boardSync.saveThumbnailNow().then(() => {
          if (!cancelled) {
            refresh();
          }
        });
      }
      await refresh();
    })();
    return () => {
      cancelled = true;
    };
  }, [boardSync, refresh]);

  useEffect(() => {
    for (const board of (showTrash ? trash : boards) || []) {
      if (needsThumbnail(board)) {
        redrawPreview(board);
      }
    }
  }, [boards, trash, showTrash, redrawPreview]);

  const run = async (task: () => Promise<unknown>) => {
    try {
      await task();
    } catch (error: any) {
      setError(describeError(error));
    }
  };

  const importFile = (file: File) =>
    run(async () => {
      let scene;
      try {
        // Excalidraw's own loader: upgrades old file formats too
        scene = await loadFromBlob(file, null, null);
      } catch {
        throw new Error(`${file.name} is not an Excalidraw file`);
      }
      const board = await createBoardWithFiles({
        name: file.name.replace(/\.(excalidraw|json)$/i, "") || "Imported",
        elements: scene.elements,
        appState: clearAppStateForDatabase(scene.appState),
        files: Object.values(scene.files || {}),
      });
      window.location.href = boardPath(board.id);
    });

  const visible = useMemo(() => {
    let list = (showTrash ? trash : boards) || [];
    if (!showTrash) {
      // the board you're on first, then most recently changed
      list = [
        ...list.filter((board) => board.id === currentBoardId),
        ...list.filter((board) => board.id !== currentBoardId),
      ];
    }
    const needle = query.trim().toLowerCase();
    return needle
      ? list.filter((board) => board.name.toLowerCase().includes(needle))
      : list;
  }, [showTrash, trash, boards, query, currentBoardId]);

  return (
    <Dialog
      size="wide"
      onCloseRequest={onClose}
      title={showTrash ? "Trash" : "Boards"}
      className="BoardsDialog"
      autofocus={false}
    >
      <div className="BoardsDialog__toolbar">
        <TextField
          ref={focusSearchOnce}
          value={query}
          onChange={setQuery}
          placeholder="Search boards…"
          icon={searchIcon}
          className="BoardsDialog__search"
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              query.trim() &&
              visible.length &&
              !showTrash
            ) {
              window.location.href = boardPath(visible[0].id);
            }
          }}
        />
        {!showTrash && (
          <>
            <FilledButton
              variant="outlined"
              color="primary"
              label="Import file"
              icon={importIcon}
              onClick={() => fileInputRef.current?.click()}
            />
            <FilledButton
              label="New board"
              icon={PlusIcon}
              onClick={() => run(createAndOpenBoard)}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".excalidraw,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  importFile(file);
                }
              }}
            />
          </>
        )}
      </div>

      {localDrawing && !showTrash && (
        <div className="BoardsDialog__banner">
          <span>
            This browser still has a drawing from before it was connected to
            your server ({localDrawing.elements.length} shape
            {localDrawing.elements.length === 1 ? "" : "s"}). Import it as a
            board?
          </span>
          <FilledButton
            label="Import"
            onClick={() =>
              run(async () => {
                const board = await importLocalDrawing();
                setLocalDrawing(null);
                if (board) {
                  window.location.href = boardPath(board.id);
                }
              })
            }
          />
          <FilledButton
            variant="outlined"
            color="muted"
            label="Not now"
            onClick={() => {
              dismissLocalDrawing();
              setLocalDrawing(null);
            }}
          />
        </div>
      )}

      {error && (
        <div className="BoardsDialog__error" role="alert">
          <span>{error}</span>
          {boards === null && (
            <FilledButton
              variant="outlined"
              color="danger"
              label="Try again"
              onClick={() => {
                refresh();
              }}
            />
          )}
        </div>
      )}

      <div className="BoardsDialog__body">
        {boards === null ? (
          error ? null : (
            <p className="BoardsDialog__hint">Loading…</p>
          )
        ) : visible.length === 0 ? (
          <p className="BoardsDialog__hint">
            {query.trim()
              ? `No boards match "${query.trim()}".`
              : showTrash
              ? "The trash is empty."
              : "No boards yet."}
          </p>
        ) : (
          <ul className="BoardsDialog__grid">
            {visible.map((board) => (
              <BoardCard
                key={board.id}
                board={board}
                isCurrent={board.id === currentBoardId}
                isTrash={showTrash}
                onRename={(name) =>
                  run(async () => {
                    if (board.id === currentBoardId && boardSync) {
                      await boardSync.rename(name);
                    } else {
                      await api.updateBoard(board.id, { name });
                    }
                    await refresh();
                  })
                }
                onDuplicate={() =>
                  run(async () => {
                    await api.duplicateBoard(board.id);
                    await refresh();
                  })
                }
                onTrash={() =>
                  run(async () => {
                    await api.deleteBoard(board.id);
                    if (board.id === currentBoardId) {
                      // go to whichever board is next in line
                      window.location.href = "/";
                      return;
                    }
                    await refresh();
                  })
                }
                onRestore={() =>
                  run(async () => {
                    await api.restoreBoard(board.id);
                    await refresh();
                  })
                }
                onStalePreview={() => redrawPreview(board)}
                onDeleteForever={() =>
                  run(async () => {
                    await api.deleteBoard(board.id, { permanent: true });
                    await refresh();
                  })
                }
              />
            ))}
          </ul>
        )}
      </div>

      <div className="BoardsDialog__footer">
        <span>
          {showTrash
            ? "Boards in the trash stay here until you delete them for good."
            : boards
            ? `${boards.length} board${boards.length === 1 ? "" : "s"}`
            : ""}
        </span>
        <button
          type="button"
          className="BoardsDialog__trash-toggle"
          onClick={() => {
            setShowTrash(!showTrash);
            setQuery("");
          }}
        >
          {showTrash ? (
            "← Back to boards"
          ) : (
            <>
              {TrashIcon} Trash{trash.length ? ` (${trash.length})` : ""}
            </>
          )}
        </button>
      </div>
    </Dialog>
  );
};
