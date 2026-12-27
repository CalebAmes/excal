import clsx from "clsx";
import { useState, useSyncExternalStore } from "react";
import { eyeIcon, share } from "@excalidraw/excalidraw/components/icons";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import { Tooltip } from "@excalidraw/excalidraw/components/Tooltip";
import type { LoadedBoard } from "./api";
import type { BoardSync, SyncState } from "./BoardSync";
import { boardsIcon, cloudCheckIcon, cloudOffIcon } from "./icons";

import "./BoardHeader.scss";

const statusTitle = (state: SyncState) => {
  switch (state.status) {
    case "saving":
      return "Saving…";
    case "offline":
      return "Can't reach the server — your changes are kept here and saved as soon as it's back";
    case "error":
      return `Not saved: ${state.error || "the server refused the change"}`;
    default:
      return "All changes saved";
  }
};

/**
 * Top right of the editor: one quiet control with the boards button, the
 * board's name (click to rename) and a small save indicator, plus the Share
 * button. Only problems (offline, in the trash) get words.
 *
 * Visitors on a share link get a reduced version: the name, and either the
 * save indicator (edit link) or "View only".
 */
export const BoardHeader = ({
  sync,
  access,
  onOpenBoards,
  onShare,
}: {
  sync: BoardSync;
  access: LoadedBoard["access"];
  onOpenBoards: () => void;
  onShare: () => void;
}) => {
  const state = useSyncExternalStore(sync.subscribe, sync.getState);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(state.name);
  const isOwner = access === "owner";
  const hasProblem = state.status === "offline" || state.status === "error";
  // links of a board in the trash are paused
  const isSharedNow = state.shared && !state.trashed;

  const commit = () => {
    setEditing(false);
    sync.rename(draft);
  };

  return (
    <div className="BoardHeader">
      {(state.trashed || hasProblem) && (
        <div className="BoardHeader__notices">
          {hasProblem && (
            <div
              className="BoardHeader__notice BoardHeader__notice--danger"
              role="status"
            >
              {state.status === "offline"
                ? "Offline — changes will be saved when the server is back"
                : state.error || "Not saved"}
            </div>
          )}
          {state.trashed && (
            <div className="BoardHeader__notice">
              This board is in the trash
              <button type="button" onClick={() => sync.restoreFromTrash()}>
                Restore
              </button>
            </div>
          )}
        </div>
      )}
      <div
        className={clsx("BoardHeader__island", {
          "BoardHeader__island--visitor": !isOwner,
        })}
      >
        {isOwner && (
          <Tooltip label="Boards">
            <button
              type="button"
              className="BoardHeader__boards"
              aria-label="Boards"
              onClick={onOpenBoards}
            >
              {boardsIcon}
            </button>
          </Tooltip>
        )}
        {!isOwner ? (
          <Tooltip label="Shared board">
            <span className="BoardHeader__name BoardHeader__name--static">
              {share}
              <span>{state.name}</span>
            </span>
          </Tooltip>
        ) : editing ? (
          <input
            className="BoardHeader__input"
            // as wide as the name, so the control doesn't jump
            style={{
              width: `${Math.min(Math.max(draft.length, 4), 28) + 2}ch`,
            }}
            value={draft}
            maxLength={200}
            autoFocus
            aria-label="Board name"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              // keep Excalidraw's keyboard shortcuts out of the text box
              event.stopPropagation();
              if (event.key === "Enter") {
                commit();
              } else if (event.key === "Escape") {
                setEditing(false);
              }
            }}
          />
        ) : (
          <Tooltip label="Rename">
            <button
              type="button"
              className="BoardHeader__name"
              onClick={() => {
                setDraft(state.name);
                setEditing(true);
              }}
            >
              {state.name}
            </button>
          </Tooltip>
        )}
        {access === "view" ? (
          <span className="BoardHeader__viewonly" data-testid="board-view-only">
            {eyeIcon} View only
          </span>
        ) : (
          <Tooltip label={statusTitle(state)} long={hasProblem}>
            <span
              className={clsx(
                "BoardHeader__status",
                `BoardHeader__status--${state.status}`,
              )}
              data-testid="board-save-status"
              data-status={state.status}
              role="img"
              aria-label={statusTitle(state)}
            >
              {state.status === "saving" ? (
                <Spinner size="0.875rem" />
              ) : hasProblem ? (
                cloudOffIcon
              ) : (
                cloudCheckIcon
              )}
            </span>
          </Tooltip>
        )}
      </div>
      {isOwner && (
        <div className="BoardHeader__share-slot">
          <Tooltip
            label={
              isSharedNow
                ? "Shared — people with a link can open this board"
                : "Share this board"
            }
            long={isSharedNow}
          >
            <button
              type="button"
              className={clsx("BoardHeader__share", {
                "BoardHeader__share--active": isSharedNow,
              })}
              aria-label="Share"
              data-shared={isSharedNow}
              onClick={onShare}
            >
              {share}
              <span className="BoardHeader__share-label">
                {isSharedNow ? "Shared" : "Share"}
              </span>
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
};
