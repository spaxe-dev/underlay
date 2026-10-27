import { spawn } from "node:child_process";
import { readdir, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appUrl = process.env.UNDERLAY_E2E_URL ?? "http://127.0.0.1:1420/";
const edgePath =
  process.env.EDGE_PATH ??
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const port = 9333;
const profileDir = path.join(projectRoot, "temp", "edge-e2e-profile");
const downloadsDir = path.join(projectRoot, "temp", "e2e-downloads");
const artifactsDir = path.join(projectRoot, "artifacts", "e2e");

const failures = [];
const notes = [];

function log(message) {
  process.stdout.write(`${message}\n`);
}

function check(name, condition, detail = "") {
  if (condition) {
    log(`PASS  ${name}`);
  } else {
    const message = detail ? `${name} — ${detail}` : name;
    failures.push(message);
    log(`FAIL  ${message}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, fn, timeout = 12000, interval = 120) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(
    `Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.fileChooser = null;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) {
          const method = entry.method ?? "CDP";
          entry.reject(new Error(`${method}: ${message.error.message}`));
        }
        else entry.resolve(message.result);
        return;
      }
      if (message.method === "Page.fileChooserOpened") {
        this.fileChooser = message.params;
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails;
        this.exceptions.push(
          details.exception?.description ?? details.text ?? "Unknown exception",
        );
      }
      if (message.method === "Runtime.consoleAPICalled") {
        if (message.params.type === "error") {
          this.consoleErrors.push(
            message.params.args
              .map((arg) => arg.value ?? arg.description ?? arg.type)
              .join(" "),
          );
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no CDP response after 30000 ms`));
      }, 30000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        method,
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function main() {
  await mkdir(artifactsDir, { recursive: true });
  await rm(profileDir, { recursive: true, force: true });
  await mkdir(profileDir, { recursive: true });
  await rm(downloadsDir, { recursive: true, force: true });
  await mkdir(downloadsDir, { recursive: true });

  const browser = spawn(
    edgePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=msEdgeFirstRunExperience,msEdgeSidebarV2",
      "--disable-sync",
      "--disable-background-networking",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1440,900",
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${port}`,
      "--remote-allow-origins=*",
      appUrl,
    ],
    { stdio: "ignore" },
  );

  let socket;
  try {
    let target = null;
    await waitFor(
      "the headless browser to expose a page",
      async () => {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (!response.ok) return false;
        const targets = await response.json();
        const pages = targets.filter(
          (entry) => entry.type === "page" && entry.webSocketDebuggerUrl,
        );
        target =
          pages.find((entry) => entry.url.startsWith(appUrl.replace(/\/$/, ""))) ??
          pages[0];
        return Boolean(target);
      },
      20000,
      250,
    );

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    const cdp = new Cdp(socket);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("DOM.enable");
    await cdp.send("Browser.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: downloadsDir,
      eventsEnabled: true,
    });
    // Edge can keep an internal first-run/sync tab focused; the app tab must
    // own input focus for the synthetic key and pointer events below.
    await cdp.send("Page.bringToFront");

    const evaluate = async (expressionOrFn, ...args) => {
      const expression =
        typeof expressionOrFn === "function"
          ? `(${expressionOrFn.toString()})(${args
              .map((arg) => JSON.stringify(arg))
              .join(", ")})`
          : expressionOrFn;
      const response = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (response.exceptionDetails) {
        throw new Error(
          response.exceptionDetails.exception?.description ??
            response.exceptionDetails.text ??
            "Evaluation failed",
        );
      }
      return response.result.value;
    };

    const screenshot = async (name) => {
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const file = path.join(artifactsDir, `${name}.png`);
      await writeFile(file, Buffer.from(data, "base64"));
      log(`SAVE  ${path.relative(projectRoot, file)}`);
      return file;
    };

    const mouse = async (type, x, y, buttons = 0) => {
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: type === "mouseMoved" ? "none" : "left",
        buttons,
        clickCount: 1,
      });
    };

    const click = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
    };

    const doubleClick = async (x, y) => {
      await click(x, y);
      await sleep(60);
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: "left",
        buttons: 1,
        clickCount: 2,
      });
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: "left",
        buttons: 0,
        clickCount: 2,
      });
    };

    const drag = async (fromX, fromY, toX, toY, steps = 14) => {
      await mouse("mouseMoved", fromX, fromY);
      await mouse("mousePressed", fromX, fromY, 1);
      for (let index = 1; index <= steps; index += 1) {
        const ratio = index / steps;
        await mouse(
          "mouseMoved",
          fromX + (toX - fromX) * ratio,
          fromY + (toY - fromY) * ratio,
          1,
        );
        await sleep(12);
      }
      await mouse("mouseReleased", toX, toY, 0);
    };

    const press = async (key, code, virtualKeyCode, modifiers = 0) => {
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
        nativeVirtualKeyCode: virtualKeyCode,
        modifiers,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key,
        code,
        windowsVirtualKeyCode: virtualKeyCode,
        nativeVirtualKeyCode: virtualKeyCode,
        modifiers,
      });
    };

    const wheel = async (x, y, deltaY, modifiers = 0, times = 1) => {
      for (let index = 0; index < times; index += 1) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x,
          y,
          deltaX: 0,
          deltaY,
          modifiers,
        });
        await sleep(80);
      }
    };

    const insertText = async (text) => {
      await cdp.send("Input.insertText", { text });
    };

    const scene = () => evaluate("window.__underlay.getScene()");
    const appState = () => evaluate("window.__underlay.getAppState()");
    const zoomOf = (state) =>
      typeof state?.zoom === "number" ? state.zoom : state?.zoom?.value;

    try {
      await waitFor(
        "the Underlay shell to boot",
        async () =>
          evaluate(
            "Boolean(document.querySelector('.excalidraw') && window.__underlay && document.querySelector('.topbar'))",
          ),
        45000,
      );
    } catch (error) {
      const diagnostic = await evaluate(() => ({
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        hasShell: Boolean(document.querySelector(".excalidraw")),
        hasHook: Boolean(window.__underlay),
        hasTopbar: Boolean(document.querySelector(".topbar")),
        body: document.body?.innerText?.slice(0, 600) ?? "",
      })).catch((inner) => ({ evaluateError: String(inner) }));
      log(`DEBUG boot ${JSON.stringify(diagnostic)}`);
      log(`DEBUG console ${JSON.stringify(cdp.consoleErrors.slice(-5))}`);
      await screenshot("00-boot-failure").catch(() => undefined);
      throw error;
    }
    await sleep(700);

    const viewport = await evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      theme: document.documentElement.dataset.theme,
    }));
    check(
      "headless viewport has a usable size",
      viewport.width >= 1000 && viewport.height >= 700,
      JSON.stringify(viewport),
    );

    const boot = await evaluate(() => ({
      board: window.__underlay.getBoard(),
      storeKind: window.__underlay.storeKind,
      welcome: Boolean(document.querySelector(".welcome-screen-center")),
      canvas: Boolean(document.querySelector("canvas")),
      title: document.title,
    }));
    check("browser preview store is active", boot.storeKind === "browser");
    check("a board was created on first run", Boolean(boot.board?.id), boot.title);
    check("the welcome overlay is shown", boot.welcome);
    check("the Excalidraw canvas is rendered", boot.canvas);
    await screenshot("01-boot");

    const stickyButton = await evaluate(() => {
      const rect = document.querySelector(".topbar__sticky").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(stickyButton.x, stickyButton.y);
    await waitFor("a sticky note to be created", async () => (await scene()).length >= 2);
    let elements = await scene();
    check(
      "sticky note creates a rectangle and a bound label",
      elements.filter((element) => element.type === "rectangle").length === 1 &&
        elements.filter((element) => element.type === "text").length === 1,
      elements.map((element) => element.type).join(","),
    );

    const stickyPoint = await evaluate(() => {
      const elements = window.__underlay.getScene();
      const note = elements.find((element) => element.type === "rectangle");
      const state = window.__underlay.getAppState();
      const zoom = state.zoom?.value ?? state.zoom;
      const rect = document.querySelector(".excalidraw").getBoundingClientRect();
      return {
        x: rect.left + (note.x + note.width / 2 + state.scrollX) * zoom,
        y: rect.top + (note.y + note.height / 2 + state.scrollY) * zoom,
        id: note.id,
      };
    });
    log(`INFO  sticky point ${JSON.stringify(stickyPoint)}`);
    await doubleClick(stickyPoint.x, stickyPoint.y);
    await waitFor("the sticky label editor to open", async () =>
      evaluate(
        "Boolean(document.activeElement && document.activeElement.tagName === 'TEXTAREA')",
      ),
    );
    await insertText("Hello Underlay");
    await press("Escape", "Escape", 27);
    await waitFor("the edited label to be committed", async () => {
      const current = await scene();
      return current.some((element) => element.text === "Hello Underlay");
    });
    check("sticky note text can be edited in place", true);
    await screenshot("02-sticky");

    const focusClick = async () => {
      await click(1120, 680);
      await sleep(150);
    };

    await focusClick();
    await press("r", "KeyR", 82);
    await drag(480, 220, 700, 340);
    await waitFor("the rectangle tool to create a shape", async () => {
      const current = await scene();
      return current.filter((element) => element.type === "rectangle").length === 2;
    });
    const drawnRect = (await scene()).find(
      (element) =>
        element.type === "rectangle" && element.id !== stickyPoint.id,
    );
    check("rectangle drawing works", Boolean(drawnRect));

    await press("a", "KeyA", 65);
    await drag(760, 240, 930, 330);
    await waitFor("the arrow tool to create an arrow", async () =>
      (await scene()).some((element) => element.type === "arrow"),
    );
    check("arrow drawing works", true);

    await press("p", "KeyP", 80);
    await drag(500, 600, 640, 680, 24);
    await waitFor("the pen tool to create a freedraw element", async () =>
      (await scene()).some((element) => element.type === "freedraw"),
    );
    check("freehand pen drawing works", true);
    await screenshot("03-shapes");

    const beforeUndo = (await scene()).length;
    await press("z", "KeyZ", 90, 2);
    await waitFor("undo to remove the last stroke", async () =>
      (await scene()).length === beforeUndo - 1,
    );
    check(
      "undo removes the most recent change",
      !(await scene()).some((element) => element.type === "freedraw"),
    );
    await press("Z", "KeyZ", 90, 10);
    await waitFor("redo to restore the stroke", async () =>
      (await scene()).length === beforeUndo,
    );
    check(
      "redo restores the undone change",
      (await scene()).some((element) => element.type === "freedraw"),
    );

    const highlighterButton = await evaluate(() => {
      const rect = document
        .querySelector('[aria-label="Activate highlighter"]')
        .getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(highlighterButton.x, highlighterButton.y);
    await waitFor("the highlighter tool to activate", async () => {
      const state = await appState();
      return state?.activeTool?.type === "freedraw";
    });
    check("the top bar highlighter activates freehand drawing", true);
    await drag(1080, 420, 1240, 470, 18);
    const highlight = await waitFor("a highlighter stroke", async () => {
      const strokes = (await scene()).filter(
        (element) =>
          element.type === "freedraw" && element.strokeColor === "#FFD43B",
      );
      return strokes.at(-1) ?? null;
    });
    check(
      "the highlighter draws a wide translucent mark",
      highlight.opacity <= 60 && highlight.strokeWidth >= 16,
      `${highlight.opacity}% opacity, ${highlight.strokeWidth}px`,
    );

    await press("v", "KeyV", 86);
    const rectEdge = await evaluate((rectangleId) => {
      const elements = window.__underlay.getScene();
      const element = elements.find((entry) => entry.id === rectangleId);
      const state = window.__underlay.getAppState();
      const zoom = state.zoom?.value ?? state.zoom;
      const root = document.querySelector(".excalidraw").getBoundingClientRect();
      return {
        x: root.left + (element.x + element.width - 2 + state.scrollX) * zoom,
        y: root.top + (element.y + element.height / 2 + state.scrollY) * zoom,
        beforeX: element.x,
        beforeY: element.y,
      };
    }, drawnRect.id);
    await click(rectEdge.x, rectEdge.y);
    await sleep(150);
    await drag(rectEdge.x, rectEdge.y, rectEdge.x + 80, rectEdge.y + 50);
    await sleep(250);
    const moved = (await scene()).find((element) => element.id === drawnRect.id);
    check(
      "selected elements can be moved",
      moved.x > rectEdge.beforeX + 55 && moved.y > rectEdge.beforeY + 30,
      `before ${rectEdge.beforeX},${rectEdge.beforeY} after ${moved.x},${moved.y}`,
    );
    await screenshot("04-moved");

    await focusClick();
    await press("r", "KeyR", 82);
    await drag(850, 520, 990, 610);
    const transformRect = await waitFor("a dedicated transform rectangle", async () => {
      const current = await scene();
      const rectangle = current
        .filter((element) => element.type === "rectangle")
        .find((element) => element.id !== stickyPoint.id && element.id !== drawnRect.id);
      return rectangle ?? null;
    });
    const transformScene = await evaluate((id) => {
      const element = window.__underlay.getScene().find((entry) => entry.id === id);
      const state = window.__underlay.getAppState();
      const root = document.querySelector(".excalidraw").getBoundingClientRect();
      return {
        x: element.x,
        y: element.y,
        width: element.width,
        height: element.height,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        zoom: state.zoom?.value ?? state.zoom,
        root: { x: root.x, y: root.y, width: root.width, height: root.height },
      };
    }, transformRect.id);
    await press("v", "KeyV", 86);
    await sleep(150);
    const selectionAfterTool = await evaluate(() => ({
      selected: Object.keys(window.__underlay.getAppState().selectedElementIds ?? {}),
      editing: document.activeElement?.tagName,
    }));
    if (!selectionAfterTool.selected.includes(transformRect.id)) {
      await click(920, 565);
      await sleep(250);
    }
    const selected = await evaluate((id) => ({
      selected: Object.keys(window.__underlay.getAppState().selectedElementIds ?? {}).includes(id),
      active: document.activeElement?.tagName,
    }), transformRect.id);
    check("a rectangle can be selected on the canvas", selected.selected, JSON.stringify(selected));
    if (!selected.selected) await screenshot("04a-resize-selection-failure");

    const corner = {
      x: transformScene.root.x + transformScene.x + transformScene.width + 4,
      y: transformScene.root.y + transformScene.y + transformScene.height + 4,
    };
    await drag(corner.x, corner.y, corner.x + 90, corner.y + 60);
    const resized = await waitFor(
      "the rectangle resize",
      async () => {
        const element = (await scene()).find((entry) => entry.id === transformRect.id);
        return element && element.width > transformRect.width + 40 ? element : null;
      },
      5000,
    ).catch(async (error) => {
      const element = (await scene()).find((entry) => entry.id === transformRect.id);
      await screenshot("04a-resize-failure");
      throw new Error(
        `${error.message}; before ${transformRect.width}x${transformRect.height} after ${
          element ? `${element.width}x${element.height}` : "missing"
        }`,
      );
    });
    check(
      "selected elements can be resized",
      resized.width > transformRect.width + 40 && resized.height > transformRect.height + 20,
      `${transformRect.width}x${transformRect.height} -> ${resized.width}x${resized.height}`,
    );

    const countBeforeDuplicate = (await scene()).length;
    await press("d", "KeyD", 68, 2);
    const countAfterDuplicate = await waitFor("the duplicate", async () => {
      const count = (await scene()).length;
      return count > countBeforeDuplicate ? count : null;
    });
    check("Ctrl+D duplicates the selection", countAfterDuplicate === countBeforeDuplicate + 1);
    await press("Delete", "Delete", 46);
    await waitFor("the duplicate to be deleted", async () => (await scene()).length === countBeforeDuplicate);
    check("Delete removes the selected duplicate", true);

    await press("l", "KeyL", 76);
    await drag(1110, 640, 1260, 700);
    const line = await waitFor("a line element", async () =>
      (await scene()).find((element) => element.type === "line") ?? null,
    );
    check("line drawing works", Boolean(line));

    await press("a", "KeyA", 65, 2);
    await press("g", "KeyG", 71, 2);
    const grouped = await waitFor("grouping", async () =>
      (await scene()).some((element) => Array.isArray(element.groupIds) && element.groupIds.length > 0),
    );
    check("Ctrl+G groups the selection", grouped);
    await press("g", "KeyG", 71, 10);
    const ungrouped = await waitFor("ungrouping", async () =>
      (await scene()).every((element) => !element.groupIds || element.groupIds.length === 0),
    );
    check("Ctrl+Shift+G ungroups the selection", ungrouped);
    await screenshot("04b-transforms");

    const zoomBefore = zoomOf(await appState());
    await wheel(900, 620, -240, 2, 2);
    await sleep(350);
    const zoomAfter = zoomOf(await appState());
    check(
      "Ctrl+wheel zooms the canvas",
      zoomAfter > zoomBefore,
      `${zoomBefore} -> ${zoomAfter}`,
    );
    const scrollBefore = (await appState()).scrollY;
    await wheel(900, 620, 300, 0, 1);
    await sleep(350);
    const scrollAfter = (await appState()).scrollY;
    check(
      "scrolling pans the canvas",
      Math.abs(scrollAfter - scrollBefore) > 20,
      `${scrollBefore} -> ${scrollAfter}`,
    );
    await press("0", "Digit0", 48, 2);
    await sleep(300);
    await screenshot("05-zoomed");

    let exportedBoardPath = null;
    await press("s", "KeyS", 83, 2);
    await waitFor("the Ctrl+S save confirmation", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('.toast__message')].some((entry) => entry.textContent?.includes('Board saved.')))",
      ),
    );
    const manualSave = await evaluate(() => {
      const board = window.__underlay.getBoard();
      const stored = JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]");
      return {
        status: window.__underlay.getSaveStatus(),
        pill: document.querySelector(".save-pill")?.textContent?.trim() ?? "",
        sceneCount: window.__underlay.getScene().length,
        storedCount:
          stored.find((entry) => entry.id === board.id)?.scene?.elements?.length ?? -1,
      };
    });
    check(
      "Ctrl+S saves immediately",
      manualSave.status === "saved" &&
        manualSave.storedCount === manualSave.sceneCount,
      `${manualSave.status}; stored ${manualSave.storedCount} of ${manualSave.sceneCount}`,
    );

    const menuButton = await evaluate(() => {
      const rect = document.querySelector(".dropdown-menu-button").getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(menuButton.x, menuButton.y);
    await sleep(250);
    const exportItem = await evaluate(() => {
      const item = [...document.querySelectorAll(".dropdown-menu-item")].find((entry) =>
        entry.textContent?.includes("Export Underlay board"),
      );
      if (!item) return null;
      const rect = item.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    check("the export board menu item is available", Boolean(exportItem));
    if (exportItem) {
      await click(exportItem.x, exportItem.y);
      await waitFor("the board file to download", async () => {
        const files = await readdir(downloadsDir).catch(() => []);
        return files.some((file) => file.endsWith(".underlay"));
      });
      const files = await readdir(downloadsDir);
      const exportedPath = path.join(
        downloadsDir,
        files.find((file) => file.endsWith(".underlay")),
      );
      const exported = JSON.parse(await readFile(exportedPath, "utf8"));
      check(
        "exported board file contains the live scene",
        exported.schemaVersion === 1 &&
          Array.isArray(exported.scene?.elements) &&
          exported.scene.elements.length === manualSave.sceneCount,
        `${path.basename(exportedPath)}: ${
          exported.scene?.elements?.length ?? "no"
        } elements`,
      );
      exportedBoardPath = exportedPath;
      await waitFor("the export confirmation", async () =>
        evaluate(
          "Boolean([...document.querySelectorAll('.toast__message')].some((entry) => entry.textContent?.includes('Downloaded ')))",
        ),
      );
    }

    await evaluate("window.__underlay.flush()");
    await sleep(300);
    const savedStatus = await evaluate(() => ({
      status: window.__underlay.getSaveStatus(),
      pill: document.querySelector(".save-pill")?.textContent?.trim() ?? "",
      stored: JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]"),
    }));
    const elementCount = (await scene()).length;
    const boardId = (await evaluate("window.__underlay.getBoard()")).id;
    check(
      "autosave writes the full scene to local storage",
      Array.isArray(savedStatus.stored) &&
        savedStatus.stored.some(
          (entry) => entry.id === boardId && entry.scene.elements.length === elementCount,
        ),
      savedStatus.pill,
    );
    await screenshot("06-saved");

    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor("Underlay to boot after reload", async () =>
      evaluate(
        "Boolean(document.querySelector('.excalidraw') && window.__underlay && window.__underlay.getAppState())",
      ),
    );
    await sleep(900);
    const afterReload = await evaluate(() => ({
      board: window.__underlay.getBoard(),
      scene: window.__underlay.getScene(),
      theme: document.documentElement.dataset.theme,
    }));
    check("reload reopens the same board", afterReload.board.id === boardId);
    check(
      "reload restores every element including the sticky label",
      afterReload.scene.length === elementCount &&
        afterReload.scene.some((element) => element.text === "Hello Underlay"),
      `${afterReload.scene.length} vs ${elementCount}`,
    );
    check("theme defaults to dark before toggling", afterReload.theme === "dark");
    await screenshot("07-reloaded");

    const lightButton = await evaluate(() => {
      const rect = document
        .querySelector('[aria-label="Use light theme"]')
        .getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(lightButton.x, lightButton.y);
    await waitFor("the light theme to apply", async () =>
      evaluate("document.documentElement.dataset.theme === 'light'"),
    );
    await sleep(400);
    check(
      "light theme updates Excalidraw controls without changing the saved board background",
      (await evaluate(
        "document.querySelector('.excalidraw').classList.contains('theme--dark')",
      )) === false &&
        (await evaluate(
          "window.__underlay.getAppState().viewBackgroundColor",
        )) === "#101522",
    );
    await screenshot("08-light");

    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor("Underlay to boot after the theme change", async () =>
      evaluate(
        "Boolean(document.querySelector('.excalidraw') && window.__underlay && window.__underlay.getAppState())",
      ),
    );
    await sleep(900);
    check(
      "the theme choice survives a restart",
      (await evaluate("document.documentElement.dataset.theme")) === "light",
    );

    await press(",", "Comma", 188, 2);
    await waitFor("the settings dialog to open", async () =>
      evaluate(
        "Boolean(document.querySelector('dialog[open]') && document.querySelector('dialog[open] .dialog__title')?.textContent === 'Settings')",
      ),
    );
    check("Ctrl+, opens settings", true);
    await screenshot("09-settings");

    const backgroundOptionFound = await evaluate(() => {
      const section = [...document.querySelectorAll(".settings-section")].find(
        (entry) => entry.querySelector(".settings-section__title")?.textContent === "This board",
      );
      const button = [...section.querySelectorAll(".swatch")].find(
        (entry) => entry.getAttribute("title") === "Mist",
      );
      if (!button) return false;
      button.click();
      return true;
    });
    let backgroundNow = "";
    try {
      await waitFor("the board background to change", async () => {
        backgroundNow = await evaluate(
          "window.__underlay.getAppState().viewBackgroundColor",
        );
        return backgroundNow === "#EDF2EF";
      });
    } catch {
      // The assertion below reports the actual value.
    }
    check(
      "board background can be changed and is applied",
      backgroundOptionFound && backgroundNow === "#EDF2EF",
      backgroundNow,
    );
    await evaluate("window.__underlay.flush()");
    await sleep(200);
    const storedBackground = await evaluate((id) => {
      const boards = JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]");
      return boards.find((entry) => entry.id === id)?.scene?.appState
        ?.viewBackgroundColor;
    }, boardId);
    check(
      "board background is written to the saved board",
      storedBackground === "#EDF2EF",
      storedBackground,
    );
    await screenshot("10-background");

    await press("Escape", "Escape", 27);
    await sleep(250);
    const boardsButton = await evaluate(() => {
      const rect = document
        .querySelector('[aria-label="Open boards"]')
        .getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(boardsButton.x, boardsButton.y);
    await waitFor("the board library to open", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('dialog[open] .dialog__title')].some((entry) => entry.textContent === 'Boards'))",
      ),
    );
    check(
      "board library lists the current board",
      (await evaluate("document.querySelectorAll('.board-row').length")) === 1,
    );
    await screenshot("11-library");

    const newBoardButton = await evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(
        (entry) => entry.textContent?.trim() === "New board",
      );
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(newBoardButton.x, newBoardButton.y);
    await waitFor("the new board name dialog to open", async () =>
      evaluate(
        "Boolean(document.querySelector('#name-dialog-form input') && document.querySelector('dialog[open] #name-dialog-form'))",
      ),
    );
    await evaluate(() => {
      const input = document.querySelector("#name-dialog-form input");
      input.focus();
      input.select();
    });
    await sleep(100);
    await insertText("E2E second board");
    await sleep(100);
    const typedName = await evaluate(
      "document.querySelector('#name-dialog-form input').value",
    );
    check("board name input accepts typing", typedName === "E2E second board", typedName);
    const createButton = await evaluate(() => {
      const button = [...document.querySelectorAll("dialog button")].find(
        (entry) => entry.textContent?.trim() === "Create board",
      );
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(createButton.x, createButton.y);
    await waitFor("the new board to become active", async () => {
      const board = await evaluate("window.__underlay.getBoard()");
      return board?.name === "E2E second board";
    });
    await sleep(300);
    check(
      "creating a named board starts with an empty canvas",
      (await scene()).length === 0,
    );
    check(
      "both boards are stored",
      (await evaluate(
        "JSON.parse(localStorage.getItem('underlay.boards.v1') ?? '[]').length",
      )) === 2,
    );
    await screenshot("12-new-board");

    await click(boardsButton.x, boardsButton.y);
    await waitFor("the board library to reopen", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('dialog[open] .dialog__title')].some((entry) => entry.textContent === 'Boards'))",
      ),
    );
    const firstBoardRow = await evaluate(() => {
      const row = [...document.querySelectorAll(".board-row")].find((entry) =>
        entry.textContent?.includes("My first board"),
      );
      const button = row.querySelector(".board-row__main");
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(firstBoardRow.x, firstBoardRow.y);
    await waitFor("the first board to reopen", async () => {
      const board = await evaluate("window.__underlay.getBoard()");
      return board?.id === boardId;
    });
    await sleep(400);
    check(
      "switching boards restores the original scene",
      (await scene()).length === elementCount,
    );
    await screenshot("13-switched-back");

    if (exportedBoardPath) {
      const menuButtonAgain = await evaluate(() => {
        const rect = document
          .querySelector(".dropdown-menu-button")
          .getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      await click(menuButtonAgain.x, menuButtonAgain.y);
      await sleep(250);
      const importItem = await evaluate(() => {
        const item = [...document.querySelectorAll(".dropdown-menu-item")].find((entry) =>
          entry.textContent?.includes("Import board"),
        );
        if (!item) return null;
        const rect = item.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      check("the import board menu item is available", Boolean(importItem));
      if (importItem) {
        await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });
        cdp.fileChooser = null;
        await click(importItem.x, importItem.y);
        await waitFor(
          "the import file chooser",
          async () => Boolean(cdp.fileChooser),
          12000,
          120,
        );
        check(
          "the import file chooser opens",
          Boolean(cdp.fileChooser?.backendNodeId),
        );
        if (cdp.fileChooser?.backendNodeId) {
          await cdp.send("DOM.setFileInputFiles", {
            files: [exportedBoardPath],
            backendNodeId: cdp.fileChooser.backendNodeId,
          });
        }
        await cdp.send("Page.setInterceptFileChooserDialog", { enabled: false });
        await waitFor("the imported board to activate", async () => {
          const board = await evaluate("window.__underlay.getBoard()");
          return board?.id !== boardId;
        });
        await sleep(300);
        const imported = await evaluate(() => ({
          board: window.__underlay.getBoard(),
          scene: window.__underlay.getScene(),
          count: JSON.parse(localStorage.getItem("underlay.boards.v1") ?? "[]")
            .length,
          name: window.__underlay.getBoard()?.name,
        }));
        check(
          "importing a board file restores its scene",
          imported.count === 3 &&
            imported.scene.length === elementCount &&
            imported.board.id !== boardId,
          `${imported.name}: ${imported.scene.length} elements, ${imported.count} boards`,
        );
        await screenshot("14-imported");
      }
    }

    const menuButtonForImage = await evaluate(() => {
      const rect = document
        .querySelector(".dropdown-menu-button")
        .getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    await click(menuButtonForImage.x, menuButtonForImage.y);
    await sleep(250);
    const imageExportItem = await evaluate(() => {
      const item = [...document.querySelectorAll(".dropdown-menu-item")].find((entry) =>
        entry.textContent?.includes("Export as image"),
      );
      if (!item) return null;
      const rect = item.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    check("the PNG export menu item is available", Boolean(imageExportItem));
    if (imageExportItem) {
      await click(imageExportItem.x, imageExportItem.y);
      const pngPath = await waitFor(
        "the PNG export download",
        async () => {
          const files = await readdir(downloadsDir).catch(() => []);
          const png = files.find((file) => file.endsWith(".png"));
          return png ? path.join(downloadsDir, png) : null;
        },
        20000,
      );
      const pngBytes = await readFile(pngPath);
      const pngSignature = pngBytes.subarray(1, 4).toString("ascii");
      check(
        "PNG export writes a valid image",
        pngBytes.length > 1000 &&
          pngBytes[0] === 0x89 &&
          pngSignature === "PNG",
        `${path.basename(pngPath)}: ${pngBytes.length} bytes`,
      );
    }

    check(
      "no uncaught page exceptions",
      cdp.exceptions.length === 0,
      cdp.exceptions.join(" | ").slice(0, 400),
    );

    await evaluate("window.__underlay.flush()");
  } finally {
    if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    browser.kill();
    await sleep(300);
  }

  log("");
  if (failures.length > 0) {
    log(`${failures.length} check(s) failed:`);
    for (const failure of failures) log(` - ${failure}`);
    process.exitCode = 1;
  } else {
    log("All browser checks passed.");
    if (notes.length > 0) notes.forEach((note) => log(`NOTE  ${note}`));
  }
}

main().catch((error) => {
  log(`E2E harness error: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
