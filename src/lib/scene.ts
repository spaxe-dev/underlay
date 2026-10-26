import {
  convertToExcalidrawElements,
  getSceneVersion,
} from "@excalidraw/excalidraw";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import type {
  BoardFile,
  Scene,
  SceneElement,
  StickyColor,
} from "../types";
import { STICKY_PALETTES, sanitizeAppState } from "./settings";

export const STICKY_SIZE = { width: 232, height: 176 };

export interface StickyPlacement {
  sceneX: number;
  sceneY: number;
  color: StickyColor;
  text?: string;
}

export function makeStickyNote({
  sceneX,
  sceneY,
  color,
  text = "New note",
}: StickyPlacement): OrderedExcalidrawElement[] {
  const palette = STICKY_PALETTES[color] ?? STICKY_PALETTES.butter;
  return convertToExcalidrawElements([
    {
      type: "rectangle",
      x: Math.round(sceneX - STICKY_SIZE.width / 2),
      y: Math.round(sceneY - STICKY_SIZE.height / 2),
      width: STICKY_SIZE.width,
      height: STICKY_SIZE.height,
      strokeColor: palette.border,
      backgroundColor: palette.fill,
      fillStyle: "solid",
      strokeWidth: 1,
      roughness: 1,
      roundness: { type: 3 },
      label: {
        text,
        fontSize: 20,
        textAlign: "center",
        verticalAlign: "middle",
        strokeColor: palette.ink,
      },
    },
  ]);
}

export function sceneSignature(
  elements: readonly ExcalidrawElement[],
  background: string,
  files: BinaryFiles,
): string {
  const fileStamp = Object.entries(files)
    .map(([id, file]) => `${id}:${typeof file?.dataURL === "string" ? file.dataURL.length : 0}`)
    .sort()
    .join(",");
  return `${getSceneVersion(elements)}|${background}|${fileStamp}`;
}

export function savedBackground(scene: Scene, fallback: string): string {
  const value = scene.appState.viewBackgroundColor;
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function zoomValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const nested = (value as Record<string, unknown>).value;
    if (typeof nested === "number" && Number.isFinite(nested) && nested > 0) {
      return nested;
    }
  }
  return null;
}

export function hasSavedViewport(scene: Scene): boolean {
  const { scrollX, scrollY, zoom } = scene.appState;
  return (
    typeof scrollX === "number" &&
    Number.isFinite(scrollX) &&
    typeof scrollY === "number" &&
    Number.isFinite(scrollY) &&
    zoomValue(zoom) !== null
  );
}

export function toInitialData(
  board: BoardFile,
  fallbackBackground: string,
): ExcalidrawInitialDataState {
  const background = savedBackground(board.scene, fallbackBackground);
  const sceneEmpty = board.scene.elements.every(
    (element) => element.isDeleted === true,
  );
  const savedState = sanitizeAppState(board.scene.appState);
  const zoom = typeof savedState.zoom === "number" ? savedState.zoom : null;
  const appState = {
    ...savedState,
    ...(zoom !== null ? { zoom: { value: zoom } } : {}),
    viewBackgroundColor: background,
    showWelcomeScreen: sceneEmpty,
  };
  return {
    elements: board.scene.elements as unknown as ExcalidrawElement[],
    appState: appState as unknown as ExcalidrawInitialDataState["appState"],
    files: board.scene.files as unknown as BinaryFiles,
    scrollToContent: !hasSavedViewport(board.scene),
  };
}

export function sceneFromCanvas(
  board: BoardFile,
  elements: readonly OrderedExcalidrawElement[],
  appState: AppState,
  files: BinaryFiles,
  fallbackBackground: string,
): BoardFile {
  return {
    ...board,
    scene: {
      elements: elements as unknown as SceneElement[],
      appState: {
        ...sanitizeAppState(appState),
        viewBackgroundColor:
          typeof appState.viewBackgroundColor === "string"
            ? appState.viewBackgroundColor
            : fallbackBackground,
      },
      files: files as unknown as Record<string, unknown>,
    },
  };
}

export function centerOfViewport(appState: AppState): { x: number; y: number } {
  const zoom = zoomValue(appState.zoom) ?? 1;
  return {
    x: (appState.width / 2 - appState.scrollX) / zoom,
    y: (appState.height / 2 - appState.scrollY) / zoom,
  };
}

export function initialBoardAppState(
  background: string,
): Record<string, unknown> {
  return { viewBackgroundColor: background };
}
