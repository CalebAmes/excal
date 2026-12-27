import path from "node:path";
import { fileURLToPath } from "node:url";

/** The server/ folder (one level above src/). */
export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type Config = {
  port: number;
  host: string;
  dbPath: string;
  staticDir: string | null;
  apiToken: string | null;
  allowedOrigins: string[];
  bodyLimit: number;
};

export const DEFAULT_BODY_LIMIT = 50 * 1024 * 1024;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = env.PORT ? Number(env.PORT) : 3001;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  }
  const dbPath = env.DB_PATH
    ? path.resolve(env.DB_PATH)
    : path.join(SERVER_DIR, "data", "excalidraw.db");
  return {
    port,
    host: env.HOST || "127.0.0.1",
    dbPath,
    staticDir: env.STATIC_DIR ? path.resolve(env.STATIC_DIR) : null,
    apiToken: env.API_TOKEN ? env.API_TOKEN : null,
    allowedOrigins: (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    bodyLimit: DEFAULT_BODY_LIMIT,
  };
}
