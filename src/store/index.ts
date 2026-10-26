import type { BoardStore } from "./BoardStore";
import { BrowserBoardStore } from "./browserBoardStore";
import { isTauriRuntime, TauriBoardStore } from "./tauriBoardStore";

export function createBoardStore(): BoardStore {
  return isTauriRuntime() ? new TauriBoardStore() : new BrowserBoardStore();
}

export { isTauriRuntime, errorMessage } from "./tauriBoardStore";
