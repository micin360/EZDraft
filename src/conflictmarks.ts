/**
 * Conflict markers in the script highlighted (D-064): `⟦druhá verze: …⟧` gets its own look through
 * the CSS Custom Highlight API, like revisions and ScriptNotes – the text and the DOM stay untouched
 * (caret, undo, pagination unaffected), nothing is printed (print uses the text without markers).
 */
import { findMarkers } from './conflicts';
import type { ScriptEditor } from './editor';
import type { Project } from './types';

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};

export class ConflictMarks {
  /** Where the panel put the focus (block id + character range), shown stronger. */
  active: { blockId: string; start: number; end: number } | null = null;

  constructor(private editor: ScriptEditor) {}

  /** Re-highlights every marker of the script (call after rendering / edits, like revisions.paint). */
  paint(p: Project) {
    const reg = registry();
    if (!reg || !HL) return;
    const ranges: Range[] = [];
    for (const b of p.blocks) {
      if (!b.text.includes('⟦') && !b.text.includes('{{')) continue;
      for (const m of findMarkers(b.text)) {
        const r = this.editor.rangeFor(b.id, m.start, m.end);
        if (r && !r.collapsed) ranges.push(r);
      }
    }
    if (ranges.length) {
      const hl = new HL(...ranges);
      hl.priority = 100; // over revision colours
      reg.set('conflict-other', hl);
    } else reg.delete('conflict-other');
    const a = this.active && this.editor.rangeFor(this.active.blockId, this.active.start, this.active.end);
    if (a && !a.collapsed) {
      const hl = new HL(a);
      hl.priority = 101;
      reg.set('conflict-active', hl);
    } else reg.delete('conflict-active');
  }
}
