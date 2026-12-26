/** Sentences of the status bar and the banner of a project open in more windows (#645). Pure: tested in Node. */
import { clipGraphemes, stripInvisible } from './shorttext';
import type { QueueStatus, WaitWhy } from './local/syncqueue';
import { pluralForm } from './plural';

const waits = (n: number, one: string, few: string, many: string) => `${n} ${pluralForm(n, `${one} čeká`, `${few} čekají`, `${many} čeká`)}`;
const changes = (n: number) => `${waits(n, 'změna', 'změny', 'změn')} na odeslání`;
const versions = (n: number) => `${waits(n, 'verze', 'verze', 'verzí')} na uložení`;

/** No connection (no service answers), or which service doesn't (#682) and what waits for it; '' = all answer. */
export function downText(s: Pick<QueueStatus, 'down' | 'pending' | 'pendingOf' | 'versions'>): string {
  if (!s.down.length) return '';
  if (s.down.length > 1) return s.pending ? `⏸ Offline · ${changes(s.pending)}` : s.versions ? `⏸ Offline · ${versions(s.versions)} na Google Disk` : '⏸ Offline – pracujete lokálně';
  const [service] = s.down;
  const n = s.pendingOf[service];
  const what = n ? changes(n) : service === 'drive' && s.versions ? versions(s.versions) : '';
  return `⏸ ${service === 'drive' ? 'Google Disk' : 'Živé sdílení'} neodpovídá${what ? ` · ${what}` : ''}`;
}

/** A refused delivery that goes once the user makes room or fixes the file (#185, D-244): „Zkusit znovu“ – else the way out is in the Hub. */
export const canRetry = (code: string): boolean => code === 'device-full' || code.startsWith('drive-');

const NAME_MAX = 40;

/** `connect`: the shared project is open with the right to edit, its connection isn't there yet. */
type Why = WaitWhy | 'connect';
/** Said about the first of these only (the user may do something about the first ones; the last ones are over by themselves). */
const ORDER: readonly Why[] = ['project', 'update', 'account', 'window', 'device', 'connect', 'opening', 'merge', 'soon'];

/**
 * Changes waiting for their target: what for (#672) and which project it is, when it isn't the open one. `open` = the
 * targets of the open project (its share, its Drive file), `editable` = it is open with the right to edit. `connecting` =
 * the shared project being opened or connected just now, also before it is shown as the open one (a colleague's one after
 * the page was loaded again, #682).
 */
export function waitingText(s: Pick<QueueStatus, 'waiting' | 'waitingFor'>, targets: readonly (string | null | undefined)[], editable: boolean, connecting: string | null = null): string {
  const open = [...targets, connecting];
  const whyOf = (w: QueueStatus['waitingFor'][number]): Why => (w.why === 'project' && ((editable && open.includes(w.key)) || w.key === connecting) ? 'connect' : w.why);
  const why = ORDER.find((x) => s.waitingFor.some((w) => whyOf(w) === x));
  const said = s.waitingFor.filter((w) => whyOf(w) === why);
  const n = said.length === s.waitingFor.length ? s.waiting : Math.min(s.waiting, said.reduce((a, w) => a + w.n, 0));
  const count = `${n} ${pluralForm(n, 'změna', 'změny', 'změn')}`;
  const wait = pluralForm(n, 'čeká', 'čekají', 'čeká');
  if (!why) return `⏸ ${count} ${wait} na odeslání`; // not known (yet) which and why
  const others = said.filter((w) => !open.includes(w.key));
  const more = others.length > 1 || (others.length > 0 && others.length < said.length);
  const when = `${pluralForm(n, 'odešle se', 'odešlou se', 'odešle se')}${tail(why, n, !others.length, more)}`;
  // The others wait for something else.
  const all = n < s.waiting ? ` (celkem ${pluralForm(s.waiting, 'čeká', 'čekají', 'čeká')} ${s.waiting})` : '';
  const what = `${why === 'window' ? tail(why, n, !others.length, more) : why === 'merge' ? `slučují se změny z jiného zařízení, ${when}` : when}${all}`;
  if (!others.length) return `⏸ ${count} ${wait} – ${what}`;
  if (others.length < said.length) return `⏸ ${count} ${wait} v tomto a v jiném projektu – ${what}`;
  if (more) return `⏸ ${count} v jiných projektech ${wait} – ${what}`;
  const title = stripInvisible(others[0].title ?? '').replace(/\s+/g, ' ').trim();
  const name = clipGraphemes(title, NAME_MAX);
  return `⏸ ${count} v jiném projektu${name ? ` „${name}${name === title ? '' : '…'}“` : ''} ${wait} – ${what}`;
}

/** When the changes go: `here` = the open project's only, `more` = of more projects. */
function tail(why: Why, n: number, here: boolean, more: boolean): string {
  switch (why) {
    case 'project':
      return here ? ', až bude projekt otevřený s právem úprav' : more ? ', až je otevřete s právem úprav' : ', až ho otevřete s právem úprav';
    case 'connect':
      return ', až se sdílený projekt připojí';
    case 'update':
      return ', až aktualizujete EZDraft';
    case 'account':
      return ', až se přihlásí účet, kterému patří';
    case 'window': {
      const it = pluralForm(n, 'ji', 'je', 'je');
      return more ? `odešlou ${it} okna, ve kterých se projekty upravují` : `odešle ${it} okno, ve kterém se projekt upravuje`;
    }
    case 'device':
      return ', až půjde číst úložiště v zařízení';
    case 'opening':
      return more ? ', až se projekty otevřou' : ', až se projekt otevře';
    case 'merge':
    case 'soon':
      return ' za chvíli';
  }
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
