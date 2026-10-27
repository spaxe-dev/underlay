/// <reference types="vite/client" />

interface Window {
  EXCALIDRAW_ASSET_PATH?: string;
  __underlay?: {
    getScene: () => Array<Record<string, unknown>>;
    getBoard: () => unknown;
    getAppState: () => Record<string, unknown> | undefined;
    getSaveStatus: () => string;
    flush: () => Promise<void>;
    addSticky: () => void;
    openBoards: () => void;
    storeKind: string;
  };
}
