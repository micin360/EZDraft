# Funkce pro scenare zkousek okna (Git Bash na pocitaci GitHubu). Nacte je okno.yml sam.
# Promenne: EXE_A, EXE_B (sestaveni), OUT (sem patri souhrn a snimky), LIB, SCENAR.
proc() { [ "$1" = b ] && echo AIDraft-Test2 || echo AIDraft-Test; }
port() { [ "$1" = b ] && echo 9334 || echo 9333; }
# Vysledek: OK krok pokus "co se namerilo" | CHYBA … | POZN …   (jeden radek na pokus)
_radek() { local v=$1; shift; echo "$v | $1 | ${2:-} | ${*:3}" | tee -a "$OUT/souhrn.txt"; }
OK() { _radek OK "$@"; }; CHYBA() { _radek CHYBA "$@"; }; POZN() { _radek POZN "$@"; }
# START a|b [soubor]   KONEC a|b [ms]   ZABIJ a|b   BEZI a|b
START() { node "$LIB/app.mjs" start "$@"; }
KONEC() { node "$LIB/app.mjs" konec "$@"; }
ZABIJ() { node "$LIB/app.mjs" zabij "$@"; }
BEZI() { node "$LIB/app.mjs" bezi "$@"; }
# K a|b <<'K' … K      kroky skutecnou mysi a klavesnici (drive.mjs); STITEK=w-1 vybere okno
K() { local w=$1; shift; node "$LIB/drive.mjs" --port "$(port "$w")" --proc "$(proc "$w")" ${STITEK:+--label "$STITEK"} "$@" | tee -a "$OUT/kroky.log"; return "${PIPESTATUS[0]}"; }
# J a|b '<vyraz JS>'   hodnota ve strance jako JSON (STITEK vybere okno)
J() { local w=$1; shift; if [ -n "${STITEK:-}" ]; then node "$LIB/app.mjs" js "$w" "$STITEK" "$1"; else node "$LIB/app.mjs" js "$w" "$1"; fi; }
# SNIMEK nazev         cela plocha do $OUT/nazev.png
SNIMEK() { powershell -NoProfile -ExecutionPolicy Bypass -Command ". '$LIB/ui.ps1'; Save-Shot '$OUT/$1.png'"; }
# SOUBORY | TEXT cast-nazvu | KOLIKRAT cast-nazvu text   co je v souborech projektu na disku
SOUBORY() { node "$LIB/projekt.mjs" seznam; }
TEXT() { node "$LIB/projekt.mjs" text "$1"; }
KOLIKRAT() { node "$LIB/projekt.mjs" kolikrat "$1" "$2"; }
# NOVY a|b nazev       ze stranky Projekty zalozi projekt v pocitaci a klikne do scenare
NOVY() { K "$1" <<K
waitfor css=.hub-new-title 15000
click css=.hub-new-title
key ctrl+a
type "$2"
click text=Vytvořit
waitfor css=#script 10000
wait 700
click css=#script
K
}
# CISTO                smaze data obou zkusebnich aplikaci i jejich projekty (kazdy pokus od nuly)
CISTO() { ZABIJ a >/dev/null; ZABIJ b >/dev/null; sleep 0.5; rm -rf "$LOCALAPPDATA/org.aidraft.app.test" "$LOCALAPPDATA/org.aidraft.app.test2" "$APPDATA/org.aidraft.app.test" "$APPDATA/org.aidraft.app.test2" "$USERPROFILE/Documents/AIDraft"; }
