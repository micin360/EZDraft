// The scene breakdown in a DOM (#349, D-171): the real ScriptEditor in the breakdown mode – a category key
// tags the selection (or the word at the caret) as one step of the script's Zpět / Znovu, the script is not
// typed into (keys, Tab, Enter, Ctrl+digits, paste), Esc ends the mode; the context menu's items; the panel
// (items by category, the mode's keys, suggestions confirmed only, duplicates merged, removing from a scene).
// The script's text never changes. The app's modules are imported after the DOM is installed.
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { BreakdownMode } = await import('../src/breakdownmarks');
const { SceneBreakdown } = await import('../src/breakdown');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { allCats, applyBdStep, bdEntries, diffBd } = await import('../src/breakdowntags');
const { newEntity } = await import('../src/bible');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. GARÁŽ - NOC' },
  { id: 'a1', type: 'action', text: 'Petr nastartuje auto. Na zemi leží pistole.' },
  { id: 'c1', type: 'character', text: 'PETR' },
  { id: 'd1', type: 'dialogue', text: 'Jedeme.' },
]);
const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
ed.load(p.blocks);
await settle();
const scenes = () => getScenes(ed.getBlocks());
const text = () => ed.getBlocks().map((b) => b.text).join('\n');
const original = text();

let ro = false;
const said: string[] = [];
let panelOpen = false;
/** The scene with the caret. */
let cur = 0;
// The step as the app records it (main.ts bdStep): a side-only step of the script's history.
const step = (f: (q: Project) => boolean) => {
  if (ro) return false;
  const before = bdEntries(p);
  if (!f(p)) return false;
  const s = diffBd(before, bdEntries(p));
  if (!s) return false;
  ed.recordSide({ undo: () => void applyBdStep(p, s, 'undo'), redo: () => void applyBdStep(p, s, 'redo') });
  bd.refresh(true);
  return true;
};
const mode = new BreakdownMode({
  editor: ed,
  project: () => p,
  scenes,
  readOnly: () => ro,
  step,
  say: (t) => said.push(t),
  modeChanged: (on) => {
    if (on && !bd.isOpen) bd.open(true);
    else bd.refresh(true);
  },
  panelOpen: () => panelOpen,
});
const panel = document.createElement('div');
document.body.append(panel);
const exported: unknown[] = [];
const bd = new SceneBreakdown(panel, {
  project: () => p,
  scenes,
  currentScene: () => cur,
  step,
  openInBible: () => {},
  showPanel: (o) => {
    panelOpen = o;
    if (!o) mode.set(false);
  },
  readOnly: () => ro,
  say: (t) => said.push(t),
  modeActive: () => mode.active,
  toggleMode: () => mode.toggle(),
  tag: (id) => mode.tag(id),
  exportSheet: (k, id) => exported.push([k, id]),
  prompt: async () => 'Drony',
});

const select = (blockId: string, start: number, end: number) => {
  const r = ed.rangeFor(blockId, start, end)!;
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
const key = (code: string, k: string, mods: Partial<KeyboardEventInit> = {}) => {
  const e = new KeyboardEvent('keydown', { code, key: k, bubbles: true, cancelable: true, ...mods });
  (window.getSelection()?.anchorNode?.parentElement ?? root).dispatchEvent(e);
  return e.defaultPrevented;
};
const a1 = 'Petr nastartuje auto. Na zemi leží pistole.';

// ---- the mode
mode.set(true);
eq('the mode opens the panel and marks the script', [bd.isOpen, root.classList.contains('bd-mode')], [true, true]);
eq('the panel shows the categories with their keys', [...panel.querySelectorAll('.bd-key-btn kbd')].slice(0, 2).map((k) => k.textContent), ['1', '2']);
select('a1', a1.indexOf('auto'), a1.indexOf('auto') + 4);
eq('key 7 (Vozidla) is taken by the mode', key('Digit7', '7'), true);
eq('the selection is tagged: a new item in the Bible with the category, a mark', [p.bible.entities.map((e) => [e.name, e.bd]), p.bible.marks?.map((m) => m.quote)], [[['Auto', 'vehicles']], ['auto']]);
eq('the script’s text is unchanged', text(), original);
eq('the notice says what happened and how to undo', said.pop()?.includes('Vozidla'), true);
select('a1', a1.indexOf('auto'), a1.indexOf('auto') + 4);
key('KeyZ', 'z');
eq('the same text with another key moves its item to that category (no second mark)', [p.bible.entities[0].bd, p.bible.marks?.length, said.pop()?.includes('přesunuta do kategorie Zbraně')], ['weapons', 1, true]);
ed.undo();
eq('… one step of Zpět', p.bible.entities[0].bd, 'vehicles');
// The word at the caret
const pi = a1.indexOf('pistole') + 2;
select('a1', pi, pi);
key('KeyZ', 'z');
eq('a bare caret tags its word (Z = Zbraně)', p.bible.marks?.map((m) => [m.quote, p.bible.entities.find((e) => e.id === m.entityId)?.bd]), [['auto', 'vehicles'], ['pistole', 'weapons']]);
ed.undo();
// A Czech QWERTZ keyboard: the key labelled Z is the QWERTY Y (e.key „z“, e.code KeyY); digits with Shift, the numpad
select('a1', pi, pi);
key('KeyY', 'z');
eq('Czech layout: the typed letter Z is Zbraně (not the place of the key)', p.bible.marks?.map((m) => m.quote), ['auto', 'pistole']);
ed.undo();
select('a1', pi, pi);
key('Numpad9', '9');
eq('the numpad digit 9 is Speciální efekty', p.bible.entities.find((e) => e.id === p.bible.marks?.[1]?.entityId)?.bd, 'sfx');
ed.undo();
select('a1', pi, pi);
key('KeyZ', 'y');
eq('… and the key typing Y (QWERTY Z) is no category', p.bible.marks?.length, 1);
key('KeyZ', 'z');
// More elements selected: refused, nothing tagged
{
  const r = document.createRange();
  r.setStart(ed.blockEl('a1')!.firstChild!, 0);
  r.setEnd(ed.blockEl('d1')!.firstChild!, 3);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  key('Digit3', '3');
  eq('a selection over more elements is refused with a notice', [p.bible.marks?.length, said.pop()?.includes('jen v jednom odstavci')], [2, true]);
}
// Typing is blocked
select('a1', 0, 0);
eq('a letter that is no category key is not typed', [key('KeyQ', 'q'), text()], [true, original]);
eq('Enter, Tab and Backspace do nothing', [key('Enter', 'Enter'), key('Tab', 'Tab'), key('Backspace', 'Backspace'), text()], [true, true, true, original]);
eq('Ctrl+digit (element type) and Ctrl+V / Ctrl+X are blocked', [key('Digit3', '3', { ctrlKey: true }), key('KeyV', 'v', { ctrlKey: true }), key('KeyX', 'x', { ctrlKey: true }), ed.getBlocks()[1].type], [true, true, true, 'action']);
eq('Ctrl+Shift chords that edit the script (odkladiště Ctrl+Shift+E, alternatives Ctrl+Shift+.) are blocked', [key('KeyE', 'E', { ctrlKey: true, shiftKey: true }), key('Period', '>', { ctrlKey: true, shiftKey: true }), text()], [true, true, original]);
eq('arrows, Ctrl+C and Ctrl+K pass', [key('ArrowRight', 'ArrowRight'), key('KeyC', 'c', { ctrlKey: true }), key('KeyK', 'k', { ctrlKey: true })], [false, false, false]);
const bi = new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true });
root.querySelector('[data-id="a1"]')!.dispatchEvent(bi);
eq('beforeinput (IME, a software keyboard) is blocked', bi.defaultPrevented, true);
// Undo / redo of a tag: one step of the script's history each
ed.undo();
eq('Zpět removes the last mark', p.bible.marks?.map((m) => m.quote), ['auto']);
ed.redo();
eq('Znovu brings it back', p.bible.marks?.length, 2);
// Text before the first scene, read-only
eq('Esc ends the mode', [key('Escape', 'Escape'), mode.active, root.classList.contains('bd-mode')], [true, false, false]);
eq('outside the mode a letter is typed as before (not blocked by the mode)', key('KeyQ', 'q'), false);

// ---- the context menu's items
select('a1', a1.indexOf('auto') + 1, a1.indexOf('auto') + 1);
const items = mode.menuItems(ed.selectionAnchor());
eq('context menu: „Označit pro rozpis“ with every category, removing the mark under the caret', [items[0].label, items[0].submenu!.length === allCats(p.bible).length, items[1]?.label.startsWith('Odebrat značku rozpisu „auto“')], ['Označit pro rozpis', true, true]);
items[1].action!();
eq('the mark removed, the item stays in the Bible', [p.bible.marks?.map((m) => m.quote), p.bible.entities.length], [['pistole'], 2]);
ed.undo();
// #541: a right-click on a mark drawn in the script, without a selection – its removal (the app's menu).
{
  const at = a1.indexOf('auto') + 1;
  const wasOpen = panelOpen;
  panelOpen = false;
  eq('#541 marks not drawn (mode off, panel closed): nothing – the native menu stays', mode.menuItemsAt('a1', at), []);
  mode.set(true);
  const its = mode.menuItemsAt('a1', at);
  eq('#541 in the mode, on the marked word: removing its mark', its.map((i) => i.label.startsWith('Odebrat značku rozpisu „auto“')), [true]);
  eq('#541 … on a word without a mark: nothing (the native menu)', mode.menuItemsAt('a1', 1), []);
  its[0].action!();
  eq('#541 … the item removes the mark', p.bible.marks?.map((m) => m.quote), ['pistole']);
  ed.undo();
  mode.set(false);
  panelOpen = true;
  eq('#541 the panel open (marks drawn): the removal too', [mode.active, mode.menuItemsAt('a1', at).length], [false, 1]);
  panelOpen = wasOpen;
  const { readProjectFile } = await import('./css-util');
  const main = readProjectFile('src/main.ts');
  eq('#541 main.ts: the script\'s right-click without a selection asks for the marks at the clicked place', /const bdItems = bdId && at \? bdMode\.menuItemsAt\(bdId, at\.offset\) : \[\];\s*if \(bdItems\.length\) \{\s*e\.preventDefault\(\);/.test(main), true);
  // After the manual test: Shift + the right button first extends the selection to the click – the native menu
  // must come before the selection's menu is even looked at (D-129: Shift = the native menu anywhere).
  eq('#541 main.ts: Shift + right-click in the script – the native menu first, before any selection', /\$\('#script'\)\.addEventListener\('contextmenu', \(e\) => \{\s*if \(e\.shiftKey\) return;\s*const sel = window\.getSelection\(\);/.test(main), true);
}

// ---- the panel
bd.refresh(true);
const sections = () => [...panel.querySelectorAll('.bd-cats h3')].map((h) => h.textContent);
eq('the panel: items by category (cast from the cue, a vehicle and a weapon marked)', sections(), ['Vozidla (1)', 'Zbraně (1)']);
p.bible.entities.push(newEntity('character', 'Petr', { aliases: ['PETR'] }));
bd.refresh(true);
eq('… the character of the cue once it is in the Bible', sections(), ['Postavy (1)', 'Vozidla (1)', 'Zbraně (1)']);
// Suggestions: shown, nothing marked until confirmed
p.blocks = ed.getBlocks();
const sugBtn = [...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Navrhnout značky ve scéně');
eq('nothing to suggest (both words marked): said', [sugBtn?.click(), said.pop()?.includes('nic dalšího')], [undefined, true]);
ed.undo(); // the pistol's mark gone
ed.undo(); // the car's mark gone
bd.refresh(true);
[...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Navrhnout značky ve scéně')!.click();
const rows = [...panel.querySelectorAll('.bd-sugg-list li')].map((li) => li.textContent);
eq('suggestions listed (the car first, by the text), nothing marked yet', [rows[0]?.includes('„auto“'), rows.some((r) => r?.includes('„pistole“')), p.bible.marks], [true, true, undefined]);
const boxes = [...panel.querySelectorAll<HTMLInputElement>('.bd-sugg-list input')];
eq('dictionary suggestions start unchecked, with a hint (owner after G4)', [boxes.some((b) => b.checked), !!panel.querySelector('.bd-sugg-hint')], [false, true]);
[...panel.querySelectorAll('.bd-sugg-list li')].find((li) => li.textContent?.includes('„pistole“'))!.querySelector('input')!.click(); // check the pistol only
[...panel.querySelectorAll<HTMLButtonElement>('.bd-sugg-row button')][0].click();
eq('only the checked ones are marked, one step', [p.bible.marks?.some((m) => m.quote === 'pistole'), p.bible.marks?.some((m) => m.quote === 'auto')], [true, false]);
ed.undo();
eq('… undone at once', p.bible.marks, undefined);
// A Bible item's suggestion starts checked, no hint when there is no dictionary one
p.bible.entities.push(newEntity('prop', 'Pistole', { bd: 'weapons' }));
bd.refresh(true);
[...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Navrhnout značky ve scéně')!.click();
const state = [...panel.querySelectorAll('.bd-sugg-list li')].map((li) => [li.textContent?.includes('„pistole“'), li.querySelector('input')!.checked]);
eq('a Bible item’s suggestion checked, a dictionary one not', [state.some(([pi, c]) => pi && c), state.some(([pi, c]) => !pi && c)], [true, false]);
[...panel.querySelectorAll<HTMLButtonElement>('.bd-sugg-row button')][1].click(); // Zrušit
p.bible.entities.pop();
bd.refresh(true);
// Duplicates
p.bible.entities.push(newEntity('prop', 'Auto', { bd: 'vehicles' }), newEntity('prop', 'auta', { bd: 'vehicles' }));
bd.refresh(true);
const merge = panel.querySelector<HTMLButtonElement>('.bd-dupes .btn');
eq('possible duplicates offered', merge?.textContent, 'Sloučit do „Auto“');
merge!.click();
eq('merged into the first: the other name an alias', [p.bible.entities.filter((e) => e.kind === 'prop').map((e) => [e.name, e.aliases])], [[['Auto', ['auta']]]]);
// The sheet
[...panel.querySelectorAll<HTMLButtonElement>('.bd-export button')].forEach((b) => b.click());
eq('the sheet: PDF and CSV of the scene and of the script', exported, [['pdf', 's1'], ['csv', 's1'], ['pdf', null], ['csv', null]]);
// #653: a change with a button of the panel focused (Zpět of the script's text, a collaborator) is shown at once.
{
  const btnOf = (label: string) => [...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
  const heading = () => panel.querySelector('.bd-title strong')?.textContent;
  const was = heading();
  const set = (text: string) => {
    ed.applyExternal(ed.getBlocks().map((b) => (b.id === 's1' ? { ...b, text } : b)));
    bd.refresh();
  };
  btnOf('Navrhnout značky ve scéně').focus();
  set('EXT. DVŮR - NOC');
  eq('#653 the breakdown: drawn under a focused button, the focus on the same one', [heading(), document.activeElement?.textContent], ['EXT. DVŮR - NOC', 'Navrhnout značky ve scéně']);
  // Its item gone: the panel.
  const auto = p.bible.entities.find((e) => e.name === 'Auto')!;
  p.bible.links.push({ sceneId: 's1', entityId: auto.id } as never);
  bd.refresh(true);
  panel.querySelector<HTMLButtonElement>('[aria-label="Odebrat Auto ze scény"]')!.focus();
  p.bible.links = p.bible.links.filter((l) => l.entityId !== auto.id);
  bd.refresh();
  eq('#653 … the button gone: the focus on the panel', [panel.querySelector('[aria-label="Odebrat Auto ze scény"]'), document.activeElement === panel], [null, true]);
  // A name being written: drawn around it (#696).
  const input = panel.querySelector<HTMLInputElement>('.bd-add input')!;
  input.focus();
  input.value = 'Rozeps';
  set('EXT. LES - NOC');
  eq('#653 … a name being written: stays, all around it is drawn', [input.isConnected, input.value, document.activeElement === input, heading()], [true, 'Rozeps', true, 'EXT. LES - NOC']);
  // Left into a button of the panel: drawn, the name written stays; the place in the panel too.
  input.dispatchEvent(new Event('input', { bubbles: true }));
  panel.querySelector('.bd-body')!.scrollTop = 40;
  btnOf('Přidat').focus();
  await settle();
  const again = panel.querySelector<HTMLInputElement>('.bd-add input')!;
  eq('#653 … left: the name written stays', [heading(), again === input, again.value, document.activeElement?.textContent], ['EXT. LES - NOC', true, 'Rozeps', 'Přidat']);
  eq('… scrolled where it was', panel.querySelector('.bd-body')!.scrollTop, 40);
  cur = -1;
  bd.refresh();
  cur = 0;
  bd.refresh();
  eq('… back in the scene: the name is there', panel.querySelector<HTMLInputElement>('.bd-add input')!.value, 'Rozeps');
  const blocksWas = ed.getBlocks();
  ed.applyExternal([{ id: 's0', type: 'scene', text: 'INT. PŮDA' }, ...blocksWas]);
  bd.refresh();
  eq('#653 … another scene: never its name', panel.querySelector<HTMLInputElement>('.bd-add input')!.value, '');
  ed.applyExternal(blocksWas);
  bd.refresh();
  btnOf('Přidat').focus();
  const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  btnOf('Přidat').dispatchEvent(held);
  eq('#653 … a held Enter presses no other button', held.defaultPrevented, true);
  const again2 = panel.querySelector<HTMLInputElement>('.bd-add input')!;
  again2.value = '';
  again2.dispatchEvent(new Event('input', { bubbles: true }));
  // Its own „×“: the focus stays in the panel (Esc closes it).
  p.bible.links.push({ sceneId: 's1', entityId: auto.id } as never);
  bd.refresh(true);
  const x = panel.querySelector<HTMLButtonElement>('[aria-label="Odebrat Auto ze scény"]')!;
  x.focus();
  x.click();
  eq('#653 „×“ of an item: gone, the focus on the panel', [panel.querySelector('[aria-label="Odebrat Auto ze scény"]'), document.activeElement === panel], [null, true]);
  (document.activeElement as HTMLElement).blur();
  set(was!);
  eq('(as before)', heading(), was);
}
// Read-only: no mode, no buttons that change
ro = true;
mode.set(true);
bd.refresh(true);
eq('read-only: the mode does not start, no mode button', [mode.active, panel.querySelector('.bd-mode-btn'), said.pop()?.includes('jen pro čtení')], [false, null, true]);
eq('the script’s text never changed', text(), original);

// „Odebrat ze scény“ of a panel drawn before a collaborator's paragraphs (#575): the marks of that scene, not of its old place.
{
  const { removeFromScene } = await import('../src/breakdowntags');
  const q = newProject([
    { id: 'x1', type: 'scene', text: 'INT. A' },
    { id: 'xa', type: 'action', text: 'pistole' },
    { id: 'x2', type: 'scene', text: 'INT. B' },
    { id: 'xb', type: 'action', text: 'pistole' },
  ]);
  const m = (id: string, blockId: string) => ({ id, blockId, start: 0, end: 7, quote: 'pistole', entityId: 'e' });
  q.bible.marks = [m('m1', 'xa'), m('m2', 'xb'), m('m3', 'xc')];
  const old = getScenes(q.blocks)[1];
  q.blocks = [q.blocks[0], { id: 'xn', type: 'action', text: 'nové' }, { id: 'xc', type: 'action', text: 'pistole' }, ...q.blocks.slice(1)];
  removeFromScene(q, old, 'e');
  eq('#575: the marks of the scene meant go, the other scene keeps its own', q.bible.marks?.map((x) => x.id), ['m1', 'm3']);
}

// ---- #680: a name written into „Přidat položku…“ and not added is known (it is no part of the project)
{
  ro = false;
  bd.open(true);
  bd.refresh(true);
  const field = () => panel.querySelector<HTMLInputElement>('input[list="bd-add-list"]')!;
  const write = (v: string) => {
    field().value = v;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    return bd.unsent;
  };
  eq('#680 a name not added', [bd.unsent, write('  '), write('Lampa'), write('')], [false, false, true, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
