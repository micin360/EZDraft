# Stav projektu a rozpracovaná práce

Předávací dokument mezi relacemi: co je hotové, co je rozpracované, co čeká na rozhodnutí uživatele a jaká rizika jsou známá. Nová relace ho čte hned po `docs/decisions.md`. Aktualizuje ho koordinátor na konci každé větší části práce (po souhlasu uživatele, spolu s commitem).

Poslední aktualizace: 2026-11-28 · stav repozitáře: `main` = `origin/main` (https://github.com/micin360/EZDraft)

## Hotovo

| Oblast | Commit | Rozhodnutí |
|---|---|---|
| Validace synchronizovaných dat (`SyncReadError`, shadow z normalizovaných hodnot) | `039e8ca` | D-020, D-021 |
| Ochrana sdílených dat v CloudControlleru (chyba čtení, bezpečný režim, `loaded`) | `039e8ca` | D-030 – D-032 |
| Ochrana projektů při neúspěšném otevírání | `d61defd` | D-040 |
| Systém specializovaných agentů (`CLAUDE.md`, `.claude/`) | `2036c71` | D-010, D-011 |
| Beat Board – Plátno, dodávka 1a (data, sync, historie po klíčích, myš a klávesnice) | `10eacd8` | D-050 – D-059 |

Přenosný build z `10eacd8`: `C:\Users\micin\Downloads\EZDraftPortable\AIDraft.exe` (jen na počítači uživatele, ne v repozitáři).

## Rozpracováno: Beat Board – Plátno, etapa 1, dodávka 1b

Dodávka 1a je v `main`. Otázky z G4 kontroly 1a rozhodnuty 2026-11-28 → D-060. 1b se dodává po částech podle D-061 (pořadí A → C1 → C2 → D, B souběžně):

| PR | Obsah | Stav |
|---|---|---|
| A | Ctrl+= / − zoomují plátno; dvojklik a „Nová … zde“ do linky pod kurzorem (`laneForPoint`); Tab / Shift+Tab ven z plátna (`tabTarget`); návrat fokusu po zavření kontextového menu (všechna menu) | v `main` (micin360/EZDraft#3) |
| B | Chyba 3 varianta (a+): značka `canvas-unknown:<pid>:<bpos|btype>` v IndexedDB, `pushData(..., keepCanvas)`, smazání značky až po uložení souboru (`store.saveCurrent(still)` – před uložením se ověří relace / projekt / počet načtení) | hotovo, G4 prošla (2 nezávislé kontroly, 20 mutací zabito, napojení v `main.ts` ověřeno v prohlížeči) |
| C1 | Dotyk a pero: „Vybrat“ (zůstává zapnuté), dlaň u pera, dvojí menu, dlouhý stisk i perem (D-060 (5)) | čeká |
| C2 | Automatický posun u okraje (přesun i laso), tažení ukotvené ve světových souřadnicích | čeká |
| D | Spodní list přes plátno s táhlem (D-060 (6)) – před implementací znovu naplánovat; nápověda „?“, prázdný stav s „Vytvořit kartičku“; ruční ověření mazacího dialogu v Tauri | čeká |

Otevřené body z G4 kontroly PR A (neblokující, k rozhodnutí uživatele):
- Shift+Tab z první kartičky přejde nejdřív na samotné plátno, ven až dalším stiskem (chování z 1a).
- Esc v podmenu zavře celé menu (doporučení ARIA: jen podmenu).
- Kontextové menu ve scénáři (contenteditable) fokus nevrací – po Esc zmizí kurzor v textu (stejně jako dřív).
- Napojení na DOM (klávesy, `showContextMenu`) nemá automatický test; ověřováno ručně / Playwright.

Známá omezení PR B (přijato jako součást varianty a+, D-060 (1)):
- Dvě okna / karty se stejným projektem: okno, které uloží úplné plátno, smaže značku v IndexedDB i za druhé okno; to může později uložit svůj neúplný stav a po restartu chyba 3 nastane.
- Projekt bez umístění (`memory`): značka se nikdy nesmaže; offline smazání pozice / typu vlastníkem se při přehrání neodešle.
- Kartička smazaná vlastníkem offline pod ochranou: její pozice / typ zůstanou ve sdíleném dokumentu jako neviditelní sirotci.
- Jiné zařízení s novou verzí uloží neúplný soubor (synchronizovaná složka / Drive) → `merge3` může pozice ztratit (značka je jen v zařízení).

**Rozpracováno: F6 / F7 (R2, schváleno 2026-11-28 – D-033, D-034), pořadí F7 → F6a → F6b, pak pokračuje 1b (C1).**
- F7 – hotovo, G4 prošla (data-sync + qa-testing): zrušitelné otevírání (`openSeq`, `requests` – vyhrává poslední kliknutí, `loads`, `belongs`); relace patří k projektu – načtení jiného projektu starou relaci ukončí a nic do ní nepošle (`canSend` + `noteLoaded`); chyba zobrazení sdíleného projektu se hlásí; `session.ts`: zastavení během připojování / zápisu do fronty zastaví transport, `stop()` vždy uvolní spojení, `persist` jen s načtenou kopií (oprava nalezené chyby: zastavená relace přepsala `y:<pid>` prázdným dokumentem). Testy L1–L19 (11 původních na starém kódu selže); mutace zabity, přežívají jen kontroly zdvojené druhou vrstvou (každá samostatně ověřena dřív). Netestováno automaticky: smazání živé kopie při přerušeném `startSharing` (Firestore API nejde v testu podvrhnout) – ručně.
- F6a – implementováno (čeká na G4): po zobrazení změn kolegů se vlastníkův soubor uloží (`CloudHost.fileChanged` → `store.changed`, lokálně 1,5 s, Disk 5 s, dřívější termín se neodkládá); nepovedená konfliktní kopie = sdílený stav se nezobrazí, relace se opustí s chybou; ukládání bez falešného upozornění „změnil jiný program“, když se sdílený obsah neliší. Reprodukce F6 (M1) na starém kódu selže – kolegův odstavec, text, beat i poznámka se smazaly. Testy M1–M4 + store; mutace zabity (přežily jen zdvojené pojistky: role vlastníka – host nemá `share`; vynulování časovače – dělá ho i `save()`).
- F6b – čeká (otisk `synced:<pid>`, konfliktní kopie při změně obou stran).
- F8 (otevřeno, samostatný úkol): `main.ts` – mezi `store.openLocal` a `loadProject` dvě čekání; dvě rychlá otevření mohou navázat obsah A na soubor B.

**Starší rizika (nalezla G4 kontrola PR B; F6 a F7 potvrzeny analýzou, F7 i testy):**
- **F6 (vysoké):** změny kolegů se do souboru vlastníka neukládají (`applyRemoteProject` nevolá `store.changed`). Po restartu a offline úpravě souboru `reconcileOwner` přehraje soubor a smaže kolegovy položky (beaty, poznámky, text) – obecná podoba chyby 3 pro všechny kolekce.
- **F7 (vysoké):** závod v `openCloud` při přepnutí projektu – `reconnect` po otevření A čeká na server, uživatel mezitím otevře B, `reconcileOwner` pak vezme projekt B a může ho přehrát do sdíleného dokumentu A.

### Další etapy

2 Kauzální vazby → 3 Napojení na scénář (D-054). Každá s vlastním G1/G2.

## Známá rizika a technický dluh (neřešeno)

- **Neuložené změny při přepnutí projektu:** `beforeSwitch` v `src/main.ts` nekontroluje výsledek `store.save()`. Když poslední uložení projektu selže, aplikace ho přesto zavře a jeho neuložené změny se ztratí (i při úspěšném otevření jiného projektu). Navrženo k analýze (R2, `data-sync`).
- **Záloha během otevírání:** naplánovaná záloha předchozího projektu může doběhnout ve chvíli, kdy je store už přepnutý na nový soubor; škodlivé jen při pádu přesně v tu chvíli a nečitelném novém souboru (D-040 řeší jen ukázkový scénář).
- **Runner testů:** když `tests/controller-test.ts` spadne uprostřed, `tests/run.mjs` ho může ohlásit jako zelený.
- **Rozdílný cíl překladu:** aplikace se kompiluje na ES2021, testy na ES2022 – kód, který projde testy, nemusí projít buildem (vždy spouštět i `npm run build`).
- **Zrcadlo `main.ts` v testech:** `tests/store-test.ts` zrcadlí kroky otevírání z `main.ts` (ten v Node nejde načíst); při změně `main.ts` je nutné zrcadlo aktualizovat.
- **Hook agenta `qa-testing`** používá `$CLAUDE_PROJECT_DIR`; ověřen lokálně, ve skutečné relaci agenta zatím ne (při chybě blokuje vše – bezpečné, ale QA by nemohl spouštět ani testy).
- **Pravidla `ask` v auto režimu:** neověřeno, zda vyžádají schválení `git commit`; commit hlídá hlavně protokol v `CLAUDE.md`.

## Prostředí nového klonu

- `npm install` (závislosti nejsou v repozitáři).
- `.env.local` s konfigurací Firebase a Google OAuth se do repozitáře záměrně nedává – zkopírovat ručně (šablona `.env.example`); bez něj aplikace běží plně offline.
- Postup přes větve a PR podle D-012 na všech zařízeních: každé zařízení má vlastní klon, práce jen ve větvích `claude/…`, nic nezůstává jen na disku; slučování do `main` dělá uživatel. Po sloučení PR na každém zařízení `git pull origin main`.
- `.env.local` se kopíruje ručně na každé zařízení zvlášť (nikdy přes Git ani GitHub).
- Kontrola synchronizace při startu relace: `.claude/hooks/sync-check.mjs` (jen čte stav a hlásí ho); zapojení v `.claude/settings.json` (`hooks.SessionStart`) dělá uživatel.
- Cloudové prostředí „EZDraft“ (Claude Code na webu): setup script instaluje knihovny pro Tauri, `npm ci` a předstahuje Rust crates; síť jen registry balíčků; bez proměnných a secrets. Ověřeno 2026-11-28 (testy, build, `cargo check --offline`).
- Specializovaní agenti a `CLAUDE.md` se načítají jen při startu relace.
