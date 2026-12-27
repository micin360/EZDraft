// More rows of the Překlad list as it is scrolled (#718): what is left is what the filter has and is not drawn yet –
// rows translated since stay drawn but no longer count, also when the last drawn one is among them.
import { settle } from './dom-setup';
const { TranslationView } = await import('../src/translationview');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { setTranslation } = await import('../src/translation');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

localStorage.setItem('aidraft.trLang', 'en');
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const block = (id: string) => ({ id, type: 'action' as const, text: `Odstavec ${id}.` });

/** The workspace with `n` paragraphs to translate (`stale`: all translated, their originals changed since). */
const open = (n: number, filter: 'todo' | 'stale') => {
  const p: Project = newProject(range(1, n).map((i) => block(`q${i}`)));
  if (filter === 'stale') {
    for (const b of p.blocks) setTranslation(p, 'en', { id: b.id, text: 'Dřív jinak.' }, `Old ${b.id}`);
  }
  let asked = 0;
  const [root, bar] = [document.createElement('div'), document.createElement('div')];
  document.body.append(bar, root);
  const v = new TranslationView(
    root,
    {
      project: () => (asked++, p),
      scenes: () => getScenes(p.blocks),
      change: () => {},
      status: () => {},
      readOnly: () => false,
      skipped: () => {},
      say: () => {},
      sourceLang: () => 'cs',
      openBlock: () => {},
      exportTranslation: () => {},
      projectKey: () => null,
    },
    bar,
  );
  v.setVisible(true);
  const sel = bar.querySelector<HTMLSelectElement>('.tr-filter')!;
  sel.value = filter;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  const rows = () => [...root.querySelectorAll<HTMLElement>('.tr-row')];
  const ids = () => rows().map((x) => Number(x.dataset.id!.slice(1)));
  const field = (i: number) => root.querySelector<HTMLTextAreaElement>(`.tr-row[data-id="q${i}"] .tr-text`)!;
  const translate = (list: number[]) => {
    for (const i of list) {
      field(i).value = `New ${i}`;
      field(i).dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  const scroll = () => root.dispatchEvent(new Event('scroll'));
  /** The number in the sentence under the list; null = no sentence. */
  const left = () => {
    const x = root.querySelector<HTMLElement>('.tr-more-rows');
    return x && !x.hidden ? Number(/\((\d+)\)/.exec(x.textContent!)![1]) : null;
  };
  const done = () => {
    bar.remove();
    root.remove();
  };
  return { p, v, root, rows, ids, field, translate, scroll, left, done, asked: () => asked };
};

for (const filter of ['todo', 'stale'] as const) {
  for (const [where, which] of [
    ['at the beginning', range(1, 5)],
    ['in the middle', range(150, 154)],
    ['at the end', range(296, 300)],
    ['the last drawn one', [300]],
    ['all the drawn ones', range(1, 300)],
  ] as const) {
    const x = open(305, filter);
    eq(`${filter}, translated ${where}: 300 drawn first`, [x.rows().length, x.left()], [300, 5]);
    x.translate([...which]);
    const before = x.rows();
    x.scroll();
    eq('… scrolled down: all the rest, in their order, none twice', x.ids(), range(1, 305));
    eq('… the drawn rows are the same elements, no sentence left', [before.every((r, i) => x.rows()[i] === r), x.left()], [true, null]);
    x.scroll();
    eq('… scrolled again: nothing more', x.rows().length, 305);
    x.done();
  }
  // More than once: the number is what is really left.
  const x = open(700, filter);
  x.translate([...range(1, 7), 300]);
  x.scroll();
  eq(`${filter}, 700 paragraphs: the next 300 and the number of the others`, [x.rows().length, x.left()], [600, 100]);
  x.translate([600]);
  x.scroll();
  eq('… and the last ones', [x.ids().join() === range(1, 700).join(), x.left()], [true, null]);
  x.done();
}

// The field written in: the same element, its text and caret.
{
  const x = open(305, 'todo');
  const ta = x.field(300);
  ta.focus();
  x.translate([300]);
  ta.setSelectionRange(3, 3);
  x.scroll();
  eq('the field written in stays, with its text and caret', [x.field(300) === ta, document.activeElement === ta, ta.value, ta.selectionStart, x.rows().length], [true, true, 'New 300', 3, 305]);
  x.done();
}

// The number after a change from elsewhere, the paragraph written in translated by now: it stays drawn, never counted.
{
  const x = open(305, 'todo');
  x.field(2).focus();
  x.translate([1, 2]);
  x.v.refresh();
  await settle();
  eq('drawn again around a translated paragraph: the number is what is left', [x.ids().slice(0, 2), x.rows().length, x.left()], [[2, 3], 300, 4]);
  x.scroll();
  eq('… and the rest comes', [x.ids().join() === range(2, 305).join(), x.left()], [true, null]);
  x.done();
}

// Far from the end a scroll costs nothing: the project is not even looked at.
{
  const x = open(305, 'todo');
  Object.defineProperty(x.root, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(x.root, 'scrollHeight', { configurable: true, value: 14000 });
  x.root.scrollTop = 100;
  const n = x.asked();
  x.scroll();
  eq('far from the end: nothing drawn, nothing read', [x.rows().length, x.asked() - n], [300, 0]);
  x.done();
}

// A redraw waits (the paragraph written in was deleted by a collaborator, the last drawn ones too, one added above).
{
  const x = open(305, 'todo');
  x.field(290).focus();
  x.p.blocks = x.p.blocks.filter((b) => !['q290', 'q299', 'q300'].includes(b.id));
  x.p.blocks.splice(10, 0, block('q9999'));
  x.v.refresh();
  await settle();
  x.scroll();
  eq('a redraw waiting: what is left comes after the last one, in order, what was added above waits', [x.ids().join() === range(1, 305).join(), x.left()], [true, null]);
  x.field(290).blur();
  await settle();
  eq('… drawn once the field is left', x.ids().join(), [...range(1, 10), 9999, ...range(11, 305).filter((i) => ![290, 299, 300].includes(i))].join());
  x.done();
}
// … one moved to the end meanwhile is not drawn twice.
{
  const x = open(305, 'todo');
  x.field(290).focus();
  const moved = x.p.blocks[4];
  x.p.blocks = [...x.p.blocks.filter((b) => b !== moved && b.id !== 'q290'), moved];
  x.v.refresh();
  await settle();
  x.scroll();
  eq('a paragraph moved to the end while a redraw waits: not drawn twice', x.ids().join(), range(1, 305).join());
  x.done();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
