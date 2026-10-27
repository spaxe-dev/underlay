import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appExe =
  process.env.UNDERLAY_DESKTOP_EXE ??
  path.join(projectRoot, "build", "tauri-target", "release", "underlay.exe");
const dataRoot =
  process.env.UNDERLAY_DESKTOP_DATA ??
  path.join(projectRoot, "userdata", "release-smoke");
const webviewRoot = path.join(dataRoot, "webview2");
const artifactsDir = path.join(projectRoot, "artifacts", "desktop-release");
const debugPort = Number(process.env.UNDERLAY_DESKTOP_CDP_PORT ?? 9335);

const failures = [];
const skips = [];
let sessionLocked = false;

function log(message) {
  process.stdout.write(`${message}\n`);
}

function check(name, condition, detail = "") {
  if (condition) log(`PASS  ${name}${detail ? ` (${detail})` : ""}`);
  else {
    failures.push(name);
    log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

function skip(name, reason) {
  skips.push(name);
  log(`SKIP  ${name} — ${reason}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description, fn, timeout = 15000, interval = 200) {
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
public class VWR {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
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
$h = [VWR]::Find([uint32]$p.Id)
[PSCustomObject]@{
  visible = if ($h -ne [IntPtr]::Zero) { [VWR]::IsWindowVisible($h) } else { $false }
} | ConvertTo-Json -Compress`;
  return JSON.parse(powershell(script));
}

function sendHotkey(name) {
  const keys = { b: 0x42, d: 0x44, x: 0x58 };
  const vk = keys[name];
  const script = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class VKR { [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'
[VKR]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
[VKR]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
[VKR]::keybd_event(${vk},0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[VKR]::keybd_event(${vk},0,2,[UIntPtr]::Zero)
[VKR]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
[VKR]::keybd_event(0x11,0,2,[UIntPtr]::Zero)`;
  powershell(script);
}

function appRunning() {
  try {
    return (
      powershell(
        "if (Get-Process underlay -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }",
      ) === "yes"
    );
  } catch {
    return false;
  }
}

async function waitForExit() {
  await waitFor("the app process to exit", () => !appRunning(), 15000, 300);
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
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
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

async function boardFiles() {
  return (await readdir(path.join(dataRoot, "boards")).catch(() => []))
    .filter((file) => file.endsWith(".underlay.json"));
}

async function launch() {
  const child = spawn(appExe, [], {
    cwd: projectRoot,
    env: {
      ...process.env,
      UNDERLAY_DATA_DIR: dataRoot,
      WEBVIEW2_USER_DATA_FOLDER: webviewRoot,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-allow-origins=*`,
    },
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  let target = null;
  await waitFor(
    "the release webview to expose a debug target",
    async () => {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (!response.ok) return false;
      const targets = await response.json();
      target = targets.find((entry) => entry.type === "page");
      return Boolean(target?.webSocketDebuggerUrl);
    },
    30000,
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

  return { cdp, evaluate };
}

async function main() {
  if (!existsSync(appExe)) {
    throw new Error(
      `Release executable not found at ${appExe}. Run "npm run desktop:build" first.`,
    );
  }
  const safeDataRoot = path.join(projectRoot, "userdata") + path.sep;
  if (!path.resolve(dataRoot).startsWith(safeDataRoot)) {
    throw new Error(`Refusing to clear a test data folder outside ${safeDataRoot}`);
  }
  if (appRunning()) {
    throw new Error("An Underlay process is already running. Quit it before the release smoke test.");
  }
  await rm(dataRoot, { recursive: true, force: true });
  await mkdir(artifactsDir, { recursive: true });
  await mkdir(path.join(dataRoot, "webview2"), { recursive: true });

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

  const app = await launch();
  try {
    const { cdp, evaluate } = app;
    await waitFor("the release app to boot", async () =>
      evaluate(
        "Boolean(document.querySelector('.excalidraw') && document.querySelector('.board-title__name'))",
      ),
    );
    await sleep(900);

    const boot = await evaluate(() => ({
      href: location.href,
      title: document.title,
      boardName: document.querySelector(".board-title__name")?.textContent,
      canvas: Boolean(document.querySelector("canvas")),
      highlighter: Boolean(
        document.querySelector('[aria-label="Activate highlighter"]'),
      ),
    }));
    log(`INFO  release URL ${boot.href}`);
    check(
      "the release app renders the canvas",
      boot.canvas && boot.title.includes("Underlay"),
      `${boot.boardName}; ${boot.title}`,
    );
    check(
      "the packaged frontend is embedded (not the Vite dev server)",
      !/localhost:1420|127\.0\.0\.1:1420/.test(boot.href),
      boot.href,
    );
    check(
      "the release build includes the highlighter action",
      boot.highlighter,
    );

    const board = await waitFor("the initial board file on disk", async () => {
      const files = await boardFiles();
      return files[0] ?? null;
    });
    check("the release app creates its board through the Tauri store", Boolean(board), board);

    await evaluate("document.querySelector('.topbar__sticky').click()");
    const saved = await waitFor("the sticky to autosave to disk", async () => {
      for (const file of await boardFiles()) {
        const parsed = JSON.parse(
          await readFile(path.join(dataRoot, "boards", file), "utf8"),
        );
        if (parsed.scene?.elements?.length >= 1) return { file, parsed };
      }
      return null;
    });
    check(
      "drawing autosaves to the release data folder",
      saved.parsed.scene.elements.length >= 1,
      saved.file,
    );

    await evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await waitFor("the Ctrl+S confirmation", async () =>
      evaluate(
        "Boolean([...document.querySelectorAll('.toast__message')].some((entry) => entry.textContent?.includes('Board saved.')))",
      ),
    );
    check("Ctrl+S confirms a save in the release build", true);

    const boardId = await evaluate(async () => {
      const boards = await window.__TAURI_INTERNALS__.invoke("list_boards");
      return boards?.[0]?.id ?? null;
    });
    const beforeReload = await evaluate(async (id) => {
      const loaded = await window.__TAURI_INTERNALS__.invoke("load_board", { id });
      return loaded.board.scene.elements.length;
    }, boardId);
    await cdp.send("Page.reload", { ignoreCache: true });
    await waitFor("the release app to reload", async () =>
      evaluate("Boolean(document.querySelector('.excalidraw'))"),
    );
    await sleep(900);
    const afterReload = await evaluate(async (id) => {
      const loaded = await window.__TAURI_INTERNALS__.invoke("load_board", { id });
      return loaded.board.scene.elements.length;
    }, boardId);
    check(
      "reloading the release app restores the saved board",
      afterReload === beforeReload && afterReload >= 1,
      `${afterReload} elements`,
    );

    if (sessionLocked) {
      await evaluate("window.__TAURI_INTERNALS__.invoke('hide_main_window')");
      await waitFor("the release window to hide", async () => windowInfo().visible === false);
      check("the release window hides via its desktop command", true);
      await evaluate("window.__TAURI_INTERNALS__.invoke('show_main_window')");
      await waitFor("the release window to return", async () => windowInfo().visible === true);
      check("the release window returns via its desktop command", true);
      skip("Ctrl+Alt+B hotkey dispatch", "Windows session locked");

      await evaluate(
        "window.__TAURI_INTERNALS__.invoke('set_desktop_mode_command', { enabled: true })",
      );
      await waitFor("release desktop mode", async () =>
        evaluate("document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
      check(
        "desktop mode works in the release build",
        await evaluate("document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
      await evaluate(
        "window.__TAURI_INTERNALS__.invoke('set_desktop_mode_command', { enabled: false })",
      );
      await waitFor("release desktop mode to exit", async () =>
        evaluate("!document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
      skip("Ctrl+Alt+D hotkey dispatch", "Windows session locked");
    } else {
      sendHotkey("b");
      await waitFor("the release window to hide", async () => windowInfo().visible === false);
      check("Ctrl+Alt+B hides the release window", true);
      sendHotkey("b");
      await waitFor("the release window to return", async () => windowInfo().visible === true);
      check("Ctrl+Alt+B shows the release window", true);

      sendHotkey("d");
      await waitFor("release desktop mode", async () =>
        evaluate("document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
      check(
        "desktop mode works in the release build",
        await evaluate("document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
      sendHotkey("d");
      await waitFor("release desktop mode to exit", async () =>
        evaluate("!document.querySelector('.app')?.classList.contains('app--desktop')"),
      );
    }

    await sleep(400);
    const image = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await writeFile(
      path.join(artifactsDir, "01-release.png"),
      Buffer.from(image.data, "base64"),
    );
    log("SAVE  artifacts/desktop-release/01-release.png");

    check(
      "no uncaught release webview exceptions",
      cdp.exceptions.length === 0,
      cdp.exceptions.join(" | ").slice(0, 400),
    );

    await evaluate("window.__TAURI_INTERNALS__.invoke('quit_app')").catch(() => undefined);
    await waitForExit();
    cdp.socket.close();
  } finally {
    if (appRunning()) {
      powershell("Stop-Process -Name underlay -Force -ErrorAction SilentlyContinue; exit 0");
    }
  }

  log("");
  if (failures.length > 0) {
    log(`${failures.length} release check(s) failed:`);
    for (const failure of failures) log(` - ${failure}`);
    process.exitCode = 1;
  } else {
    log(
      skips.length > 0
        ? `All runnable release checks passed (${skips.length} skipped).`
        : "All release checks passed.",
    );
  }
  if (skips.length > 0) skips.forEach((name) => log(`NOTE  skipped: ${name}`));
}

main().catch((error) => {
  log(`Release smoke harness error: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
