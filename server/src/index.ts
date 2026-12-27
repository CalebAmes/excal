import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { startServer } from "./server.ts";

const config = loadConfig();
const db = openDatabase(config.dbPath);
const { close } = startServer(
  {
    db,
    apiToken: config.apiToken,
    staticDir: config.staticDir,
    allowedOrigins: config.allowedOrigins,
    bodyLimit: config.bodyLimit,
    port: config.port,
    host: config.host,
  },
  (info) => {
    console.log(`Excalidraw API listening on http://${config.host}:${info.port}`);
    console.log(`  database: ${config.dbPath}`);
    console.log(`  live:     ws://${config.host}:${info.port}/api/live`);
    if (config.staticDir) console.log(`  web app:  ${config.staticDir}`);
    console.log(`  auth:     ${config.apiToken ? "API_TOKEN required" : "open (no API_TOKEN set)"}`);
  },
);

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  // live sockets are closed first (1001), then the server stops
  close().then(() => {
    db.close();
    process.exit(0);
  });
  // don't wait forever for idle keep-alive connections
  setTimeout(() => {
    db.close();
    process.exit(0);
  }, 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
