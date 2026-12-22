# AIDraft

Lehký, nativní a open-source editor filmových a seriálových scénářů, volná alternativa k Final Draftu.
Postavený na **Tauri v2**: Rust backend a systémový WebView (WebView2 na Windows, WebKit na macOS a iPadOS).
Žádný Electron ani přibalené Chromium. Frontend je čistý TypeScript bez UI frameworku.

## Funkce

| Oblast | Co umí |
| --- | --- |
| Editor | Hollywoodský formát (Courier 12 pt, 6 řádků/palec, levý okraj 1,5″), stránky A4 / US Letter s vizuálními předěly a čísly stran, čísla scén na okraji |
| Elementy | Scéna, Akce, Postava, Poznámka (parenthetical), Dialog, Přechod |
| Klávesy | `Tab` / `Shift+Tab`: cyklus Akce → Postava → Poznámka → Přechod · `Enter`: nový element s předpovědí typu · `Enter` na prázdném řádku: změna typu (Dialog → Akce → Postava) · `Shift+Enter`: zalomení řádku · `Ctrl/⌘+1–6`: přímá volba elementu · `Ctrl/⌘+Z`, `Ctrl/⌘+Shift+Z`: zpět / znovu |
| Záhlaví scén | Filmové `INT.`, `EXT.`, `INT./EXT.` i herní `GAMEPLAY.` a `CINEMATIC.` pro scénáře videoher. Po napsání prefixu s tečkou se řádek sám změní na Scénu |
| Našeptávač | Prefix → dříve použité lokace → po pomlčce denní doba (DEN, NOC, RÁNO, VEČER, KONTINUÁLNÍ). Postavy ze scénáře. Přechody (STŘIH NA: …) |
| Scény | Panel s automatickým seznamem a čísly scén, skok na scénu, řazení přetažením celého okénka (ostatní plynule uhýbají; myš, nebo podržení prstem na dotykovém displeji) nebo šipkami ▲▼, filtr podle textu, postavy a lokace |
| Nástěnka | Kartičky scén s editovatelnou synopsí (netiskne se) a barevnými dějovými linkami, které jde přejmenovat. Řazení přetažením nebo ◀ ▶ |
| Beat Board | Struktura příběhu ve dvou přepínatelných pohledech nad stejnými daty. **Časová osa**: nahoře akty, pod nimi dějové linky (A/B linka, postavy, gameplay …), beaty jako bloky s časem a délkou. Beaty se přetahují v čase i mezi linkami, délka a délka aktu se mění tažením za okraj, dvojklik do linky přidá beat, Ctrl+kolečko přibližuje. Dole běží scény scénáře podle stopáže. **Akty**: sloupec pro každý akt, kartičky beatů v pořadí příběhu, přetahování mezi akty, filtr linky. Šablony struktury (tři akty, Save the Cat, Hrdinova cesta, videohra), inspektor (text, linka, čas, barva, obrázek, diskuse), propojení se scénou a „Vytvořit scénu ve scénáři“, Ctrl+Z, „Scénář vedle“. Staré projekty s volnou plochou se převedou automaticky |
| ScriptNotes | Označte text a stiskněte Ctrl+Shift+M (nebo pravé tlačítko → Přidat ScriptNote). Zvýraznění textu a praporky na okraji stránky, panel se všemi poznámkami (filtr podle štítku, verze, hledání, vyřešené), editace štítků (název, barva). Poznámky drží u svého řádku i po úpravách textu a v dalších verzích |
| Project Bible | Pohled „Bible“ se záložkami Postavy / Lokace / Rekvizity: hledání (jméno, popis, kategorie, alias), filtr kategorií, úprava (jméno, kategorie, popis, jména ve scénáři) se do projektu zapíše až tlačítkem **Uložit** (nebo Enter / Ctrl+S, „Zrušit změny“ vrátí původní stav, při odchodu s neuloženými změnami se aplikace zeptá), galerie obrázků (zmenšené a uložené přímo v projektu; pořadí přetažením, na dotyku podržením; první obrázek = avatar, ikona postavy na obrázku ho nastaví jako avatar), seznam scén, kde se položka vyskytuje. Postavy z replik a lokace ze záhlaví, které v Bibli chybí, nabídne přidat jedním klikem |
| Rozpis scény | Tlačítko „Rozpis scény“ → panel pro scénu s kurzorem: přiřazené postavy, lokace a rekvizity, návrhy detekované ve scénáři, rychlé přidání (i nové položky), „Propojit vše detekované v celém scénáři“ |
| Natáčecí plán | Pohled „Natáčení“ (stripboard): vlevo banka nenaplánovaných scén (hledání), vpravo natáčecí dny (datum, poznámka, pořadí ▲▼). Scény se přetahují mezi bankou a dny i uvnitř dne (myš, na dotyku podržením, Esc zruší), případně pravým tlačítkem → Přesunout do dne. Pruhy v barvách podle INT/EXT a dne/noci, délka v osminách stránky (ručně upravitelná). Oddělovače Oběd, Přesun štábu, Poznámka, Konec natáčení. U každého dne souhrn: stránky, odhad stopáže (1 strana = 1 min), počet scén, lokace a účinkující. Sraz štábu (Call Time) a poznámky / počasí u každého dne |
| Export plánu do PDF | Tlačítko „Export PDF“ v pohledu Natáčení (nebo „PDF“ u dne): denní call sheety (každý den na samostatných stránkách – projekt, číslo dne, datum, sraz, poznámky / počasí, tabulka scén, oddělovače, souhrn dne, seznam účinkujících) nebo přehled celého plánu (Stripboard Overview, volitelně s nenaplánovanými scénami). A4 / US Letter, na výšku / na šířku, černobíle nebo s barvami pruhů. Vlastní stránkování: hlavička tabulky na každé stránce, zápatí „Strana X z Y“ a datum vytvoření. Tiskne se přes systémový dialog → „Uložit jako PDF“ |
| Rozpočet | Pohled „Rozpočet“: kategorie Above-the-line, Herci, Štáb, Lokace, Technika, Postprodukce. Dashboard s celkovým rozpočtem, počtem natáčecích dnů, průměrem na natáčecí den a sloupcovým grafem podle kategorií. Tabulka položek (popis, jednotka, množství, sazba) s živým přepočtem. Postavy a lokace s denní sazbou v Bibli se přidají samy: sazba × počet natáčecích dnů, ve kterých se objeví. Položky „× natáčecí dny“ (štáb, technika, catering) berou počet dnů z plánu. Měna CZK / EUR / USD. Export do CSV pro Excel (UTF-8, středník, desetinná čárka) a do PDF |
| Tým | Diskuse (komentáře se jménem a časem) u beatů i poznámek, „Export pro tým“ do Markdownu. Vše se ukládá do projektu `.json`, který si tým může sdílet, např. přes sdílenou složku |
| Kontextové menu | Pravé kliknutí na scénu v panelu nebo na kartičku (na iPadu podržení a puštění) → Přejít na scénu / **Smazat scénu**. Smazání jde vrátit přes Ctrl+Z |
| Revize | Tlačítko „Revize“ → Revizní režim. Nově psaný i upravený text se podbarví barvou aktuální revize a v pravém okraji dostane hvězdičku. Pořadí barev Bílá → Modrá → Žlutá → Zelená → Růžová → Zlatá → Lososová, „Zamknout a začít další“ uzamkne předchozí verzi |
| Script Lock | Tlačítko „Čísla scén“ zamkne číslování. Nové scény dostanou 5A, 5B … (před první scénou A1), čísla smazaných scén se znovu nepoužijí |
| Tisk / PDF | Volby: titulní strana, čísla scén na obou okrajích, revize (barevný pruh nebo celé barevné stránky, hlavička „Modrá revize · datum“, hvězdičky), jen stránky změněné v aktuální revizi, ScriptNotes skrýt / přiložit přehled pro režiséra a dramaturga / jen přehled |
| Cloud | Přihlášení účtem Google, projekty v cloudu (Firebase Firestore), spolupráce v reálném čase (Yjs CRDT): avatary přítomných v horní liště, barevné kurzory a výběry se jmenovkou, sdílení odkazem s právem „Pouze číst“ nebo „Upravovat“, offline fronta změn. Bez přihlášení vše funguje lokálně |
| Statistiky | Živě ve stavové liště: strany, scény, slova a stopáž (1 strana = 1 minuta). Dialog s přehledem postav: repliky, slova, scény |
| Soubory | Vlastní projekt `.json` (zachová synopse a barvy), import a export `.fountain`, automatická záloha rozepsané práce |
| PDF | Systémový tisk („Uložit jako PDF“) s titulní stranou (název, autor, předloha, kontakt, datum), stejné stránkování jako v editoru |

## Požadavky

* [Node.js](https://nodejs.org/) 20 nebo novější
* [Rust](https://rustup.rs/) (stable)
* Windows: WebView2 (ve Windows 10 a 11 je předinstalovaný) a „Desktop development with C++“ z Visual Studio Build Tools
* macOS / iPadOS: Xcode

Podrobnosti najdete na https://v2.tauri.app/start/prerequisites/

## Spuštění

```bash
npm install
```

```bash
npm run tauri dev
```

Samotné UI se dá zkoušet i v prohlížeči přes `npm run dev` (http://localhost:1420). Soubory se pak otevírají
přes výběr souboru a ukládají jako stažení.

Instalační balíček vytvoříte takto:

```bash
npm run tauri build
```

### Ikony

Ikony pro Windows jsou v `src-tauri/icons`. Pro macOS a iOS vygenerujte celou sadu (včetně `.icns`) ze
souboru `app-icon.png`:

```bash
npm run icons
```

Poté do `bundle.icon` v `src-tauri/tauri.conf.json` doplňte `"icons/icon.icns"`.

### iPadOS

```bash
npm run tauri ios init
```

```bash
npm run tauri ios dev
```

Kód je na to připravený: vstupní bod `#[cfg_attr(mobile, tauri::mobile_entry_point)]`, soubory jen přes
pluginy `dialog` a `fs`, ovládání zkratkami přes `keydown` / `beforeinput` (funguje i s fyzickou klávesnicí
k iPadu), žádné hover efekty a dotykové cíle o velikosti nejméně 40 px.

## Cloud a spolupráce (Firebase + Google)

Cloud je volitelný. Bez konfigurace AIDraft běží offline. Nastavení (jednorázově, asi 15 minut):

1. Na https://console.firebase.google.com založte projekt.
2. **Authentication → Sign-in method → Google**: zapněte. Pro účty e-mailem a heslem (D-183) tamtéž
   **Email/Password**: zapněte jen první přepínač („Email/Password“), druhý („Email link (passwordless sign-in)“)
   nechte vypnutý. Volitelně v **Authentication → Templates** nastavte jazyk šablon e-mailů na češtinu (ověření
   e-mailu a obnova hesla; aplikace jazyk posílá sama). Tarif Spark pošle denně nejvýš 1 000 ověřovacích a
   150 e-mailů pro obnovu hesla. V **Authentication → Settings** nechte **User account linking** na „Link
   accounts that use the same email“ (výchozí; „Připojit Google Disk“ na tom stojí) a zapněte **Email
   enumeration protection** (přihlášení a obnova hesla pak neprozradí, zda e-mail má účet).
3. **Firestore Database → Create database** (produkční režim), pak v záložce **Rules** vložte obsah
   souboru [`firestore.rules`](firestore.rules) a publikujte. **Po každé změně `firestore.rules` v repozitáři
   je publikujte znovu** (naposledy D-183: přístup jen s ověřeným e-mailem, lidé projektu v kolekci `teams`; bez nových
   pravidel sdílení odkazem funguje jako dřív, jen přidat lidi nejde – aplikace to oznámí). Z příkazové řádky:
   `npx firebase deploy --only firestore:rules --project <id-projektu>`.
4. **Project settings → Your apps → Web app (</>)**: zaregistrujte webovou aplikaci a zkopírujte hodnoty
   `apiKey`, `authDomain`, `projectId`, `appId`.
5. Na https://console.cloud.google.com (stejný projekt) → **APIs & Services → Credentials → Create
   credentials → OAuth client ID → Desktop app**. Zkopírujte Client ID a Client secret.
6. Ve Firebase **Authentication → Sign-in method → Google → Safelist client IDs from external projects**
   přidejte Client ID z kroku 5.
7. V Google Cloud **APIs & Services → Library** vyhledejte **Google Drive API** a klikněte na **Enable**.
   Doporučeno: v **Google Auth Platform → Data access → Add or remove scopes** přidejte
   `https://www.googleapis.com/auth/drive.file` (necitlivý rozsah, ověření aplikace Googlem není potřeba).
8. Zkopírujte `.env.example` na `.env.local` a vyplňte hodnoty. Pak aplikaci znovu spusťte (`npm run tauri dev`).
9. **Stránka pro odkazy z e-mailů** (D-183, volitelné, ale doporučené): `npm run build:auth` a
   `npx firebase deploy --only hosting --project <id-projektu>` nasadí jen stránku `auth.html` (Firebase Hosting,
   tarif Spark) na `https://<id-projektu>.web.app/auth.html`. Teprve potom v **Authentication → Templates** u šablon
   „Email address verification“ a „Password reset“ klikněte na tužku → **Customize action URL** a vložte
   `https://<id-projektu>.web.app/auth.html` (jedna adresa platí pro obě šablony). Domény `<id-projektu>.web.app` a
   `<id-projektu>.firebaseapp.com` jsou v **Authentication → Settings → Authorized domains** samy. Ověření: vytvořte
   účet na testovací adresu; odkaz z e-mailu otevře stránku „Ověřit e-mail“, po zadání hesla účtu ukáže „E-mail je
   ověřený“ a tlačítko „Otevřít EZDraft“; druhé kliknutí na stejný odkaz ukáže „E-mail se nepodařilo ověřit“. Dokud stránka není nasazená a adresa akce změněná, vedou
   odkazy na výchozí stránku Firebase – ověření i obnova hesla fungují, jen bez vzhledu EZDraftu.

Jak to funguje:

* **Přihlášení**: v desktopové aplikaci se otevře systémový prohlížeč (Google nepovoluje přihlášení uvnitř
  vestavěného WebView). Návrat proběhne přes lokální adresu `127.0.0.1` (OAuth 2.0 + PKCE). Při prvním spuštění se
  ukáže uvítací obrazovka s volbou „Přihlásit se přes Google“ nebo „Pracovat offline“.
* **Ukládání = Google Disk uživatele**: projekty se ukládají jako soubory `Název.aidraft.json` do složky
  **AIDraft** na Disku přihlášeného uživatele, automaticky pár sekund po každé změně (Ctrl+S uloží hned).
  Aplikace má rozsah `drive.file`: vidí jen soubory, které sama vytvořila. Účet → „Moje projekty…“ je otevírá.
  Ve Firebase se projekty neukládají. Lokálně otevřený soubor zůstává lokální; na Disk ho dostanete přes účet →
  „Uložit tento projekt na Google Disk“.
* **Sdílení**: účet → „Sdílet s kolegy…“ vytvoří **dočasnou živou kopii** ve Firestore a odkaz
  `aidraft://project/…` s právem pro držitele odkazu (vypnuto / pouze číst / upravovat). Kolega odkaz otevře přes
  účet → „Otevřít sdílený odkaz…“. Aplikace vlastníka průběžně ukládá výsledek (i úpravy kolegů) na jeho Disk.
  **„Ukončit sdílení“** uloží finální stav na Disk a živou kopii z Firebase smaže. Kolega si může uložit
  vlastní kopii na svůj Disk.
* **Účet e-mailem a heslem** (D-183): „Přihlásit se“ nabídne Google i e-mail a heslo (vytvoření účtu, zapomenuté
  heslo, měřič síly hesla počítaný jen v zařízení; heslo aspoň 8 znaků). Účet začne fungovat až po kliknutí na
  odkaz v ověřovacím e-mailu; vytvoření účtu neprozradí, zda adresa už účet má. Google Disk se k takovému účtu připojí přes účet →
  „Připojit Google Disk…“ (stejný účet, stejný rozsah `drive.file`).
* **Lidé a role**: ve „Sdílet s kolegy…“ vlastník (a Správce) přidá lidi podle e-mailu s rolí Správce / Editor /
  Čtenář, nejvýš 50 na projekt, nebo převezme lidi z jiného svého projektu. Správce smí vše co editor a navíc lidi a odkaz.
  Seznam lidí čtou jen vlastník a lidé v něm (ne držitelé odkazu).
  Sdílené projekty najdou lidé na startovní obrazovce v oddílu „Sdíleno se mnou“.
* **Emulátory pro vývoj**: `npm run emulators` (potřebuje Javu) a v druhém terminálu
  `VITE_FIREBASE_EMULATOR=1 npm run dev` – aplikace pak mluví jen s lokálními emulátory (demo projekt, žádné
  klíče); odkazy pro ověření e-mailu vypisuje emulátor do terminálu. V buildu se emulátory nikdy nezapnou.
* **Synchronizace**: dokument je Yjs CRDT. Dva lidé mohou psát i do stejného řádku a změny se sloučí po znacích.
  Nástěnka, poznámky a revize se slučují po jednotlivých položkách. Offline úpravy se odešlou po připojení.
* Obnovovací (refresh) token Google je uložený v úložišti aplikace na tomto počítači; odhlášení ho smaže.
  Přístup lze kdykoli odebrat na https://myaccount.google.com/permissions.
* **Vyzkoušení bez cloudu**: v prohlížeči (`npm run dev`) otevřete `http://localhost:1420/?collab=test&host`
  a v druhé kartě `http://localhost:1420/?collab=test`. Obě karty pak spolupracují v reálném čase
  (stejný synchronizační engine, jen přes BroadcastChannel místo Firestore).

Omezení: přihlášení na iPadOS zatím chybí (potřebuje iOS OAuth klienta a vlastní URL schéma). Odkaz
`aidraft://` se zatím vkládá ručně (bez registrace deep linku v systému).

## Offline-first architektura

* **Lokálně vždy hned**: editor pracuje v paměti a ukládá se automaticky (1,5 s po změně) do svého umístění.
  Lokální soubor se zapisuje přímo, projekt na Google Disku nejdřív do lokální databáze. UI nikdy nečeká na síť.
* **Lokální databáze** (IndexedDB přes Dexie, `src/local/db.ts`): tabulka `docs` (místní kopie sdílených
  dokumentů `y:<pid>`, mezipaměť projektů z Disku, poslední synchronizovaná verze `base:*`) a tabulka
  **`sync_queue`** (outbox): změny pro server s časovým razítkem.
* **Background Sync Engine** (`src/local/syncqueue.ts`): sleduje připojení (online/offline + odpovědi serverů),
  po připojení odešle frontu chronologicky po cílech v transakčních dávkách (Firestore `writeBatch`
  s deterministickými ID, takže opakování nic nezdvojí), po potvrzení položky smaže a chyby opakuje s rostoucím
  odstupem (2 s → 60 s).
* **Sdílené projekty** (`src/cloud/session.ts`): Yjs dokument má místní kopii, takže se otevře okamžitě i offline.
  Každá změna jde do outboxu. Při připojení se dorovná ze serveru (CRDT) a ze stavových vektorů se dopočítá,
  co server ještě nemá. Nic se neztratí ani při ztrátě položky fronty.
* **Konflikty a verze**: každý projekt má `rev { updatedAt, version }`. Text se slučuje přes CRDT po znacích
  (souběžné úpravy stejného bloku se sloučí, nepřepíšou). Když soubor na disku nebo na Google Disku mezitím
  změnilo jiné zařízení, proběhne 3cestné sloučení (`src/local/merge.ts`) se společným předkem z `base:*`.
  Verzi, kterou nejde sloučit automaticky, aplikace uloží jako samostatný „konfliktní“ projekt.

## Struktura

```
src/
  main.ts          propojení aplikace, příkazy, dialogy, automatická záloha
  editor.ts        editor scénáře (contenteditable, Enter/Tab/Backspace, undo, vkládání, našeptávač)
  autocomplete.ts  návrhy lokací, denních dob, postav a přechodů a jejich popup
  paginate.ts      odhad řádků a stránkování (sdílí editor i tisk)
  scenes.ts        scény, přesouvání, statistiky postav
  sidebar.ts       panel scén s filtry
  board.ts         nástěnka s kartičkami
  sortable.ts      drag & drop přes Pointer Events (myš, pero, dotyk)
  fountain.ts      import a export formátu Fountain
  fileio.ts        Tauri FS + dialogy (s náhradou pro prohlížeč)
  print.ts         tiskové stránky, titulní strana, revize, přehled poznámek pro PDF
  revisions.ts     revizní režim (barevné revize, značky změn, hvězdičky)
  scriptnotes.ts   ScriptNotes (zvýraznění, bubliny na okraji, panel, štítky)
  beatboard.ts     Beat Board (časová osa s linkami, sloupce aktů, inspektor)
  story.ts         struktura příběhu – logika (akty na ose, přesuny, šablony, scény na ose)
  bible.ts         Project Bible – logika (detekce postav a lokací, propojení se scénami)
  bibleview.ts     pohled Bible (záložky, hledání, detail, galerie)
  breakdown.ts     panel Rozpis scény
  images.ts        výběr obrázků (Tauri dialog + fs) a zmenšení
  schedule.ts      natáčecí plán – logika (osminy stránek, barvy pruhů, přesuny, souhrny dnů)
  stripboard.ts    pohled Natáčení (banka scén, natáčecí dny, oddělovače)
  multisort.ts     drag & drop mezi více seznamy (Pointer Events)
  schedulereport.ts  PDF export natáčecího plánu (call sheety, přehled, stránkování, dialog)
  budget.ts        rozpočet – výpočty (sazby z Bible × natáčecí dny, souhrny, CSV)
  budgetview.ts    pohled Rozpočet (dashboard, graf, tabulky, export)
  printpages.ts    obecné stránkování tiskových reportů (hlavička tabulky na každé stránce, „Strana X z Y“)
  cloud/           Google přihlášení, Firestore, Yjs synchronizace, přítomnost a kurzory
src-tauri/         Rust část (Tauri v2, pluginy fs, dialog, opener, http, oauth; oprávnění v capabilities/)
firestore.rules    bezpečnostní pravidla pro Firestore
```

## Formát projektu (.json)

```json
{
  "format": "aidraft",
  "version": 1,
  "meta": { "title": "", "credit": "Scénář", "author": "", "source": "", "draftDate": "", "contact": "" },
  "pageSize": "a4",
  "plotLines": [{ "id": "a", "name": "A-linka", "color": "#e5484d" }],
  "blocks": [{ "id": "…", "type": "scene", "text": "INT. KAVÁRNA - DEN", "synopsis": "…", "color": "a" }]
}
```

`type` je jeden z `scene | action | character | parenthetical | dialogue | transition`.
Do Fountainu se ukládá i synopse scény (řádek `= …`). Barvy dějových linek, Beat Board a ScriptNotes zachovává jen `.json`
(klíče `beatBoard`, `noteTags`, `notes`, `bible`).
`bible` = `{ entities: [{ id, kind: "character" | "location" | "prop", name, description, category, aliases, images, updatedAt }], links: [{ id, sceneId, entityId, note }] }`
(`links` je tabulka SceneEntityLink mezi scénou a položkou Bible).
`schedule` = `{ days: [{ id, date, title, items: StripItem[] }] }`, StripItem = `{ id, sceneId? , isBanner?, bannerKind?: "lunch" | "move" | "end" | "note", label?, pageCountEighths?, rank? }`
(`pageCountEighths` = ruční délka v osminách, jinak se počítá ze scénáře; `rank` = pořadí pro synchronizaci).
`budget` = `{ currency: "CZK" | "EUR" | "USD", items: BudgetItem[] }`, BudgetItem = `{ id, category: "atl" | "cast" | "crew" | "locations" | "equipment" | "post", description, unit: "flat" | "day" | "week" | "hour" | "piece", quantity, rate, perShootDay?, note }`.
Postavy a lokace v Bibli mohou mít `dayRate` (denní sazba), z ní se počítají automatické řádky rozpočtu.
Záhlaví `GAMEPLAY.` a `CINEMATIC.` se do Fountainu zapisují s tečkou na začátku (`.GAMEPLAY. LES - DEN`),
aby je jako scény rozpoznaly i jiné programy.

## Licence

MIT
