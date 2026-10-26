import { Icon } from "./Icon";

interface DesktopHintProps {
  clickThrough: boolean;
  busy: boolean;
  onExit: () => void;
  onToggleClickThrough: () => void;
  onOpenBoards: () => void;
}

export function DesktopHint({
  clickThrough,
  busy,
  onExit,
  onToggleClickThrough,
  onOpenBoards,
}: DesktopHintProps) {
  if (clickThrough) {
    return (
      <div className="desktop-hint desktop-hint--passive" role="status">
        <span className="desktop-hint__dot" aria-hidden="true" />
        <span className="desktop-hint__label">Click-through is on</span>
        <span className="desktop-hint__keys">Press Ctrl+Alt+X to click the canvas again</span>
      </div>
    );
  }

  return (
    <div className="desktop-hint" role="status">
      <span className="desktop-hint__dot" aria-hidden="true" />
      <span className="desktop-hint__label">Desktop mode</span>
      <span className="desktop-hint__keys">
        Ctrl+Alt+B hide · Ctrl+Alt+D exit
      </span>
      <div className="desktop-hint__actions">
        <button type="button" className="desktop-hint__button" onClick={onOpenBoards}>
          <Icon name="boards" size={15} />
          Boards
        </button>
        <button
          type="button"
          className="desktop-hint__button"
          onClick={onToggleClickThrough}
          disabled={busy}
          title="Let clicks pass through to apps and desktop icons underneath"
        >
          <Icon name="lock" size={15} />
          Click-through
        </button>
        <button type="button" className="desktop-hint__button desktop-hint__button--exit" onClick={onExit}>
          <Icon name="chevron-down" size={15} />
          Exit
        </button>
      </div>
    </div>
  );
}
