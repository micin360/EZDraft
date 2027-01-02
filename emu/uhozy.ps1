# Skutecne uhozy podle mista na klavesnici (scan kod), aby platilo rozlozeni okna v popredi vcetne mrtvych klaves.
# -Kody "25 12 +0D 13": kody oddelene mezerou, + = se Shiftem.
param([string]$Kody, [int]$Mezera = 45)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class Uhozy {
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public U u; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] i, int size);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint t);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint t, ref GUITHREADINFO g);
    static void Klavesa(ushort sc, bool up) { var i = new INPUT[1]; i[0].type = 1; i[0].u.ki.wScan = sc; i[0].u.ki.dwFlags = 8u | (up ? 2u : 0u); SendInput(1, i, Marshal.SizeOf(typeof(INPUT))); }
    public static string Rozlozeni() {
        IntPtr fg = GetForegroundWindow(); uint t = GetWindowThreadProcessId(fg, IntPtr.Zero);
        var g = new GUITHREADINFO(); g.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO)); GetGUIThreadInfo(t, ref g);
        uint f = g.hwndFocus == IntPtr.Zero ? t : GetWindowThreadProcessId(g.hwndFocus, IntPtr.Zero);
        return "okno " + ((long)GetKeyboardLayout(t) & 0xffffffff).ToString("X8") + " vstup " + ((long)GetKeyboardLayout(f) & 0xffffffff).ToString("X8");
    }
    public static void Posli(string kody, int mezera) {
        foreach (string x in kody.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries)) {
            bool s = x[0] == '+'; ushort sc = Convert.ToUInt16(s ? x.Substring(1) : x, 16);
            if (s) { Klavesa(0x2A, false); Thread.Sleep(30); }
            Klavesa(sc, false); Thread.Sleep(40); Klavesa(sc, true);
            if (s) { Thread.Sleep(20); Klavesa(0x2A, true); }
            Thread.Sleep(mezera);
        }
    }
}
'@
$r = [Uhozy]::Rozlozeni()
[Uhozy]::Posli($Kody, $Mezera)
$r
