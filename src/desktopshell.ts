/**
 * The app itself (D-184, issue #362): updates (desktop), „Co je nového“ and the error log – started from
 * main.ts with one call, their commands in the palette (Ctrl+K), their items in Soubor › Nápověda and their
 * section in Nastavení. Nothing here changes a project (no Zpět / Znovu): only settings of this device.
 */
import { registerCommands } from './commands';
import type { MenuItem } from './contextmenu';
import { installCrashCapture } from './crashlog';
import { crashesAtStart, openCrashLog } from './crashlogview';
import { isTauri } from './fileio';
import { APP_VERSION } from './releasenotes';
import { getSetting, setSetting } from './settings';
import { registerSettingsSection, type SettingsSection } from './settingsview';
import { cancelRestart, checkNow, startUpdates } from './updaterview';
import { openWhatsNew, whatsNewAtStart } from './whatsnewview';

/** The page's errors from here on (called first, before anything else can fail). */
export function captureErrors(): void {
  try {
    installCrashCapture(window, localStorage, APP_VERSION);
  } catch {
    /* no storage: no log */
  }
}

/** A window stayed open (its close refused): „Restartovat a nainstalovat“ no longer restarts (D-184). */
export function closeRefused(): void {
  void cancelRestart();
}

/** The items of Soubor › Nápověda (the palette lists them once, under their command ids). */
export function shellMenu(): MenuItem[] {
  return [
    { label: 'Co je nového', action: () => void openWhatsNew() },
    ...(isTauri() ? [{ label: 'Zkontrolovat aktualizace', action: () => void checkNow() }] : []),
    { label: 'Záznam chyb…', action: () => void openCrashLog() },
  ];
}

function settingsSection(): SettingsSection {
  let auto: HTMLInputElement | null = null;
  let show: HTMLInputElement;
  return {
    build() {
      const sec = document.createElement('section');
      sec.className = 'set-sec';
      sec.setAttribute('aria-labelledby', 'set-h-app');
      const h = document.createElement('h3');
      h.id = 'set-h-app';
      h.textContent = 'Aktualizace a novinky';
      const box = (name: string, title: string, hint: string, key: 'updatesAuto' | 'whatsNew') => {
        const l = document.createElement('label');
        l.className = 'set-radio';
        const i = document.createElement('input');
        i.type = 'checkbox';
        i.name = name;
        i.addEventListener('change', () => setSetting(key, i.checked ? 'on' : 'off'));
        const span = document.createElement('span');
        const b = document.createElement('b');
        b.textContent = title;
        const small = document.createElement('small');
        small.textContent = hint;
        span.append(b, small);
        l.append(i, span);
        return { l, i };
      };
      sec.append(h);
      if (isTauri()) {
        const a = box('updatesAuto', 'Automaticky hledat a stahovat aktualizace', 'Jednou denně se aplikace podívá na novou verzi a stáhne ji na pozadí; nainstaluje se při zavření aplikace. Kontrola se spojí se serverem GitHub.', 'updatesAuto');
        auto = a.i;
        sec.append(a.l);
      }
      const w = box('whatsNew', 'Po aktualizaci ukázat, co je nového', 'Jednou po prvním spuštění nové verze. Kdykoli: Soubor › Nápověda › Co je nového.', 'whatsNew');
      show = w.i;
      const ver = document.createElement('p');
      ver.className = 'muted small';
      ver.textContent = `Verze aplikace: ${APP_VERSION}`;
      const log = document.createElement('button');
      log.type = 'button';
      log.className = 'btn';
      log.textContent = 'Záznam chyb…';
      log.addEventListener('click', () => openCrashLog());
      sec.append(w.l, ver, log);
      return sec;
    },
    refresh() {
      if (auto) auto.checked = getSetting('updatesAuto') === 'on';
      show.checked = getSetting('whatsNew') === 'on';
    },
  };
}

/** The commands, the settings section, and what runs at the start (after the first project is shown). */
export function startDesktopShell(): void {
  registerCommands([
    { id: 'app.whatsNew', label: 'Co je nového', group: 'Nápověda', keywords: 'novinky verze změny release notes', run: () => void openWhatsNew() },
    ...(isTauri() ? [{ id: 'app.checkUpdates', label: 'Zkontrolovat aktualizace', group: 'Nápověda', keywords: 'aktualizace update nová verze stáhnout', run: () => void checkNow() }] : []),
    { id: 'app.crashLog', label: 'Záznam chyb…', group: 'Nápověda', keywords: 'pád chyba crash hlášení log odeslat e-mail', run: () => void openCrashLog() },
  ]);
  registerSettingsSection(settingsSection());
  void crashesAtStart();
  void startUpdates();
  whatsNewAtStart();
}
