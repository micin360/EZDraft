// Citations in the text of cards and Bible entries, in a DOM (#286, D-194): a field writes them (the dialog
// with Ctrl/⌘+Shift+K, the `[@` suggestion, the labels under the field: edit, open the source, remove), every
// change through the field's own input event; the clipboard out as readable citations and within the app as
// marks; labels as text only (a source's fields never become HTML); read-only; the treatment and the outline
// with citations written out and the list of sources at the end (only the exported parts, missing counted).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
if (typeof proto.close !== 'function') proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
const { citeField, CITE_MIME, citedEl } = await import('../src/textrefsview');
const { newProject } = await import('../src/types');
const { ensureResearch, deleteRef } = await import('../src/research');
const { buildTreatment, DEFAULT_TREATMENT, treatmentDocs, treatmentMissing, treatmentSources, treatmentText } = await import('../src/treatment');
const { buildOutline, outlineDocs, outlineText } = await import('../src/outline');
const { getScenes } = await import('../src/scenes');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
const r = ensureResearch(p);
r.refs.push(
  { id: 'r1', type: 'book', title: 'Kronika', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' },
  { id: 'r2', type: 'book', title: '<img src=x onerror=alert(1)>', authors: [{ literal: '<b>Ústav</b>' }], year: '2019' },
);

let ro = false;
const said: string[] = [];
const opened: string[] = [];
const host = {
  project: () => p,
  readOnly: () => ro,
  say: (t: string) => said.push(t),
  openRef: (id: string) => opened.push(`ref:${id}`),
  openResearch: () => opened.push('research'),
};
const f = document.createElement('textarea');
document.body.append(f);
let value = '';
let inputs = 0;
f.addEventListener('input', () => {
  value = f.value;
  inputs++;
});
const cf = citeField(f, host);
document.body.append(cf.row);
await settle();

const dialog = () => document.querySelector<HTMLDialogElement>('dialog.cite-dialog');
const submit = (d: HTMLDialogElement, ref?: string, loc?: string) => {
  const sel = d.querySelector<HTMLSelectElement>('select')!;
  if (ref) sel.value = ref;
  const input = d.querySelectorAll<HTMLInputElement>('input')[1];
  if (loc !== undefined) input.value = loc;
  const ok = [...d.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Vložit citaci' || b.textContent === 'Uložit')!;
  const e = new Event('submit', { bubbles: true, cancelable: true }) as Event & { submitter?: HTMLElement };
  Object.defineProperty(e, 'submitter', { value: ok });
  d.querySelector('form')!.dispatchEvent(e);
  d.close();
};
const key = (k: string, mods: Partial<KeyboardEventInit> = {}) => f.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, bubbles: true, cancelable: true, ...mods }));
const chips = () => [...cf.row.querySelectorAll<HTMLButtonElement>('.tcite-chip')].map((b) => b.textContent);

// ---- inserting with the dialog (Ctrl/⌘+Shift+K)
f.value = 'Hana čte kroniku.';
f.setSelectionRange(9, 16);
key('K', { ctrlKey: true, shiftKey: true });
let d = dialog()!;
eq('the dialog shows the selected text', d.querySelector('.cite-quote')?.textContent, 'Citovaný text: „kroniku“');
submit(d, 'r1', '12');
eq('the mark after the selection, through the input event', [value, inputs], ['Hana čte kroniku [@Novák, 2020|r1, 12].', 1]);
eq('a label under the field', chips(), ['❝ (Novák, 2020, s. 12)']);

// ---- cancelled: nothing
f.setSelectionRange(0, 0);
key('K', { ctrlKey: true, shiftKey: true });
d = dialog()!;
d.close();
eq('„Zrušit“ changes nothing', [value, inputs], ['Hana čte kroniku [@Novák, 2020|r1, 12].', 1]);

// ---- the `[@` suggestion
f.value = 'Viz [@úst';
f.setSelectionRange(9, 9);
f.dispatchEvent(new Event('input', { bubbles: true }));
const opts = [...cf.row.querySelectorAll('.tcite-opt')].map((o) => o.textContent);
eq('the suggestion offers sources (as text, never HTML)', [opts.length, cf.row.querySelector('.tcite-suggest img, .tcite-suggest b')], [1, null]);
key('Enter');
eq('Enter writes the mark in place of [@query', value, 'Viz [@<b>Ústav</b>, 2019|r2]');
eq('a label of an odd source is text only', [cf.row.querySelector('.tcite-chip b, .tcite-chip img'), chips()[0]], [null, '❝ (<b>Ústav</b>, 2019)']);
f.value = 'Viz [@nic-takoveho';
f.setSelectionRange(f.value.length, f.value.length);
f.dispatchEvent(new Event('input', { bubbles: true }));
eq('nothing found: no suggestion', (cf.row.querySelector('.tcite-suggest') as HTMLElement).hidden, true);

// ---- the label's menu: edit, open, remove
f.value = 'A [@x|r1, 3] b.';
f.dispatchEvent(new Event('input', { bubbles: true }));
const menuOf = () => [...document.querySelectorAll('.ctx-menu [role="menuitem"], .context-menu [role="menuitem"]')] as HTMLElement[];
cf.row.querySelector<HTMLButtonElement>('.tcite-chip')!.click();
const items = menuOf();
eq('the menu: edit, open the source, remove', items.map((i) => i.textContent?.trim()).filter(Boolean).slice(0, 3), ['Upravit citaci…', 'Otevřít zdroj', 'Odstranit citaci']);
items.find((i) => i.textContent?.includes('Otevřít zdroj'))?.click();
eq('open the source', opened.pop(), 'ref:r1');
cf.row.querySelector<HTMLButtonElement>('.tcite-chip')!.click();
menuOf().find((i) => i.textContent?.includes('Upravit'))?.click();
submit(dialog()!, 'r1', '7');
eq('edit: the place changed, the hint made from the source now', value, 'A [@Novák, 2020|r1, 7] b.');
cf.row.querySelector<HTMLButtonElement>('.tcite-chip')!.click();
menuOf().find((i) => i.textContent?.includes('Odstranit'))?.click();
eq('remove: the mark and its space', value, 'A b.');
// The right button on a label opens the same menu, never the card's or the page's (#486).
f.value = 'A [@x|r1, 3] b.';
f.dispatchEvent(new Event('input', { bubbles: true }));
{
  let outer = 0;
  const onOuter = () => outer++;
  document.body.addEventListener('contextmenu', onOuter);
  const rc = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
  cf.row.querySelector<HTMLButtonElement>('.tcite-chip')!.dispatchEvent(rc);
  eq('right button on a label: its menu', menuOf().map((i) => i.textContent?.trim()).filter(Boolean).slice(0, 3), ['Upravit citaci…', 'Otevřít zdroj', 'Odstranit citaci']);
  eq('…not the browser’s, nor the card’s', [rc.defaultPrevented, outer], [true, 0]);
  document.body.removeEventListener('contextmenu', onOuter);
  menuOf().find((i) => i.textContent?.includes('Odstranit'))?.click();
  eq('…its items work', value, 'A b.');
}

// ---- the clipboard
const clip = (type: 'copy' | 'cut' | 'paste', data: Record<string, string> = {}) => {
  const store: Record<string, string> = { ...data };
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  Object.defineProperty(e, 'clipboardData', { value: { setData: (k: string, v: string) => (store[k] = v), getData: (k: string) => store[k] ?? '' } });
  f.dispatchEvent(e);
  return { store, prevented: e.defaultPrevented };
};
f.value = 'Ráno [@x|r1, 12] přijde.';
f.setSelectionRange(0, 8); // through the mark: the whole mark goes
let c = clip('copy');
eq('copy out: readable citation; within the app: the marks', [c.prevented, c.store['text/plain'], c.store[CITE_MIME]], [true, 'Ráno (Novák, 2020, s. 12)', 'Ráno [@x|r1, 12]']);
f.setSelectionRange(0, 4);
c = clip('copy');
eq('no mark selected: the browser copies as usual', c.prevented, false);
f.setSelectionRange(f.value.length, f.value.length);
c = clip('paste', { [CITE_MIME]: ' [@x|r2]', 'text/plain': ' (Ústav, 2019)' });
eq('paste within the app keeps the mark', [c.prevented, value.endsWith('přijde. [@x|r2]')], [true, true]);
f.setSelectionRange(5, 16);
c = clip('cut');
eq('cut: readable out, the mark removed from the field', [c.store['text/plain'], value], ['(Novák, 2020, s. 12)', 'Ráno  přijde. [@x|r2]']);

// ---- the key by the layout's letter (D-134), not the physical key
f.value = 'Abc';
f.setSelectionRange(3, 3);
f.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
eq('Ctrl+Shift+K by the printed letter opens the dialog', dialog() !== null, true);
dialog()?.close();
f.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyK', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
eq('the physical K printing another letter does not', dialog(), null);

// ---- Enter after the caret left the `[@…`: no suggestion taken, the key stays the field's
f.value = 'Viz [@nov\na dál';
f.setSelectionRange(9, 9);
f.dispatchEvent(new Event('input', { bubbles: true }));
eq('the suggestion is open', (cf.row.querySelector('.tcite-suggest') as HTMLElement).hidden, false);
f.setSelectionRange(f.value.length, f.value.length);
const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
f.dispatchEvent(enter);
eq('Enter elsewhere: not taken, the suggestion closed', [enter.defaultPrevented, (cf.row.querySelector('.tcite-suggest') as HTMLElement).hidden, f.value], [false, true, 'Viz [@nov\na dál']);

// ---- a field redrawn while the dialog was open (a colleague's change): never written
{
  const g = document.createElement('textarea');
  document.body.append(g);
  let wrote = 0;
  g.addEventListener('input', () => wrote++);
  const gf = citeField(g, host);
  g.value = 'Starý text';
  g.setSelectionRange(10, 10);
  gf.insert();
  const dg = dialog()!;
  g.remove(); // the inspector rebuilt meanwhile
  submit(dg, 'r1');
  eq('a field no longer in the page is not written, said why', [wrote, g.value, said.pop()?.includes('mezitím změnil')], [0, 'Starý text', true]);
}

// ---- labels for screen readers
f.value = 'A [@x|r1]';
f.dispatchEvent(new Event('input', { bubbles: true }));
eq('a label: its name without the quote sign, the labels a group', [cf.row.querySelector('.tcite-chip')?.getAttribute('aria-label'), cf.row.querySelector('.tcite-chips')?.getAttribute('role'), f.getAttribute('aria-autocomplete')], ['Citace: (Novák, 2020)', 'group', 'list']);

// ---- the clipboard: nothing selected = the browser's own; a paste never lands inside a mark
f.value = 'A [@x|r1] b';
f.setSelectionRange(4, 4);
eq('copy with nothing selected: not taken', clip('copy').prevented, false);
c = clip('paste', { [CITE_MIME]: '[@y|r2]' });
eq('paste with the caret inside a mark: after it', [c.prevented, value], [true, 'A [@x|r1][@y|r2] b']);
f.value = 'A [@x|r1] b';
f.setSelectionRange(0, 4);
clip('paste', { [CITE_MIME]: 'Z' });
eq('paste over a selection ending inside a mark: the mark taken whole', value, 'Z b');
f.value = 'X [@x|gone]';
f.setSelectionRange(0, f.value.length);
eq('copy of only a missing source’s mark: the text as it is', clip('copy').store['text/plain'], 'X [@x|gone]');

// ---- a selection starting inside a mark takes the whole mark
f.value = 'Ráno [@x|r1, 12] přijde.';
f.setSelectionRange(8, f.value.length);
eq('a selection from inside a mark: the whole mark', clip('copy').store['text/plain'], '(Novák, 2020, s. 12) přijde.');

// ---- read-only: cut and paste leave the field
ro = true;
f.value = 'Ráno [@x|r1, 12] přijde.';
f.setSelectionRange(0, f.value.length);
const saidBefore = said.length;
c = clip('cut');
eq('read-only cut: copied, the field unchanged, nothing said', [c.store['text/plain'], f.value, said.length - saidBefore], ['Ráno (Novák, 2020, s. 12) přijde.', 'Ráno [@x|r1, 12] přijde.', 0]);
eq('read-only paste: not taken', clip('paste', { [CITE_MIME]: 'X' }).prevented, false);
ro = false;

// ---- ⌘ on a Mac
f.value = 'Abc';
f.setSelectionRange(3, 3);
key('K', { metaKey: true, shiftKey: true });
eq('⌘+Shift+K opens the dialog', dialog() !== null, true);
dialog()?.close();

// ---- the field changed while the dialog was open (still in the page): the mark at the end
f.value = 'Abc';
f.setSelectionRange(0, 1);
key('K', { ctrlKey: true, shiftKey: true });
const dch = dialog()!;
f.value = 'Abc def';
submit(dch, 'r1');
eq('changed meanwhile: at the end, never in a wrong place', value, 'Abc def [@Novák, 2020|r1]');

// ---- read-only meanwhile (a dialog open): nothing written
f.value = 'Text';
f.setSelectionRange(4, 4);
const before = inputs;
key('K', { ctrlKey: true, shiftKey: true });
const dro = dialog()!;
ro = true;
submit(dro, 'r1');
eq('read-only meanwhile: nothing written, said why', [inputs, f.value, said.pop()?.includes('jen pro čtení')], [before, 'Text', true]);
ro = false;

// ---- a source whose id a mark cannot hold: said
p.research!.refs.push({ id: 'odd id', type: 'book', title: 'Zvláštní', authors: [], year: '2000' });
key('K', { ctrlKey: true, shiftKey: true });
submit(dialog()!, 'odd id');
eq('an odd id: not inserted, said why', [f.value, said.pop()?.includes('neobvyklé označení')], ['Text', true]);
p.research!.refs.pop();

// ---- a missing source
f.value = 'X [@x|gone]';
f.dispatchEvent(new Event('input', { bubbles: true }));
eq('a missing source: „Smazaný zdroj“', [chips(), cf.row.querySelector('.tcite-chip')?.classList.contains('gone')], [['❝ Smazaný zdroj'], true]);
eq('read view: label as text, missing marked', [citedEl('p', 'x', p, 'A [@x|r1] [@y|gone]').textContent, citedEl('p', 'x', p, '[@y|gone]').querySelector('.gone') !== null], ['A (Novák, 2020) Smazaný zdroj', true]);

// ---- read-only
ro = true;
f.setSelectionRange(0, 0);
key('K', { ctrlKey: true, shiftKey: true });
eq('read-only: no dialog, said why', [dialog(), said.pop()?.includes('jen pro čtení')], [null, true]);
ro = false;

// ---- no sources: said, Rešerše opened
const saved = p.research!.refs;
p.research!.refs = [];
key('K', { ctrlKey: true, shiftKey: true });
eq('no sources: the Rešerše opens', [dialog(), opened.pop()], [null, 'research']);
p.research!.refs = saved;

// ---- the treatment and the outline
{
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  const rr = ensureResearch(q);
  rr.refs.push({ id: 'r1', type: 'book', title: 'Kronika', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' }, { id: 'r2', type: 'book', title: 'Střih', authors: [{ family: 'Svoboda', given: 'Petr' }], year: '2019' });
  q.beatBoard.beats.push({ id: 'b1', title: 'Archiv', text: 'Hana najde kroniku [@x|r1, 12].', color: '', laneId: q.beatBoard.lanes[0].id, start: 1, length: 4, comments: [] });
  q.bible.entities.push({ id: 'e1', kind: 'character', name: 'HANA', description: 'Archivářka [@y|r2] [@z|gone].', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  const scenes = getScenes(q.blocks, q.sceneLock, q.beatBoard.lanes);
  const t = buildTreatment({ title: 'Film', board: q.beatBoard, blocks: q.blocks, scenes, entities: q.bible.entities, research: q });
  const txt = treatmentText(t, DEFAULT_TREATMENT);
  eq('treatment: citations written out', [txt.includes('Hana najde kroniku (Novák, 2020, s. 12).'), txt.includes('Archivářka (Svoboda, 2019).'), txt.includes('[@')], [true, true, false]);
  eq('treatment: the list of sources at the end', /SEZNAM ZDROJŮ\n-+\n\nNOVÁK, Jan\. \S*Kronika/.test(txt) && txt.trimEnd().endsWith('2019.'), true);
  eq('treatment: missing counted', treatmentMissing(t, DEFAULT_TREATMENT), 1);
  const beatsOnly = { ...DEFAULT_TREATMENT, characters: false, places: false, lines: false };
  eq('only the exported parts’ sources', [treatmentSources(t, beatsOnly)?.entries.length, treatmentMissing(t, beatsOnly)], [1, 0]);
  // A place with a citation: in the places part only.
  q.bible.entities.push({ id: 'e2', kind: 'location', name: 'ARCHIV', description: 'Sklep [@w|r2, 3].', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  q.bible.entities[0].description = 'Archivářka.';
  const tp = buildTreatment({ title: 'Film', board: q.beatBoard, blocks: q.blocks, scenes, entities: q.bible.entities, research: q });
  const placesOnly = { ...DEFAULT_TREATMENT, beats: false, characters: false, lines: false };
  const charsOnly = { ...DEFAULT_TREATMENT, beats: false, places: false, lines: false };
  eq('a place’s citation counts in the places part, not the characters', [treatmentSources(tp, placesOnly)?.entries.length, treatmentSources(tp, charsOnly)], [1, null]);
  const docs = treatmentDocs(t, DEFAULT_TREATMENT);
  const els = (bs: readonly unknown[]) => bs.filter((b): b is HTMLElement => b instanceof HTMLElement);
  const all = els(docs[0].blocks).map((b) => b.textContent).join('\n');
  eq('treatment PDF: written out, the list at the end', [all.includes('(Novák, 2020, s. 12)'), all.includes('Seznam zdrojů'), all.includes('[@')], [true, true, false]);
  eq('treatment PDF: a title in italics as an element, never HTML', els(docs[0].blocks).some((b) => b.querySelector('.tr-src i')), true);
  // The screen: labels.
  const t2 = buildTreatment({ title: '', board: q.beatBoard, blocks: q.blocks, scenes, entities: [], research: q });
  const { beatParagraph } = await import('../src/treatment');
  const para = beatParagraph(t2.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats))[0], true, undefined, t2.research);
  eq('treatment on screen: a label', [para.querySelector('.tcite')?.textContent, para.textContent], ['(Novák, 2020, s. 12)', 'Archiv. Hana najde kroniku (Novák, 2020, s. 12).']);
  // Without research: as it was.
  const t3 = buildTreatment({ title: '', board: q.beatBoard, blocks: q.blocks, scenes, entities: [] });
  eq('no research given: no list', treatmentSources(t3, DEFAULT_TREATMENT), null);

  const o = buildOutline(q, scenes);
  const ot = outlineText(o);
  eq('outline: written out, the list at the end', [ot.includes('Hana najde kroniku (Novák, 2020, s. 12).'), /SEZNAM ZDROJŮ\n-+\n\nNOVÁK/.test(ot), ot.includes('Svoboda')], [true, true, false]);
  eq('outline PDF: the list with its first entry', els(outlineDocs(o)[0].blocks).map((b) => b.textContent).join('\n').includes('Seznam zdrojůNOVÁK, Jan'), true);
  deleteRef(q, 'r1');
  const o2 = buildOutline(q, scenes);
  eq('outline: a missing source left out and counted', [outlineText(o2).includes('Hana najde kroniku.'), o2.missing, o2.sources], [true, 1, undefined]);
}

// ---- the list of only cited sources counts citations in cards and the Bible
{
  const { bibliographyText } = await import('../src/researchreport');
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  ensureResearch(q).refs.push({ id: 'r1', type: 'book', title: 'Kronika', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' }, { id: 'r2', type: 'book', title: 'Necitovaná', authors: [{ family: 'Svoboda', given: 'Petr' }], year: '2019' });
  q.bible.entities.push({ id: 'e1', kind: 'character', name: 'HANA', description: 'Viz [@x|r1].', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  const txt = bibliographyText(q, true);
  eq('only cited: the source cited in the Bible, not the uncited one', [txt.includes('Kronika'), txt.includes('Necitovaná')], [true, false]);
}

// ---- the Bible's list shows an entry's citations as labels (#486)
{
  // happy-dom has no `Option` constructor (the browser's `new Option(text, value, defaultSelected, selected)`).
  (globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
    const o = document.createElement('option');
    o.textContent = text;
    if (value !== undefined) o.value = value;
    o.selected = selected;
    return o;
  };
  const { BibleView } = await import('../src/bibleview');
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  ensureResearch(q).refs.push({ id: 'r1', type: 'book', title: 'Kronika', authors: [{ family: 'Novák', given: 'Jan' }], year: '2001' });
  q.bible.entities.push(
    { id: 'e1', kind: 'character', name: 'HANA', description: 'Archivářka [@x|r1, 12] a [@y|gone].', category: '', aliases: [], images: [], updatedAt: 1 } as never,
    { id: 'e2', kind: 'character', name: 'PETR', description: 'Bez citace.', category: '', aliases: [], images: [], updatedAt: 1 } as never,
  );
  const broot = document.createElement('div');
  document.body.append(broot);
  const bv = new BibleView(broot, { project: () => q, scenes: () => getScenes(q.blocks, q.sceneLock), change: () => undefined, openScene: () => undefined, readOnly: () => false, cites: () => ({ ...host, project: () => q }) });
  bv.setVisible(true);
  const labelsOf = (name: string) => {
    const item = [...broot.querySelectorAll<HTMLElement>('.bible-item')].find((i) => i.querySelector('strong')?.textContent === name);
    return [...(item?.querySelectorAll<HTMLElement>('.bible-item-cites .tcite') ?? [])].map((l) => [l.textContent, l.classList.contains('gone')]);
  };
  eq('Bible list: the citations of a description as labels (a missing source marked)', labelsOf('HANA'), [['(Novák, 2001, s. 12)', false], ['Smazaný zdroj', true]]);
  eq('…none without a citation', labelsOf('PETR'), []);
  broot.remove();
}

// ---- the team report writes citations out
{
  const { teamReport } = await import('../src/report');
  const q: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  ensureResearch(q).refs.push({ id: 'r1', type: 'book', title: 'Kronika', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' });
  q.beatBoard.beats.push({ id: 'b1', title: 'Archiv', text: 'Kronika [@x|r1, 12].', color: '', laneId: q.beatBoard.lanes[0].id, start: 1, length: 4, comments: [] });
  const md = teamReport(q, getScenes(q.blocks, q.sceneLock, q.beatBoard.lanes), new Map(q.blocks.map((b, i) => [b.id, i])));
  eq('team report: the citation written out, no mark', [md.includes('Kronika (Novák, 2020, s. 12).'), md.includes('[@')], [true, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
