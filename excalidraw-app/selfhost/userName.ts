import { getRandomUsername } from "@excalidraw/random-username";
import {
  importUsernameFromLocalStorage,
  saveUsernameToLocalStorage,
} from "../data/localStorage";

/**
 * The name other people see next to your cursor. Kept in this browser (the
 * same place upstream Excalidraw keeps it); a random friendly one the first
 * time.
 */
export const getUserName = () => {
  const saved = importUsernameFromLocalStorage();
  if (saved && saved.trim()) {
    return saved.trim();
  }
  const name = getRandomUsername();
  saveUsernameToLocalStorage(name);
  return name;
};

export const setUserName = (name: string) => {
  const trimmed = name.trim().slice(0, 50);
  if (trimmed) {
    saveUsernameToLocalStorage(trimmed);
  }
  return trimmed;
};
