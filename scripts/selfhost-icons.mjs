// Writes the app icons in public/ from the mark in
// packages/excalidraw/components/brandMark.ts. Run it after changing the mark:
//
//   node scripts/selfhost-icons.mjs
//
// Needs Node 22.18 or later (it imports the .ts file directly) and Google
// Chrome, which draws each PNG at its exact size (CHROME=<path> if it is not
// in the usual macOS place). No packages.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { markSvg } from "../packages/excalidraw/components/brandMark.ts";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const CHROME =
  process.env.CHROME ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const tile = markSvg({ ground: "tile" });
const tileSmall = markSvg({ ground: "tile", small: true });
// iOS rounds the corners itself and fills transparency with black
const square = markSvg({ ground: "square" });
// a maskable icon may be cut to a circle 80% wide: the glyph's corners stay inside it
const maskable = markSvg({ ground: "square", scale: 0.72 });

const work = mkdtempSync(join(tmpdir(), "selfhost-icons-"));

const png = (svg, size) => {
  const name = `${size}-${Math.random().toString(36).slice(2)}`;
  const file = join(work, `${name}.html`);
  const out = join(work, `${name}.png`);
  // an SVG opened on its own is laid out at the window's width, not drawn to fit it
  writeFileSync(
    file,
    `<!doctype html><style>html,body{margin:0;background:transparent}img{display:block}</style><img width="${size}" height="${size}" src="data:image/svg+xml,${encodeURIComponent(
      svg,
    )}">`,
  );
  execFileSync(
    CHROME,
    [
      "--headless",
      "--disable-gpu",
      "--hide-scrollbars",
      "--default-background-color=00000000",
      `--window-size=${size},${size}`,
      `--screenshot=${out}`,
      `file://${file}`,
    ],
    { stdio: "ignore" },
  );
  return readFileSync(out);
};

// an .ico is a directory of images; each entry here is a whole PNG file
const ico = (images) => {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
};

try {
  const small16 = png(tileSmall, 16);
  const tile32 = png(tile, 32);
  const files = {
    "favicon.svg": Buffer.from(tile),
    "favicon-16x16.png": small16,
    "favicon-32x32.png": tile32,
    "favicon.ico": ico([
      { size: 16, data: small16 },
      { size: 32, data: tile32 },
      { size: 48, data: png(tile, 48) },
    ]),
    "apple-touch-icon.png": png(square, 180),
    "android-chrome-192x192.png": png(tile, 192),
    "android-chrome-512x512.png": png(tile, 512),
    "maskable_icon_x192.png": png(maskable, 192),
    "maskable_icon_x512.png": png(maskable, 512),
  };
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(PUBLIC, name), data);
    // eslint-disable-next-line no-console
    console.log(`public/${name}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
