// „Sloučit“ of a repeated heading with the second scene's links (#245, D-139) in the real ScriptEditor:
// the text and the links are one step of Zpět / Znovu (StepSide), later steps carry no side, and what
// is saved after each step (normalizeProject) is what is shown. The sample script with links of every kind.
import { settle } from './dom-setup';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { checkScript, applyFix } = await import('../src/scriptcheck');
const { relinkScene, revertRelink, sceneLinkCounts, linkTotal } = await import('../src/scenelinks');
const { sampleBlocks } = await import('../src/sample');
const { newEntity } = await import('../src/bible');
const { newProject, normalizeProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = sampleBlocks();
const first = blocks.find((b) => b.type === 'scene')!;
blocks.splice(blocks.indexOf(first) + 1, 0, { id: 'dup', type: 'scene', text: first.text, synopsis: 'Druhá' });
let project: Project = newProject(blocks);
const petr = newEntity('character', 'Petr');
project.bible.entities.push(petr);
project.bible.links.push({ id: 'L1', sceneId: 'dup', entityId: petr.id, note: '' });
project.schedule.days.push({ id: 'D1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'S1', sceneId: 'dup' }] });
project.beatBoard.beats.push({ id: 'B1', title: 'Karta', text: '', color: '', laneId: 'l', start: 0, length: 5, comments: [], sceneId: 'dup' });
project = normalizeProject(JSON.parse(JSON.stringify(project)));

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
let changes = 0;
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
ed.load(project.blocks);
await settle();
/** What the app saves: the editor's script with the rest of the project, through the one validation. */
const saved = () => normalizeProject(JSON.parse(JSON.stringify({ ...project, blocks: ed.getBlocks() })));
const state = () => {
  const s = saved();
  return { heads: s.blocks.filter((b) => b.type === 'scene').length, dup: s.blocks.some((b) => b.id === 'dup'), links: linkTotal(sceneLinkCounts(s, 'dup')), toFirst: linkTotal(sceneLinkCounts(s, first.id)) };
};
const start = state();
eq('start: the repeated heading and its 3 links', [start.dup, start.links, start.toFirst], [true, 3, 0]);

// As main.ts does it: the fix, the links moved, one step with a side.
const f = checkScript({ ...project, blocks: ed.getBlocks() }).findings.find((x) => x.kind === 'dup-heading')!;
const r = applyFix({ ...project, blocks: ed.getBlocks() }, f)!;
let undos = 0;
let redos = 0;
let log = relinkScene(project, r.merged!.from, r.merged!.to, 'move');
ed.replaceBlocks(r.blocks, undefined, true, {
  undo: () => {
    undos++;
    revertRelink(project, log);
  },
  redo: () => {
    redos++;
    log = relinkScene(project, r.merged!.from, r.merged!.to, 'move');
  },
});
const merged = state();
eq('merged: heading gone, links on the first scene', [merged.dup, merged.links, merged.toFirst, merged.heads], [false, 0, 3, start.heads - 1]);
eq('merged: synopsis joined', ed.getBlocks().find((b) => b.id === first.id)?.synopsis?.endsWith('Druhá'), true);

ed.undo();
eq('Zpět: text and links back in one step', [state(), undos, redos], [start, 1, 0]);
ed.redo();
eq('Znovu: both again in one step', [state(), undos, redos], [merged, 1, 1]);

// A later step of its own (a scene inserted by the app) carries no side: its Zpět leaves the links.
const now = ed.getBlocks();
ed.replaceBlocks([...now, { id: 'new', type: 'scene', text: 'INT. NOVÁ - DEN' }]);
ed.undo();
eq('a later step: undone without touching the links', [state().toFirst, undos], [3, 1]);
ed.undo();
eq('then the merge itself', [state(), undos], [start, 2]);
ed.undo(); // nothing older: no side runs twice
eq('nothing older: no side again', undos, 2);
ed.redo();
ed.redo();
eq('Znovu twice: merge, then the inserted scene', [state().toFirst, state().heads, redos], [3, start.heads, 2]);

// A colleague's live change (#248, D-140): the history stays. Zpět takes back the inserted scene, then the
// merge with its links – their text elsewhere stays in the script.
const other = ed.getBlocks().find((b) => b.type === 'action' && b.id !== first.id)!;
ed.applyExternal(ed.getBlocks().map((b) => (b.id === other.id ? { ...b, text: `${b.text} Kolega.` } : b)), true);
ed.undo();
eq('after a colleague\'s change: Zpět undoes the inserted scene', [state().heads, undos], [merged.heads, 2]);
ed.undo();
eq('… then the merge with its links', [state().dup, state().links, state().toFirst, undos], [true, 3, 0, 3]);
eq('… their text stays', ed.getBlocks().find((b) => b.id === other.id)?.text, `${other.text} Kolega.`);
ed.redo();
eq('Znovu after their change: the merge and its links again', [state().dup, state().toFirst, redos], [false, 3, 3]);
// They changed the merged heading where the merge changed it: the step can't be undone – skipped whole,
// its links stay where they are (the side never runs without its text).
ed.applyExternal(ed.getBlocks().map((b) => (b.id === first.id ? { ...b, synopsis: 'Jejich' } : b)), true);
ed.undo();
eq('their synopsis where the merge joined it: the step skipped, the links stay', [state().dup, state().toFirst, undos, ed.getBlocks().find((b) => b.id === first.id)?.synopsis], [false, 3, 3, 'Jejich']);
// Another history of the document shown (opening a shared project): cleared, no side runs after it.
ed.redo();
ed.applyExternal(ed.getBlocks());
ed.undo();
ed.redo();
eq('another history shown: Zpět / Znovu do nothing', [undos, redos], [3, 3]);
// Loading another project clears the history: an old side never runs on it.
ed.load(newProject([{ id: 'z', type: 'scene', text: 'INT. Z' }]).blocks);
ed.undo();
eq('another project: no old side', undos, 3);

// The question: three answers, the first focused; „Zrušit“ and Esc = null.
const { chooseAction } = await import('../src/promptdialog');
const choices = [{ value: 'move', label: 'Převést na první scénu' }, { value: 'drop', label: 'Zahodit' }];
const askOnce = async (press: (d: HTMLDialogElement) => void) => {
  const pr = chooseAction('Sloučit scény', 'Text\n\ndruhý řádek', choices);
  const d = document.querySelector<HTMLDialogElement>('dialog.choose-dialog')!;
  const seen = { buttons: [...d.querySelectorAll('button')].map((b) => b.textContent), focused: (document.activeElement as HTMLElement | null)?.textContent, text: d.querySelector('.choose-text')?.textContent };
  press(d);
  return { seen, result: await pr, gone: !document.querySelector('dialog.choose-dialog') };
};
const click = (label: string) => (d: HTMLDialogElement) => [...d.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
const m1 = await askOnce(click('Převést na první scénu'));
eq('dialog: buttons, the first answer focused, text with its lines', m1.seen, { buttons: ['Zrušit', 'Zahodit', 'Převést na první scénu'], focused: 'Převést na první scénu', text: 'Text\n\ndruhý řádek' });
eq('Převést', [m1.result, m1.gone], ['move', true]);
eq('Zahodit', (await askOnce(click('Zahodit'))).result, 'drop');
eq('Zrušit', (await askOnce(click('Zrušit'))).result, null);
eq('Esc / closed', (await askOnce((d) => d.close())).result, null);

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
