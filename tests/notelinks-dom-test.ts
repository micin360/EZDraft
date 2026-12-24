// Linked notes in the Rešerše workspace (#352, D-176), in a DOM: the kinds filter, `[[` suggesting and
// inserting a link (Zpět in the note's text), following a link (Ctrl+Enter) and opening it beside
// (Alt+Enter), back / forward (Alt+← / Alt+→), renaming rewrites links in one Zpět, templates, the README
// opening once, the commands for Soubor ▾ → Rešerše (and the palette) and the keys in the tooltips.
import { settle } from './dom-setup';
const { ResearchView, RESEARCH_KEYS, researchKey } = await import('../src/researchview');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { addNote, researchOf, updateNote } = await import('../src/research');
const { NOTE_TEMPLATES } = await import('../src/notetemplates');
const { editorOf } = await import('../src/noteeditor');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const MEMO = 'test:notelinks-dom';
const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }]);
p.bible.entities.push({ id: 'e1', kind: 'character', name: 'HANA' } as Project['bible']['entities'][number]);
p.bible.entities.push({ id: 'e2', kind: 'location', name: 'ARCHIV' } as Project['bible']['entities'][number]);
const kronika = addNote(p, { title: 'Kronika', text: 'Stará kronika.' });
const dopis = addNote(p, { title: 'Dopis', text: 'Dopis z roku 1968.', kind: 'general' });
const hana = addNote(p, { title: 'Hana', kind: 'character' });
const said: string[] = [];
const opened: string[] = [];
let changes = 0;
let sharedNow = false;
const root = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, root);
const view = new ResearchView(
  root,
  {
    project: () => p,
    scenes: () => getScenes(p.blocks, p.sceneLock),
    change: () => changes++,
    readOnly: () => false,
    skipped: () => said.push('skipped'),
    say: (t) => said.push(t),
    openScene: (id) => opened.push(`scene:${id}`),
    openEntity: (id) => opened.push(`ent:${id}`),
    openCite: (c) => opened.push(`cite:${c.id}`),
    projectKey: () => MEMO,
    shared: () => sharedNow,
    showWorkspace: () => undefined,
  },
  bar,
);
view.setVisible(true);

const items = () => [...root.querySelectorAll<HTMLElement>('.rs-item')].map((b) => b.querySelector('.rs-item-name')!.textContent);
const key = (el: { dispatchEvent(e: Event): boolean }, k: string, m: Partial<KeyboardEventInit> = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));
const left = () => root.querySelector<HTMLElement>('[data-pane="left"]');
const right = () => root.querySelector<HTMLElement>('[data-pane="right"]');
// The note's text is the rich-text editor (#352 part B): driven through it as a text field was.
const text = (pane = left()) => {
  const el = pane!.querySelector<HTMLElement>('[data-field="text"]')!;
  const ed = editorOf(el)!;
  return {
    el,
    ed,
    get value() {
      return ed.value;
    },
    get disabled() {
      return el.contentEditable !== 'true';
    },
    focus: () => el.focus(),
    blur: () => el.blur(),
    setSelectionRange: (s: number, e: number) => ed.setSelectionRange(s, e),
    getAttribute: (n: string) => el.getAttribute(n),
    dispatchEvent: (e: Event) => el.dispatchEvent(e),
  };
};
type Ta = ReturnType<typeof text>;
/** Typing that leaves the text `v` (one change, the caret at its end) – as typing into a field. */
const typeAt = (ta: Ta, v: string) => {
  ta.focus();
  ta.ed.replaceRange(0, ta.value.length, v, v.length, false);
};
const open = (id: string) => root.querySelector<HTMLElement>(`.rs-item[data-id="${id}"]`)!.click();
const noteText = (id: string) => researchOf(p).notes.find((n) => n.id === id)!.text;

// ---- keys (pure)
const ev = (k: string, m: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key: k, ...m });
eq('Alt+← / Alt+→ / Alt+Enter are back / forward / beside; not with Ctrl or Shift', [researchKey(ev('ArrowLeft', { altKey: true })), researchKey(ev('ArrowRight', { altKey: true })), researchKey(ev('Enter', { altKey: true })), researchKey(ev('ArrowLeft', { altKey: true, ctrlKey: true })), researchKey(ev('Enter', { altKey: true, shiftKey: true }))], ['back', 'fwd', 'beside', null, null]);

// ---- the kinds filter
{
  eq('the filter offers every kind and templates', ['all', 'character', 'location', 'research', 'general', 'tpl'].every((f) => !!root.querySelector(`.rs-kinds [data-filter="${f}"]`)), true);
  root.querySelector<HTMLElement>('.rs-kinds [data-filter="character"]')!.click();
  eq('„Postavy“: only characters', items(), ['Hana']);
  key(root.querySelector('.rs-search')!, 'Enter', { ctrlKey: true });
  const made = researchOf(p).notes[researchOf(p).notes.length - 1];
  eq('a note added under a kind gets that kind (and stays in the list)', [made.kind, items().length], ['character', 2]);
  view.undo();
  root.querySelector<HTMLElement>('.rs-kinds [data-filter="all"]')!.click();
  eq('„Vše“: all notes again', items(), ['Kronika', 'Dopis', 'Hana']);
  eq('the list says the kind', root.querySelector(`.rs-item[data-id="${dopis.id}"] .rs-item-sub`)!.textContent, 'Obecná');
}

// ---- [[ suggests, Enter inserts the link; Zpět in the note's text
{
  open(kronika.id);
  const ta = text();
  typeAt(ta, 'Stará kronika. Viz [[Do');
  const sugg = () => [...root.querySelectorAll('.rs-suggest-item .rs-suggest-name')].map((x) => x.textContent);
  eq('[[ opens the suggestion (matching notes first, the typed name last as a new note)', sugg()[0], 'Dopis');
  eq('…a listbox the field controls', [root.querySelector('.rs-suggest')!.getAttribute('role'), ta.getAttribute('aria-expanded')], ['listbox', 'true']);
  key(ta, 'Enter');
  eq('Enter writes [[Dopis]], the suggestion closes', [noteText(kronika.id), !!root.querySelector('.rs-suggest')], ['Stará kronika. Viz [[Dopis]]', false]);
  eq('the link is shown under the text', [...root.querySelectorAll('.rs-textlinks .rs-textlink')].map((b) => b.textContent), ['✎ Dopis']);
  typeAt(ta, `${ta.value} a [[`);
  key(ta, 'Escape');
  eq('Esc closes the suggestion (nothing written)', [!!root.querySelector('.rs-suggest'), noteText(kronika.id)], [false, 'Stará kronika. Viz [[Dopis]] a [[']);
  typeAt(ta, 'Stará kronika. Viz [[Dopis]] a [[AR');
  eq('…a Bible entry is offered too', sugg().includes('ARCHIV'), true);
  ta.blur();
  await settle();
  // Zpět in the note's text: the workspace's history (typing and the link in steps), never the field's own.
  view.history.seal();
  typeAt(text(), 'Stará kronika. Viz [[Dopis]] a [[Nová poznámka]]');
  key(text(), 'z', { ctrlKey: true });
  eq('Ctrl+Z in the note’s text = Zpět of the workspace', noteText(kronika.id), 'Stará kronika. Viz [[Dopis]] a [[AR');
  key(text(), 'y', { ctrlKey: true });
  eq('Ctrl+Y = Znovu', noteText(kronika.id), 'Stará kronika. Viz [[Dopis]] a [[Nová poznámka]]');
}

// ---- following links: Ctrl+Enter, Alt+Enter beside, a missing name creates the note; back / forward
{
  const ta = text();
  ta.focus();
  ta.setSelectionRange(22, 22);
  const n0 = researchOf(p).notes.length;
  key(ta, 'Enter', { ctrlKey: true });
  eq('Ctrl+Enter on a link follows it (no new note)', [left()!.dataset.note, researchOf(p).notes.length], [dopis.id, n0]);
  key(root.querySelector('.rs-item')!, 'ArrowLeft', { altKey: true });
  eq('Alt+← goes back', left()!.dataset.note, kronika.id);
  eq('…the ← button has the key in its tooltip and → is enabled', [bar.querySelector('.rs-back')!.getAttribute('title')!.includes(RESEARCH_KEYS.back), bar.querySelector<HTMLButtonElement>('.rs-fwd')!.disabled], [true, false]);
  key(root.querySelector('.rs-item')!, 'ArrowRight', { altKey: true });
  eq('Alt+→ goes forward', left()!.dataset.note, dopis.id);
  view.goBack();
  const t2 = text();
  t2.focus();
  t2.setSelectionRange(22, 22);
  key(t2, 'Enter', { altKey: true });
  eq('Alt+Enter on a link opens it beside', [left()!.dataset.note, right()?.dataset.note], [kronika.id, dopis.id]);
  eq('…both editable, the list marks the right one', [!text(right()).disabled, root.querySelector(`.rs-item[data-id="${dopis.id}"]`)!.classList.contains('rs-beside')], [true, true]);
  typeAt(text(right()), 'Dopis z roku 1968. Upraveno vpravo.');
  eq('…typing on the right edits that note', noteText(dopis.id), 'Dopis z roku 1968. Upraveno vpravo.');
  root.querySelector<HTMLElement>('.rs-close2')!.click();
  eq('× closes the right note', right(), null);
  root.querySelector<HTMLElement>(`.rs-item[data-id="${hana.id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  eq('Shift+click on the list opens beside', right()?.dataset.note, hana.id);
  bar.querySelector<HTMLElement>('.rs-split-btn')!.click();
  eq('◫ closes it again (its tooltip names Alt+Enter)', [right(), bar.querySelector('.rs-split-btn')!.getAttribute('title')!.includes(RESEARCH_KEYS.beside)], [null, true]);
  const t3 = text();
  const at = t3.value.indexOf('[[Nová') + 3;
  t3.focus();
  t3.setSelectionRange(at, at);
  const n1 = researchOf(p).notes.length;
  key(t3, 'Enter', { ctrlKey: true });
  const created = researchOf(p).notes[researchOf(p).notes.length - 1];
  eq('following a name that does not exist creates the note', [researchOf(p).notes.length, created.title, left()!.dataset.note], [n1 + 1, 'Nová poznámka', created.id]);
  view.undo();
  eq('…one Zpět removes it', researchOf(p).notes.length, n1);
  open(kronika.id);
}

// ---- renaming a note rewrites the links to it, in one Zpět with the title
{
  open(dopis.id);
  const title = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  title.focus();
  title.dispatchEvent(new Event('focus'));
  title.value = 'Dopis z Prahy';
  title.dispatchEvent(new Event('input', { bubbles: true }));
  title.dispatchEvent(new Event('change', { bubbles: true }));
  eq('renamed: [[Dopis]] in other notes follows the new name', noteText(kronika.id).includes('[[Dopis z Prahy]]'), true);
  eq('…said how many notes changed', said[said.length - 1].includes('1 poznámce'), true);
  title.blur();
  await settle();
  view.undo();
  eq('one Zpět: the title and the links back', [researchOf(p).notes.find((n) => n.id === dopis.id)!.title, noteText(kronika.id).includes('[[Dopis]]')], ['Dopis', true]);
  eq('the backlinks show the note linking in its text', [...left()!.querySelectorAll('.rs-backlinks button')].map((b) => b.textContent), ['Kronika']);
}

// ---- a shared project: renaming never rewrites other notes; the former title keeps the link (D-176) – for its
// owner and for a guest (whose project has no `share`, #591)
for (const guest of [false, true]) {
  if (guest) sharedNow = true;
  else p.share = { pid: 'test-pid', owner: 'test' };
  open(dopis.id);
  const before = noteText(kronika.id);
  const st = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  st.focus();
  st.dispatchEvent(new Event('focus'));
  st.value = 'Dopis z Ostravy';
  st.dispatchEvent(new Event('input', { bubbles: true }));
  st.dispatchEvent(new Event('change', { bubbles: true }));
  eq('shared: other notes unchanged, the former title kept, said', [noteText(kronika.id) === before, researchOf(p).notes.find((n) => n.id === dopis.id)!.aka, said[said.length - 1].includes('vedou dál')], [true, ['Dopis'], true]);
  st.blur();
  await settle();
  open(kronika.id);
  eq('…the link shows where it leads', [...left()!.querySelectorAll('.rs-textlinks .rs-textlink')].map((b) => b.textContent).includes('✎ Dopis → Dopis z Ostravy'), true);
  view.undo();
  eq('…one Zpět: the title and no former title', [researchOf(p).notes.find((n) => n.id === dopis.id)!.title, researchOf(p).notes.find((n) => n.id === dopis.id)!.aka], ['Dopis', undefined]);
  delete p.share;
  sharedNow = false;
}

// ---- templates
{
  const menu = view.templateMenu();
  eq('the template menu: every built-in template, then saving the chosen note', [NOTE_TEMPLATES.every((t) => menu.some((m) => m.label === t.name)), menu[menu.length - 1].label], [true, 'Uložit vybranou poznámku jako šablonu']);
  const before = researchOf(p).notes.length;
  menu.find((m) => m.label === NOTE_TEMPLATES.find((t) => t.kind === 'character')!.name)!.action!();
  const made = researchOf(p).notes[researchOf(p).notes.length - 1];
  eq('a note from the character template: its kind and headings', [researchOf(p).notes.length, made.kind, made.text.includes('# ')], [before + 1, 'character', true]);
  left()!.querySelector<HTMLElement>('.rs-save-tpl')!.click();
  const tpl = researchOf(p).notes[researchOf(p).notes.length - 1];
  eq('„Uložit jako šablonu“: a template of the project, not in „Vše“', [tpl.tpl, tpl.id !== made.id, !!root.querySelector(`.rs-item[data-id="${tpl.id}"]`)], [true, true, false]);
  root.querySelector<HTMLElement>('.rs-kinds [data-filter="tpl"]')!.click();
  eq('…only under „Šablony“', [...root.querySelectorAll<HTMLElement>('.rs-item')].map((b) => b.dataset.id), [tpl.id]);
  eq('…its own templates in the menu', view.templateMenu().some((m) => m.label === made.title), true);
  view.undo();
  view.undo();
  root.querySelector<HTMLElement>('.rs-kinds [data-filter="all"]')!.click();
  eq('Zpět removes the template and the note', researchOf(p).notes.length, before);
}

// ---- README: once per opening when new or changed here; never for its writer
{
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  open(hana.id);
  const cb = left()!.querySelector<HTMLInputElement>('[data-field="readme"]')!;
  cb.checked = true;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  eq('the README checkbox sets it (said)', [researchOf(p).notes.find((n) => n.id === hana.id)!.readme, said[said.length - 1].includes('README')], [true, true]);
  view.load();
  await settle();
  eq('written here: not shown by itself', !!document.querySelector('.rs-readme-dialog'), false);
  updateNote(p, hana.id, { text: 'Kolega: čtěte nejdřív.' }, '2099-01-01T00:00:00.000Z');
  // Changed by a collaborator, then an own edit of another note: the README is still unread.
  view.edit((q) => updateNote(q, kronika.id, { page: '3' }));
  view.load();
  await settle();
  const d = document.querySelector<HTMLDialogElement>('.rs-readme-dialog');
  eq('changed by a collaborator: shown after opening the project', [!!d, d?.querySelector('.rs-readme-text')?.textContent], [true, 'Kolega: čtěte nejdřív.']);
  [...d!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Otevřít v Rešerši')!.click();
  await settle();
  eq('„Otevřít v Rešerši“ closes it and shows the note', [!!document.querySelector('.rs-readme-dialog'), left()?.dataset.note], [false, hana.id]);
  view.load();
  await settle();
  eq('the same version: not again', !!document.querySelector('.rs-readme-dialog'), false);
  // Not over another dialog; a README changed later while typing: waits.
  updateNote(p, hana.id, { text: 'Znovu změněno.' }, '2099-01-02T00:00:00.000Z');
  const other = document.createElement('dialog');
  document.body.append(other);
  other.showModal();
  view.load();
  await settle();
  eq('not over another dialog', !!document.querySelector('.rs-readme-dialog'), false);
  other.close();
  other.remove();
  const typing = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  typing.focus();
  view.refresh();
  eq('…nor later over typing', !!document.querySelector('.rs-readme-dialog'), false);
  typing.blur();
  await settle();
  view.refresh();
  eq('…shown with the next change when not typing', !!document.querySelector('.rs-readme-dialog'), true);
  document.querySelector<HTMLDialogElement>('.rs-readme-dialog')!.close();
  await settle();
  view.showReadme();
  const d2 = document.querySelector<HTMLDialogElement>('.rs-readme-dialog');
  [...d2!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Zavřít')!.click();
  await settle();
  eq('shown by hand, „Zavřít“ closes it', !!document.querySelector('.rs-readme-dialog'), false);
}

// ---- G4: inside a link no suggestion; Alt+← in a field; Ctrl+Enter off a link; the right note's delete;
// a rename finished when the field is redrawn; ◫ with nothing chosen; a template shown under its filter
{
  open(kronika.id);
  const ta = text();
  ta.focus();
  ta.setSelectionRange(23, 23);
  ta.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  eq('a click inside a written link: no suggestion (Enter stays a new line)', !!root.querySelector('.rs-suggest'), false);
  const n0 = researchOf(p).notes.length;
  ta.setSelectionRange(3, 3);
  key(ta, 'Enter', { ctrlKey: true });
  const added = researchOf(p).notes[researchOf(p).notes.length - 1];
  eq('Ctrl+Enter in the text off a link: a new note', researchOf(p).notes.length, n0 + 1);
  const t = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  t.focus();
  key(t, 'ArrowLeft', { altKey: true });
  eq('Alt+← works in the title field too (after following a link the title is focused)', left()!.dataset.note, kronika.id);
  view.openBeside(added.id);
  left()!.querySelector<HTMLElement>('.rs-acts .btn')!.focus();
  key(right()!.querySelector('.rs-acts .btn')!, 'Delete', { altKey: true });
  eq('Alt+Delete in the right note deletes that one; the left stays', [researchOf(p).notes.some((n) => n.id === added.id), researchOf(p).notes.some((n) => n.id === kronika.id), left()!.dataset.note, right()], [false, true, kronika.id, null]);
  view.undo();
  view.openBeside(added.id);
  [...right()!.querySelectorAll<HTMLButtonElement>('.rs-acts .btn')].find((b) => b.textContent === 'Smazat poznámku')!.click();
  eq('„Smazat poznámku“ on the right deletes the right one', [researchOf(p).notes.some((n) => n.id === added.id), left()!.dataset.note], [false, kronika.id]);
  view.undo();
  // A rename the field never finished (Ctrl+Enter in it redraws the workspace).
  open(dopis.id);
  const tt = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  tt.focus();
  tt.dispatchEvent(new Event('focus'));
  tt.value = 'Dopis z Brna';
  tt.dispatchEvent(new Event('input', { bubbles: true }));
  key(tt, 'Enter', { ctrlKey: true });
  eq('a rename finished when the field is redrawn: links follow', noteText(kronika.id).includes('[[Dopis z Brna]]'), true);
  view.undo();
  view.undo();
  eq('…Zpět: the new note, then the title with the links', [researchOf(p).notes.find((n) => n.id === dopis.id)!.title, noteText(kronika.id).includes('[[Dopis]]')], ['Dopis', true]);
  // A redraw without an edit (going back with the title still being typed): the links follow too.
  open(kronika.id);
  open(dopis.id);
  const tb = left()!.querySelector<HTMLInputElement>('[data-field="title"]')!;
  tb.focus();
  tb.dispatchEvent(new Event('focus'));
  tb.value = 'Dopis z Plzně';
  tb.dispatchEvent(new Event('input', { bubbles: true }));
  view.goBack();
  eq('a rename finished when the workspace is redrawn without an edit', [left()!.dataset.note, noteText(kronika.id).includes('[[Dopis z Plzně]]')], [kronika.id, true]);
  view.history.seal();
  view.undo();
  eq('…one Zpět: title and links', [researchOf(p).notes.find((n) => n.id === dopis.id)!.title, noteText(kronika.id).includes('[[Dopis]]')], ['Dopis', true]);
  // ◫ with nothing chosen (no visited note remembered).
  const { setNoteMemo: forget } = await import('../src/notememo');
  forget(MEMO, { visits: undefined });
  view.load();
  await settle();
  view.toggleBeside();
  eq('◫ with no note chosen: the first one, the next beside', [left()?.dataset.note, right()?.dataset.note], [kronika.id, dopis.id]);
  view.closeBeside();
  // A template reached by history / a link while „Vše“ is shown: the list switches to „Šablony“.
  const tpl = addNote(p, { title: 'Šablona X', tpl: true });
  view.focusNote(tpl.id);
  eq('a template opened under „Vše“: the list shows the templates', [view.filter, !!root.querySelector(`.rs-item[data-id="${tpl.id}"]`)], ['tpl', true]);
  researchOf(p).notes.splice(researchOf(p).notes.indexOf(tpl), 1);
  view.setFilter('all');
}

// ---- the PDF of the research: links as names, the kind, no templates
{
  const { researchDocs } = await import('../src/researchreport');
  const q = newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
  addNote(q, { title: 'Kronika', text: 'Viz [[Dopis]].', kind: 'location' });
  addNote(q, { title: 'Šablona', text: 'Tajná šablona', tpl: true });
  const body = researchDocs(q, getScenes(q.blocks, q.sceneLock))[0].blocks.map((b) => (b instanceof HTMLElement ? b.textContent : '')).join('\n');
  eq('PDF: [[Dopis]] printed as Dopis, the kind, no template', [body.includes('Viz Dopis.'), body.includes('[['), body.includes('Místo'), body.includes('Tajná šablona')], [true, false, true, false]);
}

// ---- the device memory is read once the project is bound to its place (not under the previous key)
{
  let k = 'test:before-bound';
  const r2 = document.createElement('div');
  document.body.append(r2);
  const q = newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
  const a = addNote(q, { title: 'A' });
  const b = addNote(q, { title: 'B' });
  const { setNoteMemo } = await import('../src/notememo');
  setNoteMemo('test:bound', { visits: { b: [a.id], f: [], c: b.id } });
  const v2 = new ResearchView(r2, { project: () => q, scenes: () => [], change: () => {}, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {}, projectKey: () => k });
  v2.setVisible(true);
  v2.load();
  k = 'test:bound';
  await settle();
  eq('visits read under the key the project is bound to', r2.querySelector<HTMLElement>('[data-pane="left"]')?.dataset.note, b.id);
  // After a crash: the device remembers a note the project file never got – the last one still there opens (#501).
  setNoteMemo('test:bound', { visits: { b: [a.id], f: [], c: 'neulozena-poznamka' } });
  v2.load();
  await settle();
  eq('the newest visit gone: the last visited note still in the project opens', r2.querySelector<HTMLElement>('[data-pane="left"]')?.dataset.note, a.id);
  v2.setVisible(false);
  r2.remove();
}

// ---- commands for Soubor ▾ → Rešerše (and so the palette Ctrl+K), keys named
{
  const cmds = view.menuItems(true);
  const has = (label: string) => cmds.find((c) => c.label === label);
  eq('commands: template, follow, beside, back / forward, filter, README', ['Nová poznámka ze šablony…', 'Následovat odkaz pod kurzorem', 'Otevřít odkaz vedle', 'Předchozí navštívená poznámka', 'Další navštívená poznámka', 'Filtr poznámek: Postavy', 'Zobrazit README projektu'].every((l) => !!has(l)), true);
  eq('…with their keys', [has('Následovat odkaz pod kurzorem')!.hint, has('Otevřít odkaz vedle')!.hint, has('Předchozí navštívená poznámka')!.hint, has('Další navštívená poznámka')!.hint], [RESEARCH_KEYS.follow, RESEARCH_KEYS.beside, RESEARCH_KEYS.back, RESEARCH_KEYS.fwd]);
  eq('…outside the workspace: only what works there', [has('Nová poznámka ze šablony…')!.disabled, view.menuItems(false).find((c) => c.label === 'Otevřít odkaz vedle')!.disabled], [false, true]);
  has('Filtr poznámek: Postavy')!.action!();
  eq('the filter command filters', items(), ['Hana']);
  view.setFilter('all');
  const { readFileSync } = await import('node:fs');
  eq('Soubor ▾ → Rešerše includes them (the palette takes its commands from the menu)', readFileSync('src/main.ts', 'utf8').includes('...researchView.menuItems(here)'), true);
}

localStorage.removeItem('aidraft.noteMemo');
await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
