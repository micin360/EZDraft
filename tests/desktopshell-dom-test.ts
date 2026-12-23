// The app's own windows in a DOM (D-184, issue #362): the error log at the start (the app's panics taken in
// and removed there, a bar told once), its dialog (the text, Odeslat e-mailem opening mail with nobody as
// the recipient, Smazat záznam); „Co je nového“ after an update (once, and not when turned off); the update
// bar (off in this build, a download with progress, a ready update and „Restartovat a nainstalovat“).
// The real modules with a fake app (__TAURI_INTERNALS__: commands and events).
import { settle, win } from './dom-setup';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Promises, animation frames (a new bar's message is set a frame later) and timers of 0 ms. */
const flush = async () => {
  await settle();
  await tick(40);
};

// ---- the fake app
const invoked: string[] = [];
let panics: { name: string; text: string }[] = [
  { name: 'panic-0001800000000000.txt', text: 'verze: 0.1.0\nsystém: windows x86_64\nvlákno: main\nmísto: src/lib.rs:7\nchyba: boom\n' },
];
let status: unknown = { enabled: true, phase: 'idle' };
const listeners = new Map<number, (e: unknown) => void>();
let nextCb = 1;
const opened: string[] = [];
const mails: { to: string; subject: string; body: string }[] = [];
/** update_check answers only after this (an event may come first). */
let checkGate: Promise<void> | null = null;
const appInvoke = async (cmd: string, args?: Record<string, unknown>) => {
  invoked.push(cmd);
  if (cmd === 'crash_take') return panics;
  if (cmd === 'crash_clear') {
    const names = (args?.names ?? []) as string[];
    panics = panics.filter((p) => !names.includes(p.name));
    return null;
  }
  if (cmd === 'update_check' && checkGate) await checkGate;
  if (cmd === 'update_status' || cmd === 'update_check') return status;
  if (cmd === 'update_install' || cmd === 'update_restart_cancel') return null;
  if (cmd === 'open_mail') {
    mails.push(args as { to: string; subject: string; body: string });
    return null;
  }
  if (cmd === 'plugin:event|listen') return 1;
  if (cmd === 'plugin:opener|open_url') {
    opened.push(String(args?.url));
    return null;
  }
  throw new Error(`unexpected ${cmd}`);
};
const transformCallback = (cb: (e: unknown) => void) => {
  const id = nextCb++;
  listeners.set(id, cb);
  return id;
};
for (const o of [globalThis, win] as unknown as Record<string, unknown>[]) o.__TAURI_INTERNALS__ = { invoke: appInvoke, transformCallback };
const emit = (payload: unknown) => {
  for (const cb of listeners.values()) cb({ event: 'ezd-update', id: 1, payload });
};

const { crashesAtStart, openCrashLog } = await import('../src/crashlogview');
const { addError, loadLog, LOG_KEY } = await import('../src/crashlog');
const { whatsNewAtStart } = await import('../src/whatsnewview');
const { APP_VERSION } = await import('../src/releasenotes');
const { getSetting, setSetting, storageChanged } = await import('../src/settings');
const { checkNow, startUpdates } = await import('../src/updaterview');
const { closeRefused } = await import('../src/desktopshell');

const bar = (id: string) => document.querySelector<HTMLElement>(`.shell-bar[data-bar="${id}"]`);
const barText = (id: string) => bar(id)?.querySelector('.shell-bar-text')?.textContent ?? null;
const buttons = (el: Element | null) => Array.from(el?.querySelectorAll<HTMLButtonElement>('button') ?? []).map((b) => b.textContent);
const closeDialogs = () => document.querySelectorAll('dialog').forEach((d) => (d as HTMLDialogElement).close());

// ---- the error log at the start
{
  localStorage.setItem(LOG_KEY, JSON.stringify(addError([], 'error', { message: 'TypeError: x', where: '', stack: '' }, APP_VERSION, 1_800_000_000_000)));
  await crashesAtStart();
  await flush();
  const log = loadLog(localStorage);
  eq('the panic taken in, then removed in the app', [log.map((e) => e.kind), panics.length, invoked.filter((c) => c.startsWith('crash_'))], [['error', 'panic'], 0, ['crash_take', 'crash_clear']]);
  eq('a bar tells the errors since last time', [barText('crashes'), buttons(bar('crashes'))], ['Od minula se vyskytly 2 chyby v aplikaci. Záznam zůstal jen v tomto zařízení – můžete ho zobrazit a případně odeslat.', ['Zobrazit záznam', '✕']]);
  eq('told once: marked seen', loadLog(localStorage).every((e) => e.seen), true);
  document.querySelector<HTMLButtonElement>('.shell-bar[data-bar="crashes"] .shell-bar-close')?.click();
  await crashesAtStart();
  await flush();
  eq('the next start: no bar (nothing new)', bar('crashes'), null);
}

// ---- a panic is removed in the app only once it is in the log
{
  panics = [{ name: 'panic-0001800000000999.txt', text: 'verze: 0.1.0\nchyba: later\n' }];
  const clears = invoked.filter((c) => c === 'crash_clear').length;
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  await crashesAtStart(full);
  await flush();
  eq('not stored (a full storage): the record stays in the app for the next start', [invoked.filter((c) => c === 'crash_clear').length - clears, panics.length], [0, 1]);
  panics = [];
}

// ---- the dialog
{
  const d = openCrashLog();
  await flush();
  const pre = d.querySelector('.crashlog-text')!.textContent ?? '';
  eq('the report: version, newest first, the panic and the error', [pre.startsWith(`EZDraft ${APP_VERSION} · desktop`), pre.indexOf('pád aplikace') < pre.indexOf('TypeError: x'), /boom/.test(pre)], [true, true, true]);
  eq('what it says about the data', /jen v tomto zařízení/.test(d.textContent ?? '') && /ne text scénářů/.test(d.textContent ?? ''), true);
  const byText = (t: string) => Array.from(d.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === t)!;
  byText('Odeslat e-mailem…').click();
  await flush();
  await tick(20);
  eq('Odeslat e-mailem: the app builds the e-mail (no general mailto: link), nobody as the recipient, the report in the body', [opened.length, mails.length, mails[0]?.to, mails[0]?.subject.startsWith('Záznam chyb EZDraftu'), mails[0]?.body.includes('boom')], [0, 1, '', true, true]);
  eq('the user is told to fill in the recipient and check the text', /Doplňte adresu příjemce/.test(d.querySelector('.crashlog-status')?.textContent ?? ''), true);
  byText('Smazat záznam').click();
  await flush();
  eq('Smazat záznam: empty, the actions off', [loadLog(localStorage), d.querySelector('.crashlog-text')!.textContent?.endsWith('Záznam je prázdný.'), byText('Zkopírovat').disabled, byText('Odeslat e-mailem…').disabled], [[], true, true, true]);
  d.close();
}

// ---- „Co je nového“ after an update
{
  setSetting('whatsNewSeen', '0.0.1');
  whatsNewAtStart(0, 3);
  await tick(20);
  const d = document.querySelector('dialog.whatsnew-dialog[open]');
  eq('shown once after an update, the version remembered', [!!d, d?.querySelector('h3')?.textContent?.startsWith(`Verze ${APP_VERSION}`), getSetting('whatsNewSeen')], [true, true, APP_VERSION]);
  const box = d?.querySelector<HTMLInputElement>('input[name="whatsNew"]');
  box!.checked = false;
  box!.dispatchEvent(new win.Event('change') as unknown as Event);
  eq('„Ukazovat po aktualizaci“ off is stored', getSetting('whatsNew'), 'off');
  closeDialogs();
  setSetting('whatsNewSeen', '0.0.1');
  whatsNewAtStart(0, 3);
  await tick(20);
  eq('turned off: not shown, remembered', [document.querySelectorAll('dialog.whatsnew-dialog[open]').length, getSetting('whatsNewSeen')], [0, APP_VERSION]);
  setSetting('whatsNew', 'on');
  localStorage.removeItem('aidraft.whatsNew.seen');
  storageChanged('aidraft.whatsNew.seen');
  whatsNewAtStart(0, 3);
  await tick(20);
  eq('the very first start: not shown, remembered', [document.querySelectorAll('dialog.whatsnew-dialog[open]').length, getSetting('whatsNewSeen')], [0, APP_VERSION]);
}

// ---- „Co je nového“ waits for another dialog; given up = shown next start
{
  const other = document.createElement('dialog');
  document.body.append(other);
  other.showModal();
  setSetting('whatsNewSeen', '0.0.1');
  whatsNewAtStart(10, 2);
  await tick(60);
  eq('another dialog up the whole time: not shown, not remembered (next start)', [document.querySelectorAll('dialog.whatsnew-dialog[open]').length, getSetting('whatsNewSeen')], [0, '0.0.1']);
  whatsNewAtStart(10, 20);
  await tick(25);
  eq('waits while another dialog is up', document.querySelectorAll('dialog.whatsnew-dialog[open]').length, 0);
  other.close();
  other.remove();
  await tick(40);
  eq('then shown', [document.querySelectorAll('dialog.whatsnew-dialog[open]').length, getSetting('whatsNewSeen')], [1, APP_VERSION]);
  closeDialogs();
}

// ---- updates
{
  status = { enabled: false, phase: 'idle' };
  await checkNow();
  await flush();
  eq('off in this build: said, with the page of the versions', [barText('update')?.startsWith('Automatické aktualizace v této verzi aplikace zatím nejsou zapnuté'), buttons(bar('update'))], [true, ['Stránka s verzemi', '✕']]);
  bar('update')!.querySelector<HTMLButtonElement>('.shell-bar-actions button')!.click();
  await tick(20);
  eq('the page of the versions opened', opened[opened.length - 1], 'https://github.com/micin360/EZDraft/releases');

  status = { enabled: true, phase: 'idle' };
  await startUpdates();
  await flush();
  eq('listening to the app; nothing to say yet', [invoked.includes('plugin:event|listen'), bar('update')], [true, null]);
  emit({ enabled: true, phase: 'downloading', version: '0.2.0', got: 450, total: 1000 });
  await flush();
  const p = bar('update')?.querySelector<HTMLProgressElement>('progress');
  eq('a download: its message, the progress and the percent', [barText('update'), p?.hidden, p?.value, bar('update')?.querySelector('.shell-bar-detail')?.textContent], ['Stahuje se nová verze 0.2.0…', false, 45, '45 %']);
  emit({ enabled: true, phase: 'downloading', version: '0.2.0', got: 900, total: 1000 });
  eq('progress moves in place, the message stays (not read out again)', [barText('update'), p?.value, bar('update')?.querySelector('progress') === p], ['Stahuje se nová verze 0.2.0…', 90, true]);
  const before = getSetting('updatesLastCheck');
  emit({ enabled: true, phase: 'ready', version: '0.2.0' });
  await flush();
  eq('ready: told, with „Restartovat a nainstalovat“; the check remembered', [barText('update'), buttons(bar('update')), getSetting('updatesLastCheck') > before], [
    'Nová verze 0.2.0 je připravená. Nainstaluje se při zavření aplikace, nebo hned po restartu.',
    ['Restartovat a nainstalovat', '✕'],
    true,
  ]);
  bar('update')!.querySelector<HTMLButtonElement>('.shell-bar-actions button')!.click();
  await tick(20);
  eq('„Restartovat a nainstalovat“ asks the app (it closes every window first)', invoked[invoked.length - 1], 'update_install');
  bar('update')!.querySelector<HTMLButtonElement>('.shell-bar-close')!.click();
  emit({ enabled: true, phase: 'ready', version: '0.2.0' });
  eq('hidden by the user: not back for the same update', bar('update'), null);
  emit({ enabled: true, phase: 'failed', message: 'offline' });
  eq('a failure of a check by itself is quiet', bar('update'), null);
}

// ---- more of updates
{
  // A window refused to close after „Restartovat“: the app is told (no restart at a later close).
  closeRefused();
  await tick(20);
  eq('a refused close cancels the restart', invoked[invoked.length - 1], 'update_restart_cancel');
  // A failure doesn't move the next check by itself.
  const before = getSetting('updatesLastCheck');
  emit({ enabled: true, phase: 'failed', message: 'x' });
  eq('a failed check is tried again (the last check stays)', getSetting('updatesLastCheck'), before);
  // „Zkontrolovat aktualizace“: checking, then the result; a check by itself afterwards is quiet again.
  status = { enabled: true, phase: 'checking' };
  await checkNow();
  await flush();
  eq('asked: „Hledám novou verzi…“', barText('update'), 'Hledám novou verzi…');
  emit({ enabled: true, phase: 'uptodate' });
  eq('asked: the result', barText('update'), `Máte nejnovější verzi (${APP_VERSION}).`);
  emit({ enabled: true, phase: 'checking' });
  emit({ enabled: true, phase: 'uptodate' });
  eq('a later check by itself says nothing', bar('update'), null);
  // The result as an event before the command's own answer (offline: fails at once) – the result stays.
  let release: () => void = () => undefined;
  checkGate = new Promise<void>((r) => (release = r));
  const asked = checkNow();
  await tick(5);
  emit({ enabled: true, phase: 'failed', message: 'offline' });
  release();
  await asked;
  checkGate = null;
  await flush();
  eq('the failure told, not hidden by the late „checking“ answer', barText('update'), 'Novou verzi se nepodařilo zjistit nebo stáhnout: offline');
}

{
  // #522: a start may begin on the hub – the bars (errors since the last start, an update) are over it.
  const { readStyle, rules } = await import('./css-util');
  const z = (file: string, sel: string) => Number(/z-index:\s*(\d+)/.exec(rules(readStyle(file)).find((r) => r.path.length === 1 && r.path[0] === sel)?.body ?? '')?.[1] ?? NaN);
  const bars = z('shell.css', '.shell-bars');
  const hub = z('hub.css', '.hub');
  const over = [z('chat.css', '.notify-pop'), z('format.css', '.fn-bubble')];
  eq('the app\'s bars over the hub', [Number.isFinite(bars), Number.isFinite(hub), bars > hub], [true, true, true]);
  eq('…under the notification centre and the footnote bubble', [over.every(Number.isFinite), over.every((x) => bars < x)], [true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
