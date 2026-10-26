# Enumerates the live Windows desktop window hierarchy. Read-only.
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class W {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern long GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static string TitleOf(IntPtr h) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
  public static string Describe(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    long style = GetWindowLongPtr(h, -16);
    long ex = GetWindowLongPtr(h, -20);
    RECT r; GetWindowRect(h, out r);
    return String.Format("hwnd=0x{0:X} class={1} title='{2}' pid={3} visible={4} style=0x{5:X8} ex=0x{6:X8} rect=({7},{8})-({9},{10})",
      h.ToInt64(), ClassOf(h), TitleOf(h), pid, IsWindowVisible(h), style, ex, r.Left, r.Top, r.Right, r.Bottom);
  }
}
"@
function Show-Tree([IntPtr]$h, [int]$depth, [int]$maxDepth) {
  $pad = '  ' * $depth
  Write-Output ($pad + [W]::Describe($h))
  if ($depth -lt $maxDepth) {
    $children = New-Object System.Collections.Generic.List[IntPtr]
    $cb = [W+EnumProc]{ param($c, $l) $children.Add($c); return $true }
    [void][W]::EnumChildWindows($h, $cb, [IntPtr]::Zero)
    # EnumChildWindows is recursive; list only direct children.
    foreach ($c in $children) {
      if ([W]::GetParent($c) -eq $h) { Show-Tree $c ($depth + 1) $maxDepth }
    }
  }
}
Write-Output "=== TOP-LEVEL WINDOWS (z-order top to bottom) ==="
$tops = New-Object System.Collections.Generic.List[IntPtr]
$cb = [W+EnumProc]{ param($h, $l) $tops.Add($h); return $true }
[void][W]::EnumWindows($cb, [IntPtr]::Zero)
$i = 0
foreach ($h in $tops) {
  $cls = [W]::ClassOf($h)
  if ($cls -in @('Progman','WorkerW','SHELLDLL_DefView','Shell_TrayWnd','SysListView32','Windows.UI.Core.CoreWindow','ApplicationFrameWindow')) {
    Write-Output ("[{0}] {1}" -f $i, [W]::Describe($h))
  }
  $i++
}
Write-Output ""
Write-Output "=== Progman children (recursive to depth 5) ==="
$progman = [W]::FindWindowEx([IntPtr]::Zero, [IntPtr]::Zero, 'Progman', $null)
if ($progman -ne [IntPtr]::Zero) { Show-Tree $progman 0 5 } else { Write-Output "Progman not found" }
Write-Output ""
Write-Output "=== All top-level WorkerW windows ==="
foreach ($h in $tops) {
  if ([W]::ClassOf($h) -eq 'WorkerW') { Show-Tree $h 0 2 }
}
Write-Output ""
Write-Output "=== DefView ownership ==="
$defview = [W]::FindWindowEx([IntPtr]::Zero, [IntPtr]::Zero, 'SHELLDLL_DefView', $null)
if ($defview -eq [IntPtr]::Zero) { Write-Output "No top-level SHELLDLL_DefView" }
else {
  $p = [W]::GetParent($defview)
  Write-Output ("DefView {0} parent {1}" -f [W]::Describe($defview), [W]::Describe($p))
  $list = [W]::FindWindowEx($defview, [IntPtr]::Zero, 'SysListView32', $null)
  if ($list -ne [IntPtr]::Zero) { Write-Output ("Icon list: " + [W]::Describe($list)) }
}
Write-Output ""
Write-Output "=== OS / displays ==="
Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber | Format-List
Get-CimInstance Win32_VideoController | Select-Object Name,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate | Format-List
Get-ItemProperty 'HKCU:\Control Panel\Desktop\WindowMetrics' -Name AppliedDPI -ErrorAction SilentlyContinue | Select-Object AppliedDPI
