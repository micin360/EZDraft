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

// ---- #487: typing in revision mode, then Zpět – an element back to its text has its marks as before (no
// asterisk left by the undone typing: its deletion flagged the whole line before)
{
  const edit = (id: string, f: (t: string) => string) => {
    ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === id ? { ...b, text: f(b.text) } : b)));
    refresh();
  };
  const sceneText = texts()[0];
  eq('E0 the scene heading has no marks', marks().s1 ?? null, null);
  edit('s1', (t) => t + ' QQ');
  eq('E1 typed in revision mode: the new text marked by the current revision', marks().s1, { m: [[sceneText.length, sceneText.length + 3, 'r1']] });
  await undo();
  eq('E2 Zpět: the text as before', texts()[0], sceneText);
  eq('E2 … no marks and no line flag left (no asterisk)', marks().s1 ?? null, null);
  await redo();
  eq('E3 Znovu: marked again', marks().s1, { m: [[sceneText.length, sceneText.length + 3, 'r1']] });
  await undo();
  eq('E3 … and Zpět clean again', marks().s1 ?? null, null);

  // A line flagged by an older revision keeps that flag, not the current one's.
  const dlg = texts()[2];
  const dMarks = marks().d1;
  edit('d1', (t) => t + ' QQ');
  await undo();
  eq('E4 Zpět in an element an older revision flagged: its own marks back', [texts()[2], marks().d1], [dlg, dMarks]);

  // A word deleted, then Zpět: the line no longer flagged, the word given back not marked new.
  edit('s1', (t) => t.slice(0, 4));
  eq('E5 a deletion flags the line', (marks().s1 as BlockRevision | undefined)?.l, 'r1');
  await undo();
  eq('E5 … Zpět gives the text back unmarked', [texts()[0], marks().s1 ?? null], [sceneText, null]);

  // Typed back by hand to the same text: as it was too.
  edit('s1', (t) => t + 'X');
  edit('s1', (t) => t.slice(0, -1));
  eq('E6 typed and deleted by hand: as it was', marks().s1 ?? null, null);

  // An edit that stays changed keeps its marks; all of the new text deleted again: as it was.
  edit('s1', (t) => t + ' AB');
  edit('s1', (t) => t.slice(0, -1));
  eq('E7 a part of the new text deleted: the rest stays marked', marks().s1, { m: [[sceneText.length, sceneText.length + 2, 'r1']], l: 'r1' });
  edit('s1', () => sceneText);
  eq('E7 … all of it gone again: as it was', marks().s1 ?? null, null);

  // The marks changed meanwhile by someone else (a collaborator marked the element): the way back is not taken –
  // the colleague's mark stays.
  edit('s1', (t) => t + ' QQ');
  project.revisions.marks.s1 = { m: [[0, 4, 'r0']] };
  await undo();
  eq('E8 marks changed meanwhile: Zpět keeps them (not the marks of before)', (marks().s1 as BlockRevision | undefined)?.m.some(([s, e, r]) => s === 0 && e === 4 && r === 'r0'), true);
  delete project.revisions.marks.s1;
  // A collaborator's change of the text, taken without tracking (the app's refresh of a remote change): no way back.
  edit('s1', (t) => t + ' QQ');
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 's1' ? { ...b, text: sceneText } : b)), true);
  revisions.accept(ed.getBlocks());
  const flagged = copy(marks().s1);
  edit('s1', (t) => t + 'Z');
  edit('s1', (t) => t.slice(0, -1));
  eq('E9 after a collaborator\'s change (accepted, not tracked) the text of before gives no older marks back', [texts()[0], marks().s1], [sceneText, flagged]);
  delete project.revisions.marks.s1;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
