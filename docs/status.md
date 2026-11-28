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

## Rozpracováno: Beat Board – Plátno, etapa 1

Dodávka 1a je commitnutá. **Před začátkem 1b čekají na rozhodnutí uživatele tyto otázky** (doporučení koordinátora z G4 kontroly 1a):

1. **Chyba 3 (R2, střední závažnost, vzácná).** Vlastník má soubor naposledy uložený starší verzí aplikace, offline v něm posune jednu kartičku a pak otevře sdílený projekt → ve sdíleném dokumentu se smažou ostatní pozice kartiček (sekce `canvas` „neznámá“ se prvním zápisem stane známou). Varianty:
   - (a) v té situaci nic nemazat – malá oprava bez změny formátu, platí jen v rámci jednoho spuštění aplikace;
   - (b) trvalý příznak v souboru – změna formátu;
   - (c) přijmout a zapsat do D-056.
   - **Doporučení:** (c) teď, (a) v dodávce 1b.
2. **Tab na plátně:** po poslední kartičce Tab opustí plátno a přejde na ovládací panel (jinak by fokus uvízl – přístupnost). Upřesnění schváleného U-4, čeká na potvrzení.
3. **Dvojklik na plátně:** nová kartička dnes patří do vybrané linky (bez výběru do první), takže se může objevit v jiném řádku, než kam uživatel klikl. **Doporučení:** linka, ve které byl dvojklik.
4. **Ctrl+= / Ctrl+− na plátně** dnes zoomují scénář. Mají zoomovat plátno?

Odpovědi zapsat do `docs/decisions.md` (D-055 / D-056 nebo nové záznamy) a pak připravit dodávku 1b.

### Dodávka 1b (podle D-059 a odložených bodů z 1a)

- Dotyk a pero (gesta podle D-055), tlačítko „Vybrat“, nápověda, prázdný stav.
- Úzké okno: inspektor jako spodní list (D-058).
- Automatický posun plochy u okraje při tažení.
- Návrat fokusu po zavření kontextového menu (`src/contextmenu.ts` – nebyl v rozsahu 1a, potřebuje schválení rozsahu).
- Ověřit potvrzovací dialog mazání v Tauri (v prohlížeči ověřen).
- Případně oprava chyby 3 varianta (a).

Z plánu 1a vynecháno (nahrazeno nebo odloženo): referenční JSON převodu staré volné plochy (nahrazen porovnáním se zmrazenou kopií starého kódu v `tests/fixtures/`), dev háček v `main.ts`, testy R1 a ST3.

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
