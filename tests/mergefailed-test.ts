// A merge with Drive that could not be shown (D-096): what is offered, and that the content the user has just agreed
// to discard is not asked about again – unless the window changed meanwhile (#680).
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
    content: () => ({ ...p }),
    saveAs: async () => log.push('saveAs'),
    reopen: async (id, name) => {
      reopen?.(p);
      log.push(`open ${id} ${name}`);
      log.push((await m.discard()) ? 'left' : 'stays');
    },
  });
  return { m, p, log };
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
  const main = readFileSync('src/main.ts', 'utf8').replaceAll('\r\n', '\n');
  eq('main.ts: leaving an unsaved project asks through it', main.includes("if (state.dirty && store.loc.kind === 'memory' && !cloud.isGuest) {\n    if (!(await mergeFailed.discard())) return false;"), true);
  eq('main.ts: a merge that failed is offered by it, with what the window holds now', [main.includes('void mergeFailed.offer(fileId, differs);'), main.includes('content: () => currentProject(),\n  saveAs')], [true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
