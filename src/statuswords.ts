/** Sentences of the status bar and the banner of a project open in more windows (#645). Pure: tested in Node. */
import { clipGraphemes, stripInvisible } from './shorttext';
import type { QueueStatus } from './local/syncqueue';
import { pluralForm } from './workspacestatus';

const NAME_MAX = 40;

/**
 * Changes kept for a project that is not open here with the right to edit (closed, or read-only – #59): which
 * project it is, when it isn't the open one. `open` = the targets of the open project (its share, its Drive file).
 */
export function waitingText(s: Pick<QueueStatus, 'waiting' | 'waitingFor'>, open: readonly (string | null | undefined)[]): string {
  const n = s.waiting;
  const count = `${n} ${pluralForm(n, 'změna', 'změny', 'změn')}`;
  const wait = pluralForm(n, 'čeká', 'čekají', 'čeká');
  const go = pluralForm(n, 'odešle se', 'odešlou se', 'odešle se');
  const others = s.waitingFor.filter((w) => !open.includes(w.key));
  if (!others.length) return `⏸ ${count} ${wait} – ${go}, až bude projekt otevřený s právem úprav`;
  if (others.length < s.waitingFor.length) return `⏸ ${count} ${wait} v tomto a v jiném projektu – ${go}, až je otevřete s právem úprav`;
  if (others.length > 1) return `⏸ ${count} v jiných projektech ${wait} – ${go}, až je otevřete s právem úprav`;
  const title = stripInvisible(others[0].title ?? '').replace(/\s+/g, ' ').trim();
  const name = clipGraphemes(title, NAME_MAX);
  return `⏸ ${count} v jiném projektu${name ? ` „${name}${name === title ? '' : '…'}“` : ''} ${wait} – ${go}, až ho otevřete s právem úprav`;
}

const STALE = 'Tady projekt můžete jen číst; text nemusí být aktuální.';

/** Another window took over editing: what became of this one's changes, and that its text no longer follows. */
export function takenText(note: 'handed' | 'lost', copy: 'none' | 'copy' | 'failed', desktop: boolean): string {
  const mine =
    note === 'handed'
      ? 'Vaše poslední změny jsou uložené. '
      : copy === 'copy'
        ? desktop
          ? 'Vaše neuložené změny jsou uložené jako samostatný projekt (Dokumenty › AIDraft). '
          : 'Vaše neuložené změny jsou v Projektech mezi kopiemi z konfliktů. '
        : copy === 'failed'
          ? 'Vaše neuložené změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako. '
          : '';
  return `Úpravy převzalo jiné okno. ${mine}${STALE}`;
}
