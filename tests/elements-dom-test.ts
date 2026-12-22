// Element types in the real ScriptEditor (#297, D-153): Ctrl/⌘+7…9 set shot / general / act break on the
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

// Tab / Shift+Tab and Enter in the real editor (G4).
const key = (k: string, o: KeyboardEventInit = {}) => root.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...o }));
const atEnd = (id: string) => {
  ed.focusBlock(id);
  const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const t = el.firstChild ?? el;
  window.getSelection()!.collapse(t, t.textContent?.length ?? 0);
};
for (const t of NEW_ELEMENTS) {
  ed.load([{ id: 'p', type: t, text: 'Text' }]);
  await settle();
  ed.focusBlock('p');
  key('Tab');
  const tab = ed.getBlocks()[0].type;
  ed.load([{ id: 'p', type: t, text: 'Text' }]);
  await settle();
  ed.focusBlock('p');
  key('Tab', { shiftKey: true });
  const back = ed.getBlocks()[0].type;
  eq(`${t}: Tab and Shift+Tab → action`, [tab, back], ['action', 'action']);
  ed.load([{ id: 'p', type: t, text: 'Text' }]);
  await settle();
  atEnd('p');
  key('Enter');
  eq(`${t}: Enter at the end → a new element of the next type`, ed.getBlocks().map((b) => [b.type, b.text]), [[t, 'Text'], [ENTER_NEXT[t], '']]);
  ed.load([{ id: 'p', type: t, text: '' }]);
  await settle();
  ed.focusBlock('p');
  key('Enter');
  eq(`${t}: Enter in an empty one changes its type`, ed.getBlocks().map((b) => b.type), [t === 'act' ? 'scene' : 'action']);
}

// The type bar (elementbar.ts): „Další ▾“ pressed while the caret's type is folded in it.
{
  const { elementBar } = await import('../src/elementbar');
  const bar = document.createElement('div');
  const group = document.createElement('div');
  bar.append(group);
  document.body.append(bar);
  const picked: string[] = [];
  const eb = elementBar(group, bar, (t) => picked.push(t), () => {});
  const btn = (t: string) => group.querySelector<HTMLElement>(`[data-type="${t}"]`)!;
  const more = group.querySelector<HTMLElement>('.el-more')!;
  eq('nine buttons with the shortcut in the tooltip', [group.querySelectorAll('[data-type]').length >= 9, btn('act').title], [true, 'Nový akt (Ctrl/⌘+9)']);
  btn('act').hidden = true;
  more.hidden = false;
  eb.setCurrent('act');
  eq('the type at the caret folded: „Další ▾“ pressed, its own button not', [more.getAttribute('aria-pressed'), btn('act').getAttribute('aria-pressed')], ['true', 'true']);
  eb.setCurrent('scene');
  eq('a shown type: „Další ▾“ not pressed', [more.getAttribute('aria-pressed'), btn('scene').getAttribute('aria-pressed')], ['false', 'true']);
  btn('shot').click();
  eq('a button sets its type', picked, ['shot']);
  bar.remove();
}

const next = (t: ElementType) => ENTER_NEXT[t];
eq('Enter after: shot → action, general → general, act break → scene', NEW_ELEMENTS.map(next), ['action', 'general', 'scene']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
