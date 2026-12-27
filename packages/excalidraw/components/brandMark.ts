/**
 * The self-hosted app's mark: one hand-drawn stroke, selected. A wavy pen
 * line in the accent color inside Excalidraw's own selection box (a thin frame
 * and four square handles), which is what drawing something and clicking it
 * looks like in this app.
 *
 * Drawn on a 32-unit grid whose glyph fills 4..28, so at 16px every handle
 * lands on whole pixels. The in-app logo (ExcalidrawLogo.tsx) draws it with
 * the theme's colors (--color-logo-* in css/theme.scss); the icons in public/
 * are written from it by scripts/selfhost-icons.mjs, on the dark ground.
 *
 * Colors are Caleb's own (caleb.md): the dark ground, the warm off-white ink
 * and the one blue accent; in the light theme, that site's light ink and blue.
 */

export const MARK = {
  /** viewBox of the glyph alone, without a ground */
  glyphBox: "4 4 24 24",
  stroke: "M8.5 18.5C11 12 14 12.5 16 16s5 4 7.5-2.5",
  strokeWidth: 3.5,
  /**
   * The same stroke drawn pixel by pixel for 16px, where the curve blurs:
   * [column, first row, rows] on the 16px grid, two pixels thick and
   * symmetric about the center like the curve.
   */
  strokePixels: [
    [4, 8, 2],
    [5, 7, 2],
    [6, 6, 2],
    [7, 6, 3],
    [8, 7, 3],
    [9, 8, 2],
    [10, 7, 2],
    [11, 6, 2],
  ] as const,
  /** the selection box through the handles' inner edges, crisp at 32px */
  frame: { x: 6.5, y: 6.5, size: 19, width: 1 },
  handleSize: 4,
  handles: [
    [4, 4],
    [24, 4],
    [4, 24],
    [24, 24],
  ] as const,
} as const;

/** The icons' colors; the app's own, per theme, are --color-logo-* in css/theme.scss. */
export const ICON_COLORS = {
  ground: "#17171b",
  ink: "#e7e5df",
  accent: "#7aa2f7",
  frame: "#4a4a52",
} as const;

/**
 * The mark as a standalone SVG document, for the icons.
 *
 * - ground "tile": a rounded square, transparent outside it (favicons, PWA icons)
 * - ground "square": full bleed, for platforms that round the corners themselves
 * - small: the 16px drawing (no frame, the stroke in whole pixels)
 * - scale: shrinks the glyph about the center (maskable icons keep it inside
 *   the safe circle)
 */
export const markSvg = ({
  ground,
  small = false,
  scale = 1,
}: {
  ground: "tile" | "square";
  small?: boolean;
  scale?: number;
}) => {
  const c = ICON_COLORS;
  const { frame } = MARK;
  const handles = MARK.handles
    .map(
      ([x, y]) =>
        `<rect x="${x}" y="${y}" width="${MARK.handleSize}" height="${MARK.handleSize}"/>`,
    )
    .join("");
  const glyph = [
    small
      ? ""
      : `<rect x="${frame.x}" y="${frame.y}" width="${frame.size}" height="${frame.size}" fill="none" stroke="${c.frame}" stroke-width="${frame.width}"/>`,
    small
      ? `<g fill="${c.accent}" shape-rendering="crispEdges">${MARK.strokePixels
          .map(
            ([x, y, rows]) =>
              `<rect x="${x * 2}" y="${y * 2}" width="2" height="${
                rows * 2
              }"/>`,
          )
          .join("")}</g>`
      : `<path d="${MARK.stroke}" fill="none" stroke="${c.accent}" stroke-width="${MARK.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<g fill="${c.ink}">${handles}</g>`,
  ].join("");
  const placed =
    scale === 1
      ? glyph
      : `<g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${glyph}</g>`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`,
    `<rect width="32" height="32"${ground === "tile" ? ` rx="7"` : ""} fill="${
      c.ground
    }"/>`,
    placed,
    `</svg>`,
    "",
  ].join("");
};
