import { beforeEach, describe, expect, it } from "vitest";
import { BrowserBoardStore } from "../src/store/browserBoardStore";

const legacyBoard = {
  schemaVersion: 1,
  id: "legacy-board",
  name: "Legacy board",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  scene: { elements: [], appState: {}, files: {} },
};

beforeEach(() => {
  localStorage.clear();
});

describe("BrowserBoardStore storage identity", () => {
  it("reads and migrates legacy vanvas keys", async () => {
    localStorage.setItem("vanvas.boards.v1", JSON.stringify([legacyBoard]));
    localStorage.setItem("vanvas.settings.v1", JSON.stringify({ theme: "light" }));
    const store = new BrowserBoardStore();

    const boards = await store.listBoards();
    expect(boards.map((board) => board.id)).toEqual(["legacy-board"]);
    expect(await store.loadBoard("legacy-board")).toMatchObject({
      board: { name: "Legacy board" },
    });
    expect(await store.readSettings()).toEqual({ theme: "light" });
    expect(JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]")).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem("underlay.settings.v1") ?? "{}")).toEqual({
      theme: "light",
    });
  });

  it("writes new boards and settings under underlay keys", async () => {
    const store = new BrowserBoardStore();
    const created = await store.createBoard("New board", {});
    await store.writeSettings({ theme: "dark" } as never);

    const stored = JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]");
    expect(stored).toHaveLength(1);
    expect(stored[0].id).toBe(created.id);
    expect(localStorage.getItem("vanvas.boards.v1")).toBeNull();
    expect(JSON.parse(localStorage.getItem("underlay.settings.v1") ?? "{}")).toEqual({
      theme: "dark",
    });
  });
});
