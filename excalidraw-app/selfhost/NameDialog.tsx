import { useCallback, useState } from "react";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { setUserName } from "./userName";

/** "Your name": what other people see next to your cursor. */
export const NameDialog = ({
  name,
  onClose,
  onSave,
}: {
  name: string;
  onClose: () => void;
  onSave: (name: string) => void;
}) => {
  const [draft, setDraft] = useState(name);
  const save = () => {
    const saved = setUserName(draft);
    if (saved) {
      onSave(saved);
    }
    onClose();
  };
  // start in the text box, everything selected
  const focusOnce = useCallback((input: HTMLInputElement | null) => {
    if (input && document.activeElement !== input) {
      input.focus();
      input.select();
    }
  }, []);

  return (
    <Dialog
      size="small"
      title="Your name"
      onCloseRequest={onClose}
      autofocus={false}
      className="NameDialog"
    >
      <p style={{ marginTop: 0 }}>
        People on the same board see it next to your cursor.
      </p>
      <div style={{ display: "flex", gap: "0.75rem", alignItems: "flex-end" }}>
        <div style={{ flex: 1 }}>
          <TextField
            ref={focusOnce}
            value={draft}
            onChange={(value) => setDraft(value.slice(0, 50))}
            fullWidth
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                save();
              }
            }}
          />
        </div>
        <FilledButton label="Save" onClick={save} />
      </div>
    </Dialog>
  );
};
