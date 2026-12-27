import { holdsHere } from './askdelete';
import { notify } from './fileio';
import { iso } from './shorttext';
import { sameContent } from './local/merge';
import type { Project } from './types';

export interface MergeFailedHost {
  ask(message: string, labels?: { ok: string; cancel: string }): Promise<boolean>;
  /** The name of the project in the window. */
  name(): string;
  /** What the window holds now (may throw: what is shown could be broken by the merge). */
  content(): Project;
  /** What is being written in a field goes into the project now (some fields write it only when left). */
  commit(): void;
  saveAs(): Promise<unknown>;
  /** Opens the project from Drive again (it asks `discard` before the window is left); what is written and not sent stays. */
  reopen(fileId: string, name: string): Promise<unknown>;
}

/**
 * A merge with Drive could not be shown (D-096): the window is an unsaved project now. Offered: open the
 * project again from Drive (with the merge), or keep this version elsewhere (Save as), or later. When the
 * window has work the merged version lacks (`differs`), that is said and Save as comes first (G4 Z5).
 */
export class MergeFailed {
  /** What the window held when the user agreed to discard it; only while the project is being opened again. */
  private agreed: Project | null = null;
  /** Something was typed since that question – also what is still only in its field. */
  private typed = false;

  constructor(private h: MergeFailedHost) {}

  async offer(fileId: string, differs: boolean): Promise<void> {
    const { h } = this;
    const name = h.name() || 'Projekt';
    const here = holdsHere(notify); // (#775)
    // Written in a field and not in the project yet: the merged version lacks it.
    const before = this.read();
    try {
      h.commit();
    } catch {
      differs = true; // (what is shown could be broken by the merge: offered all the same)
    }
    if (!this.unchanged(before)) differs = true;
    if (differs) {
      const keep = await h.ask(
        `Změny z jiného zařízení se do projektu „${iso(name)}“ nepodařilo zobrazit. Aby se na Google Disku nic nepřepsalo, je projekt v tomto okně odpojený a neuložený; sloučená verze se na Disk odešle.\n\nV tomto okně je ale i text, který ve sloučené verzi chybí (napsaný naposledy). Uložit verzi z tohoto okna jinam, aby se neztratil?`,
        { ok: 'Uložit jako…', cancel: 'Ne' },
      );
      if (!here()) return;
      if (keep) return void (await h.saveAs());
      await this.reopen(fileId, name, 'Otevřít projekt znovu z Google Disku (se sloučenými změnami)? Text, který je jen v tomto okně, se tím zahodí.', 'Později');
      return;
    }
    const opened = await this.reopen(
      fileId,
      name,
      `Změny z jiného zařízení se do projektu „${iso(name)}“ nepodařilo zobrazit. Aby se na Google Disku nic nepřepsalo, je projekt v tomto okně odpojený a neuložený; sloučená verze se na Disk odešle.\n\nOtevřít projekt znovu z Google Disku (se sloučenými změnami)?`,
      'Ne',
    );
    if (!opened && !here()) return;
    if (!opened && (await h.ask('Uložit verzi z tohoto okna jinam (Soubor → Uložit jako)?', { ok: 'Uložit jako…', cancel: 'Později' })) && here()) await h.saveAs();
  }

  /** Asked and opened again; false = the user does not want it. */
  private async reopen(fileId: string, name: string, question: string, cancel: string): Promise<boolean> {
    // As it is when asked about (a copy: the project shown is changed in place).
    const seen = this.read();
    const typing = () => void (this.typed = true);
    this.typed = false;
    const here = holdsHere(notify);
    document.addEventListener('input', typing, true);
    try {
      if (!(await this.h.ask(question, { ok: 'Otevřít znovu z Disku', cancel }))) return false;
      if (!here()) return true; // (nothing more to offer)
      this.agreed = seen;
      await this.h.reopen(fileId, name);
    } finally {
      this.agreed = null;
      document.removeEventListener('input', typing, true);
    }
    return true;
  }

  /** A copy of what the window holds; null = it can't be read. */
  private read(): Project | null {
    try {
      return structuredClone(this.h.content());
    } catch {
      return null;
    }
  }

  private unchanged(since: Project | null): boolean {
    const now = this.read();
    return !!since && !!now && sameContent(since, now);
  }

  /**
   * Before an unsaved project is left: may its content be discarded? Not asked again when the user has just agreed
   * to it and the window has not changed since the question (#680).
   */
  async discard(): Promise<boolean> {
    if (!this.typed && this.unchanged(this.agreed)) return true;
    return this.h.ask('Projekt není uložený. Opravdu ho chcete zavřít?');
  }
}
