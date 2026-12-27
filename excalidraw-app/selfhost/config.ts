/**
 * Feature switches for the self-hosted build. Set in the .env files at the
 * repo root (must be the lowercase string "true" to turn on).
 */
/** live collaboration (needs a collaboration server — not built yet) */
export const COLLAB_ENABLED = import.meta.env.VITE_APP_ENABLE_COLLAB === "true";
/** "shareable link" export (still uses excalidraw.com's servers) */
export const SHARE_LINKS_ENABLED =
  import.meta.env.VITE_APP_ENABLE_SHARE_LINKS === "true";
/** Excalidraw+ sign-up / export links from the upstream app */
export const PLUS_LINKS_ENABLED =
  import.meta.env.VITE_APP_SHOW_EXCALIDRAW_PLUS === "true";

/** "/b/<id>" → "<id>" */
export const getBoardIdFromPath = (pathname = window.location.pathname) => {
  const match = pathname.match(/^\/b\/([A-Za-z0-9_-]+)\/?$/);
  return match ? match[1] : null;
};

export const boardPath = (boardId: string) =>
  `/b/${encodeURIComponent(boardId)}`;

/** true for anything under "/s/": meant as a share link, whether it parses or not */
export const isSharePath = (pathname = window.location.pathname) =>
  pathname === "/s" || pathname.startsWith("/s/");

/**
 * "/s/<token>" → "<token>" (a share link). Whatever follows the token is
 * ignored: mail and chat programs like to glue a "." or ")" onto links.
 */
export const getShareTokenFromPath = (pathname = window.location.pathname) => {
  const match = pathname.match(/^\/s\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
};
