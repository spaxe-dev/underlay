import type { IconGeometryState } from "../types";
import { Icon } from "./Icon";

interface SurfaceHintProps {
  interactive: boolean;
  iconGeometry: IconGeometryState;
  warning: string | null;
  busy: boolean;
  onReturn: () => void;
  onToggleInteractive: () => void;
  onOpenBoards: () => void;
}

export function SurfaceHint({
  interactive,
  iconGeometry,
  warning,
  busy,
  onReturn,
  onToggleInteractive,
  onOpenBoards,
}: SurfaceHintProps) {
  const shellFallback = iconGeometry === "unavailable";

  if (!interactive) {
    return (
      <div
        className="desktop-hint desktop-hint--passive"
        role="status"
        title={warning ?? undefined}
      >
        <span className="desktop-hint__dot" aria-hidden="true" />
        <span className="desktop-hint__label">Desktop canvas paused</span>
        <span className="desktop-hint__keys">
          Click icons and apps freely · Ctrl+Alt+X resumes editing
        </span>
      </div>
    );
  }

  return (
    <div className="desktop-hint" role="status" title={warning ?? undefined}>
      <span
        className={`desktop-hint__dot ${
          shellFallback || warning ? "desktop-hint__dot--warn" : ""
        }`}
        aria-hidden="true"
      />
      <span className="desktop-hint__label">Desktop canvas</span>
      <span className="desktop-hint__keys">
        Right-click for Underlay · Alt+right-click for Windows
      </span>
      <div className="desktop-hint__actions">
        <button type="button" className="desktop-hint__button" onClick={onOpenBoards}>
          <Icon name="boards" size={15} />
          Boards
        </button>
        <button
          type="button"
          className="desktop-hint__button"
          onClick={onToggleInteractive}
          disabled={busy}
          title="Pause canvas editing so every click goes to icons and apps"
        >
          <Icon name="lock" size={15} />
          Pause
        </button>
        <button
          type="button"
          className="desktop-hint__button desktop-hint__button--exit"
          onClick={onReturn}
          disabled={busy}
        >
          <Icon name="chevron-down" size={15} />
          Window
        </button>
      </div>
    </div>
  );
}
