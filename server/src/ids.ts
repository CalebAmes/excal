import { randomBytes, randomInt } from "node:crypto";

const ALPHANUMERIC =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const NANOID = ALPHANUMERIC + "_-";

function randomString(alphabet: string, length: number): string {
  // rejection sampling so every character is equally likely
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < limit) {
        out += alphabet[byte % alphabet.length];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

/** 12 URL-safe characters (letters and digits). */
export const newBoardId = () => randomString(ALPHANUMERIC, 12);

/** 32 random bytes as 43 URL-safe characters: long enough that it cannot be guessed. */
export const newShareToken = () => randomBytes(32).toString("base64url");

/** 21 characters, same shape as Excalidraw's own element ids (nanoid). */
export const newElementId = () => randomString(NANOID, 21);

/** Same range as Excalidraw's randomInteger(). */
export const randomInteger = () => randomInt(0, 2 ** 31 - 1);
