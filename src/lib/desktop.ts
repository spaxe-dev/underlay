import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  disable as disableAutostart,
  enable as enableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import type { ThemeMode, WindowStatus } from "../types";
import { isTauriRuntime } from "../store/tauriBoardStore";

export const DESKTOP_EVENT = {
  mode: "vanvas://mode",
  error: "vanvas://error",
  openSettings: "vanvas://open-settings",
  quitRequested: "vanvas://quit-requested",
  secondInstance: "vanvas://second-instance",
  clickThrough: "vanvas://click-through",
} as const;

export function isDesktopRuntime(): boolean {
  return isTauriRuntime();
}

export async function getWindowStatus(): Promise<WindowStatus> {
  return invoke<WindowStatus>("get_window_status");
}

export async function setDesktopMode(enabled: boolean): Promise<WindowStatus> {
  return invoke<WindowStatus>("set_desktop_mode_command", { enabled });
}

export async function setClickThrough(enabled: boolean): Promise<WindowStatus> {
  return invoke<WindowStatus>("set_click_through_command", { enabled });
}

export async function hideMainWindow(): Promise<void> {
  await invoke("hide_main_window");
}

export async function showMainWindow(): Promise<void> {
  await invoke("show_main_window");
}

export async function quitApp(): Promise<void> {
  await invoke("quit_app");
}

export async function getHotkeyFailures(): Promise<string[]> {
  return invoke<string[]>("get_hotkey_failures");
}

export async function syncWindowTheme(theme: ThemeMode): Promise<void> {
  try {
    await getCurrentWindow().setTheme(theme);
  } catch {
    // The window theme is cosmetic; a fallback WebView must not break startup.
  }
}

export async function readAutostart(): Promise<boolean> {
  try {
    return await isAutostartEnabled();
  } catch {
    return false;
  }
}

export async function writeAutostart(enabled: boolean): Promise<void> {
  if (enabled) await enableAutostart();
  else await disableAutostart();
}

type CloseHandler = (event: { preventDefault: () => void }) => void | Promise<void>;

export async function onWindowCloseRequested(
  handler: CloseHandler,
): Promise<UnlistenFn> {
  return getCurrentWindow().onCloseRequested(handler);
}

export async function onDesktopEvent<T>(
  event: (typeof DESKTOP_EVENT)[keyof typeof DESKTOP_EVENT],
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  return listen<T>(event, (message) => handler(message.payload));
}
