import { useCallback, useEffect, useRef, useState } from "react";
import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import {
  copyIcon,
  eyeIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { Tooltip } from "@excalidraw/excalidraw/components/Tooltip";
import { useCopyStatus } from "@excalidraw/excalidraw/hooks/useCopiedIndicator";
import { api, describeError } from "./api";
import type { Share, ShareAccess } from "./api";
import { useKeepFocusInDialog } from "./dialogFocus";
import { pencilIcon } from "./icons";

import "./ShareLinksDialog.scss";

/** the app is open at an address other computers can't use */
const isLocalAddress = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(
  window.location.hostname,
);

const ACCESS_LABEL: Record<ShareAccess, string> = {
  view: "Can view",
  edit: "Can edit",
};

const ShareRow = ({
  share,
  onRevoke,
}: {
  share: Share;
  onRevoke: () => void;
}) => {
  const url = `${window.location.origin}${share.path}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const { onCopy, copyStatus } = useCopyStatus();
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const revokeRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  // keep the keyboard in the row while its buttons swap
  useEffect(() => {
    if (confirming) {
      cancelRef.current?.focus();
    } else if (wasConfirming.current) {
      revokeRef.current?.focus();
    }
    wasConfirming.current = confirming;
  }, [confirming]);

  return (
    <li className="ShareLinks__row" data-access={share.access}>
      <span
        className={`ShareLinks__access ShareLinks__access--${share.access}`}
      >
        {share.access === "view" ? eyeIcon : pencilIcon}
        {ACCESS_LABEL[share.access]}
        <span className="ShareLinks__made">
          made{" "}
          {new Date(share.createdAt).toLocaleString(undefined, {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      </span>
      {confirming ? (
        <div className="ShareLinks__confirm">
          <span>
            Turn this link off for good? People using it lose access. You can
            make a new link any time.
          </span>
          <FilledButton color="danger" label="Turn off" onClick={onRevoke} />
          <FilledButton
            ref={cancelRef}
            variant="outlined"
            color="muted"
            label="Cancel"
            onClick={() => setConfirming(false)}
          />
        </div>
      ) : (
        <>
          {/* click anywhere on the address to select all of it */}
          <div
            className="ShareLinks__url"
            onClick={() => inputRef.current?.select()}
          >
            <TextField ref={inputRef} readonly fullWidth value={url} />
          </div>
          <FilledButton
            label="Copy link"
            icon={copyIcon}
            status={copyStatus}
            onClick={async () => {
              try {
                await copyTextToSystemClipboard(url);
                onCopy();
              } catch {
                // clipboard not available: leave the link selected to copy by hand
              }
              inputRef.current?.select();
            }}
          />
          <Tooltip label="Turn off this link">
            <button
              ref={revokeRef}
              type="button"
              className="ShareLinks__revoke"
              aria-label="Turn off this link"
              onClick={() => setConfirming(true)}
            >
              {TrashIcon}
            </button>
          </Tooltip>
        </>
      )}
    </li>
  );
};

/**
 * Make, copy and turn off the links that let other people open this board
 * without the server password.
 */
export const ShareLinksDialog = ({
  boardId,
  trashed,
  onClose,
  onChange,
}: {
  boardId: string;
  /** the board is in the trash: its links are paused */
  trashed?: boolean;
  onClose: () => void;
  /** called with the number of working links whenever it changes */
  onChange: (count: number) => void;
}) => {
  const [shares, setShares] = useState<Share[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Focus starts on the dialog itself, not on a button: Enter right after
  // opening must not create a link. (Excalidraw's Dialog would focus its
  // second control. A callback ref because the content mounts a render later,
  // through a portal.)
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const focusBodyOnce = useCallback((node: HTMLDivElement | null) => {
    if (node && !bodyRef.current) {
      node.focus();
    }
    bodyRef.current = node || bodyRef.current;
  }, []);
  useKeepFocusInDialog(bodyRef, onClose);

  const refresh = useCallback(async () => {
    try {
      const { shares } = await api.listShares(boardId);
      setShares(shares);
      setError(null);
      onChangeRef.current(shares.length);
    } catch (error) {
      setError(describeError(error));
    }
  }, [boardId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const run = async (task: () => Promise<unknown>) => {
    try {
      await task();
      await refresh();
    } catch (error) {
      setError(describeError(error));
    }
  };

  return (
    <Dialog
      size="small"
      onCloseRequest={onClose}
      title="Share this board"
      className="ShareLinksDialog"
      autofocus={false}
    >
      <div className="ShareLinks" tabIndex={-1} ref={focusBodyOnce}>
        <p className="ShareLinks__intro">
          Anyone with a link can open this board without a password. They only
          see this board, never your others. A <b>view link</b> lets people
          look, zoom and export; an <b>edit link</b> also lets them change and
          delete everything on it.
        </p>
        {isLocalAddress && (
          <div className="ShareLinks__note" role="note">
            You have the app open at <b>{window.location.host}</b>, an address
            that only works on this computer — and so would links copied now. To
            share with other people, open the app by the address they can reach,
            then copy the links there.
          </div>
        )}
        <div className="ShareLinks__new">
          <FilledButton
            variant="outlined"
            label="New view link"
            icon={eyeIcon}
            onClick={() => run(() => api.createShare(boardId, "view"))}
          />
          <FilledButton
            variant="outlined"
            label="New edit link"
            icon={pencilIcon}
            onClick={() => run(() => api.createShare(boardId, "edit"))}
          />
        </div>

        {trashed && (
          <div className="ShareLinks__note" role="note">
            This board is in the trash, so its links don't work right now. They
            work again once the board is restored.
          </div>
        )}

        {error && (
          <div className="ShareLinks__error" role="alert">
            {error}
          </div>
        )}

        {shares === null ? (
          !error && <p className="ShareLinks__hint">Loading…</p>
        ) : shares.length === 0 ? (
          <p className="ShareLinks__hint">
            No links yet — only you can open this board.
          </p>
        ) : (
          <ul className="ShareLinks__list">
            {shares.map((share) => (
              <ShareRow
                key={share.token}
                share={share}
                onRevoke={() => run(() => api.revokeShare(share.token))}
              />
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};
