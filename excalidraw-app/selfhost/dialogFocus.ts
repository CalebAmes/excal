import { useEffect } from "react";
import type { RefObject } from "react";

/**
 * Excalidraw's Dialog only handles Escape and Tab while focus is inside it.
 * In our dialogs, buttons and inputs come and go (rename, confirm, turn
 * off…): when the focused one disappears, focus falls to the page behind and
 * the keyboard would start driving the editor. This puts focus back on
 * `fallback` whenever that happens, closes on Escape regardless, and keeps
 * keys pressed on the dialog's buttons away from the editor's shortcuts.
 */
export const useKeepFocusInDialog = (
  fallback: RefObject<HTMLElement | null>,
  onClose: () => void,
) => {
  useEffect(() => {
    const refocus = () =>
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) {
          fallback.current?.focus();
        }
      });
    const onKeyDown = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (event.key === "Escape" && (!active || active === document.body)) {
        onClose();
      }
    };
    // Excalidraw listens for shortcuts on the whole document. A key pressed
    // while a button of the dialog has focus ("r", Delete, Enter…) must not
    // drive the editor behind it. Text fields handle their own keys; Escape
    // and Tab belong to the dialog.
    const shieldEditor = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const dialog = fallback.current?.closest(".Modal");
      if (
        dialog &&
        target &&
        dialog.contains(target) &&
        event.key !== "Escape" &&
        event.key !== "Tab" &&
        !target.matches("input, textarea, select, [contenteditable]")
      ) {
        event.stopPropagation();
      }
    };
    document.addEventListener("focusout", refocus);
    document.addEventListener("click", refocus);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keydown", shieldEditor, true);
    document.addEventListener("keyup", shieldEditor, true);
    return () => {
      document.removeEventListener("keydown", shieldEditor, true);
      document.removeEventListener("keyup", shieldEditor, true);
      document.removeEventListener("focusout", refocus);
      document.removeEventListener("click", refocus);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [fallback, onClose]);
};
