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

export interface BoardStore {
  readonly kind: "tauri" | "browser";
  readSettings(): Promise<unknown>;
  writeSettings(settings: Settings): Promise<void>;
  listBoards(): Promise<BoardSummary[]>;
  loadBoard(id: string): Promise<LoadedBoard>;
  saveBoard(board: BoardFile): Promise<SavedBoard>;
  createBoard(name: string, appState: Record<string, unknown>): Promise<BoardFile>;
  renameBoard(id: string, name: string): Promise<BoardFile>;
  duplicateBoard(id: string): Promise<BoardFile>;
  deleteBoard(id: string): Promise<string>;
  importBoard(): Promise<BoardFile | null>;
  exportBoard(
    id: string,
    format: ExportFormat,
    suggestedName: string,
  ): Promise<string | null>;
  exportImage(blob: Blob, suggestedName: string): Promise<string | null>;
  getStorageInfo(): Promise<StorageInfo>;
  getAppInfo(): Promise<AppInfo>;
  revealDataDir(): Promise<void>;
  log(level: "info" | "warn" | "error", message: string): Promise<void>;
}
