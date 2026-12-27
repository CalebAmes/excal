/**
 * Per-browser preferences that should NOT live on the server:
 * - tool preferences (stroke colour, font, …) shared by all boards
 * - where you were looking on each board (scroll + zoom)
 */
import { clearAppStateForLocalStorage } from "@excalidraw/excalidraw/appState";
import type { AppState } from "@excalidraw/excalidraw/types";

const PREFS_KEY = "excalidraw-selfhost-prefs";
const VIEW_KEY_PREFIX = "excalidraw-selfhost-view:";

/** board-level settings kept on the server, never in browser prefs */
const BOARD_KEYS = new Set([
  "viewBackgroundColor",
  "gridSize",
  "gridStep",
  "gridModeEnabled",
  "name",
  "scrollX",
  "scrollY",
  "zoom",
]);

type View = Pick<AppState, "scrollX" | "scrollY" | "zoom">;

const readJSON = <T>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

export const loadPrefs = (): Partial<AppState> => {
  const prefs = readJSON<Partial<AppState>>(PREFS_KEY) || {};
  for (const key of Object.keys(prefs)) {
    if (BOARD_KEYS.has(key)) {
      delete (prefs as any)[key];
    }
  }
  return prefs;
};

export const loadView = (boardId: string): View | null =>
  readJSON<View>(VIEW_KEY_PREFIX + boardId);

export const savePrefsAndView = (boardId: string, appState: AppState) => {
  try {
    const prefs: Record<string, unknown> =
      clearAppStateForLocalStorage(appState);
    for (const key of Object.keys(prefs)) {
      if (BOARD_KEYS.has(key)) {
        delete prefs[key];
      }
    }
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    localStorage.setItem(
      VIEW_KEY_PREFIX + boardId,
      JSON.stringify({
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        zoom: appState.zoom,
      }),
    );
  } catch (error) {
    // storage full or unavailable — not important enough to surface
    console.warn(error);
  }
};

const LAST_BOARD_KEY = "excalidraw-selfhost-last-board";

/** the board this browser looked at last (where "/" takes you) */
export const getLastBoardId = () => {
  try {
    return localStorage.getItem(LAST_BOARD_KEY);
  } catch {
    return null;
  }
};

export const setLastBoardId = (boardId: string) => {
  try {
    localStorage.setItem(LAST_BOARD_KEY, boardId);
  } catch {
    // ignore
  }
};

export const forgetView = (boardId: string) => {
  try {
    localStorage.removeItem(VIEW_KEY_PREFIX + boardId);
  } catch {
    // ignore
  }
};
