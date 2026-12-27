/**
 * One-time import of the drawing that upstream Excalidraw kept in this
 * browser's storage (before self-hosting) into a server board.
 * The browser copy is never deleted.
 */
import { clearAppStateForDatabase } from "@excalidraw/excalidraw/appState";
import { isInitializedImageElement } from "@excalidraw/excalidraw/element/typeChecks";
import type {
  ExcalidrawElement,
  FileId,
} from "@excalidraw/excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import { LocalData } from "../data/LocalData";
import { importFromLocalStorage } from "../data/localStorage";
import { api, remoteBoard } from "./api";

const FLAG = "excalidraw-selfhost-local-drawing";

export const getLocalDrawing = () => {
  try {
    if (localStorage.getItem(FLAG)) {
      return null;
    }
  } catch {
    return null;
  }
  const { elements, appState } = importFromLocalStorage();
  const live = elements.filter((element) => !element.isDeleted);
  if (!live.length) {
    return null;
  }
  return { elements: live, appState };
};

export const dismissLocalDrawing = () => {
  localStorage.setItem(FLAG, "dismissed");
};

export const importLocalDrawing = async () => {
  const drawing = getLocalDrawing();
  if (!drawing) {
    return null;
  }
  const fileIds = [
    ...new Set(
      drawing.elements
        .filter(isInitializedImageElement)
        .map((element) => element.fileId as FileId),
    ),
  ];
  const { loadedFiles } = fileIds.length
    ? await LocalData.fileStorage.getFiles(fileIds)
    : { loadedFiles: [] };
  const board = await createBoardWithFiles({
    name: "Drawing from this browser",
    elements: drawing.elements,
    appState: clearAppStateForDatabase(drawing.appState || {}),
    files: loadedFiles,
  });
  localStorage.setItem(FLAG, "imported");
  return board;
};

/**
 * Creates a board, then uploads its images one by one (a single request with
 * every image inlined could exceed the server's size limit).
 */
export const createBoardWithFiles = async (opts: {
  name: string;
  elements: readonly ExcalidrawElement[];
  appState: Record<string, unknown>;
  files: readonly BinaryFileData[];
}) => {
  const { board } = await api.createBoard({
    name: opts.name,
    elements: opts.elements,
    appState: opts.appState,
  });
  const remote = remoteBoard({ kind: "board", boardId: board.id });
  const usedFileIds = new Set(
    opts.elements
      .filter(
        (element) => isInitializedImageElement(element) && !element.isDeleted,
      )
      .map((element) => (element as { fileId: string }).fileId),
  );
  for (const file of opts.files) {
    if (usedFileIds.has(file.id)) {
      await remote.putFile(file.id, {
        mimeType: file.mimeType,
        dataURL: file.dataURL,
      });
    }
  }
  return board;
};
