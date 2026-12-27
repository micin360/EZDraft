/**
 * The „Co je nového“ dialog (D-184, issue #362): the notes of the versions since the last one seen (after
 * an update) or of this version (the command); „Ukazovat po aktualizaci“ turns the dialog at the start off.
 */
import { describeDialog } from './announce';
import { openModal } from './focusreturn';
import { APP_VERSION, RELEASES, type Release } from './releasenotes';
import { getSetting, setSetting } from './settings';
import { czechDate, startNotes } from './whatsnew';
import { starting } from './startcover';

/** Opens the dialog with `releases` (default: this version's). */
export function openWhatsNew(releases: readonly Release[] = RELEASES.slice(0, 1)): HTMLDialogElement {
  const d = document.createElement('dialog');
  d.className = 'prompt-dialog whatsnew-dialog';
  d.setAttribute('aria-labelledby', 'whatsnew-h');
  const form = document.createElement('form');
  form.method = 'dialog';
  const h2 = document.createElement('h2');
  h2.id = 'whatsnew-h';
  h2.textContent = 'Co je nového';
  const body = document.createElement('div');
  body.className = 'whatsnew-body';
  for (const r of releases) {
    const h3 = document.createElement('h3');
    h3.textContent = `Verze ${r.version}${r.version === APP_VERSION ? ' (tato)' : ''} · ${czechDate(r.date)}`;
    const ul = document.createElement('ul');
    for (const item of r.items) {
      const li = document.createElement('li');
      li.textContent = item;
      ul.append(li);
    }
    body.append(h3, ul);
  }
  const keep = document.createElement('label');
  keep.className = 'whatsnew-keep';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.name = 'whatsNew';
  box.checked = getSetting('whatsNew') === 'on';
  box.addEventListener('change', () => setSetting('whatsNew', box.checked ? 'on' : 'off'));
  keep.append(box, document.createTextNode(' Ukazovat po aktualizaci'));
  const actions = document.createElement('div');
  actions.className = 'dlg-actions';
  const close = document.createElement('button');
  close.className = 'btn primary';
  close.value = 'close';
  close.textContent = 'Zavřít';
  actions.append(keep, close);
  form.append(h2, body, actions);
  describeDialog(d, [body]); // the news themselves: the focus is on „Zavřít“
  d.append(form);
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  openModal(d);
  close.focus();
  return d;
}

/** Whether the start still covers the page (D-214), or a modal dialog or the palette is up (the start's dialog waits for it). */
const busy = () => starting() || !!document.querySelector('dialog[open]');

/**
 * At the start: after an update, the notes once (when on). Waits until no other dialog is up (at most a
 * minute – then next start); the version is remembered when shown, or at once when there is nothing to show.
 */
export function whatsNewAtStart(wait = 2000, tries = 30): void {
  const { notes, remember } = startNotes(RELEASES, APP_VERSION, getSetting('whatsNewSeen'), getSetting('whatsNew'));
  if (!notes.length) {
    if (remember) setSetting('whatsNewSeen', APP_VERSION);
    return;
  }
  let left = tries;
  const attempt = () => {
    // Another window showed it meanwhile (they share the setting).
    if (getSetting('whatsNewSeen') === APP_VERSION) return;
    if (busy()) {
      if (--left > 0) setTimeout(attempt, wait);
      return;
    }
    setSetting('whatsNewSeen', APP_VERSION);
    openWhatsNew(notes);
  };
  setTimeout(attempt, wait);
}
