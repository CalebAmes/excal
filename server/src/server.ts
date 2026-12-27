import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import type { AppOptions } from "./app.ts";
import { createLiveHub } from "./live.ts";
import type { LiveOptions } from "./live.ts";
import { createStore } from "./store.ts";

export type ServerOptions = Omit<AppOptions, "store"> & {
  port: number;
  host?: string;
  /** Timings and limits of the live connections (defaults in live.ts). */
  live?: Omit<LiveOptions, "store" | "apiToken" | "allowedOrigins">;
};

/**
 * The HTTP API and the live WebSocket (/api/live) on one port, sharing one
 * store so that every write reaches the live rooms.
 */
export function startServer(opts: ServerOptions, onListening?: (info: AddressInfo) => void) {
  const store = createStore(opts.db);
  const app = createApp({ ...opts, store });
  const live = createLiveHub({
    maxPayload: opts.bodyLimit,
    ...opts.live,
    store,
    apiToken: opts.apiToken,
    allowedOrigins: opts.allowedOrigins,
  });
  const server = serve({ fetch: app.fetch, port: opts.port, hostname: opts.host }, onListening) as Server;
  server.on("upgrade", live.handleUpgrade);

  /** Closes the live connections, then stops accepting requests. Resolves once the server has closed. */
  const close = () =>
    new Promise<void>((resolve) => {
      live.close();
      server.close(() => resolve());
      server.closeIdleConnections();
    });

  return { server, store, app, live, close };
}
