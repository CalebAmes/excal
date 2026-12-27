import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "excalidraw_session";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time string comparison (hashing first makes lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * The cookie holds a value derived from the token rather than the token
 * itself. Changing API_TOKEN invalidates every login.
 */
export function sessionValue(token: string): string {
  return createHmac("sha256", token).update("excalidraw-selfhost-session-v1").digest("base64url");
}

/**
 * Whether a request comes from the owner: always when no API_TOKEN is set,
 * else with `Authorization: Bearer <token>` or the login cookie's value.
 */
export function isOwnerRequest(
  apiToken: string | null,
  authorization: string | undefined,
  sessionCookie: string | undefined,
): boolean {
  if (!apiToken) return true;
  if (authorization && /^Bearer /i.test(authorization)) return safeEqual(authorization.slice(7).trim(), apiToken);
  return !!sessionCookie && safeEqual(sessionCookie, sessionValue(apiToken));
}

/** The value of one cookie in a Cookie header (for requests that do not go through Hono). */
export function cookieFromHeader(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

/**
 * What a share link may do without the server token: everything under
 * /api/shares/<token>, where the token in the path is the credential.
 * DELETE is left out: revoking a link is the owner's.
 */
export function isPublicShareRequest(method: string, path: string): boolean {
  return ["GET", "HEAD", "POST", "PUT", "PATCH"].includes(method) && /^\/api\/shares\/[^/]+(\/.*)?$/.test(path);
}

/** /s/<token>: the web app page a share link opens. */
export function isSharePage(path: string): boolean {
  return /^\/s\/[^/]/.test(path);
}

/** Only allow redirects to a path on this server. */
export function safeNext(next: unknown): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")
    ? next
    : "/";
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function loginPage(opts: { next: string; error?: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in – Excalidraw</title>
<style>
  body { font-family: system-ui, sans-serif; background: #f5f5f7; margin: 0; min-height: 100vh; display: grid; place-items: center; }
  form { background: #fff; padding: 2rem; border-radius: 12px; box-shadow: 0 2px 12px rgba(0,0,0,.08); width: min(22rem, 90vw); }
  h1 { font-size: 1.25rem; margin: 0 0 1rem; }
  label { display: block; font-size: .9rem; margin-bottom: .4rem; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: .6rem; font-size: 1rem; border: 1px solid #ccc; border-radius: 8px; }
  button { margin-top: 1rem; width: 100%; padding: .6rem; font-size: 1rem; border: 0; border-radius: 8px; background: #6965db; color: #fff; cursor: pointer; }
  .error { color: #c92a2a; font-size: .9rem; margin: 0 0 .8rem; }
</style>
</head>
<body>
<form method="post" action="/auth/login">
  <h1>Excalidraw</h1>
  ${opts.error ? `<p class="error">${escapeHtml(opts.error)}</p>` : ""}
  <label for="token">Access token</label>
  <input id="token" name="token" type="password" autocomplete="current-password" autofocus required>
  <input type="hidden" name="next" value="${escapeHtml(opts.next)}">
  <button type="submit">Sign in</button>
</form>
</body>
</html>
`;
}
