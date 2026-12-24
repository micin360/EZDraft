// Paragraph alternates in a DOM (#346, D-172): the real ScriptEditor and the Alternativy panel – save, switch
// round, make main, edit (one step per pause / leaving the field), discard, put back a deleted paragraph's
// alternate; each one step of the script's Zpět / Znovu, the text and the alternates together; read-only.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { AltsView, ALT_GONE_MSG } = await import('../src/altsview');
const { newProject } = await import('../src/types');
const { altsFor } = await import('../src/alts');
const { getScenes } = await import('../src/scenes');
const { findMatches, replaceEdits, DEFAULT_FIND_OPTIONS } = await import('../src/findreplace');
const { captureFocus, restoreFocus } = await import('../src/focusreturn');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let p: Project = newProject([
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
const view: InstanceType<typeof AltsView> = new AltsView(panel, {
  editor: ed,
  paperWrap: wrap,
  project: () => p,
  scenes: () => getScenes(p.blocks, p.sceneLock),
  refused: () => ro,
  readOnly: () => ro,
  // As the app's refresh: the editor's script into the project.
  sync: () => void (p.blocks = ed.getBlocks()),
  // As the app's: saved and sent, the marks and the panel drawn again.
  changed: () => {
    changes++;
    p.blocks = ed.getBlocks();
    view.refresh();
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

{
  // #619: a switch a colleague's one took the place of – Zpět leaves both the script and the alternates as they are.
  view.cycle(1);
  setText('d1', 'Kde jsi byl? Kdes byl?');
  const [t, l] = [textOf('d1'), alts('d1')];
  undo();
  eq('#619 Zpět of a switch over another version there: skipped whole, no alternate lost, nothing mixed', [textOf('d1'), alts('d1')], [t, l]);
  setText('d1', 'Kde jsi byl?');
  view.cycle(1);
  eq('… and switched on', [textOf('d1'), alts('d1')], ['Kdes byl?', ['Kde jsi byl?']]);
}

// ---- the panel: the paragraph's alternates, make main, edit, discard
view.open(true, 'block');
eq('the panel shows the paragraph and its alternates', [panel.hidden, panel.querySelector('.alt-main .alt-text')?.textContent, panel.querySelectorAll('.alt-item').length], [false, 'Kdes byl?', 1]);
const tip = panel.querySelector<HTMLButtonElement>('[data-focus="save"]')!.title;
eq('the save button’s tooltip names the key', tip, 'Uložit odstavec jako alternativu (Ctrl+Shift+L)');
panel.querySelector<HTMLButtonElement>('[data-focus^="use:"]')!.click();
eq('„Použít jako hlavní“: swapped', [textOf('d1'), alts('d1')], ['Kde jsi byl?', ['Kdes byl?']]);
const ta = panel.querySelector<HTMLTextAreaElement>('.alt-edit')!;
{
  // #535: an alternative is a paragraph of the script – its language, the device's check only in its own (this
  // DOM's device is English, the script Czech: off).
  const { systemSpellcheck } = await import('../src/spell/system');
  eq('#535 an alternative of a Czech script on an English device: lang cs, no device spelling check', [systemSpellcheck('cs'), ta.lang, ta.spellcheck], [false, 'cs', false]);
}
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

// ---- ↶ / ↷ of the toolbar while typing into an alternate (no blur): Znovu stays (G4)
caret = 'd1';
view.open(true, 'block');
const field = () => panel.querySelector<HTMLTextAreaElement>('.alt-edit')!;
const type = (t: string) => {
  const f = field();
  f.focus();
  f.value = t;
  f.dispatchEvent(new Event('input', { bubbles: true }));
};
const typedBefore = alts('d1')[0];
type('Píšu a hned vracím.');
undo();
eq('↶ while typing: the typing undone', alts('d1'), [typedBefore]);
redo();
eq('↷ right after: the typing back (Znovu not lost)', alts('d1'), ['Píšu a hned vracím.']);
undo();
await new Promise((r) => setTimeout(r, 1700));
redo();
eq('…also after the typing pause ran out', alts('d1'), ['Píšu a hned vracím.']);

// ---- typing into an alternate a collaborator took away meanwhile: the text kept as a new alternate
view.render();
const gone = altsFor(p, 'd1')[0].id;
field().focus();
p.alts = p.alts!.filter((a) => a.id !== gone);
type('Moje rozepsaná verze.');
eq('typed into a gone alternate: a new one with the text, said', [alts('d1'), said.pop()], [['Moje rozepsaná verze.'], ALT_GONE_MSG]);
type('Moje rozepsaná verze, dopsaná.');
eq('…typing on goes into that one (no more new ones)', alts('d1'), ['Moje rozepsaná verze, dopsaná.']);
field().dispatchEvent(new Event('blur'));

// ---- #535: the command palette over an alternate (its focus held): a change meanwhile never draws the field again
{
  view.render();
  const f = field();
  f.focus();
  const held = captureFocus();
  const pal = document.createElement('dialog');
  const palInput = document.createElement('input');
  pal.append(palInput);
  document.body.append(pal);
  pal.setAttribute('open', '');
  palInput.focus();
  view.refresh(); // a collaborator's change, a resized window
  eq('#535 a change while the palette is open: the alternate\'s field kept (not drawn again)', f.isConnected, true);
  pal.removeAttribute('open');
  eq('… the focus back in it', [restoreFocus(held), document.activeElement === f], [true, true]);
  pal.remove();
  f.blur();
}

// ---- another project while typing: nothing of it gets into the other project's history
view.render();
type('Rozepsáno v A.');
const a = p;
const b2: Project = newProject([{ id: 'x1', type: 'action', text: 'Jiný projekt.' }]);
b2.alts = [{ id: 'bk', b: 'x1', type: 'action', text: 'Alternativa B', at: 0, o: 0 }];
view.endTyping();
p = b2;
ed.load(p.blocks);
view.load();
await new Promise((r) => setTimeout(r, 1700));
undo();
eq('project B: its alternates untouched, nothing of A', [p.alts!.map((x) => x.id), p.alts!.some((x) => x.text.includes('v A'))], [['bk'], false]);
p = a;
ed.load(p.blocks);
view.load();

// ---- read-only: nothing changes
ro = true;
const before = JSON.stringify(p.alts);
view.save();
view.cycle(1);
view.open(true, 'block');
const f2 = panel.querySelector<HTMLTextAreaElement>('.alt-edit');
if (f2) {
  f2.value = 'Nesmí se uložit.';
  f2.dispatchEvent(new Event('input', { bubbles: true }));
}
eq('read-only: nothing saved, switched or typed; the buttons disabled', [JSON.stringify(p.alts) === before, panel.querySelector<HTMLButtonElement>('[data-focus="save"]')?.disabled], [true, true]);
eq('every change told the host (saved and sent)', changes > 0, true);
ro = false;

// ---- dual dialogue (#350, D-170): an alternate of a paragraph of the pair keeps the pair
{
  p = newProject([
    { id: 'c1', type: 'character', text: 'HANA' },
    { id: 'd1', type: 'dialogue', text: 'Kde jsi byl?' },
    { id: 'c2', type: 'character', text: 'PETR', dual: 1 },
    { id: 'd2', type: 'dialogue', text: 'Nikde.' },
  ]);
  ed.load(p.blocks);
  view.load();
  const dualOf = () => ed.getBlocks().find((b) => b.id === 'c2')?.dual;
  caret = 'd2';
  view.save();
  setText('d2', 'Všude.');
  view.cycle(1);
  eq('dual: the right column’s speech switched, the pair kept', [textOf('d2'), alts('d2'), dualOf()], ['Nikde.', ['Všude.'], 1]);
  undo();
  eq('…Zpět: the speech back, the pair kept', [textOf('d2'), dualOf()], ['Všude.', 1]);
  caret = 'c2';
  view.save();
  setText('c2', 'PETR (V.O.)');
  view.cycle(1);
  eq('…the cue of the pair switched: still a cue of the pair', [textOf('c2'), typeOf('c2'), dualOf()], ['PETR', 'character', 1]);
}

// ---- Najít a nahradit (#340, D-166): only the chosen version (the script's) is searched and replaced; the
// other alternates stay as they are, a switch and Zpět / Znovu after it lose nothing
{
  p = newProject([
    { id: 'c1', type: 'character', text: 'HANA' },
    { id: 'd1', type: 'dialogue', text: 'Kde jsi byl včera?' },
  ]);
  ed.load(p.blocks);
  view.load();
  caret = 'd1';
  view.save();
  setText('d1', 'Kde jsi byl dnes?');
  const o = { ...DEFAULT_FIND_OPTIONS };
  const found = findMatches(ed.getBlocks(), 'byl', o);
  eq('find: only the script’s version is searched, not its alternates', found.map((m) => m.blockId), ['d1']);
  const n = ed.replaceSpans(replaceEdits(ed.getBlocks(), found, 'byla', o));
  p.blocks = ed.getBlocks();
  view.refresh();
  eq('replace all: the chosen version replaced, the alternate untouched', [n, textOf('d1'), alts('d1')], [1, 'Kde jsi byla dnes?', ['Kde jsi byl včera?']]);
  view.cycle(1);
  eq('…a switch after it: the replaced version kept as an alternate', [textOf('d1'), alts('d1')], ['Kde jsi byl včera?', ['Kde jsi byla dnes?']]);
  undo();
  undo();
  eq('…Zpět twice: the switch and the replacement undone, both versions there', [textOf('d1'), alts('d1')], ['Kde jsi byl dnes?', ['Kde jsi byl včera?']]);
  redo();
  redo();
  eq('…Znovu twice: as after the switch, nothing lost', [textOf('d1'), alts('d1')], ['Kde jsi byl včera?', ['Kde jsi byla dnes?']]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
