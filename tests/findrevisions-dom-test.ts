// Najít a nahradit in revision mode (after #340): Zpět of Nahradit / Nahradit vše gives back the text and the
// revision marks exactly as they were before (never the stretch between two replaced words marked new);
// Znovu gives the marks of the replacement back. The real ScriptEditor, FindBar and Revisions, wired as
// main.ts wires them (a pass of the replacement and the app's refresh track the script).
import { settle } from './dom-setup';
import type { Block, BlockRevision, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { FindBar } = await import('../src/findbar');
const { Revisions } = await import('../src/revisions');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;

const project: Project = newProject();
project.revisions = {
  active: true,
  current: 'r1',
  list: [
    { id: 'r0', colorIndex: 1, name: 'Modrá', date: '2026-12-01T00:00:00Z', locked: true },
    { id: 'r1', colorIndex: 2, name: 'Růžová', date: '2026-12-20T00:00:00Z', locked: false },
  ],
  marks: {},
};

const root = document.createElement('div');
root.contentEditable = 'true';
const mount = document.createElement('div');
const paperWrap = document.createElement('div');
paperWrap.append(root);
mount.append(paperWrap);
document.body.append(mount);

const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const revisions = new Revisions({ editor: ed, paperWrap, project: () => project, change: () => {} });
const track = () => revisions.track(ed.getBlocks(), true);
/** The app's refresh after a change: the script's text tracked into the marks, the bar's matches follow (main.ts refresh). */
const refresh = () => {
  track();
  bar.refresh();
};
const bar = new FindBar({
  editor: ed,
  mount,
  available: () => true,
  shown: () => true,
  canEdit: () => true,
  mac: false,
  replaced: () => void track(),
  revisions: { marks: () => project.revisions.marks, track: () => void track(), changed: () => revisions.paint() },
});

const START = [B('s1', 'INT. KAVÁRNA – DEN', 'scene'), B('a1', 'Petr sedí. Pak Petr vstane a Petr odejde.'), B('d1', 'Ahoj, Petře.', 'dialogue')];
ed.load(START.map((b) => ({ ...b })));
revisions.accept(ed.getBlocks());
// An earlier (locked) revision already marked „sedí“ and the whole dialogue line.
project.revisions.marks = { a1: { m: [[5, 9, 'r0']] }, d1: { m: [], l: 'r0' } };
await settle();
const texts = () => ed.getBlocks().map((b) => b.text);
const marks = () => copy(project.revisions.marks);
const startTexts = texts();
const startMarks = marks();

const inputs = () => bar.host.querySelectorAll<HTMLInputElement>('.find-input');
const type = async (el: HTMLInputElement, text: string) => {
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(20);
};
const btn = (text: string) => [...bar.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;
/** Zpět / Znovu as the app runs them: the editor's step, then (later) the app's refresh. */
const undo = async () => {
  ed.undo();
  await wait(0);
  refresh();
};
const redo = async () => {
  ed.redo();
  await wait(0);
  refresh();
};

document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', code: 'KeyH', ctrlKey: true, bubbles: true, cancelable: true }));
await type(inputs()[0], 'Petr');
inputs()[1].value = 'Jan';

// ---- Nahradit vše: three words in one element
{
  btn('Nahradit vše').click();
  refresh();
  eq('A1 every Petr of a1 replaced („Petře“ is another letter: ř)', texts(), ['INT. KAVÁRNA – DEN', 'Jan sedí. Pak Jan vstane a Jan odejde.', 'Ahoj, Petře.']);
  const after = marks();
  const r1 = (after.a1 as BlockRevision).m.filter(([, , r]) => r === 'r1');
  eq('A2 the new revision marks only the replaced words (passes)', r1, [
    [0, 3, 'r1'],
    [14, 17, 'r1'],
    [27, 30, 'r1'],
  ]);
  eq('A2 … the older mark moved with its word', (after.a1 as BlockRevision).m.filter(([, , r]) => r === 'r0'), [[4, 8, 'r0']]);

  await undo();
  eq('A3 Zpět: the text as before', texts(), startTexts);
  eq('A3 … and the marks exactly as before (no stretch marked new)', marks(), startMarks);

  await redo();
  eq('A4 Znovu: the text replaced again', texts()[1], 'Jan sedí. Pak Jan vstane a Jan odejde.');
  eq('A4 … and the marks of the replacement', marks(), after);

  await undo();
  eq('A5 Zpět again: as before', [texts(), marks()], [startTexts, startMarks]);
}

// ---- Nahradit (one match): the same
{
  await type(inputs()[0], 'Petr');
  for (let i = 0; i < 5 && !bar.host.querySelector('.find-count')?.textContent?.startsWith('2 z'); i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F3', code: 'F3', bubbles: true, cancelable: true }));
  }
  btn('Nahradit').click();
  refresh();
  eq('B1 one replaced (the second Petr of a1)', texts()[1], 'Petr sedí. Pak Jan vstane a Petr odejde.');
  const after = marks();
  await undo();
  eq('B2 Zpět: text and marks as before', [texts(), marks()], [startTexts, startMarks]);
  await redo();
  eq('B3 Znovu: the marks of the replacement', marks(), after);
  await undo();
}

// ---- a later edit of the same element is tracked as usual (the step's marks only for its own text)
{
  btn('Nahradit vše').click();
  refresh();
  // Typing after the replacement (its own step): Zpět of that typing is ordinary tracking.
  ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === 'a1' ? { ...b, text: b.text + ' Konec.' } : b)));
  refresh();
  await undo(); // the typing
  eq('C1 Zpět of later typing: the replacement stays', texts()[1], 'Jan sedí. Pak Jan vstane a Jan odejde.');
  await undo(); // the replacement
  eq('C2 then Zpět of the replacement: text as before', texts(), startTexts);
  eq('C2 … the replaced words no longer marked new', (marks().a1 as BlockRevision).m.filter(([, , r]) => r === 'r0'), [[5, 9, 'r0']]);
}

// ---- a colleague's change of the element since: its text differs from the step's, so its marks are left to
// tracking (the step never puts back marks of a text that is no longer there)
{
  await wait(200); // the bar's matches follow the undone script (refresh is debounced)
  btn('Nahradit vše').click();
  refresh();
  const replaced = 'Jan sedí. Pak Jan vstane a Jan odejde.';
  eq('D0 replaced again', texts()[1], replaced);
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a1' ? { ...b, text: b.text + ' Konec.' } : b)), true);
  refresh();
  await undo(); // the replacement, put onto the colleague's text
  const a1 = texts()[1];
  eq('D1 Zpět after a colleague added to the element: the replacement undone, the addition kept', a1, startTexts[1] + ' Konec.');
  const end = a1.length;
  const covered = ((marks().a1 as BlockRevision | undefined)?.m ?? []).some(([s, e, r]) => r === 'r1' && s <= end - 7 && e >= end);
  eq('D2 … the addition stays marked (not the marks of the text before the replacement)', covered, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
