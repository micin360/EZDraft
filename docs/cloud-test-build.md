# Zkušební build s cloudem (Firebase, Google) pro ruční testy (#482)

Návod, jak na GitHubu sestavit zkušební build pro Windows s cloudem, co musí být nastavené ve Firebase a Google Cloud a jak na jednom počítači provozovat dva přihlášené uživatele. Základ zkušebního buildu (oddělený profil, stažení, spuštění, úklid) je v [desktop-build.md](desktop-build.md); obecné nastavení cloudu v [README](../README.md) („Cloud a spolupráce“).

V textu `<id>` = Project ID projektu Firebase (Project settings → General). Do issues, PR a commitů nepiš skutečné hodnoty ani e-maily – repozitář je veřejný.

## 1. Proměnné prostředí

Aplikace čte konfiguraci při sestavení (Vite, `import.meta.env`) v `src/cloud/config.ts`; typy v `src/vite-env.d.ts`, šablona `.env.example`. Bez `VITE_FIREBASE_API_KEY` a `VITE_FIREBASE_PROJECT_ID` běží aplikace bez cloudu.

| Proměnná | Kde se čte | Odkud | Tajná? |
|---|---|---|---|
| `VITE_FIREBASE_API_KEY` | `src/cloud/config.ts` → Firebase Auth a Firestore (desktop, web, `auth.html`) | Firebase → Project settings → General → Your apps → Web app → config `apiKey` | ne – identifikátor projektu, je v každém buildu a na webu; přístup hlídají pravidla Firestore a nastavení Auth |
| `VITE_FIREBASE_AUTH_DOMAIN` | `config.ts`; CSP webu (`vite.config.ts` → `webcsp.ts`) | tamtéž `authDomain` (prázdné = `<id>.firebaseapp.com`) | ne |
| `VITE_FIREBASE_PROJECT_ID` | `config.ts` | tamtéž `projectId` | ne |
| `VITE_FIREBASE_APP_ID` | `config.ts` | tamtéž `appId` | ne |
| `VITE_GOOGLE_DESKTOP_CLIENT_ID` | `config.ts` → `src/cloud/auth.ts` (přihlášení Googlem a „Připojit Google Disk“ v desktopové aplikaci, OAuth 2.0 + PKCE, návrat na `http://127.0.0.1:<port>`) | Google Cloud → Google Auth Platform → Clients → klient typu **Desktop app** → Client ID | ne – veřejný identifikátor |
| `VITE_GOOGLE_DESKTOP_CLIENT_SECRET` | `config.ts` → `auth.ts` (výměna kódu za token) | tamtéž, Client secret (Google ho ukáže jen při vytvoření – hned ho ulož) | **formálně tajný údaj**; Google ho u desktopových klientů nepovažuje za důvěrný (je v každé sestavené aplikaci), proto v buildu je |
| `VITE_FIREBASE_EMULATOR` | `src/cloud/emulator.ts` | jen `npm run dev` s emulátory; v buildu se nikdy nezapne | – |

Web přihlašuje Googlem přes Firebase (`signInWithPopup`, webový OAuth klient, který si Firebase vytvoří sám) a desktopového klienta nepotřebuje. `auth.html` (`vite.auth.config.ts`) bere jen `VITE_FIREBASE_*`.

## 2. Build na GitHubu (`desktop.yml`, vstup `cloud`)

Ruční běh `desktop.yml` má vstupy:

- `cloud=true` – hodnoty se vezmou z **proměnných repozitáře** `vars.VITE_FIREBASE_*` a `vars.VITE_GOOGLE_DESKTOP_CLIENT_ID` a z **tajného údaje** `secrets.VITE_GOOGLE_DESKTOP_CLIENT_SECRET` (jen v kroku Build). V repozitáři nic není. Push do `desktop/**` cloud nikdy nemá.
- `profile=test2` – druhý zkušební profil (`org.aidraft.app.test2`, „AIDraft Test 2“, `aidraft-test2://`) pro druhého uživatele na stejném PC (oddíl 4). Výchozí `test` = `org.aidraft.app.test`.
- `profile=release` – běžná verze aplikace, vždy bez cloudu (s `cloud=true` běh hned skončí chybou), viz `desktop-build.md`.

S `cloud=true` artefakt navíc obsahuje `web\` (webová aplikace se stejným projektem Firebase, bez desktopového klienta) a `auth\` (stránka pro odkazy z e-mailů k nasazení na Firebase Hosting). Krok „Check the cloud configuration“ jen hlásí, co chybí (hodnoty nevypisuje): bez Firebase běh skončí chybou, klient pro desktop jen napůl také, bez klienta vůbec jen varuje.

Nastavení hodnot (jednou, s právem správce repozitáře):

```powershell
gh variable set VITE_FIREBASE_API_KEY --repo micin360/EZDraft --body "<apiKey>"
gh variable set VITE_FIREBASE_AUTH_DOMAIN --repo micin360/EZDraft --body "<id>.firebaseapp.com"
gh variable set VITE_FIREBASE_PROJECT_ID --repo micin360/EZDraft --body "<id>"
gh variable set VITE_FIREBASE_APP_ID --repo micin360/EZDraft --body "<appId>"
gh variable set VITE_GOOGLE_DESKTOP_CLIENT_ID --repo micin360/EZDraft --body "<client id>"
gh secret set VITE_GOOGLE_DESKTOP_CLIENT_SECRET --repo micin360/EZDraft   # hodnotu zadej interaktivně, ne v příkazu
```

Sestavení (workflow z `main`, kód z `ref`):

```powershell
gh workflow run desktop.yml --ref main -f ref=main -f cloud=true
gh workflow run desktop.yml --ref main -f ref=main -f cloud=true -f profile=test2
```

Artefakty: `ezdraft-windows-<commit>-cloud` a `ezdraft-windows-<commit>-cloud-test2` (7 dní). Čekání a stažení jako v [desktop-build.md](desktop-build.md).

**Pozor:** artefakty veřejného repozitáře si může stáhnout každý přihlášený uživatel GitHubu. Build s cloudem tedy zveřejní konfiguraci Firebase (veřejná i tak) a secret desktopového klienta (Google ho za důvěrný nepovažuje; je i v každé vydané aplikaci). Zneužít jde nejvýš na kvóty – proto testovací projekt na tarifu Spark bez fakturace (nic nemůže přejít na placený tarif). **Cesta bez tajného údaje:** `VITE_GOOGLE_DESKTOP_CLIENT_*` nenastavovat. Desktop pak má jen účty e-mailem (sdílení, pozvánky, chat ve Firestore jdou ověřit); Google přihlášení a Disk se ověří ve webové verzi (`web\`), která desktopového klienta nepotřebuje. Na desktopu pak nejdou #91, #120 a desktopové části #186, #210, #237 a oddílu „Google Disk“ v #482.

## 3. Firebase a Google Cloud

**Rozhodnutí vlastníka:** samostatný testovací projekt Firebase (doporučeno), nebo stávající projekt. Nová pravidla Firestore (D-183, D-191) ukončí dosavadní sdílení s lidmi ve starších verzích aplikace (#456) a platí pro všechny, kdo projekt používají. Testovací projekt nic stávajícího neohrozí; ověří ale nastavení testovacího projektu, ne produkčního (u #186 pak stačí v produkčním projektu zkontrolovat v konzoli, že oba klienti jsou ve stejném projektu).

V pořadí (konzole: https://console.firebase.google.com, https://console.cloud.google.com):

1. **Projekt:** Add project → název např. „ezdraft-test“, Analytics vypnout. Tarif **Spark, fakturaci nepřipojovat** (bez fakturace nic nemůže přejít na placený tarif).
2. **Firestore Database → Create database → Production mode**, umístění např. `eur3`. ⚠ **Umístění nejde změnit.**
3. **Authentication → Get started → Sign-in method:** Google zapnout (support e-mail = účet správce, je to nastavení, ne testovací data); Email/Password zapnout **jen první přepínač**, „Email link“ vypnutý.
4. **Authentication → Settings:** User account linking = „Link accounts that use the same email“ (výchozí); **Email enumeration protection** zapnout; **Authorized domains**: `localhost` (výchozí, pro webovou verzi z oddílu 4), `<id>.firebaseapp.com`, `<id>.web.app`.
5. **Project settings → General → Your apps → Web app (</>)**, bez Hostingu → hodnoty `apiKey`, `authDomain`, `projectId`, `appId` → `gh variable set` (oddíl 2).
6. **Google Cloud (stejný projekt) → APIs & Services → Library → Google Drive API → Enable.**
7. **Google Auth Platform:** Branding (název „EZDraft Test“, support e-mail), Audience = External. Stav **Testing** = přihlásit se smí jen účty v seznamu **Test users** (přidej oba zkušební účty Google) a obnovovací token vyprší po 7 dnech (pak se znovu přihlásit). Rozsah `drive.file` je necitlivý – případný přechod na „In production“ nepotřebuje ověření Googlem. **Data access → Add or remove scopes:** `https://www.googleapis.com/auth/drive.file`.
8. **Clients → Create client → Desktop app** („EZDraft Test desktop“) → Client ID do `gh variable set`, secret hned do `gh secret set` (později už vidět není). Přesměrování se nenastavuje: desktopový klient bere libovolný port na `127.0.0.1`.
9. **Firebase → Authentication → Sign-in method → Google → Safelist client IDs from external projects:** přidej Client ID z kroku 8 (ve stejném projektu neškodí, v jiném je nutné).
10. **Pravidla Firestore** z aktuálního `main` (kořen repozitáře, `firebase.json`; potřebuje jen Node, ne `npm ci`):
    ```powershell
    npx --yes firebase-tools@15.38.1 login
    npx --yes firebase-tools@15.38.1 deploy --only firestore:rules --project <id>
    ```
    Musí skončit „Deploy complete!“. Pravidla obsahují `projects` (+ `updates`, `state`, `presence`), `teams`, `invites` a `notifyState` (chat a oznámení, D-182). ⚠ V existujícím projektu nahradí pravidla pro všechny; vrátit jde v konzoli (Firestore → Rules → historie). Po každé změně `firestore.rules` v `main` nasadit znovu.
11. **Indexy:** nic. Aplikace dělá jen dotazy na jedno pole (`==`, `array-contains`: `owner`, `visitors`, `joined`, `to`, `v`, `y`), na které Firestore indexy zakládá sám; v repozitáři proto není `firestore.indexes.json`. Výjimky indexů těchto polí nevypínat. Stabilní pořadí kolekcí (D-192) je ve sdíleném dokumentu Yjs, indexy nepotřebuje.
12. **Stránka pro odkazy z e-mailů** (`auth.html`, D-183): složku `auth` z artefaktu s cloudem zkopíruj do kořene repozitáře jako `dist-auth` (je v `.gitignore`) a nasaď jen hosting:
    ```powershell
    Copy-Item -Recurse "$env:USERPROFILE\Downloads\ezdraft-test-<běh>\ezdraft-windows-<commit>-cloud\auth" .\dist-auth
    npx --yes firebase-tools@15.38.1 deploy --only hosting --project <id>
    ```
    `https://<id>.web.app/auth.html` bez kódu ukáže „Odkaz nefunguje“ = stránka běží. Hlavičky (CSP) posílá `firebase.json`.
13. **Až po kroku 12: Authentication → Templates** → „Email address verification“ → tužka → **Customize action URL** = `https://<id>.web.app/auth.html` (platí i pro „Password reset“); jazyk šablon čeština. ⚠ Změnit adresu dřív než nasadit stránku = nefunkční odkazy v e-mailech.
14. Proměnné do GitHubu (oddíl 2) a build `cloud=true` (oba profily).

Co je nevratné nebo riskantní: umístění Firestore (2); připojení fakturace (nedělat); nasazení pravidel do existujícího projektu (10, vratné historií, ale okamžitě platí pro všechny); mazání uživatelů a dat (nevratné, v testech jen zkušební účty a projekty); import uživatelů se stejným `localId` přepíše účet (oddíl 4). Ostatní kroky jdou vrátit v konzoli.

Kde je to popsané dřív: README „Cloud a spolupráce“ (kroky 1–9), #436 oddíl A (účty e-mailem, stránka, šablony), #456 (pravidla D-191 a dopad na staré sdílení), #467 krok 0 (pravidla pro oznámení), D-183, D-191, D-182, D-192 v `docs/decisions.md`.

## 4. Dva přihlášení uživatelé na jednom Windows

Jedna aplikace = jeden profil WebView2, jedno přihlášení a jedna instance (druhé spuštění jen otevře okno v běžící instanci). Proto:

| Uživatel | Doporučeno | Možnost navíc |
|---|---|---|
| A | `AIDraft-Test.exe` (profil `test`, build `cloud=true`) | – |
| B | `AIDraft-Test2.exe` (build `cloud=true`, `profile=test2`) – vlastní profil, data, klíčenka i instance; obě aplikace běží vedle sebe | webová verze ze složky `web\` v Edge (vlastní profil prohlížeče nebo okno InPrivate) |

Webová verze musí běžet na `http://localhost` (Firebase ji má mezi povolenými doménami; `127.0.0.1` ne, `file://` nejde):

```powershell
py -m http.server 1420 --bind 127.0.0.1 --directory "$env:USERPROFILE\Downloads\ezdraft-test-<běh>\ezdraft-windows-<commit>-cloud\web"
# v Edge: http://localhost:1420/
```

**„Druhé zařízení offline“:** odpojit síť jde jen pro celý počítač. Pro jednu stranu: webová verze → DevTools (F12) → Network → **Offline**; nebo zkušební aplikace spuštěná se vzdáleným laděním ([desktop-build.md](desktop-build.md), každý profil jiný port) → v Edge `edge://inspect` → Configure `localhost:<port>` → inspect → Network → Offline.

**„Jiné zařízení se starší verzí“** (např. #432): druhý profil sestavený z jiného commitu (`-f ref=<starší SHA> -f profile=test2`).

### Zkušební účty bez vlastníkova e-mailu

- **Účty Google:** Google účet vyrobit nejde jinak než registrací. Potřeba je aspoň jeden **zkušební účet Gmail** (zakládá vlastník, Google obvykle chce telefon); vlastníkův účet se jako zkušební data nepoužívá. V režimu Testing ho přidej do Test users (krok 7). Druhý účet Google je potřeba jen tam, kde oba lidé potřebují svůj Disk (#237); jinak stačí jeden Google a jeden e-mailový.
- **Účty e-mailem s ověřením (doporučeno):** adresy s plusem do schránky zkušebního Gmailu (`<zkusebni>+a@gmail.com`, `+b`, …) – Firebase je bere jako různé účty a e-maily (ověření, obnova hesla) přijdou do jedné schránky. To je jediná cesta, jak ověřit samotné e-mailové kroky #436 B1–B13.
- **Ověřené účty bez schránky:** `firebase auth:import` umí založit účet rovnou s `emailVerified: true` (bez e-mailu). Soubor s heslem jako HMAC-SHA256 se zvoleným klíčem (`--hash-algo=HMAC_SHA256 --hash-key=<base64 klíč>`); `localId` vždy nový (stejný přepíše existující účet). Adresy na `example.com` (nedoručitelné). Soubor ani klíč necommitovat a po importu smazat. *Neověřeno* – první přihlášení ukáže, zda hash sedí; když ne, použij adresy s plusem.
- **„Čekající“ pozvánka (#456):** libovolná neexistující adresa na `example.com`.
- **Konzole → Authentication → Users → Add user** vytvoří účet s heslem, ale neověřený (bez schránky ho ověřit nejde).

Limity tarifu Spark: 1 000 ověřovacích a 150 e-mailů pro obnovu hesla denně; čtení a zápisy Firestore 50 000 / 20 000 denně – na ruční testy stačí.

## 5. Co půjde ověřit na jednom notebooku

Sestava: `AIDraft Test` (A) + `AIDraft Test 2` (B) s cloudem, webová verze na `localhost`, offline přes DevTools.

| Issue | Na jednom notebooku | Poznámka |
|---|---|---|
| #91 Disk D-082 | ano | pomalá síť / výpadek přes DevTools; velký soubor nad 4 MB |
| #95 sdílení proti Firebase | částečně | vyčerpaná denní kvóta, úklid po 7 dnech, 24 h a `creating` po hodině jen se změnou času Windows nebo čekáním |
| #120 hlášky Disku | ano | „jiné zařízení“ = profil test2 se stejným účtem Google |
| #186 web a desktop klient | ano | web z artefaktu + desktop; s testovacím projektem ověří testovací projekt (produkční jen kontrolou v konzoli) |
| #210 verze na Disku | ano | web + desktop, stejný účet |
| #237 opuštění živé relace | ano | A desktop, B web nebo test2; dva účty Google, nebo B e-mailem s připojeným Diskem |
| #250 Zpět/Znovu ve spolupráci | ano | test + test2 |
| #436 účty e-mailem | ano, kromě B6 | B6 „Otevřít EZDraft“ otevírá `aidraft://open` = běžnou aplikaci, ne zkušební build (`aidraft-test://`); potřebuje běžný build s cloudem; e-mailové kroky potřebují schránku (adresy s plusem) |
| #456 pozvánky | ano | dva ověřené účty + `example.com` |
| #467 chat a oznámení | ano | oznámení Windows u obou profilů |
| #469 stabilní pořadí | ano | offline strana = web s DevTools Offline (nebo test2 přes `edge://inspect`) |
| #482 Sdílení a spolupráce | ano | „dvě zařízení / účty / okna“ = test + test2 nebo web; „jen pro čtení“ = role Čtenář nebo druhé okno |
| #482 Google Disk | ano, kromě #156 (část) | #156 „prohlížeč bez Web Locks steal“ potřebuje prohlížeč bez `steal` (všechny současné na Windows ho mají) |
| #482 Účty a přihlášení | ano | – |
| #482 Ostatní (#465 15) | ano | offline na obou stranách: web DevTools + `edge://inspect` |

Druhé zařízení ani jiný systém nejsou nutné (Android a iPadOS se teď neřeší). Dva profily sdílejí hodiny, síť a disk počítače – lokální soubory si mezi „zařízeními“ nepleť (každý profil svou složku).
