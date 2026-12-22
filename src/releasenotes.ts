/**
 * What's new in each version of the app (D-184, issue #362): shown once after an update („Co je nového“)
 * and any time from its command. Newest first; the first entry is the version of this build – a test keeps
 * it equal to package.json, src-tauri/Cargo.toml and src-tauri/tauri.conf.json, so no version is released
 * without its notes (docs/releasing.md). Plain Czech for writers, no technical names.
 */
export interface Release {
  /** `major.minor.patch` (optionally `-pre`). */
  version: string;
  /** YYYY-MM-DD. */
  date: string;
  items: readonly string[];
}

export const RELEASES: readonly Release[] = [
  {
    version: '0.1.0',
    date: '2026-12-22',
    items: [
      'Aplikace se sama aktualizuje: novou verzi stáhne na pozadí a nainstaluje při zavření, nebo hned tlačítkem „Restartovat a nainstalovat“. Vypnout to jde v Nastavení.',
      'Po aktualizaci se jednou ukáže toto okno s novinkami; kdykoli ho otevřete příkazem „Co je nového“ (Ctrl+K).',
      'Záznam chyb: když se v aplikaci něco pokazí, technický záznam zůstane jen v tomto zařízení. Odeslat ho můžete sami e-mailem (Soubor › Nápověda › Záznam chyb…) – před odesláním vidíte, co posíláte.',
    ],
  },
];

/** The version of this build. */
export const APP_VERSION = RELEASES[0].version;
