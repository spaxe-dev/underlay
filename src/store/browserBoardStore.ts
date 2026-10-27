import type {
  AppInfo,
  BoardFile,
  BoardSummary,
  ExportFormat,
  LoadedBoard,
  SavedBoard,
  Settings,
  StorageInfo,
} from "../types";
import type { BoardStore } from "./BoardStore";
import { safeFilename } from "../lib/settings";

const BOARDS_KEY = "underlay.boards.v1";
const SETTINGS_KEY = "underlay.settings.v1";
const LEGACY_BOARDS_KEY = "vanvas.boards.v1";
const LEGACY_SETTINGS_KEY = "vanvas.settings.v1";

function readStored(key: string, legacyKey: string): string | null {
  const current = localStorage.getItem(key);
  if (current !== null) return current;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy === null) return null;
  try {
    localStorage.setItem(key, legacy);
  } catch {
    // Storage may be full; the legacy copy still loads.
  }
  return legacy;
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `board-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readBoards(): BoardFile[] {
  const raw = readStored(BOARDS_KEY, LEGACY_BOARDS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("Board storage is not an array.");
    return parsed.filter((entry): entry is BoardFile => {
      return (
        isRecord(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string" &&
        isRecord(entry.scene) &&
        Array.isArray(entry.scene.elements)
      );
    });
  } catch (error) {
    throw new Error(
      `The browser preview's local board data could not be read: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function writeBoards(boards: BoardFile[]): void {
  try {
    localStorage.setItem(BOARDS_KEY, JSON.stringify(boards));
  } catch (error) {
    throw new Error(
      `Could not save in this browser (storage may be full): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function summarize(board: BoardFile): BoardSummary {
  return {
    id: board.id,
    name: board.name,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    elementCount: board.scene.elements.filter((element) => !element.isDeleted).length,
    sizeBytes: new Blob([JSON.stringify(board)]).size,
  };
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    input.addEventListener("change", () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    });
    input.addEventListener("cancel", () => {
      resolve(null);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

function importedBoard(value: unknown, fallbackName: string): BoardFile {
  if (!isRecord(value)) {
    throw new Error("That file is not an Underlay or Excalidraw board.");
  }
  const stamp = nowIso();
  if (typeof value.schemaVersion === "number" && isRecord(value.scene)) {
    const scene = value.scene;
    if (!Array.isArray(scene.elements)) {
      throw new Error("This Underlay board has no valid scene.");
    }
    return {
      schemaVersion: Number(value.schemaVersion),
      id: makeId(),
      name: typeof value.name === "string" ? value.name : fallbackName,
      createdAt: stamp,
      updatedAt: stamp,
      scene: {
        elements: scene.elements as BoardFile["scene"]["elements"],
        appState: isRecord(scene.appState) ? scene.appState : {},
        files: isRecord(scene.files) ? scene.files : {},
      },
    };
  }
  if (value.type === "excalidraw" && Array.isArray(value.elements)) {
    return {
      schemaVersion: 1,
      id: makeId(),
      name: fallbackName,
      createdAt: stamp,
      updatedAt: stamp,
      scene: {
        elements: value.elements as BoardFile["scene"]["elements"],
        appState: isRecord(value.appState) ? value.appState : {},
        files: isRecord(value.files) ? value.files : {},
      },
    };
  }
  throw new Error(
    "Unrecognized file. Choose an .underlay, legacy .vanvas, or .excalidraw board.",
  );
}

export class BrowserBoardStore implements BoardStore {
  readonly kind = "browser" as const;

  async readSettings(): Promise<unknown> {
    const raw = readStored(SETTINGS_KEY, LEGACY_SETTINGS_KEY);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return {};
    }
  }

  async writeSettings(settings: Settings): Promise<void> {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  async listBoards(): Promise<BoardSummary[]> {
    return readBoards()
      .map(summarize)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async loadBoard(id: string): Promise<LoadedBoard> {
    const board = readBoards().find((entry) => entry.id === id);
    if (!board) throw new Error("Board not found.");
    return { board, recoveredFrom: null };
  }

  async saveBoard(board: BoardFile): Promise<SavedBoard> {
    const boards = readBoards();
    const updated: BoardFile = {
      ...board,
      schemaVersion: 1,
      updatedAt: nowIso(),
    };
    const index = boards.findIndex((entry) => entry.id === board.id);
    if (index >= 0) boards[index] = updated;
    else boards.push(updated);
    writeBoards(boards);
    return { updatedAt: updated.updatedAt, backupPath: null };
  }

  async createBoard(name: string, appState: Record<string, unknown>): Promise<BoardFile> {
    const stamp = nowIso();
    const board: BoardFile = {
      schemaVersion: 1,
      id: makeId(),
      name: name.trim() || "Untitled board",
      createdAt: stamp,
      updatedAt: stamp,
      scene: { elements: [], appState, files: {} },
    };
    const boards = readBoards();
    boards.push(board);
    writeBoards(boards);
    return board;
  }

  async renameBoard(id: string, name: string): Promise<BoardFile> {
    const boards = readBoards();
    const board = boards.find((entry) => entry.id === id);
    if (!board) throw new Error("Board not found.");
    board.name = name.trim() || board.name;
    board.updatedAt = nowIso();
    writeBoards(boards);
    return board;
  }

  async duplicateBoard(id: string): Promise<BoardFile> {
    const boards = readBoards();
    const board = boards.find((entry) => entry.id === id);
    if (!board) throw new Error("Board not found.");
    const stamp = nowIso();
    const copy: BoardFile = {
      ...structuredClone(board),
      id: makeId(),
      name: `${board.name} (copy)`,
      createdAt: stamp,
      updatedAt: stamp,
    };
    boards.push(copy);
    writeBoards(boards);
    return copy;
  }

  async deleteBoard(id: string): Promise<string> {
    const boards = readBoards();
    const target = boards.find((entry) => entry.id === id);
    if (!target) throw new Error("Board not found.");
    writeBoards(boards.filter((entry) => entry.id !== id));
    return `Removed from browser storage: ${target.name}`;
  }

  async importBoard(): Promise<BoardFile | null> {
    const file = await pickFile(
      ".underlay,.vanvas,.json,.excalidraw,application/json",
    );
    if (!file) return null;
    const text = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("That file is not valid JSON.");
    }
    const fallbackName = file.name.replace(/\.[^.]+$/, "") || "Imported board";
    const board = importedBoard(parsed, fallbackName);
    const boards = readBoards();
    boards.push(board);
    writeBoards(boards);
    return board;
  }

  async exportBoard(
    id: string,
    format: ExportFormat,
    suggestedName: string,
  ): Promise<string | null> {
    const board = (await this.loadBoard(id)).board;
    const filename = `${safeFilename(suggestedName)}.${
      format === "excalidraw" ? "excalidraw" : "underlay"
    }`;
    const value =
      format === "excalidraw"
        ? {
            type: "excalidraw",
            version: 2,
            source: "underlay",
            elements: board.scene.elements,
            appState: board.scene.appState,
            files: board.scene.files,
          }
        : board;
    download(
      new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
      filename,
    );
    return filename;
  }

  async exportImage(blob: Blob, suggestedName: string): Promise<string | null> {
    const filename = `${safeFilename(suggestedName)}.png`;
    download(blob, filename);
    return filename;
  }

  async getStorageInfo(): Promise<StorageInfo> {
    const boards = readBoards();
    const bytes = new Blob([JSON.stringify(boards)]).size;
    return {
      dataRoot: "Browser local storage (development fallback)",
      boardCount: boards.length,
      backupCount: 0,
      trashCount: 0,
      boardBytes: bytes,
      schemaVersion: 1,
    };
  }

  async getAppInfo(): Promise<AppInfo> {
    return {
      version: "0.1.0 (web preview)",
      identifier: "com.underlay.desktop",
      dataRoot: "Browser local storage",
      logPath: "Browser console",
    };
  }

  async revealDataDir(): Promise<void> {
    // The browser preview has no folder to reveal.
  }

  async log(level: "info" | "warn" | "error", message: string): Promise<void> {
    const method = level === "error" ? "error" : level === "warn" ? "warn" : "log";
    console[method](`[underlay] ${message}`);
  }
}
