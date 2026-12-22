// Paragraph alternates in a DOM (#346, D-172): the real ScriptEditor and the Alternativy panel – save, switch
// round, make main, edit (one step per pause / leaving the field), discard, put back a deleted paragraph's
// alternate; each one step of the script's Zpět / Znovu, the text and the alternates together; read-only.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { AltsView } = await import('../src/altsview');
const { newProject } = await import('../src/types');
const { altsFor } = await import('../src/alts');
const { getScenes } = await import('../src/scenes');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. BYT - NOC' },
  { id: 'c1', type: 'character', text: 'HANA' },
  { id: 'd1', type: 'dialogue', text: 'Kde jsi byl?' },
  { id: 'a1', type: 'action', text: 'Ticho.' },
]);
const wrap = document.createElement('div');
const root = document.createElement('div');
root.contentEditable = 'true';
wrap.append(root);
const panel = document.createElement('aside');
panel.hidden = true;
document.body.append(wrap, panel);
let caret = 'd1';
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
ed.load(p.blocks);
await settle();

let ro = false;
const said: string[] = [];
let changes = 0;
const view = new AltsView(panel, {
  editor: ed,
  paperWrap: wrap,
  project: () => p,
  scenes: () => getScenes(p.blocks, p.sceneLock),
  refused: () => ro,
  readOnly: () => ro,
  // As the app's refresh: the editor's script into the project.
  sync: () => void (p.blocks = ed.getBlocks()),
  changed: () => {
    changes++;
    p.blocks = ed.getBlocks();
  },
  say: (t) => said.push(t),
  caretBlockId: () => caret,
  showPanel: (open) => void (panel.hidden = !open),
  restoreCaret: () => {},
  showScript: () => {},
});
const textOf = (id: string) => ed.getBlocks().find((b) => b.id === id)?.text;
const typeOf = (id: string) => ed.getBlocks().find((b) => b.id === id)?.type;
const alts = (id: string) => altsFor(p, id).map((a) => a.text);
const setText = (id: string, t: string) => {
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === id ? { ...b, text: t } : b)), true);
  p.blocks = ed.getBlocks();
};
const undo = () => {
  ed.undo();
  p.blocks = ed.getBlocks();
};
const redo = () => {
  ed.redo();
  p.blocks = ed.getBlocks();
};

// ---- save as an alternate: the script stays, one step
view.save();
eq('saved: the alternate there, the script as it was, said with the keys', [alts('d1'), textOf('d1'), said.pop()?.includes('Ctrl+Shift+.')], [['Kde jsi byl?'], 'Kde jsi byl?', true]);
undo();
eq('Zpět: the alternate gone', alts('d1'), []);
redo();
eq('Znovu: back', alts('d1'), ['Kde jsi byl?']);
view.save();
eq('the same version again: said, nothing saved', [said.pop(), alts('d1').length], ['Tahle verze odstavce už mezi alternativami je.', 1]);

// ---- switch round in place
setText('d1', 'Kdes byl?');
view.cycle(1);
eq('next: the alternate in the script, the old version an alternate', [textOf('d1'), alts('d1')], ['Kde jsi byl?', ['Kdes byl?']]);
undo();
eq('Zpět of a switch: the text and the alternates together', [textOf('d1'), alts('d1')], ['Kdes byl?', ['Kde jsi byl?']]);
redo();
eq('Znovu of a switch', [textOf('d1'), alts('d1')], ['Kde jsi byl?', ['Kdes byl?']]);
view.cycle(-1);
eq('previous: back', [textOf('d1'), alts('d1')], ['Kdes byl?', ['Kde jsi byl?']]);
caret = 'a1';
view.cycle(1);
eq('a paragraph without alternates: said how to save one', said.pop()?.includes('Ctrl+Shift+L'), true);
caret = 'd1';

// ---- the panel: the paragraph's alternates, make main, edit, discard
view.open(true, 'block');
eq('the panel shows the paragraph and its alternates', [panel.hidden, panel.querySelector('.alt-main .alt-text')?.textContent, panel.querySelectorAll('.alt-item').length], [false, 'Kdes byl?', 1]);
const tip = panel.querySelector<HTMLButtonElement>('[data-focus="save"]')!.title;
eq('the save button’s tooltip names the key', tip, 'Uložit odstavec jako alternativu (Ctrl+Shift+L)');
panel.querySelector<HTMLButtonElement>('[data-focus^="use:"]')!.click();
eq('„Použít jako hlavní“: swapped', [textOf('d1'), alts('d1')], ['Kde jsi byl?', ['Kdes byl?']]);
const ta = panel.querySelector<HTMLTextAreaElement>('.alt-edit')!;
ta.focus();
ta.value = 'Kdes byl celou noc?';
ta.dispatchEvent(new Event('input', { bubbles: true }));
ta.value = 'Kdes byl celou noc, Petře?';
ta.dispatchEvent(new Event('input', { bubbles: true }));
eq('typing: the project follows at once', alts('d1'), ['Kdes byl celou noc, Petře?']);
ta.dispatchEvent(new Event('blur'));
undo();
eq('typing until leaving the field = one step of Zpět', alts('d1'), ['Kdes byl?']);
redo();
view.render();
panel.querySelector<HTMLButtonElement>('[data-focus^="del:"]')!.click();
eq('„Zahodit“', alts('d1'), []);
undo();
eq('Zpět of a discard: back', alts('d1'), ['Kdes byl celou noc, Petře?']);

// ---- the type goes with a version
p.alts!.push({ id: 'm', b: 'a1', type: 'shot', text: 'DETAIL – HODINY', at: 1, o: 0, src: { k: 'merge', l: 'Větev B' } });
caret = 'a1';
view.open(true, 'block');
eq('an alternate from a merge says so', panel.querySelector('.alt-item .alt-label')?.textContent, '1. Záběr · ze sloučení: Větev B');
view.cycle(1);
eq('its type comes with it', [typeOf('a1'), textOf('a1')], ['shot', 'DETAIL – HODINY']);
undo();
eq('…and goes back', [typeOf('a1'), textOf('a1')], ['action', 'Ticho.']);

// ---- a deleted paragraph's alternates: listed, put back after the caret
ed.applyExternal(ed.getBlocks().filter((b) => b.id !== 'a1'), true);
p.blocks = ed.getBlocks();
caret = 'd1';
view.open(true, 'all');
eq('„Všechny“: the deleted paragraph’s alternate under „Bez odstavce“', [panel.querySelector('.alt-sub')?.textContent, panel.querySelectorAll('[data-focus^="back:"]').length], ['Bez odstavce', 1]);
panel.querySelector<HTMLButtonElement>('[data-focus^="back:"]')!.click();
eq('put back after the caret’s paragraph, with its id and that version (type too)', ed.getBlocks().map((b) => `${b.id}:${b.type}:${b.text}`), ['s1:scene:INT. BYT - NOC', 'c1:character:HANA', 'd1:dialogue:Kde jsi byl?', 'a1:shot:DETAIL – HODINY']);
eq('…the alternate it was is gone', alts('a1'), []);
undo();
eq('Zpět: the paragraph out again, the alternate back', [ed.getBlocks().some((b) => b.id === 'a1'), p.alts!.some((a) => a.id === 'm')], [false, true]);

// ---- search in „Všechny“
view.open(true, 'all');
const search = panel.querySelector<HTMLInputElement>('.alt-search')!;
search.value = 'petre';
search.dispatchEvent(new Event('input', { bubbles: true }));
eq('search without diacritics finds the alternate', [panel.querySelector('.alt-count')?.textContent, panel.querySelectorAll('.alt-go').length], ['Nalezeno: 1 z 2', 1]);

// ---- read-only: nothing changes
ro = true;
const before = JSON.stringify(p.alts);
view.save();
view.cycle(1);
view.open(true, 'block');
eq('read-only: nothing saved or switched; the buttons disabled', [JSON.stringify(p.alts) === before, panel.querySelector<HTMLButtonElement>('[data-focus="save"]')?.disabled], [true, true]);
eq('every change told the host (saved and sent)', changes > 0, true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
