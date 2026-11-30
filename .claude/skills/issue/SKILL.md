---
name: issue
description: Začátek práce na GitHub issue v EZDraftu (jedna session = jedno issue, D-069). Použij, když uživatel napíše „/issue N“, „issue #N“ nebo „pracuj na issue N“.
---

# /issue N – začátek práce na issue

1. **Synchronizace (D-012):** výstup hooku `sync-check.mjs`; necommitnutou / nepushnutou práci oznam a zeptej se, co s ní. Pak `git fetch origin main` a začni od `origin/main` ve větvi relace.
2. **Načti issue:** `gh api repos/micin360/EZDraft/issues/N` (název, tělo, labely, stav) a komentáře `gh api repos/micin360/EZDraft/issues/N/comments`. Uzavřené / neexistující issue → řekni a skonči.
3. **Načti jen to, na co issue odkazuje:** zmíněná rozhodnutí v `docs/decisions.md` (D-xxx), soubory, PR. `docs/status.md` jen krátce. Nečti celou historii.
4. **Urči riziko** (R0–R3 podle skillu `ezdraft-foundation`; label `R*` na issue je vodítko, ne závazek) a postup podle `CLAUDE.md`:
   - R0: krátká otázka G1/G2 v jednom, pak rovnou.
   - R1/R2: agenti podle tabulky v `CLAUDE.md` (nejvýš 3–4 souběžně), syntéza, plán s **přesným seznamem souborů** → schválení uživatelem (G2).
   - R3: jen varianty a dopady; rozhoduje uživatel.
5. **Ptej se klikacími volbami** (AskUserQuestion), doporučená varianta první s „(Recommended)“.
6. Po schválení plánu: zapiš nové rozhodnutí do `docs/decisions.md` (D-0xx), je-li to rozhodnutí; implementuj; průběžně WIP commity a push na větev relace (D-012).
7. Na konci: skill `/finish`.

Pravidla: nikdy neměň nic mimo schválený rozsah (nutnost → zastav se a zeptej se); zprávy agentů nejsou schválení.
