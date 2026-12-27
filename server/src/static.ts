import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
};

/** The file a path names, or the index.html of the folder it names when `withIndex` is set. */
async function fileIn(root: string, urlPath: string, withIndex = true): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const full = path.resolve(root, "." + path.posix.normalize("/" + decoded));
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  try {
    const s = await stat(full);
    if (s.isFile()) return full;
    if (withIndex && s.isDirectory()) {
      const index = path.join(full, "index.html");
      if ((await stat(index).catch(() => null))?.isFile()) return index;
    }
  } catch {
    // not found
  }
  return null;
}

/**
 * True when the path names a file of the built web app itself (script, style,
 * font, icon, service worker, …) as opposed to a page address. Those files are
 * the same open-source code for everyone, so they are served without a login.
 */
export async function isAppFile(root: string, urlPath: string): Promise<boolean> {
  return (await fileIn(root, urlPath, false)) !== null;
}

/**
 * Serves the built web app from `root`. Any path that is not a file gets
 * index.html, so the app's own routes (e.g. /b/<id>) work on reload.
 */
export async function serveStatic(
  root: string,
  urlPath: string,
  method: string,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const direct = await fileIn(root, urlPath);
  const file = direct ?? (await fileIn(root, "/index.html"));
  if (!file) return new Response("Not found", { status: 404 });
  const s = await stat(file);
  const ext = path.extname(file).toLowerCase();
  const hashed = direct !== null && urlPath.startsWith("/assets/");
  const headers = {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Content-Length": String(s.size),
    "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  };
  if (method === "HEAD") return new Response(null, { headers });
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(body, { headers });
}
