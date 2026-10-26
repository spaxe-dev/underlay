import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSaveQueue, type SaveQueueStatus } from "../src/lib/saveQueue";

describe("createSaveQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces repeated changes into one save", async () => {
    const save = vi.fn(async () => undefined);
    const statuses: SaveQueueStatus[] = [];
    const queue = createSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
      delayMs: 500,
    });

    queue.request();
    await vi.advanceTimersByTimeAsync(200);
    queue.request();
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses.map((status) => status.kind)).toEqual(["saving", "saved"]);
    queue.dispose();
  });

  it("flushes immediately and reports the save time", async () => {
    const at = new Date("2026-01-02T03:04:05.000Z");
    const save = vi.fn(async () => undefined);
    const statuses: SaveQueueStatus[] = [];
    const queue = createSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
      delayMs: 10_000,
      now: () => at,
    });

    queue.request();
    await queue.flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual([{ kind: "saving" }, { kind: "saved", at }]);
    expect(queue.hasPending()).toBe(false);
  });

  it("keeps a failed save dirty so a retry can write it", async () => {
    const save = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(undefined);
    const statuses: SaveQueueStatus[] = [];
    const queue = createSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
      delayMs: 10,
    });

    queue.request();
    await expect(queue.flush()).rejects.toThrow("disk full");
    expect(queue.hasPending()).toBe(true);
    expect(statuses.at(-1)).toEqual({ kind: "error", message: "disk full" });

    await queue.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(queue.hasPending()).toBe(false);
    expect(statuses.at(-1)?.kind).toBe("saved");
    queue.dispose();
  });

  it("does not announce saved while newer changes are pending", async () => {
    const statuses: SaveQueueStatus[] = [];
    const save = vi.fn(async () => {
      // A change that arrives while the first write is in flight.
      if (save.mock.calls.length === 1) queue.request();
    });
    const queue = createSaveQueue({
      save,
      onStatus: (status) => statuses.push(status),
      delayMs: 10,
    });

    queue.request();
    await vi.advanceTimersByTimeAsync(10);

    expect(save).toHaveBeenCalledTimes(1);
    expect(statuses.some((status) => status.kind === "saved")).toBe(false);
    expect(queue.hasPending()).toBe(true);

    await queue.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)?.kind).toBe("saved");
    queue.dispose();
  });

  it("serializes concurrent flushes and saves each requested revision", async () => {
    const order: string[] = [];
    const save = vi.fn(async () => {
      order.push("start");
      await Promise.resolve();
      order.push("end");
    });
    const queue = createSaveQueue({ save, onStatus: () => undefined });

    queue.request();
    const first = queue.flush();
    queue.request();
    const second = queue.flush();
    await Promise.all([first, second]);

    expect(save.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(order.slice(0, 4)).toEqual(["start", "end", "start", "end"]);
    queue.dispose();
  });

  it("ignores requests after disposal", async () => {
    const save = vi.fn(async () => undefined);
    const queue = createSaveQueue({ save, onStatus: () => undefined, delayMs: 10 });

    queue.request();
    queue.dispose();
    await vi.advanceTimersByTimeAsync(100);
    await queue.flush();

    expect(save).not.toHaveBeenCalled();
    expect(queue.hasPending()).toBe(false);
  });
});
