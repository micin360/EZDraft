# Vydání verze a automatické aktualizace (D-184)

Návod pro vlastníka. Aplikace si nové verze stahuje z **veřejného** repozitáře, ve kterém jsou jen instalátory (kód zůstává tam, kde je). Každá aktualizace musí být podepsaná tvým soukromým klíčem; aplikace bez platného podpisu nic nenainstaluje.

Dokud v `src-tauri/tauri.conf.json` chybí veřejný klíč a adresa vydání, jsou aktualizace v aplikaci **vypnuté**. Aplikace se staví a běží jako dřív a „Zkontrolovat aktualizace“ jen odkáže na stránku s verzemi. Kdo má build bez klíče, nainstaluje si první verzi s klíčem ručně; potom už se aktualizuje sám.

## 1. Podpisový klíč (jednou, na tvém počítači)

V kořeni repozitáře (po `npm ci`):

```powershell
npm run tauri signer generate -- -w "$env:USERPROFILE\.tauri\ezdraft.key"
```

- Zadej **neprázdné** heslo. Vzniknou dva soubory: `ezdraft.key` (soukromý) a `ezdraft.key.pub` (veřejný).
- `ezdraft.key` a heslo ulož **mimo repozitář**: do správce hesel a zálohu offline (např. šifrovaný USB disk). Nikomu je neposílej, nedávej je do chatu, do issues ani na Google Disk projektu. Soubory `*.key` repozitář ignoruje.
- **Ztráta klíče** znamená, že už nainstalované aplikace žádnou další aktualizaci nepřijmou. Pak je potřeba vydat verzi s novým klíčem a všichni ji musí nainstalovat ručně. Únik klíče je stejně vážný: vygeneruj nový a postupuj stejně.
- Účet GitHub měj chráněný dvoufázovým ověřením (nejlépe hardwarovým klíčem). Kdo ovládne účet nebo repozitář s instalátory, může uživatelům nabídnout starší verzi. Podvrženou verzi bez tvého klíče ale nenabídne.

## 2. Veřejný repozitář s instalátory (jednou)

Na GitHubu založ veřejný repozitář `micin360/EZDraft-releases`, v něm jen README („Instalátory EZDraftu“), žádný kód. V nastavení repozitáře zapni neměnná vydání (Releases › „immutable releases“) a ochranu tagů `v*`, právo zápisu nedávej nikomu dalšímu.

## 3. Veřejný klíč a adresa do aplikace (jednou)

V `src-tauri/tauri.conf.json` vyplň oddíl `plugins.updater`:

```json
"updater": {
  "pubkey": "<celý obsah souboru ezdraft.key.pub>",
  "endpoints": ["https://github.com/micin360/EZDraft-releases/releases/latest/download/latest.json"],
  "windows": { "installMode": "passive" }
}
```

Veřejný klíč je veřejný a do repozitáře patří. Stačí ho poslat koordinátorovi a vloží ho on. Adresa musí začínat `https://`. Testy hlídají, že adresa je platná a že je vložený veřejný (ne soukromý) klíč. Neplatná adresa by aplikaci nedovolila spustit. Když na Stránce s verzemi (`UPDATE_URL` v `src/notices.ts`) mají uživatelé najít i nový repozitář, změň ji na `https://github.com/micin360/EZDraft-releases/releases` a stejnou adresu dej do `opener:allow-open-url` v `src-tauri/capabilities/default.json` (test hlídá, že jsou stejné).

## 4. Adresa podpory pro „Odeslat e-mailem“ (jednou)

Záznam chyb se odesílá jen tehdy, když ho uživatel sám pošle ze svého poštovního programu. Dokud není adresa podpory, příjemce zůstává prázdný a uživatel ho doplní sám. Adresu (samostatnou adresu podpory, ne soukromou) vlož do `SUPPORT_EMAIL` v `src/crashlog.ts`. Bude veřejně vidět v aplikaci.

## 5. Vydání verze (pokaždé)

1. **Verze:** `node scripts/release-version.mjs 0.2.0` nastaví číslo verze ve všech souborech (package.json, package-lock.json, Cargo.toml, Cargo.lock, tauri.conf.json).
2. **Novinky:** na začátek seznamu v `src/releasenotes.ts` přidej záznam verze (datum a 2–5 vět pro scenáristy). Uživatelům se ukáže v okně „Co je nového“. Bez něj testy neprojdou.
3. Přes PR do `main` jako každou jinou změnu (testy na GitHubu).
4. **Sestavení** na Windows z aktuálního `main` (bez klíče):

   ```powershell
   npm ci
   npm run tauri build
   ```

   Instalátor je v `src-tauri\target\release\bundle\nsis\` (soubor `…_x64-setup.exe`).
5. **Podpis** v **novém, čistém okně PowerShellu** v kořeni repozitáře. Klíč vidí jen nástroj Tauri, žádný jiný balíček z `npm` (ty už běžely při sestavení):

   ```powershell
   $heslo = Read-Host "Heslo ke klíči" -AsSecureString
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($heslo))
   .\node_modules\.bin\tauri.cmd signer sign -f "$env:USERPROFILE\.tauri\ezdraft.key" (Get-ChildItem src-tauri\target\release\bundle\nsis\*_x64-setup.exe).FullName
   Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   node scripts/release-manifest.mjs
   ```

   Vznikne `…_x64-setup.exe.sig`. `release-manifest.mjs` (Node 24 jako na GitHubu) zkontroluje verzi, veřejný klíč, novinky a to, že podpis patří ke klíči v aplikaci, a vytvoří `latest.json`.
6. **Zveřejnění:** v `micin360/EZDraft-releases` → Releases → „Draft a new release“, tag `v0.2.0`, název „EZDraft 0.2.0“, do popisu novinky. Nahraj tři soubory, které skript vypsal (`…_x64-setup.exe`, `…_x64-setup.exe.sig`, `latest.json`), a vydání publikuj (ne jako pre-release, jinak ho adresa `latest` nenajde).
7. Hotovo. Spuštěné aplikace verzi najdou nejpozději do dne (nebo hned přes Soubor › Nápověda › Zkontrolovat aktualizace). Stáhnou ji na pozadí a nainstalují při zavření nebo po „Restartovat a nainstalovat“.

## Jak to funguje (pro kontrolu)

- Kontrola: 10 s po startu a potom nejvýš jednou za 24 h, když je zapnutá volba Nastavení › Aktualizace a novinky. Ručně kdykoli přes příkaz „Zkontrolovat aktualizace“ (paleta Ctrl+K).
- Stažení probíhá na pozadí. Podpis se ověří veřejným klíčem v aplikaci (minisign). Bez platného podpisu se nic nenainstaluje.
- Instalace: při zavření aplikace (instalátor se ukáže jen s průběhem, aplikaci znovu nespustí), nebo tlačítkem „Restartovat a nainstalovat“. Všechna okna se nejdřív zavřou, každé uloží rozepsanou práci jako při běžném zavření, a po instalaci se aplikace sama spustí.
- Windows SmartScreen může u nepodepsaného instalátoru (bez certifikátu Authenticode) varovat při první ruční instalaci. Podpis aktualizací tohle neřeší.
