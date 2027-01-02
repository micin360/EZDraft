# Vstupni server pro drive.mjs. Cte prikazy JSON ze stdin (jeden na radek; texty v base64 UTF-8) a na kazdy
# odpovi jednim radkem JSON. Drzi nacteny ui.ps1, aby se typ EzdUi neprekladal pri kazde akci.
# Soubor je bez BOM, proto v nem nejsou znaky s diakritikou.
#
# Meritko: navenek (v prikazech i odpovedich) jsou souradnice LOGICKE, stejne jako CSS pixely stranky.
# Uvnitr se proces hned na zacatku prepne na fyzicke pixely (SetProcessDPIAware) a prepocitava. Duvod: prvni
# pouziti UI Automation prepne proces na fyzicke pixely samo, a to uprostred behu - pak by GetWindowRect,
# WindowFromPoint i SetCursorPos zacaly vracet a brat jine cislo nez pred chvili.
# Funkce pojmenovavej Sloveso-Podstatne: kratky nazev (napr. H) prebije vestaveny alias (h = Get-History).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ui.ps1')
$sizesBefore = [EzdUi]::ScreenSizes()            # fyzicka sirka, vyska, logicka sirka, vyska (pred prepnutim)
[void][EzdUi]::SetProcessDPIAware()
$sizesAfter = [EzdUi]::ScreenSizes()
$script:Aware = ($sizesAfter[2] -eq $sizesAfter[0])
$script:Scale = 1.0
if ($script:Aware -and $sizesBefore[2] -gt 0) { $script:Scale = $sizesBefore[0] / $sizesBefore[2] }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$utf8 = New-Object Text.UTF8Encoding $false
$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true

function Send-Reply($o) { $stdout.WriteLine(($o | ConvertTo-Json -Compress -Depth 8)) }
function ConvertFrom-B64([string]$s) { $utf8.GetString([Convert]::FromBase64String($s)) }
function ConvertTo-Hwnd($v) { [IntPtr][int64]$v }
function ConvertTo-Phys($v) { [int][Math]::Round([double]$v * $script:Scale) }
function ConvertTo-Logical($v) { [int][Math]::Round([double]$v / $script:Scale) }
function Get-WinInfo([IntPtr]$h) {
    $r = Get-WinRect $h
    @{ hwnd = [int64]$h; title = [EzdUi]::Title($h); cls = [EzdUi]::ClassOf($h); pid = [int][EzdUi]::PidOf($h)
       l = (ConvertTo-Logical $r.Left); t = (ConvertTo-Logical $r.Top); r = (ConvertTo-Logical $r.Right); b = (ConvertTo-Logical $r.Bottom); enabled = [EzdUi]::IsWindowEnabled($h); owner = [int64][EzdUi]::GetWindow($h, 4) }
}
# Proces a vsichni jeho potomci (WebView2 bezi v podrizenych procesech).
function Get-ProcTree([int]$root) {
    $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
    $set = New-Object System.Collections.Generic.HashSet[int]
    [void]$set.Add($root)
    $grew = $true
    while ($grew) {
        $grew = $false
        foreach ($p in $all) { if ($set.Contains([int]$p.ParentProcessId) -and $set.Add([int]$p.ProcessId)) { $grew = $true } }
    }
    return @($set)
}
# Prvky okna pres UI Automation (nativni dialogy nejsou videt v DOM). UIA vraci fyzicke pixely.
function Get-UiaDump([IntPtr]$h, [int]$max) {
    $root = [Windows.Automation.AutomationElement]::FromHandle($h)
    $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
    $out = New-Object System.Collections.ArrayList
    foreach ($e in $all) {
        if ($out.Count -ge $max) { break }
        try { $c = $e.Current; $b = $c.BoundingRectangle } catch { continue }
        if ($b.IsEmpty -or $b.Width -lt 1) { continue }
        $type = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        $name = [string]$c.Name
        if (-not $name -and ($type -in 'Pane', 'Group', 'Custom', 'Separator', 'Image', 'ScrollBar', 'Thumb', 'TitleBar')) { continue }
        $val = ''
        try { $vp = $e.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern); if ($vp) { $val = [string]$vp.Current.Value } } catch { }
        [void]$out.Add(@{
            type = $type; name = $name.Substring(0, [Math]::Min(300, $name.Length)); id = [string]$c.AutomationId
            value = $val.Substring(0, [Math]::Min(200, $val.Length)); en = [bool]$c.IsEnabled; focus = [bool]$c.HasKeyboardFocus
            x = (ConvertTo-Logical ($b.X + $b.Width / 2)); y = (ConvertTo-Logical ($b.Y + $b.Height / 2))
            w = (ConvertTo-Logical $b.Width); h = (ConvertTo-Logical $b.Height)
        })
    }
    return $out
}
# Show-Window z ui.ps1 pracuje v souradnicich procesu (tady fyzickych), takze ho lze volat primo.

Send-Reply @{ ready = $true; aware = $script:Aware; scale = $script:Scale; screen = $sizesBefore }
while ($true) {
    $line = $stdin.ReadLine()
    if ($null -eq $line) { break }
    if (-not $line.Trim()) { continue }
    try {
        $c = $line | ConvertFrom-Json
        switch ($c.op) {
            'find' {
                # Okno aplikace podle tridy a velikosti: MainWindowHandle muze byt skryte okno -siw.
                $ids = @(Get-Process -Name $c.process -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
                $h = [EzdUi]::TopWindows() | Where-Object { ($ids -contains [int][EzdUi]::PidOf($_)) -and [EzdUi]::ClassOf($_) -eq 'Tauri Window' -and ((Get-WinRect $_).Right - (Get-WinRect $_).Left) -gt 50 } | Select-Object -First 1
                if ($h) { Send-Reply @{ ok = $true; win = (Get-WinInfo $h); pids = (Get-ProcTree ([int][EzdUi]::PidOf($h))) } } else { Send-Reply @{ ok = $false; error = 'no window of process ' + $c.process } }
            }
            'wins' {
                $pids = @($c.pids)
                $list = @([EzdUi]::TopWindows() | Where-Object { $pids -contains [int][EzdUi]::PidOf($_) } | ForEach-Object { Get-WinInfo $_ } | Where-Object { ($_.r - $_.l) -gt 1 })
                Send-Reply @{ ok = $true; wins = $list; fg = [int64][EzdUi]::GetForegroundWindow() }
            }
            'show' { $ok = Show-Window (ConvertTo-Hwnd $c.hwnd); [void][EzdUi]::Activate((ConvertTo-Hwnd $c.hwnd)); Send-Reply @{ ok = $true; shown = [bool]$ok; fg = (Get-WinInfo ([EzdUi]::GetForegroundWindow())) } }
            'activate' { $ok = [EzdUi]::Activate((ConvertTo-Hwnd $c.hwnd)); Send-Reply @{ ok = $true; shown = [bool]$ok; fg = (Get-WinInfo ([EzdUi]::GetForegroundWindow())) } }
            'size' { [void][EzdUi]::ShowWindow((ConvertTo-Hwnd $c.hwnd), 9); $ok = [EzdUi]::SetWindowPos((ConvertTo-Hwnd $c.hwnd), [IntPtr]::Zero, (ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y), (ConvertTo-Phys $c.w), (ConvertTo-Phys $c.h), 0x0014); Send-Reply @{ ok = $true; done = [bool]$ok; win = (Get-WinInfo (ConvertTo-Hwnd $c.hwnd)) } }
            'fg' { Send-Reply @{ ok = $true; fg = (Get-WinInfo ([EzdUi]::GetForegroundWindow())) } }
            'rootat' { $r = [EzdUi]::RootAt((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y)); Send-Reply @{ ok = $true; win = (Get-WinInfo $r) } }
            'move' { [EzdUi]::Move((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y)); Send-Reply @{ ok = $true } }
            'click' { [EzdUi]::Click((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y)); Send-Reply @{ ok = $true } }
            'dblclick' { [EzdUi]::DoubleClick((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y)); Send-Reply @{ ok = $true } }
            'rclick' { [EzdUi]::RightClick((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y)); Send-Reply @{ ok = $true } }
            'drag' { [EzdUi]::Drag((ConvertTo-Phys $c.x1), (ConvertTo-Phys $c.y1), (ConvertTo-Phys $c.x2), (ConvertTo-Phys $c.y2)); Send-Reply @{ ok = $true } }
            'wheel' { [EzdUi]::Wheel((ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y), [int]$c.n); Send-Reply @{ ok = $true } }
            'combo' { [EzdUi]::Combo([uint16[]]@($c.vks)); Send-Reply @{ ok = $true } }
            'escthen' { $t = [EzdUi]::EscThen([uint16]$c.vk, [int]$c.gap, [int]$c.n); Send-Reply @{ ok = $true; at = $t } }
            'enterkill' {
                [void][EzdUi]::Exists('C:/Windows'); foreach ($m in 'EnterKill', 'Exists', 'Key') { [Runtime.CompilerServices.RuntimeHelpers]::PrepareMethod([EzdUi].GetMethod($m).MethodHandle) }
                $t = [EzdUi]::EnterKill([uint32]$c.pid, (ConvertFrom-B64 $c.watch), (ConvertFrom-B64 $c.file), [double]$c.ms, [int]$c.max)
                foreach ($p in @($c.pids)) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
                Send-Reply @{ ok = $true; t = $t }
            }
            'answerclose' {
                [void][EzdUi]::IsWindowEnabled([IntPtr]::Zero); foreach ($m in 'AnswerClose', 'Key', 'IsWindow') { [Runtime.CompilerServices.RuntimeHelpers]::PrepareMethod([EzdUi].GetMethod($m).MethodHandle) }
                $t = [EzdUi]::AnswerClose((ConvertTo-Hwnd $c.dlg), (ConvertTo-Hwnd $c.main), [bool]$c.confirm, $(if ($c.cx -ge 0) { ConvertTo-Phys $c.cx } else { -1 }), $(if ($c.cy -ge 0) { ConvertTo-Phys $c.cy } else { -1 }), [double]$c.gap, [int]$c.how, (ConvertTo-Phys $c.x), (ConvertTo-Phys $c.y), [int]$c.max); Send-Reply @{ ok = $true; t = $t }
            }
            'keydown' { [void][EzdUi]::Key([uint16]$c.vk, $false); Send-Reply @{ ok = $true } }
            'keyup' { [void][EzdUi]::Key([uint16]$c.vk, $true); Send-Reply @{ ok = $true } }
            'type' { $d = 55; if ($c.delay) { $d = [int]$c.delay }; $r = [EzdUi]::Type((ConvertFrom-B64 $c.b64), $d, $true); Send-Reply @{ ok = $true; sent = $r } }
            'shot' { Save-Shot (ConvertFrom-B64 $c.path64); Send-Reply @{ ok = $true } }
            'crop' { Save-Crop (ConvertFrom-B64 $c.path64) ([int]$c.x) ([int]$c.y) ([int]$c.w) ([int]$c.h); Send-Reply @{ ok = $true } }
            'uia' { $m = 120; if ($c.max) { $m = [int]$c.max }; Send-Reply @{ ok = $true; win = (Get-WinInfo (ConvertTo-Hwnd $c.hwnd)); items = @(Get-UiaDump (ConvertTo-Hwnd $c.hwnd) $m) } }
            default { Send-Reply @{ ok = $false; error = 'unknown op ' + $c.op } }
        }
    } catch {
        Send-Reply @{ ok = $false; error = ([string]$_.Exception.Message) }
    }
}
