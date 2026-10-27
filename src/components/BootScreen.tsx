import { Logo } from "./Logo";
import { Icon } from "./Icon";

interface BootScreenProps {
  error: string | null;
  onRetry: () => void;
}

export function BootScreen({ error, onRetry }: BootScreenProps) {
  return (
    <div className="boot-screen">
      <div className="boot-screen__panel">
        <Logo size={44} />
        <h1 className="boot-screen__title">Underlay</h1>
        {error ? (
          <>
            <p className="boot-screen__message" role="alert">
              {error}
            </p>
            <button type="button" className="btn btn--primary" onClick={onRetry}>
              <Icon name="refresh" size={16} />
              Try again
            </button>
            <p className="boot-screen__hint">
              Your board files have not been deleted. Check the Underlay data
              folder and the log for details.
            </p>
          </>
        ) : (
          <p className="boot-screen__message boot-screen__message--loading">
            <span className="spinner" aria-hidden="true" />
            Opening your canvas…
          </p>
        )}
      </div>
    </div>
  );
}
