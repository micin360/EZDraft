/**
 * The open project's file is in the Google Drive trash (#731, D-260): a bar under the toolbar that stays until it is
 * solved, and a short word in the status bar. It has a place of its own, so it never replaces another message (a full
 * storage, conflicts) nor waits behind one; said once, not with every save.
 */
import { announce } from './announce';
import { trashState, type FolderStays, type RestoreResult, type TrashState } from './cloud/drivetrash';

export function trashText(s: TrashState): string {
  if (s.kind === 'gone') return 'Soubor projektu na Google Disku už nejde najít (byl smazán, nebo k němu tento účet nemá přístup). Projekt máte dál otevřený, uložte ho jinam.';
  const what = s.folder
    ? 'Složka se souborem projektu je na Google Disku v koši. Google ji po 30 dnech smaže i s projektem.'
    : 'Soubor projektu je na Google Disku v koši. Google ho po 30 dnech smaže.';
  const it = s.folder ? 'ji' : 'ho';
  return s.own
    ? `${what} Obnovte ${it}, nebo projekt uložte jinam. Když ${it} obnovíte na webu Disku, hláška zmizí s dalším uložením.`
    : `${what} ${s.folder ? 'Soubor patří' : 'Patří'} jinému účtu: požádejte vlastníka${s.folder ? ' složky' : ''}, ať ${it} obnoví, nebo projekt uložte jinam. Po obnovení hláška zmizí s dalším uložením.`;
}
export const trashShort = (s: TrashState): string => (s.kind === 'gone' ? '⚠ Soubor na Google Disku chybí' : '⚠ Na Google Disku v koši');

/** Asked before a project goes there from Projekty: what really goes (#737) – the project's own folder, or its file only. */
export const trashAsk = (name: string, withFolder: boolean): string =>
  `${withFolder ? `Přesunout projekt „${name}“ do koše na Google Disku i se složkou a vším, co v ní je?` : `Přesunout soubor projektu „${name}“ do koše na Google Disku?\n\nSložka, ve které leží, zůstane na místě i s ostatními soubory.`}\n\nZ koše ho lze 30 dní obnovit. Jeho verze ve složce „AIDraft – verze projektů“ zůstávají.`;
/** The folder agreed to stayed where it was. */
export const trashFileOnly = (name: string): string => `Do koše se přesunul jen soubor projektu „${name}“. Jeho složka na Google Disku zůstala na místě.`;

export interface TrashAskHost {
  /** The folder that would go with it, looked up on Drive (`driveTrashFolder`). */
  folder(): Promise<string | null>;
  /** `may` is asked right before it is sent; null = it was not. */
  trash(folder: string | null, may: () => Promise<boolean>): Promise<boolean | null>;
  ask(text: string): Promise<boolean>;
  /** The open project (or one being opened) is never put there from Projekty. */
  isOpen(): boolean;
  /** … nor one another window edits (#749); null = that could not be learned. */
  openElsewhere(): Promise<boolean | null>;
  account(): string | null;
  say(text: string): void;
  errText(e: unknown): string;
  /** Drive did not answer in time. */
  timedOut(e: unknown): boolean;
  /** It may have been carried out although it failed (`mayBeDone`). */
  mayBeDone(e: unknown): boolean;
}
const asking = new Set<string>();
/** „Přesunout do koše“ in Projekty: looked up, asked, done. True = it is there. */
export async function trashProject(id: string, name: string, h: TrashAskHost): Promise<boolean> {
  if (asking.has(id)) return false;
  asking.add(id);
  let sent = false;
  try {
    const uid = h.account();
    /** Drive and the user take their time: meanwhile the project may have been opened, or another account signed in. */
    const still = async () => {
      // Asked first: what this window knows is looked at after the answer, with nothing to wait for before the sending.
      const elsewhere = await h.openElsewhere();
      if (h.isOpen()) h.say(`Projekt „${name}“ je teď otevřený, proto se do koše nepřesunul.`);
      else if (h.account() !== uid) h.say('Mezitím se změnil účet Google, proto se projekt do koše nepřesunul.');
      else if (elsewhere) h.say(`Projekt „${name}“ je teď otevřený v jiném okně, proto se do koše nepřesunul.`);
      else if (elsewhere === null) h.say(`Nepodařilo se ověřit, jestli projekt „${name}“ neupravuje jiné okno, proto se do koše nepřesunul. Zkuste to znovu.`);
      else return true;
      return false;
    };
    const folder = await h.folder();
    if (!(await still()) || !(await h.ask(trashAsk(name, !!folder))) || !(await still())) return false;
    const went = await h.trash(folder, async () => (sent = await still()));
    if (went === null) return false;
    if (folder && !went) h.say(trashFileOnly(name));
    return true;
  } catch (e) {
    h.say(
      sent && h.mayBeDone(e) ? `Google Disk přesun nepotvrdil. Projekt „${name}“ už v koši být může, zkontrolujte to na drive.google.com.`
      : h.timedOut(e) ? `Google Disk neodpověděl včas, projekt „${name}“ zůstal, kde byl. Zkuste to znovu.`
      : `Projekt se nepodařilo přesunout do koše.\n${h.errText(e)}`,
    );
    return false;
  } finally {
    asking.delete(id);
  }
}

/** Why it is still there. */
export const RESTORE_WHY: Record<Exclude<RestoreResult, 'ok' | 'moved' | 'gone' | `alone-${FolderStays}`>, string> = {
  other: 'Obnovit se nepodařilo: soubor patří jinému účtu, může to jen jeho vlastník.',
  above: 'Obnovit se nepodařilo: v koši je složka, kterou EZDraft nemění. Obnovte ji na drive.google.com, nebo o to požádejte jejího vlastníka.',
  still: 'Google Disk obnovení přijal, soubor je ale pořád v koši. Zkuste to za chvíli znovu, nebo ho obnovte na drive.google.com.',
  unsure: 'Google Disk nepotvrdil, že je soubor venku z koše. Zkuste to za chvíli znovu, nebo se podívejte na drive.google.com.',
};
export const RESTORED_MSG = 'Projekt už není v koši na Google Disku.';
/** Out of the trash without its folder: where it is now and why (#749). */
const FOLDER_STAYS: Record<FolderStays, string> = {
  theirs: 'patří jinému účtu',
  above: 'v koši je i složka nad ní',
  plain: 'nezaložil ji EZDraft pro tento projekt',
  more: 'může v ní být i něco jiného než tento projekt',
  refused: 'Google Disk ji obnovit nedovolil',
  hidden: 'EZDraft k ní nemá přístup',
};
export const MOVED_MSG = `${RESTORED_MSG} Jeho soubor je teď přímo v „Můj disk“.`;
export const restoredAloneMsg = (why: FolderStays): string => `${MOVED_MSG} Složka, ve které byl, zůstala v koši: ${FOLDER_STAYS[why]}.`;
/** A save of a project that is not open went there. */
export const sentToTrashMsg = (name: string, own: boolean): string =>
  `Změny ${name ? `projektu „${name}“` : 'jednoho projektu'} se odeslaly na Google Disk, jeho soubor je tam ale v koši a Google ho po 30 dnech smaže. ${own ? 'Obnovíte ho na drive.google.com.' : 'Obnovit ho může jen jeho vlastník.'}`;

/**
 * The messages about projects that are not open. While the app starts or shows Projekty the message bar is under the
 * page and opening a project drops it unseen: they wait until a project is shown.
 */
export class SentToTrash {
  private waiting = new Map<string, string>();
  constructor(private host: { covered(): boolean; file(): string | null; say(text: string): void }) {}

  add(id: string, name: string, own: boolean): void {
    this.waiting.set(id, sentToTrashMsg(name, own));
    this.show();
  }

  show(): void {
    if (this.host.covered()) return;
    const all = [...this.waiting];
    this.waiting.clear();
    // The open project has its bar; one taken out meanwhile needs no message.
    for (const [id, text] of all) if (id !== this.host.file() && trashState(id)?.kind === 'trash') this.host.say(text);
  }
}

const isAlone = (r: RestoreResult): r is `alone-${FolderStays}` => r.startsWith('alone-');

export interface TrashBarHost {
  /** The open project's file on Drive; null = none (saved elsewhere, a colleague's shared project). */
  file(): string | null;
  restore(id: string): Promise<RestoreResult>;
  saveAs(): void;
  say(text: string): void;
  errText(e: unknown): string;
  /** The bar went away while it had the focus. */
  left(): void;
  /** Taken out: what waited for it may go. */
  restored(): void;
}

export class TrashBar {
  private bar = document.getElementById('trash-banner')!;
  private text = document.getElementById('trash-text')!;
  private restoreBtn = document.getElementById('trash-restore') as HTMLButtonElement;
  private status = document.getElementById('trash-status')!;
  private said = '';
  /** The files being taken out, and why the last try with a file failed. */
  private busy = new Set<string>();
  private why: { id: string; text: string } | null = null;

  constructor(private host: TrashBarHost) {
    this.restoreBtn.addEventListener('click', () => void this.restore());
    document.getElementById('trash-save')!.addEventListener('click', () => host.saveAs());
  }

  render(): void {
    const id = this.host.file();
    const s = trashState(id);
    if (!id || !s) {
      const had = !this.bar.hidden && this.bar.contains(document.activeElement);
      this.bar.hidden = this.status.hidden = true;
      this.said = '';
      if (this.why && this.why.id === id) this.why = null;
      if (had) this.host.left();
      return;
    }
    const why = s.kind === 'trash' && this.why?.id === id ? this.why.text : '';
    const text = why ? `${why} ${trashText(s)}` : trashText(s);
    const busy = this.busy.has(id);
    const mine = s.kind === 'trash' && s.own;
    if (!mine && document.activeElement === this.restoreBtn) document.getElementById('trash-save')!.focus();
    this.restoreBtn.hidden = !mine;
    // Not `disabled`: the focus would be lost.
    this.restoreBtn.setAttribute('aria-disabled', String(busy));
    this.restoreBtn.textContent = busy ? 'Obnovuji…' : 'Obnovit z koše';
    this.bar.hidden = this.status.hidden = false;
    if (this.text.textContent !== text) this.text.textContent = text;
    this.status.textContent = trashShort(s);
    this.status.title = trashText(s);
    // Being taken out: only that is said, the result when it comes.
    if (busy) return;
    const now = `${id}\n${text}`;
    if (now === this.said) return;
    this.said = now;
    announce(text, { urgent: true });
  }

  private async restore(): Promise<void> {
    const id = this.host.file();
    if (!id || this.busy.has(id)) return;
    this.busy.add(id);
    this.why = null;
    this.render();
    announce('Obnovuji…');
    let why = '';
    let done = '';
    try {
      const r = await this.host.restore(id);
      if (r === 'ok') done = RESTORED_MSG;
      else if (r === 'moved') done = MOVED_MSG;
      else if (isAlone(r)) done = restoredAloneMsg(r.slice('alone-'.length) as FolderStays);
      else if (r !== 'gone') why = RESTORE_WHY[r];
    } catch (e) {
      why = `Obnovit se nepodařilo: ${this.host.errText(e)}`;
    }
    this.busy.delete(id);
    // Another project meanwhile: nothing about this one is said there.
    const here = this.host.file() === id;
    if (why && here) {
      this.why = { id, text: why };
      this.said = ''; // the same reason again is said again
    }
    this.render();
    if (!done) return;
    if (here) this.host.say(done);
    this.host.restored();
  }
}
