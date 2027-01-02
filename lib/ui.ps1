# Pomocne funkce pro ovladani okna aplikace (mys, klavesnice, snimky).
# Souradnice jsou logicke (proces bez nastaveni DPI): okna, kurzor i snimky z Save-Shot
# pouzivaji stejne meritko (pri 125 % je logicka plocha 1536x864, fyzicka 1920x1080).
# Pozor: soubor je bez BOM, proto v nem nejsou znaky s diakritikou.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if (-not ('EzdUi' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class EzdUi {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern short VkKeyScanEx(char ch, IntPtr hkl);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr dc, int index);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    public static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
    // Viditelna okna nejvyssi urovne (od nejvyssiho v poradi Z).
    public static IntPtr[] TopWindows() {
        var l = new System.Collections.Generic.List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr p) { if (IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero);
        return l.ToArray();
    }

    public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
    public static string ForegroundTitle() { return Title(GetForegroundWindow()); }
    public static uint PidOf(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
    public static IntPtr RootAt(int x, int y) { POINT p; p.X = x; p.Y = y; return GetAncestor(WindowFromPoint(p), 2); }
    // Fyzicke a logicke rozmery plochy (pro snimky).
    public static int[] ScreenSizes() {
        IntPtr dc = GetDC(IntPtr.Zero);
        int[] r = new int[] { GetDeviceCaps(dc, 118), GetDeviceCaps(dc, 117), GetDeviceCaps(dc, 8), GetDeviceCaps(dc, 10) };
        ReleaseDC(IntPtr.Zero, dc);
        return r;
    }

    // Aktivuje okno jako uzivatel (da ho do popredi). Samotny SetForegroundWindow z procesu na pozadi nestaci:
    // nejdriv neskodny syntezovany stisk (neprirazena klavesa), pak pripojeni ke vstupu aktivniho vlakna.
    public static bool Activate(IntPtr h) {
        if (IsIconic(h)) { ShowWindow(h, 9); Thread.Sleep(300); }
        if (GetForegroundWindow() == h) return true;
        uint pid; uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid); uint me = GetCurrentThreadId();
        var i = new INPUT[2]; i[0].type = 1; i[0].u.ki.wVk = 0xE8; i[1].type = 1; i[1].u.ki.wVk = 0xE8; i[1].u.ki.dwFlags = 2;
        SendInput(2, i, Marshal.SizeOf(typeof(INPUT)));
        AttachThreadInput(me, fg, true); BringWindowToTop(h); SetForegroundWindow(h); AttachThreadInput(me, fg, false);
        Thread.Sleep(300);
        if (GetForegroundWindow() == h) return true;
        SwitchToThisWindow(h, true); Thread.Sleep(350);
        return GetForegroundWindow() == h;
    }

    static uint Mouse(uint flags, int data) { var i = new INPUT[1]; i[0].type = 0; i[0].u.mi.dwFlags = flags; i[0].u.mi.mouseData = (uint)data; return SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); }
    public static void Move(int x, int y) { SetCursorPos(x, y); Mouse(0x0001, 0); }
    public static void Click(int x, int y) { Move(x, y); Thread.Sleep(140); Mouse(0x0002, 0); Thread.Sleep(60); Mouse(0x0004, 0); }
    public static void DoubleClick(int x, int y) { Click(x, y); Thread.Sleep(90); Mouse(0x0002, 0); Thread.Sleep(50); Mouse(0x0004, 0); }
    public static void RightClick(int x, int y) { Move(x, y); Thread.Sleep(140); Mouse(0x0008, 0); Thread.Sleep(60); Mouse(0x0010, 0); }
    public static void Wheel(int x, int y, int notches) { Move(x, y); Thread.Sleep(100); Mouse(0x0800, notches * 120); }
    public static void Drag(int x1, int y1, int x2, int y2) {
        Move(x1, y1); Thread.Sleep(200); Mouse(0x0002, 0); Thread.Sleep(180);
        int steps = 20;
        for (int s = 1; s <= steps; s++) { Move(x1 + (x2 - x1) * s / steps, y1 + (y2 - y1) * s / steps); Thread.Sleep(25); }
        Thread.Sleep(180); Mouse(0x0004, 0);
    }

    static bool Extended(ushort vk) {
        return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 || vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28
            || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0xA3 || vk == 0xA5 || vk == 0x90;
    }
    // Stisk nebo uvolneni klavesy podle virtualniho kodu, vcetne scan kodu jako u skutecne klavesnice.
    public static uint Key(ushort vk, bool up) {
        var i = new INPUT[1]; i[0].type = 1; i[0].u.ki.wVk = vk; i[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        i[0].u.ki.dwFlags = (up ? 2u : 0u) | (Extended(vk) ? 1u : 0u);
        return SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
    }
    public static void Press(ushort vk) { Key(vk, false); Thread.Sleep(45); Key(vk, true); }
    // Klavesova zkratka: modifikatory se drzi, posledni klavesa se stiskne a pusti.
    public static void Combo(ushort[] vks) {
        for (int k = 0; k < vks.Length - 1; k++) { Key(vks[k], false); Thread.Sleep(70); }
        Key(vks[vks.Length - 1], false); Thread.Sleep(70); Key(vks[vks.Length - 1], true); Thread.Sleep(60);
        for (int k = vks.Length - 2; k >= 0; k--) { Key(vks[k], true); Thread.Sleep(50); }
    }
    // Esc (n-krat, mezi nimi 150 ms) a pismeno presne gapMs po stisku posledniho Esc.
    public static double EscThen(ushort vk, int gapMs, int n) {
        var sw = new System.Diagnostics.Stopwatch();
        for (int k = 0; k < n; k++) { if (k > 0) Thread.Sleep(150); sw.Restart(); Key(0x1B, false); Key(0x1B, true); }
        while (sw.Elapsed.TotalMilliseconds < gapMs) Thread.SpinWait(40);
        double at = sw.Elapsed.TotalMilliseconds; Key(vk, false); Key(vk, true); return at;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern uint GetFileAttributesW(string p);
    public static bool Exists(string p) { return GetFileAttributesW(p) != 0xFFFFFFFF; }
    // Enter a potom: pid != 0 = nasilne ukonci proces, bud ms po Enteru (watch prazdne), nebo ms po tom, co vznikne slozka watch.
    // pid == 0 = jen zmeri, kdy vznikne slozka watch a v ni soubor file. Vraci { slozka, soubor, ukonceni } v ms od Enteru (-1 = nenastalo).
    public static double[] EnterKill(uint pid, string watch, string file, double ms, int maxMs) {
        IntPtr h = pid != 0 ? OpenProcess(1, false, pid) : IntPtr.Zero;
        var r = new double[] { -1, -1, -1 }; var old = Thread.CurrentThread.Priority; Thread.CurrentThread.Priority = ThreadPriority.Highest;
        TerminateProcess(IntPtr.Zero, 1); Exists(watch == "" ? "C:/Windows" : watch); Thread.SpinWait(1); // prvni volani jsou pomala
        var sw = System.Diagnostics.Stopwatch.StartNew(); Key(0x0D, false); Key(0x0D, true);
        if (watch != "") while (sw.ElapsedMilliseconds < maxMs) if (Exists(watch)) { r[0] = sw.Elapsed.TotalMilliseconds; break; }
        if (file != "") while (sw.ElapsedMilliseconds < maxMs) if (Exists(file)) { r[1] = sw.Elapsed.TotalMilliseconds; break; }
        if (h != IntPtr.Zero) {
            double at = Math.Max(0, r[0]) + ms;
            while (sw.Elapsed.TotalMilliseconds < at) Thread.SpinWait(10);
            TerminateProcess(h, 1); r[2] = sw.Elapsed.TotalMilliseconds; CloseHandle(h);
        }
        Thread.CurrentThread.Priority = old; return r;
    }
    // Potvrdi (klik mysi na cx, cy, bez nich Enter) nebo zrusi (Esc) systemovy dialog dlg, pocka, az zmizi a okno main je zase povolene,
    // a gap ms potom ho zavre: how 1 = Alt+F4, 2 = klik na x, y. Vraci { dialog pryc, okno povolene, zavreni poslane, okno pryc } v ms;
    // dialog, ktery do 8 s nezmizel, necha byt a nic nezavira (same -1). Pate cislo = cas (ms od 1970), kdy dialog zmizel.
    [DllImport("kernel32.dll")] static extern void GetSystemTimePreciseAsFileTime(out long t);
    public static double[] AnswerClose(IntPtr dlg, IntPtr main, bool confirm, int cx, int cy, double gap, int how, int x, int y, int maxMs) {
        var r = new double[] { -1, -1, -1, -1, -1 }; ushort k = (ushort)(confirm ? 0x0D : 0x1B); long ft; GetSystemTimePreciseAsFileTime(out ft);
        bool click = confirm && cx >= 0; if (click) { Move(cx, cy); Thread.Sleep(200); } else if (how == 2) { Move(x, y); Thread.Sleep(200); }
        var sw = System.Diagnostics.Stopwatch.StartNew(); if (click) { Mouse(0x0002, 0); Mouse(0x0004, 0); } else { Key(k, false); Key(k, true); }
        while (IsWindow(dlg) && IsWindowVisible(dlg) && sw.ElapsedMilliseconds < 8000) Thread.SpinWait(20);
        if (IsWindow(dlg) && IsWindowVisible(dlg)) return r; r[0] = sw.Elapsed.TotalMilliseconds; GetSystemTimePreciseAsFileTime(out ft); r[4] = ft / 10000.0 - 11644473600000.0; if (click && how == 2) Move(x, y);
        while (!(IsWindowEnabled(main) && (how == 2 || GetForegroundWindow() == main)) && sw.ElapsedMilliseconds < maxMs) Thread.SpinWait(20); r[1] = sw.Elapsed.TotalMilliseconds;
        while (sw.Elapsed.TotalMilliseconds < r[1] + gap) Thread.SpinWait(20);
        if (how == 1) { Key(0x12, false); Key(0x73, false); Key(0x73, true); Key(0x12, true); } else if (how == 2) { Mouse(0x0002, 0); Mouse(0x0004, 0); }
        r[2] = sw.Elapsed.TotalMilliseconds;
        while (how != 0 && IsWindow(main) && IsWindowVisible(main) && sw.ElapsedMilliseconds < maxMs) Thread.Sleep(2);
        if (how != 0 && !(IsWindow(main) && IsWindowVisible(main))) r[3] = sw.Elapsed.TotalMilliseconds;
        return r;
    }
    static void Unicode(char c) {
        var i = new INPUT[1]; i[0].type = 1; i[0].u.ki.wScan = c; i[0].u.ki.dwFlags = 4;
        SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); Thread.Sleep(15);
        i[0].u.ki.dwFlags = 4 | 2; SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
    }
    // Psani textu rychlosti cloveka. Znaky, ktere jsou na aktualnim rozlozeni klavesnice bez mrtvych klaves,
    // jdou jako skutecne klavesy (aplikace vidi keydown/keyup), ostatni jako znak Unicode.
    public static string Type(string text, int delayMs, bool preferKeys) {
        IntPtr fg = GetForegroundWindow(); uint pid; IntPtr hkl = GetKeyboardLayout(GetWindowThreadProcessId(fg, out pid));
        int asKeys = 0, asUnicode = 0;
        foreach (char c in text) {
            if (c == '\r') continue;
            if (c == '\n') { Press(0x0D); Thread.Sleep(delayMs); asKeys++; continue; }
            if (c == '\t') { Press(0x09); Thread.Sleep(delayMs); asKeys++; continue; }
            short m = preferKeys ? VkKeyScanEx(c, hkl) : (short)-1;
            int state = (m >> 8) & 0xFF; ushort vk = (ushort)(m & 0xFF);
            if (m != -1 && (state == 0 || state == 1)) {
                if (state == 1) { Key(0x10, false); Thread.Sleep(25); }
                Press(vk);
                if (state == 1) { Thread.Sleep(25); Key(0x10, true); }
                asKeys++;
            } else { Unicode(c); asUnicode++; }
            Thread.Sleep(delayMs);
        }
        return "keys=" + asKeys + " unicode=" + asUnicode;
    }
}
'@
}

$script:EzdSizes = [EzdUi]::ScreenSizes()   # fyzicka sirka, vyska, logicka sirka, vyska

# Snimek cele plochy v logickem meritku (souradnice na snimku = souradnice pro mys).
function Save-Shot([string]$Path) {
    $pw = $script:EzdSizes[0]; $ph = $script:EzdSizes[1]; $lw = $script:EzdSizes[2]; $lh = $script:EzdSizes[3]
    $full = New-Object System.Drawing.Bitmap $pw, $ph
    $g = [System.Drawing.Graphics]::FromImage($full)
    $g.CopyFromScreen(0, 0, 0, 0, $full.Size)
    $g.Dispose()
    if ($pw -eq $lw) { $full.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $full.Dispose(); return }
    $out = New-Object System.Drawing.Bitmap $lw, $lh
    $g2 = [System.Drawing.Graphics]::FromImage($out)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($full, 0, 0, $lw, $lh)
    $g2.Dispose(); $full.Dispose()
    $out.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $out.Dispose()
}

# Vyrez plochy v plnem (fyzickem) rozliseni; X, Y, W, H jsou logicke souradnice.
function Save-Crop([string]$Path, [int]$X, [int]$Y, [int]$W, [int]$H) {
    $k = $script:EzdSizes[0] / $script:EzdSizes[2]
    $px = [int]($X * $k); $py = [int]($Y * $k); $pw = [int]($W * $k); $ph = [int]($H * $k)
    $bmp = New-Object System.Drawing.Bitmap $pw, $ph
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($px, $py, 0, 0, $bmp.Size)
    $g.Dispose(); $bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
}

function Get-WinRect([IntPtr]$Handle) {
    $r = New-Object EzdUi+RECT
    [void][EzdUi]::GetWindowRect($Handle, [ref]$r)
    return $r
}

function Find-Window([string]$ProcessName, [string]$TitleLike) {
    Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like $TitleLike } |
        Select-Object -First 1
}

# Dostane okno navrch tak, aby na jeho stredu nebylo jine okno. Vraci $true, kdyz je videt.
function Show-Window([IntPtr]$Handle) {
    if ([EzdUi]::IsIconic($Handle)) { [void][EzdUi]::ShowWindow($Handle, 9); Start-Sleep -Milliseconds 500 }
    $r = Get-WinRect $Handle
    $cx = [int](($r.Left + $r.Right) / 2); $cy = [int](($r.Top + $r.Bottom) / 2)
    if ([EzdUi]::RootAt($cx, $cy) -eq $Handle) { return $true }
    [void][EzdUi]::Activate($Handle); Start-Sleep -Milliseconds 300
    if ([EzdUi]::RootAt($cx, $cy) -eq $Handle) { return $true }
    [void][EzdUi]::ShowWindow($Handle, 6); Start-Sleep -Milliseconds 400
    [void][EzdUi]::ShowWindow($Handle, 9); Start-Sleep -Milliseconds 700
    $r = Get-WinRect $Handle
    $cx = [int](($r.Left + $r.Right) / 2); $cy = [int](($r.Top + $r.Bottom) / 2)
    return ([EzdUi]::RootAt($cx, $cy) -eq $Handle)
}
