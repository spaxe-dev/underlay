import { describe, expect, it } from "vitest";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import {
  STICKY_SIZE,
  centerOfViewport,
  hasSavedViewport,
  makeStickyNote,
  savedBackground,
  sceneFromCanvas,
  sceneSignature,
  toInitialData,
} from "../src/lib/scene";
import { STICKY_PALETTES } from "../src/lib/settings";
import type { BoardFile } from "../src/types";

function makeBoard(overrides: Partial<BoardFile> = {}): BoardFile {
  return {
    schemaVersion: 1,
    id: "board-1",
    name: "Test board",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scene: { elements: [], appState: {}, files: {} },
    ...overrides,
  };
}

describe("makeStickyNote", () => {
  it("centers a rounded rectangle on the requested scene point", () => {
    const elements = makeStickyNote({
      sceneX: 120,
      sceneY: 80,
      color: "butter",
    });
    const rectangle = elements.find((element) => element.type === "rectangle");
    expect(rectangle).toMatchObject({
      x: 120 - STICKY_SIZE.width / 2,
      y: 80 - STICKY_SIZE.height / 2,
      width: STICKY_SIZE.width,
      height: STICKY_SIZE.height,
      backgroundColor: STICKY_PALETTES.butter.fill,
      strokeColor: STICKY_PALETTES.butter.border,
      fillStyle: "solid",
    });
  });

  it("attaches an editable label in the palette ink color", () => {
    const elements = makeStickyNote({
      sceneX: 0,
      sceneY: 0,
      color: "mint",
      text: "Remember this",
    });
    const rectangle = elements.find((element) => element.type === "rectangle");
    const label = elements.find((element) => element.type === "text");
    expect(label?.text).toBe("Remember this");
    expect(label?.containerId).toBe(rectangle?.id);
    expect(label?.strokeColor).toBe(STICKY_PALETTES.mint.ink);
  });
});

describe("viewport helpers", () => {
  it("computes the scene point at the viewport center for a zoom object", () => {
    const appState = {
      width: 1000,
      height: 600,
      scrollX: -200,
      scrollY: 100,
      zoom: { value: 2 },
    } as unknown as AppState;
    expect(centerOfViewport(appState)).toEqual({ x: 350, y: 100 });
  });

  it("accepts a numeric zoom too", () => {
    const appState = {
      width: 800,
      height: 400,
      scrollX: 0,
      scrollY: 0,
      zoom: 0.5,
    } as unknown as AppState;
    expect(centerOfViewport(appState)).toEqual({ x: 800, y: 400 });
  });

  it("detects saved numeric and object viewports", () => {
    expect(
      hasSavedViewport({
        elements: [],
        files: {},
        appState: { scrollX: 10, scrollY: 20, zoom: 1 },
      }),
    ).toBe(true);
    expect(
      hasSavedViewport({
        elements: [],
        files: {},
        appState: { scrollX: 10, scrollY: 20, zoom: { value: 1.5 } },
      }),
    ).toBe(true);
    expect(
      hasSavedViewport({ elements: [], files: {}, appState: { scrollX: 10 } }),
    ).toBe(false);
    expect(
      hasSavedViewport({
        elements: [],
        files: {},
        appState: { scrollX: 10, scrollY: 20, zoom: 0 },
      }),
    ).toBe(false);
  });

  it("falls back when a board has no saved background", () => {
    expect(savedBackground(makeBoard().scene, "#F7F3EA")).toBe("#F7F3EA");
    expect(
      savedBackground(
        makeBoard({ scene: { elements: [], files: {}, appState: { viewBackgroundColor: "#EDF2EF" } } })
          .scene,
        "#F7F3EA",
      ),
    ).toBe("#EDF2EF");
  });
});

describe("toInitialData", () => {
  it("converts a saved numeric zoom into Excalidraw's zoom object", () => {
    const board = makeBoard({
      scene: {
        elements: [makeStickyNote({ sceneX: 0, sceneY: 0, color: "sky" })[0] as never],
        appState: {
          scrollX: 30,
          scrollY: -12,
          zoom: 1.25,
          viewBackgroundColor: "#EDF2EF",
        },
        files: {},
      },
    });

    const data = toInitialData(board, "#F7F3EA");
    expect(data.scrollToContent).toBe(false);
    expect(data.appState?.scrollX).toBe(30);
    expect(data.appState?.scrollY).toBe(-12);
    expect(data.appState?.zoom).toEqual({ value: 1.25 });
    expect(data.appState?.viewBackgroundColor).toBe("#EDF2EF");
    expect(data.appState?.showWelcomeScreen).toBe(false);
  });

  it("shows the welcome screen for an empty or fully deleted board", () => {
    expect(toInitialData(makeBoard(), "#F7F3EA").appState?.showWelcomeScreen).toBe(
      true,
    );
    const deleted = makeBoard({
      scene: {
        elements: [
          makeStickyNote({ sceneX: 0, sceneY: 0, color: "rose" })[0] as never,
        ],
        appState: {},
        files: {},
      },
    });
    deleted.scene.elements[0].isDeleted = true;
    expect(toInitialData(deleted, "#F7F3EA").appState?.showWelcomeScreen).toBe(
      true,
    );
  });

  it("asks Excalidraw to fit content when no viewport was saved", () => {
    const data = toInitialData(makeBoard(), "#F7F3EA");
    expect(data.scrollToContent).toBe(true);
    expect(data.appState?.zoom).toBeUndefined();
  });
});

describe("sceneFromCanvas", () => {
  it("stores a plain numeric zoom and the live background", () => {
    const elements = makeStickyNote({
      sceneX: 40,
      sceneY: 40,
      color: "lavender",
    }) as unknown as OrderedExcalidrawElement[];
    const appState = {
      scrollX: 12,
      scrollY: 34,
      zoom: { value: 1.75 },
      viewBackgroundColor: "#1E2023",
    } as unknown as AppState;

    const result = sceneFromCanvas(
      makeBoard(),
      elements,
      appState,
      {} as BinaryFiles,
      "#F7F3EA",
    );

    expect(result.scene.elements).toHaveLength(elements.length);
    expect(result.scene.appState).toEqual({
      scrollX: 12,
      scrollY: 34,
      zoom: 1.75,
      viewBackgroundColor: "#1E2023",
    });
  });

  it("uses the fallback background when the canvas has none", () => {
    const result = sceneFromCanvas(
      makeBoard(),
      [] as OrderedExcalidrawElement[],
      { scrollX: 0, scrollY: 0, zoom: { value: 1 } } as unknown as AppState,
      {} as BinaryFiles,
      "#EDF2EF",
    );
    expect(result.scene.appState.viewBackgroundColor).toBe("#EDF2EF");
  });
});

describe("sceneSignature", () => {
  it("changes when elements, background or files change", () => {
    const elements = makeStickyNote({
      sceneX: 0,
      sceneY: 0,
      color: "butter",
    }) as unknown as ExcalidrawElement[];
    const base = sceneSignature(elements, "#F7F3EA", {});
    expect(sceneSignature(elements, "#F7F3EA", {})).toBe(base);
    expect(sceneSignature(elements, "#EDF2EF", {})).not.toBe(base);
    expect(
      sceneSignature(elements, "#F7F3EA", {
        file1: { dataURL: "data:image/png;base64,aaa" },
      } as unknown as BinaryFiles),
    ).not.toBe(base);

    const changed = elements.map((element) => ({
      ...element,
      version: element.version + 1,
      versionNonce: element.versionNonce + 1,
    }));
    expect(sceneSignature(changed, "#F7F3EA", {})).not.toBe(base);
  });

  it("changes when an element is soft-deleted so the deletion is saved", () => {
    const elements = makeStickyNote({
      sceneX: 0,
      sceneY: 0,
      color: "butter",
    }) as unknown as ExcalidrawElement[];
    const base = sceneSignature(elements, "#F7F3EA", {});
    const deleted = elements.map((element, index) =>
      index === 0
        ? {
            ...element,
            isDeleted: true,
            version: element.version + 1,
            versionNonce: element.versionNonce + 1,
          }
        : element,
    );
    expect(sceneSignature(deleted, "#F7F3EA", {})).not.toBe(base);
  });
});
