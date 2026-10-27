# Read-only probes: desktop icons via UI Automation and a Progman capture.
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class W3 {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  public struct RECT { public int Left, Top, Right, Bottom; }
  public static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  public static string TitleOf(IntPtr h) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return sb.ToString(); }
}
"@
$tops = New-Object System.Collections.Generic.List[IntPtr]
$cb = [W3+EnumProc]{ param($h, $l) $tops.Add($h); return $true }
[void][W3]::EnumWindows($cb, [IntPtr]::Zero)
$progman = $tops | Where-Object { [W3]::ClassOf($_) -eq 'Progman' } | Select-Object -First 1
Write-Output ("Progman hwnd: 0x{0:X}" -f $progman.ToInt64())
$r = New-Object W3+RECT
[void][W3]::GetWindowRect($progman, [ref]$r)
$w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [W3]::PrintWindow($progman, $hdc, 2)
$g.ReleaseHdc($hdc)
$g.Dispose()
$outDir = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path 'artifacts\recon'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$path = Join-Path $outDir 'progman-printwindow.png'
$bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ("PrintWindow ok={0} -> {1} ({2}x{3})" -f $ok, $path, $w, $h)

Write-Output "`n=== UIA desktop root children ==="
$root = [System.Windows.Automation.AutomationElement]::RootElement
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$child = $walker.GetFirstChild($root)
$idx = 0
while ($child -ne $null) {
  $c = $child.Current
  if ($c.ClassName -match 'Progman|WorkerW|SysListView|DirectUI|SHELLDLL') {
    Write-Output ("[{0}] class={1} name='{2}' rect={3}" -f $idx, $c.ClassName, $c.Name, $c.BoundingRectangle)
  }
  $child = $walker.GetNextSibling($child)
  $idx++
}

Write-Output "`n=== Search UIA subtree for desktop list / icons ==="
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'SysListView32')
$lists = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
Write-Output ("SysListView32 elements: " + $lists.Count)
foreach ($list in $lists) {
  $lc = $list.Current
  Write-Output ("LIST name='{0}' class={1} rect={2} offscreen={3}" -f $lc.Name, $lc.ClassName, $lc.BoundingRectangle, $lc.IsOffscreen)
  $items = $list.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  Write-Output ("  children: " + $items.Count)
  $n = 0
  foreach ($item in $items) {
    $ic = $item.Current
    Write-Output ("  [{0}] name='{1}' type={2} rect={3} offscreen={4}" -f $n, $ic.Name, $ic.ControlType.ProgrammaticName, $ic.BoundingRectangle, $ic.IsOffscreen)
    $n++
    if ($n -ge 20) { break }
  }
}

Write-Output "`n=== Probe UIA ElementFromPoint at a few coordinates ==="
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class P3 {
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  public struct POINT { public int X, Y; }
}
"@
foreach ($pt in @(@(20,20), @(20,200), @(960,540))) {
  $p = New-Object System.Windows.Automation.Point($pt[0], $pt[1])
  $el = [System.Windows.Automation.AutomationElement]::FromPoint($p)
  if ($el -ne $null) {
    $ec = $el.Current
    Write-Output ("({0},{1}) -> class={2} name='{3}' type={4}" -f $pt[0], $pt[1], $ec.ClassName, $ec.Name, $ec.ControlType.ProgrammaticName)
  } else { Write-Output ("({0},{1}) -> none" -f $pt[0], $pt[1]) }
}
