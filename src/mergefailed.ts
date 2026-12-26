import { iso } from './shorttext';
import { sameContent } from './local/merge';
import type { Project } from './types';

export interface MergeFailedHost {
  ask(message: string, labels?: { ok: string; cancel: string }): Promise<boolean>;
  /** The name of the project in the window. */
  name(): string;
  /** What the window holds now. */
  content(): Project;
  saveAs(): Promise<unknown>;
  /** Opens the project from Drive again (it asks `discard` before the window is left). */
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

  constructor(private h: MergeFailedHost) {}

  async offer(fileId: string, differs: boolean): Promise<void> {
    const { h } = this;
    const name = h.name() || 'Projekt';
    if (differs) {
      const keep = await h.ask(
        `Změny z jiného zařízení se do projektu „${iso(name)}“ nepodařilo zobrazit. Aby se na Google Disku nic nepřepsalo, je projekt v tomto okně odpojený a neuložený; sloučená verze se na Disk odešle.\n\nV tomto okně je ale i text, který ve sloučené verzi chybí (napsaný naposledy). Uložit verzi z tohoto okna jinam, aby se neztratil?`,
        { ok: 'Uložit jako…', cancel: 'Ne' },
      );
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
    if (!opened && (await h.ask('Uložit verzi z tohoto okna jinam (Soubor → Uložit jako)?', { ok: 'Uložit jako…', cancel: 'Později' }))) await h.saveAs();
  }

  /** Asked and opened again; false = the user does not want it. */
  private async reopen(fileId: string, name: string, question: string, cancel: string): Promise<boolean> {
    // As it is when asked about (a copy: the project shown is changed in place).
    const seen = structuredClone(this.h.content());
    if (!(await this.h.ask(question, { ok: 'Otevřít znovu z Disku', cancel }))) return false;
    this.agreed = seen;
    try {
      await this.h.reopen(fileId, name);
    } finally {
      this.agreed = null;
    }
    return true;
  }

  /**
   * Before an unsaved project is left: may its content be discarded? Not asked again when the user has just agreed
   * to it and the window has not changed since the question (#680).
   */
  async discard(): Promise<boolean> {
    if (this.agreed && sameContent(this.agreed, this.h.content())) return true;
    return this.h.ask('Projekt není uložený. Opravdu ho chcete zavřít?');
  }
}
