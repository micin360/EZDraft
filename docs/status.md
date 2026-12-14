# Stav projektu

Krátký přehled pro novou relaci. **Otevřená práce, chyby, rizika, technický dluh, nápady a ruční ověření jsou v [GitHub issues](https://github.com/micin360/EZDraft/issues)** (D-069) – relace začíná `/issue N` nebo `/backlog`.

Poslední aktualizace: 2026-12-13 · `main` = `origin/main`

## Hotovo (v `main`)

- Ochrana dat: validace synchronizovaných dat (D-020, D-021), CloudController (D-030 – D-032), neúspěšné otevírání (D-040), zrušitelné otevírání a relace patřící k projektu (F7, F8), soubor vlastníka a sdílený projekt (F6a, F6b – D-066).
- Slučování a konflikty: merge3 (D-035), báze slučování (K0), seznam konfliktů K1–K5 (D-036, D-037, D-062 – D-065), „⚠ Neuloženo“ u Disku; báze lokálního souboru patří oknu (F9, D-070); zámek projektu na Disku mezi okny (F9b, D-071, #48); odesílání Yjs z více oken bez zaseknutí fronty (D-072, #49); záloha po pádu patří oknu, opuštěné zálohy v Hubu (D-073, #50); zálohy otevřené v jiném / tomto okně, „Zahodit“ jen mimo jiná okna (D-091, #67); čerstvý starý klíč zálohy `v1` se nezahazuje ani nepřebírá při startu, převzetí do vlastního klíče (D-092, #103). Lokální soubor: krátký zámek mezi okny (D-074, #52), zápis příkazem aplikace pod zámkem OS a atomicky, nové složky bez přepsání, přejmenování s návratem (D-075, #69 – #72). Poškozený soubor se nahradí jen se souhlasem a s kopií, atomický zápis zachová metadata (D-076, #27, #73). Otevírání a záloha v testovatelném modulu `src/opening.ts`, Disk se váže až s obsahem, obnova do nepoužitelného souboru na Disku jako neuložený projekt (D-077, #36, #37, #68). Sdílený projekt: čtenář nedoručuje frontu, vlastní dokumenty jen podle relace, konec sdílení jen u smazaného projektu se záchranou úprav hosta, data vázaná na účet (D-078, #59, #60, #62, #63); zachráněné verze v Hubu a jejich návrat, role po připojení, bezpečná komprimace, fronta Disku podle účtu, mezipaměť Firestore po odhlášení (D-079). Google Disk: časové limity volání, kontrola verze před nahráním, rozpoznání nahrání po vypršení limitu, resumable nad 4 MB, opakovatelné konfliktní kopie; fronta doručuje po cílech s vlastním odstupem (D-082, #54, #28). Konfliktní kopie jiného zařízení se ohlásí (po sloučení i při otevření, jednou na zařízení), kopie lokálního souboru je v seznamu konfliktů (D-085, #29). Poškozený soubor na Disku nic v zařízení nepřepíše a sám se nikdy automaticky nepřepíše; změny čekají (stavový řádek „⚠ Neodesláno“), lze je otevřít, stáhnout nebo zahodit (zahozené změny v Projektech do ručního smazání) (D-086, #78). Rozdělení a spojení prvků při slučování: díly rozděleného prvku se slučují samostatně, nic dvakrát ani ztraceno, vlastní texty stran mezi díly na místě, nové prvky na stejném místě ve stejném pořadí, opakované sloučení nic nezmění včetně mezer; smazání slova proti přepsání = přepis (D-094, #32, #107 – #110).
- Beat Board – Plátno, etapa 1 (D-050 – D-061, D-067, D-068): data a sync, historie po klíčích, myš a klávesnice, dotyk a pero, „Vybrat“, posun u okraje, spodní list, nápověda, prázdné stavy. Známá omezení značky „canvas-unknown“: smazaná kartička bere pozici a typ s sebou, záloha jako uložení projektu bez souboru, zamčené plátno do zobrazení sdíleného stavu, slučování zachová neznámé plátno (D-090, #31 – ve větvi, čeká na G4).
- Nastavení zařízení (D-067), systém agentů a skills (D-010, D-011, D-069), CI (D-012).
- Sdílený projekt v limitech Firestore: velké změny po částech, fronta neuvízne na limitu dokumentu ani denní kvótě, kompakce jen podle serveru; obrázky ve sdíleném projektu jednou podle obsahu (fáze 2 zapnutá, převod až po zápisu vlastníka, odložený úklid 24 h); přísnější `firestore.rules` (D-083, D-084, #61, #30). Testy pravidel v emulátoru zatím neběžely (#93).
- Redesign UI: etapa 1 vzhled a motiv (#81), etapa 2 pracoviště – globální pás, kontextová lišta (D-081, #83); etapy 3–4 (#85, po sloučení PR): sedmé pracoviště Export, Ctrl+P podle pracoviště, lišty modulů v kontextové liště, stavový řádek a panel scén podle pracoviště, dotaz při odchodu z rozpracované Bible, Inter, 44 px na dotyku, zvětšení obsahu jen v Editoru, Nástěnce a Beat Boardu, měřítko časové osy v zařízení (D-087 – D-089).

Další etapy Beat Boardu: 2 Kauzální vazby → 3 Napojení na scénář (D-054), každá s vlastním G1/G2 (issues).

## Prostředí nového klonu

- `npm install` (závislosti nejsou v repozitáři).
- `.env.local` s konfigurací Firebase a Google OAuth se do repozitáře záměrně nedává – zkopírovat ručně na každé zařízení (šablona `.env.example`, nikdy přes Git ani GitHub); bez něj aplikace běží plně offline.
- Postup podle D-012 a D-069: práce jen ve větvích `claude/…`, nic nezůstává jen na disku; slučování do `main` dělá uživatel; po sloučení na každém zařízení `git pull origin main`.
- Kontrola synchronizace při startu relace: `.claude/hooks/sync-check.mjs` (jen čte a hlásí); zapojení v `.claude/settings.json` (`hooks.SessionStart`).
- Cloudové prostředí „EZDraft“ (Claude Code na webu): setup script instaluje knihovny pro Tauri, `npm ci` a předstahuje Rust crates; síť jen registry balíčků; bez proměnných a secrets.
- Specializovaní agenti, skills a `CLAUDE.md` se načítají jen při startu relace.
- Rust testy příkazů aplikace: `npm run test:rust` (potřebuje knihovny Tauri; v CI se instalují).
- Testy pravidel Firestore: `npm run test:rules` (emulátor, potřebuje Javu JDK 11+; není součástí `npm test` ani CI – #93).
- Vždy spouštět `npm test` (kontrolovat exit kód a řádek „Problems“) **i** `npm run build` – aplikace se překládá na ES2021, testy na ES2022.
