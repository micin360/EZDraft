/**
 * „Záznam chyb“ (D-184, issue #362): the error log of this device, as text the user reads before doing
 * anything with it – Zkopírovat, Odeslat e-mailem (the mail program opens with it filled in; nothing is
 * sent by the app), Smazat záznam. At the start a bar tells of errors since last time.
 */
import { isTauri } from './fileio';
import { loadLog, mailParts, mailtoOf, markSeen, reportText, saveLog, SUPPORT_EMAIL, unseen, unseenText, addPanic, type LogStorage, type MailParts, type ReportEnv } from './crashlog';
import { APP_VERSION } from './releasenotes';
import { hideBar, showBar } from './shellbar';

const INTRO =
  'Záznam je uložený jen v tomto zařízení a aplikace ho nikam sama neposílá. Obsahuje technické údaje o chybách (verzi, systém, chybovou hlášku a místo v kódu), ne text scénářů; cesty k souborům a e-maily jsou vynechané. Chybová hláška ale může zmínit třeba název projektu – před odesláním si záznam přečtěte.';

/** Desktop / web and the system, for the report (no account, no project). */
export function reportEnv(): ReportEnv {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const os = /Windows NT [\d.]+/.exec(ua)?.[0] ?? /Mac OS X [\d_]+/.exec(ua)?.[0]?.replace(/_/g, '.') ?? /Android [\d.]+/.exec(ua)?.[0] ?? (/Linux/.test(ua) ? 'Linux' : 'neznámý systém');
  return { version: APP_VERSION, platform: `${isTauri() ? 'desktop' : 'web'}, ${os}` };
}

/**
 * The mail program with the report: on the desktop the app's own command builds and opens the mailto: link
 * (the page has no general mailto: permission – D-184 G4), elsewhere a link.
 */
async function openMail(m: MailParts): Promise<void> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_mail', { to: m.to, subject: m.subject, body: m.body });
    return;
  }
  const a = document.createElement('a');
  a.href = mailtoOf(m);
  a.rel = 'noopener';
  a.click();
}

/** Opens the dialog. */
export function openCrashLog(storage: LogStorage = localStorage): HTMLDialogElement {
  hideBar('crashes');
  const d = document.createElement('dialog');
  d.className = 'prompt-dialog crashlog-dialog';
  d.setAttribute('aria-labelledby', 'crashlog-h');
  const form = document.createElement('form');
  form.method = 'dialog';
  const h2 = document.createElement('h2');
  h2.id = 'crashlog-h';
  h2.textContent = 'Záznam chyb';
  const intro = document.createElement('p');
  intro.className = 'muted small';
  intro.textContent = INTRO;
  const pre = document.createElement('pre');
  pre.className = 'crashlog-text';
  pre.tabIndex = 0;
  pre.setAttribute('aria-label', 'Text záznamu');
  const status = document.createElement('p');
  status.className = 'crashlog-status small';
  status.setAttribute('role', 'status');
  const say = (t: string) => {
    status.textContent = '';
    requestAnimationFrame(() => (status.textContent = t));
  };
  const actions = document.createElement('div');
  actions.className = 'dlg-actions';
  const btn = (label: string, primary = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = primary ? 'btn primary' : 'btn';
    b.textContent = label;
    return b;
  };
  const clear = btn('Smazat záznam');
  const copy = btn('Zkopírovat');
  const mail = btn('Odeslat e-mailem…', true);
  const close = btn('Zavřít');
  close.type = 'submit';
  close.value = 'close';
  actions.append(clear, copy, mail, close);
  const env = reportEnv();
  const render = () => {
    const log = loadLog(storage);
    pre.textContent = reportText(log, env);
    for (const b of [clear, copy, mail]) b.disabled = !log.length;
    if (unseen(log)) saveLog(storage, markSeen(log));
  };
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent ?? '');
      say('Záznam je zkopírovaný do schránky.');
    } catch {
      // No clipboard (an older web view): the text selected for Ctrl+C.
      const r = document.createRange();
      r.selectNodeContents(pre);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
      pre.focus();
      say('Schránka není dostupná – text je označený, zkopírujte ho klávesami Ctrl+C.');
    }
  });
  mail.addEventListener('click', async () => {
    try {
      await openMail(mailParts(loadLog(storage), env));
      say(SUPPORT_EMAIL ? 'Otevřel se poštovní program se záznamem. Zkontrolujte text a zprávu odešlete.' : 'Otevřel se poštovní program se záznamem. Doplňte adresu příjemce, zkontrolujte text a zprávu odešlete.');
    } catch {
      say('Poštovní program se nepodařilo otevřít. Záznam zkopírujte a vložte do e-mailu ručně.');
    }
  });
  clear.addEventListener('click', () => {
    if (!saveLog(storage, [])) return say('Záznam se nepodařilo smazat.');
    render();
    say('Záznam je smazaný.');
    close.focus();
  });
  form.append(h2, intro, pre, status, actions);
  d.append(form);
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  render();
  d.showModal();
  (mail.disabled ? close : mail).focus();
  return d;
}

/**
 * At the start: the app's panics taken into the log (desktop; removed there once stored), then a bar when
 * errors happened since the last start. Told once – the records are marked seen.
 */
export async function crashesAtStart(storage: LogStorage = localStorage): Promise<void> {
  if (isTauri()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const taken = (await invoke<{ name: string; text: string }[]>('crash_take')) ?? [];
      if (taken.length) {
        let log = loadLog(storage);
        for (const t of taken) log = addPanic(log, t.name, t.text, Date.now());
        if (saveLog(storage, log)) await invoke('crash_clear', { names: taken.map((t) => t.name) });
      }
    } catch {
      /* the records stay in the app's folder for the next start */
    }
  }
  const log = loadLog(storage);
  const n = unseen(log);
  if (!n) return;
  saveLog(storage, markSeen(log));
  showBar('crashes', { text: unseenText(n), actions: [{ label: 'Zobrazit záznam', primary: true, run: () => openCrashLog(storage) }] });
}
