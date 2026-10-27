# Runs the Phase 0 desktop-host POC with a reversible Show Desktop toggle.
# The POC is a separate process; if it crashes or times out, Windows removes
# its windows and hooks. This wrapper always restores the desktop afterwards.
param(
    [ValidateSet('self-test', 'probe', 'human')]
    [string]$Mode = 'self-test',
    [int]$TimeoutSeconds = 120,
    # Temporarily shows desktop icons so the self-test can verify that icon
    # clicks pass through to Explorer. The previous visibility is restored.
    [switch]$ShowIconsForTest
)

$ErrorActionPreference = 'Stop'
$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Exe = Join-Path $Repo 'build\poc-target\debug\vanvas-desktop-host-poc.exe'
$ArtifactDir = Join-Path $Repo 'artifacts\poc'
New-Item -ItemType Directory -Force -Path $ArtifactDir | Out-Null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$RunLog = Join-Path $ArtifactDir "run-$Stamp.log"
$StdoutLog = Join-Path $ArtifactDir "poc-stdout-$Stamp.log"
$StderrLog = Join-Path $ArtifactDir "poc-stderr-$Stamp.log"
$Report = Join-Path $ArtifactDir "poc-report-$Stamp.txt"

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class VanvasPocWin32 {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public struct POINT { public int X, Y; }
}
"@

$script:LogLines = New-Object System.Collections.Generic.List[string]
function Log([string]$Message) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss.fff'), $Message
    $script:LogLines.Add($line)
    Write-Output $line
}

function Get-Class([IntPtr]$Hwnd) {
    if ($Hwnd -eq [IntPtr]::Zero) { return '' }
    $sb = New-Object System.Text.StringBuilder 256
    [void][VanvasPocWin32]::GetClassName($Hwnd, $sb, 256)
    return $sb.ToString()
}

function Get-Hit([int]$X, [int]$Y) {
    $p = New-Object VanvasPocWin32+POINT
    $p.X = $X; $p.Y = $Y
    $hit = [VanvasPocWin32]::WindowFromPoint($p)
    $root = [VanvasPocWin32]::GetAncestor($hit, 2)
    $pidValue = 0
    [void][VanvasPocWin32]::GetWindowThreadProcessId($root, [ref]$pidValue)
    [pscustomobject]@{
        Hwnd = $hit
        Class = (Get-Class $hit)
        RootHwnd = $root
        RootClass = (Get-Class $root)
        RootPid = $pidValue
    }
}

$script:ProbePoints = @(@(120, 400), @(960, 700), @(1500, 900), @(320, 900))
function Test-DesktopExposed {
    $explorer = Get-Process explorer -ErrorAction SilentlyContinue |
        Where-Object { $_.SessionId -eq [System.Diagnostics.Process]::GetCurrentProcess().SessionId } |
        Select-Object -First 1
    if (-not $explorer) { return $false }
    foreach ($pt in $script:ProbePoints) {
        $hit = Get-Hit $pt[0] $pt[1]
        if ($hit.RootClass -notin @('Progman', 'WorkerW')) { return $false }
        if ($hit.RootPid -ne $explorer.Id) { return $false }
    }
    return $true
}

function Show-Desktop {
    [VanvasPocWin32]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero)
    [VanvasPocWin32]::keybd_event(0x44, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 80
    [VanvasPocWin32]::keybd_event(0x44, 0, 2, [UIntPtr]::Zero)
    [VanvasPocWin32]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero)
}

function Wait-Exposure([bool]$Expected, [int]$TimeoutSeconds = 8) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if ((Test-DesktopExposed) -eq $Expected) { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Test-ShellRestored {
    $fg = [VanvasPocWin32]::GetForegroundWindow()
    $fgClass = Get-Class $fg
    if ($fgClass -notin @('Progman', 'WorkerW', 'SHELLDLL_DefView', 'SysListView32')) { return $true }
    return -not (Test-DesktopExposed)
}

function Get-DesktopIconState {
    $progman = [VanvasPocWin32]::FindWindow('Progman', [NullString]::Value)
    if ($progman -eq [IntPtr]::Zero) { return $null }
    $defview = [VanvasPocWin32]::FindWindowEx($progman, [IntPtr]::Zero, 'SHELLDLL_DefView', [NullString]::Value)
    if ($defview -eq [IntPtr]::Zero) { return $null }
    $list = [VanvasPocWin32]::FindWindowEx($defview, [IntPtr]::Zero, 'SysListView32', [NullString]::Value)
    if ($list -eq [IntPtr]::Zero) { return $null }
    [pscustomobject]@{
        Progman = $progman
        DefView = $defview
        List = $list
        Visible = [VanvasPocWin32]::IsWindowVisible($list)
        Count = [int][VanvasPocWin32]::SendMessage($list, 0x1004, [IntPtr]::Zero, [IntPtr]::Zero)
    }
}

function Set-DesktopIcons([bool]$Show) {
    $state = Get-DesktopIconState
    if (-not $state) { return $false }
    if ($state.Visible -eq $Show -and (-not $Show -or $state.Count -gt 0)) { return $true }
    [void][VanvasPocWin32]::SendMessage($state.DefView, 0x0111, [IntPtr]0x7402, [IntPtr]::Zero)
    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $deadline) {
        $now = Get-DesktopIconState
        if ($now -and $now.Visible -eq $Show -and (-not $Show -or $now.Count -gt 0)) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return $false
}

function Get-PocChildWindows {
    $progman = [IntPtr]::Zero
    $cb = [VanvasPocWin32+EnumProc]{
        param($h, $l)
        if ((Get-Class $h) -eq 'Progman') { $script:FoundProgman = $h }
        return $true
    }
    $script:FoundProgman = [IntPtr]::Zero
    [void][VanvasPocWin32]::EnumWindows($cb, [IntPtr]::Zero)
    $progman = $script:FoundProgman
    if ($progman -eq [IntPtr]::Zero) { return @() }
    $children = New-Object System.Collections.Generic.List[string]
    $cb2 = [VanvasPocWin32+EnumProc]{
        param($h, $l)
        $class = Get-Class $h
        if ($class -like 'VanvasDesktopHostPoc*') { $children.Add($class) }
        return $true
    }
    [void][VanvasPocWin32]::EnumChildWindows($progman, $cb2, [IntPtr]::Zero)
    return @($children)
}

$cursor = New-Object VanvasPocWin32+POINT
[void][VanvasPocWin32]::GetCursorPos([ref]$cursor)
$foregroundBefore = [VanvasPocWin32]::GetForegroundWindow()
$foregroundClassBefore = Get-Class $foregroundBefore
$wasExposed = Test-DesktopExposed
$weToggled = $false
$exitCode = $null
$proc = $null
$restored = $true
$iconsToggled = $false
$iconsVisibleBefore = $false

try {
    Log "mode=$Mode timeout=$TimeoutSeconds"
    Log ("cursor before=({0},{1}) foreground=0x{2:X} class={3}" -f $cursor.X, $cursor.Y, $foregroundBefore.ToInt64(), $foregroundClassBefore)
    Log "desktop exposed before=$wasExposed"

    if (-not (Test-Path -LiteralPath $Exe)) {
        throw "POC executable not found at $Exe; run cargo build first"
    }

    if ($Mode -ne 'probe' -and -not $wasExposed) {
        Log 'showing the desktop with Win+D (reversible)'
        Show-Desktop
        $weToggled = $true
        if (-not (Wait-Exposure $true 10)) {
            throw 'desktop did not become exposed after Win+D; aborting without running the POC'
        }
        Log 'desktop is now exposed'
    } elseif ($Mode -ne 'probe' -and $wasExposed) {
        Log 'desktop already exposed; leaving the shell state untouched'
    }

    $iconState = Get-DesktopIconState
    if ($null -eq $iconState) {
        Log 'desktop icon state unavailable; icon pass-through stays unverified'
    } else {
        $iconsVisibleBefore = [bool]$iconState.Visible
        if ($ShowIconsForTest -and -not $iconsVisibleBefore) {
            Log 'showing desktop icons temporarily for the pass-through check'
            if (Set-DesktopIcons $true) {
                $iconsToggled = $true
                Log 'desktop icons are now visible'
            } else {
                Log 'could not show desktop icons (shell did not respond); continuing with icons hidden'
            }
        } elseif ($ShowIconsForTest) {
            Log 'desktop icons were already visible; they will be left visible'
        }
    }

    $arguments = @('--report', $Report, '--duration', "$([Math]::Max(20, $TimeoutSeconds - 20))")
    if ($Mode -eq 'self-test') { $arguments += '--self-test' }
    elseif ($Mode -eq 'probe') { $arguments += '--probe' }

    Log ("starting POC: $Exe " + ($arguments -join ' '))
    # Start-Process -PassThru does not reliably expose ExitCode; use a raw
    # Process object with async stream reads so WaitForExit cannot deadlock.
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $Exe
    $psi.Arguments = $arguments -join ' '
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    Log ("POC pid=$($proc.Id)")

    $waitMs = $TimeoutSeconds * 1000
    $exited = $proc.WaitForExit($waitMs)
    if (-not $exited) {
        Log "POC did not exit within $TimeoutSeconds seconds; terminating it"
        try { $proc.Kill() } catch { Log "kill failed: $($_.Exception.Message)" }
        [void]$proc.WaitForExit(5000)
        $exitCode = 124
    } else {
        [void]$proc.WaitForExit()
        $exitCode = $proc.ExitCode
    }
    try {
        $outText = $stdoutTask.Result
        if ($null -ne $outText) { Set-Content -Path $StdoutLog -Value $outText -Encoding UTF8 }
        $errText = $stderrTask.Result
        if ($null -ne $errText) { Set-Content -Path $StderrLog -Value $errText -Encoding UTF8 }
    } catch {
        Log ("stream capture error: " + $_.Exception.Message)
    }
    Log "POC exit code=$exitCode"

    Start-Sleep -Milliseconds 400
    $leftovers = Get-PocChildWindows
    if ($leftovers.Count -gt 0) {
        Log ("leftover POC child windows under Progman: " + ($leftovers -join ','))
    } else {
        Log 'no POC child windows remain under Progman'
    }
    $cursorAfter = New-Object VanvasPocWin32+POINT
    [void][VanvasPocWin32]::GetCursorPos([ref]$cursorAfter)
    Log ("cursor after POC=({0},{1})" -f $cursorAfter.X, $cursorAfter.Y)
} catch {
    Log ("ERROR: " + $_.Exception.Message)
    if (-not $exitCode) { $exitCode = 1 }
} finally {
    try {
        if ($iconsToggled) {
            if (Set-DesktopIcons $false) {
                Log 'desktop icons restored to hidden'
            } else {
                Log 'WARNING: desktop icons could not be restored to hidden'
            }
        }
        if ($weToggled) {
            Log ("restoring the previous desktop state (exposed={0}) with Win+D" -f $wasExposed)
            $restored = $false
            for ($attempt = 1; $attempt -le 3; $attempt++) {
                if (((Test-DesktopExposed) -eq $wasExposed) -and (Test-ShellRestored)) {
                    $restored = $true
                    break
                }
                Show-Desktop
                if (Wait-Exposure $wasExposed 8) {
                    $deadline = (Get-Date).AddSeconds(5)
                    while ((Get-Date) -lt $deadline -and -not (Test-ShellRestored)) {
                        Start-Sleep -Milliseconds 250
                    }
                    if (Test-ShellRestored) { $restored = $true; break }
                }
                Log ("restore attempt {0} did not settle; retrying" -f $attempt)
            }
            if ($foregroundBefore -ne [IntPtr]::Zero) {
                [void][VanvasPocWin32]::SetForegroundWindow($foregroundBefore)
            }
            [void][VanvasPocWin32]::SetCursorPos($cursor.X, $cursor.Y)
            Log "shell restored=$restored desktop_fully_exposed=$((Test-DesktopExposed)) cursor_restored=($($cursor.X),$($cursor.Y))"
        } else {
            Log 'wrapper did not toggle the desktop; no shell restore needed'
        }
    } catch {
        Log ("restore error: " + $_.Exception.Message)
        $restored = $false
    }
    $script:LogLines | Set-Content -Path $RunLog -Encoding UTF8
    Log "run log: $RunLog"
    if (Test-Path $StdoutLog) { Log "poc stdout: $StdoutLog ($((Get-Item $StdoutLog).Length) bytes)" }
    if (Test-Path $StderrLog) { Log "poc stderr: $StderrLog ($((Get-Item $StderrLog).Length) bytes)" }
    if (Test-Path $Report) { Log "poc report: $Report" }
    if (-not $restored) { Log 'WARNING: desktop restoration could not be verified' }
}

if ($exitCode -eq $null) { $exitCode = 1 }
exit [int]$exitCode
