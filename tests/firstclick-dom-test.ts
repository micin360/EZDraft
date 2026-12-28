// The first click (Tab) into another field takes (#636): a browser sends `change` and `blur` of the field being left
// while nothing has the focus. A view drawn in them replaced the field the focus was on its way to – what was typed
// next went nowhere. Rešerše, Úkoly a stavy, Odkladiště, Revize, Beat Board, Natáčení (and Rozpočet, Záběry, Překlad: a click with a drawing waiting); in one browser tab and with a collaborator's edit.
import { settle } from './dom-setup';
import type { Project } from '../src/types';
// happy-dom has no `Option` constructor.
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { ResearchView } = await import('../src/researchview');
const { WorkView } = await import('../src/workview');
const { StashView } = await import('../src/stashview');
const { RevisionsView } = await import('../src/revisionsview');
const { ScriptEditor } = await import('../src/editor');
const { editorOf } = await import('../src/noteeditor');
const { addNote, addRef, researchOf } = await import('../src/research');
const { addTask, addStatus, editWork } = await import('../src/work');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { BeatBoard } = await import('../src/beatboard');
const { newBeat } = await import('../src/story');
const { addLink } = await import('../src/links');
const { Stripboard } = await import('../src/stripboard');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const type = (el: HTMLElement, v: string) => {
  (el as HTMLInputElement).value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const mouse = (el: EventTarget, t: string) => el.dispatchEvent(new PointerEvent(t, { bubbles: true }));
/**
 * The focus goes from `from` to `to` as in Chromium (measured, #636): nothing has it during `change`, `blur` and
 * `focusout`; an element replaced meanwhile gets none. `press` = by the mouse: the release and the click come later.
 */
const move = async (from: HTMLElement, to: HTMLElement | null, { press = false, changed = true } = {}) => {
  if (press && to) mouse(to, 'pointerdown');
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => document.body });
  if (changed) from.dispatchEvent(new Event('change', { bubbles: true }));
  from.dispatchEvent(new FocusEvent('blur'));
  from.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  delete (document as unknown as { activeElement?: unknown }).activeElement;
  if (to?.isConnected) to.focus();
  else from.blur();
  await settle();
  if (!press || !to) return;
  mouse(to.isConnected ? to : document.body, 'pointerup');
  if (to.isConnected) to.click();
  await settle();
};
const div = () => document.body.appendChild(document.createElement('div'));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// ---- Rešerše
for (const colleague of [false, true]) {
  const who = colleague ? 'a collaborator wrote meanwhile' : 'nobody else';
  const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  const n = addNote(p, { title: 'První', text: 'Text.' })!;
  addNote(p, { title: 'Druhá', text: 'Viz [[První]].' });
  const ref = addRef(p, { title: 'Kniha' })!;
  const [root, bar] = [div(), div()];
  const v: InstanceType<typeof ResearchView> = new ResearchView(root, { project: () => p, scenes: () => getScenes(p.blocks), change: () => v.refresh(), readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {}, shared: () => true }, bar);
  v.setVisible(true);
  const field = <T extends HTMLElement = HTMLInputElement>(f: string) => root.querySelector<T>(`[data-field="${f}"]`)!;
  const now = () => researchOf(p).notes.find((x) => x.id === n.id)!;
  let edits = 0;
  /** The title typed, a collaborator's edit of the text come (as main.ts takes it in). */
  const write = () => {
    v.focusNote(n.id);
    const t = field('title');
    t.focus();
    type(t, `Název ${++edits}`);
    if (colleague) {
      p.research = clone(p.research);
      now().text = `Od kolegy ${edits}.`;
      v.refresh();
    }
    return t;
  };
  for (const press of [true, false]) {
    const how = `${press ? 'click' : 'Tab'}, ${who}`;
    const t = write();
    const text = field<HTMLElement>('text');
    await move(t, text, { press });
    eq(`Rešerše: title -> text (${how}): the focus is in it, the text is the project's`, [text.isConnected, document.activeElement === text, editorOf(text)!.value === now().text], [true, true, true]);
    editorOf(text)!.replaceRange(0, 0, 'zz', undefined, false);
    eq('… what is typed is saved, the title too', [now().text.startsWith('zz'), now().title], [true, `Název ${edits}`]);
    for (const f of ['quote', 'page', 'kind', 'ref', 'link']) {
      const from = write();
      const to = field<HTMLElement>(f);
      await move(from, to, { press });
      eq(`… title -> ${f} (${how})`, [to.isConnected, document.activeElement === to], [true, true]);
    }
  }
  // The view is drawn once the fields are left; the collaborator's text shows, the first name's former title kept.
  await move(document.activeElement as HTMLElement, null, { changed: false });
  eq(`… left: drawn from the project (${who})`, [editorOf(field<HTMLElement>('text'))!.value === now().text, root.querySelector('.rs-item-name')!.textContent], [true, `Název ${edits}`]);
  // A button of the bar and a list of it.
  const count = researchOf(p).notes.length;
  await move(write(), bar.querySelector<HTMLElement>('.rs-add-note')!, { press: true });
  eq(`… title -> the first click on „+ Poznámka“ (${who})`, researchOf(p).notes.length, count + 1);
  const titled = write();
  const style = bar.querySelector<HTMLElement>('.rs-style')!;
  await move(titled, style, { press: true });
  eq(`… title -> a list of the bar stays open under the click (${who})`, [style.isConnected, document.activeElement === style], [true, true]);
  await move(style, null, { changed: false });
  eq('… and all is drawn after it', [...root.querySelectorAll('.rs-item-name')].some((x) => x.textContent === `Název ${edits}`), true);
  // A menu of the bar first, then its list.
  await move(write(), bar.querySelector<HTMLElement>('[aria-haspopup="menu"]')!, { press: true });
  const style2 = bar.querySelector<HTMLElement>('.rs-style')!;
  mouse(style2, 'pointerdown');
  style2.focus();
  await settle();
  mouse(style2, 'pointerup');
  await settle();
  eq(`… a menu, then the list: it stays (${who})`, [style2.isConnected, document.activeElement === style2], [true, true]);
  await move(style2, null, { changed: false });
  // A field elsewhere being left: nothing in the view waits for it.
  const outside = div().appendChild(document.createElement('input'));
  outside.addEventListener('change', () => v.refresh());
  outside.focus();
  const shown = field('title');
  await move(outside, null);
  eq('… a field elsewhere left: drawn at once', shown.isConnected, false);
  outside.parentElement!.remove();
  // A source.
  v.focusRef(ref.id);
  const t2 = field('title');
  t2.focus();
  type(t2, 'Kniha 2');
  // (The first click opens a menu of the bar: its button stays under it.)
  const exp = bar.querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
  await move(t2, exp, { press: true });
  eq(`Zdroj: title -> a menu of the bar (${who})`, [!!document.querySelector('[role="menu"]'), exp.isConnected], [true, true]);
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  // The writing goes on in the field, no longer on the button (#763) – so what the first click changed waits on, as
  // while it is written in, and is drawn once the field is really left. A collaborator's change shows at once.
  eq('… closed: the focus back in the title', [t2.isConnected, document.activeElement === t2], [true, true]);
  if (colleague) {
    p.research = clone(p.research);
    researchOf(p).refs[0].year = '1933';
    v.refresh();
    await settle();
    eq('… a collaborator’s change meanwhile: shown around it', [field('year').value, document.activeElement === t2], ['1933', true]);
  }
  const name = () => root.querySelector('.rs-item-name')!.textContent!;
  await move(t2, null, { changed: false });
  eq('… then left: drawn, nothing waits any more (all is already, where the collaborator’s change was drawn)', [t2.isConnected, field('title').value, name().includes('Kniha 2'), (v as unknown as { pending: boolean }).pending], [colleague, 'Kniha 2', true, false]);
  // By the keyboard (Tab to the button, Enter): the focus stays on it.
  const t4 = field('title');
  t4.focus();
  type(t4, 'Kniha 3');
  await move(t4, bar.querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
  const at = document.activeElement as HTMLElement;
  at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  at.click();
  await settle();
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  const back = document.activeElement as HTMLElement;
  eq('… by the keyboard: closed, drawn, the focus on the button', [back.isConnected && bar.contains(back), back.textContent === exp.textContent, field('title').value], [true, true, 'Kniha 3']);
  const t3 = field('title');
  t3.focus();
  type(t3, 'Kniha 2');
  const authors = field('authors');
  await move(t3, authors, { press: true });
  eq(`Zdroj: title -> authors (${who})`, [document.activeElement === authors, researchOf(p).refs[0].title], [true, 'Kniha 2']);
  root.remove();
  bar.remove();
}

// ---- Rešerše: two notes side by side – the rename rewrites the link in the text the focus goes to
{
  const p: Project = newProject();
  const a = addNote(p, { title: 'První' })!;
  const b = addNote(p, { title: 'Druhá', text: 'Viz [[První]].' })!;
  const [root, bar] = [div(), div()];
  const v: InstanceType<typeof ResearchView> = new ResearchView(root, { project: () => p, scenes: () => [], change: () => v.refresh(), readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {}, shared: () => false }, bar);
  v.setVisible(true);
  v.focusNote(a.id);
  v.openBeside(b.id);
  const title = root.querySelector<HTMLInputElement>('[data-pane="left"] [data-field="title"]')!;
  const text = root.querySelector<HTMLElement>('[data-pane="right"] [data-field="text"]')!;
  title.focus();
  type(title, 'Jiný');
  await move(title, root.querySelector<HTMLElement>('[data-pane="left"] [data-field="quote"]')!, { press: true });
  eq('Rešerše beside: a rename shows in the other note at once', [text.isConnected, editorOf(text)!.value], [true, 'Viz [[Jiný]].']);
  title.focus();
  type(title, 'Nový');
  await move(title, text, { press: true });
  editorOf(text)!.replaceRange(0, 0, 'zz', undefined, false);
  eq('Rešerše beside: what is typed there keeps the new link', [document.activeElement === text, researchOf(p).notes.find((x) => x.id === b.id)!.text], [true, 'zzViz [[Nový]].']);
  root.remove();
  bar.remove();
}

// ---- Úkoly a stavy
{
  const p: Project = newProject();
  editWork(p, (w) => {
    for (const text of ['U1', 'U2']) addTask(w, { text, by: '' });
    for (const name of ['S1', 'S2']) addStatus(w, name, '#112233');
  });
  const v: InstanceType<typeof WorkView> = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => null,
    edit: (f) => {
      if (!editWork(p, f)) return false;
      v.refresh();
      return true;
    },
    undo: () => {}, redo: () => {}, scenes: () => [], cards: () => [], refName: () => '', openRef: () => {}, say: () => {},
  });
  const key = (k: string) => v.dlg.querySelector<HTMLInputElement>(`[data-key="${k}"]`)!;
  const at = () => (document.activeElement as HTMLElement).dataset.key;
  const [u1, u2] = p.work!.tasks.map((x) => x.id);
  const [s1, s2] = p.work!.statuses.map((x) => x.id);
  const edit = (k: string, t: string) => {
    key(k).focus();
    type(key(k), t);
    return key(k);
  };
  v.open('tasks');
  const add = v.dlg.querySelector<HTMLInputElement>('[data-key="new-task"]')!;
  const before = v.unsent;
  type(add, 'Rozepsaný');
  const during = v.unsent;
  v.dlg.close();
  const closed = v.unsent;
  v.open('tasks');
  const field = () => v.dlg.querySelector<HTMLInputElement>('[data-key="new-task"]')!;
  eq('Úkoly: a new task written and not added is known (#720), and stays when the dialog closes (#819)', [before, during, closed, v.unsent, field().value, p.work!.tasks.length], [false, true, true, true, 'Rozepsaný', 2]);
  v.dlg.close();
  v.open('statuses');
  v.dlg.close();
  v.open('tasks');
  eq('… also when the statuses were opened meanwhile', field().value, 'Rozepsaný');
  v.dlg.close();
  v.projectChanged(true);
  const same = v.unsent;
  v.projectChanged(false);
  const other = v.unsent;
  v.open('tasks');
  eq('… goes with its project, stays when that is only loaded again', [same, other, field().value], [true, false, '']);
  v.dlg.close();
  for (const press of [true, false]) {
    const how = press ? 'click' : 'Tab';
    v.open('tasks');
    await move(edit(`text-${u1}`, `U1 ${how}`), key(`text-${u2}`), { press });
    eq(`Úkoly: a text -> the next one (${how})`, [at(), p.work!.tasks[0].text], [`text-${u2}`, `U1 ${how}`]);
    await move(edit(`text-${u1}`, `U1 znovu ${how}`), key(`up-${u2}`), { press: false });
    eq(`… -> a button (${how}): drawn again, the focus stays`, [at(), key(`text-${u1}`).dataset.saved], [`up-${u2}`, `U1 znovu ${how}`]);
    const due = key(`due-${u1}`);
    await move(edit(`text-${u1}`, `U1 den ${how}`), due, { press });
    eq(`… -> a day (${how}): the same field, its picker is not closed`, [due.isConnected, document.activeElement === due, key(`text-${u1}`).dataset.saved], [true, true, `U1 den ${how}`]);
    v.dlg.close();
    v.open('statuses');
    await move(edit(`name-${s1}`, `S1 ${how}`), key(`name-${s2}`), { press });
    eq(`Stavy: a name -> the next one (${how})`, [at(), p.work!.statuses[0].name], [`name-${s2}`, `S1 ${how}`]);
    v.dlg.close();
  }
}

// ---- Odkladiště
{
  const p: Project = newProject([{ id: 'a1', type: 'action', text: 'Hana čte.' }]);
  p.stash = { items: ['i1', 'i2'].map((id, o) => ({ id, title: id, at: 1, o })), paras: ['i1', 'i2'].map((s, o) => ({ id: `p${o}`, s, type: 'action' as const, text: 'Text.', o })) } as Project['stash'];
  const [script, panel] = [div(), div()];
  const editor = new ScriptEditor(script, { change: () => {}, caret: () => {} });
  editor.load(p.blocks);
  const v: InstanceType<typeof StashView> = new StashView(panel, { editor, project: () => p, refused: () => false, readOnly: () => false, sync: () => {}, changed: () => v.refresh(), say: () => {}, showPanel: () => {}, restoreCaret: () => {}, showScript: () => {} });
  v.open(true);
  const titles = () => [...panel.querySelectorAll<HTMLInputElement>('.stash-title')];
  for (const press of [true, false]) {
    const how = press ? 'click' : 'Tab';
    const [a, b] = titles();
    const id = p.stash!.items.find((x) => x.title === a.value)!.id;
    a.focus();
    type(a, `Nový ${how}`);
    await move(a, b, { press });
    eq(`Odkladiště: a title -> the next one (${how})`, [b.isConnected, document.activeElement === b, p.stash!.items.find((x) => x.id === id)!.title], [true, true, `Nový ${how}`]);
    titles()[0].focus();
    type(titles()[0], `Jiný ${how}`);
    const button = panel.querySelector<HTMLElement>('.stash-actions button')!;
    const item = (x: Element | null) => [x?.closest<HTMLElement>('.stash-item')?.dataset.id, x?.textContent];
    const its = item(button);
    await move(titles()[0], button);
    eq('… -> its button (drawn again, the focus stays – #653)', item(document.activeElement), its);
  }
  const last = titles()[0];
  last.focus();
  type(last, 'Poslední');
  await move(last, null);
  eq('… left: the panel drawn again', [last.isConnected, titles().some((x) => x.value === 'Poslední')], [false, true]);
  panel.remove();
  script.remove();
}

// ---- Revize
{
  const p: Project = newProject();
  for (const [id, name] of [['r1', 'První'], ['r2', 'Druhá']]) p.revisions.list.push({ id, name, date: '2026-01-01', color: { name: 'Modrá', paper: '#cfe3ff', mark: '#1f5fbf' }, locked: false } as unknown as Project['revisions']['list'][number]);
  p.revisions.current = 'r2';
  const v: InstanceType<typeof RevisionsView> = new RevisionsView({
    project: () => p,
    revisions: { currentRevision: () => p.revisions.list.find((r) => r.id === p.revisions.current) } as never,
    step: (f) => (f(), true),
    readOnly: () => false, lockPages: () => {}, unlockPages: async () => {}, markKeys: '',
    changed: () => v.refresh(),
  });
  v.open();
  const dlg = [...document.querySelectorAll<HTMLDialogElement>('dialog.rev-dialog')].pop()!;
  const key = (k: string) => dlg.querySelector<HTMLInputElement>(`[data-key="${k}"]`)!;
  for (const press of [true, false]) {
    const how = press ? 'click' : 'Tab';
    for (const [a, b] of [['rn-r1', 'rn-r2'], ['rn-r1', 'rc-r2'], ['pn0', 'pn1']]) {
      const from = key(a);
      from.focus();
      type(from, `${a} ${how} ${b}`);
      const to = key(b);
      await move(from, to, { press });
      eq(`Revize: ${a} -> ${b} (${how})`, [to.isConnected, document.activeElement === to, key(a).value.startsWith(a)], [true, true, true]);
      await move(to, null, { changed: false });
      eq('… left: its name as the project has it', key(b).value.length > 0, true);
    }
  }
  // Renamed and back again before the dialog is drawn.
  const first = key('pn0').value;
  for (const name of ['Jiná', first]) {
    key('pn0').focus();
    type(key('pn0'), name);
    await move(key('pn0'), key('pn1'));
  }
  eq('Revize: a colour renamed and back', [document.activeElement === key('pn1'), p.revisions.palette?.[0]?.name], [true, first]);
  // The name, the colour and the name again.
  key('pn0').focus();
  type(key('pn0'), 'Jiná');
  await move(key('pn0'), key('pc0'));
  type(key('pc0'), '#123456');
  await move(key('pc0'), key('pn0'));
  type(key('pn0'), 'Další');
  await move(key('pn0'), key('pn1'));
  eq('… renamed, recoloured, renamed', [p.revisions.palette?.[0]?.name, p.revisions.palette?.[0]?.paper], ['Další', '#123456']);
  key('rn-r1').focus();
  type(key('rn-r1'), 'rn-r1 Tab rc-r2');
  await move(key('rn-r1'), key('clear'));
  eq('… a name -> a button: the focus stays', (document.activeElement as HTMLElement).dataset.key, 'clear');
  eq('… the names saved', p.revisions.list.map((r) => r.name), ['rn-r1 Tab rc-r2', 'Druhá']);
  dlg.close();
}

// ---- Beat Board: the numbers and the labels of the links
{
  const p: Project = newProject();
  const host = div();
  const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null } as never, div());
  const [a, b, c] = [10, 30, 50].map((at) => newBeat(p.beatBoard, 'lane1', at, { title: `K${at}`, length: 3 }).id);
  addLink(p.beatBoard, a, b, 'cause');
  addLink(p.beatBoard, a, c, 'cause');
  board.load(p.beatBoard);
  board.setVisible(true);
  board.revealBeat(a);
  await settle();
  const card = () => p.beatBoard.beats.find((x) => x.id === a)!;
  const nums = () => [...host.querySelectorAll<HTMLInputElement>('.bb-inspector input[type="number"]')];
  const labels = () => [...host.querySelectorAll<HTMLInputElement>('.bb-link-label')];
  for (const press of [true, false]) {
    const how = press ? 'click' : 'Tab';
    for (const [list, i, what] of [[nums, 0, 'a number'], [labels, 0, 'a link']] as const) {
      const [from, to] = [list()[i], list()[i + 1]];
      from.focus();
      type(from, press ? '4' : '5');
      await move(from, to, { press });
      eq(`Beat Board: ${what} -> the next one (${how})`, [to.isConnected, document.activeElement === to, list()[i].value], [true, true, press ? '4' : '5']);
    }
    eq('… saved', [card().start, Object.values(p.beatBoard.canvas.links!).map((l) => l.l ?? '').sort()], [press ? 4 : 5, ['', press ? '4' : '5']]);
    const last = nums()[1];
    last.focus();
    type(last, press ? '7' : '8');
    await move(last, null);
    eq('… left: the inspector drawn again', [last.isConnected, nums()[1].value, card().length], [false, press ? '7' : '8', press ? 7 : 8]);
  }
  host.remove();
}

// ---- Natáčení: the length of a strip
{
  const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p.schedule.days = [{ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'st1', sceneId: 's1' }] }] as Project['schedule']['days'];
  const root = div();
  let ro = false;
  const v = new Stripboard(root, { project: () => p, scenes: () => getScenes(p.blocks), change: () => {}, openScene: () => {}, readOnly: () => ro, exportPdf: () => {} });
  v.setVisible(true);
  const pages = () => root.querySelector<HTMLElement>('.sched-day .strip-pages')!;
  const edit = async (text: string) => {
    root.querySelector('.sched-day .strip')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent!.includes('Nastavit délku'))!.click();
    await settle();
    const input = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
    input.focus();
    type(input, text);
    return input;
  };
  for (const [press, text] of [[true, '1 3/8'], [false, '2']] as const) {
    const from = await edit(text);
    const title = root.querySelector<HTMLInputElement>('.sched-day-title')!;
    await move(from, title, { press });
    eq('… the total of the day at once', root.querySelector('.sched-day-stats b')!.textContent, text);
    eq(`Natáčení: a length -> the day's title (${press ? 'click' : 'Tab'})`, [title.isConnected, document.activeElement === title, pages().textContent, p.schedule.days[0].items[0].pageCountEighths], [true, true, text, press ? 11 : 16]);
    await move(title, null, { changed: false });
    eq('… left: still so', pages().textContent, text);
  }
  const parts = v as unknown as { bankEl: HTMLElement; daysEl: HTMLElement };
  eq('… the lists drawn around the field are the shown ones', [parts.bankEl.isConnected, parts.daysEl.isConnected], [true, true]);
  // The first click opens a menu: its button is not drawn again under it, the focus comes back to it.
  const more = () => root.querySelector<HTMLElement>('.sched-day [aria-haspopup="menu"]')!;
  const opener = more();
  await move(await edit('4'), opener, { press: true });
  eq('… -> a menu: open, drawn after it', [!!document.querySelector('[role="menu"]'), opener.isConnected, root.querySelector('.sched-day-stats b')!.textContent], [true, true, '2']);
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  eq('… closed: the focus on its button, the total drawn', [document.activeElement === more(), root.querySelector('.sched-day-stats b')!.textContent], [true, '4']);
  // (The length is only a field while it is written: done, it never gets the focus back, #763.)
  const strips = () => p.schedule.days[0].items.length;
  const pick = async (label: string) => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent!.includes(label))!.click();
    await settle();
  };
  const before = strips();
  await move(await edit('5'), more(), { press: true });
  await pick('Oběd');
  eq('… an item of it instead: done, the focus on the button drawn now, the total too', [strips(), document.activeElement === more(), root.querySelector('.sched-day-stats b')!.textContent, root.querySelector('.strip-pages-input')], [before + 1, true, '5', null]);
  // … from the title, a field that stays: the writing goes on there.
  const dayTitle = root.querySelector<HTMLInputElement>('.sched-day-title')!;
  dayTitle.focus();
  type(dayTitle, 'Den u řeky');
  await move(dayTitle, more(), { press: true });
  await pick('Oběd');
  eq('… from the title: the item done, the focus back in the title', [strips(), dayTitle.isConnected, document.activeElement === dayTitle, p.schedule.days[0].title], [before + 2, true, true, 'Den u řeky']);
  // … whose day a collaborator deletes while the menu of another day is open: the item shows all the same.
  p.schedule.days.unshift({ ...clone(p.schedule.days[0]), id: 'd0', items: [] });
  v.refresh();
  await settle();
  const first = root.querySelector<HTMLInputElement>('.sched-day[data-day="d0"] .sched-day-title')!;
  const of1 = () => root.querySelector<HTMLElement>('.sched-day[data-day="d1"] [aria-haspopup="menu"]')!;
  first.focus();
  await move(first, of1(), { press: true, changed: false });
  p.schedule = clone(p.schedule);
  p.schedule.days.shift();
  v.refresh();
  await pick('Oběd');
  eq('… a day deleted under the menu: its field gone, the item shown, the focus on the button', [root.querySelectorAll('.sched-day').length, root.querySelectorAll('.sched-day .banner').length, document.activeElement === of1()], [1, 3, true]);
  more().click();
  await settle();
  ro = true;
  await pick('Oběd');
  ro = false;
  eq('… read-only since the menu was opened: nothing added', strips(), before + 3);
  p.schedule.days[0].items.splice(before);
  v.refresh();
  await settle();
  // Nothing typed: only `blur` comes (no `change`).
  root.querySelector<HTMLElement>('.sched-day-title')!.blur();
  await edit('4').then(async (from) => {
    const title = root.querySelector<HTMLInputElement>('.sched-day-title')!;
    await move(from, title, { press: true, changed: false });
    eq('… opened and left as it was', [title.isConnected, document.activeElement === title, from.isConnected], [true, true, false]);
    title.blur();
    await settle();
  });
  // … closed by a click on another button: the button is there for its click.
  root.querySelector<HTMLElement>('.sched-day-title')!.blur();
  await move(await edit('6'), more(), { press: true });
  const other = root.querySelector<HTMLElement>('.sched-day button')!;
  mouse(other, 'pointerdown');
  await settle();
  eq('… a press beside the menu: closed, nothing drawn under it', [!!document.querySelector('[role="menu"]'), other.isConnected], [false, true]);
  other.focus();
  mouse(other, 'pointerup');
  await settle();
  eq('… drawn after it', root.querySelector('.sched-day-stats b')!.textContent, '6');
  // A collaborator put the days in another order meanwhile: a field stays the field of its day.
  {
    root.querySelector<HTMLElement>('.sched-day-title')!.blur();
    p.schedule.days.push({ id: 'd0', date: '', title: 'Jiný den', callTime: '', notes: '', items: [] } as never);
    (document.activeElement as HTMLElement).blur();
    await settle();
    v.refresh();
    const from = await edit('7');
    p.schedule.days = clone(p.schedule.days).reverse();
    v.refresh();
    const title = root.querySelector<HTMLInputElement>('.sched-day[data-day="d1"] .sched-day-title')!;
    await move(from, title, { press: true });
    const day = title.closest<HTMLElement>('.sched-day');
    eq('… days moved by a collaborator: the title is in its own day', [day?.dataset.day, !!day?.querySelector('.strip[data-id="st1"]'), [...root.querySelectorAll<HTMLElement>('.sched-day')].map((x) => x.dataset.day)], ['d1', true, ['d0', 'd1']]);
    title.blur();
    p.schedule.days.shift();
    await settle();
    v.refresh();
    await settle();
  }
  // Into the day's date: the weekday beside it goes on following it.
  const weekday = () => root.querySelector('.sched-weekday')!.textContent;
  const date = root.querySelector<HTMLInputElement>('.sched-date')!;
  await move(await edit('8'), date, { press: true });
  date.value = '2026-12-24';
  date.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… -> the date: its weekday follows', [date.isConnected, /čt/i.test(weekday()!)], [true, true]);
  date.blur();
  await settle();
  // The focus on the day itself (brought there by „Ukázat v Natáčení“): all is drawn.
  const section = root.querySelector<HTMLElement>('.sched-day')!;
  section.tabIndex = -1;
  await move(await edit('9'), section, { press: true });
  eq('… -> the day itself: drawn', root.querySelector('.sched-day-stats b')!.textContent, '9');
  // … and on the board itself (it has it after a deleted item).
  root.tabIndex = -1;
  await move(await edit('12'), root, { press: true });
  eq('… -> the board itself: drawn, the focus stays', [root.querySelector('.sched-day-stats b')!.textContent, document.activeElement === root], ['12', true]);
  root.removeAttribute('tabindex');
  // The same length again from the menu, opened while it is written in.
  await edit('10');
  await edit('11');
  const again = root.querySelector<HTMLInputElement>('.strip-pages-input');
  eq('… the same length again: its field stays', [!!again, document.activeElement === again, p.schedule.days[0].items[0].pageCountEighths], [true, true, 80]);
  again?.blur();
  await settle();
  // From one length into another one (a right click on its strip).
  p.blocks.push({ id: 's2', type: 'scene', text: 'EXT. LES - NOC' });
  p.schedule.days[0].items.push({ id: 'st2', sceneId: 's2' } as never);
  v.refresh();
  await edit('5');
  root.querySelector('.strip[data-id="st2"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent!.includes('Nastavit délku'))!.click();
  await settle();
  const second = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
  eq('… a length -> the length of another strip', [document.activeElement === second, second.closest<HTMLElement>('.strip')!.dataset.id, pages().textContent], [true, 'st2', '5']);
  second.blur();
  await settle();
  const enter = await edit('3');
  enter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('… Enter: drawn at once', [enter.isConnected, pages().textContent], [false, '3']);
  root.remove();
}

// ---- A drawing waiting for the field being left: never under the button being pressed
{
  const { BudgetView } = await import('../src/budgetview');
  const { ShotView } = await import('../src/shotview');
  const { TranslationView } = await import('../src/translationview');
  const { addShot } = await import('../src/shots');
  const { newItem } = await import('../src/budget');
  localStorage.setItem('aidraft.trLang', 'en');
  const p: Project = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p.schedule.days = [{ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [] }] as Project['schedule']['days'];
  p.budget.items.push(newItem('crew', { unit: 'day', rate: 10, quantity: 1, description: 'Řádek' }));
  addShot(p, 's1', undefined, { name: 'Z1', description: '', move: '' });
  const host = { project: () => p, scenes: () => getScenes(p.blocks), change: () => {}, readOnly: () => false, openScene: () => {}, exportPdf: () => {}, openInBible: () => {}, openSchedule: () => {}, skipped: () => {}, say: () => {}, status: () => {}, sourceLang: () => 'cs', openBlock: () => {}, exportTranslation: () => {}, projectKey: () => 'local:t' } as never;
  for (const [name, View, from] of [
    ['Natáčení', Stripboard, '.sched-day-title'],
    ['Rozpočet', BudgetView, '.budget-desc'],
    ['Záběry', ShotView, '[data-field="description"]'],
    ['Překlad', TranslationView, 'textarea'],
  ] as const) {
    const [root, bar] = [div(), div()];
    const v = new (View as new (r: HTMLElement, h: never, b: HTMLElement) => { setVisible(on: boolean): void; refresh(): void })(root, host, bar);
    v.setVisible(true);
    const f = root.querySelector<HTMLElement>(from)!;
    f.focus();
    v.refresh();
    const b = [...bar.querySelectorAll<HTMLButtonElement>('button')].find((x) => !x.disabled)!;
    let clicks = 0;
    b.addEventListener('click', (e) => (clicks++, e.stopImmediatePropagation()), true);
    await move(f, b, { press: true, changed: false });
    eq(`${name}: the first click on a button of the bar`, clicks, 1);
    v.setVisible(false);
    root.remove();
    bar.remove();
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
