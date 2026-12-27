import { restore } from "@excalidraw/excalidraw/data/restore";
import type { ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import type { RemoteBoard } from "./api";
import { loadPrefs, loadView, setLastBoardId } from "./localPrefs";

/** Loads a board from the server and turns it into Excalidraw initial data. */
export const loadBoardScene = async (remote: RemoteBoard) => {
  const data = await remote.load();
  if (remote.source.kind === "board" && !data.board.trashedAt) {
    // where "/" takes you next time (share links don't count)
    setLastBoardId(remote.source.boardId);
  }
  const view = loadView(remote.localKey);
  const restored = restore(
    {
      elements: data.elements,
      appState: {
        ...loadPrefs(),
        ...data.appState,
        ...(view || {}),
        name: data.board.name,
      } as any,
    },
    null,
    null,
    { repairBindings: true },
  );
  const scene: ExcalidrawInitialDataState = {
    elements: restored.elements,
    appState: restored.appState,
    // first visit from this browser: show the drawing; otherwise keep the
    // view where it was left
    scrollToContent: !view,
  };
  return { data, scene };
};
