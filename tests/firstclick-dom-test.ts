// The first click (Tab) into another field takes (#636): a browser sends `change` and `blur` of the field being left
// while nothing has the focus. A view drawn in them replaced the field the focus was on its way to – what was typed
// next went nowhere. Rešerše, Úkoly a stavy, Odkladiště, Revize; in one browser tab and with a collaborator's edit.
import { settle } from './dom-setup';
import type { Project } from '../src/types';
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
  const style = bar.querySelector<HTMLElement>('.rs-style select, select.rs-style')!;
  await move(write(), style, { press: true });
  eq(`… title -> a list of the bar stays open under the click (${who})`, [style.isConnected, document.activeElement === style], [true, true]);
  await move(style, null, { changed: false });
  eq('… and all is drawn after it', style.isConnected, false);
  // A source.
  v.focusRef(ref.id);
  const t2 = field('title');
  t2.focus();
  type(t2, 'Kniha 2');
  const authors = field('authors');
  await move(t2, authors, { press: true });
  eq(`Zdroj: title -> authors (${who})`, [document.activeElement === authors, researchOf(p).refs[0].title], [true, 'Kniha 2']);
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
    await move(titles()[0], button);
    eq('… -> its button', [button.isConnected, document.activeElement === button], [true, true]);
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
      eq('… left: drawn again', to.isConnected, false);
    }
  }
  eq('… the names saved', p.revisions.list.map((r) => r.name), ['rn-r1 Tab rc-r2', 'Druhá']);
  dlg.close();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
