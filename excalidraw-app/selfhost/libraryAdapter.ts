/**
 * Keeps the shape library on the server instead of in this browser.
 */
import type {
  LibraryMigrationAdapter,
  LibraryPersistenceAdapter,
} from "@excalidraw/excalidraw/data/library";
import {
  LibraryIndexedDBAdapter,
  LibraryLocalStorageMigrationAdapter,
} from "../data/LocalData";
import { api } from "./api";

const MIGRATED_FLAG = "excalidraw-selfhost-library-migrated";

export const ServerLibraryAdapter: LibraryPersistenceAdapter = {
  async load() {
    const { libraryItems } = await api.getLibrary();
    return { libraryItems: libraryItems || [] };
  },
  async save(data) {
    await api.putLibrary(data.libraryItems);
  },
};

/**
 * One-time copy of the library this browser had before self-hosting into the
 * server library (merged, not replaced). The browser copy is left in place;
 * we only remember that it has been copied.
 */
export const BrowserLibraryMigrationAdapter: LibraryMigrationAdapter = {
  async load() {
    if (localStorage.getItem(MIGRATED_FLAG)) {
      return null;
    }
    const fromIndexedDB = await LibraryIndexedDBAdapter.load();
    const fromLegacy = LibraryLocalStorageMigrationAdapter.load();
    const libraryItems = [
      ...((fromIndexedDB?.libraryItems as any[]) || []),
      ...((fromLegacy?.libraryItems as any[]) || []),
    ];
    if (!libraryItems.length) {
      localStorage.setItem(MIGRATED_FLAG, "1");
      return null;
    }
    return { libraryItems };
  },
  clear() {
    localStorage.setItem(MIGRATED_FLAG, "1");
  },
};
