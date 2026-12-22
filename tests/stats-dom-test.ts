// The dialog „Statistiky scénáře“ in a DOM (#181, D-124): tabs (keyboard too), sorting with aria-sort,
// the row cap, empty tables, names only as text, the CSV export (one at a time).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { cpuMs } from './cputime';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { StatsDialog, ROW_MAX } = await import('../src/statsview');
const { scriptStats } = await import('../src/scriptstats');
const { getScenes } = await import('../src/scenes');
const { paginate } = await import('../src/paginate');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

type T = 'scene' | 'action' | 'character' | 'dialogue';
let blocks: { id: string; type: T; text: string }[] = [
  { id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
  { id: 'c1', type: 'character', text: '<img src=x onerror=alert(1)>' },
  { id: 'd1', type: 'dialogue', text: 'Jedna dvě tři.' },
  { id: 'c2', type: 'character', text: 'ADAM' },
  { id: 'd2', type: 'dialogue', text: 'Ano.' },
  { id: 'c3', type: 'character', text: 'ADAM' },
  { id: 'd3', type: 'dialogue', text: 'Ne.' },
  { id: 's2', type: 'scene', text: 'EXT. LES - NOC' },
  { id: 'a2', type: 'action', text: 'Dlouhá akce '.repeat(80) },
];
document.body.innerHTML = `<dialog id="dlg-stats"><form method="dialog"><div id="stats-tabs" role="tablist"></div><div id="stats-panel" role="tabpanel"></div><button type="button" id="stats-csv">CSV</button></form></dialog>`;
const dlg = document.querySelector<HTMLDialogElement>('#dlg-stats')!;
const saved: [string, string][] = [];
let release: () => void = () => {};
const sd = new StatsDialog(dlg, {
  data: () => {
    const sc = getScenes(blocks);
    return { stats: scriptStats(blocks, sc, 'a4', paginate(blocks, 'a4')), title: 'Film: "A/B"\u200B' };
  },
  save: (name, text) => {
    saved.push([name, text]);
    return new Promise<void>((r) => (release = r));
  },
});
const panel = dlg.querySelector<HTMLElement>('#stats-panel')!;
const tabs = () => [...dlg.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const selected = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;
const col = (i: number) => [...panel.querySelectorAll('tbody tr')].map((tr) => tr.children[i]?.textContent);
const sortBtn = (i: number) => panel.querySelectorAll<HTMLButtonElement>('.stats-sort')[i];

sd.open();
eq('opened on the overview', [dlg.open, selected(), tabs().map((t) => t.tabIndex)], [true, 'Přehled', [0, -1, -1, -1, -1]]);
eq('overview tiles', [...panel.querySelectorAll('.stat span')].map((x) => x.textContent).slice(0, 6), ['Stran', 'Odhad stopáže', 'Scén', 'Slov', 'Postav', 'Replik']);
eq('panel labelled by its tab', panel.getAttribute('aria-labelledby'), 'stats-tab-overview');

tabs()[1].click();
eq('a clicked tab keeps the focus (redrawn)', (document.activeElement as HTMLElement | null)?.textContent, 'Postavy');
eq('characters: by cues', col(0), ['ADAM', '<IMG SRC=X ONERROR=ALERT >']);
eq('names only as text', panel.querySelector('img'), null);
// Columns may be added (D-138): the sorted one (the second) descending, every other one „none“.
const sorts = [...panel.querySelectorAll('th')].map((t) => t.getAttribute('aria-sort'));
eq('aria-sort on the sorted column', [sorts.length > 2, sorts[1], sorts.filter((x, i) => i !== 1 && x !== 'none')], [true, 'descending', []]);
sortBtn(2).click();
eq('another column: numbers from the largest', [col(0), col(2)], [['<IMG SRC=X ONERROR=ALERT >', 'ADAM'], ['3', '2']]);
eq('focus stays on the header button', document.activeElement === sortBtn(2), true);
sortBtn(2).click();
eq('same column again: the other way', [col(2), panel.querySelectorAll('th')[2].getAttribute('aria-sort')], [['2', '3'], 'ascending']);
sortBtn(0).click();
eq('text column: A–Z', col(0), ['<IMG SRC=X ONERROR=ALERT >', 'ADAM']);

// Keyboard on the tabs: arrows, Home, End (wrap around).
const tl = dlg.querySelector<HTMLElement>('#stats-tabs')!;
const key = (k: string) => tl.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
key('ArrowRight');
eq('→ next tab, focused', [selected(), (document.activeElement as HTMLElement).textContent], ['Místa', 'Místa']);
eq('locations: the longest first', col(0), ['LES', 'KUCHYŇ']);
key('End');
eq('End: scenes', selected(), 'Scény');
eq('scenes: the longest first', col(0), ['2', '1']);
sortBtn(0).click();
eq('scene number: script order', col(0), ['1', '2']);
key('ArrowRight');
eq('→ from the last wraps to the first', selected(), 'Přehled');
key('ArrowLeft');
eq('← from the first wraps to the last', selected(), 'Scény');
key('Home');
key('ArrowRight');
eq('sorting remembered per tab', [selected(), col(0)], ['Postavy', ['<IMG SRC=X ONERROR=ALERT >', 'ADAM']]);

// The CSV: file name cleaned, one export at a time.
const csvBtn = dlg.querySelector<HTMLButtonElement>('#stats-csv')!;
csvBtn.click();
csvBtn.click();
await settle();
eq('one export at a time, button disabled meanwhile', [saved.length, csvBtn.disabled], [1, true]);
eq('file name without path characters and invisible ones', saved[0][0], 'Film A B – statistiky.csv'.replace('A B', 'AB'));
eq('the file is the statistics CSV', saved[0][1].startsWith('\uFEFF"Statistiky scénáře: Film: ""A/B"""'), true);
release();
await settle();
eq('enabled again', csvBtn.disabled, false);

// Many scenes: sorting by the number stays quick (no search per comparison).
blocks = [];
for (let i = 0; i < 20000; i++) blocks.push({ id: `q${i}`, type: 'scene', text: `INT. M${i % 50} - DEN` });
sd.open();
sd.select('scenes');
let t0 = cpuMs();
sortBtn(0).click();
const msSort = cpuMs() - t0;
eq(`20 000 scenes sorted by number quickly (${msSort.toFixed(0)} ms)`, [col(0).slice(0, 2), msSort < 3000], [['20000', '19999'], true]);

// The row cap and empty tables.
blocks = [];
for (let i = 0; i < ROW_MAX + 3; i++) blocks.push({ id: `s${i}`, type: 'scene', text: `INT. MÍSTO ${i} - DEN` });
sd.open();
sd.select('locations');
eq('row cap with a note', [panel.querySelectorAll('tbody tr').length, panel.querySelector('p')?.textContent], [ROW_MAX, `Zobrazeno prvních ${ROW_MAX} z ${(ROW_MAX + 3).toLocaleString('cs-CZ')} řádků – všechny jsou v exportu CSV.`]);
blocks = [];
sd.open();
sd.select('characters');
eq('empty: said', panel.textContent, 'Ve scénáři zatím nejsou žádné postavy.');
sd.select('scenes');
eq('empty scenes: said', panel.textContent, 'Ve scénáři zatím nejsou žádné scény.');

// #193: a character / place in the Bible and every scene lead there – the dialog closes, the one revealer goes.
{
  const { setRevealer } = await import('../src/navigate');
  const went: string[] = [];
  const asked: string[] = [];
  const own: { id: string; type: T; text: string }[] = [
    { id: 'x1', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
    { id: 'x2', type: 'character', text: 'ADAM' },
    { id: 'x3', type: 'dialogue', text: 'Ano.' },
    { id: 'x4', type: 'character', text: '<b>EVA</b>' },
    { id: 'x5', type: 'dialogue', text: 'Ne.' },
    { id: 'x6', type: 'scene', text: 'EXT. LES - NOC' },
  ];
  setRevealer((t, place) => went.push(`${t.kind}:${t.id}@${place}`));
  const d2 = document.createElement('dialog');
  d2.innerHTML = `<form method="dialog"><div id="stats-tabs" role="tablist"></div><div id="stats-panel" role="tabpanel"></div><button type="button" id="stats-csv">CSV</button></form>`;
  document.body.append(d2);
  const sd2 = new StatsDialog(d2, {
    data: () => ({ stats: scriptStats(own, getScenes(own), 'a4', paginate(own, 'a4')), title: 'T' }),
    save: async () => {},
    entity: (kind, name) => {
      asked.push(`${kind}:${name}`);
      return kind === 'character' && name === 'ADAM' ? 'e-adam' : kind === 'character' && name.includes('EVA') ? '<img src=x onerror=alert(1)>' : kind === 'location' && name === 'LES' ? 'e-les' : null;
    },
  });
  const p2 = d2.querySelector<HTMLElement>('#stats-panel')!;
  sd2.open();
  sd2.select('characters');
  const links = () => [...p2.querySelectorAll<HTMLButtonElement>('tbody .stats-link')].map((b) => b.textContent);
  eq('characters: only the ones in the Bible are links (asked by kind and name)', [links(), asked.filter((x) => x.startsWith('character:')).sort()], [['<B>EVA</B>', 'ADAM'], ['character:<B>EVA</B>', 'character:ADAM']]);
  eq('a link is text only (no HTML from the id or the name)', [p2.querySelector('img, b'), p2.querySelectorAll('tbody .stats-link')[0]?.textContent], [null, '<B>EVA</B>']);
  [...p2.querySelectorAll<HTMLButtonElement>('tbody .stats-link')].find((b) => b.textContent === 'ADAM')!.click();
  eq('character link: dialog closed, Bible entry shown', [d2.open, went], [false, ['entity:e-adam@bible']]);
  sd2.open();
  sd2.select('scenes');
  eq('scenes: every heading is a link', p2.querySelectorAll('tbody .stats-link').length, p2.querySelectorAll('tbody tr').length);
  // One Tab stop for all the links; ↑ ↓ Home End move between rows (#193).
  const ls = () => [...p2.querySelectorAll<HTMLButtonElement>('tbody .stats-link')];
  const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  eq('scenes: only the first link is tabbable', ls().map((b) => b.tabIndex), [0, -1]);
  ls()[0].focus();
  key(ls()[0], 'ArrowDown');
  eq('↓: the next row, now the tabbable one', [document.activeElement === ls()[1], ls().map((b) => b.tabIndex)], [true, [-1, 0]]);
  key(ls()[1], 'ArrowDown'); // the last row: stays
  key(ls()[1], 'Home');
  eq('↓ at the end stays, Home to the first', document.activeElement === ls()[0], true);
  key(ls()[0], 'End');
  key(ls()[1], 'ArrowUp');
  eq('End, ↑', document.activeElement === ls()[0], true);
  const first = p2.querySelector<HTMLButtonElement>('tbody .stats-link')!;
  first.click();
  const firstId = ['x1', 'x6'].find((id) => first.textContent === (id === 'x1' ? 'INT. KUCHYŇ - DEN' : 'EXT. LES - NOC'));
  eq('scene link: that scene, to the script', [d2.open, went[1]], [false, `scene:${firstId}@editor`]);
  sd2.open();
  sd2.select('locations');
  const placeLinks = [...p2.querySelectorAll<HTMLButtonElement>('tbody .stats-link')];
  eq('places: the one in the Bible is a link (asked as a location)', [placeLinks.map((b) => b.textContent), asked.includes('location:LES')], [['LES'], true]);
  placeLinks[0].click();
  eq('place link: its Bible entry', went[2], 'entity:e-les@bible');
  d2.close();
  setRevealer(null);
}

// Roving links (#193): a column with gaps (names not in the Bible), the ends, keys left alone, sorting.
{
  const d3 = document.createElement('dialog');
  d3.innerHTML = `<form method="dialog"><div id="stats-tabs" role="tablist"></div><div id="stats-panel" role="tabpanel"></div><button type="button" id="stats-csv">CSV</button></form>`;
  document.body.append(d3);
  const names = ['ALBA', 'BORIS', 'CYRIL', 'DANA', 'EMIL'];
  const bl: { id: string; type: T; text: string }[] = [{ id: 'y0', type: 'scene', text: 'INT. DŮM - DEN' }];
  names.forEach((n, k) => {
    for (let j = 0; j <= 5 - k; j++) bl.push({ id: `y${k}-${j}`, type: 'character', text: n }, { id: `z${k}-${j}`, type: 'dialogue', text: 'Ano.' });
  });
  const sd3 = new StatsDialog(d3, {
    data: () => ({ stats: scriptStats(bl, getScenes(bl), 'a4', paginate(bl, 'a4')), title: 'T' }),
    save: async () => {},
    entity: (_k, n) => (n === 'CYRIL' ? null : `e-${n}`),
  });
  const p3 = d3.querySelector<HTMLElement>('#stats-panel')!;
  sd3.open();
  sd3.select('characters');
  const ls = () => [...p3.querySelectorAll<HTMLButtonElement>('tbody .stats-link')];
  const at = () => ls().indexOf(document.activeElement as HTMLButtonElement);
  const key = (k: string, mod = false) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: mod, bubbles: true, cancelable: true }));
  const oneTabbable = () => ls().filter((b) => b.tabIndex === 0).length === 1;
  eq('roving: links of the rows in the Bible (CYRIL plain text)', ls().map((b) => b.textContent), ['ALBA', 'BORIS', 'DANA', 'EMIL']);
  ls()[1].focus();
  key('ArrowDown');
  eq('↓ skips the row without a link', [ls()[at()]?.textContent, oneTabbable()], ['DANA', true]);
  key('End');
  const atEnd = key('ArrowDown');
  eq('↓ at the last row: stays, the key is taken', [at(), atEnd], [3, false]);
  key('ArrowUp');
  key('Home');
  eq('Home from the middle: the first row; one tabbable', [at(), oneTabbable(), ls()[0].tabIndex], [0, true, 0]);
  eq('Enter, Tab and Ctrl+↓ are left alone', [key('Enter'), key('Tab'), key('ArrowDown', true), at()], [true, true, true, 0]);
  key('End');
  p3.querySelectorAll<HTMLButtonElement>('.stats-sort')[0].click();
  eq('after sorting: the first link tabbable again, the focus on the sort button', [ls().map((b) => b.tabIndex), (document.activeElement as HTMLElement).className], [[0, -1, -1, -1], 'stats-sort']);
  d3.close();
}

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
