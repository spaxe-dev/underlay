import type {
  BoardBackground,
  BoardFile,
  BoardSummary,
  Settings,
  StickyColor,
  ThemeMode,
  StartupSurface,
} from "../types";

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  theme: "dark",
  defaultBackground: "slate",
  stickyColor: "lavender",
  closeToTray: true,
  lastBoardId: null,
  startupSurface: "window",
};

export const BOARD_BACKGROUNDS: Record<
  BoardBackground,
  { label: string; color: string; darkCanvas: boolean }
> = {
  paper: { label: "Paper", color: "#F7F3EA", darkCanvas: false },
  white: { label: "White", color: "#FFFFFF", darkCanvas: false },
  mist: { label: "Mist", color: "#EDF2EF", darkCanvas: false },
  blueprint: { label: "Blueprint", color: "#E6EEF5", darkCanvas: false },
  slate: { label: "Night", color: "#101522", darkCanvas: true },
};

export const STICKY_PALETTES: Record<
  StickyColor,
  { label: string; fill: string; border: string; ink: string }
> = {
  butter: { label: "Butter", fill: "#E8D9A8", border: "#C3B176", ink: "#453C1E" },
  mint: { label: "Mint", fill: "#C6DDD0", border: "#88AC97", ink: "#1B3A2A" },
  rose: { label: "Rose", fill: "#E7CBD2", border: "#B98E9B", ink: "#472630" },
  lavender: { label: "Periwinkle", fill: "#D3CEEE", border: "#9C93C9", ink: "#2A2545" },
  sky: { label: "Sky", fill: "#C6DCE8", border: "#86A9BC", ink: "#17313D" },
};

const THEMES: ThemeMode[] = ["light", "dark"];
const STARTUP_SURFACES: StartupSurface[] = ["window", "tray", "canvas"];
const BACKGROUND_KEYS = Object.keys(BOARD_BACKGROUNDS) as BoardBackground[];
const STICKY_KEYS = Object.keys(STICKY_PALETTES) as StickyColor[];

export function normalizeSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SETTINGS };
  }
  const value = raw as Record<string, unknown>;
  return {
    schemaVersion: 1,
    theme: THEMES.includes(value.theme as ThemeMode)
      ? (value.theme as ThemeMode)
      : DEFAULT_SETTINGS.theme,
    defaultBackground: BACKGROUND_KEYS.includes(value.defaultBackground as BoardBackground)
      ? (value.defaultBackground as BoardBackground)
      : DEFAULT_SETTINGS.defaultBackground,
    stickyColor: STICKY_KEYS.includes(value.stickyColor as StickyColor)
      ? (value.stickyColor as StickyColor)
      : DEFAULT_SETTINGS.stickyColor,
    closeToTray:
      typeof value.closeToTray === "boolean"
        ? value.closeToTray
        : DEFAULT_SETTINGS.closeToTray,
    lastBoardId:
      typeof value.lastBoardId === "string" && value.lastBoardId.length > 0
        ? value.lastBoardId
        : null,
    startupSurface: STARTUP_SURFACES.includes(value.startupSurface as StartupSurface)
      ? (value.startupSurface as StartupSurface)
      : DEFAULT_SETTINGS.startupSurface,
  };
}

export function backgroundFor(preset: BoardBackground): string {
  return BOARD_BACKGROUNDS[preset].color;
}

export function themeForNewBoard(settings: Settings): string {
  return backgroundFor(settings.defaultBackground);
}

export function isDarkBackground(color: unknown): boolean {
  if (typeof color !== "string") return false;
  const hex = color.trim();
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return false;
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 90;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function savedZoom(value: unknown): number | null {
  const direct = finiteNumber(value);
  if (direct !== null && direct > 0) return direct;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const nested = finiteNumber((value as Record<string, unknown>).value);
    if (nested !== null && nested > 0) return nested;
  }
  return null;
}

export function sanitizeAppState(raw: unknown): Record<string, unknown> {
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const result: Record<string, unknown> = {};
  const color = source.viewBackgroundColor;
  if (typeof color === "string" && color.length > 0 && color.length <= 64) {
    result.viewBackgroundColor = color;
  }
  for (const key of ["scrollX", "scrollY"] as const) {
    const value = finiteNumber(source[key]);
    if (value !== null) result[key] = value;
  }
  const zoom = savedZoom(source.zoom);
  if (zoom !== null) result.zoom = zoom;
  return result;
}

export function elementCountForBoard(board: BoardFile): number {
  return board.scene.elements.filter((element) => !element.isDeleted).length;
}

export function sortBoards(boards: BoardSummary[]): BoardSummary[] {
  return [...boards].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function nextBoardName(boards: BoardSummary[]): string {
  if (boards.length === 0) return "My first board";
  const existing = new Set(boards.map((board) => board.name));
  let index = 1;
  while (existing.has(`Untitled board ${index}`)) index += 1;
  return `Untitled board ${index}`;
}

export function safeFilename(name: string, fallback = "board"): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 90);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const diffMs = now.getTime() - date.getTime();
  const diffMinutes = Math.floor(diffMs / 60000);
  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes} min ago`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDiff = Math.round(
    (startOfToday.getTime() - startOfDate.getTime()) / 86400000,
  );
  if (dayDiff === 0) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  if (dayDiff === 1) return "Yesterday";
  if (dayDiff < 7) {
    return date.toLocaleDateString(undefined, { weekday: "long" });
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

export function formatClock(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
