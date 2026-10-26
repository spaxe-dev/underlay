export type SaveQueueStatus =
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "error"; message: string };

export interface SaveQueue {
  request: () => void;
  flush: () => Promise<void>;
  dispose: () => void;
  hasPending: () => boolean;
}

export interface SaveQueueOptions {
  save: () => Promise<void>;
  onStatus: (status: SaveQueueStatus) => void;
  delayMs?: number;
  now?: () => Date;
}

/**
 * Debounces autosaves and serializes them so a slow write can never race a
 * newer one. A failed autosave stays visible as an error; flush() surfaces the
 * failure so callers such as the window-close handshake can refuse to close.
 */
export function createSaveQueue(options: SaveQueueOptions): SaveQueue {
  const delayMs = options.delayMs ?? 700;
  const now = options.now ?? (() => new Date());
  let pending = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;

  const run = (): Promise<void> => {
    if (inFlight) {
      return inFlight.then(() => (pending ? run() : undefined));
    }
    if (!pending || disposed) {
      return Promise.resolve();
    }
    pending = false;
    options.onStatus({ kind: "saving" });
    const task = (async () => {
      try {
        await options.save();
        if (!disposed && !pending) {
          options.onStatus({ kind: "saved", at: now() });
        }
      } catch (error) {
        // Keep the save dirty so flush() (window close, manual retry) can try
        // again. Autosave deliberately does not retry in a loop.
        if (!disposed) pending = true;
        if (!disposed) {
          options.onStatus({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
        throw error;
      } finally {
        inFlight = null;
      }
    })();
    inFlight = task;
    return task;
  };

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    request() {
      if (disposed) return;
      pending = true;
      clearTimer();
      timer = setTimeout(() => {
        timer = undefined;
        void run().catch(() => {
          // The error is reported through onStatus; autosave must not produce
          // an unhandled rejection.
        });
      }, delayMs);
    },
    async flush() {
      clearTimer();
      if (inFlight) {
        await inFlight;
      }
      while (pending && !disposed) {
        await run();
      }
    },
    dispose() {
      disposed = true;
      pending = false;
      clearTimer();
    },
    hasPending() {
      return pending || inFlight !== null;
    },
  };
}
