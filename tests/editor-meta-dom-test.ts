// A deleted plot line never comes back to a scene by Zpět / Znovu (#195): the line is deleted outside
// the script's history (not a step), so its id is forgotten in the history's snapshots too – the older
// steps still undo everything else. The scene's line itself is a step ('step', #193). The real
// ScriptEditor in a DOM. The app's modules are imported after the DOM is installed.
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
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a' },
  { id: 'x1', type: 'action', text: 'Jana čeká.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
];
ed.load(blocks);
await settle();
const color = (id: string) => ed.getBlocks().find((b) => b.id === id)?.color;

ed.setMeta('s1', { color: 'd' }, 'step'); // step X (s1 = a)
ed.setMeta('s2', { color: 'c' }, 'step'); // step Y (s1 = d, s2 = none)
eq('the lines set', [color('s1'), color('s2')], ['d', 'c']);
ed.setMeta('s1', { color: '' }); // the line d deleted (not a step)
ed.forgetColor('d');
ed.undo(); // back to Y
eq('a deleted line: undo never gives it back to the scene', [color('s1'), color('s2')], [undefined, undefined]);
ed.undo(); // back to X
eq('a deleted line: older steps still undo', color('s1'), 'a');
ed.redo();
ed.redo();
eq('a deleted line: redo never gives it back either', [color('s1'), color('s2')], [undefined, 'c']);
// Another line's id is untouched.
ed.forgetColor('zz');
ed.undo();
eq('forgetting a line no scene had changes nothing', color('s2'), undefined);

// #193: a change from the conflict panel – text, synopsis and colour (one emptied) as ONE step: Zpět gives
// all of it back, Znovu all of it again (the meta is never set before the step is recorded).
{
  const r2 = document.createElement('div');
  r2.contentEditable = 'true';
  document.body.append(r2);
  const e2 = new ScriptEditor(r2, { change: () => {}, caret: () => {} });
  e2.load([
    { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a', synopsis: 'Setkání' },
    { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  ]);
  await settle();
  const all = () => e2.getBlocks().map((b) => [b.id, b.text, b.synopsis ?? '', b.color ?? '']);
  const was = all();
  e2.replaceBlocks([
    { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC' },
    { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC', synopsis: 'Útěk', color: 'b' },
  ], undefined, true);
  const now = all();
  eq('the panel\'s change: text, synopsis and colour exactly (emptied ones too)', now, [['s1', 'INT. KAVÁRNA - NOC', '', ''], ['s2', 'EXT. NÁBŘEŽÍ - NOC', 'Útěk', 'b']]);
  e2.undo();
  eq('… one Zpět gives all of it back (the meta too)', all(), was);
  e2.redo();
  eq('… Znovu all of it again', all(), now);
  // Without exactMeta (reordering scenes …) an emptied synopsis / colour is kept, as before.
  e2.replaceBlocks([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC' }, { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' }]);
  eq('replaceBlocks without exactMeta keeps the meta', all()[1], ['s2', 'EXT. NÁBŘEŽÍ - NOC', 'Útěk', 'b']);
  e2.undo();
  // Only the meta changed (no text): still one step; then a scene deleted and a new one added.
  const before = all();
  e2.replaceBlocks([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC', synopsis: 'Ráno', color: 'c' }, { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC', synopsis: 'Útěk', color: 'b' }], undefined, true);
  eq('meta only: set', all()[0], ['s1', 'INT. KAVÁRNA - NOC', 'Ráno', 'c']);
  e2.replaceBlocks([{ id: 's3', type: 'scene', text: 'INT. BYT - NOC', synopsis: 'Nová' }, { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC', synopsis: 'Ráno', color: 'c' }], undefined, true);
  eq('a scene deleted (s2) and a new one (s3)', all(), [['s3', 'INT. BYT - NOC', 'Nová', ''], ['s1', 'INT. KAVÁRNA - NOC', 'Ráno', 'c']]);
  e2.undo();
  eq('… Zpět: the deleted scene back with its synopsis and colour, the new one gone', all(), [['s1', 'INT. KAVÁRNA - NOC', 'Ráno', 'c'], ['s2', 'EXT. NÁBŘEŽÍ - NOC', 'Útěk', 'b']]);
  e2.undo();
  eq('… Zpět again: the meta-only step undone, the earlier one untouched', all(), before);
  // A block id coming back later (without meta) never revives an old synopsis.
  e2.replaceBlocks([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC' }], undefined, true);
  e2.replaceBlocks([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - NOC' }, { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' }]);
  eq('a block gone in an exact change keeps no meta to come back with', all()[1], ['s2', 'EXT. NÁBŘEŽÍ - NOC', '', '']);
}

// ------------------------------------------------------------------ Ctrl+Z / Y by the layout's letter (D-134)
{
  ed.setMeta('s1', { color: 'e' }, 'step');
  const press = (key: string, code: string, o: KeyboardEventInit = {}) => root.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true, ...o }));
  press('z', 'KeyY'); // Czech QWERTZ: the key labelled Z sits where QWERTY has Y
  const afterZ = color('s1');
  press('y', 'KeyZ'); // … and the one labelled Y where QWERTY has Z
  eq('Czech QWERTZ: the key labelled Z undoes, the one labelled Y redoes (D-134)', [afterZ !== 'e', color('s1')], [true, 'e']);
  press('я', 'KeyZ'); // Russian: no Latin letter – the physical key
  eq('Russian layout: Ctrl + the key at Z undoes', color('s1') !== 'e', true);
  press('н', 'KeyY');
  eq('… and the key at Y redoes', color('s1'), 'e');
  press('ż', 'KeyZ', { altKey: true }); // Polish AltGr (Ctrl+Alt): a letter typed, never a shortcut
  eq('AltGr + Z (ż): nothing undone', color('s1'), 'e');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
