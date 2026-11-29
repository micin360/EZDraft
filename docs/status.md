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
- F6a – hotovo, G4 prošla (data-sync + qa-testing, nálezy zapracovány): po zobrazení změn kolegů se vlastníkův soubor uloží (`fileChanged` → `store.changed`; během otevírání až po jeho dokončení); ukládání po chvíli klidu (lokálně 1,5 s, Disk 5 s; nejkratší požadovaná prodleva vyhrává); nepovedená konfliktní kopie = znovu se zobrazí vlastní verze, nic se neuloží a kopie `y:<pid>` vytvořená tímto otevřením se smaže (další otevření kopii zkusí znovu); bez falešného upozornění při stejném sdíleném obsahu. Testy M1–M8 (M1 = reprodukce F6, na starém kódu selže) + store; mutace zabity (přežily jen zdvojené pojistky).
- F6b – čeká (otisk `synced:<pid>`, konfliktní kopie při změně obou stran).
- merge3 (D-035) – po 2 kolech G4 přepracováno: text po slovech algoritmem diff3 (vložení / smazání posunuta doprava; úpravy oddělené mezerou spojené, a když z toho vyjde konflikt, oblast se zkusí znovu bez spojení). Oblast, kterou změnily obě strany – vždy po celých slovech, nikdy se nelepí části slov: jedna strana jen mazala → verze druhé strany bez smazaných slov (opravy i obě smazání přežijí); jedna obsahuje druhou (i s psaním mezi) → delší; jedna jen doplnila slova před / za text přepsaný druhou → obojí (pokud ho druhá už nemá); obě jen psaly a jedno slovo je rozepsané → delší; jinak obě (společný začátek / konec jednou). `mergeJson`: jako text jen volná textová pole (bez `quote`, `draft`, `author`), ostatní řetězce jedna hodnota (konflikt → lokální), seznamy jednoduchých hodnot jako množina, `__proto__` ignorován. Všech 20 případů z obou kol G4 dopadá správně v obou pořadích stran; testy merge 63, celkem 729; mutace zabity.
- **Známé omezení merge3:** při několika překrývajících se úpravách na stejném místě na obou stranách se napsané slovo může zopakovat (ve fuzzu ~1,3 % vymyšlených případů; nikdy se neztratí). Hlášení po sloučení tvrdí „nic se neztratilo“ i tehdy, když zůstaly obě verze (příznak `conflict` se zatím nikde nepoužívá). Při úpravách na stejném místě různě („Jde“ vs. „Šel“) zůstanou obě verze. Blok rozdělený Enterem na jedné straně a jeho konec opravený na druhé → konec může být dvakrát.
- **Opatrné slučování + seznam konfliktů (D-036, D-037), dodávky K0 → K5.** K0 (báze slučování po neúspěšném uložení / nahrání) – implementováno, WIP, G4 1. kolo zapracováno: lokálně báze = soubor, se kterým se slučovalo, ještě před zápisem; Disk: báze, kopie v zařízení a sloučený snímek ve frontě v jedné transakci; uložila-li se během slučování novější verze, sloučení se odloží (`NotReady`) a sloučí se ta novější; po sloučení s Diskem se otevřený projekt hned uloží (snímek sprzed sloučení tak nikdy nepřepíše sloučený). Testy i přes skutečnou frontu (injektované `DriveIO`), mutace zabity. Záložní chování: když selže transakce IndexedDB, nahraje se sloučený obsah jako dřív (při dalším selhání nahrání se může sloučit znovu). G4 kola 2 a 3 zapracována: nový projekt / import Fountain se nejdřív odpojí od předchozího souboru (`main.ts`); kopie v zařízení se po nahrání opraví jen tehdy, když není uložena novější verze; uložení rozběhnuté během slučování (kopie zapsaná, fronta ještě ne) sloučení odloží; lokální báze se zapisuje až po zobrazení sloučení. Přijaté / známé limity: po sloučení s Diskem se nahrává dvakrát; při nepřetržitém ukládání během pomalého stahování se odesílání odkládá (bez ztráty dat); když selže zobrazení sloučení u projektu na Disku, další uložení může změny druhého zařízení přepsat (velmi vzácné); `beforeSwitch` nečeká na právě běžící uložení; `save()` u Disku hlásí „Uloženo“, i když se nepodařil zápis do úložiště prohlížeče. G4 kolo 4 zapracováno: uložení, jehož zápis do fronty selhal (novější kopie v zařízení starší než 10 s, ve frontě není), se zařadí znovu a sloučí – neodkládá se donekonečna a kopie se nevrací ke starší verzi. Nehlídáno testy: pořadí v `main.ts` (testy jen zrcadlí), shodná milisekunda (`>=`). K0 sloučeno do `main` (PR #7, 2026-11-29). Oprava E2 + Z4 (schváleno 2026-11-29) – větev `claude/drive-open-e2-z4`, G4 1. kolo zapracováno: otevření z Disku bere nejnovější obsah v zařízení (čekající snímek, nebo novější kopie, jejíž snímek se nedostal do fronty – zařadí se); s čekajícím snímkem se báze nepřepisuje; doručení během otevírání se pozná; bez báze se verze z Disku uloží jako projekt „… (konflikt …)“ a pak se bere jako známá (opakovaný pokus další kopii nevytvoří). G4 2. kolo zapracováno: když nejde zapsat / číst úložiště při otevírání, nic v zařízení se nepřepíše verzí z Disku; selže-li otevření po sloučení, otevře se sloučený obsah; konfliktní kopie sdíleného projektu není napojená na jeho sdílení; tatáž verze z Disku se v jedné relaci nekopíruje dvakrát; nečitelná báze nezasekne frontu. Rozhodnutí uživatele 2026-11-29: kopie v zařízení bez báze a bez fronty, která se od Disku liší, se při online otevření zachová a odešle (verze z Disku → konfliktní kopie) – implementováno; záznam o konfliktní kopii do seznamu konfliktů v projektu – v rámci K1–K5; idempotentní vytváření kopie na Disku (`appProperties`) – zatím ne. G4 3. kolo zapracováno: když úložiště v zařízení při otevírání nejde přečíst, projekt se neotevře (hlášení „zkuste znovu“) – první uložení by jinak přepsalo neodeslané změny; doplněny testy běžného online otevření a starší kopie. **Otázka pro uživatele (Z-B):** po odeslání „bez báze“ (verze z Disku → konfliktní kopie) druhé zařízení při svém příštím slučování bere bloky, které nahraná verze nemá, jako smazané – jeho úpravy z hlavního projektu zmizí (zůstanou jen v konfliktní kopii) a dostane hlášku „nic se neztratilo“. Zbývá (nízké): krátká okna mezi kontrolou a zápisem kopie / `loadProject` v `openDrive` (N6, Z-D); ztracené uložení s bází zapsanou později než kopie (Z-E); prázdná složka na Disku, když vytvoření souboru kopie selže; čitelná báze + nečitelný soubor na Disku zasekne frontu (dřívější); název konfliktní kopie z `meta.title`, ne z názvu souboru. Rozhodnutí uživatele 2026-11-29 k Z-B: řešit v K1 (záznam o konfliktní kopii v seznamu konfliktů projektu, uvidí ho i druhé zařízení); do té doby známé omezení. Sloučeno do `main` (PR #8, 2026-11-29). **„⚠ Neuloženo“ u Disku (schváleno 2026-11-29)** – rozpracováno: když fronta k odeslání nejde zapsat (úložiště plné / nedostupné), uložení selže s „⚠ Neuloženo: úložiště v zařízení je plné nebo nedostupné“, projekt zůstane neuložený (zavření okna se zeptá) a uložení se zkusí znovu za 15 s, při trvale plném úložišti stále řidčeji (až 5 min); `syncQueue.enqueue` vrací, zda se zápis povedl, a při neúspěchu neobchází prodlevu fronty; stav a opakování se týkají jen projektu, který se ukládal (ne mezitím otevřeného). G4 zapracováno. Rozhodnutí uživatele 2026-11-29: přepnutí projektu se po neúspěšném uložení zeptá (`beforeSwitch`, jako zavření okna) a webová verze při zavření karty s „⚠ Neuloženo“ varuje – implementováno v `main.ts` (bez automatického testu, `main.ts` v Node nejde načíst). PR založen. Pak K1–K5. **K1 (D-062, plán schválen 2026-11-29):** K1a+b (typy, validace, `src/conflicts.ts`, sdílený dokument, slučování, `sameWork`) – implementováno, G4 zapracováno (u Disku bez báze se seznamy spojí, nevzniká kopie; stejný záznam s různým obsahem se na všech zařízeních vybere stejně – žádné přepisování sem a tam; `kept` nad limit = `cut`; poškozená značka stavu se počítá), čeká PR; přijato: po neúspěšné konfliktní kopii u sdíleného projektu zůstanou v otevřeném projektu záznamy sdíleného seznamu (sjednocení, nic se neztratí). Pro K2: záznam nese „ponechaná / druhá“ z pohledu zařízení, které konflikt našlo – K2 musí určit, která verze je v projektu (porovnáním s aktuální hodnotou). K1c (záznam o konfliktní kopii z Disku i sdíleného projektu) – další PR. Pak upozornění „⚠ Neuloženo“ (schváleno), pak K1–K5.
- **Nálezy G4 K0 – dřívější chyby, K0 je nezpůsobil (neřešeno):**
  - **E2 (vysoké, opravuje se – viz výše):** offline `openDrive` bere jen kopii v zařízení a čekající snímek ve frontě ignoruje (`store.ts`, větev bez sítě); kopie se po nahrání staršího snímku vrátí na starší obsah → po restartu offline uživatel upraví starší verzi a novější neodeslaný snímek se zahodí.
  - **Z4 (vysoké, opravuje se – viz výše):** `openDrive` přepíše `base:drive` obsahem Disku, i když ve frontě čeká neodeslaný snímek → doručení nesloučí a přepíše změny druhého zařízení.
  - **E3 (nízké):** nahrání na Disk je nepodmíněný PATCH – změna jiného zařízení mezi čtením a nahráním se přepíše (zásah do integrace Drive).
  - **E4 (střední):** lokální zápis není atomický – useknutý soubor pak blokuje každé další uložení (data zůstanou v editoru).
- **F9 – dvě okna / karty se stejným projektem si přepisují soubor (vysoké, odvozeno z kódu, rozhodnutí uživatele 2026-11-28: zatím jen zapsat):** báze slučování `base:local:<cesta>` / `base:drive:<id>` je v IndexedDB sdílená všemi okny jednoho zařízení, takže okno se starším obsahem pozná soubor jako „svůj“ a zapíše ho bez slučování – změny druhého okna ze souboru zmizí. Oprava: báze patří instanci store (v paměti), odlišná báze v IndexedDB = slučovat.
- Drobnosti z G4 F6a (nízké): na webu se konfliktní kopie stahuje bez možnosti ověřit, že stažení proběhlo (Safari / iPad ho může zablokovat); při nepovedené konfliktní kopii se zobrazí dvě hlášení; `beforeSwitch` ukládá před `cloud.leave()` (změna kolegy v mezeře je jen v `y:<pid>`); v bezpečném režimu (D-031) se nezruší dřív naplánované uložení.
- F8 (otevřeno, samostatný úkol): `main.ts` – mezi `store.openLocal` a `loadProject` dvě čekání; dvě rychlá otevření mohou navázat obsah A na soubor B.

**Starší rizika (nalezla G4 kontrola PR B; F6 a F7 potvrzeny analýzou, F7 i testy):**
- **F6 (vysoké):** změny kolegů se do souboru vlastníka neukládají (`applyRemoteProject` nevolá `store.changed`). Po restartu a offline úpravě souboru `reconcileOwner` přehraje soubor a smaže kolegovy položky (beaty, poznámky, text) – obecná podoba chyby 3 pro všechny kolekce.
- **F7 (vysoké):** závod v `openCloud` při přepnutí projektu – `reconnect` po otevření A čeká na server, uživatel mezitím otevře B, `reconcileOwner` pak vezme projekt B a může ho přehrát do sdíleného dokumentu A.

### Další etapy

2 Kauzální vazby → 3 Napojení na scénář (D-054). Každá s vlastním G1/G2.

## Známá rizika a technický dluh (neřešeno)

- **Neuložené změny při přepnutí projektu:** opraveno 2026-11-29 – `beforeSwitch` se po neúspěšném uložení zeptá. Zbývá: nečeká na uložení, které právě běží.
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
