import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "./Dialog";

interface NameDialogProps {
  open: boolean;
  title: string;
  description?: string;
  initialValue: string;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (value: string) => void;
}

export function NameDialog({
  open,
  title,
  description,
  initialValue,
  confirmLabel,
  busy = false,
  error = null,
  onClose,
  onSubmit,
}: NameDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValue(initialValue);
      setLocalError(null);
    }
  }, [open, initialValue]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => clearTimeout(timer);
  }, [open]);

  const trimmed = value.trim();
  const shownError = localError ?? error;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!trimmed) {
      setLocalError("Give the board a name first.");
      inputRef.current?.focus();
      return;
    }
    if (trimmed.length > 120) {
      setLocalError("Board names can be at most 120 characters.");
      return;
    }
    setLocalError(null);
    onSubmit(trimmed);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <div className="dialog-actions">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="name-dialog-form" className="btn btn--primary" disabled={busy}>
            {busy ? "Saving…" : confirmLabel}
          </button>
        </div>
      }
    >
      <form id="name-dialog-form" onSubmit={submit}>
        <label className="field">
          <span className="field__label">Board name</span>
          <input
            ref={inputRef}
            className={`text-input ${shownError ? "text-input--invalid" : ""}`}
            value={value}
            maxLength={140}
            onChange={(event) => {
              setValue(event.target.value);
              setLocalError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              }
            }}
            aria-invalid={Boolean(shownError)}
            aria-describedby={shownError ? "name-dialog-error" : undefined}
            disabled={busy}
          />
        </label>
        {shownError && (
          <p id="name-dialog-error" className="field__error" role="alert">
            {shownError}
          </p>
        )}
      </form>
    </Dialog>
  );
}
