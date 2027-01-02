# A slow drag with the real mouse: press, small steps, release. Prints "stisk" and "pusteno" at those moments.
param([int]$X1, [int]$Y1, [int]$X2, [int]$Y2, [int]$Ms = 2600)
Add-Type -Namespace Tah -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, System.UIntPtr e);
'@
[void][Tah.U]::SetProcessDPIAware()
function Move-Mouse([double]$x, [double]$y) { [void][Tah.U]::SetCursorPos([int][Math]::Round($x), [int][Math]::Round($y)); [Tah.U]::mouse_event(1, 0, 0, 0, [UIntPtr]::Zero) }
Move-Mouse $X1 $Y1; Start-Sleep -Milliseconds 250
[Tah.U]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [Console]::Out.WriteLine('stisk')
$n = 26
for ($i = 1; $i -le $n; $i++) { Move-Mouse ($X1 + ($X2 - $X1) * $i / $n) ($Y1 + ($Y2 - $Y1) * $i / $n); Start-Sleep -Milliseconds ([int]($Ms / $n)) }
foreach ($d in 1, 0, 1, 0) { Start-Sleep -Milliseconds 40; Move-Mouse ($X2 + $d) $Y2 }
Start-Sleep -Milliseconds 200
[Tah.U]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); [Console]::Out.WriteLine('pusteno')
