// The Záběry workspace in a DOM (#271, D-144): scenes and shots, the table and the storyboard, editing
// fields, keys (Ctrl+Enter, Alt+↑/↓, Alt+Delete, Alt+PageUp/Down, Ctrl+Shift+B), Zpět / Znovu of every edit,
// shots without a scene (assign), read-only, tooltips naming the keys, and the export menu.
import { settle } from './dom-setup';
import { readFileSync } from 'node:fs';
const { ShotView, SHOT_KEYS } = await import('../src/shotview');
const { newProject, normalizeProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { setOrphanMode } = await import('../src/shots');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. KUCHYNĚ - DEN' },
  { id: 'a1', type: 'action', text: 'Ráno.' },
  { id: 's2', type: 'scene', text: 'EXT. LES - NOC' },
]);
let ro = false;
let changes = 0;
const said: string[] = [];
const root = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, root);
const view = new ShotView(root, {
  project: () => p,
  scenes: () => getScenes(p.blocks, p.sceneLock),
  change: () => changes++,
  readOnly: () => ro,
  skipped: () => said.push('skipped'),
  openScene: () => undefined,
  say: (t) => said.push(t),
}, bar);
view.setVisible(true);

const rows = () => [...root.querySelectorAll<HTMLElement>('[data-shot]')];
const nums = () => rows().map((r) => r.querySelector('.shot-num')!.textContent);
const key = (el: Element, k: string, m: Partial<KeyboardEventInit> = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const addBtn = () => bar.querySelector<HTMLButtonElement>('.shot-add')!;

// ---- empty scene, adding
eq('scenes listed with the first one chosen', [...root.querySelectorAll('.shots-scene')].map((b) => [b.getAttribute('data-scene'), b.getAttribute('aria-current')]), [['s1', 'true'], ['s2', null]]);
eq('an empty scene says how to add', root.querySelector('.sn-empty')!.textContent!.includes(SHOT_KEYS.add), true);
eq('„+ Záběr“ names its key', addBtn().title, `Nový záběr (${SHOT_KEYS.add})`);
addBtn().click();
eq('a shot added, its name field focused', [nums(), (document.activeElement as HTMLElement).classList.contains('shot-name')], [['1A'], true]);
key(document.activeElement!, 'Enter', { ctrlKey: true });
eq('Ctrl+Enter adds the next shot', nums(), ['1A', '1B']);
const first = rows()[0].dataset.shot!;
const name = rows()[0].querySelector<HTMLInputElement>('.shot-name')!;
type(name, 'Příjezd');
eq('typing writes the name', p.shots![0].name, 'Příjezd');
const size = rows()[0].querySelector<HTMLSelectElement>('[data-field="size"]')!;
size.value = 'cu';
size.dispatchEvent(new Event('change', { bubbles: true }));
const angle = rows()[0].querySelector<HTMLSelectElement>('[data-field="angle"]')!;
angle.value = 'drone';
angle.dispatchEvent(new Event('change', { bubbles: true }));
type(rows()[0].querySelector<HTMLInputElement>('.shot-move')!, 'jeřáb');
type(rows()[0].querySelector<HTMLTextAreaElement>('.shot-desc')!, 'Auto přijede k domu.');
eq('every field written', [p.shots![0].size, p.shots![0].angle, p.shots![0].move, p.shots![0].description], ['cu', 'drone', 'jeřáb', 'Auto přijede k domu.']);
eq('every edit told (saved, synchronised)', changes > 0, true);

// ---- keys on a shot
rows()[0].querySelector<HTMLInputElement>('.shot-name')!.focus();
key(document.activeElement!, 'ArrowDown', { altKey: true });
eq('Alt+↓ moves the shot down (the number follows the place)', [p.shots!.map((s) => s.id).indexOf(first), nums()], [1, ['1A', '1B']]);
eq('the focus stays in the moved shot', (document.activeElement as HTMLElement).closest<HTMLElement>('[data-shot]')!.dataset.shot, first);
key(document.activeElement!, 'ArrowUp', { altKey: true });
eq('Alt+↑ moves it back', p.shots!.map((s) => s.id).indexOf(first), 0);
const second = p.shots![1].id;
rows()[1].querySelector<HTMLInputElement>('.shot-name')!.focus();
key(document.activeElement!, 'Delete', { altKey: true });
eq('Alt+Delete deletes the shot and says how to get it back', [p.shots!.map((s) => s.id), said[said.length - 1].includes('Zpět')], [[first], true]);

// ---- Zpět / Znovu of every edit (outside a field: the app's toolbar / Ctrl+Z call view.undo)
(document.activeElement as HTMLElement | null)?.blur();
view.history.seal();
view.undo();
eq('undo the delete', p.shots!.map((s) => s.id), [first, second]);
view.undo();
eq('undo the move up: the shot below again', p.shots!.map((s) => s.id), [second, first]);
view.undo();
eq('undo the move down', p.shots!.map((s) => s.id), [first, second]);
view.undo();
eq('undo the description', p.shots![0].description, '');
view.undo();
view.undo();
view.undo();
eq('undo move, angle, size', [p.shots![0].move, p.shots![0].angle, p.shots![0].size], ['', '', '']);
view.undo();
eq('undo the name (typed as one step)', p.shots![0].name, '');
view.undo();
view.undo();
eq('undo both adds', p.shots, []);
for (let i = 0; i < 12; i++) view.redo();
eq('redo everything', [p.shots!.map((s) => s.id), p.shots![0].name, p.shots![0].size, p.shots![0].angle, p.shots![0].move, p.shots![0].description], [[first], 'Příjezd', 'cu', 'drone', 'jeřáb', 'Auto přijede k domu.']);

// ---- Ctrl+Z in a text field is the field's own (D-144); in a list (no own undo) and outside a field: the workspace's
view.history.seal();
const nameNow = () => rows()[0].querySelector<HTMLInputElement>('.shot-name')!;
nameNow().focus();
eq('Ctrl+Z in the name field: left to the field', key(nameNow(), 'z', { ctrlKey: true, code: 'KeyZ' }), true);
const sizeNow = () => rows()[0].querySelector<HTMLSelectElement>('[data-field="size"]')!;
sizeNow().value = 'ws';
sizeNow().dispatchEvent(new Event('change', { bubbles: true }));
sizeNow().focus();
eq('Ctrl+Z in the size list undoes the size, the list keeps the focus', [key(sizeNow(), 'z', { ctrlKey: true, code: 'KeyZ' }), p.shots![0].size, document.activeElement === sizeNow()], [false, 'cu', true]);
key(sizeNow(), 'y', { ctrlKey: true, code: 'KeyY' });
eq('Ctrl+Y there redoes it', p.shots![0].size, 'ws');
ro = true;
view.undo();
key(sizeNow(), 'z', { ctrlKey: true, code: 'KeyZ' });
eq('read-only: Zpět changes nothing', p.shots![0].size, 'ws');
ro = false;
view.undo();
eq('back to the size before', p.shots![0].size, 'cu');

// ---- after a restart: the saved file shows the same
const saved = normalizeProject(JSON.parse(JSON.stringify(p)));
eq('a saved and loaded project has the same shots', saved.shots, p.shots);

// ---- the storyboard and back
key(root.querySelector('.shots-scene')!, 'B', { ctrlKey: true, shiftKey: true, code: 'KeyB' });
eq('Ctrl+Shift+B shows the storyboard', [root.querySelectorAll('.shot-card').length, root.querySelector('.shots-table')], [1, null]);
eq('a frame offers an image', root.querySelector('.shot-card .shot-img-add')!.getAttribute('aria-label')!.includes('900 px'), true);
eq('the mode buttons name the key', [...bar.querySelectorAll('.shots-mode .btn')].map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.getAttribute('title')!.includes(SHOT_KEYS.mode)]), [['Tabulka', 'false', true], ['Storyboard', 'true', true]]);
bar.querySelector<HTMLButtonElement>('.shots-mode .btn')!.click();
eq('back to the table', root.querySelectorAll('.shots-table tbody tr').length, 1);

// ---- the next scene, shots without a scene
key(root.querySelector('.shots-scene')!, 'PageDown', { altKey: true });
eq('Alt+PageDown: the next scene', root.querySelector('.shots-scene[aria-current="true"]')!.getAttribute('data-scene'), 's2');
key(root.querySelector('.shots-scene')!, 'PageUp', { altKey: true });
p.blocks = p.blocks.filter((b) => b.id !== 's1' && b.id !== 'a1');
view.refresh();
eq('the scene gone: its shots in „Záběry bez scény“', [...root.querySelectorAll('.shots-scene')].map((b) => b.getAttribute('data-scene')), ['s2', '\u0000orphans']);
root.querySelector<HTMLButtonElement>('.shots-scene[data-scene="\u0000orphans"]')!.click();
eq('shown with the advice and „+ Záběr“ off', [nums(), root.querySelector('.shots-main p.muted')!.textContent!.includes('Přiřaďte'), addBtn().disabled], [['—A'], true, true]);
const assign = root.querySelector<HTMLSelectElement>('.shot-assign')!;
assign.value = 's2';
assign.dispatchEvent(new Event('change', { bubbles: true }));
eq('assigned to another scene', [p.shots![0].sceneId, nums()], ['s2', ['1A']]);
view.undo();
eq('undo the assignment', p.shots![0].sceneId, 's1');

// ---- the project option (Nastavení) is a step too
view.setOrphanMode('delete');
eq('option set', p.shotOpts, { orphans: 'delete' });
view.undo();
eq('option undone', p.shotOpts, undefined);

// ---- tooltips name the keys
p = newProject([{ id: 's1', type: 'scene', text: 'INT. A' }]);
view.load();
addBtn().click();
const titles = [...root.querySelectorAll<HTMLElement>('.shot-acts .btn')].map((b) => b.title);
eq('row buttons name their keys', [titles.some((t) => t.includes(SHOT_KEYS.up)), titles.some((t) => t.includes(SHOT_KEYS.down)), titles.some((t) => t.includes(SHOT_KEYS.del))], [true, true, true]);
eq('the scene list names its keys', root.querySelector('.shots-scenes')!.getAttribute('aria-label')!.includes(SHOT_KEYS.nextScene), true);
eq('the export menu: PDF table, storyboard, CSV, one scene', view.exportMenu().filter((x) => !x.separator).map((x) => x.label), ['PDF tabulky záběrů…', 'Storyboard PDF…', 'Tabulka záběrů (.csv)…', 'PDF tabulky – jen tato scéna…', 'Storyboard PDF – jen tato scéna…']);
eq('the export button names Ctrl+P', bar.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.title.includes(SHOT_KEYS.print), true);

// ---- read-only: nothing editable
ro = true;
view.refresh();
(document.activeElement as HTMLElement | null)?.blur();
view.refresh();
await settle(); // (the field is being left: drawn once the focus has arrived)
eq('read-only: fields off, no add / delete', [rows()[0].querySelector<HTMLInputElement>('.shot-name')!.disabled, addBtn().disabled, root.querySelectorAll('.shot-del').length], [true, true, 0]);
key(rows()[0], 'Enter', { ctrlKey: true });
eq('read-only: Ctrl+Enter adds nothing', p.shots!.length, 1);
ro = false;

// ---- keys with the focus outside the workspace's fields (#304): the page (Alt+8, a click on a heading), the bar
p = normalizeProject(newProject([
  { id: 's1', type: 'scene', text: 'INT. KUCHYNĚ - DEN' },
  { id: 's2', type: 'scene', text: 'EXT. LES - NOC' },
]));
view.load();
(document.activeElement as HTMLElement | null)?.blur();
key(document.body, 'Enter', { ctrlKey: true });
eq('page focused: Ctrl+Enter adds a shot', p.shots?.length ?? 0, 1);
(document.activeElement as HTMLElement | null)?.blur();
const modeNow = view.mode;
key(document.body, 'B', { ctrlKey: true, shiftKey: true, code: 'KeyB' });
eq('page focused: Ctrl+Shift+B switches the view', view.mode !== modeNow, true);
key(bar.querySelector('button')!, 'B', { ctrlKey: true, shiftKey: true, code: 'KeyB' });
eq('a bar button focused: Ctrl+Shift+B switches back', view.mode, modeNow);
(document.activeElement as HTMLElement | null)?.blur();
key(document.body, 'PageDown', { altKey: true });
eq('page focused: Alt+PageDown the next scene', root.querySelector('.shots-scene[aria-current="true"]')!.getAttribute('data-scene'), 's2');
key(document.body, 'PageUp', { altKey: true });
eq('page focused: Alt+PageUp the previous scene', root.querySelector('.shots-scene[aria-current="true"]')!.getAttribute('data-scene'), 's1');
const other = document.createElement('input');
document.body.append(other);
other.focus();
key(other, 'Enter', { ctrlKey: true });
eq('another field: Ctrl+Enter is not ours', [p.shots!.length, document.activeElement === other], [1, true]);
other.remove();
const dlg = document.createElement('dialog');
dlg.setAttribute('open', '');
document.body.append(dlg);
key(document.body, 'Enter', { ctrlKey: true });
eq('under a dialog: nothing', p.shots!.length, 1);
dlg.remove();
document.body.classList.add('hub-open');
key(document.body, 'Enter', { ctrlKey: true });
eq('under the hub: nothing', p.shots!.length, 1);
document.body.classList.remove('hub-open');
const undoEv = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
document.body.dispatchEvent(undoEv);
eq('Ctrl+Z on the page is left to the page (the toolbar ↶)', [undoEv.defaultPrevented, p.shots!.length], [false, 1]);
view.setVisible(false);
key(document.body, 'Enter', { ctrlKey: true });
eq('hidden: nothing', p.shots!.length, 1);
view.setVisible(true);
// The script left focused in its hidden pane (Alt+8 from the Editor): counts as the page (G4).
const pane = document.createElement('div');
pane.hidden = true;
const script = document.createElement('div');
script.contentEditable = 'true';
pane.append(script);
document.body.append(pane);
key(script, 'Enter', { ctrlKey: true });
eq('the hidden script focused: Ctrl+Enter adds a shot', p.shots!.length, 2);
pane.hidden = false;
key(script, 'Enter', { ctrlKey: true });
eq('a shown editable text: not ours', p.shots!.length, 2);
pane.remove();
const side = document.createElement('aside');
const sideBtn = document.createElement('button');
side.append(sideBtn);
document.body.append(side);
key(sideBtn, 'Delete', { altKey: true });
eq('a side panel (Konflikty) focused: Alt+Delete deletes nothing', p.shots!.length, 2);
side.remove();
const menu = document.createElement('div');
menu.className = 'ctx-menu';
document.body.append(menu);
key(document.body, 'Enter', { ctrlKey: true });
eq('under a context menu: nothing', p.shots!.length, 2);
menu.remove();
// Alt+↑ / ↓ and Alt+Delete act on the last focused shot.
rows()[0].querySelector<HTMLInputElement>('.shot-name')!.focus();
const firstShot = rows()[0].dataset.shot!;
(document.activeElement as HTMLElement).blur();
key(document.body, 'ArrowDown', { altKey: true });
eq('page focused: Alt+↓ moves the last focused shot', p.shots!.map((s) => s.id).indexOf(firstShot), 1);
(document.activeElement as HTMLElement | null)?.blur();
key(document.body, 'ArrowUp', { altKey: true });
eq('page focused: Alt+↑ moves it back', p.shots!.map((s) => s.id).indexOf(firstShot), 0);
(document.activeElement as HTMLElement | null)?.blur();
key(document.body, 'Delete', { altKey: true });
await settle();
eq('page focused: Alt+Delete deletes it', p.shots!.some((s) => s.id === firstShot), false);

// ---- the app: Alt+8 button, the File menu lists the keys, settings offer the project option
const html = readFileSync('index.html', 'utf8');
eq('the switcher button: Alt+8 in its tooltip', /data-workspace="shots"[^>]*aria-keyshortcuts="Alt\+8"[^>]*title="[^"]*\(Alt\+8\)"/.test(html), true);
const main = readFileSync('src/main.ts', 'utf8');
eq('Soubor ▾ → Záběry lists every key', Object.keys(SHOT_KEYS).filter((k) => k !== 'print').every((k) => main.includes(`hint: SHOT_KEYS.${k}`)), true);
const settings = readFileSync('src/settingsview.ts', 'utf8');
eq('Nastavení: the project option of deleted scenes', settings.includes('name="shotOrphans"'), true);
setOrphanMode(p, 'keep');

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
