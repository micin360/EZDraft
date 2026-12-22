---
name: browser
description: Ověření změny UI v EZDraftu ve skutečném prohlížeči (Chromium přes Playwright, na GitHubu ve workflow „Browser“, lokálně jen při výpadku) – snímky, chyby konzole. Použij u změn UI, když uživatel napíše „/browser“, nebo v kroku ověření před PR.
---

# /browser – ověření v prohlížeči

Výchozí cesta je **GitHub** (D-188): workflow „Browser“ (`.github/workflows/browser.yml`) pustí scénář relace v Chromiu Playwrightu na Linuxu proti vite dev serveru přesně té hlavy větve, která je na GitHubu. Na notebooku relace nespouští dev server, Chromium ani Playwright (stejně jako `npm ci`, tsc, sady, build a mutace). Zámek testů (`EZDraft-test.lock`) se pro prohlížeč nepoužívá. Běh trvá kolem 1,5–2 minut a je zdarma (veřejné repo). Spustit ho jde jen ručně a jen s právem zápisu do repa.

## Na GitHubu (výchozí)

1. **Pushni větev** (`claude/…`; rozpracovanou jako „WIP: …“, D-012). Běh vidí jen to, co je na GitHubu.
2. **Scénář** do scratchpadu (`*.cjs`, **nikdy do repozitáře** – existuje jen jako vstup běhu) podle šablony `template.cjs` vedle tohoto souboru. Měň jen část `// --- steps ---`. Šablona otevře aplikaci a „Pokračovat v psaní“ (ukázkový projekt), zachytává `pageerror` a `console.error`, snímky `shot('název')` ukládá do `EZDRAFT_OUT` (artefakt) a při selhání kroku pořídí `failure.png`. Skončí kódem 1, když stránka hlásila chybu nebo krok selhal.
   - Stav vypisuj přes `console.log` (konkrétní hodnoty z DOM nebo `localStorage`), log se stáhne s artefaktem.
   - Úzké okno / iPad: `viewport: { width: 820, height: 900 }`; telefon 390. Snímek pro uživatele: `deviceScaleFactor: 2` v `newPage`.
   - Prohlížeč má pokaždé čistý profil. Testovací data přesto jen pod testovacími klíči (pravidla `ezdraft-foundation`).
3. **Spusť, počkej a stáhni** jedním příkazem z kořene repozitáře:
   `node .claude/skills/browser/gh-run.mjs <scratchpad>/s.cjs` (volitelně `--ref <větev>`, `--out <složka>`).
   Skript zkontroluje velikost vstupu a jestli je místní hlava pushnutá, spustí `gh workflow run browser.yml --ref <větev> -F scenario=@s.cjs`, počká přes `scripts/gh-wait.mjs` (první dotaz po 2 min, pak po 45 s; nikdy `gh run watch` – limit API je společný), stáhne artefakt (`gh run download <id> -n browser`) do `<scratchpad>/browser-<id>`, vypíše `scenario.log` a skončí s kódem běhu. Ručně jde totéž udělat těmito příkazy `gh`.
4. **Prohlédni snímky** (Read) a ověř hash hlavy ve výstupu (`Výsledek: <sha> success`) proti `git rev-parse HEAD`.
5. Výsledek: co ověřeno (konkrétní hodnoty, ne „funguje“), chyby konzole, snímky (SendUserFile, jen podstatné), odkaz na běh.

**Veřejné repo:** artefakty i výpisy běhů (log, snímky) vidí kdokoli. Ve scénáři, v jeho výpisech ani na snímcích nesmí být nic soukromého ani tajného (skutečné projekty, jména, e-maily, tokeny, `.env.local`) – jen zkušební data.

Artefakt (snímky, `scenario.log`, `vite.log`) se drží 3 dny. Novější běh na téže větvi zruší starší, takže víc scénářů pouštěj po sobě, ne souběžně.

**Velikost vstupu:** GitHub bere vstupy ručního běhu serializované do JSON a nejvýš **65 535 znaků** (změřeno 2026-12-22: projde scénář do 65 520 znaků, `{"scenario":""}` je 15). Konec řádku, uvozovky a zpětná lomítka se v JSON počítají dvakrát, česká písmena jako jeden znak. Běžný scénář má kolem 3 000 znaků. Když se nevejde, rozděl ho na víc běhů (každý otevře aplikaci sám) nebo vyhoď opakované kroky do cyklu. Scénář nikdy nedávej do větve.

**Kdy běh selže bez scénáře:** `npm ci`, Playwright nebo dev server – viz `gh run view <id> --log-failed`. Když GitHub nejde (výpadek, Actions vypnuté), nahlas to koordinátorovi; lokální záloha níže jen se svolením koordinátora (D-188).

## Lokálně (jen záloha při výpadku GitHubu a jen se svolením koordinátora)

Když GitHub nejde, relace to nahlásí koordinátorovi a lokální prohlížeč pustí **jen s výslovným svolením koordinátora** (D-188). Playwright je pinnutá devDependency (bez instalačního skriptu). Šablona zkusí Chromium Playwrightu (`npm run browser:install`), pak nainstalovaný Chrome a Edge.

1. **Port:** `PORT=$(node scripts/devport.mjs)` – volný port 5100–5999, stálý pro složku. Výchozí 1420 zůstává pro `tauri dev`.
2. **Dev server na pozadí:** `EZDRAFT_DEV_PORT=$PORT npx vite --strictPort > <scratchpad>/vite.log 2>&1 &`. Počkej na „Local“ s `$PORT` v logu (jinak běží server jiného worktree).
3. **Scénář z kořene repozitáře:** `EZDRAFT_DEV_PORT=$PORT node <scratchpad>/s.cjs`. Snímky jdou vedle scénáře (nebo do `EZDRAFT_OUT`).
4. **Server ukonči** jen svůj (podle portu):
   - macOS / Linux: `kill $(lsof -t -i :$PORT)`. Ne `pkill -f vite` – ukončí i servery jiných worktrees.
   - Windows (z Git Bash; `\$_` musí zůstat escapované): `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort $PORT -State Listen | ForEach-Object { Stop-Process -Id \$_.OwningProcess -Force }"`.

## Co Chromium na Linuxu neověří

Tauri (nativní dialogy, soubory, okna), WebView2 na Windows, dotyk iPadu a IME. To je dál ruční ověření v aplikaci: zapiš ho do PR (issue s labelem `manual-test`).
