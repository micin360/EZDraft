/**
 * Conflict markers in the script highlighted (D-064): `⟦druhá verze: …⟧` gets its own look through
 * the CSS Custom Highlight API, like revisions and ScriptNotes – the text and the DOM stay untouched
 * (caret, undo, pagination unaffected), nothing is printed (print uses the text without markers).
 */
import { findMarkers } from './conflicts';
import type { ScriptEditor } from './editor';
import type { Project } from './types';
import { canHighlight, dropHighlight, setHighlight } from './highlights';

export class ConflictMarks {
  /** Where the panel put the focus (block id + character range), shown stronger. */
  active: { blockId: string; start: number; end: number } | null = null;

  constructor(private editor: ScriptEditor) {}

  /** Re-highlights every marker of the script (call after rendering / edits, like revisions.paint). */
  paint(p: Project) {
    if (!canHighlight()) return;
    const ranges: Range[] = [];
    for (const b of p.blocks) {
      if (!b.text.includes('⟦') && !b.text.includes('{{')) continue;
      for (const m of findMarkers(b.text)) {
        const r = this.editor.rangeFor(b.id, m.start, m.end);
        if (r && !r.collapsed) ranges.push(r);
      }
    }
    if (ranges.length) setHighlight('conflict-other', ranges, 100); // over revision colours
    else dropHighlight('conflict-other');
    const a = this.active && this.editor.rangeFor(this.active.blockId, this.active.start, this.active.end);
    if (a && !a.collapsed) setHighlight('conflict-active', [a], 101);
    else dropHighlight('conflict-active');
  }
}
