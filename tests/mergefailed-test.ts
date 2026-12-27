// A merge with Drive that could not be shown (D-096): what is offered, and that the content the user has just agreed
// to discard is not asked about again – unless the window changed meanwhile (#680).
import './dom-setup';
import { readFileSync } from 'node:fs';
import { MergeFailed } from '../src/mergefailed';
import { newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

/** The window: answers in turn, `during` runs while a question is shown (its number), `left` = discard's answers. */
function win(answers: boolean[], during: (n: number, p: Project) => void = () => {}, reopen?: (p: Project) => void) {
  /** Written in a field, not in the project yet. */
  const field = { text: '' };
  const broken = { is: false, commit: false, draft: false };
  const p = newProject([{ id: 'a', type: 'action', text: 'Text.' }]);
  const log: string[] = [];
  let n = 0;
  const m: MergeFailed = new MergeFailed({
    ask: async (q, l) => {
      log.push(/Opravdu ho chcete zavřít/.test(q) ? 'close?' : l!.ok);
      during(++n, p);
      return answers.shift() ?? false;
    },
    name: () => 'Film',
    // As main.ts: the same objects, changed in place.
    content: () => {
      if (broken.is) throw new Error('nejde přečíst');
      return { ...p };
    },
    commit: () => {
      if (broken.commit) throw new Error('rozbitý editor');
      p.blocks[0].text += field.text;
      field.text = '';
    },
    unsent: () => broken.draft,
    saveAs: async () => log.push('saveAs'),
    reopen: async (id, name) => {
      reopen?.(p);
      log.push(`open ${id} ${name}`);
      log.push((await m.discard()) ? 'left' : 'stays');
    },
  });
  return { m, p, log, field, broken };
}
const type = (p: Project) => (p.blocks[0].text += ' Víc.');

{
  const w = win([false, true]);
  await w.m.offer('d1', true);
  eq('#680 text only in the window, agreed to discard: one question, not a second one', w.log, ['Uložit jako…', 'Otevřít znovu z Disku', 'open d1 Film', 'left']);
  eq('… later another project is opened: asked again', [await w.m.discard(), w.log.at(-1)], [false, 'close?']);
}
{
  const w = win([true]);
  await w.m.offer('d1', false);
  eq('#680 nothing only in the window: the same', w.log, ['Otevřít znovu z Disku', 'open d1 Film', 'left']);
}
{
  const w = win([false, true, true], (n, p) => void (n === 2 && type(p)));
  await w.m.offer('d1', true);
  eq('#680 changed while the question was shown: asked', w.log, ['Uložit jako…', 'Otevřít znovu z Disku', 'open d1 Film', 'close?', 'left']);
}
{
  const w = win([false, true, false], undefined, type);
  await w.m.offer('d1', true);
  eq('#680 changed while the file was read: asked, and it may stay', w.log, ['Uložit jako…', 'Otevřít znovu z Disku', 'open d1 Film', 'close?', 'stays']);
}
{
  const w = win([false, true], (n, p) => void (n === 1 && type(p)));
  await w.m.offer('d1', true);
  eq('changed before that question: it is what was agreed to', w.log.at(-1), 'left');
}
{
  const w = win([true]);
  await w.m.offer('d1', true);
  eq('kept elsewhere: Save as only', w.log, ['Uložit jako…', 'saveAs']);
  const v = win([false, false]);
  await v.m.offer('d1', true);
  eq('later: nothing', v.log, ['Uložit jako…', 'Otevřít znovu z Disku']);
  const x = win([false, true]);
  await x.m.offer('d1', false);
  eq('not opened: Save as offered', x.log, ['Otevřít znovu z Disku', 'Uložit jako…', 'saveAs']);
  const y = win([false, false]);
  await y.m.offer('d1', false);
  eq('… and refused', y.log, ['Otevřít znovu z Disku', 'Uložit jako…']);
}
{
  const w = win([true, false], undefined, () => {
    throw new Error('offline');
  });
  const e = await w.m.offer('d1', false).catch((x: Error) => x.message);
  eq('the file could not be read: the agreement is over', [e, await w.m.discard(), w.log.at(-1)], ['offline', false, 'close?']);
}
{
  // Typed while the file is read, still only in its field (Natáčení writes some when they are left).
  const w = win([false, true, false], undefined, () => document.body.dispatchEvent(new Event('input', { bubbles: true })));
  await w.m.offer('d1', true);
  eq('#680 typed into a field meanwhile: asked, though the project is the same yet', w.log.slice(-2), ['close?', 'stays']);
  const twice = win([false, true, true, false, true], (n) => void (n === 2 && document.body.dispatchEvent(new Event('input', { bubbles: true }))));
  await twice.m.offer('d1', true);
  await twice.m.offer('d1', true);
  eq('… offered once more: only what was typed since then counts', twice.log.filter((x) => x === 'close?').length, 1);
  const again = win([false, true]);
  await again.m.offer('d1', true);
  document.body.dispatchEvent(new Event('input', { bubbles: true }));
  eq('… typing before or after says nothing', again.log.at(-1), 'left');
  const f = win([false, true]);
  f.field.text = ' rozepsané';
  await f.m.offer('d1', false);
  eq('#680 a field being written in when the merge failed: said that the window has more, its text in the project', [f.log, f.p.blocks[0].text], [['Uložit jako…', 'Otevřít znovu z Disku', 'open d1 Film', 'left'], 'Text. rozepsané']);
}
{
  // Listened to only while it is asked and opened – also after a refusal.
  let on = 0;
  const [add, remove] = [document.addEventListener, document.removeEventListener];
  document.addEventListener = ((...a: Parameters<typeof add>) => (a[0] === 'input' && on++, add.apply(document, a))) as typeof add;
  document.removeEventListener = ((...a: Parameters<typeof remove>) => (a[0] === 'input' && on--, remove.apply(document, a))) as typeof remove;
  const seen: number[] = [];
  const w = win([false, true, false, false], () => void seen.push(on));
  await w.m.offer('d1', true);
  await w.m.offer('d1', true);
  eq('typing is watched from the question on, never afterwards', [seen, on], [[0, 1, 0, 1], 0]);
  [document.addEventListener, document.removeEventListener] = [add, remove];
}
{
  const w = win([false, true, true]);
  w.broken.is = true;
  await w.m.offer('d1', true);
  eq('what is shown can not be read: offered all the same, and asked before it is left', w.log, ['Uložit jako…', 'Otevřít znovu z Disku', 'open d1 Film', 'close?', 'left']);
  const c = win([false, true]);
  c.broken.commit = true;
  await c.m.offer('d1', false);
  eq('a field that can not be written: offered, said that the window has more', c.log.slice(0, 2), ['Uložit jako…', 'Otevřít znovu z Disku']);
  const d = win([true, false]);
  d.broken.draft = true;
  await d.m.offer('d1', false);
  eq('a comment not sent (the question did not mention it): asked before the window is left', d.log, ['Otevřít znovu z Disku', 'open d1 Film', 'close?', 'stays']);
  const x = win([false, true, false], undefined, () => void (x.broken.is = true));
  await x.m.offer('d1', true);
  eq('… not any more: asked', x.log.slice(-2), ['close?', 'stays']);
}
{
  const main = readFileSync('src/main.ts', 'utf8').replaceAll('\r\n', '\n');
  eq('main.ts: leaving an unsaved project asks through it', main.includes("if (state.dirty && store.loc.kind === 'memory' && !cloud.isGuest) {\n    if (!(await mergeFailed.discard())) return false;"), true);
  eq('main.ts: a merge that failed is offered by it, with what the window holds now', [main.includes('void mergeFailed.offer(fileId, differs);'), main.includes('content: () => currentProject(),\n  commit: () => {\n    try {\n      footnotes.refresh(); // one whose mark is gone: its text goes to the conflicts\n      footnotes.close(true);\n    } finally {')], [true, true]);
  eq('main.ts: the field is left (it writes its text) and entered again, what is not sent counted', main.includes('        f.blur();\n        f.focus({ preventScroll: true });') && main.includes('  unsent: () => unsentTexts().length > 0,\n  saveAs') && /comment: unsentDraft\([^\n]*\n\s*message: !!chatApp\?\.chat\.unsent,\n\s*item: breakdown\.unsent,/.test(main), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
