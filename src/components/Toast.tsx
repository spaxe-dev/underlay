import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export type ToastTone = "info" | "success" | "error";

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastOptions {
  duration?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const counter = useRef(0);

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (message: string, tone: ToastTone = "info", options: ToastOptions = {}) => {
      counter.current += 1;
      const id = counter.current;
      const duration = options.duration ?? (tone === "error" ? 9000 : 4500);
      setToasts((current) => [
        ...current.slice(-3),
        {
          id,
          message,
          tone,
          actionLabel: options.actionLabel,
          onAction: options.onAction,
        },
      ]);
      const timer = setTimeout(() => dismiss(id), duration);
      timers.current.set(id, timer);
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((timer) => clearTimeout(timer));
      map.clear();
    };
  }, []);

  return { toasts, push, dismiss };
}

export function ToastViewport({
  toasts,
  dismiss,
}: {
  toasts: ToastItem[];
  dismiss: (id: number) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node || typeof node.showPopover !== "function") return;
    try {
      if (toasts.length === 0) {
        if (node.matches(":popover-open")) node.hidePopover();
        return;
      }
      if (!node.hasAttribute("popover")) {
        node.setAttribute("popover", "manual");
      }
      // Re-open so notifications stay above any modal dialog that is open.
      if (node.matches(":popover-open")) node.hidePopover();
      node.showPopover();
    } catch {
      // Popover support is an enhancement; the fixed viewport still works.
    }
  }, [toasts]);

  return (
    <div
      ref={viewportRef}
      className="toast-viewport"
      aria-live="polite"
      aria-relevant="additions"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast toast--${toast.tone}`}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          <span className="toast__mark" aria-hidden="true">
            {toast.tone === "error" ? "!" : toast.tone === "success" ? <Icon name="check" size={14} /> : "i"}
          </span>
          <p className="toast__message">{toast.message}</p>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="toast__action"
              onClick={() => {
                toast.onAction?.();
                dismiss(toast.id);
              }}
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            className="toast__close"
            onClick={() => dismiss(toast.id)}
            aria-label="Dismiss notification"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
