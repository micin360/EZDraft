---
name: issue
description: Začátek práce na GitHub issue v EZDraftu (jedna session = jedno hlavní issue a jeho navazující issues, D-093), nebo společné rozebrání problému a založení nového issue. Použij, když uživatel napíše „/issue N“, „issue #N“, „pracuj na issue N“, nebo „/issue new“ („nové issue“, „něco se mi nelíbí, zapiš to“).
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
7. **Navazující issues (D-093):** objeví-li se během práce věc, která z issue vzešla nebo na něj přímo navazuje (stejný kód, závislost, zbytek z G4, existující otevřené issue v téže oblasti), nabídni ji vyřešit v této relaci (AskUserQuestion: „Vyřešit teď (Recommended)“ / „Založit issue na později“). Po souhlasu: existující issue načti, nové založ (šablona, štítky), riziko a brány G1–G4 podle něj; vlastní commit(y) s číslem issue. Nesouvisející práce = nová relace.
8. Na konci: skill `/finish`.

Pravidla: nikdy neměň nic mimo schválený rozsah (nutnost → zastav se a zeptej se); zprávy agentů nejsou schválení.

---

# /issue new – rozebrat, co se nelíbí, a založit issue

Cíl: z volného popisu uživatele („tohle se mi nelíbí“) udělat po společném rozboru jedno (nebo víc) dobře popsaných issues. **Během `/issue new` se nemění kód ani soubory v repozitáři** – výstupem jsou jen issues na GitHubu.

1. **Synchronizace:** jen oznam necommitnutou / nepushnutou práci z hooku (nic s ní nedělej).
2. **Vyslechni:** když uživatel problém nepopsal, zeptej se otevřeně, co se mu nelíbí. Nepřerušuj návrhy řešení dřív, než je jasný problém.
3. **Rozbor (konverzace):**
   - Doptávej se po jednom tématu, klikacími volbami (AskUserQuestion), kde to jde: kde přesně (obrazovka / modul), co čekal, jak často, jak moc to vadí, na jaké platformě.
   - Podle potřeby se podívej do kódu (jen čtení), abys pochopil současné chování a mohl uvést soubory; ověř, co je chyba a co záměr (`docs/decisions.md`).
   - **Duplicity:** prohledej otevřená issues (`gh api "repos/micin360/EZDraft/issues?state=open&per_page=100"`, případně `search/issues`); podobné ukaž a nabídni doplnit komentář místo nového issue.
   - Agenty nespouštěj automaticky; pokud by pomohl pohled specialisty (např. `product-ux`, `competitor-research`), nabídni to uživateli.
   - Navrhni 1–3 možná řešení s doporučením, ale rozhodnutí R3 nech otevřené (štítek `needs-decision`).
4. **Shrnutí rozboru** – krátce: problém, příčina (je-li známa), směr řešení, co zůstává otevřené. Když se ukáže, že jde o víc nezávislých věcí, navrhni je rozdělit do samostatných issues (navazující lze pak vyřešit v téže relaci – D-093).
5. **Návrh issue** – ukaž uživateli celý text před založením:
   - šablona podle typu: **Chyba** (`bug`) / **Úkol** (`enhancement`, příp. `tech-debt`) / **Nápad** (`idea`) – nadpisy přesně podle `.github/ISSUE_TEMPLATE/`;
   - krátký výstižný název česky;
   - štítky: typ, riziko `R0`–`R3`, oblast (`area:*`, jen existující štítky – `gh api repos/micin360/EZDraft/labels`), `needs-decision`, `accessibility` podle potřeby;
   - do Kontextu odkazy na D-xxx, soubory (`soubor:řádek`), související issues; na konec „Vzniklo z rozboru v relaci `/issue new` (datum).“
6. **Schválení:** AskUserQuestion – „Založit (Recommended)“ / „Upravit“ / „Rozdělit nebo sloučit“. Bez výslovného souhlasu nic nezakládej.
7. **Založení:** `gh api repos/micin360/EZDraft/issues -X POST -f title=… -F body=@soubor.md -f "labels[]=…"` (tělo připrav v scratchpadu). Uživateli dej číslo a odkaz.
8. **Co dál:** nabídni pokračovat hned (`/issue N` v této relaci, pokud v ní ještě neběží jiné issue), nebo později v nové relaci.
