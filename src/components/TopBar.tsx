import type { SaveUiState, ThemeMode } from "../types";
import { formatClock } from "../lib/settings";
import { Brand } from "./Logo";
import { Icon } from "./Icon";

interface TopBarProps {
  boardName: string;
  saveState: SaveUiState;
  theme: ThemeMode;
  desktopAvailable: boolean;
  browserPreview: boolean;
  onOpenBoards: () => void;
  onAddSticky: () => void;
  onActivateHighlighter: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onToggleDesktop: () => void;
  onRetrySave: () => void;
}

function SaveIndicator({
  state,
  onRetry,
}: {
  state: SaveUiState;
  onRetry: () => void;
}) {
  if (state.kind === "error") {
    return (
      <button
        type="button"
        className="save-pill save-pill--error"
        onClick={onRetry}
        title={state.message}
      >
        <span className="save-pill__dot" aria-hidden="true" />
        Save failed · Retry
      </button>
    );
  }
  if (state.kind === "saving") {
    return (
      <span className="save-pill save-pill--saving" role="status">
        <span className="save-pill__dot" aria-hidden="true" />
        Saving…
      </span>
    );
  }
  if (state.kind === "dirty") {
    return (
      <span className="save-pill save-pill--dirty" role="status">
        <span className="save-pill__dot" aria-hidden="true" />
        Unsaved changes
      </span>
    );
  }
  const label =
    state.kind === "saved" ? `Saved ${formatClock(state.at)}` : "Saved locally";
  return (
    <span className="save-pill" role="status">
      <span className="save-pill__dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function TopBar({
  boardName,
  saveState,
  theme,
  desktopAvailable,
  browserPreview,
  onOpenBoards,
  onAddSticky,
  onActivateHighlighter,
  onToggleTheme,
  onOpenSettings,
  onToggleDesktop,
  onRetrySave,
}: TopBarProps) {
  return (
    <header className="topbar">
      <div className="topbar__left">
        <Brand />
        {browserPreview && (
          <span
            className="preview-chip"
            title="Browser preview: boards are stored in this browser's local storage."
          >
            Preview
          </span>
        )}
        <span className="topbar__divider" aria-hidden="true" />
        <button
          type="button"
          className="board-title"
          onClick={onOpenBoards}
          title="Open the board library"
        >
          <span className="board-title__name">{boardName}</span>
          <Icon name="chevron-down" size={15} />
        </button>
        <SaveIndicator state={saveState} onRetry={onRetrySave} />
      </div>
      <div className="topbar__right">
        <button
          type="button"
          className="btn btn--primary topbar__sticky"
          onClick={onAddSticky}
          title="Add a sticky note to the middle of the view"
        >
          <Icon name="sticky" size={17} />
          <span>Sticky note</span>
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onActivateHighlighter}
          aria-label="Activate highlighter"
          title="Highlighter — translucent freehand mark"
        >
          <Icon name="highlighter" size={18} />
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "Use light theme" : "Use dark theme"}
          title={theme === "dark" ? "Use light theme" : "Use dark theme"}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>
        {desktopAvailable && (
          <button
            type="button"
            className="icon-button"
            onClick={onToggleDesktop}
            aria-label="Open the desktop canvas"
            title="Desktop canvas behind icons · Ctrl+Alt+W"
          >
            <Icon name="monitor" size={18} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          onClick={onOpenSettings}
          aria-label="Open settings"
          title="Settings · Ctrl+,"
        >
          <Icon name="settings" size={18} />
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onOpenBoards}
          aria-label="Open boards"
          title="Boards"
        >
          <Icon name="boards" size={18} />
        </button>
      </div>
    </header>
  );
}
