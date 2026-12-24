/**
 * „Kdo má odkaz, může“ in the sharing dialog (D-183, #588): the link as the server has it – never what the
 * project was opened with. Until it is known (or while it can't be read) nothing is checked and nothing can be
 * chosen. A choice is always written, also „Nikdo“ that looks chosen already.
 */
import type { LinkAccess } from './firestore';
import { firestoreErrText } from './firestoreerrors';
import { waitingIn } from './waiting';

/** Why the sharing's state isn't known now. */
export type NotKnown = 'loading' | 'offline' | 'denied' | 'gone' | 'error';

/** A part of the dialog that follows the server. */
export interface LiveView<T> {
  el: HTMLElement;
  /** As the server has it now. */
  show(now: T): void;
  unknown(why: NotKnown): void;
}

const WHY: Record<NotKnown, string> = {
  loading: 'Zjišťuji, jak je odkaz nastavený…',
  offline: 'Teď nejde zjistit, jak je odkaz nastavený – jste offline, nebo server neodpovídá. Změnit ho půjde, až se nastavení načte.',
  denied: 'Nastavení odkazu už nemůžete zobrazit ani změnit – vaše oprávnění k projektu se změnilo.',
  gone: 'Sdílení projektu mezitím skončilo.',
  error: 'Nastavení odkazu se nepodařilo načíst. Zavřete dialog a otevřete ho znovu.',
};

const OPTIONS: readonly [LinkAccess, string][] = [
  ['off', 'Nikdo – odkaz je dočasně vypnutý'],
  ['view', 'Pouze číst (a vidět ostatní)'],
  ['edit', 'Upravovat'],
];

/** The server's state seen while a write ran may be older than the write: shown only this long after it. */
export const AFTER_WRITE_MS = 1_000;

/**
 * `choose`: called at the click, returns what writes the choice (`expected` = what the link may be now, as the
 * user saw it) and says false when a newer choice replaced it (nothing written). `unseen`: a choice failed after the dialog was closed – never only written into it.
 */
export function linkSection(choice: (v: LinkAccess) => (expected: LinkAccess[]) => Promise<boolean | void>, unseen?: (message: string) => void): LiveView<LinkAccess> {
  const el = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Kdo má odkaz, může';
  const state = document.createElement('p');
  state.className = 'muted small share-state'; // empty = nothing to say (always there, so it is announced)
  state.setAttribute('role', 'status');
  const say = document.createElement('p');
  say.className = 'acc-error';
  say.setAttribute('role', 'alert');

  /** As last seen on the server; null = not known. */
  let server: LinkAccess | null = null;
  /** The user's choice being written (or just written); null = the server's state is shown. */
  let want: LinkAccess | null = null;
  let save: (expected: LinkAccess[]) => Promise<boolean | void> = async () => {};
  /** What the link may be now as the user saw it when choosing – never what came since and isn't shown yet. */
  let saw: LinkAccess[] = [];
  /** The last choice written here, until the server's state is seen after it; null = none. */
  let mine: LinkAccess | null = null;
  let busy = false;
  /** The server's state came since the running write started. */
  let seen = false;
  let timer = 0;
  /** The choice whose writing failed (said) – taken back when the server has it after all. */
  let failedFor: LinkAccess | null = null;
  /** The option that had the focus when the options were disabled. */
  let lost: HTMLInputElement | null = null;

  const shown = () => (server === null ? null : (want ?? server));

  const paint = () => {
    const v = shown();
    const active = document.activeElement;
    if (v === null) lost = radios.find((r) => r === active) ?? lost;
    for (const r of radios) {
      r.checked = r.value === v;
      r.disabled = v === null;
    }
    if (v === null || !lost) return;
    // Back to the option it was on – unless the user is somewhere else by now.
    if (!active || active.contains(lost)) lost.focus();
    lost = null;
  };

  const settled = () => {
    clearTimeout(timer);
    want = null;
    paint();
  };

  const choose = async (v: LinkAccess) => {
    if (server === null) return paint();
    clearTimeout(timer);
    saw = want === null ? (mine === null ? [server] : [server, mine]) : busy ? [...saw, want] : [want];
    want = v;
    save = choice(v);
    paint();
    if (busy) return; // written after the one being written now
    busy = true;
    el.setAttribute('aria-busy', 'true');
    const done = waitingIn(state, 'Ukládám – čekám na server…');
    let wrote: LinkAccess;
    let run: typeof save;
    let failed: unknown;
    do {
      wrote = want;
      run = save;
      seen = false as boolean; // set by `show` meanwhile
      failed = null;
      say.textContent = '';
      try {
        // Written: only that is what a choice waiting may still find there. (Replaced by it: nothing was written.)
        if ((await run(saw)) !== false) {
          saw = [wrote];
          mine = server === wrote ? null : wrote;
        }
      } catch (e) {
        failed = e ?? new Error('');
      }
    } while (save !== run);
    busy = false;
    done();
    el.removeAttribute('aria-busy');
    if (failed) {
      const why = firestoreErrText(failed) ?? (failed instanceof Error ? failed.message : String(failed));
      // Not confirmed in time: it may be written, so not „se nepodařilo“.
      const text = why.startsWith('Server změnu včas nepotvrdil') ? why : `Nastavení odkazu se nepodařilo uložit. ${why}`;
      say.textContent = text;
      failedFor = wrote;
      if (!el.isConnected || el.closest('dialog')?.open === false) unseen?.(text);
      return settled();
    }
    // Written. What came from the server meanwhile may be from before it (its own state follows in a moment)
    // or a newer change of somebody else.
    if (seen && server !== wrote) timer = window.setTimeout(settled, AFTER_WRITE_MS);
    else {
      if (server !== null) server = wrote;
      settled();
    }
  };

  const radios = OPTIONS.map(([v]) => {
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'link';
    r.value = v;
    // „Nikdo“ shown as chosen and clicked again: no `change` comes, yet the link must really be off (#588).
    r.addEventListener('click', () => v === 'off' && shown() === 'off' && void choose('off'));
    r.addEventListener('change', () => void choose(v));
    return r;
  });
  el.append(legend, state);
  OPTIONS.forEach(([, label], i) => {
    const l = document.createElement('label');
    l.className = 'check';
    l.append(radios[i], document.createTextNode(' ' + label));
    el.append(l);
  });
  el.append(say);

  const unknown = (why: NotKnown) => {
    server = null;
    state.textContent = WHY[why];
    paint();
  };
  unknown('loading');
  return {
    el,
    show(now) {
      server = now;
      seen = true;
      state.textContent = '';
      if (!busy) mine = null;
      if (!busy && now === failedFor) say.textContent = '';
      if (busy) paint();
      else settled();
    },
    unknown,
  };
}
