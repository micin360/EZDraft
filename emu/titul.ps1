# The title of the app's window from its start on, each change with its time (the window hidden at first too).
# -Proces AIDraft-Test2 -Ms 12000: waits for the process, then prints "<ms> <skryte|videt> <title>".
param([string]$Proces, [int]$Ms = 12000, [switch]$Cas)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Tit {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static string Of(uint pid) { string o = ""; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p != pid) return true; var c = new StringBuilder(64); GetClassNameW(h, c, 64); if (c.ToString() != "Tauri Window") return true; var t = new StringBuilder(300); GetWindowTextW(h, t, 300); o = (IsWindowVisible(h) ? "videt " : "skryte ") + t; return false; }, IntPtr.Zero); return o; }
}
'@
$t = [Diagnostics.Stopwatch]::StartNew(); $id = 0; $last = ''; $t1 = 0
[Console]::Out.WriteLine('hlidam')
while ($t.ElapsedMilliseconds -lt $Ms) {
  if (-not $id) { $p = Get-Process -Name $Proces -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { $id = [uint32]$p.Id; $t1 = $t.ElapsedMilliseconds } else { Start-Sleep -Milliseconds 10; continue } }
  $x = [Tit]::Of($id); if ($x -and $x -ne $last) { $last = $x; $kdy = [long]($t.ElapsedMilliseconds - $t1); if ($Cas) { $kdy = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }; [Console]::Out.WriteLine("$kdy $x") }
  Start-Sleep -Milliseconds 3
}
