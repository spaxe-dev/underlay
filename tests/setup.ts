// jsdom has no canvas backend. Excalidraw probes a 2D context at import time
// (feature detection for context filters), so expose a no-op context for tests
// that only exercise pure scene helpers.
const noop = () => undefined;
const context: Record<string, unknown> = new Proxy(
  {
    filter: "none",
    measureText: () => ({ width: 0 }),
    getImageData: () => ({ data: [] }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  },
  {
    get(target: Record<string, unknown>, property) {
      return property in target ? target[property as string] : noop;
    },
  },
);

Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
  configurable: true,
  value: () => context,
  writable: true,
});

class TestFontFace {
  family: string;
  style = "normal";
  weight = "400";
  unicodeRange = "U+0-10FFFF";
  status = "loaded";
  constructor(family: string) {
    this.family = family;
  }
  load() {
    return Promise.resolve(this);
  }
}

if (!("FontFace" in globalThis)) {
  Object.defineProperty(globalThis, "FontFace", {
    configurable: true,
    value: TestFontFace,
    writable: true,
  });
}

if (!("fonts" in document)) {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      ready: Promise.resolve(),
      add: noop,
      delete: noop,
      check: () => true,
      addEventListener: noop,
      removeEventListener: noop,
    },
  });
}
