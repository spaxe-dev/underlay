# Deep, read-only enumeration of the desktop hierarchy on Windows 11 26xxx.
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class W2 {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern long GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint tid);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public struct POINT { public int X, Y; }
  public static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static string TitleOf(IntPtr h) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
  public static string Describe(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    long style = GetWindowLongPtr(h, -16);
    long ex = GetWindowLongPtr(h, -20);
    RECT r; GetWindowRect(h, out r);
    IntPtr parent = GetParent(h);
    return String.Format("hwnd=0x{0:X} parent=0x{1:X} class={2} title='{3}' pid={4} vis={5} style=0x{6:X8} ex=0x{7:X8} rect=({8},{9})-({10},{11})",
      h.ToInt64(), parent.ToInt64(), ClassOf(h), TitleOf(h), pid, IsWindowVisible(h), style, ex, r.Left, r.Top, r.Right, r.Bottom);
  }
  public static List<IntPtr> Children(IntPtr h) {
    var list = new List<IntPtr>();
    EnumChildWindows(h, (c, l) => { if (GetParent(c) == h) list.Add(c); return true; }, IntPtr.Zero);
    return list;
  }
  public static void Tree(IntPtr h, int depth, int max, List<string> lines) {
    lines.Add(new string(' ', depth * 2) + Describe(h));
    if (depth >= max) return;
    foreach (var c in Children(h)) Tree(c, depth + 1, max, lines);
  }
}
"@
$lines = New-Object System.Collections.Generic.List[string]
$tops = New-Object System.Collections.Generic.List[IntPtr]
$cb = [W2+EnumProc]{ param($h, $l) $tops.Add($h); return $true }
[void][W2]::EnumWindows($cb, [IntPtr]::Zero)

$progman = [W2]::FindWindowW('Progman', $null)
Write-Output ("FindWindowW('Progman') = 0x{0:X}" -f $progman.ToInt64())
$worker = [W2]::FindWindowW('WorkerW', $null)
Write-Output ("FindWindowW('WorkerW') = 0x{0:X}" -f $worker.ToInt64())

Write-Output "`n=== Progman subtree (depth 8) ==="
if ($progman -ne [IntPtr]::Zero) { $lines.Clear(); [W2]::Tree($progman, 0, 8, $lines); $lines | ForEach-Object { Write-Output $_ } }

Write-Output "`n=== Any window whose subtree contains SHELLDLL_DefView / SysListView32 ==="
foreach ($h in $tops) {
  $sub = New-Object System.Collections.Generic.List[string]
  $found = $false
  $all = New-Object System.Collections.Generic.List[IntPtr]
  $cc = [W2+EnumProc]{ param($c, $l) $all.Add($c); return $true }
  [void][W2]::EnumChildWindows($h, $cc, [IntPtr]::Zero)
  foreach ($c in $all) { if ([W2]::ClassOf($c) -eq 'SHELLDLL_DefView') { $found = $true } }
  if ($found) {
    Write-Output ("TOP {0}" -f [W2]::Describe($h))
    $lines.Clear(); [W2]::Tree($h, 0, 6, $lines); $lines | ForEach-Object { Write-Output ("  " + $_) }
  }
}

Write-Output "`n=== Hit-test probes (screen points) ==="
foreach ($pt in @(@(20,20), @(960,540), @(100,1000), @(1900,10))) {
  $p = New-Object W2+POINT
  $p.X = $pt[0]; $p.Y = $pt[1]
  $h = [W2]::WindowFromPoint($p)
  Write-Output ("screen ({0},{1}) -> {2}" -f $pt[0], $pt[1], [W2]::Describe($h))
  $p2 = New-Object W2+POINT; $p2.X = $pt[0]; $p2.Y = $pt[1]
  [void][W2]::ScreenToClient($h, [ref]$p2)
  Write-Output ("  client ({0},{1})" -f $p2.X, $p2.Y)
}

Write-Output "`n=== Explorer PIDs / session ==="
Get-Process explorer | Select-Object Id,SessionId,StartTime | Format-List
Write-Output ("Current session: " + [System.Diagnostics.Process]::GetCurrentProcess().SessionId)
