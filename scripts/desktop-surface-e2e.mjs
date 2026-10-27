import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appExe =
  process.env.UNDERLAY_DESKTOP_EXE ??
  path.join(projectRoot, "build", "tauri-target", "debug", "underlay.exe");
const dataRoot = path.join(projectRoot, "userdata", "desktop-surface-e2e");
const artifactsDir = path.join(projectRoot, "artifacts", "desktop-surface");
const debugPort = Number(process.env.UNDERLAY_SURFACE_CDP_PORT ?? 9337);
const debugArgs = `--remote-debugging-port=${debugPort} --remote-allow-origins=*`;
const failures = [];
const notes = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
function note(message) {
  notes.push(message);
  log(`NOTE  ${message}`);
}

const PS_STATE = `
Add-Type -Namespace V -Name S -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);
[DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
public delegate bool EnumProc(IntPtr h, IntPtr p);
public struct RECT { public int L,T,R,B; }
'@
$apps = @(Get-Process underlay -ErrorAction SilentlyContinue)
$ids = @($apps | ForEach-Object { $_.Id })
$wins = New-Object System.Collections.ArrayList
$cb = [V.S+EnumProc]{
  param($h, $p)
  $procId = 0
  [void][V.S]::GetWindowThreadProcessId($h, [ref]$procId)
  if ($ids -contains [int]$procId) {
    $cn = New-Object System.Text.StringBuilder 256
    [void][V.S]::GetClassName($h, $cn, 256)
    $tt = New-Object System.Text.StringBuilder 256
    [void][V.S]::GetWindowText($h, $tt, 256)
    $r = New-Object V.S+RECT
    [void][V.S]::GetWindowRect($h, [ref]$r)
    [void]$wins.Add([pscustomobject]@{
      H = ('0x{0:X}' -f $h.ToInt64()); Vis = [V.S]::IsWindowVisible($h);
      Class = $cn.ToString(); Title = $tt.ToString(); W = $r.R - $r.L; Ht = $r.B - $r.T
    })
  }
  return $true
}
[void][V.S]::EnumWindows($cb, [IntPtr]::Zero)
$prog = [V.S]::FindWindow('Progman', [NullString]::Value)
$def = [V.S]::FindWindowEx($prog, [IntPtr]::Zero, 'SHELLDLL_DefView', [NullString]::Value)
$lv = if ($def -ne [IntPtr]::Zero) { [V.S]::FindWindowEx($def, [IntPtr]::Zero, 'SysListView32', 'FolderView') } else { [IntPtr]::Zero }
$iconCount = if ($lv -ne [IntPtr]::Zero) { [V.S]::SendMessage($lv, 0x1004, [IntPtr]::Zero, [IntPtr]::Zero).ToInt64() } else { -1 }
$fg = [V.S]::GetForegroundWindow()
$fgPid = 0
[void][V.S]::GetWindowThreadProcessId($fg, [ref]$fgPid)
[pscustomobject]@{
  appCount = $apps.Count;
  tauriVisible = [bool](@($wins | Where-Object { $_.Vis -and $_.Class -eq 'Tauri Window' }).Count);
  largeVisible = @($wins | Where-Object { $_.Vis -and $_.W -ge 320 -and $_.Ht -ge 240 } | ForEach-Object { $_.H + ' ' + $_.Class + ' ' + $_.W + 'x' + $_.Ht });
  mainHidden = -not [bool](@($wins | Where-Object { $_.Vis -and $_.Class -eq 'Tauri Window' }).Count);
  proxy = ($prog -ne [IntPtr]::Zero) -and ([V.S]::FindWindow('UnderlayDesktopFocus', [NullString]::Value) -ne [IntPtr]::Zero);
  iconCount = $iconCount;
  iconsVisible = if ($lv -ne [IntPtr]::Zero) { [V.S]::IsWindowVisible($lv) } else { $false };
  foregroundPid = $fgPid;
} | ConvertTo-Json -Depth 4 -Compress
`;

const PS_STARTUP_WATCH = `
Add-Type -Namespace V -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
public delegate bool EnumProc(IntPtr h, IntPtr p);
public struct RECT { public int L,T,R,B; }
'@
$deadline = (Get-Date).AddSeconds(__WATCH_SECONDS__)
$appPid = 0
$large = New-Object System.Collections.ArrayList
$focus = New-Object System.Collections.ArrayList
while ((Get-Date) -lt $deadline) {
  if ($appPid -eq 0) {
    $p = Get-Process underlay -ErrorAction SilentlyContinue | Sort-Object StartTime -Descending | Select-Object -First 1
    if ($p) { $appPid = $p.Id }
  }
  if ($appPid -ne 0) {
    $cb = [V.W+EnumProc]{
      param($h, $p)
      $procId = 0
      [void][V.W]::GetWindowThreadProcessId($h, [ref]$procId)
      if ($procId -eq $appPid -and [V.W]::IsWindowVisible($h)) {
        $cn = New-Object System.Text.StringBuilder 256
        [void][V.W]::GetClassName($h, $cn, 256)
        $r = New-Object V.W+RECT
        [void][V.W]::GetWindowRect($h, [ref]$r)
        if (($r.R - $r.L) -ge 320 -and ($r.B - $r.T) -ge 240) {
          $label = ('0x{0:X} {1} {2}x{3}' -f $h.ToInt64(), $cn.ToString(), ($r.R - $r.L), ($r.B - $r.T))
          if ($large -notcontains $label) { [void]$large.Add($label) }
        }
      }
      return $true
    }
    [void][V.W]::EnumWindows($cb, [IntPtr]::Zero)
    $fg = [V.W]::GetForegroundWindow()
    $fgPid = 0
    [void][V.W]::GetWindowThreadProcessId($fg, [ref]$fgPid)
    if ($fgPid -eq $appPid -and $focus -notcontains 'foreground') { [void]$focus.Add('foreground') }
  }
  Start-Sleep -Milliseconds 50
}
[pscustomobject]@{ appPid = $appPid; large = @($large); focus = @($focus) } | ConvertTo-Json -Depth 4 -Compress
`;

const PS_RESTART_EXPLORER = `
Add-Type -Namespace V -Name E -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);
[DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string n);
[DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
'@
$paths = New-Object System.Collections.ArrayList
try {
  $shell = New-Object -ComObject Shell.Application
  foreach ($w in @($shell.Windows())) {
    try {
      if ($w.Name -eq 'File Explorer') {
        $p = $w.Document.Folder.Self.Path
        if ($p -and $paths -notcontains $p) { [void]$paths.Add($p) }
      }
    } catch {}
  }
  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
} catch {}
$killed = New-Object System.Collections.ArrayList
foreach ($p in @(Get-Process explorer -ErrorAction SilentlyContinue)) {
  [void]$killed.Add($p.Id)
  try { Stop-Process -Id $p.Id -Force } catch {}
}
$started = $false
$ready = $false
$items = -1
$prog = [IntPtr]::Zero
$worker = [IntPtr]::Zero
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline) {
  if (-not (Get-Process explorer -ErrorAction SilentlyContinue) -and -not $started) {
    Start-Process explorer.exe
    $started = $true
  }
  $prog = [V.E]::FindWindow('Progman', [NullString]::Value)
  $def = if ($prog -ne [IntPtr]::Zero) { [V.E]::FindWindowEx($prog, [IntPtr]::Zero, 'SHELLDLL_DefView', [NullString]::Value) } else { [IntPtr]::Zero }
  $lv = if ($def -ne [IntPtr]::Zero) { [V.E]::FindWindowEx($def, [IntPtr]::Zero, 'SysListView32', 'FolderView') } else { [IntPtr]::Zero }
  if ($lv -ne [IntPtr]::Zero) {
    $items = [V.E]::SendMessage($lv, 0x1004, [IntPtr]::Zero, [IntPtr]::Zero).ToInt64()
    if ($items -ge 0) { $ready = $true; break }
  }
  Start-Sleep -Milliseconds 300
}
if ($prog -ne [IntPtr]::Zero) { $worker = [V.E]::FindWindowEx($prog, [IntPtr]::Zero, 'WorkerW', [NullString]::Value) }
$stillOpen = New-Object System.Collections.ArrayList
try {
  $shell = New-Object -ComObject Shell.Application
  foreach ($w in @($shell.Windows())) {
    try {
      if ($w.Name -eq 'File Explorer') { [void]$stillOpen.Add($w.Document.Folder.Self.Path) }
    } catch {}
  }
  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
} catch {}
$reopened = New-Object System.Collections.ArrayList
foreach ($p in $paths) {
  if ($stillOpen -notcontains $p) {
    try { Start-Process explorer.exe -ArgumentList ('"' + $p + '"'); [void]$reopened.Add($p) } catch {}
  }
}
[pscustomobject]@{
  killed = @($killed); started = $started; ready = $ready; items = $items;
  workerw = ($worker -ne [IntPtr]::Zero); paths = @($paths); reopened = @($reopened)
} | ConvertTo-Json -Depth 4 -Compress
`;

function powershell(script, timeout = 30000) {
  const result = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "-"],
    { input: script, encoding: "utf8", timeout },
  );
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `PowerShell exited with ${result.status}`);
  }
  return result.stdout.trim();
}
function state() {
  return JSON.parse(powershell(PS_STATE));
}
function watchStartup(seconds = 8) {
  const script = PS_STARTUP_WATCH.replace("__WATCH_SECONDS__", String(seconds));
  const proc = spawn(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "-"],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  proc.stdin.end(script);
  return proc;
}

async function cdp(expression, timeout = 8000) {
  const listResponse = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
    signal: AbortSignal.timeout(4000),
  });
  const targets = await listResponse.json();
  const target = targets.find((entry) => entry.type === "page");
  if (!target) throw new Error("No page target");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP open timeout")), timeout);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", (event) => { clearTimeout(timer); reject(event.error ?? new Error("CDP error")); }, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  try {
    await send("Runtime.enable");
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.text ?? "Evaluation failed");
    }
    return response.result.value;
  } finally {
    socket.close();
  }
}

async function waitFor(description, fn, timeout = 20000, interval = 250) {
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
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ""}`);
}

async function surfaceStatus() {
  return cdp('window.__TAURI_INTERNALS__.invoke("get_desktop_surface_status")');
}
async function invoke(command, args = {}) {
  return cdp(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
}

function spawnApp(args) {
  return spawn(appExe, args, {
    cwd: projectRoot,
    windowsHide: true,
    env: {
      ...process.env,
      UNDERLAY_DATA_DIR: dataRoot,
      WEBVIEW2_USER_DATA_FOLDER: path.join(dataRoot, "webview2"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: debugArgs,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitForExit(proc, timeout = 15000) {
  if (proc.exitCode !== null) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeout);
    proc.once("exit", () => { clearTimeout(timer); resolve(true); });
  });
}

async function quit(proc) {
  try {
    await invoke("quit_app");
  } catch {
    try { proc.kill(); } catch {}
  }
  const exited = await waitForExit(proc, 12000);
  if (!exited) {
    try { proc.kill(); } catch {}
    await waitForExit(proc, 5000);
  }
  await sleep(800);
}

async function assertCleanup(label, expectedIcons) {
  const after = state();
  check(`${label}: the app process exits`, after.appCount === 0, `processes=${after.appCount}`);
  check(`${label}: no focus proxy window remains`, after.proxy === false);
  check(`${label}: no hidden editor window remains`, after.tauriVisible === false);
  check(
    `${label}: desktop icons stay visible`,
    after.iconsVisible === true && (expectedIcons < 0 || after.iconCount === expectedIcons),
    `icons=${after.iconCount}/${expectedIcons}`,
  );
}

async function main() {
  await mkdir(artifactsDir, { recursive: true });
  await rm(dataRoot, { recursive: true, force: true });
  await mkdir(dataRoot, { recursive: true });
  await writeFile(
    path.join(dataRoot, "settings.json"),
    JSON.stringify(
      {
        closeToTray: true,
        defaultBackground: "slate",
        schemaVersion: 1,
        startupSurface: "canvas",
        theme: "dark",
      },
      null,
      2,
    ),
  );
  const before = state();
  if (before.appCount !== 0) {
    throw new Error("Another Underlay instance is running; quit it before the surface test.");
  }
  const expectedIcons = before.iconCount;
  check("desktop icon listview is visible before the test", before.iconsVisible === true, `icons=${expectedIcons}`);

  let watcher = watchStartup();
  let watcherOut = "";
  watcher.stdout.on("data", (chunk) => { watcherOut += chunk.toString(); });
  const watcherDone = new Promise((resolve) => watcher.once("exit", resolve));

  const app = spawnApp(["--autostart"]);
  let appLog = "";
  app.stdout.on("data", (chunk) => { appLog += chunk.toString(); });
  app.stderr.on("data", (chunk) => { appLog += chunk.toString(); });

  try {
    await waitFor("the canvas to boot", async () => {
      const status = await surfaceStatus();
      return status.attached;
    }, 30000, 500);
    const boot = await waitFor("the canvas page", () =>
      cdp(`(() => window.__underlay ? {
        title: document.title,
        store: window.__underlay.storeKind,
        board: window.__underlay.getBoard()?.id,
        scene: window.__underlay.getScene().length,
        desktopHint: Boolean(document.querySelector(".desktop-hint")),
      } : null)()`), 30000);
    check("canvas boot uses the Tauri store", boot.store === "tauri", boot.store);
    check("canvas boot has a board", Boolean(boot.board), boot.title);
    const status = await surfaceStatus();
    check("startup attaches the desktop surface", status.attached === true);
    check("startup leaves the canvas interactive", status.interactive === true);
    check("startup is not in safe mode", status.disabled === false);
    const iconsDuring = await waitFor("icon geometry", async () => {
      const current = await surfaceStatus();
      return current.iconGeometry === "ready" ? current : null;
    }, 20000, 500);
    check("icon geometry becomes ready", iconsDuring.iconGeometry === "ready");
    const bootState = state();
    check("the main window stays hidden after attach", bootState.mainHidden === true);
    check("desktop icons remain visible under the canvas", bootState.iconsVisible === true, `icons=${bootState.iconCount}`);
    note(appLog.includes("attached behind desktop icons") ? "app log reports attachment" : "attachment log line not observed");
    await watcherDone;
    const watch = JSON.parse(watcherOut.trim() || "{}");
    check("startup watcher saw the app process", (watch.appPid ?? 0) > 0, JSON.stringify(watch));
    check("no editor window becomes visible during sign-in startup", (watch.large ?? []).length === 0, JSON.stringify(watch.large ?? []));
    check("startup does not take the foreground", (watch.focus ?? []).length === 0, JSON.stringify(watch.focus ?? []));
    const capture = await cdp('(() => { const c = document.querySelector("canvas"); return c ? true : false; })()');
    check("the page renders a canvas element", capture === true);

    await invoke("detach_desktop_surface");
    await waitFor("detach", async () => !(await surfaceStatus()).attached);
    await sleep(700);
    const detached = state();
    check("detach restores a visible normal window", detached.tauriVisible === true);
    check("detach keeps desktop icons visible", detached.iconsVisible === true, `icons=${detached.iconCount}`);

    await invoke("attach_desktop_surface");
    await waitFor("reattach", async () => (await surfaceStatus()).attached);
    await sleep(700);
    const reattached = state();
    check("reattach hides the normal window again", reattached.mainHidden === true);
    const iconCountAfterReattach = reattached.iconCount;
    check("reattach preserves the icon count", iconCountAfterReattach === expectedIcons, `${iconCountAfterReattach}/${expectedIcons}`);
    const sceneBefore = await cdp("window.__underlay.getScene().length");

    watcher = watchStartup();
    watcherOut = "";
    watcher.stdout.on("data", (chunk) => { watcherOut += chunk.toString(); });
    const lossWatcher = new Promise((resolve) => watcher.once("exit", resolve));
    await cdp('(() => { window.__TAURI_INTERNALS__.invoke("simulate_window_loss").catch(() => {}); return true; })()');
    const recovered = await waitFor("window-loss recovery", async () => {
      const current = await surfaceStatus();
      return current.attached ? current : null;
    }, 50000, 700);
    check("recovery reattaches the desktop surface", recovered.attached === true);
    await sleep(1000);
    const recoveredScene = await cdp("window.__underlay.getScene().length");
    check("recovery restores the board content", recoveredScene >= sceneBefore, `${recoveredScene}/${sceneBefore}`);
    const recoveredState = state();
    check("recovery keeps the main window hidden", recoveredState.mainHidden === true);
    check("recovery keeps desktop icons visible", recoveredState.iconsVisible === true, `icons=${recoveredState.iconCount}`);
    await lossWatcher;
    const lossWatch = JSON.parse(watcherOut.trim() || "{}");
    check("recovery watcher saw the app process", (lossWatch.appPid ?? 0) > 0, JSON.stringify(lossWatch));
    check("recovery does not flash the editor window", (lossWatch.large ?? []).length === 0, JSON.stringify(lossWatch.large ?? []));

    if (process.env.UNDERLAY_TEST_EXPLORER_RESTART === "1") {
      log("NOTE  restarting Explorer to verify shell recovery (disruptive, explicit opt-in)");
      const sceneBeforeShell = await cdp("window.__underlay.getScene().length");
      watcher = watchStartup(45);
      watcherOut = "";
      watcher.stdout.on("data", (chunk) => { watcherOut += chunk.toString(); });
      const shellWatcher = new Promise((resolve) => watcher.once("exit", resolve));
      const restart = JSON.parse(powershell(PS_RESTART_EXPLORER, 60000));
      check("Explorer restarts with an icon list", restart.ready === true, JSON.stringify(restart));
      note(
        `Explorer restart killed=${(restart.killed ?? []).join(",") || "none"} ` +
          `started=${restart.started} items=${restart.items} workerw=${restart.workerw}`,
      );
      const shellStatus = await waitFor("the desktop surface after an Explorer restart", async () => {
        const current = await surfaceStatus();
        return current.attached && current.iconGeometry === "ready" ? current : null;
      }, 90000, 1000);
      check("the desktop surface reattaches after an Explorer restart", shellStatus.attached === true);
      await sleep(1500);
      const shellState = state();
      check("the main window stays hidden after an Explorer restart", shellState.mainHidden === true);
      check(
        "desktop icons return after an Explorer restart",
        shellState.iconsVisible === true,
        `icons=${shellState.iconCount}`,
      );
      const sceneAfterShell = await cdp("window.__underlay.getScene().length");
      check(
        "board content survives an Explorer restart",
        sceneAfterShell >= sceneBeforeShell,
        `${sceneAfterShell}/${sceneBeforeShell}`,
      );
      await shellWatcher;
      const shellWatch = JSON.parse(watcherOut.trim() || "{}");
      check(
        "Explorer watcher saw the app process",
        (shellWatch.appPid ?? 0) > 0,
        JSON.stringify(shellWatch),
      );
      check(
        "Explorer recovery does not flash the editor window",
        (shellWatch.large ?? []).length === 0,
        JSON.stringify(shellWatch.large ?? []),
      );
      check(
        "Explorer recovery does not take the foreground",
        (shellWatch.focus ?? []).length === 0,
        JSON.stringify(shellWatch.focus ?? []),
      );
      if ((restart.paths ?? []).length) {
        note(
          `captured Explorer folders: ${(restart.paths ?? []).length}, reopened: ${(restart.reopened ?? []).length}`,
        );
      }
    }

    await quit(app);
    await assertCleanup("quit", expectedIcons);

    const safeApp = spawnApp(["--safe-mode", "--autostart"]);
    try {
      await waitFor("the safe-mode window", () => cdp("Boolean(document.querySelector('.excalidraw'))"), 30000, 500);
      const safeStatus = await surfaceStatus();
      check("safe mode disables the desktop surface", safeStatus.disabled === true);
      check("safe mode stays detached", safeStatus.attached === false);
      const safeState = state();
      check("safe mode shows the normal window", safeState.tauriVisible === true);
      let refused = "";
      try {
        await invoke("attach_desktop_surface");
      } catch (error) {
        refused = String(error);
      }
      check("safe mode refuses to attach", refused.includes("safe mode"), refused);
    } finally {
      await quit(safeApp);
    }
    await assertCleanup("safe mode quit", expectedIcons);
  } finally {
    if (app.exitCode === null) {
      try { app.kill(); } catch {}
      await waitForExit(app, 5000);
    }
    if (watcher.exitCode === null) {
      try { watcher.kill(); } catch {}
    }
  }

  log("");
  log(`${failures.length} failure(s), ${notes.length} note(s).`);
  if (failures.length) {
    for (const failure of failures) log(`  - ${failure}`);
    throw new Error("Desktop surface checks failed");
  }
  log("All desktop surface checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
