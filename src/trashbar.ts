/**
 * The open project's file is in the Google Drive trash (#731, D-260): a bar under the toolbar that stays until it is
 * solved, and a short word in the status bar. It has a place of its own, so it never replaces another message (a full
 * storage, conflicts) nor waits behind one; said once, not with every save.
 */
import { announce } from './announce';
import { trashState, type RestoreResult, type TrashState } from './cloud/drivetrash';

export function trashText(s: TrashState): string {
  if (s.kind === 'gone') return 'Soubor projektu na Google Disku už nejde najít (byl smazán, nebo k němu tento účet nemá přístup). Projekt máte dál otevřený, uložte ho jinam.';
  const what = s.folder
    ? 'Složka se souborem projektu je na Google Disku v koši. Google ji po 30 dnech smaže i s projektem.'
    : 'Soubor projektu je na Google Disku v koši. Google ho po 30 dnech smaže.';
  const it = s.folder ? 'ji' : 'ho';
  return s.own
    ? `${what} Obnovte ${it}, nebo projekt uložte jinam. Když ${it} obnovíte na webu Disku, hláška zmizí s dalším uložením.`
    : `${what} Patří jinému účtu: požádejte vlastníka, ať ${it} obnoví, nebo projekt uložte jinam. Po obnovení hláška zmizí s dalším uložením.`;
}
export const trashShort = (s: TrashState): string => (s.kind === 'gone' ? '⚠ Soubor na Google Disku chybí' : '⚠ Na Google Disku v koši');

/** Why it is still there. */
export const RESTORE_WHY: Record<Exclude<RestoreResult, 'ok' | 'gone'>, string> = {
  other: 'Obnovit se nepodařilo: soubor patří jinému účtu, může to jen jeho vlastník.',
  above: 'Obnovit se nepodařilo: v koši je složka, kterou EZDraft nemění. Obnovte ji na drive.google.com.',
  still: 'Google Disk obnovení přijal, soubor je ale pořád v koši. Zkuste to za chvíli znovu, nebo ho obnovte na drive.google.com.',
};
export const RESTORED_MSG = 'Projekt už není v koši na Google Disku.';
/** A save of a project that is not open went there. */
export const sentToTrashMsg = (name: string): string =>
  `Změny ${name ? `projektu „${name}“` : 'jednoho projektu'} se odeslaly na Google Disk, jeho soubor je tam ale v koši a Google ho po 30 dnech smaže. Obnovíte ho na drive.google.com.`;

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
  /** The file being taken out, and why the last try with a file failed. */
  private busy: string | null = null;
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
    const busy = this.busy === id;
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
    const now = `${id}\n${text}`;
    if (now === this.said) return;
    this.said = now;
    announce(text, { urgent: true });
  }

  private async restore(): Promise<void> {
    const id = this.host.file();
    if (!id || this.busy) return;
    this.busy = id;
    this.why = null;
    this.render();
    let why = '';
    let done = false;
    try {
      const r = await this.host.restore(id);
      done = r === 'ok';
      if (r !== 'ok' && r !== 'gone') why = RESTORE_WHY[r];
    } catch (e) {
      why = `Obnovit se nepodařilo: ${this.host.errText(e)}`;
    }
    this.busy = null;
    // Another project meanwhile: nothing about this one is said there.
    const here = this.host.file() === id;
    if (why) this.why = { id, text: why };
    this.render();
    if (!done) return;
    if (here) this.host.say(RESTORED_MSG);
    this.host.restored();
  }
}
