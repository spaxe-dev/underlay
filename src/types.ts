export type ThemeMode = "light" | "dark";
export type BoardBackground = "paper" | "white" | "mist" | "blueprint" | "slate";
export type StickyColor = "butter" | "mint" | "rose" | "lavender" | "sky";
export type StartupSurface = "window" | "tray" | "canvas";

export interface Settings {
  schemaVersion: 1;
  theme: ThemeMode;
  defaultBackground: BoardBackground;
  stickyColor: StickyColor;
  closeToTray: boolean;
  lastBoardId: string | null;
  startupSurface: StartupSurface;
}

export interface SceneElement {
  id: string;
  type: string;
  isDeleted?: boolean;
  [key: string]: unknown;
}

export interface Scene {
  elements: SceneElement[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

export interface BoardFile {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  scene: Scene;
}

export interface BoardSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  elementCount: number;
  sizeBytes: number;
}

export interface LoadedBoard {
  board: BoardFile;
  recoveredFrom: string | null;
}

export interface SavedBoard {
  updatedAt: string;
  backupPath: string | null;
}

export interface StorageInfo {
  dataRoot: string;
  boardCount: number;
  backupCount: number;
  trashCount: number;
  boardBytes: number;
  schemaVersion: number;
}

export interface AppInfo {
  version: string;
  identifier: string;
  dataRoot: string;
  logPath: string;
}

export interface WindowStatus {
  desktopMode: boolean;
  clickThrough: boolean;
  visible: boolean;
  minimized: boolean;
}

export interface SurfaceMonitor {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  dpi: number;
}

export type IconGeometryState = "pending" | "ready" | "unavailable";

export interface DesktopSurfaceStatus {
  supported: boolean;
  attached: boolean;
  interactive: boolean;
  keyboardFocus: boolean;
  iconGeometry: IconGeometryState;
  monitor: SurfaceMonitor | null;
  error: string | null;
  warning: string | null;
  disabled: boolean;
}

export type ExportFormat = "underlay" | "excalidraw";

export type SaveUiState =
  | { kind: "idle" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "error"; message: string };
