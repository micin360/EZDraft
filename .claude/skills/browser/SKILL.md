---
name: browser
description: Ověření změny UI v EZDraftu ve skutečném prohlížeči (Chromium přes Playwright proti lokálnímu dev serveru) – snímky, chyby konzole. Použij u změn UI, když uživatel napíše „/browser“, nebo v kroku ověření před PR.
---

# /browser – ověření v prohlížeči

1. **Dev server na pozadí:** `npx vite --port 5179 --strictPort > <scratchpad>/vite.log 2>&1 &`; počkej, až log obsahuje „Local“.
2. **Skript** do scratchpadu (`*.cjs`, ne do repozitáře) podle šablony `template.cjs` vedle tohoto souboru: otevře aplikaci, „Pokračovat v psaní“ (ukázkový projekt), zachytává `pageerror` a `console.error`, dělá kroky a vypisuje skutečný stav DOM / `localStorage`.
   - Úzké okno / iPad: `viewport: { width: 820, height: 900 }`; telefon 390.
   - Testovací data jen pod testovacími klíči a po sobě je odstraň (pravidla `ezdraft-foundation`).
   - Snímek pro uživatele `deviceScaleFactor: 2`, pro vlastní kontrolu 1; prohlédni ho (Read).
3. **Server ukonči:** `pkill -f "vite --port 5179"`.
4. Výsledek: co ověřeno (konkrétní hodnoty, ne „funguje“), chyby konzole, snímky (SendUserFile, jen podstatné).

Neověřitelné v Chromiu (iPad dotyk, Tauri dialogy) zapiš do PR jako ruční ověření.
