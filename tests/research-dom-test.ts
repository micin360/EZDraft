// The Rešerše workspace in a DOM (#284, D-149): notes and sources, keys (Ctrl+Enter, Ctrl+Shift+Enter,
// Alt+↑/↓, Alt+Delete, Ctrl+F), links (a deleted target hidden, the link kept), deleting a cited source
// only when asked (one Zpět brings all back), the citation style, read-only, tooltips naming the keys.
import { settle } from './dom-setup';
const { ResearchView, RESEARCH_KEYS, researchKey, namesToText, textToNames } = await import('../src/researchview');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { addRef, addCite, addNote, researchOf } = await import('../src/research');
const { editorOf } = await import('../src/noteeditor');
const { captureFocus, restoreFocus } = await import('../src/focusreturn');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' },
  { id: 'a1', type: 'action', text: 'Hana čte starou kroniku.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁMĚSTÍ - NOC' },
]);
p.bible.entities.push({ id: 'e1', kind: 'character', name: 'HANA' } as Project['bible']['entities'][number]);
let ro = false;
let changes = 0;
const said: string[] = [];
const opened: string[] = [];
const root = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, root);
const view = new ResearchView(
  root,
  {
    project: () => p,
    scenes: () => getScenes(p.blocks, p.sceneLock),
    change: () => changes++,
    readOnly: () => ro,
    skipped: () => said.push('skipped'),
    say: (t) => said.push(t),
    openScene: (id) => opened.push(`scene:${id}`),
    openEntity: (id) => opened.push(`ent:${id}`),
    openCite: (c) => opened.push(`cite:${c.id}`),
  },
  bar,
);
view.setVisible(true);

const items = () => [...root.querySelectorAll<HTMLElement>('.rs-item')].map((b) => b.querySelector('.rs-item-name')!.textContent);
const key = (el: Element, k: string, m: Partial<KeyboardEventInit> = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const field = <T extends HTMLElement = HTMLInputElement>(f: string) => root.querySelector<T>(`[data-field="${f}"]`)!;
const blur = async () => {
  (document.activeElement as HTMLElement | null)?.blur();
  await settle();
};

// ---- keys (pure)
const ev = (k: string, m: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, ...m });
eq('keys map to commands', [researchKey(ev('Enter', { ctrlKey: true })), researchKey(ev('Enter', { ctrlKey: true, shiftKey: true })), researchKey(ev('ArrowUp', { altKey: true })), researchKey(ev('Delete', { altKey: true })), researchKey(ev('f', { ctrlKey: true })), researchKey(ev('z', { ctrlKey: true })), researchKey(ev('x'))], ['addNote', 'addRef', 'up', 'del', 'find', 'undo', null]);
eq('names: text round trip', namesToText(textToNames('Novák, Jan\nNárodní filmový archiv')), 'Novák, Jan\nNárodní filmový archiv');

// ---- tooltips and the empty state
const titles = [...bar.querySelectorAll<HTMLElement>('button')].map((b) => b.title);
eq('„+ Poznámka“ and „+ Zdroj“ name their keys', [titles.some((t) => t.includes(RESEARCH_KEYS.addNote)), titles.some((t) => t.includes(RESEARCH_KEYS.addRef))], [true, true]);
eq('an empty research says how to start', root.querySelector('.sn-empty')!.textContent!.includes(RESEARCH_KEYS.addNote), true);

// ---- notes
bar.querySelector<HTMLButtonElement>('.rs-add-note')!.click();
eq('a note added, its title focused', [items().length, (document.activeElement as HTMLElement).dataset.field], [1, 'title']);
// #535: the note's title and quote follow the note's (the script's) language – the device's check only in its own
// (this DOM's device is English, the project Czech: off).
{
  const { systemSpellcheck } = await import('../src/spell/system');
  const q = root.querySelector<HTMLTextAreaElement>('[data-field="quote"]');
  eq('#535 title and quote of a Czech note on an English device: no device spelling check', [systemSpellcheck('cs'), field('title').spellcheck, q?.spellcheck], [false, false, false]);
}
type(field('title'), 'Kronika 1890');
type(field('title'), 'Kronika 1891');
eq('typing renames the list item at once', items(), ['Kronika 1891']);
await blur();
key(root.querySelector('.rs-item')!, 'Enter', { ctrlKey: true });
eq('Ctrl+Enter adds the next note', items().length, 2);
type(field('title'), 'Druhá');
await blur();
eq('both notes in the project', researchOf(p).notes.map((n) => n.title), ['Kronika 1891', 'Druhá']);
key(root.querySelector('.rs-item[aria-current="true"]')!, 'ArrowUp', { altKey: true });
eq('Alt+↑ moves the chosen note up', researchOf(p).notes.map((n) => n.title), ['Druhá', 'Kronika 1891']);
key(root.querySelector('.rs-item')!, 'z', { ctrlKey: true });
eq('Zpět undoes the move', researchOf(p).notes.map((n) => n.title), ['Kronika 1891', 'Druhá']);
key(root.querySelector('.rs-item')!, 'z', { ctrlKey: true });
eq('Zpět undoes the typed title in one step', researchOf(p).notes.map((n) => n.title), ['Kronika 1891', '']);
key(root.querySelector('.rs-item')!, 'y', { ctrlKey: true });
eq('Znovu redoes it', researchOf(p).notes.map((n) => n.title), ['Kronika 1891', 'Druhá']);

// ---- typing into a note a collaborator deleted meanwhile: said at once, never silently lost
{
  root.querySelectorAll<HTMLElement>('.rs-item')[1].click();
  const gone = researchOf(p).notes[1];
  researchOf(p).notes.splice(1, 1);
  const before = said.length;
  // The note's text is the rich-text editor (#352 part B): typed through it.
  editorOf(field<HTMLElement>('text'))!.replaceRange(0, 0, 'Píšu dál.', undefined, false);
  eq('a deleted note: said, nothing written', [said.slice(before).some((t) => t.includes('mezitím smazal kolega')), researchOf(p).notes.length], [true, 1]);
  researchOf(p).notes.splice(1, 0, gone);
  await blur();
  view.refresh();
}

// ---- links: a scene and a character; a deleted scene hidden, the link kept
root.querySelector<HTMLElement>('.rs-item')!.click();
const link = field<HTMLSelectElement>('link');
const groups = [...link.querySelectorAll('optgroup')].map((g) => g.label);
eq('„Propojit s…“ offers characters, scenes and other notes', ['Postavy', 'Scény', 'Poznámky'].every((g) => groups.includes(g)), true);
link.value = 'scene:s2';
link.dispatchEvent(new Event('change', { bubbles: true }));
field<HTMLSelectElement>('link').value = 'ent:e1';
field<HTMLSelectElement>('link').dispatchEvent(new Event('change', { bubbles: true }));
const chips = () => [...root.querySelectorAll('.rs-chip-go')].map((c) => c.textContent);
eq('two links shown as chips', chips().length, 2);
root.querySelector<HTMLButtonElement>('.rs-chip-ent .rs-chip-go')!.click();
eq('a chip opens its target', opened.pop(), 'ent:e1');
p.blocks = p.blocks.filter((b) => b.id !== 's2');
view.refresh();
eq('a field being edited stays, the chip of the deleted scene goes at once (#696)', [document.activeElement?.isConnected, chips().length], [true, 1]);
await blur();
eq('a deleted scene: its chip hidden, the link kept', [chips().length, researchOf(p).notes[0].links.length], [1, 2]);

// ---- sources: the cited one is deleted only when asked; one Zpět brings all back
const src = addRef(p, { title: 'Dějiny města', authors: [{ family: 'Novák', given: 'Jan' }], year: '1990', type: 'book' });
addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Hana' }, src.id, 's. 12');
addNote(p, { title: 'Citát', quote: 'Kronika praví…', ref: src.id });
view.focusRef(src.id);
eq('the source shows where it is cited', root.querySelector('.rs-use')!.textContent!.includes('„Hana“ (s. 12)'), true);
eq('„Smazat zdroj“ is in the detail’s row of actions (it sticks above the status bar, #486)', root.querySelector('.rs-detail > .rs-acts .btn.danger')?.textContent, 'Smazat zdroj');
eq('the preview follows the project style (ISO 690)', root.querySelector('.rs-bib')!.textContent, 'NOVÁK, Jan. Dějiny města. 1990.');
let asked = '';
let answer = false;
(window as unknown as { confirm: (m: string) => boolean }).confirm = (m: string) => ((asked = m), answer);
await blur();
key(root.querySelector('.rs-item[aria-current="true"]')!, 'Delete', { altKey: true });
await settle();
eq('deleting a cited source asks first (the quoting note is said to stay)', [asked.includes('citovaný 1×'), asked.includes('Poznámka, která z něj cituje, zůstane')], [true, true]);
eq('„Zrušit“ keeps everything', [researchOf(p).refs.length, researchOf(p).cites.length], [1, 1]);
answer = true;
key(root.querySelector('.rs-item[aria-current="true"]')!, 'Delete', { altKey: true });
await settle();
eq('„Smazat zdroj a citace“ removes the source and its citations; the note stays without it', [researchOf(p).refs.length, researchOf(p).cites.length, researchOf(p).notes.length, researchOf(p).notes.some((n) => n.ref)], [0, 0, 3, false]);
view.undo();
eq('one Zpět brings them all back', [researchOf(p).refs.length, researchOf(p).cites.length, researchOf(p).notes.length], [1, 1, 3]);
eq('…the note’s source too', researchOf(p).notes.some((n) => n.ref === src.id), true);
// A source only quoted in a note (not cited in the script): deleted without asking, the note stays.
const only = addRef(p, { title: 'Jen citát' });
addNote(p, { title: 'Z něj', quote: 'Q', ref: only.id });
view.focusRef(only.id);
await blur();
asked = '';
key(root.querySelector('.rs-item[aria-current="true"]')!, 'Delete', { altKey: true });
await settle();
eq('a source not cited in the script: no question, the note stays without it', [asked, researchOf(p).refs.some((r) => r.id === only.id), researchOf(p).notes.find((n) => n.title === 'Z něj')?.ref], ['', false, undefined]);
view.undo();

// ---- citation style: a step of the history
const style = bar.querySelector<HTMLSelectElement>('.rs-style')!;
style.value = 'apa';
style.dispatchEvent(new Event('change', { bubbles: true }));
eq('the style is a project setting', researchOf(p).style, 'apa');
view.undo();
eq('Zpět restores the default style', researchOf(p).style, undefined);

// ---- a citation whose text left the script: said in the list of sources
const cited = researchOf(p).refs[0];
researchOf(p).cites.push({ id: 'lost', blockId: 'gone', start: 0, end: 3, quote: 'Nic', ref: cited.id });
await blur();
root.querySelector<HTMLElement>('[data-tab="refs"]')!.click();
eq('the list says „bez ukotvení“', root.querySelector(`.rs-item[data-id="${cited.id}"] .rs-item-sub`)!.textContent!.includes('1× bez ukotvení'), true);
researchOf(p).cites.pop();

// ---- shown by Alt+9 with the focus nowhere: its keys work at once
await blur();
view.setVisible(false);
view.setVisible(true);
eq('shown: the focus goes into the workspace', root.contains(document.activeElement), true);
const n0 = researchOf(p).notes.length;
key(bar.querySelector('.rs-add-note')!, 'Enter', { ctrlKey: true });
eq('its keys work from the bar too', researchOf(p).notes.length, n0 + 1);
view.undo();
await blur();

// ---- the focus left the workspace (a click on a heading, the page): its keys still work (#304)
{
  root.querySelector<HTMLElement>('[data-tab="notes"]')!.click();
  const chosen = root.querySelector<HTMLElement>('.rs-item')!;
  chosen.click();
  await blur();
  const order = () => researchOf(p).notes.map((n) => n.id);
  const before = order();
  const id = root.querySelector<HTMLElement>('.rs-item[aria-current="true"]')?.dataset.id;
  key(document.body, 'ArrowDown', { altKey: true });
  eq('page focused: Alt+↓ moves the chosen note', order().indexOf(id!), before.indexOf(id!) + 1);
  await blur();
  key(document.body, 'ArrowUp', { altKey: true });
  eq('page focused: Alt+↑ moves it back', order(), before);
  await blur();
  const n1 = researchOf(p).notes.length;
  key(document.body, 'Enter', { ctrlKey: true });
  eq('page focused: Ctrl+Enter adds a note', researchOf(p).notes.length, n1 + 1);
  view.undo();
  await blur();
  const other = document.createElement('input');
  document.body.append(other);
  other.focus();
  key(other, 'Enter', { ctrlKey: true });
  eq('another field: not ours', researchOf(p).notes.length, n1);
  other.remove();
  const dlg = document.createElement('dialog');
  dlg.setAttribute('open', '');
  document.body.append(dlg);
  key(document.body, 'Delete', { altKey: true });
  eq('under a dialog: nothing deleted', researchOf(p).notes.length, n1);
  dlg.remove();
  document.body.classList.add('hub-open');
  key(document.body, 'Enter', { ctrlKey: true });
  eq('under the hub: nothing', researchOf(p).notes.length, n1);
  document.body.classList.remove('hub-open');
  key(document.body, 'f', { ctrlKey: true, code: 'KeyF' });
  eq('page focused: Ctrl+F focuses the search', (document.activeElement as HTMLElement).classList.contains('rs-search'), true);
  await blur();
  const z = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
  document.body.dispatchEvent(z);
  eq('Ctrl+Z on the page is left to the page (the toolbar ↶)', z.defaultPrevented, false);
  view.setVisible(false);
  key(document.body, 'Enter', { ctrlKey: true });
  eq('hidden: nothing', researchOf(p).notes.length, n1);
  view.setVisible(true);
  root.querySelector<HTMLElement>('.rs-item')!.click();
  await blur();
  key(document.body, 'Delete', { altKey: true });
  await settle();
  eq('page focused: Alt+Delete deletes the chosen note', researchOf(p).notes.length, n1 - 1);
  view.undo();
  await blur();
}

// ---- search
key(root.querySelector('.rs-item')!, 'f', { ctrlKey: true });
eq('Ctrl+F focuses the search', (document.activeElement as HTMLElement).classList.contains('rs-search'), true);
root.querySelector<HTMLElement>('[data-tab="notes"]')!.click();
type(root.querySelector<HTMLInputElement>('.rs-search')!, 'kronika');
eq('search filters the notes (also by text and quote)', items().sort(), ['Citát', 'Kronika 1891'].sort());

// ---- „+ Poznámka“ clicked right after typing a title (#486): the click is never lost to a redraw
{
  await blur();
  root.querySelector<HTMLElement>('.rs-item')!.click();
  const t = field('title');
  t.focus();
  const was = t.value;
  type(t, 'Dopis');
  const n0 = researchOf(p).notes.length;
  const add = bar.querySelector<HTMLButtonElement>('.rs-add-note')!;
  // As in a browser: the press, the title's change, the app's redraw request, the focus on the button …
  add.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  t.dispatchEvent(new Event('change', { bubbles: true }));
  view.refresh();
  add.focus();
  await settle();
  // … then the release and the click (a button replaced under the pointer gets none).
  add.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  if (add.isConnected) add.click();
  await settle();
  eq('the first click on „+ Poznámka“ after a title adds a note', researchOf(p).notes.length, n0 + 1);
  eq('…its empty title focused (what is typed goes there, never to the renamed one)', [document.activeElement === field('title'), field('title').value], [true, '']);
  eq('…the renamed note keeps its name', researchOf(p).notes.some((n) => n.title === 'Dopis'), true);
  await blur();
  view.undo();
  view.undo();
  eq('Zpět: the note and the title back', [researchOf(p).notes.length, researchOf(p).notes.some((n) => n.title === was)], [n0, true]);
  // A change that came while typing (a colleague's note) is drawn after the press is released, never during it.
  root.querySelector<HTMLElement>('.rs-item')!.click();
  field('title').focus();
  const zot = bar.querySelector<HTMLButtonElement>('.rs-zotero')!;
  zot.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  const extra = addNote(p, { title: 'Od kolegy' });
  view.refresh();
  zot.focus();
  await settle();
  const during = items().includes('Od kolegy');
  zot.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  await settle();
  eq('a change while typing: not drawn while the mouse is pressed, drawn after the release', [during, items().includes('Od kolegy')], [false, true]);
  researchOf(p).notes = researchOf(p).notes.filter((n) => n.id !== extra.id);
  await blur();
  view.refresh();
  // #535: the command palette opened while typing (a change came meanwhile) – the field is not drawn again while
  // the focus is in the palette (it comes back to this very field with its caret); drawn once the field is left.
  root.querySelector<HTMLElement>('.rs-item')!.click();
  const typed = field('title');
  typed.focus();
  const extra2 = addNote(p, { title: 'Ještě od kolegy' });
  view.refresh();
  const pal = document.createElement('dialog');
  pal.className = 'palette';
  const palInput = document.createElement('input');
  pal.append(palInput);
  document.body.append(pal);
  // As the app's palette: the focus captured (main.ts opened), the palette focused.
  const held = captureFocus();
  pal.setAttribute('open', '');
  palInput.focus();
  root.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await settle();
  await new Promise((r) => setTimeout(r, 10));
  eq('#535 the focus in the command palette: the field is kept (not drawn again)', [typed.isConnected, items().includes('Ještě od kolegy')], [true, true]);
  // A collaborator's change while the palette is open: drawn around the field (#696).
  const extra3 = addNote(p, { title: 'Během palety' });
  view.refresh();
  eq('#535 … a change while the palette is open: the field kept, the change shown', [typed.isConnected, items().includes('Během palety')], [true, true]);
  pal.removeAttribute('open');
  restoreFocus(held);
  eq('… the focus back in the same field', document.activeElement === typed, true);
  await blur();
  await new Promise((r) => setTimeout(r, 10));
  eq('… the field left: both changes drawn', [items().includes('Ještě od kolegy'), items().includes('Během palety')], [true, true]);
  researchOf(p).notes = researchOf(p).notes.filter((n) => n.id !== extra2.id && n.id !== extra3.id);
  pal.remove();
  view.refresh();
}

// ---- read-only (an older app's level, D-114)
ro = true;
view.refresh();
await blur();
view.refresh();
eq('read-only: nothing to add, fields disabled', [bar.querySelector<HTMLButtonElement>('.rs-add-note')!.disabled, root.querySelector('.rs-acts'), changes > 0], [true, null, true]);
const before = researchOf(p).notes.length;
view.run('addNote');
eq('read-only: keys add nothing', researchOf(p).notes.length, before);

ro = false;

// ---- the print outputs (G4): the „Zdroje“ page of the script's PDF, the list as text, the PDF of the research
{
  const { citationRows, bibliographyText, sourcesPage, researchDocs } = await import('../src/researchreport');
  const q: Project = newProject([
    { id: 'h1', type: 'scene', text: 'INT. ARCHIV - DEN' },
    { id: 'x1', type: 'action', text: 'Hana čte kroniku.' },
    { id: 'h2', type: 'scene', text: 'EXT. NÁMĚSTÍ - NOC' },
    { id: 'x2', type: 'action', text: 'Dav se rozchází.' },
  ]);
  const ra = addRef(q, { title: 'Alfa', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' });
  const rb = addRef(q, { title: 'Beta', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' });
  const rc = addRef(q, { title: 'Necitovaná', authors: [{ family: 'Zíka' }], year: '1999' });
  addCite(q, { blockId: 'x2', start: 0, end: 3, quote: 'Dav' }, rb.id, '7');
  addCite(q, { blockId: 'x1', start: 5, end: 8, quote: 'čte' }, ra.id);
  addCite(q, { blockId: 'x1', start: 0, end: 4, quote: 'Pryč' }, rc.id); // its text is not in the script
  const sc = getScenes(q.blocks, q.sceneLock);
  const rows = citationRows(q, sc, (i) => i + 1);
  eq('citations in the script’s order, with scene and page; one without its text left out', rows.map((r) => [r.scene, r.page, r.text, r.cite]), [['Sc. 1', 2, 'čte', '(Novák, 2020a)'], ['Sc. 2', 4, 'Dav', '(Novák, 2020b, s. 7)']]);
  const txt = bibliographyText(q, true);
  eq('the list of cited sources: only cited and anchored, 2020a / 2020b', [txt.startsWith('Seznam zdrojů'), txt.includes('2020a'), txt.includes('2020b'), txt.includes('Necitovaná')], [true, true, true, false]);
  eq('the list of all sources has the uncited one', bibliographyText(q).includes('Necitovaná'), true);
  const page = sourcesPage(q, sc, (i) => i + 1);
  eq('the „Zdroje“ page: rows with pages, then the cited sources', [page.querySelectorAll('.pn-item').length, page.querySelector('.pn-head')!.textContent, page.querySelectorAll('.rr-bib').length], [2, 'Sc. 1 · s. 2', 2]);
  addNote(q, { title: 'Citát', quote: 'Věta.', ref: ra.id, page: '3' });
  const docs = researchDocs(q, sc);
  const body = docs.flatMap((d) => d.blocks).map((b) => (b instanceof HTMLElement ? b.textContent : '')).join('\n');
  eq('the PDF of the research: notes with their citation, all sources', [body.includes('„Věta.“ (Novák, 2020a, s. 3)'), body.includes('Necitovaná')], [true, true]);
  // The script's print: the „Zdroje“ page only when asked, never in Sides.
  const { printProject, DEFAULT_PRINT } = await import('../src/print');
  (window as unknown as { print: () => void }).print = () => undefined;
  const proot = document.createElement('div');
  proot.id = 'print-root';
  document.body.append(proot);
  const ctx = { labels: new Map(sc.map((x) => [x.id, x.label])), scenes: sc, blockOrder: new Map(q.blocks.map((b, i) => [b.id, i])) };
  printProject(q, { ...DEFAULT_PRINT, titlePage: false }, ctx as never);
  const off = proot.querySelectorAll('.print-sources').length;
  printProject(q, { ...DEFAULT_PRINT, titlePage: false, sources: true }, ctx as never);
  const on = proot.querySelectorAll('.print-sources').length;
  printProject(q, { ...DEFAULT_PRINT, titlePage: false, sources: true }, { ...ctx, sides: { sceneIds: new Set(['h2']), label: 'SIDES' } } as never);
  eq('print: „Seznam zdrojů“ off by default, on when asked, never in Sides', [DEFAULT_PRINT.sources, off, on, proot.querySelectorAll('.print-sources').length], [false, 0, 1, 0]);
  proot.remove();
}

// ---- the app: the Alt+9 button, the Citace button, Soubor ▾ → Rešerše lists every key
const { readFileSync } = await import('node:fs');
const { CITE_KEY } = await import('../src/citeview');
const html = readFileSync('index.html', 'utf8');
eq('the switcher button: Alt+9 in its tooltip', /data-workspace="research"[^>]*aria-keyshortcuts="Alt\+9"[^>]*title="[^"]*\(Alt\+9\)"/.test(html), true);
eq('the Citace button names its key', html.includes(`id="btn-cite"`) && /id="btn-cite"[^>]*title="[^"]*\(Ctrl\+Shift\+K\)"/.test(html), true);
// A long source's „Smazat zdroj“ stays in view above the status bar (#486): its row sticks to the bottom.
const css = readFileSync('src/styles/research.css', 'utf8').replace(/\r\n/g, '\n');
const acts = /\.rs-detail > \.rs-acts \{([^}]*)\}/.exec(css)?.[1] ?? '';
eq('the actions of a note / source stick to the bottom of the detail', [/position: sticky;/.test(acts), /bottom: 0;/.test(acts), /background: var\(--bg-app\);/.test(acts)], [true, true, true]);
// A file's error in Czech (#485, #486): import and export say it through errText, never the raw text.
const rv = readFileSync('src/researchview.ts', 'utf8');
eq('Rešerše shows file errors through errText', [rv.includes('`Export se nezdařil.\\n${errText(e)}`'), rv.includes('notify(errText(e))'), rv.includes('e instanceof Error ? e.message')], [true, true, false]);
const main = readFileSync('src/main.ts', 'utf8');
eq('Soubor ▾ → Rešerše lists every key', (['addNote', 'addRef', 'up', 'down', 'del', 'find'] as const).every((k) => main.includes(`hint: RESEARCH_KEYS.${k}`)) && main.includes('hint: CITE_KEY'), true);
eq('the citation key is Ctrl+Shift+K', CITE_KEY, 'Ctrl+Shift+K');

// ---- #520: the bar in a narrow window – the tools that do not fit the context bar go into „Další ▾“
{
  const { menuCommands } = await import('../src/commands');
  const ctx = document.createElement('div');
  ctx.className = 'bar bar-ctx';
  const slot = document.createElement('div');
  ctx.append(slot);
  const root2 = document.createElement('div');
  document.body.append(ctx, root2);
  const p2 = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  const v2 = new ResearchView(root2, { project: () => p2, scenes: () => [], change: () => {}, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {} }, slot);
  v2.setVisible(true);
  await settle();
  const more = () => slot.querySelector<HTMLButtonElement>('.rs-more')!;
  const moved = (el: Element) => el.hasAttribute('data-overflow');
  const ov = () => v2['overflow'] as { el: HTMLElement }[];
  const label = (el: Element) => (el.textContent ?? '').trim() || el.getAttribute('aria-label');
  eq('#520 „Další ▾“ is a menu button at the end of the bar, hidden while everything fits (no layout here)', [more().getAttribute('aria-haspopup'), more().hidden, slot.lastElementChild === more()], ['menu', true, true]);
  // A bar 700 px wide: every tool that may move is 100 px, the rest 400 px.
  let width = 700;
  Object.defineProperty(ctx, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(ctx, 'scrollWidth', { configurable: true, get: () => 400 + 100 * ov().filter((o) => o.el.isConnected && !moved(o.el)).length });
  slot.getClientRects = (() => [{}]) as never;
  v2['fitBar'](null);
  const inBar = () => [...slot.children].filter((el) => !moved(el) && !(el as HTMLElement).hidden).map(label);
  eq('#520 narrow: the least used go first (Zotero, Import, the style), Export stays; the adding and history stay', [inBar().includes('Zotero ▾'), inBar().includes('Import…'), !!slot.querySelector('.rs-style[data-overflow]'), inBar().includes('Export ▾'), inBar().includes('+ Poznámka'), inBar().includes('+ Zdroj'), inBar().includes('←'), more().hidden], [false, false, true, true, true, true, true, false]);
  more().click();
  await settle();
  const menu = [...document.querySelectorAll('[role="menu"]')].map((m) => m.textContent ?? '').join(' | ');
  eq('#520 the menu: the moved tools in the bar’s order', [menu.includes('Import…'), menu.indexOf('Import…') < menu.indexOf('Zotero'), menu.indexOf('Zotero') < menu.indexOf('Citační styl')], [true, true, true]);
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  const cmds = menuCommands(v2.overflowItems(), 'Rešerše – lišta', 'bar:research');
  eq('#520 the palette offers the moved tools (the style’s choices, Zotero’s commands), not those in the bar', [cmds.some((c) => c.label === 'Import…'), cmds.some((c) => c.label.includes('Chicago') || c.label.includes('APA')), cmds.some((c) => c.label === 'Import ze Zotera…'), cmds.some((c) => c.label.includes('PDF rešerše'))], [true, true, true, false]);
  const style = cmds.find((c) => !!c.group?.endsWith('Citační styl') && !c.label.startsWith('✓'))!;
  style.run();
  await settle();
  eq('#520 a style chosen in „Další ▾“ is the project’s style', [style.label, researchOf(p2).style], ['APA 7', 'apa']);
  width = 350;
  v2['fitBar'](null);
  eq('#520 narrower still: Export goes last; the bar still scrolls beyond (never wraps)', [inBar().includes('Export ▾'), inBar().includes('+ Poznámka'), more().hidden], [false, true, false]);
  more().focus();
  width = 5000;
  v2['fitBar'](document.activeElement);
  eq('#520 wide again: all back in the bar, „Další ▾“ hidden, its focus to a tool back in the bar', [ov().some((o) => moved(o.el)), more().hidden, slot.contains(document.activeElement), document.activeElement !== more(), (document.activeElement?.textContent ?? '').trim()], [false, true, true, true, 'Zotero ▾']);
  width = 700;
  v2['render']();
  eq('#520 drawn again (an edit): fitted again at once; the focused tool now in „Další ▾“ gives it the focus', [more().hidden, !!slot.querySelector('[data-overflow]'), document.activeElement === more()], [false, true, true]);
  const css = readFileSync('src/styles/research.css', 'utf8').replace(/\r\n/g, '\n');
  eq('#520 a moved tool and a hidden „Další ▾“ are not drawn in the context bar', /#ctx-research \[data-overflow\],\n#ctx-research \[hidden\],\n\.rs-tools \[hidden\] \{\n {2}display: none !important;/.test(css), true);
  const main = readFileSync('src/main.ts', 'utf8');
  eq('#520 the app offers them in the palette', main.includes("menuCommands(researchView.overflowItems(), 'Rešerše – lišta', 'bar:research')"), true);
  ctx.remove();
  root2.remove();
}

// #763: a note's title written in, then an import (Zotero, a file) shows the sources: the caret never in a source's title.
{
  const draw = () => (view as unknown as { render(): void }).render();
  ro = false;
  view.tab = 'refs';
  draw();
  root.querySelector<HTMLElement>('.rs-item')?.click();
  const source = !!field('title');
  view.tab = 'notes';
  draw();
  root.querySelector<HTMLElement>('.rs-item')?.click();
  field('title')?.focus();
  const wrote = (document.activeElement as HTMLElement).dataset.field;
  draw();
  const same = (document.activeElement as HTMLElement).dataset.field;
  view.tab = 'refs';
  draw();
  eq('#763 the tab changed under a title written in: the focus on the tab, not in the title of a source (drawn again in place: it stays)', [source, wrote, same, (document.activeElement as HTMLElement).dataset.tab], [true, 'title', 'title', 'refs']);
}

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
