import { invoke, isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { BoardStore } from "./BoardStore";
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
import { safeFilename } from "../lib/settings";

export function isTauriRuntime(): boolean {
  try {
    return typeof window !== "undefined" && isTauri();
  } catch {
    return false;
  }
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return "An unexpected error occurred.";
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export class TauriBoardStore implements BoardStore {
  readonly kind = "tauri" as const;
  private infoPromise: Promise<AppInfo> | null = null;

  private appInfo(): Promise<AppInfo> {
    if (!this.infoPromise) {
      this.infoPromise = invoke<AppInfo>("get_app_info");
    }
    return this.infoPromise;
  }

  private async exportPath(filename: string): Promise<string> {
    const info = await this.appInfo();
    const root = info.dataRoot.replace(/[\\/]+$/, "");
    return `${root}\\exports\\${filename}`;
  }

  readSettings(): Promise<unknown> {
    return invoke<unknown>("read_settings");
  }

  writeSettings(settings: Settings): Promise<void> {
    return invoke<void>("write_settings", { settings });
  }

  listBoards(): Promise<BoardSummary[]> {
    return invoke<BoardSummary[]>("list_boards");
  }

  loadBoard(id: string): Promise<LoadedBoard> {
    return invoke<LoadedBoard>("load_board", { id });
  }

  saveBoard(board: BoardFile): Promise<SavedBoard> {
    return invoke<SavedBoard>("save_board", { board });
  }

  createBoard(name: string, appState: Record<string, unknown>): Promise<BoardFile> {
    return invoke<BoardFile>("create_board", { name, appState });
  }

  renameBoard(id: string, name: string): Promise<BoardFile> {
    return invoke<BoardFile>("rename_board", { id, name });
  }

  duplicateBoard(id: string): Promise<BoardFile> {
    return invoke<BoardFile>("duplicate_board", { id });
  }

  deleteBoard(id: string): Promise<string> {
    return invoke<string>("delete_board", { id });
  }

  async importBoard(): Promise<BoardFile | null> {
    const picked = await open({
      multiple: false,
      directory: false,
      title: "Import a board into Underlay",
      filters: [
        {
          name: "Underlay or Excalidraw board",
          extensions: ["underlay", "vanvas", "json", "excalidraw"],
        },
      ],
    });
    if (!picked) return null;
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return null;
    return invoke<BoardFile>("import_board", { path, name: null });
  }

  async exportBoard(
    id: string,
    format: ExportFormat,
    suggestedName: string,
  ): Promise<string | null> {
    const extension = format === "excalidraw" ? "excalidraw" : "underlay";
    const filename = `${safeFilename(suggestedName)}.${extension}`;
    const destination = await save({
      title: format === "excalidraw" ? "Export Excalidraw scene" : "Export Underlay board",
      defaultPath: await this.exportPath(filename),
      filters: [
        {
          name: format === "excalidraw" ? "Excalidraw scene" : "Underlay board",
          extensions: [extension],
        },
      ],
    });
    if (!destination) return null;
    return invoke<string>("export_board", { id, destination, format });
  }

  async exportImage(blob: Blob, suggestedName: string): Promise<string | null> {
    const filename = `${safeFilename(suggestedName)}.png`;
    const destination = await save({
      title: "Export board as image",
      defaultPath: await this.exportPath(filename),
      filters: [{ name: "PNG image", extensions: ["png"] }],
    });
    if (!destination) return null;
    const contentsBase64 = await blobToBase64(blob);
    return invoke<string>("write_export_bytes", { destination, contentsBase64 });
  }

  getStorageInfo(): Promise<StorageInfo> {
    return invoke<StorageInfo>("get_storage_info");
  }

  getAppInfo(): Promise<AppInfo> {
    return this.appInfo();
  }

  revealDataDir(): Promise<void> {
    return invoke<void>("reveal_data_dir");
  }

  log(level: "info" | "warn" | "error", message: string): Promise<void> {
    return invoke<void>("log_frontend", { level, message }).catch(() => undefined);
  }
}
