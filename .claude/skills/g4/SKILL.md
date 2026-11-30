---
name: g4
description: Nezávislá kontrola G4 v EZDraftu – noví agenti s čistým kontextem dostanou diff a specifikaci, pak mutace se zálohou a bajtovou kontrolou obnovy. Použij po implementaci, před PR, nebo když uživatel napíše „/g4“.
---

# /g4 – nezávislá kontrola a mutace

1. **Diff:** `git diff origin/main -- src tests` do scratchpadu (cesta ze systémového promptu).
2. **Agenti** (souběžně, podle oblasti – tabulka v `CLAUDE.md`): typicky `qa-testing` + oborový (`data-sync` u ukládání / sync, `security` u autentizace / sdílení / uživatelských dat, `feature-functionality` u logiky, `ui-design` / `product-ux` u UI). Brief: specifikace (D-xxx, ne úvahy z implementace), soubory, na co se zaměřit, „kód neměň“, výstup podle `ezdraft-foundation`, u qa-testing navíc 4–8 mutací jako JSON.
3. **Nálezy:** oprav chyby; u každé opravy test, který bez ní selže. Rozhodnutí patřící uživateli → klikací otázka.
4. **Mutace** (provádí koordinátor): JSON `[{"id","file","old","new","suites"}]` (`old` musí být v souboru jedinečný), pak
   `python3 -I .claude/skills/g4/mutate.py . <scratchpad>/<nová-složka> <mutace.json>`.
   - `KILLED` = test ji chytil; `SURVIVED` = mezera (doplň test) nebo ekvivalentní / zdvojená kontrola (zdůvodni).
   - Musí skončit „all restored“; jinak ihned `git diff` a obnov soubor ze zálohy.
5. Výsledek shrň: počet testů, mutace (zabité / přeživší s důvodem), co ověřeno v prohlížeči.
