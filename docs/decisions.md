# Schválená rozhodnutí a principy

Záznamy zapisuje koordinátor po souhlasu uživatele. Agenti je musí respektovat; návrh, který některé rozhodnutí mění, to musí výslovně uvést.

Formát: **D-číslo – název** · datum · stav · rozhodnutí · důvod · kde v kódu.

---

## Produkt

**D-001 – Produktové zásady** · 2026-11-18 · platí
EZDraft je bezplatný, lokální práce funguje bez internetu, uživatel nesmí přijít o projekt, cloud nesmí automaticky přejít na placený tarif, Google Drive a AI jsou volitelné, cílové platformy Windows, web, iPadOS, macOS, Android, jeden účet napříč platformami. Plné znění: `.claude/skills/ezdraft-foundation/SKILL.md`.

**D-002 – Název a identifikátor** · 2026-11-18 · platí
Soubory a identifikátory zatím nesou název „AIDraft“; název ani identifikátor aplikace se nemění bez výslovného rozhodnutí uživatele.

## Proces

**D-010 – Schvalování** · 2026-11-18 · platí
Změny kódu jen po schválení plánu s přesným rozsahem souborů; commit jen po výslovném souhlasu; při nutnosti změnit rozsah se práce zastaví a koordinátor se zeptá. Nové závislosti, migrace dat, změny Firebase / Firestore / Google Drive integrace, OAuth a ukládání tokenů jen po výslovném souhlasu. `.env.local` se nečte ani nevypisuje.

**D-011 – Kvalita testů** · 2026-11-18 · platí
Testy kritických oprav ověřují skutečný obsah dat (soubory, Yjs dokument, fronta `sync_queue`, stav store), ne jen volání metod. Nové ochranné podmínky se ověřují mutacemi (dočasná změna se zálohou a bajtovou kontrolou obnovy).

**D-012 – Postup přes větve a pull requesty na všech zařízeních** · 2026-11-28 · platí · `.github/workflows/ci.yml`, `.claude/hooks/sync-check.mjs`
GitHub (`main`) je jediný zdroj pravdy; platí stejně pro cloudové relace i lokální relace na každém zařízení (Windows, později macOS, iPadOS…). Každá práce začíná od aktuálního `origin/main` ve větvi `claude/…`; v `main` se přímo nepracuje. Po schválení commitu (G5) Claude pushne větev – i rozpracovanou, aby ji mohlo převzít jiné zařízení; **na žádném zařízení nezůstává necommitnutá ani nepushnutá práce**. Push na `main` a force-push se nedělají. Pull request do `main` zakládá Claude jen na pokyn uživatele; slučuje uživatel (nebo Claude na jeho výslovný pokyn, nikdy na základě komentáře na GitHubu). Jedna ucelená změna = jeden PR; každý PR aktualizuje `docs/status.md`. GitHub Actions (CI) spouští `npm test` a `npm run build` u každého PR do `main`; bez tajných údajů a bez nasazení. Kontrola při startu relace (`sync-check.mjs`) jen hlásí stav vůči GitHubu, nic nemění. Oprávnění k pushi a zapojení hooků v `.claude/settings.json` nastavuje uživatel.
*Doplněno 2026-11-28 (pokyn uživatele):* rozpracovanou práci (implementace hotová, čeká na nezávislou kontrolu G4 nebo na další krok) Claude commitne jako „WIP: …“ a pushne na větev relace **bez dalšího ptaní**. Commit a push hotové práce a založení PR dál jen po výslovném souhlasu uživatele (G5).

**D-069 – Práce přes GitHub issues a skills** · 2026-11-30 · platí (upřesňuje D-012) · `.github/ISSUE_TEMPLATE/`, `.claude/skills/`
Jedna relace = jedno issue: uživatel otevře novou relaci, napíše `/issue N`, práce skončí `/finish` (PR s „Closes #N“, shrnutí do issue) a relaci archivuje koordinátor **po pokynu uživatele**. Otevřené body, rizika, technický dluh, nápady a ruční ověření žijí jako issues (šablony Úkol / Chyba / Nápad; štítky typu, rizika R0–R3, oblasti, `needs-decision`); `docs/status.md` je jen krátký přehled. Issues zakládá koordinátor po souhlasu uživatele se seznamem. Opakované postupy jsou skills: `/issue`, `/finish`, `/g4` (nezávislá kontrola + mutace, `mutate.py`), `/browser` (ověření v Chromiu), `/backlog`. Brány G1–G5 a pravidla D-010 – D-012 platí beze změny.

## Data a validace

**D-020 – Jediná cesta validace** · 2026-11-18 · platí · `src/types.ts`
Projekty ze souborů i ze synchronizace procházejí `normalizeProject`. Kompatibilita se stávajícími projekty je povinná. Chybějící id dostávají deterministická náhradní id (`autoId(kind, i)`), aby byla stejná na všech zařízeních.

**D-021 – Validace nepřepisuje sdílená data** · 2026-11-18 · platí · `src/cloud/engine.ts`
Shadow synchronizace obsahuje normalizované hodnoty jen pro klíče přítomné v dokumentu; validace nikdy nepřepíše ani nesmaže záznam kolegy. Výjimka: záměrný upgrade starého Beat Boardu (staré beaty s `kind`). Neočekávané chyby čtení = `SyncReadError`, poslední platný stav zůstává.

## Synchronizace (CloudController)

**D-030 – Chyba čtení změn od kolegů** · 2026-11-18 · platí · `src/cloud/controller.ts`
`SyncReadError` se zobrazí ve stavu (i po reconnectu), nic se nepoužije a nic se nezapíše zpět; „synchronizováno“ až po skutečném zobrazení změn.

**D-031 – Selhání zobrazení změn** · 2026-11-18 · platí · `src/cloud/controller.ts`
Selže-li `applyRemote`, relace přejde do bezpečného režimu jen pro čtení (`remoteApplyFailed`): žádná cesta nesmí odeslat lokální stav (localEdit, changed, remote, leave); režim ruší jen `leave()`, ne reconnect.

**D-032 – Odesílání až po načtení** · 2026-11-18 · platí · `src/cloud/controller.ts`
Lokální obsah se do sdíleného dokumentu neodešle, dokud se sdílený projekt úspěšně nenačte (`loaded`); příchozí změny se přitom dál čtou a zobrazují. Vlastník po uložení konfliktní kopie zobrazí nejnovější stav (nové čtení).

**D-033 – Otevírání sdíleného projektu je zrušitelné (F7)** · 2026-11-28 · platí · `src/cloud/controller.ts`, `src/cloud/session.ts`
Každé otevírání (`openCloud`, `startLocal`, `startSharing`) má pořadové číslo; `leave()`, nové otevírání i načtení jiného projektu (`noteLoaded`) ho zneplatní. Po každém čekání se ověří, že je pořád aktuální – jinak se tiše zruší: nic nezapíše, nezobrazí, nesmaže `share` ani lokální kopii a zastaví svou relaci (žádný běžící posluchač Firestore). Přerušené zahájení sdílení smaže právě vytvořenou živou kopii. Události zastavené relace se ignorují. Doplňuje D-030 – D-032 a D-040.

**D-034 – Soubor vlastníka sleduje sdílený projekt (F6)** · 2026-11-28 · platí
(a) Po zobrazení změn kolegů se vlastníkův soubor uloží (lokálně po 1,5 s, na Google Disku po 5 s klidu); konfliktní kopie musí být uložená, jinak se sdílený stav nezobrazí. (b) Zařízení si pamatuje otisk naposledy synchronizovaného obsahu (`synced:<pid>` v IndexedDB, bez migrace a bez změny formátu souboru). Při otevření: změnil se jen soubor → přehraje se; jen sdílená kopie → zobrazí se; obojí, nebo chybí otisk a soubor je novější → soubor se uloží jako konfliktní kopie a zobrazí se sdílený stav (nic se automaticky neslučuje ani nemaže). Dodání: F7 → F6a → F6b, každý PR s vlastní G4.

**D-035 – Slučování verzí projektu bez zdvojení a ztráty (merge3)** · 2026-11-28 · platí · `src/local/merge.ts`
Slučování dvou verzí (soubor změněný jiným zařízením / programem, Google Disk) zůstává 3cestné vůči společné bázi; struktura scénáře (pořadí, nové / smazané bloky) jako dosud, ale text, synopse, typ a barva bloku se určí po blocích podle id: změněná jen jedna strana → ta; obě stejně → jednou; jedna úprava obsahuje druhou → delší (i za cenu vrácení záměrně smazaného kousku); obě různě na stejném místě → obě za sebou (nic se neztratí, uživatel opraví ručně). Stejně po polích i položky ostatních kolekcí (poznámky a odpovědi, Bible, titulní strana, rozpočet, plán, Beat Board): změna jedné strany vyhraje, seznamy s `id` se sjednotí, texty se slučují jako výše, opravdový konflikt ne-textové hodnoty → vyhraje lokální strana. Smazání na jedné a úprava na druhé straně u kolekcí → úprava přežije; u bloků scénáře smazání vyhraje (obnova smazaného + upraveného bloku nebyla schválena). Výsledek je deterministický. Vlastní porovnání textu, bez nové závislosti.

**D-036 – Opatrné slučování a seznam konfliktů v projektu** · 2026-11-29 · platí (mění D-035 pro „obě strany změnily stejné místo“)
Po třech kolech nezávislé kontroly: automaticky se slučuje jen jednoznačné – úpravy na různých místech, stejná úprava na obou stranách, úprava jen na jedné straně, čisté pokračování psaní. Vše ostatní je **viditelný konflikt**: v textu zůstanou obě verze **oddělené značkou** (konkrétní podobu navrhne plán) a místo se zapíše do **seznamu konfliktů uloženého v projektu** (rozhodnutí uživatele – R3, změna datového modelu: vidí a opravit může kdokoli, kdo projekt má, i kolegové). Místa se v aplikaci **zvýrazní vlastním zvýrazněním** podle seznamu (ne ScriptNotes, netiskne se) a seznam je kdykoli k otevření (Soubor → Konflikty sloučení); hlášení po sloučení řekne, že některé texty obsahují obě verze. Plán (G2) včetně kompatibility se staršími verzemi aplikace (nové pole neznají) připraví koordinátor.

**D-037 – Konflikty sloučení: podoba a dodání** · 2026-11-29 · platí (upřesňuje D-036)
Značka: „moje verze ⟦druhá verze: …⟧“ (parser přijímá i `{{druhá verze: …}}`, velká písmena, NFD), rozsah **celá věta**. Značka se vkládá do delších volných textů (scénář, synopse, popisy, poznámky, text kartiček); krátké názvy (jméno postavy, název karty, titulní strana, popisky) a ne-textové hodnoty se neoznačují – v projektu lokální, druhá v seznamu („Použít druhou“). Seznam = volitelné pole projektu `mergeConflicts` (verze souboru 1, bez migrace) + kolekce Yjs `conflicts/<id>` (id z obsahu, bez času; nikdy se nemaže kvůli chybějící položce; stav jen dopředu open → resolved → gone). Starší verze aplikace ze seznamu při uložení zahodí ne-textové záznamy (texty přežijí ve značkách) – přijato, přenosný build se nahradí. Výchozí volby: sousední slova změněná každou stranou jinak = konflikt; pořadí a polohy (plátno, pořadí v seznamech) se nehlásí (lokální); druhý obrázek nad 256 kB jen v zařízení; vyřešené se mažou jen ručně; vyřešení v režimu revizí se označí jako revize; toast s konflikty nezmizí sám. Dodání: K0 báze slučování po neúspěšném uložení → K1 datový základ → K2 opatrné slučování + značka + hlášení → K3 panel a zvýraznění → K4 akce → K5 tisk / export / identita; každé s G4.

**D-062 – Seznam konfliktů: datový základ (K1)** · 2026-11-29 · platí (upřesňuje D-037)
Záznam `MergeConflict` (`src/types.ts`): id z obsahu (`mc` + hash; u textu / hodnoty symetrické – obě verze seřazené, NFC), stav `open → resolved → gone`, druh (`text`, `value`, `image`, `copy`; neznámé druhy novější verze se zachovají), místo, obě verze, kdo / kdy (mimo id). Ve sdíleném dokumentu záznam `conflicts/<id>` a stav jako značky, které se jen přidávají: `cres/<id>` (vyřešeno), `cgone/<id>` (smazáno) – stav se nevrátí ani při souběhu; chybějící záznam nikdy nic nesmaže; smazaný záznam zůstane jako malá stopa (id + stav). Slučování = sjednocení, pozdější stav vyhrává; rozdíl jen v seznamu není důvod ke konfliktní kopii (`sameWork`). Validace nikdy nevyhazuje chybu (vadný záznam se přeskočí); limity: hodnota 16 kB, obrázek 256 kB (větší jen v zařízení), výňatek textu 2 000 znaků; při jednom sloučení nejvýš 200 záznamů + souhrnný (K2). Konflikt, který vznikne znovu s jinou hodnotou, než jaká byla zvolena při vyřešení, je nový záznam (K2). Do seznamu se zapisuje konfliktní kopie z Disku i ze sdíleného projektu (název, ne odkaz) – K1c. Přijato: starší verze aplikace při uložení zahodí celý seznam (konflikty v textu zůstanou ve značkách).

**D-063 – Opatrné slučování a značka (K2)** · 2026-11-29 · platí (upřesňuje D-036, D-037)
Automaticky se sloučí jen: změnila jedna strana; obě stejně; pokračování psaní (jedna verze prodlužuje druhou, kde byla báze prázdná); stejné úpravy + navíc úprava jedné strany. Vše ostatní ve stejném nebo sousedním místě (i interpunkce vedle přepsaného slova, smazání sousedních slov) je konflikt: zůstane lokální verze. Značka „věta ⟦druhá verze: …⟧“ (rozsah celá věta, vlastní deterministické hranice vět; prázdná druhá verze `⟦druhá verze: ⟧` = smazáno) jen v delších textech: blok akce a dialog, synopse, text kartičky, poznámky a odpovědi, popis v Bibli, poznámky k vazbám, dni a položkám rozpočtu. Hlavička scény, postava, přechod, poznámka v závorce, názvy a ostatní hodnoty (vč. typu / barvy bloku, čísel scén a zámku) – bez značky, jen záznam v seznamu. Poloha a pořadí se nehlásí. Blok smazaný na jedné a upravený na druhé straně: zůstane smazaný + záznam s upraveným textem. Položka kolekce smazaná vs. upravená: úprava přežije, bez záznamu. Krátké texty: změny na různých místech se slučují automaticky. Nad 200 záznamů na jedno sloučení: souhrnný záznam a verze druhé strany se uloží jako konfliktní kopie. Konflikt nalezený znovu: lokální = zvolená verze → nic; lokální = odmítnutá → nový záznam + značka. Tisk / PDF / export používají text bez značek už od K2. Dodání K2a jádro → K2b hlášení a obrázky jen v zařízení → K2c tisk / export bez značek, kopie nad 200, posun revizí; každé s G4.

**D-064 – Panel konfliktů a zvýraznění (K3)** · 2026-11-29 · platí (upřesňuje D-036, D-037)
Pravý panel „Konflikty sloučení“ (vzor panelu poznámek; na úzkém okně překryv), otevírá se ikonou s počtem otevřených ve stavovém řádku (jen při otevřených), menu Soubor → Konflikty sloučení a z pruhu hlášení. Položka: místo česky, moje / druhá verze, kdy / kdo; filtr Otevřené / Vyřešené / Vše; klik = přechod na místo. Značka v textu zvýrazněna fialově s vlnovkou (CSS Highlight API jako revize, text se nemění, netiskne se). Akce už v K3: „Ponechat moji“ (značka pryč, záznam vyřešen) a „Použít druhou“ (věta / hodnota nahrazena, značka pryč) – jeden krok Zpět v editoru; obrázek jen v zařízení, zkrácená verze a konfliktní kopie jen s vysvětlením, bez „Použít druhou“. Ručně smazaná značka: záznam zůstane otevřený s nabídkou „označit jako vyřešené“. Hlášení po sloučení s konflikty je nemodální pruh nad stavovým řádkem („Zobrazit konflikty“, „Zavřít“), sám nezmizí. K4: smazání záznamu, revize při řešení, hromadné akce.

**D-065 – Konflikty sloučení: akce (K4)** · 2026-11-30 · platí (upřesňuje D-037, D-062, D-064)
Smazat jde jen **vyřešený** záznam (otevřený nejdřív vyřešit; vyřešený se značkou vrácenou do textu až po odstranění značky): tlačítko „Smazat záznam“ → potvrzovací dialog → 6 s „Vrátit“ → smazání (nevratné na všech zařízeních). Stopa smazaného záznamu = id + stav + **zvolená verze** (`res.chosen`; mění D-062 „id + stav“) – stejný konflikt se po smazání znovu neohlásí; ve sdíleném dokumentu v `cres/<id>`. Hromadné akce v menu „Hromadně“ nad tím, co ukazuje filtr, vždy s potvrzením a počtem: „Ponechat moje u všech otevřených“, „Vyřídit zastaralé“ (označit vyřešené tam, kde značka / místo chybí nebo jde o kopii / souhrn), „Smazat vyřešené“ (dialog + 6 s „Vrátit“); hromadné „Použít druhé“ není. Text scénáře se mění jedním krokem Zpět. V režimu revizí se jako revize označí jen „Použít druhou“ (mění D-037 „vyřešení se označí jako revize“); „Ponechat moji“ a „Odstranit značku“ revize jen posunou. Druhé verze obrázků v zařízení (`cimg:<id>`) se automaticky nemažou; když je nejde uložit, sloučení se nedokončí a zkusí se znovu – u lokálního souboru (rozhodnutí uživatele 2026-11-30) se místo toho verze z disku uloží celá jako konfliktní kopie a sloučení se dokončí; když nejde ani kopie, soubor se nezapíše. Sdílený projekt: obsah záznamu, který už je smazaný, se znovu nezapisuje.

**D-066 – Soubor vlastníka a sdílený projekt: otisk (F6b)** · 2026-11-30 · platí (upřesňuje D-034 (b))
Při otevření sdíleného projektu vlastníkem rozhoduje obsah, ne čas. Zařízení si pamatuje otisk naposledy synchronizovaného obsahu (`synced:<pid>` – pracovní obsah projektu bez seznamu konfliktů, vázaný na umístění souboru) a obsah, který samo naposledy zapsalo do souboru (`wrote:<umístění>`). Otisk se zapíše jen tehdy, když je stejný obsah ověřeně v souboru i v kopii v zařízení (`y:<pid>`). Soubor = sdílená kopie → zobrazí se (seznamy konfliktů se sjednotí); změnila se jen sdílená kopie → zobrazí se; změnil se jen soubor **a odpovídá tomu, co toto zařízení naposledy zapsalo** → přehraje se do sdíleného projektu; soubor odjinud (jiné zařízení, obnovená záloha), změna obou stran nebo chybějící otisk při rozdílu → soubor se uloží jako konfliktní kopie (se záznamem v seznamu konfliktů) a zobrazí se sdílený stav; nic se automaticky neslučuje ani nemaže. Nepovedená kopie → zobrazí se vlastní verze, relace skončí, kopie v zařízení ani otisk se nemažou. Na webu se konfliktní kopie navíc uloží v zařízení (`ccopy:<pid>:<id>`; stažení z panelu později). Sdílený projekt vlastníka bez souboru (web bez Disku): jeho umístěním je záloha v prohlížeči (`backup:<pid>:<id zálohy>` – id se mění s každým načteným projektem a zachová se jen obnovením zálohy, takže obsah odjinud, např. otevřený stažený soubor, se nikdy nepřehraje) – otisky se vedou stejně (rozhodnutí uživatele 2026-11-30). Opatrné sloučení místo kopie = případná samostatná F6c.

**D-067 – Nastavení aplikace a „Vybrat“ při odchodu z plátna** · 2026-11-30 · platí (mění D-061 C1)
Aplikace má dialog **Nastavení** (Soubor ▾ → Nastavení…, Ctrl+, a ⚙ v Hubu) s předvolbami **tohoto zařízení** (nikdy v projektu, nesynchronizují se): jméno autora (opraví, že po zadání nešlo změnit; klíč `aidraft.author` beze změny formátu) a chování přepínače „Vybrat“ při odchodu z plátna – **Zeptat se** (výchozí) / Vždy vypnout / Nechat zapnuté. Předvolby: modul `src/settings.ts`, každá vlastní klíč v localStorage, neplatná hodnota = výchozí, bez migrace. „Zeptat se“ = nemodální pruh dole bez časového limitu („Vypnout“ / „Nechat zapnuté“ / „Zapamatovat si volbu“ / ×), nejvýš **jednou za zapnutí** „Vybrat“; zmizí po volbě, zavření nebo návratu na plátno. Přepnutí projektu „Vybrat“ tiše vypne.

**D-068 – Beat Board 1b D: spodní list, nápověda, prázdný stav** · 2026-11-30 · platí (upřesňuje D-058, D-060 (6))
V úzkém okně (do 900 px) je inspektor kartičky ve všech třech pohledech Beat Boardu **spodní list s táhlem** (výšky 30 / 55 / 85 %; tažením, klepnutím na táhlo i klávesnicí), nemodální. **Výběr kartičky otevře list nízko (30 %), úprava (dvojklik, Enter, „Upravit v inspektoru“) na 55 %.** Na dotykovém zařízení se fokus do pole nepřesouvá (klávesnice nezakryje plátno). Výšku si zařízení pamatuje (předvolba v Nastavení: pamatovat / vždy 30 % / vždy 55 %; 85 % se nepamatuje). Plátno s listem počítá („Zobrazit vše“, posun na kartičku, automatický posun u okraje; vybraná kartička se posune nad list); při 85 % se plovoucí panel skryje. Nápověda „?“ je nemodální panel v plovoucím panelu plátna (myš / dotyk / pero / klávesy), bez upozornění pro nové uživatele (průvodce aplikací se navrhne později). Prázdné plátno má tlačítko „Vytvořit kartičku“ a odkaz na šablony (jen pro čtení bez tlačítka). Mazací dialog v Tauri se ověří ručně.

**D-070 – Báze slučování patří oknu; druhé okno se stejným projektem jen pro čtení** · 2026-11-30 · platí (upřesňuje D-035, D-037 K0) · `src/store.ts` · issue #26
Lokální soubor: každé okno (instance store) drží svou bázi slučování v paměti; řádek `base:local:*` v IndexedDB je jen signál pro ostatní okna a záloha, když okno vlastní bázi nemá (start ze zálohy). Soubor změněný od báze okna – nebo báze v IndexedDB odlišná od báze okna (jiné okno zapisovalo, i při stejném čase změny) – se slučuje, nikdy tiše nepřepíše. K0 drží báze v paměti (nezávisí na zápisu do IndexedDB). Bez migrace, formát se nemění. Google Disk (fáze 2, issue #48): **zámek projektu** – stejný projekt upravuje jen jedno okno, druhé okno / karta je jen pro čtení s akcí „Převzít“; Disk doručuje okno, které projekt drží. Varianta „obě okna upravují a fronta nese vlastní bázi“ zamítnuta (riziko pro K0, zdvojení značek).

## Beat Board – Plátno (G1 schváleno 2026-11-20)

**D-050 – Plátno jako třetí pohled** · 2026-11-20 · platí
Volné nekonečné plátno je třetí pohled Beat Boardu vedle Časové osy a Aktů nad stejnými kartičkami; přepíná se v horní liště. Nic se nemaže ani nepřevádí; staré projekty a převod staré volné plochy (`migrateLegacyBoard`) zůstávají beze změny.

**D-051 – Technologie plátna** · 2026-11-20 · platí
Čistý TypeScript, DOM kartičky a jedna SVG vrstva pro šipky; posun a zoom přes CSS `transform`, Pointer Events (myš, pero, dotyk / iPad). Žádný React, React Flow / xyflow ani jiná nová závislost. Vzor: stávající časová osa.

**D-052 – Data plátna patří do projektu** · 2026-11-20 · platí
Pozice na plátně, typy kartiček a vazby jsou součástí projektu: ukládají se do souboru, zálohují na Disk a synchronizují přes Yjs a frontu `sync_queue`. Žádná samostatná lokální databáze (SQLite / vlastní Dexie tabulky). Pozice a vazby v samostatných sdílených kolekcích (ne uvnitř kartičky), aby souběžný posun a úprava textu nepřepsaly jeden druhého; typ kartičky nesmí používat pole `kind` (značka starých projektů s volnou plochou).

**D-053 – Typy kartiček** · 2026-11-20 · platí
Tři typy: Scéna, Poznámka, Dějový zlom. Rozlišení jemnou ikonou a tvarem; barva zůstává pro linky a štítky.

**D-054 – Pořadí etap** · 2026-11-20 · platí
1 Plátno → 2 Kauzální vazby → 3 Napojení na scénář. Každá etapa má vlastní G2 plán, implementaci, nezávislou kontrolu a schválení commitu.

**D-055 – Plátno: chování (etapa 1)** · 2026-11-20 · platí (G2 schváleno)
Pozice kartičky se zapíše jen po ručním přesunu nebo příkazem „Uspořádat“; automatické rozložení (akt × linka, pořadí `sortBeats`) se jen vykresluje. Otevření plátna, posun, zoom a výběr nic nezapisují. Myš: tažení prázdné plochy = laso (vybírá i dotčené kartičky), kolečko = posun, Ctrl/Cmd+kolečko = zoom ke kurzoru (10–400 %), mezerník+tažení / prostřední tlačítko = posun. Dotyk: 1 prst na kartičce = přesun, na ploše = posun, 2 prsty = posun + zoom, dlouhý stisk 400 ms = výběr + menu, tlačítko „Vybrat“ = laso. Klávesy: `1/2/3` typ, `Shift+1` Zobrazit vše, `Shift+0` 100 %, šipky = posun vybraných 10 / 50 px (série do 500 ms = 1 krok zpět), Tab = další kartička. Přichycení k mřížce 10 px, Alt ho vypne. Mazání se potvrzuje u více kartiček nebo kartičky s obsahem. Filtr linek platí i na plátně; filtr podle typu později. Pohled plátna se pamatuje lokálně pro každý projekt.

**D-056 – Plátno: data (etapa 1)** · 2026-11-20 · platí (G2 schváleno) · `src/types.ts`, `src/cloud/engine.ts`, `src/main.ts`
Soubor: `beatBoard.canvas = { pos?, type? }`; Yjs: kolekce `bpos/<beatId>` `{x,y}` a `btype/<beatId>` `{t}`. Typ (`scene` / `note` / `turn`) se ukládá jen, když se liší od výchozího; výchozí typ všech dnešních kartiček je Scéna. Chybějící sekce = „neznámá“: `pushData` z ní nic nemaže (ochrana proti souborům starší verze ve slučování). Sirotci se odfiltrují jen lokálně. `version` zůstává 1. Sdílená data Beat Boardu se do lokálního projektu přenášejí jednou funkcí (`applySharedBoard`) včetně `canvas`. Přijato: soubor uložený starší verzí aplikace ztratí pozice a typy; vlastník se souborem ze starší verze může dostat konfliktní kopii navíc (`merge.ts` beze změny).

**D-057 – Historie Beat Boardu po klíčích** · 2026-11-20 · platí (G2 schváleno) · `src/boardhistory.ts`, `src/beatboard.ts`
Ctrl+Z / Ctrl+Y pro celý Beat Board (osa, akty, plátno) vrací jen položky, které mezitím nezměnil kolega; přeskočení oznámí krátké hlášení. Komentáře nejsou součástí historie. Opravuje přepisování a mazání změn kolegů a komentářů při Ctrl+Z. V etapě 1 se opraví i zápis inspektoru do zastaralého objektu po změně od kolegy.

**D-058 – Plátno: vzhled** · 2026-11-20 · platí (G2 schváleno)
Typ kartičky = ikona + okraj (Scéna plný, Poznámka čárkovaný, Dějový zlom dvojitý), nikdy barva. Kartička na plátně má pevnou velikost 224 × 120 px. Ovládání zoomu je plovoucí panel na plátně; v úzkém okně je inspektor spodní list. Osa si ponechává dnešní barevnou výplň beatů.

**D-059 – Dodání etapy 1** · 2026-11-20 · platí (G2 schváleno)
Dvě dodávky, každá s nezávislou kontrolou (G4) a schválením commitu: 1a = data, synchronizace, historie po klíčích, plátno pro myš a klávesnici; 1b = dotyk, pero, nápověda, prázdný stav. Rozsah souborů podle schváleného G2; žádná nová závislost ani migrace dat.

**D-060 – Plátno: upřesnění po kontrole dodávky 1a** · 2026-11-28 · platí
(1) Chyba 3 – soubor uložený starší verzí aplikace + offline posun kartičky + otevření sdíleného projektu smaže ve sdíleném dokumentu ostatní pozice: řeší se v 1b **variantou (a+)** – zařízení si v IndexedDB pamatuje (podle `pid`), že soubor byl načten s neznámou sekcí plátna, a při přehrání souboru vlastníka do sdíleného dokumentu se z neznámých kolekcí nic nemaže; značka se smaže po úspěšném zobrazení sdíleného stavu. Pokryje i restart aplikace; formát souboru se nemění (nový lokální klíč, žádná migrace). Do opravy riziko přijato (doplněk D-056). (2) Tab po poslední kartičce opustí plátno a přejde na ovládací panel (upřesnění U-4, přístupnost). (3) Dvojklik / dvojité klepnutí na prázdné plátno i položka menu „Nová … zde“ vytvoří kartičku v lince pod kurzorem; je-li linka skrytá filtrem, ve výchozí lince. (4) Ctrl+= / Ctrl+− zoomují plátno, když má plátno fokus; jinde (i v poli inspektoru) zoomují scénář. (5) Dlouhý stisk (400 ms) otevírá menu i perem, ne jen dotykem (doplněk D-055). (6) Inspektor v úzkém okně je spodní list **přes plátno** s táhlem (výšky cca 30 / 55 / 85 %); plátno s ním počítá při „Zobrazit vše“, posunu na kartičku a automatickém posunu (upřesnění D-058).

**D-061 – Dodání 1b po částech** · 2026-11-28 · platí (mění D-059 pro 1b)
1b se dodá jako pět PR, každý s vlastní nezávislou kontrolou (G4) a schválením commitu: A – D-060 (2)–(4) a návrat fokusu z kontextového menu (všechna menu); B – chyba 3 (a+), R2; C1 – dotyk a pero, tlačítko „Vybrat“ (zůstává zapnuté, dokud ho uživatel nevypne nebo nestiskne Esc); C2 – automatický posun u okraje (i pro laso); D – spodní list, nápověda, prázdný stav s tlačítkem „Vytvořit kartičku“, ruční ověření mazacího dialogu v Tauri. Pořadí A → C1 → C2 → D, B souběžně. Žádná nová závislost.

## Otevírání projektů

**D-040 – Store nikdy nezůstane navázaný na cizí soubor** · 2026-11-18 · platí (commit `d61defd`) · `src/store.ts`, `src/main.ts`
Selže-li otevření jiného projektu: nedotčený projekt se vrátí na své umístění včetně stavu ukládání (`snapshot` / `restoreAfterFailedOpen`); částečně nahrazený projekt se odpojí do paměti (žádný automatický zápis do souboru ani na Disk). Fronta Drive se nemění. Chyba po úspěšném otevření nic neruší. Ukázkový scénář nesmí přepsat zálohu uživatele (D1); JSON projekt v `.txt` / `.fountain` se otevře jako neuložený (D2); chyba otevírání v prohlížeči se zobrazí (D3).
