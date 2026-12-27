import { generateKeyBetween } from "fractional-indexing";
import { badRequest } from "./errors.ts";
import { newElementId, randomInteger } from "./ids.ts";

/** An Excalidraw element as stored: plain JSON, always with these fields. */
export type Element = {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  index?: string | null;
  isDeleted?: boolean;
  [key: string]: unknown;
};

export type Json = Record<string, unknown>;

export const ELEMENT_TYPES = [
  "rectangle",
  "diamond",
  "ellipse",
  "text",
  "line",
  "arrow",
  "freedraw",
  "image",
  "frame",
  "magicframe",
  "embeddable",
  "iframe",
] as const;

const LINEAR = new Set(["line", "arrow"]);

// Excalidraw font family ids -> line height (packages/excalidraw/fonts/FontMetadata.ts)
const LINE_HEIGHTS: Record<number, number> = {
  1: 1.25, // Virgil
  2: 1.15, // Helvetica
  3: 1.2, // Cascadia
  5: 1.25, // Excalifont
  6: 1.35, // Nunito
  7: 1.15, // Lilita One
  8: 1.25, // Comic Shanns
  9: 1.15, // Liberation Sans
};
const DEFAULT_FONT_FAMILY = 5; // Excalifont
const DEFAULT_FONT_SIZE = 20;
/** Default size for shapes created without width/height. */
const DEFAULT_SIZE = 100;

export const lineHeightFor = (fontFamily: unknown) =>
  LINE_HEIGHTS[fontFamily as number] ?? 1.25;

export const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** True if `key` is a usable fractional index (same rules as Excalidraw's). */
export function isValidIndex(key: unknown): key is string {
  if (typeof key !== "string" || key.length === 0) return false;
  try {
    generateKeyBetween(key, null);
    return true;
  } catch {
    return false;
  }
}

/** Rough text box size (the browser re-measures precisely when it renders). */
export function estimateTextSize(text: string, fontSize: number, lineHeight: number) {
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((l) => [...l].length));
  return {
    width: Math.round(longest * fontSize * 0.6 * 100) / 100,
    height: Math.round(lines.length * fontSize * lineHeight * 100) / 100,
  };
}

function sizeFromPoints(points: number[][]) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

// ---------------------------------------------------------------------------
// validation

type Check = (v: unknown) => boolean;
const num: Check = (v) => typeof v === "number" && Number.isFinite(v);
const str: Check = (v) => typeof v === "string";
const bool: Check = (v) => typeof v === "boolean";
const strOrNull: Check = (v) => v === null || typeof v === "string";
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === "string" && values.includes(v);
const point: Check = (p) => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);
const binding: Check = (v) =>
  v === null || (isObject(v) && typeof v.elementId === "string");

const FIELD_CHECKS: Record<string, [Check, string]> = {
  x: [num, "a number"],
  y: [num, "a number"],
  width: [num, "a number"],
  height: [num, "a number"],
  angle: [num, "a number"],
  strokeWidth: [num, "a number"],
  roughness: [num, "a number"],
  opacity: [num, "a number"],
  seed: [num, "a number"],
  fontSize: [(v) => num(v) && (v as number) > 0, "a positive number"],
  fontFamily: [num, "a number (5 = Excalifont, 6 = Nunito, 8 = Comic Shanns, ...)"],
  lineHeight: [(v) => num(v) && (v as number) > 0, "a positive number"],
  strokeColor: [str, "a string"],
  backgroundColor: [str, "a string"],
  fillStyle: [oneOf("hachure", "cross-hatch", "solid", "zigzag"), '"hachure", "cross-hatch", "solid" or "zigzag"'],
  strokeStyle: [oneOf("solid", "dashed", "dotted"), '"solid", "dashed" or "dotted"'],
  textAlign: [oneOf("left", "center", "right"), '"left", "center" or "right"'],
  verticalAlign: [oneOf("top", "middle", "bottom"), '"top", "middle" or "bottom"'],
  text: [str, "a string"],
  originalText: [str, "a string"],
  isDeleted: [bool, "true or false"],
  locked: [bool, "true or false"],
  autoResize: [bool, "true or false"],
  simulatePressure: [bool, "true or false"],
  frameId: [strOrNull, "a string or null"],
  containerId: [strOrNull, "a string or null"],
  link: [strOrNull, "a string or null"],
  fileId: [strOrNull, "a string or null"],
  startArrowhead: [strOrNull, "a string or null"],
  endArrowhead: [strOrNull, "a string or null"],
  index: [(v) => v === null || isValidIndex(v), "a valid fractional index string or null"],
  groupIds: [(v) => Array.isArray(v) && v.every(str), "an array of strings"],
  points: [(v) => Array.isArray(v) && v.length > 0 && v.every(point), "a non-empty array of [x, y] number pairs"],
  pressures: [(v) => Array.isArray(v) && v.every(num), "an array of numbers"],
  scale: [(v) => Array.isArray(v) && v.length === 2 && v.every(num), "a [number, number] pair"],
  roundness: [(v) => v === null || (isObject(v) && num(v.type)), "null or { type: number }"],
  boundElements: [
    (v) => v === null || (Array.isArray(v) && v.every((b) => isObject(b) && str(b.id) && str(b.type))),
    "null or an array of { id, type }",
  ],
  startBinding: [binding, "null or { elementId, ... }"],
  endBinding: [binding, "null or { elementId, ... }"],
};

const MAX_ID_LENGTH = 200;
const validId = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_ID_LENGTH;

/** Checks one entry of an incoming batch. Throws a 400 with a precise message. */
export function validateIncoming(el: unknown, where: string): asserts el is Json {
  if (!isObject(el)) throw badRequest(`${where} must be an object`);
  if ("id" in el && !validId(el.id)) {
    throw badRequest(`${where}.id must be a non-empty string (max ${MAX_ID_LENGTH} characters)`);
  }
  if ("version" in el && el.version !== undefined) {
    // full element (sync)
    if (!num(el.version)) throw badRequest(`${where}.version must be a number`);
    if (!("id" in el)) throw badRequest(`${where}.id is required when version is given`);
    if (typeof el.type !== "string" || !el.type) {
      throw badRequest(`${where}.type is required when version is given`);
    }
    if ("versionNonce" in el && !num(el.versionNonce)) {
      throw badRequest(`${where}.versionNonce must be a number`);
    }
    if ("index" in el && !strOrNull(el.index)) {
      throw badRequest(`${where}.index must be a string or null`);
    }
    if ("isDeleted" in el && !bool(el.isDeleted)) {
      throw badRequest(`${where}.isDeleted must be true or false`);
    }
    return;
  }
  // partial element (create / edit)
  if ("type" in el && !(ELEMENT_TYPES as readonly unknown[]).includes(el.type)) {
    throw badRequest(`${where}.type must be one of: ${ELEMENT_TYPES.join(", ")}`);
  }
  for (const [key, [check, expected]] of Object.entries(FIELD_CHECKS)) {
    if (key in el && el[key] !== undefined && !check(el[key])) {
      throw badRequest(`${where}.${key} must be ${expected}`);
    }
  }
}

export const isSyncElement = (el: Json) => el.version !== undefined;

// ---------------------------------------------------------------------------
// merge rule

export type SyncOutcome = "created" | "updated" | "unchanged" | "stale";

/**
 * Excalidraw's reconciliation rule: higher version wins; on a tie, the lower
 * versionNonce wins. Identical version and nonce means "same edit".
 */
export function compareForSync(
  stored: Pick<Element, "version" | "versionNonce"> | null,
  incoming: Pick<Element, "version" | "versionNonce">,
): SyncOutcome {
  if (!stored) return "created";
  if (stored.version > incoming.version) return "stale";
  if (stored.version === incoming.version) {
    if (stored.versionNonce === incoming.versionNonce) return "unchanged";
    if (stored.versionNonce < incoming.versionNonce) return "stale";
  }
  return "updated";
}

/** Normalises a full (sync) element just enough to store it. */
export function toStoredSyncElement(el: Json): Element {
  return {
    ...el,
    id: el.id as string,
    type: el.type as string,
    version: el.version as number,
    versionNonce: num(el.versionNonce) ? (el.versionNonce as number) : 0,
  };
}

// ---------------------------------------------------------------------------
// create / edit from tools

const now = () => Date.now();

/** Fills in every field Excalidraw expects, without overwriting given ones. */
export function withDefaults(input: Json): Element {
  const type = input.type as string;
  const el: Json = {
    id: newElementId(),
    type,
    x: 0,
    y: 0,
    width: DEFAULT_SIZE,
    height: DEFAULT_SIZE,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: null,
    seed: randomInteger(),
    version: 1,
    versionNonce: randomInteger(),
    isDeleted: false,
    boundElements: null,
    updated: now(),
    link: null,
    locked: false,
    ...stripUndefined(input),
  };

  if (type === "text") {
    const text = typeof el.text === "string" ? el.text : "";
    el.text = text;
    el.originalText ??= text;
    el.fontSize ??= DEFAULT_FONT_SIZE;
    el.fontFamily ??= DEFAULT_FONT_FAMILY;
    el.textAlign ??= el.containerId ? "center" : "left";
    el.verticalAlign ??= el.containerId ? "middle" : "top";
    el.containerId ??= null;
    el.autoResize ??= true;
    el.lineHeight ??= lineHeightFor(el.fontFamily);
    if (input.width === undefined || input.height === undefined) {
      const size = estimateTextSize(text, el.fontSize as number, el.lineHeight as number);
      if (input.width === undefined) el.width = size.width;
      if (input.height === undefined) el.height = size.height;
    }
  } else if (LINEAR.has(type)) {
    if (!Array.isArray(input.points)) {
      if (input.width === undefined && input.height === undefined) {
        el.height = 0;
      } else {
        el.width = input.width ?? 0;
        el.height = input.height ?? 0;
      }
      el.points = [
        [0, 0],
        [el.width, el.height],
      ];
    } else if (input.width === undefined && input.height === undefined) {
      Object.assign(el, sizeFromPoints(el.points as number[][]));
    }
    el.lastCommittedPoint ??= null;
    el.startBinding = normaliseBinding(el.startBinding);
    el.endBinding = normaliseBinding(el.endBinding);
    if (type === "arrow") {
      if (!("startArrowhead" in input)) el.startArrowhead = null;
      if (!("endArrowhead" in input)) el.endArrowhead = "arrow";
      el.elbowed ??= false;
    } else {
      el.startArrowhead ??= null;
      el.endArrowhead ??= null;
    }
  } else if (type === "freedraw") {
    if (!Array.isArray(input.points)) {
      el.points = [[0, 0]];
      if (input.width === undefined) el.width = 0;
      if (input.height === undefined) el.height = 0;
    } else if (input.width === undefined && input.height === undefined) {
      Object.assign(el, sizeFromPoints(el.points as number[][]));
    }
    el.pressures ??= [];
    el.simulatePressure ??= (el.pressures as number[]).length === 0;
    el.lastCommittedPoint ??= null;
  } else if (type === "image") {
    if (!("strokeColor" in input)) el.strokeColor = "transparent";
    el.status ??= "saved";
    el.fileId ??= null;
    el.scale ??= [1, 1];
    el.crop ??= null;
  } else if (type === "frame" || type === "magicframe") {
    el.name ??= null;
  }
  return el as Element;
}

/** Applies a partial edit to a stored element: merge, version + 1, new nonce. */
export function applyEdit(stored: Element, patch: Json): Element {
  const clean = stripUndefined(patch);
  delete clean.version;
  delete clean.versionNonce;
  delete clean.updated;
  delete clean.id;
  const merged: Json = { ...stored, ...clean };

  if (merged.type === "text") {
    if ("text" in clean && !("originalText" in clean)) merged.originalText = clean.text;
    if ("fontFamily" in clean && !("lineHeight" in clean)) {
      merged.lineHeight = lineHeightFor(merged.fontFamily);
    }
    const textChanged = "text" in clean || "fontSize" in clean || "fontFamily" in clean;
    if (textChanged && merged.autoResize !== false && !("width" in clean) && !("height" in clean)) {
      Object.assign(
        merged,
        estimateTextSize(String(merged.text ?? ""), Number(merged.fontSize) || DEFAULT_FONT_SIZE, Number(merged.lineHeight) || 1.25),
      );
    }
  } else if (LINEAR.has(merged.type as string)) {
    if ("points" in clean) {
      if (!("width" in clean) && !("height" in clean)) {
        Object.assign(merged, sizeFromPoints(merged.points as number[][]));
      }
    } else if (
      ("width" in clean || "height" in clean) &&
      Array.isArray(stored.points) &&
      stored.points.length === 2
    ) {
      // a straight two-point line: stretch it to the new size
      merged.points = [
        [0, 0],
        [merged.width, merged.height],
      ];
    }
    if ("startBinding" in clean) merged.startBinding = normaliseBinding(merged.startBinding);
    if ("endBinding" in clean) merged.endBinding = normaliseBinding(merged.endBinding);
  }

  // a type change (e.g. rectangle -> ellipse, or -> text) may need new fields
  const completed = merged.type !== stored.type ? withDefaults(merged) : (merged as Element);
  return bump(completed);
}

/**
 * What a share link's visitor is sent in place of a deleted element: enough
 * for their copy of the board to learn that it is gone (id, type, version,
 * place in the stacking order, time of the change) and nothing of what it
 * used to contain. Every other field is a fixed neutral value, there only to
 * keep it a well-formed Excalidraw element.
 */
export function tombstoneSkeleton(el: Element): Element {
  const out: Element = {
    id: el.id,
    type: el.type,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: typeof el.index === "string" ? el.index : null,
    roundness: null,
    seed: 1,
    version: el.version,
    versionNonce: el.versionNonce,
    isDeleted: true,
    boundElements: null,
    updated: num(el.updated) ? el.updated : 1,
    link: null,
    locked: false,
  };
  if (el.type === "text") {
    Object.assign(out, {
      text: "",
      originalText: "",
      fontSize: DEFAULT_FONT_SIZE,
      fontFamily: DEFAULT_FONT_FAMILY,
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      autoResize: true,
      lineHeight: lineHeightFor(DEFAULT_FONT_FAMILY),
    });
  } else if (LINEAR.has(el.type)) {
    Object.assign(out, {
      // the shortest line Excalidraw accepts: two points on the same spot
      points: [
        [0, 0],
        [0, 0],
      ],
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: null,
      endArrowhead: null,
    });
    if (el.type === "arrow") out.elbowed = false;
  } else if (el.type === "freedraw") {
    Object.assign(out, { points: [], pressures: [], simulatePressure: true, lastCommittedPoint: null });
  } else if (el.type === "image") {
    Object.assign(out, { fileId: null, status: "pending", scale: [1, 1], crop: null });
  } else if (el.type === "frame" || el.type === "magicframe") {
    out.name = null;
  }
  return out;
}

/** The elements as a share link's visitor may see them: live ones as they are, deleted ones as skeletons. */
export const forVisitor = (elements: Element[]): Element[] =>
  elements.map((el) => (el.isDeleted ? tombstoneSkeleton(el) : el));

/** version + 1, fresh nonce, updated = now. */
export function bump(el: Element): Element {
  return {
    ...el,
    version: (Number(el.version) || 0) + 1,
    versionNonce: randomInteger(),
    updated: now(),
  };
}

function normaliseBinding(b: unknown) {
  if (!isObject(b)) return null;
  return { focus: 0, gap: 1, ...b };
}

function stripUndefined(o: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}
