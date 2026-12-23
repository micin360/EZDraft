# Zkušební build desktopové aplikace pro Windows (D-195)

Aplikace se sestaví na GitHubu (workflow „Desktop build“, `.github/workflows/desktop.yml`) z větve nebo commitu a stáhne se jako artefakt. Na notebooku se nic nesestavuje (D-188). Build není podepsaný ani vydaný; je jen pro ruční testy (issues `manual-test`). Bez cloudu; build s cloudem (vstup `cloud=true`) a druhý profil pro druhého uživatele (`profile=test2`) popisuje [cloud-test-build.md](cloud-test-build.md).

## Oddělený profil

Zkušební build má vlastní identifikátor `org.aidraft.app.test`, název „AIDraft Test“ a schéma odkazů `aidraft-test://` (`src-tauri/tauri.desktop-test.conf.json`, přidává se jen při tomhle buildu). Běžný build (`tauri.conf.json`) se nemění. Díky tomu má zkušební build vlastní:

| Data | Běžná aplikace | Zkušební build |
|---|---|---|
| Nastavení, poslední projekty, zálohy, přihlášení do cloudu (localStorage a IndexedDB v profilu WebView2) | `%LOCALAPPDATA%\org.aidraft.app\EBWebView` | `%LOCALAPPDATA%\org.aidraft.app.test\EBWebView` |
| Zámky otevřených souborů, záznam chyb | `%LOCALAPPDATA%\org.aidraft.app\locks`, `…\crashes` | `%LOCALAPPDATA%\org.aidraft.app.test\…` |
| Seznam knihoven projektů | `%APPDATA%\org.aidraft.app` | `%APPDATA%\org.aidraft.app.test` |
| Jedna spuštěná instance (D-161) | zámek podle identifikátoru | vlastní, obě aplikace běží vedle sebe |
| Instalace (jen instalátorem) | `AIDraft` | `AIDraft Test` (vlastní složka, nabídka Start a odinstalace) |

Společné zůstávají **soubory projektů na disku**: zkušební build otevře a uloží cokoli ve Dokumentech, na Ploše a ve Stažených. Pro testy používej zvláštní složku (např. `Dokumenty\EZDraft-test`) a do skutečných projektů zkušebním buildem nezasahuj. Klíčenku Windows aplikace nepoužívá.

## Spuštění buildu

Ručně (jen s právem zápisu do repozitáře); workflow se bere z `--ref`, kód ze vstupu `ref` (větev tohoto repozitáře nebo celý hash commitu, který na některé větvi je):

```powershell
gh workflow run desktop.yml --ref main -f ref=claude/moje-vetev
```

Než bude workflow v `main`, nebo když se hodí: push do větve `desktop/<něco>` sestaví tu hlavu.

```powershell
git push origin HEAD:refs/heads/desktop/moje-vetev
```

Na běh čekej skriptem `node scripts/gh-wait.mjs <id nebo adresa běhu> --kind gate --first 600` (ne `gh run watch`). Sestavení trvá podle mezipaměti zhruba 10–25 minut; mezipaměť Rustu zapisuje jen běh na `main`, ostatní větve ji čtou.

## Stažení

```powershell
gh run download <id běhu> --dir "$env:USERPROFILE\Downloads\ezdraft-test-<id>"
```

Artefakt `ezdraft-windows-<commit>` (uchovává se 7 dní) obsahuje:

- `portable\AIDraft-Test.exe` – aplikace bez instalace (potřebuje jen WebView2, který Windows 11 má),
- `installer\AIDraft Test_<verze>_x64-setup.exe` – nepodepsaný instalátor (SmartScreen může varovat),
- `README.txt` s hashem commitu.

## Spuštění

Stačí spustit `AIDraft-Test.exe`. Vzdálené ladění okna (CDP, např. Playwright `connectOverCDP`) jen pro tohle spuštění:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
& "$env:USERPROFILE\Downloads\ezdraft-test-<id>\portable\AIDraft-Test.exe"
Remove-Item Env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
```

Proměnná platí pro první spuštěnou instanci (další spuštění jen otevře okno v ní) a port musí být volný.

## Úklid

Data zkušebního buildu jsou jen v `%LOCALAPPDATA%\org.aidraft.app.test` a `%APPDATA%\org.aidraft.app.test`; smazáním těchto dvou složek se zkušební build vrátí do počátečního stavu. Složky `org.aidraft.app` (bez `.test`) patří běžné aplikaci, ty nemaž.
