// Spelling (#303) in the real ScriptEditor: a replacement is one step of the editor's history (D-140) –
// Zpět / Znovu undo / redo it, a collaborator's change before it is never undone – and only when the
// misspelled word is still there (else nothing changes, no step).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { findMisses, KnownWords } = await import('../src/spell/words');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const texts = (bs: Block[]) => bs.map((b) => `${b.id}:${b.text}`);

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
let changes = 0;
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
const start = [B('s1', 'INT. HOSPDA - NOC', 'scene'), B('a1', 'Petr sedi u okna a pije.'), B('d1', 'Ahoj.', 'dialogue')];
ed.load(start);
await settle();

// The misspellings the panel steps through, from the editor's own text.
const bad = new Set(['HOSPDA', 'sedi']);
const misses = findMisses(ed.getBlocks(), new KnownWords('cs'), (w) => !bad.has(w));
eq('misses found in the editor text', misses.map((m) => [m.blockId, m.start, m.word]), [
  ['s1', 5, 'HOSPDA'],
  ['a1', 5, 'sedi'],
]);

const m = misses[1];
eq('replace: done', ed.replaceText(m.blockId, m.start, m.end, m.word, 'sedí'), true);
eq('replace: the text', ed.getBlocks()[1].text, 'Petr sedí u okna a pije.');
eq('replace: reported as a change (saved like any edit)', changes, 1);
const h = misses[0];
ed.replaceText(h.blockId, h.start, h.end, h.word, 'HOSPODA');
eq('replace: a second word', texts(ed.getBlocks()), ['s1:INT. HOSPODA - NOC', 'a1:Petr sedí u okna a pije.', 'd1:Ahoj.']);
ed.undo();
eq('Zpět: the last replacement undone', texts(ed.getBlocks()), ['s1:INT. HOSPDA - NOC', 'a1:Petr sedí u okna a pije.', 'd1:Ahoj.']);
ed.undo();
eq('Zpět: the first one too (one step each)', texts(ed.getBlocks()), texts(start));
ed.redo();
ed.redo();
eq('Znovu: both again', texts(ed.getBlocks()), ['s1:INT. HOSPODA - NOC', 'a1:Petr sedí u okna a pije.', 'd1:Ahoj.']);

// Stale: the text changed meanwhile – nothing done, no step.
const before = changes;
eq('stale: another word at the place = refused', ed.replaceText('a1', 5, 9, 'sedi', 'sedí'), false);
eq('stale: outside the text = refused', ed.replaceText('a1', 40, 44, 'xxxx', 'y'), false);
eq('stale: an element no longer there = refused', ed.replaceText('gone', 0, 1, 'x', 'y'), false);
eq('stale: no change reported', changes, before);
ed.undo();
eq('stale: Zpět undoes the last real replacement, not a refused one', ed.getBlocks()[0].text, 'INT. HOSPDA - NOC');

// A collaborator's change, then my replacement: Zpět undoes only mine.
ed.redo();
ed.applyExternal(
  ed.getBlocks().map((b) => (b.id === 'd1' ? { ...b, text: 'Ahoj, Jano.' } : b)),
  true,
);
eq('collaborator: then my replacement', ed.replaceText('a1', 19, 23, 'pije', 'píše'), true);
ed.undo();
eq('collaborator: Zpět undoes only my replacement, theirs stays', texts(ed.getBlocks()), ['s1:INT. HOSPODA - NOC', 'a1:Petr sedí u okna a pije.', 'd1:Ahoj, Jano.']);

// A collaborator's change after my replacement: Zpět undoes mine on the text as it is now, theirs stays.
ed.redo();
eq('collaborator after: my replacement again', ed.getBlocks()[1].text, 'Petr sedí u okna a píše.');
ed.applyExternal(
  ed.getBlocks().map((b) => (b.id === 'a1' ? { ...b, text: 'Petr sedí u okna a píše dopis.' } : b)),
  true,
);
ed.undo();
eq('collaborator after: Zpět undoes my word, their added words stay', ed.getBlocks()[1].text, 'Petr sedí u okna a pije dopis.');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
