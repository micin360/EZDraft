// The editor of a research note's text (#352 part B, D-176), in a DOM: typing (every input done on the text,
// never by the browser), Ctrl+B / I / U with and without a selection, headings, lists and checklists drawn
// with their marks hidden (Enter goes on with a list, Backspace removes a mark, a box ticked by a click),
// pictures drawn and removed, a composition read back, pasting and copying with formatting, the limit and a
// read-only note. In the Rešerše workspace: the toolbar with the keys in its tooltips, the commands in
// Soubor ▾ → Rešerše (and so the palette), one Zpět for a format, and the PDF drawing the formatting.
import { settle } from './dom-setup';
const { NoteEditor, NOTE_KEYS, editorOf } = await import('../src/noteeditor');
const { imageLine } = await import('../src/notedoc');
const { imageAddress } = await import('../src/cloud/doclayout');
const { ResearchView } = await import('../src/researchview');
const { noteBody } = await import('../src/researchreport');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { addNote, researchOf } = await import('../src/research');
type Project = import('../src/types').Project;
type Doc = import('../src/notedoc').NoteDoc;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};

const P1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const H1 = imageAddress(P1);
const H2 = `1.${'b'.repeat(32)}`;

// #535 (as #506): the device's spelling check only in its own language – the note's (the project's) language.
{
  const desc = Object.getOwnPropertyDescriptor(navigator, 'language');
  Object.defineProperty(navigator, 'language', { value: 'cs-CZ', configurable: true });
  const host = (lang?: string) => ({ image: () => undefined, change: () => {}, images: () => {}, say: () => {}, readOnly: () => false, max: 100, ...(lang ? { lang: () => lang } : {}) });
  const check = (lang?: string) => new NoteEditor({ text: 'x', spans: [] }, host(lang)).el.spellcheck;
  eq('#535 Czech device: a Czech note checked, an English one not, no language = Czech', [check('cs'), check('en'), check()], [true, false, true]);
  if (desc) Object.defineProperty(navigator, 'language', desc);
  else delete (navigator as unknown as { language?: string }).language;
  const { readProjectFile } = await import('./css-util');
  eq('#535 Rešerše gives its notes the script\'s language', /lang: \(\) => scriptLang\(this\.host\.project\(\)\),/.test(readProjectFile('src/researchview.ts')), true);
}

// ---- a standalone editor
let ro = false;
const changes: { d: Doc; step: boolean }[] = [];
const said: string[] = [];
const dropped: { n: number; pos: number }[] = [];
const mk = (text: string, spans: Doc['spans'] = [], max = 1000) => {
  const ed = new NoteEditor(
    { text, spans },
    {
      image: (h) => (h === H1 ? P1 : undefined),
      change: (d, step) => changes.push({ d, step }),
      images: (files, pos) => dropped.push({ n: files.length, pos }),
      say: (t) => said.push(t),
      readOnly: () => ro,
      max,
    },
  );
  document.body.append(ed.el);
  ed.el.focus();
  return ed;
};
const input = (ed: InstanceType<typeof NoteEditor>, inputType: string, data?: string) => {
  const e = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  ed.el.dispatchEvent(e);
  return e.defaultPrevented;
};
const typeText = (ed: InstanceType<typeof NoteEditor>, t: string) => {
  for (const ch of t) input(ed, 'insertText', ch);
};
const key = (el: Element, k: string, m: Partial<KeyboardEventInit> = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));
const rows = (ed: InstanceType<typeof NoteEditor>) => [...ed.el.querySelectorAll<HTMLElement>('.rs-nl')].map((r) => `${r.className.replace('rs-nl rs-nl-', '')}:${r.querySelector('.rs-nl-text')?.textContent ?? ''}`);

{
  const ed = mk('');
  eq('the editor is a multi-line text box', [ed.el.getAttribute('role'), ed.el.getAttribute('aria-multiline'), ed.el.contentEditable], ['textbox', 'true', 'true']);
  const refused = input(ed, 'insertText', 'A');
  typeText(ed, 'hoj');
  eq('typing: done on the text (the browser never changes the editor itself)', [refused, ed.value, ed.selectionStart, changes[changes.length - 1].step], [true, 'Ahoj', 4, false]);
  key(ed.el, 'b', { ctrlKey: true });
  typeText(ed, 'X');
  eq('Ctrl+B with no selection: the next typed text is bold', [ed.value, ed.spans], ['AhojX', [{ s: 4, e: 5, k: 'bold' }]]);
  eq('…drawn as formatted text', ed.el.querySelector('.fm.fm-b')?.textContent, 'X');
  ed.setSelectionRange(0, 4);
  key(ed.el, 'i', { ctrlKey: true });
  eq('Ctrl+I over a selection: italic, its own step of Zpět', [ed.spans, changes[changes.length - 1].step], [[{ s: 4, e: 5, k: 'bold' }, { s: 0, e: 4, k: 'italic' }], true]);
  ed.setSelectionRange(5, 5);
  input(ed, 'insertParagraph');
  typeText(ed, '- bod');
  eq('„- “ at the start of a line makes a list item (its mark hidden, a bullet drawn)', [rows(ed), ed.el.querySelector('.rs-nl-ul .rs-nl-deco')?.textContent, ed.selectionStart], [['p:AhojX', 'ul:bod'], '•', 11]);
  input(ed, 'insertParagraph');
  eq('Enter in an item: a new item', [ed.value, ed.selectionStart], ['AhojX\n- bod\n- ', 14]);
  input(ed, 'insertParagraph');
  eq('Enter in an empty item: the list ends', [ed.value, rows(ed)], ['AhojX\n- bod\n', ['p:AhojX', 'ul:bod', 'p:']]);
  input(ed, 'deleteContentBackward');
  ed.setSelectionRange(8, 8);
  input(ed, 'deleteContentBackward');
  eq('Backspace at the start of an item removes its mark', [ed.value, rows(ed)], ['AhojX\nbod', ['p:AhojX', 'p:bod']]);
  key(ed.el, '+', { code: 'Digit1', ctrlKey: true, shiftKey: true });
  eq('Ctrl+Shift+1: a heading', [ed.value, rows(ed)[1]], ['AhojX\n# bod', 'h1:bod']);
  key(ed.el, 'í', { code: 'Digit9', ctrlKey: true, shiftKey: true });
  eq('Ctrl+Shift+9: a checklist item (a box drawn)', [ed.value, !!ed.el.querySelector('.rs-nl-todo .rs-nl-check')], ['AhojX\n- [ ] bod', true]);
  ed.el.querySelector<HTMLInputElement>('.rs-nl-check')!.click();
  eq('a click on the box ticks it (one step)', [ed.value, ed.el.querySelector<HTMLInputElement>('.rs-nl-check')!.checked, !!ed.el.querySelector('.rs-nl-done'), changes[changes.length - 1].step], ['AhojX\n- [x] bod', true, true, true]);
  eq('…its key is in the box’s tooltip', ed.el.querySelector('.rs-nl-check')!.getAttribute('title')!.includes(NOTE_KEYS.todo), true);
  // A ticked item: Ctrl+Shift+9 unticks it, the next press removes the checklist (#486).
  key(ed.el, 'í', { code: 'Digit9', ctrlKey: true, shiftKey: true });
  eq('Ctrl+Shift+9 on a ticked item unticks it', ed.value, 'AhojX\n- [ ] bod');
  key(ed.el, 'í', { code: 'Digit9', ctrlKey: true, shiftKey: true });
  eq('…pressed again: the checklist removed', ed.value, 'AhojX\nbod');
  // From a new item: ticked, unticked, removed – the third press on the item.
  key(ed.el, 'í', { code: 'Digit9', ctrlKey: true, shiftKey: true });
  const seq: string[] = [];
  for (let i = 0; i < 3; i++) {
    key(ed.el, 'í', { code: 'Digit9', ctrlKey: true, shiftKey: true });
    seq.push(ed.value);
  }
  eq('an item: ticked, unticked, then removed', seq, ['AhojX\n- [x] bod', 'AhojX\n- [ ] bod', 'AhojX\nbod']);
  ed.el.remove();
}

// ---- pictures, a composition, the clipboard, the limit, read-only
{
  const ed = mk(`Mapa\n${imageLine(H1, 'Praha')}\n${imageLine(H2)}`);
  const figs = [...ed.el.querySelectorAll('.rs-nl-fig')];
  eq('a picture line draws its picture and caption (never editable)', [figs[0].querySelector('img')?.getAttribute('src') === P1, figs[0].querySelector('figcaption')?.textContent, (figs[0] as HTMLElement).contentEditable], [true, 'Praha', 'false']);
  eq('…a picture not here (yet): a placeholder, its line kept', [!!figs[1].querySelector('.rs-nl-missing'), ed.value.includes(H2)], [true, true]);
  ed.setSelectionRange(ed.value.length, ed.value.length);
  typeText(ed, 'x');
  eq('typing after a picture: on a new line', ed.value.endsWith(`${imageLine(H2)}\nx`), true);
  figs[0].querySelector<HTMLElement>('.rs-nl-del')!.click();
  eq('× removes the picture line (one step)', [ed.value, changes[changes.length - 1].step], [`Mapa\n${imageLine(H2)}\nx`, true]);
  ed.setSelectionRange(0, 4);
  const dt = new DataTransfer();
  ed.el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
  eq('copy: the text (no formatting – no HTML)', [dt.getData('text/plain'), dt.getData('text/html')], ['Mapa', '']);
  ed.setSelectionRange(4, 4);
  const paste = new DataTransfer();
  paste.setData('text/plain', 'tučně');
  paste.setData('text/html', '<meta charset="utf-8"><b>tučně</b>');
  ed.el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: paste, bubbles: true, cancelable: true }));
  eq('paste: the text with its bold from the HTML', [ed.value.split('\n')[0], ed.spans], ['Mapatučně', [{ s: 4, e: 9, k: 'bold' }]]);
  ed.setSelectionRange(0, 9);
  const dt2 = new DataTransfer();
  ed.el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt2, bubbles: true, cancelable: true }));
  eq('copy of formatted text: HTML with the bold too', [dt2.getData('text/plain'), dt2.getData('text/html').includes('<b>tučně</b>')], ['Mapatučně', true]);
  // A composition (IME, a dead key): typed by the browser, read back when it ends.
  ed.setSelectionRange(4, 4);
  ed.el.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  const t = ed.el.querySelector('.rs-nl-text')!.firstChild as Text;
  t.data = 'Mapaé';
  window.getSelection()!.setBaseAndExtent(t, 5, t, 5);
  ed.el.dispatchEvent(new Event('compositionend', { bubbles: true }));
  eq('a composition read back; the formatting after it moves along', [ed.value.split('\n')[0], ed.spans], ['Mapaétučně', [{ s: 5, e: 10, k: 'bold' }]]);
  const before = ed.value;
  const small = mk('abc', [], 4);
  small.setSelectionRange(3, 3);
  typeText(small, 'de');
  eq('over the limit: refused and said', [small.value, said[said.length - 1].includes('u konce délky')], ['abcd', true]);
  small.el.remove();
  ro = true;
  const r = mk('jen čtení');
  eq('read-only: not editable, input refused, nothing changed', [r.el.contentEditable, input(r, 'insertText', 'x'), r.value], ['false', true, 'jen čtení']);
  r.el.remove();
  ro = false;
  eq('(the other editor untouched)', ed.value, before);
  ed.el.remove();
}

// ---- refusals redraw, pictures pasted / dropped, text dragged within, a picture never joined with typing
{
  // The window's File (happy-dom's DataTransfer takes only its own; Node has another one globally).
  const WinFile = (window as unknown as { File: typeof File }).File;
  const dragEv = (type: string, dt: DataTransfer) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: dt });
    Object.assign(e, { clientX: 0, clientY: 0 });
    return e;
  };
  const small = mk('abcd', [], 4);
  small.setSelectionRange(4, 4);
  small.el.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  const t = small.el.querySelector('.rs-nl-text')!.firstChild as Text;
  t.data = 'abcdé';
  window.getSelection()!.setBaseAndExtent(t, 5, t, 5);
  small.el.dispatchEvent(new Event('compositionend', { bubbles: true }));
  eq('a composition over the limit: refused, the editor drawn as the text is', [small.value, small.el.textContent], ['abcd', 'abcd']);
  small.el.remove();
  const pics = mk(`Mapa\n${imageLine(H1)}`);
  pics.setSelectionRange(pics.value.length, pics.value.length);
  pics.el.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  pics.el.querySelector('.rs-nl-img')!.append(document.createTextNode('ž'));
  pics.el.dispatchEvent(new Event('compositionend', { bubbles: true }));
  eq('a composition typed on a picture’s row: a line of its own after it (never lost)', pics.value, `Mapa\n${imageLine(H1)}\nž`);
  pics.el.remove();
  const files = mk('Vyber tohle');
  files.setSelectionRange(6, 11);
  const dt = new DataTransfer();
  dt.items.add(new WinFile(['x'], 'a.png', { type: 'image/png' }));
  const n0 = dropped.length;
  files.el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  eq('pictures pasted over a selection: given at its start, the selection stays (they may be refused)', [dropped.slice(n0), files.value], [[{ n: 1, pos: 6 }], 'Vyber tohle']);
  files.setSelectionRange(0, 0);
  const dt2 = new DataTransfer();
  dt2.items.add(new WinFile(['x'], 'b.png', { type: 'image/png' }));
  files.el.dispatchEvent(dragEv('drop', dt2));
  eq('a picture dropped: given at the drop', dropped.slice(n0 + 1), [{ n: 1, pos: 0 }]);
  files.el.remove();
  const mv = mk('Ahoj světe', [{ s: 0, e: 4, k: 'bold' }]);
  mv.setSelectionRange(0, 4);
  const drag = new DataTransfer();
  mv.el.dispatchEvent(dragEv('dragstart', drag));
  mv.setSelectionRange(10, 10);
  mv.el.dispatchEvent(dragEv('drop', drag));
  eq('text dragged within the editor: moved with its bold, one step', [mv.value, mv.spans, changes[changes.length - 1].step], [' světeAhoj', [{ s: 6, e: 10, k: 'bold' }], true]);
  mv.el.remove();
  const many = mk(Array.from({ length: 20 }, (_, i) => imageLine(`1.${i.toString(16).padStart(32, '0')}`)).join('\n'));
  many.setSelectionRange(0, 0);
  const more = new DataTransfer();
  more.setData('text/plain', imageLine(H2));
  const before = many.value;
  many.el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: more, bubbles: true, cancelable: true }));
  eq('a 21st picture pasted as text: refused and said', [many.value === before, said[said.length - 1].includes('nejvýš 20')], [true, true]);
  many.el.remove();
  const step = mk(`a\n${imageLine(H1)}`);
  step.setSelectionRange(step.value.length, step.value.length);
  input(step, 'deleteContentBackward');
  eq('a picture removed by Backspace: its own step (never joined with typing)', [step.value, changes[changes.length - 1].step], ['a\n', true]);
  step.el.remove();
}

// ---- in the Rešerše workspace
{
  const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
  const n = addNote(p, { title: 'Kronika', text: 'Stará kronika' });
  addNote(p, { title: 'Druhá', text: '' });
  const root = document.createElement('div');
  const bar = document.createElement('div');
  document.body.append(bar, root);
  const view = new ResearchView(root, {
    project: () => p,
    scenes: () => getScenes(p.blocks, p.sceneLock),
    change: () => view.refresh(),
    readOnly: () => false,
    skipped: () => undefined,
    say: (t) => said.push(t),
    openScene: () => undefined,
    openEntity: () => undefined,
    openCite: () => undefined,
    images: () => ({ [H1]: P1 }),
  }, bar);
  view.setVisible(true);
  root.querySelector<HTMLElement>(`.rs-item[data-id="${n.id}"]`)!.click();
  const ed = () => editorOf(root.querySelector('[data-pane="left"] [data-field="text"]'))!;
  const tips = [...root.querySelectorAll<HTMLElement>('.rs-fmt [data-cmd]')].map((b) => b.title);
  eq('the toolbar: bold, italic, underline, headings, list, checklist – each with its key', tips, [`Tučné (${NOTE_KEYS.bold})`, `Kurzíva (${NOTE_KEYS.italic})`, `Podtržení (${NOTE_KEYS.underline})`, `Nadpis 1 (${NOTE_KEYS.h1})`, `Nadpis 2 (${NOTE_KEYS.h2})`, `Nadpis 3 (${NOTE_KEYS.h3})`, `Seznam s odrážkami (${NOTE_KEYS.ul})`, `Zaškrtávací seznam / zaškrtnout (${NOTE_KEYS.todo})`]);
  eq('…and a picture button', !!root.querySelector('.rs-fmt .rs-fmt-img'), true);
  ed().el.focus();
  ed().setSelectionRange(0, 5);
  root.querySelector<HTMLElement>('.rs-fmt [data-cmd="bold"]')!.click();
  eq('B on the toolbar: the note is bold there (saved in the project)', researchOf(p).notes[0].fm, [{ s: 0, e: 5, k: 'bold' }]);
  eq('…the button shows it pressed', root.querySelector('.rs-fmt [data-cmd="bold"]')!.getAttribute('aria-pressed'), 'true');
  key(ed().el, 'z', { ctrlKey: true });
  await settle();
  eq('Ctrl+Z: one Zpět takes the format off (the text stays)', [researchOf(p).notes[0].fm, researchOf(p).notes[0].text], [undefined, 'Stará kronika']);
  key(ed().el, 'y', { ctrlKey: true });
  await settle();
  eq('Ctrl+Y: Znovu puts it back', researchOf(p).notes[0].fm, [{ s: 0, e: 5, k: 'bold' }]);
  const items = view.menuItems(true);
  const h1 = items.find((x) => x.label === 'Text poznámky: Nadpis 1');
  eq('the commands in Soubor ▾ → Rešerše (and the palette) with their keys', [h1?.hint, items.find((x) => x.label === 'Text poznámky: Tučné')?.hint, !!items.find((x) => x.label === 'Text poznámky: Vložit obrázek…')], [NOTE_KEYS.h1, NOTE_KEYS.bold, true]);
  ed().el.focus();
  ed().setSelectionRange(3, 3);
  h1!.action!();
  eq('…Nadpis 1 from the menu: the caret’s line is a heading', researchOf(p).notes[0].text, '# Stará kronika');
  eq('…drawn as one (its mark hidden)', root.querySelector('[data-pane="left"] .rs-nl-h1 .rs-nl-text')?.textContent, 'Stará kronika');
  view.setVisible(false);
  root.remove();
  bar.remove();
}

// ---- the PDF draws the formatting
{
  const box = noteBody(`# Titul\n- bod\n- [x] hotovo\nViz [[Kronika]] tučně\n${imageLine(H1, 'Praha')}`, [{ s: 43, e: 48, k: 'bold' }], (h) => (h === H1 ? P1 : undefined));
  const lines = [...box.querySelectorAll('.rr-line')].map((l) => `${l.className.replace('rr-line rr-', '')}:${l.textContent}`);
  eq('the PDF: a heading, a bullet, a ticked box, a link as its name', lines, ['h1:Titul', 'ul:•bod', 'done:☑hotovo', 'p:Viz Kronika tučně']);
  eq('…the bold after the link on its word (the brackets gone)', box.querySelector('.fm-b')?.textContent, 'tučně');
  eq('…the picture with its caption', [box.querySelector('.rr-fig img')?.getAttribute('src') === P1, box.querySelector('.rr-fig figcaption')?.textContent], [true, 'Praha']);
  // The whole report: the note's formatting and its picture from the project; every line after the first is
  // a block of its own (a long note goes on to the next page).
  const { researchDocs } = await import('../src/researchreport');
  const q = newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
  addNote(q, { title: 'Dlouhá', text: `Úvod tučně\n${imageLine(H1)}\nKonec`, fm: [{ s: 5, e: 10, k: 'bold' }] });
  q.scriptImages = { [H1]: P1 };
  const blocks = researchDocs(q, getScenes(q.blocks, q.sceneLock))[0].blocks.filter((b): b is HTMLElement => b instanceof HTMLElement);
  const notes = blocks.filter((b) => b.classList.contains('rr-note') || b.classList.contains('rr-note-cont'));
  eq('the PDF of the research: the bold, the picture, a block per line (the title with the first)', [blocks.some((b) => b.querySelector('.fm-b')?.textContent === 'tučně'), blocks.some((b) => b.querySelector('.rr-fig img')?.getAttribute('src') === P1), notes.length, notes[0].textContent?.includes('Dlouhá'), notes[notes.length - 1].classList.contains('rr-note-end')], [true, true, 3, true, true]);
}

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
