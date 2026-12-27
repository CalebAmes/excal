import { useEffect, useState } from "react";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import { api, describeError } from "./api";
import { boardPath } from "./config";
import { getLastBoardId } from "./localPrefs";

import "./Landing.scss";

export const DEFAULT_BOARD_NAME = "Untitled";

export const createAndOpenBoard = async () => {
  const { board } = await api.createBoard({ name: DEFAULT_BOARD_NAME });
  window.location.href = boardPath(board.id);
};

/**
 * Where "/" takes you: the board this browser had open last, else the most
 * recently changed board, else a brand-new one.
 */
const resolveLandingBoard = async (forceNew: boolean) => {
  if (!forceNew) {
    const { boards } = await api.listBoards();
    const last = getLastBoardId();
    if (last && boards.some((board) => board.id === last)) {
      return last;
    }
    if (boards.length) {
      return boards[0].id;
    }
  }
  return (await api.createBoard({ name: DEFAULT_BOARD_NAME })).board.id;
};

// one request per page load, even if React mounts the component twice
let pending: Promise<string> | null = null;

/** "/" and "/new": decide which board to show, then go there. */
export const Landing = ({ forceNew = false }: { forceNew?: boolean }) => {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (error) {
      return;
    }
    pending =
      pending ||
      resolveLandingBoard(forceNew).then((boardId) => {
        window.location.replace(boardPath(boardId));
        return boardId;
      });
    pending.catch((error) => {
      pending = null;
      setError(describeError(error));
    });
  }, [error, forceNew]);

  return (
    <FullPageMessage>
      {error ? (
        <>
          <h1>Couldn't open your boards</h1>
          <p>{error}</p>
          <button onClick={() => setError(null)}>Try again</button>
        </>
      ) : (
        <>
          <img className="selfhost-full-page__mark" src="/favicon.svg" alt="" />
          <Spinner size="1.25rem" />
        </>
      )}
    </FullPageMessage>
  );
};

export const FullPageMessage = ({
  children,
}: {
  children: React.ReactNode;
}) => <div className="selfhost-full-page">{children}</div>;
