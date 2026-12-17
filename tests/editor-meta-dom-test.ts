// The plot line of a scene is a step of the script's history (#195): chosen on the Nástěnka or in the
// panel of scenes (setMeta undoable), Ctrl+Z / ↶ takes it back and Ctrl+Y / ↷ brings it again; a choice of
// the same line is no step; a synopsis is never a step (its field has its own undo) and an undo of another
// step never takes a synopsis typed since back; read-only = no step. The real ScriptEditor in a DOM.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
let changes = 0;
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a', synopsis: 'Čekání' },
  { id: 'x1', type: 'action', text: 'Jana čeká.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
];
ed.load(blocks);
await settle();
const color = (id: string) => ed.getBlocks().find((b) => b.id === id)?.color;
const syn = (id: string) => ed.getBlocks().find((b) => b.id === id)?.synopsis;

ed.setMeta('s1', { color: 'c' }, true);
eq('a chosen line is set', color('s1'), 'c');
ed.undo();
eq('undo: the scene’s line back', color('s1'), 'a');
ed.redo();
eq('redo: the chosen line again', color('s1'), 'c');
ed.undo();
ed.setMeta('s2', { color: 'b' }, true);
ed.setMeta('s2', { color: 'b' }, true); // the same line again: no second step
ed.undo();
eq('undo of a line on a scene without one: none again (one step for the same choice twice)', [color('s2'), color('s1')], [undefined, 'a']);
ed.setMeta('s1', { color: undefined }, true);
eq('„Bez linky“ clears it', color('s1'), undefined);
ed.undo();
eq('undo of „Bez linky“: the line back', color('s1'), 'a');

// A synopsis is never a step, and an undo of a line never takes back a synopsis typed since.
ed.setMeta('s2', { color: 'd' }, true);
ed.setMeta('s1', { synopsis: 'Čekání na Janu' });
ed.undo();
eq('undo of the line: the synopsis typed since stays', [color('s2'), syn('s1')], [undefined, 'Čekání na Janu']);
// Not undoable (another device's change, a deleted line clearing its scenes): no step.
ed.setMeta('s1', { color: 'b' });
ed.undo();
eq('a change without undoable is no step (nothing left to undo here)', color('s1'), 'b');

// A plot line deleted (not a step): undoing an older step never brings it back to a scene.
ed.setMeta('s1', { color: 'a' });
ed.setMeta('s1', { color: 'd' }, true); // step X (s1 = a)
ed.setMeta('s2', { color: 'c' }, true); // step Y (s1 = d, s2 = none)
ed.setMeta('s1', { color: '' }); // the line d deleted
ed.forgetColor('d');
ed.undo(); // back to Y
eq('a deleted line: undo never gives it back to the scene', [color('s1'), color('s2')], [undefined, undefined]);
ed.undo(); // back to X
eq('a deleted line: older steps still undo', color('s1'), 'a');

// Undo of a line of a scene whose synopsis was typed since: the synopsis stays.
ed.setMeta('s1', { color: 'b' }, true);
ed.setMeta('s1', { synopsis: 'Nová synopse' });
ed.undo();
eq('undo of a scene’s line: its synopsis typed since stays', [color('s1'), syn('s1')], ['a', 'Nová synopse']);

// Read-only (a viewer): no step is recorded.
root.contentEditable = 'false';
ed.setMeta('s1', { color: 'c' }, true);
root.contentEditable = 'true';
ed.undo();
eq('read-only: no step', color('s1'), 'c');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
