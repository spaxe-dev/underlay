import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  WelcomeScreen,
  exportToBlob,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { UnlistenFn } from "@tauri-apps/api/event";
import "@excalidraw/excalidraw/index.css";
import "./styles.css";
import type {
  AppInfo,
  BoardBackground,
  BoardFile,
  BoardSummary,
  DesktopSurfaceStatus,
  ExportFormat,
  LoadedBoard,
  SaveUiState,
  Settings,
  StorageInfo,
  WindowStatus,
} from "./types";
import { createBoardStore, errorMessage, isTauriRuntime } from "./store";
import type { BoardStore } from "./store/BoardStore";
import {
  DEFAULT_SETTINGS,
  backgroundFor,
  nextBoardName,
  normalizeSettings,
  sortBoards,
} from "./lib/settings";
import { createSaveQueue } from "./lib/saveQueue";
import {
  centerOfViewport,
  initialBoardAppState,
  makeStickyNote,
  savedBackground,
  sceneFromCanvas,
  sceneSignature,
  toInitialData,
} from "./lib/scene";
import {
  DESKTOP_EVENT,
  attachDesktopSurface,
  detachDesktopSurface,
  getDesktopSurfaceStatus,
  getHotkeyFailures,
  getWindowStatus,
  hideMainWindow,
  onDesktopEvent,
  onWindowCloseRequested,
  quitApp,
  readAutostart,
  setClickThrough,
  setDesktopMode,
  setDesktopSurfaceInteractive,
  syncWindowTheme,
  writeAutostart,
  type DesktopWheel,
} from "./lib/desktop";
import { TopBar } from "./components/TopBar";
import { BoardLibrary } from "./components/BoardLibrary";
import { SettingsDialog } from "./components/SettingsDialog";
import { DesktopHint } from "./components/DesktopHint";
import { SurfaceHint } from "./components/SurfaceHint";
import { BootScreen } from "./components/BootScreen";
import { NameDialog } from "./components/NameDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ToastViewport, useToasts } from "./components/Toast";
import { Icon } from "./components/Icon";
import { Logo } from "./components/Logo";

type BootState =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

const HIGHLIGHTER_STYLE = {
  strokeColor: "#FFD43B",
  strokeWidth: 24,
  opacity: 35,
} as const;

interface NameTarget {
  mode: "create" | "rename";
  boardId?: string;
  boardName?: string;
}

interface HitBox {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  isDeleted?: boolean;
  points?: readonly (readonly [number, number])[];
}

function elementContainsPoint(element: HitBox, x: number, y: number): boolean {
  if (element.isDeleted) return false;
  let minX = element.x;
  let minY = element.y;
  let maxX = element.x + element.width;
  let maxY = element.y + element.height;
  if (element.points && element.points.length > 0) {
    let localMinX = Number.POSITIVE_INFINITY;
    let localMinY = Number.POSITIVE_INFINITY;
    let localMaxX = Number.NEGATIVE_INFINITY;
    let localMaxY = Number.NEGATIVE_INFINITY;
    for (const point of element.points) {
      localMinX = Math.min(localMinX, point[0]);
      localMinY = Math.min(localMinY, point[1]);
      localMaxX = Math.max(localMaxX, point[0]);
      localMaxY = Math.max(localMaxY, point[1]);
    }
    minX = element.x + localMinX;
    minY = element.y + localMinY;
    maxX = element.x + localMaxX;
    maxY = element.y + localMaxY;
  }
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  let dx = x - centerX;
  let dy = y - centerY;
  if (element.angle) {
    const cos = Math.cos(-element.angle);
    const sin = Math.sin(-element.angle);
    const rotatedX = dx * cos - dy * sin;
    dy = dx * sin + dy * cos;
    dx = rotatedX;
  }
  const pad = 8;
  return (
    Math.abs(dx) <= (maxX - minX) / 2 + pad &&
    Math.abs(dy) <= (maxY - minY) / 2 + pad
  );
}

function recoveryLabel(value: string): string {
  if (value.includes("pending")) return "interrupted autosave";
  if (value.includes("backup")) return "backup copy";
  return "recovery copy";
}

export default function App() {
  const storeRef = useRef<BoardStore | null>(null);
  if (!storeRef.current) storeRef.current = createBoardStore();
  const store = storeRef.current;

  const [boot, setBoot] = useState<BootState>({ kind: "loading" });
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [activeBoard, setActiveBoard] = useState<BoardFile | null>(null);
  const activeBoardRef = useRef<BoardFile | null>(null);
  const [session, setSession] = useState(0);
  const [saveState, setSaveState] = useState<SaveUiState>({ kind: "idle" });
  const saveStateRef = useRef<SaveUiState>({ kind: "idle" });
  const excalidrawRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastSignatureRef = useRef("");
  const stickyCascadeRef = useRef(0);
  const settingsWritesRef = useRef<Promise<void>>(Promise.resolve());
  const closingRef = useRef(false);

  const [boardLibraryOpen, setBoardLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nameTarget, setNameTarget] = useState<NameTarget | null>(null);
  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BoardSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [boardBusy, setBoardBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [desktopAvailable] = useState(isTauriRuntime);
  const [windowStatus, setWindowStatus] = useState<WindowStatus | null>(null);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [surfaceStatus, setSurfaceStatus] = useState<DesktopSurfaceStatus | null>(null);
  const [surfaceBusy, setSurfaceBusy] = useState(false);
  const [canvasMenu, setCanvasMenu] = useState<{ x: number; y: number } | null>(null);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [hotkeyFailures, setHotkeyFailures] = useState<string[]>([]);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);

  const { toasts, push, dismiss } = useToasts();

  const reportError = useCallback(
    (context: string, error: unknown) => {
      const message = errorMessage(error);
      push(`${context}: ${message}`, "error", { duration: 10000 });
      void store.log("error", `${context}: ${message}`);
    },
    [push, store],
  );

  const persistSettings = useCallback(
    (next: Settings) => {
      settingsRef.current = next;
      setSettings(next);
      settingsWritesRef.current = settingsWritesRef.current.then(async () => {
        try {
          await store.writeSettings(next);
        } catch (error) {
          push(`Could not save settings: ${errorMessage(error)}`, "error", {
            duration: 8000,
          });
        }
      });
    },
    [push, store],
  );

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      persistSettings({ ...settingsRef.current, ...patch });
    },
    [persistSettings],
  );

  const activateBoard = useCallback(
    (loaded: LoadedBoard, currentSettings: Settings) => {
      const board = loaded.board;
      const background = savedBackground(
        board.scene,
        backgroundFor(currentSettings.defaultBackground),
      );
      activeBoardRef.current = board;
      lastSignatureRef.current = sceneSignature(
        board.scene.elements as unknown as Parameters<typeof sceneSignature>[0],
        background,
        board.scene.files as unknown as BinaryFiles,
      );
      setActiveBoard(board);
      setSession((value) => value + 1);
      setSaveState({ kind: "idle" });
      saveStateRef.current = { kind: "idle" };
      stickyCascadeRef.current = 0;
      document.title = `${board.name} — Underlay`;
      if (currentSettings.lastBoardId !== board.id) {
        persistSettings({ ...currentSettings, lastBoardId: board.id });
      }
    },
    [persistSettings],
  );

  const [saveQueue] = useState(() =>
    createSaveQueue({
      delayMs: 650,
      save: async () => {
        const board = activeBoardRef.current;
        const api = excalidrawRef.current;
        if (!board || !api) return;
        const allElements = api.getSceneElementsIncludingDeleted();
        const elements = allElements.filter((element) => !element.isDeleted);
        const appState = api.getAppState();
        const files = api.getFiles();
        const fallbackBackground = backgroundFor(
          settingsRef.current.defaultBackground,
        );
        const next = sceneFromCanvas(
          board,
          elements,
          appState,
          files,
          fallbackBackground,
        );
        const saved = await store.saveBoard(next);
        const savedBoard: BoardFile = { ...next, updatedAt: saved.updatedAt };
        activeBoardRef.current = savedBoard;
        // onChange reports elements including tombstones, so the baseline must
        // use the same set or deleting an element re-dirties the board forever.
        lastSignatureRef.current = sceneSignature(
          allElements,
          savedBackground(savedBoard.scene, fallbackBackground),
          files,
        );
        setActiveBoard((current) =>
          current && current.id === savedBoard.id ? savedBoard : current,
        );
        setBoards((current) =>
          sortBoards(
            current.map((summary) =>
              summary.id === savedBoard.id
                ? {
                    ...summary,
                    name: savedBoard.name,
                    updatedAt: saved.updatedAt,
                    elementCount: elements.length,
                  }
                : summary,
            ),
          ),
        );
      },
      onStatus: (status) => {
        saveStateRef.current = status;
        setSaveState(status);
      },
    }),
  );

  useEffect(() => {
    return () => saveQueue.dispose();
  }, [saveQueue]);

  const flushForClose = useCallback(async (): Promise<boolean> => {
    try {
      await saveQueue.flush();
      await settingsWritesRef.current;
      return true;
    } catch (error) {
      push(
        `Your latest changes could not be saved: ${errorMessage(
          error,
        )}. Underlay stayed open so nothing is lost.`,
        "error",
        { duration: 12000 },
      );
      return false;
    }
  }, [push, saveQueue]);

  const requestQuit = useCallback(async () => {
    if (closingRef.current) return;
    closingRef.current = true;
    try {
      const ok = await flushForClose();
      if (!ok) return;
      await quitApp();
    } catch (error) {
      reportError("Could not quit Underlay", error);
    } finally {
      closingRef.current = false;
    }
  }, [flushForClose, reportError]);

  const announceRecovery = useCallback(
    (loaded: LoadedBoard) => {
      if (!loaded.recoveredFrom) return;
      push(
        `Recovered “${loaded.board.name}” from a ${recoveryLabel(
          loaded.recoveredFrom,
        )}.`,
        "success",
        { duration: 9000 },
      );
    },
    [push],
  );

  const bootApp = useCallback(async () => {
    setBoot({ kind: "loading" });
    try {
      const loadedSettings = normalizeSettings(await store.readSettings());
      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);

      let list = await store.listBoards();
      let target: LoadedBoard | null = null;
      const failures: string[] = [];

      if (list.length === 0) {
        const created = await store.createBoard(
          nextBoardName(list),
          initialBoardAppState(
            backgroundFor(loadedSettings.defaultBackground),
          ),
        );
        target = { board: created, recoveredFrom: null };
      } else {
        const preferred = loadedSettings.lastBoardId;
        const ordered = [
          ...(preferred ? [preferred] : []),
          ...list.map((board) => board.id),
        ].filter((id, index, all) => all.indexOf(id) === index);

        for (const id of ordered) {
          try {
            target = await store.loadBoard(id);
            break;
          } catch (error) {
            failures.push(errorMessage(error));
          }
        }

        if (!target) {
          const created = await store.createBoard(
            nextBoardName(list),
            initialBoardAppState(
              backgroundFor(loadedSettings.defaultBackground),
            ),
          );
          target = { board: created, recoveredFrom: null };
          void store.log(
            "warn",
            `Could not open any existing board. Started a fresh board. ${failures.join(
              " | ",
            )}`,
          );
          push(
            "None of the existing boards could be opened, so Underlay started a fresh board. The old files have not been deleted.",
            "error",
            { duration: 12000 },
          );
        } else if (failures.length > 0) {
          void store.log("warn", `Skipped unreadable board(s): ${failures.join(" | ")}`);
        }
      }

      list = await store.listBoards();
      setBoards(list);
      activateBoard(target, loadedSettings);
      setBoot({ kind: "ready" });
      announceRecovery(target);
    } catch (error) {
      const message = errorMessage(error);
      setBoot({ kind: "error", message });
      void store.log("error", `Startup failed: ${message}`);
    }
  }, [activateBoard, announceRecovery, push, store]);

  useEffect(() => {
    void bootApp();
  }, [bootApp]);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    if (desktopAvailable) void syncWindowTheme(settings.theme);
  }, [settings.theme, desktopAvailable]);

  const openBoardLibrary = useCallback(async () => {
    setBoardLibraryOpen(true);
    try {
      setBoards(await store.listBoards());
    } catch (error) {
      reportError("Could not refresh the board list", error);
    }
  }, [reportError, store]);

  const refreshMeta = useCallback(async () => {
    try {
      const [storage, info] = await Promise.all([
        store.getStorageInfo(),
        store.getAppInfo(),
      ]);
      setStorageInfo(storage);
      setAppInfo(info);
    } catch (error) {
      reportError("Could not read storage details", error);
    }
    if (desktopAvailable) {
      setAutostart(await readAutostart());
      try {
        setHotkeyFailures(await getHotkeyFailures());
      } catch (error) {
        void store.log("warn", `Could not read hotkey status: ${errorMessage(error)}`);
      }
    }
  }, [desktopAvailable, reportError, store]);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    void refreshMeta();
  }, [refreshMeta]);

  const handleSceneChange = useCallback(
    (
      boardId: string,
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      const board = activeBoardRef.current;
      if (!board || board.id !== boardId) return;
      const background =
        typeof appState.viewBackgroundColor === "string"
          ? appState.viewBackgroundColor
          : backgroundFor(settingsRef.current.defaultBackground);
      const signature = sceneSignature(elements, background, files);
      if (signature === lastSignatureRef.current) return;
      const dirtyState: SaveUiState = { kind: "dirty" };
      saveStateRef.current = dirtyState;
      setSaveState((previous) =>
        previous.kind === "dirty" ? previous : dirtyState,
      );
      saveQueue.request();
    },
    [saveQueue],
  );

  const addSticky = useCallback(() => {
    const api = excalidrawRef.current;
    if (!api) return;
    const appState = api.getAppState();
    const center = centerOfViewport(appState);
    const step = stickyCascadeRef.current % 6;
    stickyCascadeRef.current += 1;
    const note = makeStickyNote({
      sceneX: center.x + (step - 2.5) * 22,
      sceneY: center.y + (step - 2.5) * 16,
      color: settingsRef.current.stickyColor,
    });
    const selection: Record<string, true> = {};
    for (const element of note) selection[element.id] = true;
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...note],
      appState: {
        selectedElementIds: selection,
        showWelcomeScreen: false,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    push("Sticky note added. Double-click it to type.", "info", {
      duration: 3000,
    });
  }, [push]);

  const activateHighlighter = useCallback(() => {
    const api = excalidrawRef.current;
    if (!api) return;
    api.updateScene({
      appState: {
        currentItemStrokeColor: HIGHLIGHTER_STYLE.strokeColor,
        currentItemStrokeWidth: HIGHLIGHTER_STYLE.strokeWidth,
        currentItemOpacity: HIGHLIGHTER_STYLE.opacity,
        currentItemStrokeStyle: "solid",
        showWelcomeScreen: false,
      },
    });
    api.setActiveTool({ type: "freedraw" });
    push("Highlighter ready — drag across the canvas to mark it.", "info", {
      duration: 2800,
    });
  }, [push]);

  const startDrawing = useCallback(() => {
    const api = excalidrawRef.current;
    if (!api) return;
    api.updateScene({
      appState: {
        currentItemStrokeColor:
          settingsRef.current.theme === "dark" ? "#e6e9f2" : "#1e1e1e",
        currentItemStrokeWidth: 2,
        currentItemOpacity: 100,
        currentItemStrokeStyle: "solid",
        showWelcomeScreen: false,
      },
    });
    api.setActiveTool({ type: "freedraw" });
    setCanvasMenu(null);
  }, []);

  const startText = useCallback(() => {
    const api = excalidrawRef.current;
    if (!api) return;
    api.setActiveTool({ type: "text" });
    setCanvasMenu(null);
  }, []);

  const openBoard = useCallback(
    async (id: string) => {
      if (id === activeBoardRef.current?.id) {
        setBoardLibraryOpen(false);
        return;
      }
      setBoardBusy(true);
      try {
        await saveQueue.flush();
        const loaded = await store.loadBoard(id);
        await saveQueue.flush();
        activateBoard(loaded, settingsRef.current);
        setBoardLibraryOpen(false);
        announceRecovery(loaded);
      } catch (error) {
        reportError("Could not open that board", error);
      } finally {
        setBoardBusy(false);
      }
    },
    [activateBoard, announceRecovery, reportError, saveQueue, store],
  );

  const performCreate = useCallback(
    async (name: string) => {
      await saveQueue.flush();
      const created = await store.createBoard(
        name,
        initialBoardAppState(
          backgroundFor(settingsRef.current.defaultBackground),
        ),
      );
      await saveQueue.flush();
      activateBoard({ board: created, recoveredFrom: null }, settingsRef.current);
      setBoards(await store.listBoards());
      setBoardLibraryOpen(false);
      push(`Created “${created.name}”.`, "success", { duration: 2500 });
    },
    [activateBoard, push, saveQueue, store],
  );

  const performRename = useCallback(
    async (boardId: string, name: string) => {
      await saveQueue.flush();
      const updated = await store.renameBoard(boardId, name);
      if (activeBoardRef.current?.id === boardId) {
        const renamed: BoardFile = {
          ...activeBoardRef.current,
          name: updated.name,
          updatedAt: updated.updatedAt,
        };
        activeBoardRef.current = renamed;
        setActiveBoard((current) =>
          current && current.id === boardId ? renamed : current,
        );
        document.title = `${renamed.name} — Underlay`;
      }
      setBoards((current) =>
        sortBoards(
          current.map((summary) =>
            summary.id === boardId
              ? {
                  ...summary,
                  name: updated.name,
                  updatedAt: updated.updatedAt,
                }
              : summary,
          ),
        ),
      );
      push("Board renamed.", "success", { duration: 2200 });
    },
    [push, saveQueue, store],
  );

  const submitBoardName = useCallback(
    async (value: string) => {
      const target = nameTarget;
      if (!target) return;
      setNameBusy(true);
      setNameError(null);
      try {
        if (target.mode === "create") await performCreate(value);
        else if (target.boardId) await performRename(target.boardId, value);
        setNameTarget(null);
      } catch (error) {
        setNameError(errorMessage(error));
      } finally {
        setNameBusy(false);
      }
    },
    [nameTarget, performCreate, performRename],
  );

  const performDuplicate = useCallback(
    async (id: string) => {
      setBoardBusy(true);
      try {
        await saveQueue.flush();
        const copy = await store.duplicateBoard(id);
        setBoards(await store.listBoards());
        push(`Duplicated as “${copy.name}”.`, "success", { duration: 2600 });
      } catch (error) {
        reportError("Could not duplicate that board", error);
      } finally {
        setBoardBusy(false);
      }
    },
    [push, reportError, saveQueue, store],
  );

  const performDelete = useCallback(
    async (board: BoardSummary) => {
      await saveQueue.flush();
      const wasActive = activeBoardRef.current?.id === board.id;
      const message = await store.deleteBoard(board.id);
      let remaining = await store.listBoards();
      setBoards(remaining);

      if (wasActive) {
        activeBoardRef.current = null;
        let next: LoadedBoard | null = null;
        if (remaining.length > 0) {
          try {
            next = await store.loadBoard(remaining[0].id);
          } catch (error) {
            void store.log(
              "warn",
              `Could not open the next board after deletion: ${errorMessage(error)}`,
            );
          }
        }
        if (!next) {
          const created = await store.createBoard(
            nextBoardName(remaining),
            initialBoardAppState(
              backgroundFor(settingsRef.current.defaultBackground),
            ),
          );
          next = { board: created, recoveredFrom: null };
          remaining = await store.listBoards();
          setBoards(remaining);
        }
        activateBoard(next, settingsRef.current);
      }

      void store.log("info", `Board removed: ${message}`);
      push(
        desktopAvailable
          ? `Moved “${board.name}” to the trash folder.`
          : `Deleted “${board.name}” from browser storage.`,
        "success",
        { duration: 3500 },
      );
    },
    [activateBoard, desktopAvailable, push, saveQueue, store],
  );

  const submitDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await performDelete(deleteTarget);
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(errorMessage(error));
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteTarget, performDelete]);

  const performImport = useCallback(async () => {
    setBoardBusy(true);
    try {
      await saveQueue.flush();
      const imported = await store.importBoard();
      if (!imported) return;
      const list = await store.listBoards();
      setBoards(list);
      activateBoard({ board: imported, recoveredFrom: null }, settingsRef.current);
      setBoardLibraryOpen(false);
      setSettingsOpen(false);
      push(`Imported “${imported.name}”.`, "success", { duration: 3000 });
    } catch (error) {
      reportError("Could not import that board", error);
    } finally {
      setBoardBusy(false);
    }
  }, [activateBoard, push, reportError, saveQueue, store]);

  const performExport = useCallback(
    async (format: ExportFormat) => {
      setExporting(true);
      try {
        await saveQueue.flush();
        const board = activeBoardRef.current;
        if (!board) return;
        const result = await store.exportBoard(board.id, format, board.name);
        if (!result) return;
        push(
          store.kind === "tauri"
            ? `Exported to ${result}`
            : `Downloaded ${result}`,
          "success",
          { duration: 7000 },
        );
      } catch (error) {
        reportError("Export failed", error);
      } finally {
        setExporting(false);
      }
    },
    [push, reportError, saveQueue, store],
  );

  const performExportImage = useCallback(async () => {
    const api = excalidrawRef.current;
    const board = activeBoardRef.current;
    if (!api || !board) return;
    setExporting(true);
    try {
      const appState = api.getAppState();
      const blob = await exportToBlob({
        elements: api.getSceneElements(),
        appState: {
          ...appState,
          exportBackground: true,
          exportWithDarkMode: false,
          exportScale: 2,
        },
        files: api.getFiles(),
        mimeType: "image/png",
        exportPadding: 32,
      });
      const result = await store.exportImage(blob, board.name);
      if (!result) return;
      push(
        store.kind === "tauri"
          ? `Image exported to ${result}`
          : `Downloaded ${result}`,
        "success",
        { duration: 7000 },
      );
    } catch (error) {
      reportError("Could not export the image", error);
    } finally {
      setExporting(false);
    }
  }, [push, reportError, store]);

  const handleBoardBackground = useCallback((preset: BoardBackground) => {
    const api = excalidrawRef.current;
    const board = activeBoardRef.current;
    if (!api || !board) return;
    const color = backgroundFor(preset);
    api.updateScene({ appState: { viewBackgroundColor: color } });
    const updateScene = (current: BoardFile): BoardFile => ({
      ...current,
      scene: {
        ...current.scene,
        appState: { ...current.scene.appState, viewBackgroundColor: color },
      },
    });
    activeBoardRef.current = updateScene(board);
    setActiveBoard((current) => (current ? updateScene(current) : current));
    setSaveState((previous) =>
      previous.kind === "dirty" ? previous : { kind: "dirty" },
    );
    saveQueue.request();
  }, [saveQueue]);

  const handleAutostart = useCallback(
    async (enabled: boolean) => {
      setAutostartBusy(true);
      try {
        await writeAutostart(enabled);
        setAutostart(await readAutostart());
        push(
          enabled
            ? "Underlay will launch at login, quietly in the tray."
            : "Launch at login turned off.",
          "success",
          { duration: 3500 },
        );
      } catch (error) {
        reportError("Could not update launch at login", error);
        setAutostart(await readAutostart());
      } finally {
        setAutostartBusy(false);
      }
    },
    [push, reportError],
  );

  const toggleTheme = useCallback(() => {
    updateSettings({
      theme: settingsRef.current.theme === "light" ? "dark" : "light",
    });
  }, [updateSettings]);

  const toggleDesktopMode = useCallback(async () => {
    if (!desktopAvailable) return;
    setDesktopBusy(true);
    try {
      const enabled = windowStatus?.desktopMode ?? false;
      const status = await setDesktopMode(!enabled);
      setWindowStatus(status);
      push(
        status.desktopMode
          ? "Desktop mode is on. Ctrl+Alt+D exits."
          : "Back to the normal window.",
        "info",
        { duration: 2800 },
      );
    } catch (error) {
      reportError("Could not change desktop mode", error);
    } finally {
      setDesktopBusy(false);
    }
  }, [desktopAvailable, push, reportError, windowStatus?.desktopMode]);

  const exitDesktopMode = useCallback(async () => {
    setDesktopBusy(true);
    try {
      const status = await setDesktopMode(false);
      setWindowStatus(status);
    } catch (error) {
      reportError("Could not leave desktop mode", error);
    } finally {
      setDesktopBusy(false);
    }
  }, [reportError]);

  const enterDesktopCanvas = useCallback(async () => {
    if (!desktopAvailable) return;
    setSurfaceBusy(true);
    try {
      const status = await attachDesktopSurface();
      setSurfaceStatus(status);
      setWindowStatus(await getWindowStatus());
      push(
        "Desktop canvas is on. Edit notes directly on the desktop; right-click the background for Underlay.",
        "success",
        { duration: 6500 },
      );
    } catch (error) {
      reportError("Could not start the desktop canvas", error);
      try {
        setSurfaceStatus(await getDesktopSurfaceStatus());
      } catch {
        // The original error already describes the failure.
      }
    } finally {
      setSurfaceBusy(false);
    }
  }, [desktopAvailable, push, reportError]);

  const leaveDesktopCanvas = useCallback(async () => {
    if (!desktopAvailable) return;
    setSurfaceBusy(true);
    try {
      const status = await detachDesktopSurface();
      setSurfaceStatus(status);
      setWindowStatus(await getWindowStatus());
      push("Back to the normal Underlay window.", "info", { duration: 2600 });
    } catch (error) {
      reportError("Could not leave the desktop canvas", error);
    } finally {
      setSurfaceBusy(false);
    }
  }, [desktopAvailable, push, reportError]);

  const toggleDesktopCanvas = useCallback(async () => {
    if (surfaceStatus?.attached) await leaveDesktopCanvas();
    else await enterDesktopCanvas();
  }, [enterDesktopCanvas, leaveDesktopCanvas, surfaceStatus?.attached]);

  const toggleSurfaceInteractive = useCallback(async () => {
    if (!desktopAvailable || !surfaceStatus?.attached) return;
    setSurfaceBusy(true);
    try {
      setSurfaceStatus(
        await setDesktopSurfaceInteractive(!surfaceStatus.interactive),
      );
    } catch (error) {
      reportError("Could not pause the desktop canvas", error);
    } finally {
      setSurfaceBusy(false);
    }
  }, [desktopAvailable, reportError, surfaceStatus?.attached, surfaceStatus?.interactive]);

  const toggleClickThrough = useCallback(async () => {
    if (!desktopAvailable) return;
    setDesktopBusy(true);
    try {
      const status = await setClickThrough(!(windowStatus?.clickThrough ?? false));
      setWindowStatus(status);
    } catch (error) {
      reportError("Could not change click-through", error);
    } finally {
      setDesktopBusy(false);
    }
  }, [desktopAvailable, reportError, windowStatus?.clickThrough]);

  const saveNow = useCallback(async () => {
    try {
      await saveQueue.flush();
      push("Board saved.", "success", { duration: 1800 });
    } catch (error) {
      push(`Could not save: ${errorMessage(error)}`, "error", {
        duration: 9000,
      });
    }
  }, [push, saveQueue]);

  const retrySave = useCallback(() => {
    void saveQueue.flush().catch(() => {
      // The failure is already shown in the save indicator.
    });
  }, [saveQueue]);

  const hideCanvas = useCallback(async () => {
    try {
      await hideMainWindow();
    } catch (error) {
      reportError("Could not hide the canvas", error);
    }
  }, [reportError]);

  const revealData = useCallback(async () => {
    try {
      await store.revealDataDir();
    } catch (error) {
      reportError("Could not open the data folder", error);
    }
  }, [reportError, store]);

  useEffect(() => {
    if (!desktopAvailable) return;
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    const subscribe = async <T,>(
      event: (typeof DESKTOP_EVENT)[keyof typeof DESKTOP_EVENT],
      handler: (payload: T) => void,
    ) => {
      try {
        const unlisten = await onDesktopEvent<T>(event, handler);
        if (disposed) unlisten();
        else unlisteners.push(unlisten);
      } catch (error) {
        if (!disposed) reportError("Could not listen for desktop events", error);
      }
    };

    void getWindowStatus()
      .then((status) => {
        if (!disposed) setWindowStatus(status);
      })
      .catch((error) => reportError("Could not read window state", error));

    void getDesktopSurfaceStatus()
      .then((status) => {
        if (!disposed) setSurfaceStatus(status);
      })
      .catch((error) => reportError("Could not read the desktop canvas state", error));

    void subscribe<WindowStatus>(DESKTOP_EVENT.mode, setWindowStatus);
    void subscribe<DesktopSurfaceStatus>(DESKTOP_EVENT.surface, setSurfaceStatus);
    void subscribe<boolean>(DESKTOP_EVENT.clickThrough, (enabled) => {
      setWindowStatus((current) =>
        current ? { ...current, clickThrough: enabled } : current,
      );
    });
    void subscribe<string>(DESKTOP_EVENT.error, (message) => {
      push(message, "error", { duration: 12000 });
    });
    void subscribe(DESKTOP_EVENT.openSettings, () => openSettings());
    void subscribe(DESKTOP_EVENT.quitRequested, () => {
      void requestQuit();
    });

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [desktopAvailable, openSettings, push, reportError, requestQuit]);

  useEffect(() => {
    if (!desktopAvailable) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    // Chromium drops posted wheel input because the desktop list view is above
    // the canvas when it resolves the window under the cursor. The native host
    // classifies the wheel and sends it here so the page can dispatch it at the
    // real cursor position.
    void onDesktopEvent<DesktopWheel>(DESKTOP_EVENT.wheel, (wheel) => {
      const scale = window.devicePixelRatio || 1;
      const x = wheel.x / scale;
      const y = wheel.y / scale;
      const target = document.elementFromPoint(x, y);
      if (!target) return;
      document.dispatchEvent(
        new PointerEvent("pointermove", {
          clientX: x,
          clientY: y,
          bubbles: true,
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
      target.dispatchEvent(
        new WheelEvent("wheel", {
          clientX: x,
          clientY: y,
          deltaX: -wheel.deltaX / 1.2,
          deltaY: -wheel.deltaY / 1.2,
          ctrlKey: wheel.ctrl,
          shiftKey: wheel.shift,
          altKey: wheel.alt,
          bubbles: true,
          cancelable: true,
        }),
      );
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        if (!disposed) reportError("Could not listen for desktop wheel input", error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktopAvailable, reportError]);

  useEffect(() => {
    if (!desktopAvailable || boot.kind !== "ready") return;
    const shell = document.querySelector<HTMLElement>(".canvas-shell");
    if (!shell) return;
    const handler = (event: MouseEvent) => {
      if (event.button !== 2 || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".excalidraw") || !target.closest("canvas")) return;
      const api = excalidrawRef.current;
      if (!api) return;
      const appState = api.getAppState();
      let scenePoint: { x: number; y: number };
      try {
        scenePoint = viewportCoordsToSceneCoords(
          { clientX: event.clientX, clientY: event.clientY },
          appState,
        );
      } catch {
        return;
      }
      const hitsElement = api
        .getSceneElements()
        .some((element) =>
          elementContainsPoint(element as unknown as HitBox, scenePoint.x, scenePoint.y),
        );
      if (hitsElement) return;
      event.preventDefault();
      event.stopPropagation();
      const menuWidth = 244;
      const menuHeight = 392;
      setCanvasMenu({
        x: Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8)),
        y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
      });
    };
    shell.addEventListener("contextmenu", handler, true);
    return () => shell.removeEventListener("contextmenu", handler, true);
  }, [boot.kind, desktopAvailable]);

  useEffect(() => {
    if (!canvasMenu) return;
    const closeOnPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".canvas-menu")) return;
      setCanvasMenu(null);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setCanvasMenu(null);
    };
    const close = () => setCanvasMenu(null);
    window.addEventListener("pointerdown", closeOnPointer, true);
    window.addEventListener("keydown", closeOnKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", closeOnPointer, true);
      window.removeEventListener("keydown", closeOnKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [canvasMenu]);

  useEffect(() => {
    if (!desktopAvailable) return;
    let disposed = false;
    let unlisten: UnlistenFn | undefined;

    onWindowCloseRequested(async (event) => {
      event.preventDefault();
      if (closingRef.current) return;
      closingRef.current = true;
      try {
        const ok = await flushForClose();
        if (!ok) return;
        if (settingsRef.current.closeToTray) {
          await hideMainWindow();
        } else {
          await quitApp();
        }
      } catch (error) {
        push(
          `Could not close Underlay safely: ${errorMessage(error)}`,
          "error",
          { duration: 10000 },
        );
      } finally {
        closingRef.current = false;
      }
    })
      .then((registered) => {
        if (disposed) registered();
        else unlisten = registered;
      })
      .catch((error) => reportError("Could not guard window closing", error));

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktopAvailable, flushForClose, push, reportError]);

  useEffect(() => {
    if (desktopAvailable) return;
    const handler = (event: BeforeUnloadEvent) => {
      if (saveQueue.hasPending()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [desktopAvailable, saveQueue]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier || event.altKey) return;
      if (event.key.toLowerCase() === "s" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void saveNow();
      } else if (event.key === ",") {
        event.preventDefault();
        event.stopPropagation();
        openSettings();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [openSettings, saveNow]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.__underlay = {
      getScene: () =>
        (excalidrawRef.current?.getSceneElements() ?? []) as unknown as Array<
          Record<string, unknown>
        >,
      getBoard: () => activeBoardRef.current,
      getAppState: () => excalidrawRef.current?.getAppState(),
      getSaveStatus: () => saveStateRef.current.kind,
      flush: () => saveQueue.flush(),
      addSticky,
      openBoards: () => {
        void openBoardLibrary();
      },
      storeKind: store.kind,
    };
    return () => {
      delete window.__underlay;
    };
  }, [addSticky, openBoardLibrary, saveQueue, store.kind]);

  if (boot.kind !== "ready") {
    return (
      <BootScreen
        error={boot.kind === "error" ? boot.message : null}
        onRetry={() => void bootApp()}
      />
    );
  }

  const desktopMode = windowStatus?.desktopMode ?? false;
  const surfaceMode = surfaceStatus?.attached ?? false;
  const activeBackground = activeBoard
    ? savedBackground(
        activeBoard.scene,
        backgroundFor(settings.defaultBackground),
      )
    : backgroundFor(settings.defaultBackground);

  return (
    <div
      className={`app ${desktopMode ? "app--desktop" : ""} ${
        surfaceMode ? "app--surface" : ""
      }`}
    >
      {!desktopMode && !surfaceMode && (
        <TopBar
          boardName={activeBoard?.name ?? "Untitled board"}
          saveState={saveState}
          theme={settings.theme}
          desktopAvailable={desktopAvailable}
          browserPreview={!desktopAvailable}
          onOpenBoards={() => void openBoardLibrary()}
          onAddSticky={addSticky}
          onActivateHighlighter={activateHighlighter}
          onToggleTheme={toggleTheme}
          onOpenSettings={openSettings}
          onToggleDesktop={() => void enterDesktopCanvas()}
          onRetrySave={retrySave}
        />
      )}

      <main className="canvas-shell" aria-label="Underlay board">
        {activeBoard && (
          <Excalidraw
            key={`${activeBoard.id}:${session}`}
            excalidrawAPI={(api) => {
              excalidrawRef.current = api;
            }}
            initialData={toInitialData(
              activeBoard,
              backgroundFor(settings.defaultBackground),
            )}
            name={activeBoard.name}
            theme={settings.theme}
            onChange={(elements, appState, files) =>
              handleSceneChange(activeBoard.id, elements, appState, files)
            }
            validateEmbeddable={false}
            aiEnabled={false}
            autoFocus
            UIOptions={{
              canvasActions: {
                changeViewBackgroundColor: false,
                clearCanvas: false,
                export: false,
                loadScene: false,
                saveToActiveFile: false,
                toggleTheme: false,
                saveAsImage: false,
              },
            }}
          >
            <MainMenu>
              <MainMenu.Item
                icon={<Icon name="sticky" size={16} />}
                onSelect={addSticky}
              >
                New sticky note
              </MainMenu.Item>
              <MainMenu.Item
                icon={<Icon name="highlighter" size={16} />}
                onSelect={activateHighlighter}
              >
                Highlighter
              </MainMenu.Item>
              <MainMenu.Item
                icon={<Icon name="boards" size={16} />}
                onSelect={() => void openBoardLibrary()}
              >
                Boards…
              </MainMenu.Item>
              <MainMenu.Item
                icon={<Icon name="settings" size={16} />}
                onSelect={openSettings}
              >
                Underlay settings…
              </MainMenu.Item>
              <MainMenu.Separator />
              <MainMenu.Group title="Board file">
                <MainMenu.Item
                  icon={<Icon name="folder" size={16} />}
                  onSelect={() => void performImport()}
                >
                  Import board…
                </MainMenu.Item>
                <MainMenu.Item
                  icon={<Icon name="download" size={16} />}
                  onSelect={() => void performExport("underlay")}
                  disabled={exporting}
                >
                  Export Underlay board…
                </MainMenu.Item>
                <MainMenu.Item
                  icon={<Icon name="export" size={16} />}
                  onSelect={() => void performExport("excalidraw")}
                  disabled={exporting}
                >
                  Export Excalidraw scene…
                </MainMenu.Item>
                <MainMenu.Item
                  icon={<Icon name="image" size={16} />}
                  onSelect={() => void performExportImage()}
                  disabled={exporting}
                >
                  Export as image…
                </MainMenu.Item>
              </MainMenu.Group>
              {desktopAvailable && (
                <>
                  <MainMenu.Separator />
                  <MainMenu.Item
                    icon={<Icon name="monitor" size={16} />}
                    onSelect={() => void toggleDesktopCanvas()}
                    shortcut="Ctrl+Alt+W"
                    disabled={
                      surfaceBusy ||
                      surfaceStatus?.supported === false ||
                      surfaceStatus?.disabled === true
                    }
                  >
                    {surfaceMode
                      ? "Return to normal window"
                      : "Desktop canvas behind icons"}
                  </MainMenu.Item>
                  {!surfaceMode && (
                    <MainMenu.Item
                      icon={<Icon name="monitor" size={16} />}
                      onSelect={() => void toggleDesktopMode()}
                      shortcut="Ctrl+Alt+D"
                    >
                      {desktopMode ? "Exit legacy desktop mode" : "Legacy desktop mode"}
                    </MainMenu.Item>
                  )}
                  <MainMenu.Item
                    icon={<Icon name="close" size={16} />}
                    onSelect={() => void hideCanvas()}
                    shortcut="Ctrl+Alt+B"
                  >
                    Hide canvas
                  </MainMenu.Item>
                  <MainMenu.Separator />
                  <MainMenu.Item
                    icon={<Icon name="quit" size={16} />}
                    onSelect={() => void requestQuit()}
                  >
                    Quit Underlay
                  </MainMenu.Item>
                </>
              )}
            </MainMenu>

            <WelcomeScreen>
              <WelcomeScreen.Center>
                <WelcomeScreen.Center.Logo>
                  <Logo size={54} />
                </WelcomeScreen.Center.Logo>
                <WelcomeScreen.Center.Heading>
                  A quieter place for your thoughts.
                </WelcomeScreen.Center.Heading>
                <p className="welcome-sub">
                  Jot a note, sketch an idea, or open a board. Everything saves
                  automatically on this computer.
                </p>
                <WelcomeScreen.Center.Menu>
                  <WelcomeScreen.Center.MenuItem
                    onSelect={addSticky}
                    icon={<Icon name="sticky" size={16} />}
                  >
                    Start with a sticky note
                  </WelcomeScreen.Center.MenuItem>
                  <WelcomeScreen.Center.MenuItem
                    onSelect={() => void openBoardLibrary()}
                    icon={<Icon name="boards" size={16} />}
                  >
                    Browse boards
                  </WelcomeScreen.Center.MenuItem>
                  <WelcomeScreen.Center.MenuItem
                    onSelect={openSettings}
                    icon={<Icon name="settings" size={16} />}
                  >
                    Open settings
                  </WelcomeScreen.Center.MenuItem>
                </WelcomeScreen.Center.Menu>
                <p className="welcome-hint">
                  {desktopAvailable
                    ? "Right-click for Underlay · Ctrl+Alt+W desktop canvas · Ctrl+Alt+B hides the canvas"
                    : "Scroll to pan · Ctrl+Scroll to zoom"}
                </p>
              </WelcomeScreen.Center>
            </WelcomeScreen>
          </Excalidraw>
        )}
      </main>

      {desktopMode && (
        <DesktopHint
          clickThrough={windowStatus?.clickThrough ?? false}
          busy={desktopBusy}
          onExit={() => void exitDesktopMode()}
          onToggleClickThrough={() => void toggleClickThrough()}
          onOpenBoards={() => void openBoardLibrary()}
        />
      )}

      {surfaceMode && (
        <SurfaceHint
          interactive={surfaceStatus?.interactive ?? true}
          iconGeometry={surfaceStatus?.iconGeometry ?? "pending"}
          warning={surfaceStatus?.warning ?? null}
          busy={surfaceBusy}
          onReturn={() => void leaveDesktopCanvas()}
          onToggleInteractive={() => void toggleSurfaceInteractive()}
          onOpenBoards={() => void openBoardLibrary()}
        />
      )}

      {canvasMenu && (
        <div
          className="canvas-menu"
          role="menu"
          aria-label="Underlay canvas menu"
          style={{ left: canvasMenu.x, top: canvasMenu.y }}
        >
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              addSticky();
              setCanvasMenu(null);
            }}
          >
            <Icon name="sticky" size={16} />
            New sticky note
          </button>
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              activateHighlighter();
              setCanvasMenu(null);
            }}
          >
            <Icon name="highlighter" size={16} />
            Highlighter
          </button>
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={startDrawing}
          >
            <Icon name="pencil" size={16} />
            Draw
          </button>
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={startText}
          >
            <Icon name="keyboard" size={16} />
            Text
          </button>
          <div className="canvas-menu__separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              setCanvasMenu(null);
              void openBoardLibrary();
            }}
          >
            <Icon name="boards" size={16} />
            Boards…
          </button>
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              setCanvasMenu(null);
              openSettings();
            }}
          >
            <Icon name="settings" size={16} />
            Underlay settings…
          </button>
          <div className="canvas-menu__separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              setCanvasMenu(null);
              void toggleDesktopCanvas();
            }}
          >
            <Icon name="monitor" size={16} />
            {surfaceMode ? "Return to window" : "Desktop canvas"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="canvas-menu__item"
            onClick={() => {
              setCanvasMenu(null);
              void hideCanvas();
            }}
          >
            <Icon name="close" size={16} />
            Hide canvas
          </button>
        </div>
      )}

      <BoardLibrary
        open={boardLibraryOpen}
        boards={boards}
        activeBoardId={activeBoard?.id ?? null}
        busy={boardBusy}
        onClose={() => setBoardLibraryOpen(false)}
        onOpen={(id) => void openBoard(id)}
        onCreate={() => {
          setNameError(null);
          setNameTarget({ mode: "create" });
        }}
        onRename={(board) => {
          setNameError(null);
          setNameTarget({
            mode: "rename",
            boardId: board.id,
            boardName: board.name,
          });
        }}
        onDuplicate={(id) => void performDuplicate(id)}
        onDelete={(board) => {
          setDeleteError(null);
          setDeleteTarget(board);
        }}
        onImport={() => void performImport()}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        boardName={activeBoard?.name ?? "Untitled board"}
        boardBackground={activeBackground}
        desktopAvailable={desktopAvailable}
        desktopMode={desktopMode}
        surfaceStatus={surfaceStatus}
        surfaceBusy={surfaceBusy}
        autostart={autostart}
        autostartBusy={autostartBusy}
        hotkeyFailures={hotkeyFailures}
        appInfo={appInfo}
        storageInfo={storageInfo}
        exporting={exporting}
        onUpdateSettings={updateSettings}
        onBoardBackground={handleBoardBackground}
        onRenameBoard={() => {
          if (!activeBoard) return;
          setNameError(null);
          setNameTarget({
            mode: "rename",
            boardId: activeBoard.id,
            boardName: activeBoard.name,
          });
        }}
        onAutostartChange={(enabled) => void handleAutostart(enabled)}
        onEnterSurface={() => void enterDesktopCanvas()}
        onLeaveSurface={() => void leaveDesktopCanvas()}
        onToggleSurfaceInteractive={() => void toggleSurfaceInteractive()}
        onToggleDesktop={() => void toggleDesktopMode()}
        onRevealDataDir={() => void revealData()}
        onImport={() => void performImport()}
        onExport={(format) => void performExport(format)}
        onExportImage={() => void performExportImage()}
      />

      <NameDialog
        open={nameTarget !== null}
        title={nameTarget?.mode === "rename" ? "Rename board" : "New board"}
        description={
          nameTarget?.mode === "rename"
            ? "Choose a name that will be easy to find later."
            : "Give your new canvas a name. You can rename it any time."
        }
        initialValue={
          nameTarget?.mode === "rename"
            ? nameTarget.boardName ?? ""
            : nextBoardName(boards)
        }
        confirmLabel={nameTarget?.mode === "rename" ? "Rename" : "Create board"}
        busy={nameBusy}
        error={nameError}
        onClose={() => {
          if (nameBusy) return;
          setNameTarget(null);
        }}
        onSubmit={(value) => void submitBoardName(value)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete this board?"
        description={
          deleteTarget
            ? desktopAvailable
              ? `“${deleteTarget.name}” will be moved to the trash folder in your Underlay data directory. It is not permanently erased.`
              : `“${deleteTarget.name}” will be removed from this browser's local storage.`
            : ""
        }
        confirmLabel="Move to trash"
        danger
        busy={deleteBusy}
        error={deleteError}
        onClose={() => {
          if (deleteBusy) return;
          setDeleteTarget(null);
        }}
        onConfirm={() => void submitDelete()}
      />

      <ToastViewport toasts={toasts} dismiss={dismiss} />
    </div>
  );
}
