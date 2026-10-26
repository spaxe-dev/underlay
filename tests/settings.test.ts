import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  backgroundFor,
  formatBytes,
  isDarkBackground,
  nextBoardName,
  normalizeSettings,
  safeFilename,
  sanitizeAppState,
  sortBoards,
  themeForNewBoard,
} from "../src/lib/settings";
import type { BoardSummary } from "../src/types";

function summary(id: string, name: string, updatedAt: string): BoardSummary {
  return {
    id,
    name,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
    elementCount: 0,
    sizeBytes: 100,
  };
}

describe("normalizeSettings", () => {
  it("falls back to defaults for missing or malformed values", () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings("nonsense")).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({
        theme: "purple",
        defaultBackground: "lava",
        stickyColor: "neon",
        closeToTray: "yes",
        lastBoardId: 42,
      }),
    ).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps valid settings and a last board id", () => {
    expect(
      normalizeSettings({
        theme: "dark",
        defaultBackground: "slate",
        stickyColor: "mint",
        closeToTray: false,
        lastBoardId: "board-1",
        startupSurface: "canvas",
      }),
    ).toEqual({
      schemaVersion: 1,
      theme: "dark",
      defaultBackground: "slate",
      stickyColor: "mint",
      closeToTray: false,
      lastBoardId: "board-1",
      startupSurface: "canvas",
    });
  });

  it("defaults to the dark night canvas and a normal window", () => {
    expect(DEFAULT_SETTINGS.theme).toBe("dark");
    expect(DEFAULT_SETTINGS.defaultBackground).toBe("slate");
    expect(DEFAULT_SETTINGS.startupSurface).toBe("window");
    expect(normalizeSettings({ startupSurface: "elsewhere" }).startupSurface).toBe(
      "window",
    );
  });
});

describe("safeFilename", () => {
  it("replaces Windows-reserved characters and control characters", () => {
    expect(safeFilename('plan: "q3" <draft> | v1?*')).toBe(
      "plan- -q3- -draft- - v1--",
    );
    expect(safeFilename("line\u0001break\u001f")).toBe("line-break-");
  });

  it("trims trailing dots and spaces", () => {
    expect(safeFilename("  notes...  ")).toBe("notes");
  });

  it("limits length and falls back for an empty result", () => {
    expect(safeFilename("a".repeat(200)).length).toBe(90);
    expect(safeFilename("...", "untitled")).toBe("untitled");
  });
});

describe("board helpers", () => {
  it("sorts the most recently updated boards first", () => {
    const sorted = sortBoards([
      summary("a", "A", "2026-01-01T00:00:00.000Z"),
      summary("b", "B", "2026-02-01T00:00:00.000Z"),
      summary("c", "C", "2025-12-01T00:00:00.000Z"),
    ]);
    expect(sorted.map((board) => board.id)).toEqual(["b", "a", "c"]);
  });

  it("picks the next untitled board name", () => {
    expect(nextBoardName([])).toBe("My first board");
    expect(nextBoardName([summary("a", "Work", "2026-01-01T00:00:00.000Z")])).toBe(
      "Untitled board 1",
    );
    expect(
      nextBoardName([
        summary("a", "Untitled board 1", "2026-01-01T00:00:00.000Z"),
        summary("b", "Untitled board 2", "2026-01-01T00:00:00.000Z"),
      ]),
    ).toBe("Untitled board 3");
  });

  it("maps backgrounds to colors and theme defaults", () => {
    expect(backgroundFor("paper")).toBe("#F7F3EA");
    expect(backgroundFor("slate")).toBe("#101522");
    expect(themeForNewBoard(DEFAULT_SETTINGS)).toBe("#101522");
    expect(isDarkBackground("#101522")).toBe(true);
    expect(isDarkBackground("#1E2023")).toBe(true);
    expect(isDarkBackground("#F7F3EA")).toBe(false);
    expect(isDarkBackground("not-a-color")).toBe(false);
  });

  it("formats byte counts", () => {
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("sanitizeAppState", () => {
  it("keeps viewport numbers and a plain zoom", () => {
    expect(
      sanitizeAppState({
        scrollX: 12,
        scrollY: -8,
        zoom: 1.5,
        viewBackgroundColor: "#EDF2EF",
      }),
    ).toEqual({
      scrollX: 12,
      scrollY: -8,
      zoom: 1.5,
      viewBackgroundColor: "#EDF2EF",
    });
  });

  it("unwraps Excalidraw's zoom object", () => {
    const result = sanitizeAppState({ zoom: { value: 0.75 } });
    expect(result.zoom).toBe(0.75);
  });

  it("discards invalid numbers, zoom bounds and long colors", () => {
    expect(
      sanitizeAppState({
        scrollX: Number.NaN,
        scrollY: Number.POSITIVE_INFINITY,
        zoom: 0,
        viewBackgroundColor: "x".repeat(65),
      }),
    ).toEqual({});
  });

  it("ignores arrays and primitives", () => {
    expect(sanitizeAppState(null)).toEqual({});
    expect(sanitizeAppState([])).toEqual({});
    expect(sanitizeAppState("nope")).toEqual({});
  });
});
