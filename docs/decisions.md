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

## Otevírání projektů

**D-040 – Store nikdy nezůstane navázaný na cizí soubor** · 2026-11-18 · schváleno (implementace čeká na commit) · `src/store.ts`, `src/main.ts`
Selže-li otevření jiného projektu: nedotčený projekt se vrátí na své umístění včetně stavu ukládání (`snapshot` / `restoreAfterFailedOpen`); částečně nahrazený projekt se odpojí do paměti (žádný automatický zápis do souboru ani na Disk). Fronta Drive se nemění. Chyba po úspěšném otevření nic neruší. Ukázkový scénář nesmí přepsat zálohu uživatele (D1); JSON projekt v `.txt` / `.fountain` se otevře jako neuložený (D2); chyba otevírání v prohlížeči se zobrazí (D3).
