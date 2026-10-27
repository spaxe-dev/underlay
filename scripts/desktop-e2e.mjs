import { spawn, spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appExe = path.join(projectRoot, "build", "tauri-target", "debug", "underlay.exe");
const dataRoot = path.join(projectRoot, "userdata", "desktop-e2e");
const webviewRoot = path.join(dataRoot, "webview2");
const artifactsDir = path.join(projectRoot, "artifacts", "desktop");
const debugPort = 9334;
const debugArgs = `--remote-debugging-port=${debugPort} --remote-allow-origins=*`;

const failures = [];
const notes = [];
const skips = [];
let sessionLocked = false;

function log(message) {
  process.stdout.write(`${message}\n`);
}

function check(name, condition, detail = "") {
  if (condition) log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  else {
    log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
    failures.push(name);
  }
}

function skip(name, reason) {
  skips.push(name);
  log(`SKIP  ${name} — ${reason}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, fn, timeout = 15000, interval = 150) {
  const started = Date.now();
  let lastError;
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

function powershell(script) {
  const result = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 30000 },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `PowerShell exited with ${result.status}`);
  }
  return result.stdout.trim();
}

const WINDOW_HELPER = `
using System;
using System.Text;
using System.Runtime.InteropServices;
public class VW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr Find(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p;
      GetWindowThreadProcessId(h, out p);
      if (p == pid) {
        var c = new StringBuilder(128);
        GetClassName(h, c, 128);
        if (c.ToString() == "Tauri Window") { found = h; return false; }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}`;

function windowInfo() {
  const script = `
Add-Type -TypeDefinition '${WINDOW_HELPER.replace(/'/g, "''")}'
$p = Get-Process underlay -ErrorAction Stop | Select-Object -First 1
$h = [VW]::Find([uint32]$p.Id)
$r = New-Object VW+RECT
$visible = $false
if ($h -ne [IntPtr]::Zero) {
  [VW]::GetWindowRect($h, [ref]$r) | Out-Null
  $visible = [VW]::IsWindowVisible($h)
}
$ex = if ($h -ne [IntPtr]::Zero) { [VW]::GetWindowLong($h, -20) } else { 0 }
[PSCustomObject]@{
  handle = $h.ToInt64()
  visible = $visible
  left = $r.Left; top = $r.Top; right = $r.Right; bottom = $r.Bottom
  exStyle = $ex
} | ConvertTo-Json -Compress`;
  return JSON.parse(powershell(script));
}

function screenInfo() {
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$w = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
[PSCustomObject]@{ width = $b.Width; height = $b.Height; workWidth = $w.Width; workHeight = $w.Height } | ConvertTo-Json -Compress`;
  return JSON.parse(powershell(script));
}

function sendHotkey(name) {
  const keys = { b: 0x42, d: 0x44, x: 0x58 };
  const vk = keys[name];
  const script = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class VK { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'
[VK]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
[VK]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
[VK]::keybd_event(${vk},0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[VK]::keybd_event(${vk},0,2,[UIntPtr]::Zero)
[VK]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
[VK]::keybd_event(0x11,0,2,[UIntPtr]::Zero)`;
  powershell(script);
}

function closeWindow() {
  const script = `
Add-Type -TypeDefinition '${WINDOW_HELPER.replace(/'/g, "''")}'
$p = Get-Process underlay -ErrorAction Stop | Select-Object -First 1
$h = [VW]::Find([uint32]$p.Id)
if ($h -ne [IntPtr]::Zero) {
  [VW]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
}`;
  powershell(script);
}

function appRunning() {
  try {
    return powershell("if (Get-Process underlay -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }") === "yes";
  } catch {
    return false;
  }
}

async function waitForExit() {
  await waitFor("the app process to exit", () => !appRunning(), 20000, 300);
  await waitFor(
    "the webview debug port to close",
    async () => {
      try {
        await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        return false;
      } catch {
        return true;
      }
    },
    10000,
    250,
  );
  await sleep(400);
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) {
          entry.reject(new Error(`${entry.method}: ${message.error.message}`));
        } else entry.resolve(message.result);
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails;
        this.exceptions.push(
          details.exception?.description ?? details.text ?? "Unknown exception",
        );
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function launch(extraArgs = []) {
  await rm(webviewRoot, { recursive: true, force: true });
  const child = spawn(appExe, extraArgs, {
    cwd: projectRoot,
    env: {
      ...process.env,
      UNDERLAY_DATA_DIR: dataRoot,
      WEBVIEW2_USER_DATA_FOLDER: webviewRoot,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: debugArgs,
    },
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  let target = null;
  await waitFor(
    "the desktop webview to expose a debug target",
    async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (!response.ok) return false;
      const targets = await response.json();
      target = targets.find((entry) => entry.type === "page");
      return Boolean(target?.webSocketDebuggerUrl);
    },
    25000,
    300,
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const cdp = new Cdp(socket);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("DOM.enable");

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
    await writeFile(
      path.join(artifactsDir, `${name}.png`),
      Buffer.from(data, "base64"),
    );
    log(`SAVE  artifacts/desktop/${name}.png`);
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

  const insertText = async (text) => {
    await cdp.send("Input.insertText", { text });
  };

  const scene = () => evaluate("window.__underlay.getScene()");
  const appState = () => evaluate("window.__underlay.getAppState()");

  return { cdp, evaluate, screenshot, click, doubleClick, press, insertText, scene, appState };
}

async function boardFiles() {
  const dir = path.join(dataRoot, "boards");
  const files = await readdir(dir).catch(() => []);
  return files.filter((file) => file.endsWith(".underlay.json"));
}

async function readBoard(file) {
  return JSON.parse(await readFile(path.join(dataRoot, "boards", file), "utf8"));
}

async function main() {
  await mkdir(artifactsDir, { recursive: true });
  await rm(dataRoot, { recursive: true, force: true });
  try {
    sessionLocked =
      powershell(
        "if (Get-Process LogonUI -ErrorAction SilentlyContinue) { 'locked' } else { 'unlocked' }",
      ) === "locked";
  } catch {
    sessionLocked = false;
  }
  if (sessionLocked) {
    log("NOTE  Windows session is locked; OS-level hotkey dispatch checks will be skipped.");
  }

  let app = await launch();
  try {
    const { cdp, evaluate, screenshot, click, doubleClick, press, insertText, scene } = app;
    await waitFor("Underlay to finish booting", async () =>
      evaluate(
        "Boolean(document.querySelector('.excalidraw') && window.__underlay && window.__underlay.getAppState())",
      ),
    );
    await sleep(800);

    const boot = await evaluate(() => ({
      storeKind: window.__underlay.storeKind,
      title: document.title,
      board: window.__underlay.getBoard(),
      welcome: Boolean(document.querySelector(".welcome-screen-center")),
      canvas: Boolean(document.querySelector("canvas")),
      desktopHint: Boolean(document.querySelector(".desktop-hint")),
    }));
    check("the desktop webview uses the Tauri store", boot.storeKind === "tauri", boot.storeKind);
    check("the desktop window renders the canvas", boot.canvas && Boolean(boot.board?.id), boot.title);
    check("desktop mode is off at launch", !boot.desktopHint);
    const infoAtLaunch = windowInfo();
    check("the window is visible at launch", infoAtLaunch.visible === true);
    await screenshot("01-desktop-boot");

    await press(",", "Comma", 188, 2);
    await waitFor("the settings dialog", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('dialog[open] .dialog__title')].some((entry) => entry.textContent === 'Settings'))",
      ),
    );
    await sleep(400);
    const settings = await evaluate(() => ({
      text: document.querySelector("dialog[open]")?.innerText ?? "",
      autostart: document
        .querySelector('[role="switch"][aria-label="Launch at login"]')
        ?.getAttribute("aria-checked"),
      closeToTray: document
        .querySelector('[role="switch"][aria-label="Close to tray"]')
        ?.getAttribute("aria-checked"),
    }));
    check(
      "settings report the D: data folder",
      settings.text.includes("desktop-e2e"),
      "desktop-e2e",
    );
    check("launch at login is off by default", settings.autostart === "false", settings.autostart);
    check("close to tray is on by default", settings.closeToTray === "true", settings.closeToTray);
    await screenshot("02-desktop-settings");
    await press("Escape", "Escape", 27);
    await sleep(300);

    await evaluate("window.__underlay.addSticky()");
    await waitFor("a sticky note", async () => (await scene()).length >= 2);
    const stickyPoint = await evaluate(() => {
      const elements = window.__underlay.getScene();
      const note = elements.find((element) => element.type === "rectangle");
      const state = window.__underlay.getAppState();
      const zoom = state.zoom?.value ?? state.zoom;
      const rect = document.querySelector(".excalidraw").getBoundingClientRect();
      return {
        x: rect.left + (note.x + note.width / 2 + state.scrollX) * zoom,
        y: rect.top + (note.y + note.height / 2 + state.scrollY) * zoom,
      };
    });
    await doubleClick(stickyPoint.x, stickyPoint.y);
    await waitFor("the sticky text editor", async () =>
      evaluate("document.activeElement?.tagName === 'TEXTAREA'"),
    );
    await insertText("Desktop says hi");
    await press("Escape", "Escape", 27);
    await waitFor("the sticky text to commit", async () =>
      (await scene()).some((element) => element.text === "Desktop says hi"),
    );

    await press("s", "KeyS", 83, 2);
    await waitFor("the Ctrl+S confirmation", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('.toast__message')].some((entry) => entry.textContent?.includes('Board saved.')))",
      ),
    );
    const saved = await waitFor("the board file on disk", async () => {
      for (const file of await boardFiles()) {
        const board = await readBoard(file);
        if (board.scene?.elements?.some((element) => element.text === "Desktop says hi")) {
          return { file, board };
        }
      }
      return null;
    });
    check(
      "Ctrl+S writes the board to the D: data folder",
      saved.board.scene.elements.length === (await scene()).length,
      saved.file,
    );
    await screenshot("03-desktop-sticky");

    const boardId = (await evaluate("window.__underlay.getBoard()")).id;
    const countBeforeReload = (await scene()).length;
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor("the desktop app to reload", async () =>
      evaluate(
        "Boolean(document.querySelector('.excalidraw') && window.__underlay && window.__underlay.getAppState())",
      ),
    );
    await sleep(900);
    const reloaded = await evaluate(() => ({
      id: window.__underlay.getBoard()?.id,
      scene: window.__underlay.getScene(),
    }));
    check(
      "reloading the desktop app restores the saved board",
      reloaded.id === boardId &&
        reloaded.scene.length === countBeforeReload &&
        reloaded.scene.some((element) => element.text === "Desktop says hi"),
      `${reloaded.scene.length} elements`,
    );

    const clickHint = async (selector, labelText) => {
      const point = await evaluate(
        (selector, labelText) => {
          const candidates = [...document.querySelectorAll(selector)];
          const element = labelText
            ? candidates.find((entry) => entry.textContent?.includes(labelText))
            : candidates[0];
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        },
        selector,
        labelText ?? "",
      );
      if (!point) throw new Error(`Could not find ${labelText ?? selector}`);
      await click(point.x, point.y);
      await sleep(350);
    };

    const clickMenuItem = async (label) => {
      const button = await evaluate(() => {
        const rect = document
          .querySelector(".dropdown-menu-button")
          .getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      await click(button.x, button.y);
      await sleep(250);
      const item = await evaluate((text) => {
        const entry = [...document.querySelectorAll(".dropdown-menu-item")].find(
          (candidate) => candidate.textContent?.includes(text),
        );
        if (!entry) return null;
        const rect = entry.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }, label);
      if (!item) throw new Error(`Could not find the ${label} menu item`);
      await click(item.x, item.y);
      await sleep(400);
    };

    if (sessionLocked) {
      await evaluate("window.__TAURI_INTERNALS__.invoke('hide_main_window')");
      await waitFor("the window to hide", async () => windowInfo().visible === false);
      check("the canvas window hides", true);
      await evaluate("window.__TAURI_INTERNALS__.invoke('show_main_window')");
      await waitFor("the window to show again", async () => windowInfo().visible === true);
      check("the canvas window returns", true);
      skip("Ctrl+Alt+B hotkey dispatch", "Windows session locked");
    } else {
      sendHotkey("b");
      await waitFor("the window to hide", async () => windowInfo().visible === false);
      check("Ctrl+Alt+B hides the canvas", true);
      sendHotkey("b");
      await waitFor("the window to show again", async () => windowInfo().visible === true);
      check("Ctrl+Alt+B shows the canvas again", true);
    }

    if (sessionLocked) {
      await clickMenuItem("Desktop mode");
    } else {
      sendHotkey("d");
    }
    await waitFor("desktop mode to enter", async () =>
      evaluate("document.querySelector('.app')?.classList.contains('app--desktop')"),
    );
    await sleep(900);
    const desktopInfo = windowInfo();
    const screen = screenInfo();
    const viewport = await evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      availWidth: window.screen.availWidth,
      availHeight: window.screen.availHeight,
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
    }));
    check(
      sessionLocked
        ? "the app menu enters desktop mode without covering the taskbar"
        : "Ctrl+Alt+D fills the desktop without covering the taskbar",
      viewport.width === viewport.availWidth &&
        viewport.height === viewport.availHeight &&
        viewport.height < viewport.screenHeight,
      `${viewport.width}x${viewport.height} on ${viewport.screenWidth}x${viewport.screenHeight} (work ${viewport.availWidth}x${viewport.availHeight})`,
    );
    check(
      "desktop mode shows its control hint",
      await evaluate("Boolean(document.querySelector('.desktop-hint'))"),
    );
    check(
      "desktop mode keeps the canvas interactive (not no-activate)",
      (desktopInfo.exStyle & 0x08000000) === 0,
      `exStyle 0x${desktopInfo.exStyle.toString(16)}`,
    );
    await screenshot("04-desktop-mode");

    if (sessionLocked) {
      await clickHint(".desktop-hint__button", "Click-through");
    } else {
      sendHotkey("x");
    }
    await waitFor("click-through to engage", async () =>
      evaluate(
        "Boolean(document.querySelector('.desktop-hint--passive'))",
      ),
    );
    const clickThroughInfo = windowInfo();
    check(
      sessionLocked
        ? "the desktop hint enables click-through"
        : "Ctrl+Alt+X enables click-through",
      (clickThroughInfo.exStyle & 0x20) === 0x20 &&
        (clickThroughInfo.exStyle & 0x80000) === 0x80000,
      `exStyle 0x${clickThroughInfo.exStyle.toString(16)}`,
    );
    await screenshot("05-click-through");
    if (sessionLocked) {
      await evaluate(
        "window.__TAURI_INTERNALS__.invoke('set_click_through_command', { enabled: false })",
      );
      await sleep(400);
    } else {
      sendHotkey("x");
    }
    await waitFor("click-through to disengage", async () =>
      evaluate("!document.querySelector('.desktop-hint--passive')"),
    );
    const restoredInfo = windowInfo();
    check(
      sessionLocked
        ? "click-through can be turned off again"
        : "Ctrl+Alt+X restores canvas clicks",
      (restoredInfo.exStyle & 0x20) === 0,
      `exStyle 0x${restoredInfo.exStyle.toString(16)}`,
    );

    if (sessionLocked) {
      await clickHint(".desktop-hint__button--exit");
    } else {
      sendHotkey("d");
    }
    await waitFor("desktop mode to exit", async () =>
      evaluate("!document.querySelector('.app')?.classList.contains('app--desktop')"),
    );
    await sleep(700);
    const normalInfo = windowInfo();
    const normalWidth = normalInfo.right - normalInfo.left;
    const normalHeight = normalInfo.bottom - normalInfo.top;
    check(
      "exiting desktop mode restores the normal window",
      normalInfo.visible && normalWidth < screen.workWidth && normalHeight < screen.workHeight,
      `${normalWidth}x${normalHeight}`,
    );
    await screenshot("06-desktop-restored");

    const countBeforeClose = (await scene()).length;
    await evaluate("window.__underlay.addSticky()");
    const countAfterAdd = await waitFor("the new sticky to appear", async () => {
      const count = (await scene()).length;
      return count > countBeforeClose ? count : null;
    });
    closeWindow();
    await waitFor("the close-to-tray handshake", async () => windowInfo().visible === false);
    const afterClose = await waitFor("the close-save handshake to reach disk", async () => {
      for (const file of await boardFiles()) {
        const board = await readBoard(file);
        if (board.scene?.elements?.length === countAfterAdd) return board;
      }
      return null;
    });
    check(
      "closing flushes pending edits and hides to the tray",
      afterClose.scene.elements.length === countAfterAdd,
      `${afterClose.scene.elements.length} elements`,
    );
    if (sessionLocked) {
      await evaluate("window.__TAURI_INTERNALS__.invoke('show_main_window')");
    } else {
      sendHotkey("b");
    }
    await waitFor("the canvas to return after close", async () => windowInfo().visible === true);
    check(
      "the canvas returns with the last edit intact",
      (await scene()).length === countAfterAdd,
    );

    check(
      "no uncaught webview exceptions",
      cdp.exceptions.length === 0,
      cdp.exceptions.join(" | ").slice(0, 400),
    );

    await evaluate("window.__TAURI_INTERNALS__.invoke('quit_app')").catch(() => undefined);
    await waitForExit();
    app.cdp.socket.close();
    app = null;
  } finally {
    if (app) {
      app.cdp.socket.close();
      powershell("Stop-Process -Name underlay -Force -ErrorAction SilentlyContinue; exit 0");
    }
  }

  const autostartApp = await launch(["--autostart"]);
  try {
    const { evaluate } = autostartApp;
    await waitFor("the quiet startup webview", async () =>
      evaluate("Boolean(window.__underlay && document.querySelector('.excalidraw'))"),
    );
    await sleep(600);
    const quiet = windowInfo();
    check(
      "launch at login (--autostart) starts hidden in the tray",
      quiet.visible === false,
      `visible=${quiet.visible}`,
    );
    if (sessionLocked) {
      await evaluate("window.__TAURI_INTERNALS__.invoke('show_main_window')");
    } else {
      sendHotkey("b");
    }
    await waitFor("the tray canvas", async () => windowInfo().visible === true);
    check(
      sessionLocked
        ? "the quiet launch can be revealed from the tray"
        : "the global hotkey reveals the quiet launch",
      true,
    );
    await evaluate("window.__TAURI_INTERNALS__.invoke('quit_app')").catch(() => undefined);
    await waitForExit();
    autostartApp.cdp.socket.close();
  } finally {
    powershell("Stop-Process -Name underlay -Force -ErrorAction SilentlyContinue; exit 0");
  }

  log("");
  if (failures.length > 0) {
    log(`${failures.length} check(s) failed:`);
    for (const failure of failures) log(` - ${failure}`);
    process.exitCode = 1;
  } else {
    log(
      skips.length > 0
        ? `All runnable desktop checks passed (${skips.length} skipped).`
        : "All desktop checks passed.",
    );
    if (notes.length > 0) notes.forEach((note) => log(`NOTE  ${note}`));
    if (skips.length > 0) skips.forEach((name) => log(`NOTE  skipped: ${name}`));
  }
}

main().catch((error) => {
  log(`Desktop E2E harness error: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
