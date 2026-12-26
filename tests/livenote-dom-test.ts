// A research note open on two devices at once (#679, D-240): a colleague's change of its text comes while the caret
// stands in it and the user has typed – the text of both stays, whatever the order, and nothing is doubled. Two real
// engines (SyncEngine, D-198 / D-199) and the Rešerše workspace of one of them; the other device writes its project.
import { settle } from './dom-setup';
import * as Y from 'yjs';
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { ResearchView } = await import('../src/researchview');
const { editorOf } = await import('../src/noteeditor');
const { applySharedConflicts } = await import('../src/conflicts');
const { addNote, noteById, updateNote } = await import('../src/research');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type Editor = import('../src/noteeditor').NoteEditor;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const base = (): Project => newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);

interface Device {
  e: InstanceType<typeof SyncEngine>;
  p: Project;
  /** The project changed from elsewhere (main.ts applyRemoteProject). */
  shown(): void;
}
/** What the other device sent arrives (controller.ts `remote`): own edits go first, then the shared state is read and shown. */
const deliver = (from: Device, to: Device) => {
  from.e.pushData(from.p);
  Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
  to.e.pushData(to.p);
  const next = to.e.read(to.p);
  to.p.research = next.research;
  applySharedConflicts(to.p, next);
  to.shown();
};
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');

/** A (writes its project) and B (the Rešerše workspace with the note `n1`, `n2` beside it on request). */
const pair = async (ca: number, cb: number, text = 'Zaklad.') => {
  const pa = base();
  addNote(pa, { id: 'n1', title: 'Poznámka', text });
  addNote(pa, { id: 'n2', title: 'Druhá', text: 'Vedle.' });
  const device = (client: number, p: Project): Device => {
    const e = new SyncEngine();
    e.doc.clientID = client;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    return { e, p, shown: () => {} };
  };
  const a = device(ca, pa);
  a.e.seed(pa);
  const b = device(cb, base());
  Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  b.p = clone(b.e.read(b.p));
  const root = document.body.appendChild(document.createElement('div'));
  const said: string[] = [];
  const view = new ResearchView(root, {
    project: () => b.p,
    scenes: () => getScenes(b.p.blocks),
    change: () => {},
    readOnly: () => false,
    skipped: () => said.push('skipped'),
    say: (t) => said.push(t),
    openScene: () => {},
    openEntity: () => {},
    openCite: () => {},
    shared: () => true,
  });
  b.shown = () => {
    view.history.seal();
    view.refresh();
  };
  view.setVisible(true);
  view.focusNote('n1');
  const ed = (id = 'n1'): Editor => editorOf(root.querySelector(`[data-note="${id}"] [data-field="text"]`))!;
  const enter = async (at = ed().value.length) => {
    ed().el.focus();
    await settle();
    ed().setSelectionRange(at, at);
  };
  await settle();
  return { a, b, view, root, said, ed, enter, textOf: (p: Project, id = 'n1') => noteById(p, id)!.text };
};
const type = (ed: Editor, t: string) => {
  for (const ch of t) ed.el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true }));
};

// ---- the steps of #679, whichever device's version the shared document would keep
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const { a, b, root, ed, enter, textOf } = await pair(ca, cb);
  const name = `clients ${ca}/${cb}`;
  await enter();
  type(ed(), ' B-prvni.');
  deliver(b, a);
  eq(`${name}: A sees what B wrote`, textOf(a.p), 'Zaklad. B-prvni.');
  updateNote(a.p, 'n1', { text: `A-dulezite. ${textOf(a.p)}` });
  deliver(a, b);
  eq(`${name}: B sees A's text in the field it is writing in, the caret with its place`, [ed().value, ed().selectionStart, document.activeElement === ed().el], ['A-dulezite. Zaklad. B-prvni.', 28, true]);
  type(ed(), ' B-druhe.');
  deliver(b, a);
  deliver(a, b);
  const all = 'A-dulezite. Zaklad. B-prvni. B-druhe.';
  eq(`${name}: the text of both on both devices, nothing twice, no conflict`, [textOf(a.p), textOf(b.p), ed().value, open(a.p).length, open(b.p).length], [all, all, all, 0, 0]);
  root.remove();
}

// ---- A's change comes while B is typing: what B typed last is not sent yet
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const { a, b, root, ed, enter, textOf } = await pair(ca, cb);
  await enter();
  type(ed(), ' B-pr');
  updateNote(a.p, 'n1', { text: 'A-dulezite. Zaklad.' });
  deliver(a, b);
  type(ed(), 'vni.');
  deliver(b, a);
  deliver(a, b);
  const all = 'A-dulezite. Zaklad. B-prvni.';
  eq(`clients ${ca}/${cb}: typed in the middle of it – the text of both`, [textOf(a.p), textOf(b.p), ed().value, open(a.p).length], [all, all, all, 0]);
  root.remove();
}

// ---- what stays under the change: the selection, a format switched on, the picture lines, `fm`, an open `[[`
{
  const { a, b, view, root, ed, enter, textOf } = await pair(1, 2, 'Jana a Petr.');
  updateNote(a.p, 'n1', { fm: [{ s: 0, e: 4, k: 'bold' }] });
  deliver(a, b);
  await enter();
  type(ed(), '!');
  ed().setSelectionRange(7, 11);
  updateNote(a.p, 'n1', { text: 'Dnes: Jana a Petr.', fm: [{ s: 6, e: 10, k: 'bold' }] });
  deliver(a, b);
  const cut = () => ed().value.slice(ed().selectionStart, ed().selectionEnd);
  eq('a selection stays on its words, the formatting with its own', [ed().value, cut(), ed().spans.map((m) => ed().value.slice(m.s, m.e))], ['Dnes: Jana a Petr.!', 'Petr', ['Jana']]);
  updateNote(a.p, 'n1', { text: textOf(a.p).replace('Petr', 'milý Petr') });
  deliver(a, b);
  type(ed(), 'Pavel');
  eq('… typed over: only what was selected, a word put right before it stays', ed().value, 'Dnes: Jana a milý Pavel.!');
  ed().command('italic');
  deliver(b, a);
  updateNote(a.p, 'n1', { text: `![mapa](${'a'.repeat(8)})\n${textOf(a.p)}` });
  deliver(a, b);
  type(ed(), 'X');
  eq('… a format switched on stays for what is typed next', [ed().value.endsWith('PavelX.!'), ed().spans.some((m) => m.k === 'italic' && ed().value.slice(m.s, m.e) === 'X')], [true, true]);
  // The suggestion of a link stays open with its choice.
  ed().setSelectionRange(ed().value.length, ed().value.length);
  type(ed(), ' [[Dru');
  const box = () => root.querySelector('.rs-suggest');
  eq('(the suggestion is open)', !!box(), true);
  deliver(b, a);
  updateNote(a.p, 'n1', { text: `Úvod. ${textOf(a.p)}` });
  deliver(a, b);
  eq('an open [[ suggestion stays open', [!!box(), ed().value.startsWith('Úvod. ')], [true, true]);
  ed().el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('… and Enter puts the link at the caret', [ed().value.endsWith(' [[Druhá]]'), ed().value.startsWith('Úvod. ')], [true, true]);
  eq('… its label below the text', [...root.querySelectorAll('[data-note="n1"] .rs-textlink')].map((x) => x.textContent!.includes('Druhá')), [true]);
  // Two notes side by side: both follow.
  view.openBeside('n2');
  await settle();
  updateNote(a.p, 'n2', { text: 'Vedle od A.' });
  await enter();
  type(ed(), '.');
  deliver(a, b);
  eq('the note beside follows while the other one is written in', ed('n2').value, 'Vedle od A.');
  root.remove();
}

// ---- Zpět takes back only one's own typing; the same state delivered again changes nothing
{
  const { a, b, view, root, ed, enter, textOf } = await pair(1, 2);
  await enter();
  type(ed(), ' B-prvni.');
  deliver(b, a);
  updateNote(a.p, 'n1', { text: `A-dulezite. ${textOf(a.p)}` });
  deliver(a, b);
  type(ed(), ' B-druhe.');
  const all = ed().value;
  for (let i = 0; i < 3; i++) {
    deliver(b, a);
    deliver(a, b);
  }
  eq('delivered again and again: nothing doubled, the caret stays', [ed().value, textOf(a.p), ed().selectionStart], [all, all, all.length]);
  // The palette open over the note (it holds the focus): the change shows, the caret comes back to its place.
  const { captureFocus, restoreFocus } = await import('../src/focusreturn');
  ed().setSelectionRange(all.length - 1, all.length - 1);
  const back = captureFocus();
  const other = document.body.appendChild(document.createElement('dialog'));
  other.setAttribute('open', '');
  other.appendChild(document.createElement('input')).focus();
  updateNote(a.p, 'n1', { text: `P ${all}` });
  deliver(a, b);
  const under = ed().value;
  restoreFocus(back);
  eq('under the open palette too, the caret back between the same letters', [under, ed().selectionStart, document.activeElement === ed().el], [`P ${all}`, all.length + 1, true]);
  const drawn = window.getSelection()!;
  eq('… the drawn caret too', [ed().el.contains(drawn.anchorNode), (drawn.anchorNode?.textContent ?? '').slice(0, drawn.anchorOffset).endsWith('B-druhe')], [true, true]);
  other.remove();
  updateNote(a.p, 'n1', { text: all });
  deliver(a, b);
  view.undo();
  eq('Zpět: the last typing', textOf(b.p), 'A-dulezite. Zaklad. B-prvni.');
  view.undo();
  eq('… the typing before the collaborator\'s change too, theirs stays', textOf(b.p), 'A-dulezite. Zaklad.');
  view.redo();
  view.redo();
  eq('… Znovu', textOf(b.p), all);
  deliver(b, a);
  eq('… on both devices', textOf(a.p), all);
  root.remove();
}

// ---- an unfinished composition (IME, dead keys): never touched, merged once it ends
const compose = (ed: Editor, from: string, to: string, during: () => void) => {
  ed.el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  const t = [...ed.el.querySelectorAll('.rs-nl-text')].find((x) => x.textContent!.includes(from))!.firstChild as Text;
  const at = t.data.indexOf(from);
  t.data = t.data.replace(from, to);
  window.getSelection()!.setBaseAndExtent(t, at + to.length, t, at + to.length);
  during();
  const kept = t.isConnected && t.data.includes(to);
  ed.el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  return kept;
};
const clashes: { kept: string; other: string }[] = [];
{
  const { onClash } = await import('../src/livefield');
  const { keepOverwritten, placeValue, viewConflict } = await import('../src/conflicts');
  const { a, b, root, ed, enter, textOf } = await pair(1, 2);
  onClash({
    value: (place) => placeValue(b.p, place),
    keep: (c) => {
      clashes.push(c);
      keepOverwritten(b.p, c.place!, c.kept, c.other);
    },
  });
  await enter();
  const kept = compose(ed(), 'Zaklad.', 'Zaklad. 日本', () => {
    updateNote(a.p, 'n1', { text: 'A-dulezite. Zaklad.' });
    deliver(a, b);
  });
  eq('a composition is not broken off, then both texts', [kept, ed().value, textOf(b.p), ed().selectionStart, clashes.length], [true, 'A-dulezite. Zaklad. 日本', 'A-dulezite. Zaklad. 日本', 22, 0]);
  deliver(b, a);
  eq('… on the other device too', textOf(a.p), 'A-dulezite. Zaklad. 日本');
  compose(ed(), 'Zaklad', 'Základ', () => {
    updateNote(a.p, 'n1', { text: 'A-dulezite. Podklad. 日本' });
    deliver(a, b);
  });
  for (let i = 0; i < 2; i++) {
    deliver(b, a);
    deliver(a, b);
  }
  eq('the same word on both sides: one version in the text of both', [ed().value, textOf(a.p)], ['A-dulezite. Základ. 日本', 'A-dulezite. Základ. 日本']);
  eq('… the other one among the conflicts, once, on both', [open(a.p), open(b.p)].map((l) => l.map((c) => [c.kind, c.place?.col, c.kept, c.other])), [1, 2].map(() => [['value', 'rnote', 'A-dulezite. Základ. 日本', 'A-dulezite. Podklad. 日本']]));
  eq('… and it can be used', viewConflict(b.p, open(b.p)[0]).canUseOther, true);
  keepOverwritten(b.p, open(b.p)[0].place!, open(b.p)[0].kept!, open(b.p)[0].other!);
  eq('… the same versions again: no second record', open(b.p).length, 1);
  // Longer than a record may be: nothing of the other version is left out.
  const long = Array.from({ length: 9000 }, (_, i) => `s${i}`).join(' ');
  const place = { col: 'rnote', item: 'n2', field: 'text' };
  keepOverwritten(b.p, place, `X ${long}`, `Y ${long} Z`);
  const parts = open(b.p).filter((c) => c.place?.item === 'n2').sort((x, y) => (x.at! < y.at! ? -1 : 1));
  eq('a long text: the whole other version where they differ', [parts.length > 1, parts.map((c) => c.other).join('') === `Y ${long} Z`], [true, true]);
  root.remove();
}

// ---- plain fields: saved at once, saved when left, a value, a composition
{
  const { followProject, fieldPlace, onClash, syncActive } = await import('../src/livefield');
  const box = document.body.appendChild(document.createElement('div'));
  const seen: { kept: string; other: string }[] = [];
  const mk = (saves: 'input' | 'change', v: string, type = 'text') => {
    const el = box.appendChild(document.createElement('input'));
    el.type = type;
    const st = { v };
    el.value = v;
    el.addEventListener(saves, () => (st.v = el.value));
    followProject(fieldPlace(el, 'c', 'i', 'f'), () => st.v);
    el.focus();
    return { el, st };
  };
  let of: { v: string } = { v: '' };
  onClash({ value: () => of.v, keep: (c) => seen.push({ kept: c.kept, other: c.other }) });
  const put = (el: HTMLInputElement, v: string, saves = false) => {
    el.value = v;
    if (el.type === 'text') el.setSelectionRange(v.length, v.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    if (saves) el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const t = mk('change', 'Hrad');
  put(t.el, 'Hrad moje');
  t.st.v = 'Starý Hrad';
  syncActive(box);
  eq('saved when left: the unsaved text merged with the change, the caret with it', [t.el.value, t.el.selectionStart, t.st.v], ['Starý Hrad moje', 15, 'Starý Hrad']);
  t.el.blur();
  eq('… saved when left also without the browser\'s change', [t.st.v, seen.length], ['Starý Hrad moje', 0]);
  t.el.focus();
  put(t.el, 'Nový Hrad moje');
  of = t.st;
  t.st.v = 'Zlatý Hrad moje';
  syncActive(box);
  t.el.blur();
  eq('… the same word: mine saved, theirs told once', [t.st.v, seen.splice(0)], ['Nový Hrad moje', [{ kept: 'Nový Hrad moje', other: 'Zlatý Hrad moje' }]]);
  t.el.focus();
  put(t.el, 'Nový Hrad moje!');
  t.st.v = 'Malý Hrad moje';
  syncActive(box);
  put(t.el, 'Nový Hrad moje');
  t.el.blur();
  eq('… typed and put back: theirs, nothing told', [t.el.value, t.st.v, seen.length], ['Malý Hrad moje', 'Malý Hrad moje', 0]);

  const d = mk('input', '2026-01-05', 'date');
  of = d.st;
  put(d.el, '2026-01-06');
  d.st.v = '2026-03-03';
  syncActive(box);
  eq('a value being written stays under the change', d.el.value, '2026-01-06');
  put(d.el, '2026-01-07');
  eq('… written over it: theirs told once', [d.st.v, seen.splice(0)], ['2026-01-07', [{ kept: '2026-01-07', other: '2026-03-03' }]]);
  put(d.el, '2026-01-08');
  eq('… and no more', seen.length, 0);
  d.st.v = '2026-04-04';
  syncActive(box);
  d.el.blur();
  eq('… left without more typing: the project\'s', [d.el.value, seen.length], ['2026-04-04', 0]);

  const c = mk('input', 'Synopse');
  c.el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  put(c.el, 'Synopse 日');
  c.st.v = 'Nová Synopse 日';
  syncActive(box);
  put(c.el, 'Synopse 日本');
  eq('composed: the field is left alone, the old text not saved over the change', [c.el.value, c.st.v], ['Synopse 日本', 'Nová Synopse 日']);
  c.el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  eq('… both once it ends', [c.el.value, c.st.v], ['Nová Synopse 日本', 'Nová Synopse 日本']);
  const g = mk('input', 'Les');
  g.st.v = 'Starý Les';
  g.el.setSelectionRange(1, 1);
  put(g.el, 'Les B');
  eq('typed before the field was brought up to the change: both', g.st.v, 'Starý Les B');
  onClash(null);
  box.remove();
}

// ---- the other places with a text saved while it is written
{
  const { trId } = await import('../src/types');
  const { setTranslation, trMap } = await import('../src/translation');
  const { TranslationView } = await import('../src/translationview');
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Jana jde.' }]);
  setTranslation(p, 'en', { id: 'a1', text: 'Jana jde.' }, 'Jane walks.');
  const root = document.body.appendChild(document.createElement('div'));
  const v = new TranslationView(root, {
    project: () => p,
    scenes: () => getScenes(p.blocks),
    change: () => {},
    readOnly: () => false,
    status: () => {},
    projectKey: () => null,
    say: () => {},
    sourceLang: () => 'cs',
    openBlock: () => {},
    exportTranslation: () => {},
    skipped: () => {},
  } as never);
  v.setVisible(true);
  v.setLang('en');
  const ta = root.querySelector<HTMLTextAreaElement>('[data-id="a1"] .tr-text')!;
  ta.focus();
  ta.value = 'Jane walks. Slowly.';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  p.translations = p.translations!.map((x) => (x.id === trId('en', 'a1') ? { ...x, text: 'Today Jane walks. Slowly.' } : x));
  v.refresh();
  eq('Překlad: the collaborator\'s words show in the field written in', [ta.isConnected, ta.value], [true, 'Today Jane walks. Slowly.']);
  ta.value += ' Home.';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  eq('… and stay in what is typed next', trMap(p, 'en').get('a1')?.text, 'Today Jane walks. Slowly. Home.');
  root.remove();
}
{
  const { Board } = await import('../src/board');
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: 'Synopse' }]);
  const host = document.body.appendChild(document.createElement('div'));
  const none = () => {};
  const board = new Board(host, { open: none, move: none, synopsis: (id: string, t: string) => (p.blocks.find((x) => x.id === id)!.synopsis = t), color: none, renamePlotLine: none, addPlotLine: () => '', insert: none, removePlotLine: none, setPlotLineColor: none, remove: none } as never);
  const draw = () => board.update(getScenes(p.blocks), p.plotLines);
  draw();
  const syn = () => host.querySelector<HTMLTextAreaElement>('textarea.synopsis')!;
  const put = (v: string) => {
    syn().value = v;
    syn().setSelectionRange(v.length, v.length);
    syn().dispatchEvent(new Event('input', { bubbles: true }));
  };
  syn().focus();
  put('Synopse B');
  p.blocks[0].synopsis = 'Nová Synopse B';
  draw();
  eq('Nástěnka: a synopsis written in follows, the caret with its place', [syn().value, syn().selectionStart, document.activeElement === syn()], ['Nová Synopse B', 14, true]);
  syn().setSelectionRange(5, 12, 'backward');
  p.blocks[0].synopsis = 'Zcela Nová Synopse B';
  draw();
  board.render(getScenes(p.blocks), p.plotLines); // the app does both after a change from elsewhere
  eq('… a selection made backwards stays so', [syn().selectionStart, syn().selectionEnd, syn().selectionDirection], [11, 18, 'backward']);
  p.blocks[0].synopsis = 'Nová Synopse B';
  draw();
  put('Nová Synopse B2');
  const field = syn();
  field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  put('Nová Synopse B2日');
  p.blocks[0].synopsis = 'Zcela Nová Synopse B2日';
  draw();
  eq('… not drawn again under a composition', syn() === field, true);
  put('Nová Synopse B2日本');
  field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  eq('… both after it', [p.blocks[0].synopsis, syn().value], ['Zcela Nová Synopse B2日本', 'Zcela Nová Synopse B2日本']);
  host.remove();
}

// ---- found by the independent review (G4)
{
  const { followProject, fieldPlace, onClash, syncActive } = await import('../src/livefield');
  const { keepOverwritten, placeValue, viewConflict, resolveConflict } = await import('../src/conflicts');
  const { newItem } = await import('../src/budget');
  const p = base();
  p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 10, quantity: 1, description: 'Hrad stojí nad městem' }), id: 'R1' });
  const it = () => p.budget.items[0] as unknown as Record<string, unknown>;
  onClash({ value: (place) => placeValue(p, place), keep: (c) => void keepOverwritten(p, c.place!, c.kept, c.other, c.instead) });
  const box = document.body.appendChild(document.createElement('div'));
  const mk = (field: string, saves: 'input' | 'change', max?: number) => {
    const el = box.appendChild(document.createElement('input'));
    if (saves === 'input') el.inputMode = 'decimal';
    el.value = String(it()[field]);
    el.addEventListener(saves, () => (it()[field] = saves === 'input' ? Number(el.value) : el.value));
    followProject(fieldPlace(el, 'budget', 'R1', field), () => String(it()[field]), undefined, { max });
    el.focus();
    return el;
  };
  const put = (el: HTMLInputElement, v: string) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const remote = (field: string, v: unknown) => {
    it()[field] = v;
    syncActive(box);
  };
  const others = () => open(p).map((c) => c.other);
  const d = mk('description', 'change');
  put(d, 'Zámek stojí nad vesnicí');
  remote('description', 'Tvrz stojí nad městem');
  remote('description', 'Tvrz stojí nad řekou');
  d.blur();
  eq('two changes of the same places before the text is saved: all of theirs is found', [it().description, others().some((x) => x!.includes('Tvrz')), others().some((x) => x!.includes('řekou')), open(p).length], ['Zámek stojí nad vesnicí', true, true, 2]);
  delete p.mergeConflicts;
  it().description = 'střed';
  const l = mk('description', 'change', 20);
  put(l, 'střed a konec B');
  remote('description', 'začátek A střed');
  l.blur();
  eq('together longer than the project keeps: mine whole, theirs whole among the conflicts', [it().description, others()], ['střed a konec B', ['začátek A střed']]);
  delete p.mergeConflicts;
  const r = mk('rate', 'input');
  put(r, '15');
  remote('rate', 20);
  put(r, '150');
  put(r, '1500');
  r.blur();
  const c = open(p);
  eq('a number written on over theirs: one record, with the number that stayed', c.map((x) => [x.kept, x.other, viewConflict(p, x).canUseOther]), [['1500', '20', true]]);
  resolveConflict(p, c[0].id, 'other');
  eq('… theirs can be used', it().rate, 20);
  it().rate = 1500;
  keepOverwritten(p, c[0].place!, '1500', '20');
  eq('… the same two versions later once more: a new record', open(p).map((x) => x.id !== c[0].id), [true]);
  for (let i = 0; i < 2; i++) {
    delete p.mergeConflicts![0].res;
    it().rate = 10;
    const again = mk('rate', 'input');
    put(again, '1');
    remote('rate', 20);
    put(again, '2');
    put(again, '20');
    again.blur();
    eq('… written on to the very number of theirs: no conflict left', open(p).filter((x) => x.kept === '2' || x.kept === '20').length, 0);
  }
  it().description = 'Čeká na klienta';
  p.mergeConflicts = [];
  const s = mk('description', 'change', 40);
  put(s, 'Velmi dlouhá poznámka před názvem stavu Čeká na klienta');
  remote('description', 'Čeká na režii');
  s.blur();
  eq('mine over the limit already: theirs is among the conflicts, not cut off', others(), ['Čeká na režii']);
  p.mergeConflicts = [];
  const at = { col: 'budget', item: 'R1', field: 'rate' };
  keepOverwritten(p, at, '1500', '20');
  keepOverwritten(p, at, '150', '20');
  eq('written on to a pair in the list already: the list changed, one record', [keepOverwritten(p, at, '1500', '20', { kept: '150', other: '20' }), open(p).length], [true, 1]);
  p.mergeConflicts = [];
  it().description = 'Čeká na režii';
  const e = mk('description', 'change', 40);
  const film = '🎬'.repeat(12);
  put(e, `Čeká na režii ${film}`);
  remote('description', 'Brzy Čeká na režii');
  eq('the limit counts characters as the project does: both texts', e.value, `Brzy Čeká na režii ${film}`);
  e.blur();
  onClash(null);
  box.remove();
}
{
  const { updateRef, addRef, ResearchHistory, researchEntries } = await import('../src/research');
  const p = base();
  const h = new ResearchHistory();
  const step = (f: () => void) => {
    const before = researchEntries(p);
    f();
    h.record(before, p);
  };
  const id = addRef(p, { title: 'Kniha', url: 'https://a.cz/x?p=1' }).id;
  step(() => updateRef(p, id, { url: 'https://b.cz/x?p=1' }));
  updateRef(p, id, { url: 'https://b.cz/x?p=2' });
  eq('Zpět never puts an address together from two', [h.undo(p), p.research!.refs[0].url], ['skipped', 'https://b.cz/x?p=2']);
  const half = 'a '.repeat(12_000);
  addNote(p, { id: 'n', title: 'P', text: `${half}Z` });
  step(() => updateNote(p, 'n', { text: 'Z' }));
  updateNote(p, 'n', { text: `Z${' b'.repeat(14_000)} konec A` });
  eq('… nor cuts the collaborator\'s end off over the limit', [h.undo(p), noteById(p, 'n')!.text.endsWith('konec A')], ['skipped', true]);
}
{
  const { WorkView } = await import('../src/workview');
  const { addTask, editTask, editWork, ensureWork } = await import('../src/work');
  const p = base();
  addTask(ensureWork(p), { text: 'Najít hrad', by: '' });
  const id = p.work!.tasks[0].id;
  const v = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => null, edit: (f) => !!editWork(p, f), undo: () => {}, redo: () => {}, scenes: () => [], cards: () => [], refName: () => '', openRef: () => {}, say: () => {},
  });
  v.open();
  const f = () => v.dlg.querySelector<HTMLInputElement>(`[data-key="text-${id}"]`)!;
  f().focus();
  f().value = 'Najít hrad do pátku';
  f().setSelectionRange(19, 19);
  f().dispatchEvent(new Event('input', { bubbles: true }));
  p.work = clone(p.work!);
  editTask(p.work, id, { text: 'Rychle Najít hrad' });
  v.refresh();
  eq('Úkoly: a task being written takes the colleague\'s words in', [f().value, f().selectionStart, document.activeElement === f()], ['Rychle Najít hrad do pátku', 26, true]);
  f().blur();
  await settle();
  eq('… and is saved with them once left', p.work!.tasks[0].text, 'Rychle Najít hrad do pátku');
  v.dlg.close();
}
{
  const { ScriptNotes } = await import('../src/scriptnotes');
  const { ScriptEditor } = await import('../src/editor');
  const { onClash } = await import('../src/livefield');
  const p = newProject([{ id: 'a1', type: 'action', text: 'Jana pije kávu.' }]);
  const wrap = document.body.appendChild(document.createElement('div'));
  const ed = new ScriptEditor(wrap.appendChild(document.createElement('div')), { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  p.notes.push({ id: 'N', blockId: 'a1', start: 0, end: 4, quote: 'Jana', tag: '', text: 'Kdo je Jana?', author: 'A', created: '2026-12-23T10:00:00Z', draft: '', resolved: false, replies: [] });
  const panel = document.body.appendChild(document.createElement('div'));
  const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change: () => {}, showPanel: () => {}, count: () => {} });
  v.open(true);
  const told: unknown[] = [];
  onClash({ value: () => undefined, keep: (c) => told.push([c.place?.field, c.kept, c.other]) });
  const dlg = () => [...document.querySelectorAll<HTMLDialogElement>('dialog.sn-dialog')].find((x) => x.querySelector('textarea[name="text"]'))!;
  const openIt = () => [...panel.querySelectorAll<HTMLButtonElement>('[data-id="N"] button')].find((x) => x.textContent!.startsWith('Upravit'))!.click();
  const save = () => {
    const e = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'submitter', { value: dlg().querySelector('button[value="save"]') });
    dlg().querySelector('form')!.dispatchEvent(e);
    dlg().close();
  };
  const remote = (text: string) => {
    p.notes = clone(p.notes);
    p.notes[0].text = text;
    v.refresh();
  };
  openIt();
  const ta = dlg().querySelector('textarea')!;
  ta.value = 'Kdo je Jana? Ověřit.';
  remote('Důležité: Kdo je Jana?');
  eq('ScriptNote: the collaborator\'s change shows in the open dialog', ta.value, 'Důležité: Kdo je Jana? Ověřit.');
  dlg().querySelectorAll<HTMLButtonElement>('.sn-dlg-tags button')[1].click();
  save();
  eq('… saved both; a tag nobody else changed is no conflict', [p.notes[0].text, p.notes[0].tag, told], ['Důležité: Kdo je Jana? Ověřit.', p.noteTags[1].id, []]);
  openIt();
  ta.value = 'Důležité: Kdo je Eva? Ověřit.';
  remote('Důležité: Kdo je Petr? Ověřit.');
  save();
  eq('… the same word: mine saved, theirs told once', [p.notes[0].text, told], ['Důležité: Kdo je Eva? Ověřit.', [['text', 'Důležité: Kdo je Eva? Ověřit.', 'Důležité: Kdo je Petr? Ověřit.']]]);
  onClash(null);
  panel.remove();
  wrap.remove();
}
{
  // The name of a plot line composed while the refresh after one's own typing is waiting (nobody else involved).
  const { Board } = await import('../src/board');
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  const line = { id: 'l1', name: 'Linka', color: '#112233' };
  const host = document.body.appendChild(document.createElement('div'));
  const none = () => {};
  const board = new Board(host, { open: none, move: none, synopsis: none, color: none, renamePlotLine: (_: string, n: string) => (line.name = n), addPlotLine: () => '', insert: none, removePlotLine: none, setPlotLineColor: none, remove: none } as never);
  const draw = () => board.update(getScenes(p.blocks), [{ ...line }]);
  draw();
  const f = () => host.querySelector<HTMLInputElement>('.board-legend input')!;
  f().focus();
  f().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  for (const v of ['Linka日', 'Linka日本']) {
    f().value = v;
    f().dispatchEvent(new Event('input', { bubbles: true }));
    if (v === 'Linka日') {
      line.color = '#445566';
      draw();
    }
  }
  f().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  eq('Nástěnka: a line\'s name composed keeps every character', [line.name, f().value], ['Linka日本', 'Linka日本']);
  host.remove();
}
{
  // The length of a card and of an act written over the collaborator's: theirs is in the list, in words.
  const { onClash } = await import('../src/livefield');
  const { keepOverwritten, placeLabel, placeValue, resolveConflict } = await import('../src/conflicts');
  const { BeatBoard } = await import('../src/beatboard');
  const { newBeat } = await import('../src/story');
  const p = base();
  const host = document.body.appendChild(document.createElement('div'));
  const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null } as never, document.body.appendChild(document.createElement('div')));
  const card = newBeat(p.beatBoard, 'lane1', 1, { title: 'K1', length: 3 });
  board.load(p.beatBoard);
  board.setVisible(true);
  await settle();
  onClash({ value: (place) => placeValue(p, place), keep: (c) => void keepOverwritten(p, c.place!, c.kept, c.other, c.instead) });
  const over = (sel: unknown, nth: number, set: () => void, v: string) => {
    (board as unknown as { select(s: unknown): void }).select(sel);
    const f = host.querySelectorAll<HTMLInputElement>('input[type="number"]')[nth];
    f.focus();
    f.value = v;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    board.beforeExternal();
    set();
    board.refreshExternal();
    f.dispatchEvent(new Event('change', { bubbles: true }));
    f.blur();
  };
  const act = p.beatBoard.acts[0];
  const [actId, actMine] = [act.id, String(act.length + 2)];
  over({ kind: 'beat', id: card.id }, 1, () => (p.beatBoard.beats[0].length = 5), '8');
  over({ kind: 'act', id: actId }, 0, () => (p.beatBoard.acts[0].length = 40), actMine);
  eq('Beat Board: a length written over the collaborator\'s – theirs among the conflicts', open(p).map((c) => [c.place?.col, c.place?.field, c.kept, c.other, placeLabel(p, c).endsWith('· délka')]).sort(), [['acts', 'length', actMine, '40', true], ['beats', 'length', '8', '5', true]]);
  const next = newBeat(p.beatBoard, 'lane1', p.beatBoard.acts[0].length + 5, { title: 'K2', length: 3 });
  resolveConflict(p, open(p).find((c) => c.place?.col === 'acts')!.id, 'other');
  eq('… theirs used: the cards of the next act stay in it', [p.beatBoard.acts[0].length, p.beatBoard.beats.find((x) => x.id === next.id)!.start], [40, 45]);
  onClash(null);
  host.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
