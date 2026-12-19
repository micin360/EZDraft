// Tags of cards in the real BeatBoard (#256, D-143): the inspector (further lines, value, role, characters
// and places), the marks on the cards of the timeline, acts and canvas, the key H / Shift+H, the card menu
// with its keys, Zpět / Znovu of each edit, the locked canvas and read-only.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BeatBoard } = await import('../src/beatboard');
const { emptyBoard } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { tagsOf } = await import('../src/beattags');
type MenuItem = import('../src/contextmenu').MenuItem;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const ent = (id: string, kind: 'character' | 'location' | 'prop', name: string) => ({ id, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0 });
const bible = [ent('anna', 'character', 'Anna'), ent('byt', 'location', 'Byt'), ent('noz', 'prop', 'Nůž')];
let changes = 0;
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(host, { change: () => changes++, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, entities: () => bible }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 6 });
const B = newBeat(data, 'lane2', 10, { title: 'Zrada', length: 5 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const d = () => board['data'] as typeof data;
const tags = (id: string) => tagsOf(d(), id);
const card = (id: string) => host.querySelector<HTMLElement>(`.tl-beat[data-beat="${id}"], .ab-card[data-id="${id}"]`)!;
const ins = () => host.querySelector<HTMLElement>('.bb-tags-sec');
const keyOn = (el: HTMLElement, k: string, o: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const menu = (label: string, ids = [A.id]) => (board['tagMenus'](ids) as MenuItem[]).find((m) => m.label === label)!;
const pick = (m: MenuItem, label: string) => m.submenu!.find((x) => x.label.replace(/^✓ /, '') === label)!;

board['select']({ kind: 'beat', id: A.id });
await settle();
eq('the inspector has the tags section', [!!ins(), [...ins()!.querySelectorAll('.bb-label-text')].map((x) => x.textContent)], [true, ['Další linky', 'Hodnota příběhu', 'Strukturní role', 'Postavy a místa']]);
const values = () => [...ins()!.querySelectorAll<HTMLButtonElement>('.bb-tag-v')];
eq('value: four buttons, none pressed but „Žádná“; the keys in the tooltip', [values().map((b) => b.textContent), values().map((b) => b.getAttribute('aria-pressed')), values()[1].title], [['Žádná', '+', '\u2212', '\u00b1'], ['true', 'false', 'false', 'false'], 'Kladná hodnota příběhu (H / Shift+H přepíná)']);
eq('a card without tags shows no marks', card(A.id).querySelector('.bb-tags'), null);

// The value by the inspector: one step each.
values()[3].click();
await settle();
eq('± pressed: stored, the card shows it as a sign', [tags(A.id), card(A.id).querySelector('.bb-tag-val')?.textContent], [{ v: '+-' }, '\u00b1']);
eq('the card\'s name says it', card(A.id).getAttribute('aria-label')?.includes('hodnota ± (smíšená)'), true);
board.undo();
await settle();
eq('Zpět: the value goes', tags(A.id), undefined);
board.redo();
await settle();
eq('Znovu: back', tags(A.id), { v: '+-' });

// H / Shift+H on the focused, selected card.
card(A.id).focus();
keyOn(card(A.id), 'h');
await settle();
eq('H: ± -> none', tags(A.id), undefined);
keyOn(card(A.id), 'h');
await settle();
eq('H again: +', tags(A.id), { v: '+' });
keyOn(card(A.id), 'H', { shiftKey: true });
await settle();
eq('Shift+H: back to none', tags(A.id), undefined);
keyOn(card(A.id), 'h', { ctrlKey: true });
await settle();
eq('Ctrl+H is not H', tags(A.id), undefined);

// Role.
board['select']({ kind: 'beat', id: A.id });
await settle();
const role = ins()!.querySelector<HTMLSelectElement>('select[data-tag-key="role"]')!;
eq('role: none and the eight roles', [role.options.length, role.value], [9, '']);
role.value = 'midpoint';
role.dispatchEvent(new Event('change'));
await settle();
eq('role chosen: stored and on the card', [tags(A.id), card(A.id).querySelector('.bb-tag-role')?.textContent], [{ r: 'midpoint' }, 'Střed']);

// Further lines and characters / places by the card menu (the same commands as the inspector).
const lines = menu('Další linky');
eq('menu „Další linky“: the main line disabled with a hint', [pick(lines, 'A-linka').disabled, pick(lines, 'A-linka').hint], [true, 'hlavní']);
pick(lines, 'B-linka').action!();
await settle();
eq('a further line added: a dot of its colour on the card', [tags(A.id)?.l, card(A.id).querySelectorAll('.bb-tag-line').length], [['lane2'], 1]);
eq('… now ticked in the menu', menu('Další linky').submenu!.find((x) => x.label.endsWith('B-linka'))!.label, '✓ B-linka');
const people = menu('Postavy a místa');
eq('menu „Postavy a místa“: characters and places of the Bible (no props)', people.submenu!.map((x) => x.label), ['Postavy', 'Anna', '', 'Místa', 'Byt']);
pick(people, 'Anna').action!();
pick(menu('Postavy a místa'), 'Byt').action!();
await settle();
eq('characters and places on the card', card(A.id).querySelector('.bb-tag-ents')?.textContent, 'Anna · Byt');
const value = menu('Hodnota příběhu');
eq('menu „Hodnota příběhu“: four values and the keys', value.submenu!.map((x) => [x.label, x.hint ?? '']), [['✓ Žádná', ''], ['Kladná +', ''], ['Záporná \u2212', ''], ['Smíšená \u00b1', ''], ['', ''], ['Další hodnota', 'H'], ['Předchozí hodnota', 'Shift+H']]);
eq('menu „Strukturní role“: none and eight roles', menu('Strukturní role').submenu!.length, 9);
// Several cards at once: one step.
pick(menu('Hodnota příběhu', [A.id, B.id]), 'Záporná \u2212').action!();
await settle();
eq('two cards: both get the value', [tags(A.id)?.v, tags(B.id)?.v], ['-', '-']);
board.undo();
await settle();
eq('… one Zpět takes it back from both', [tags(A.id)?.v, tags(B.id)?.v], [undefined, undefined]);

// The inspector: remove a line and a character by their ×; the focus stays in the section.
board['select']({ kind: 'beat', id: A.id });
await settle();
const x = ins()!.querySelector<HTMLButtonElement>('.bb-tag-chip .bb-tag-x[data-tag-key="l:lane2"]')!;
eq('the line\'s chip has a named remove button', x.getAttribute('aria-label'), 'Odebrat linku B-linka');
x.focus();
x.click();
await settle();
eq('the line removed; the focus goes to „+ Linka“', [tags(A.id)?.l, (document.activeElement as HTMLElement)?.dataset.tagKey], [undefined, 'add-line']);
ins()!.querySelector<HTMLButtonElement>('.bb-tag-x[data-tag-key="e:anna"]')!.click();
await settle();
eq('a character removed', tags(A.id)?.e, ['byt']);

// The acts and the canvas show the tags too.
board['setMode']('acts');
await settle();
eq('acts: the card shows its tags', [card(A.id).querySelector('.bb-tag-role')?.textContent, card(A.id).querySelector('.bb-tag-ents')?.textContent], ['Střed', 'Byt']);

// The canvas (G4): its marks and name, H / Shift+H on two selected cards (one Zpět for both), its card menu.
board['setMode']('canvas');
await settle();
board['selectBeats']([A.id, B.id], 'replace');
await settle();
const cv = board['canvas'] as unknown as { el: HTMLElement; menu(x: number, y: number, hit: string | null): void };
const keyCanvas = (k: string, o: KeyboardEventInit = {}) => cv.el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
keyCanvas('h');
await settle();
eq('canvas: H on two cards gives both the next value of the first', [tags(A.id)?.v, tags(B.id)?.v], ['+', '+']);
keyCanvas('H', { shiftKey: true });
keyCanvas('H', { shiftKey: true });
await settle();
eq('canvas: Shift+H twice goes back past none to ±', [tags(A.id)?.v, tags(B.id)?.v], ['+-', '+-']);
board.undo();
await settle();
eq('canvas: one Zpět per key press (back to none after the first Shift+H), for both cards; the role and places stay', [tags(A.id), tags(B.id)], [{ e: ['byt'], r: 'midpoint' }, undefined]);
const cvCard = host.querySelector<HTMLElement>(`.cv-card[data-id="${A.id}"]`);
if (cvCard) eq('canvas: the card shows its tags and says them', [cvCard.querySelector('.bb-tag-role')?.textContent, cvCard.getAttribute('aria-label')?.includes('role Střed')], ['Střed', true]);
cv.menu(10, 10, A.id);
await settle();
const cvItems = [...document.querySelectorAll<HTMLElement>('.ctx-menu .ctx-item')].map((x) => x.children[0]?.textContent ?? '');
eq('canvas: the card menu has the tags too', ['Další linky', 'Hodnota příběhu', 'Strukturní role', 'Postavy a místa'].every((l) => cvItems.includes(l)), true);
document.querySelector<HTMLElement>('.ctx-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await settle();
board['setMode']('timeline');
await settle();

// Steps: H, H, Zpět = the value after the first H (each key press its own step).
board['select']({ kind: 'beat', id: B.id });
await settle();
card(B.id).focus();
keyOn(card(B.id), 'h');
await settle();
keyOn(card(B.id), 'h');
await settle();
board.undo();
await settle();
eq('H, H, Zpět: the value after the first H', tags(B.id)?.v, '+');
// H elsewhere (a lane's head, the inspector) changes nothing.
const head = host.querySelector<HTMLElement>('[data-lane-head]');
const beforeH = JSON.stringify(d().canvas.tags);
if (head) keyOn(head, 'h');
const field = host.querySelector<HTMLElement>('.bb-title-input');
if (field) keyOn(field, 'h');
await settle();
eq('H on a lane\'s head or in the inspector: nothing', JSON.stringify(d().canvas.tags), beforeH);

// Zpět after deleting a tagged card brings its tags back.
const C = newBeat(d(), 'lane1', 30, { title: 'Smazat' });
board['select']({ kind: 'beat', id: C.id });
await settle();
pick(menu('Strukturní role', [C.id]), 'Rozbuška').action!();
await settle();
board['deleteBeatsAsk']?.([C.id]);
await settle();
await new Promise((r) => setTimeout(r, 20));
const gone = !d().beats.some((x) => x.id === C.id);
board.undo();
await settle();
eq('a tagged card deleted and brought back by Zpět has its tags', [gone, tags(C.id)], [true, { r: 'inciting' }]);

// The locked canvas: no tag is written (the shared section may hold more – D-090).
const before = JSON.stringify(d().canvas.tags);
board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
await settle();
pick(menu('Hodnota příběhu'), 'Kladná +').action!();
board['select']({ kind: 'beat', id: A.id });
await settle();
keyOn(card(A.id), 'h');
await settle();
eq('locked: neither the menu nor H writes a tag', JSON.stringify(d().canvas.tags), before);
board.setCanvasLock(null);

// Read-only (a viewer of a shared project): the controls are off, H does nothing.
board.setReadOnly(true);
board['select']({ kind: 'beat', id: A.id });
await settle();
eq('read-only: no remove / add buttons, the value buttons and role off', [ins()!.querySelectorAll('.bb-tag-x, [data-tag-key="add-line"]').length, values().every((b) => b.disabled), ins()!.querySelector<HTMLSelectElement>('select[data-tag-key="role"]')!.disabled], [0, true, true]);
keyOn(card(A.id), 'h');
await settle();
eq('read-only: H writes nothing', JSON.stringify(d().canvas.tags), before);
pick(menu('Hodnota příběhu'), 'Kladná +').action!();
pick(menu('Strukturní role'), 'Vyvrcholení').action!();
pick(menu('Další linky'), 'Postavy').action!();
eq('read-only: the menu\'s commands write nothing either', JSON.stringify(d().canvas.tags), before);
board.setReadOnly(false);

// A Bible without characters and places: the inspector says where to add them, the menu is off.
bible.length = 0;
board['select']({ kind: 'beat', id: B.id });
await settle();
eq('an empty Bible: told in the inspector, the menu item off', [ins()!.textContent!.includes('V Bibli zatím nejsou postavy ani místa'), menu('Postavy a místa', [B.id]).disabled], [true, true]);
eq('every edit told the app (save / sync)', changes > 8, true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
