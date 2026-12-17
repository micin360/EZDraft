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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
