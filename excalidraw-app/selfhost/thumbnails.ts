/**
 * Small preview pictures of boards, shown in the boards dialog. They are
 * rendered in the browser (only it can draw Excalidraw scenes) and stored on
 * the server next to the board.
 */
import { exportToCanvas } from "@excalidraw/excalidraw";
import { getDataURL } from "@excalidraw/excalidraw/data/blob";
import { restore } from "@excalidraw/excalidraw/data/restore";
import { isInitializedImageElement } from "@excalidraw/excalidraw/element/typeChecks";
import type {
  ExcalidrawElement,
  FileId,
} from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  DataURL,
} from "@excalidraw/excalidraw/types";
import { api, remoteBoard } from "./api";
import type { BoardSummary, RemoteBoard } from "./api";

/** don't download more than this many images just to draw a preview */
const MAX_IMAGES_FOR_PREVIEW = 12;

/** one picture = two cells side by side: light theme | dark theme */
const CELL_WIDTH = 480;
const CELL_HEIGHT = 300;

const renderCell = async (
  target: CanvasRenderingContext2D,
  offsetX: number,
  dark: boolean,
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
) => {
  const canvas = await exportToCanvas({
    elements,
    appState: {
      ...appState,
      exportBackground: true,
      exportWithDarkMode: dark,
      exportEmbedScene: false,
    },
    files,
    maxWidthOrHeight: CELL_WIDTH,
    exportPadding: 24,
  });
  // fill the cell with the scene's own background (top-left pixel), then
  // centre the drawing in it
  const [r, g, b] = canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data;
  target.fillStyle = `rgb(${r}, ${g}, ${b})`;
  target.fillRect(offsetX, 0, CELL_WIDTH, CELL_HEIGHT);
  const scale = Math.min(
    CELL_WIDTH / canvas.width,
    CELL_HEIGHT / canvas.height,
  );
  const width = canvas.width * scale;
  const height = canvas.height * scale;
  target.drawImage(
    canvas,
    offsetX + (CELL_WIDTH - width) / 2,
    (CELL_HEIGHT - height) / 2,
    width,
    height,
  );
};

/**
 * Draws the preview: the scene as it looks in the light theme and, next to
 * it, in the dark theme (Excalidraw's dark rendering keeps photos natural,
 * which a CSS filter over a light picture could not).
 */
export const renderThumbnail = async (
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
) => {
  const live = elements.filter((element) => !element.isDeleted);
  const sprite = document.createElement("canvas");
  sprite.width = CELL_WIDTH * 2;
  sprite.height = CELL_HEIGHT;
  const context = sprite.getContext("2d")!;
  await renderCell(context, 0, false, live, appState, files);
  await renderCell(context, CELL_WIDTH, true, live, appState, files);
  return new Promise<Blob>((resolve, reject) =>
    sprite.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("couldn't draw preview")),
      "image/webp",
      0.8,
    ),
  );
};

/** Renders and stores the preview of the given scene. */
export const saveThumbnail = async (
  remote: RemoteBoard,
  rev: number,
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
) => {
  if (!elements.some((element) => !element.isDeleted)) {
    await remote.deleteThumbnail();
    return;
  }
  await remote.putThumbnail(
    rev,
    await renderThumbnail(elements, appState, files),
  );
};

/**
 * For a board that isn't open (e.g. one only ever edited through the API):
 * load it, draw it, store the preview.
 */
export const refreshThumbnail = async (
  board: BoardSummary,
): Promise<BoardSummary> => {
  const remote = remoteBoard({ kind: "board", boardId: board.id });
  const data = await api.getBoard(board.id);
  const { elements, appState } = restore(
    { elements: data.elements, appState: data.appState as any },
    null,
    null,
  );
  const fileIds = [
    ...new Set(
      elements
        .filter((element) => isInitializedImageElement(element))
        .map((element) => (element as { fileId: FileId }).fileId),
    ),
  ].slice(0, MAX_IMAGES_FOR_PREVIEW);
  const files: Record<string, BinaryFileData> = {};
  await Promise.all(
    fileIds.map(async (id) => {
      try {
        const response = await fetch(remote.fileUrl(id), {
          credentials: "same-origin",
        });
        if (response.ok) {
          const blob = await response.blob();
          files[id] = {
            id,
            mimeType: blob.type as BinaryFileData["mimeType"],
            dataURL: (await getDataURL(blob)) as DataURL,
            created: Date.now(),
          };
        }
      } catch {
        // preview without that image
      }
    }),
  );
  await saveThumbnail(remote, data.board.rev, elements, appState, files);
  return (await api.getBoard(board.id)).board;
};

/** true if the stored picture is in the current two-cell format */
export const hasCurrentFormat = (url: string) =>
  new Promise<boolean>((resolve) => {
    const image = new Image();
    image.onload = () =>
      resolve(
        Math.abs(
          image.naturalWidth / image.naturalHeight -
            (CELL_WIDTH * 2) / CELL_HEIGHT,
        ) < 0.01,
      );
    image.onerror = () => resolve(false);
    image.src = url;
  });

export const needsThumbnail = (board: BoardSummary) =>
  board.elementCount > 0 &&
  (board.thumbnailRev === null || board.thumbnailRev < board.rev);
