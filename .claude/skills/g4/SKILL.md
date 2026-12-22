---
name: g4
description: Nezávislá kontrola G4 v EZDraftu – noví agenti s čistým kontextem dostanou diff a specifikaci, pak mutace jako ruční běh na GitHubu (D-188). Použij po implementaci, před PR, nebo když uživatel napíše „/g4“.
---

# /g4 – nezávislá kontrola a mutace

1. **Diff:** `git diff origin/main -- src tests` do scratchpadu (cesta ze systémového promptu).
2. **Agenti** (souběžně, podle oblasti – tabulka v `CLAUDE.md`): typicky `qa-testing` + oborový (`data-sync` u ukládání / sync, `security` u autentizace / sdílení / uživatelských dat, `feature-functionality` u logiky, `ui-design` / `product-ux` u UI). Brief: specifikace (D-xxx, ne úvahy z implementace), soubory, na co se zaměřit, „kód neměň“, výstup podle `ezdraft-foundation`, u qa-testing navíc 4–8 mutací jako JSON (agent nic nespouští, jen čte kód).
3. **Nálezy:** oprav chyby; u každé opravy test, který bez ní selže (ověř rychlou kontrolou na GitHubu: `gh workflow run gate.yml --ref <větev> -f typecheck=true -f suites="a b"`; u změny `firestore.rules` nebo `tests/rules/**` i `-f rules=true` – testy pravidel v emulátoru). Mutační běh pravidla Firestore neumí: ochranu pravidla ověř tak, že zvolněné pravidlo na zkušební větvi (push do `check/<větev>-neg`) shodí job „Rules tests“, a zkušební větev hned smaž. Rozhodnutí patřící uživateli → klikací otázka.
4. **Mutace – ruční běh na GitHubu (D-188)**, nic lokálně, žádné commity ani zkušební větve:
   - Soubor `m.json` ve scratchpadu: `[{"id","file","old","new","suites"}]` – `id` = `[A-Za-z0-9_.-]`, nejvýš 60 znaků, jedinečné; `old` musí být v souboru **přesně jednou** (jinak `BAD PATTERN`, mutace neběží); `suites` = názvy sad (u souboru v `src-tauri/` se nezadávají – běží `cargo test` knihovny).
   - Pushni větev (WIP) a pusť běh na její hlavě: `gh workflow run gate.yml --ref <větev> -F mutations=@<scratchpad>/m.json`. Příkaz vypíše adresu běhu (id = poslední číslo; kontrola: `gh run view <id> --json headSha` = `git rev-parse HEAD`); pak `node scripts/gh-wait.mjs <id> --kind mutations` a po skončení jednou `gh run download <id> -n mutation-summary -D <scratchpad>/<nová-složka>` (`summary.md`, `summary.json`; tabulka je i v souhrnu běhu).
   - Běh nejdřív ověří, že uvedené sady bez mutace procházejí (jinak je celý běh červený a výsledky neplatí); pak každá webová mutace ve vlastním jobu na čistém checkoutu (nejvýš 6 najednou), mutace v `src-tauri/` postupně v jednom jobu na Windows (mezipaměť Rustu, asi 4 s na mutaci). Obnova souborů se nekontroluje – každý job má čistý checkout a do větve se nic nedostane.
   - `KILLED` = test ji chytil; `SURVIVED` = mezera (doplň test) nebo ekvivalentní / zdvojená kontrola (zdůvodni); `BAD PATTERN` = oprav `old` a pusť znovu; `INVALID` = Rust testy selhávají i bez mutace. Chybí-li výsledek (job nedoběhl), běh skončí červeně.
   - **Limity:** nejvýš 40 mutací v jednom běhu a všechny vstupy dohromady nejvýš 65 535 znaků (typická mutace ~140 znaků); větší vstup GitHub odmítne hned (HTTP 422, běh nevznikne). Pak sadu rozděl do dvou souborů a pusť **dva běhy** – mutační běhy se navzájem neruší (každý má vlastní skupinu `concurrency`), přečti oba.
   - Ruční běh smí spustit jen někdo se zápisem do repa; vstupy se do příkazů dostávají jen přes proměnné prostředí.
   - **Veřejné repo:** vstupy, výpisy i artefakty běhu vidí kdokoli – v mutacích (a v textu, který nahrazují) nesmí být nic soukromého ani tajného, jen kód a zkušební data.
   - **Záloha** (výpadek GitHubu, jen se svolením koordinátora): `python3 -I .claude/skills/g4/mutate.py . <scratchpad>/<nová-složka> <m.json>` se zámkem testů `C:/Users/micin/orca/workspaces/EZDraft-test.lock` (předtím `npm ci`); musí skončit „all restored“, jinak ihned `git diff` a obnov soubor ze zálohy.
5. Výsledek shrň: počet testů, mutace (zabité / přeživší s důvodem) s odkazem na běh, co ověřeno v prohlížeči (ruční běh `browser.yml`, skill `/browser`; lokálně jen jako záloha se svolením).
