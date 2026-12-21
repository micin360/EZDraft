// Element types in the real ScriptEditor (#297, D-150): Ctrl/⌘+7…9 set shot / general / act break on the
// element at the caret, the text stays, each change is one Zpět / Znovu step (D-140), the type is data;
// a parenthetical gets its brackets and loses them again; Enter's next type and Tab from the new types.
import { settle } from './dom-setup';
import type { Block, ElementType } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor, ENTER_NEXT } = await import('../src/editor');
const { NEW_ELEMENTS } = await import('../src/types');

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
const start: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
  { id: 'a1', type: 'action', text: 'detail ruky' },
  { id: 'a2', type: 'action', text: 'tiše' },
];
ed.load(start);
await settle();
const shape = () => ed.getBlocks().map((b) => [b.id, b.type, b.text]);
const press = (digit: number) => root.dispatchEvent(new KeyboardEvent('keydown', { key: String(digit), code: `Digit${digit}`, ctrlKey: true, bubbles: true, cancelable: true }));

ed.focusBlock('a1');
press(7);
eq('Ctrl+7: shot, text kept', shape()[1], ['a1', 'shot', 'detail ruky']);
eq('… the type is data on the element (data-type)', root.querySelector<HTMLElement>('[data-id="a1"]')?.dataset.type, 'shot');
press(8);
eq('Ctrl+8: general', shape()[1], ['a1', 'general', 'detail ruky']);
press(9);
eq('Ctrl+9: act break', shape()[1], ['a1', 'act', 'detail ruky']);
ed.undo();
eq('Zpět: general again', shape()[1], ['a1', 'general', 'detail ruky']);
ed.undo();
ed.undo();
eq('Zpět ×3: the start', shape(), start.map((b) => [b.id, b.type, b.text]));
ed.redo();
ed.redo();
ed.redo();
eq('Znovu ×3: act break again', shape()[1], ['a1', 'act', 'detail ruky']);
eq('the editor told the app (autosave)', changes > 0, true);

// A parenthetical: brackets added, removed when it becomes something else (the text itself stays).
ed.focusBlock('a2');
press(4);
eq('Ctrl+4: parenthetical in brackets', shape()[2], ['a2', 'parenthetical', '(tiše)']);
press(7);
eq('… Ctrl+7: a shot without the brackets', shape()[2], ['a2', 'shot', 'tiše']);
ed.undo();
eq('… Zpět: the parenthetical with its brackets', shape()[2], ['a2', 'parenthetical', '(tiše)']);

// The replaced script keeps the new types (a load from a file, a collaborator's change).
ed.load([{ id: 'x', type: 'act', text: 'AKT 2' }, { id: 'y', type: 'general', text: 'Titulek' }]);
await settle();
eq('load keeps the new types', ed.getBlocks().map((b) => b.type), ['act', 'general']);

const next = (t: ElementType) => ENTER_NEXT[t];
eq('Enter after: shot → action, general → general, act break → scene', NEW_ELEMENTS.map(next), ['action', 'general', 'scene']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
