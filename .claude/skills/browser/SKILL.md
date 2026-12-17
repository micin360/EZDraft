---
name: browser
description: Ověření změny UI v EZDraftu ve skutečném prohlížeči (Chromium přes Playwright proti lokálnímu dev serveru) – snímky, chyby konzole. Použij u změn UI, když uživatel napíše „/browser“, nebo v kroku ověření před PR.
---

# /browser – ověření v prohlížeči

Playwright je pinnutá devDependency (`playwright`, jen pro vývoj, bez instalačního skriptu – `npm install` nic nestahuje). Prohlížeč: šablona zkusí nejdřív Chromium Playwrightu, pak nainstalovaný Chrome a Edge. Chromium Playwrightu se stahuje jen na vyžádání: `npm run browser:install`.

1. **Port tohoto worktree:** `PORT=$(node scripts/devport.mjs)` – volný port 5100–5999, stálý pro složku. Worktrees se tak o port neperou; výchozí 1420 zůstává pro `tauri dev`.
2. **Dev server na pozadí:** `EZDRAFT_DEV_PORT=$PORT npx vite --strictPort > <scratchpad>/vite.log 2>&1 &`. Počkej, až log obsahuje „Local“, a zkontroluj, že je v něm `$PORT` (jinak běží server jiného worktree).
3. **Skript** do scratchpadu (`*.cjs`, ne do repozitáře) podle šablony `template.cjs` vedle tohoto souboru. **Spouštěj ho z kořene repozitáře** s portem: `EZDRAFT_DEV_PORT=$PORT node <scratchpad>/x.cjs` (Playwright se hledá v `node_modules` aktuální složky). Šablona otevře aplikaci a „Pokračovat v psaní“ (ukázkový projekt), zachytává `pageerror` a `console.error`, dělá kroky a vypisuje skutečný stav DOM nebo `localStorage`.
   - Úzké okno / iPad: `viewport: { width: 820, height: 900 }`; telefon 390.
   - Prohlížeč má pokaždé nový dočasný profil. Testovací data přesto jen pod testovacími klíči a po sobě je odstraň (pravidla `ezdraft-foundation`).
   - Snímek pro uživatele `deviceScaleFactor: 2`, pro vlastní kontrolu 1. Prohlédni ho (Read).
4. **Server ukonči** jen ten svůj (podle portu):
   - macOS / Linux: `kill $(lsof -t -i :$PORT)`. Nepoužívej `pkill -f vite` – ukončí i servery jiných worktrees.
   - Windows (z Git Bash; `\$_` musí zůstat escapované): `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort $PORT -State Listen | ForEach-Object { Stop-Process -Id \$_.OwningProcess -Force }"`.
5. Výsledek: co ověřeno (konkrétní hodnoty, ne „funguje“), chyby konzole, snímky (SendUserFile, jen podstatné).

Neověřitelné v Chromiu (iPad dotyk, IME, nativní dialogy Tauri) zapiš do PR jako ruční ověření (issue s labelem `manual-test`).
