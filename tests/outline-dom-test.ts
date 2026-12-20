// Outline export in a DOM (#252, D-141): the PDF page blocks (headings kept with their first beat, a long
// synopsis in pieces), the Beat Board's „Osnova“ button with its shortcut in the tooltip, and where the
// app offers it (File → Export with Ctrl+P on the Beat Board, the Export workspace, the dialog).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { readProjectFile } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
const { outlineDocs } = await import('../src/outline');
const { BeatBoard } = await import('../src/beatboard');
const { emptyBoard } = await import('../src/types');
type Outline = import('../src/outline').Outline;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const beat = (id: string, page: number | null, synopsis = '', tags = '') => ({ id, title: id, synopsis, page, scene: page ? '1' : '', lane: 'A-linka', tags });
const o: Outline = {
  title: 'Ruiny',
  beatCount: 4,
  pageCount: 12,
  acts: [
    { name: 'Akt 1', start: 0, end: 25, sequences: [{ name: null, beats: [beat('Úvod', 1, 'Krátce.', 'Střed · hodnota + (kladná)'), beat('Bez scény', null)] }] },
    { name: 'Akt 2', start: 25, end: 75, sequences: [{ name: 'Útěk', beats: [beat('Honička', 5, `${'slovo '.repeat(400)}\n\nDruhý odstavec.`)] }] },
    { name: 'Akt 3', start: 75, end: 100, sequences: [] },
  ],
};
const [doc] = outlineDocs(o);
const blocks = doc.blocks as HTMLElement[];
const text = (e: Element | null) => e?.textContent ?? '';
eq('header: project, kind and facts', [text(doc.first.querySelector('.sr-project')), text(doc.first.querySelector('.sr-kind')), [...doc.first.querySelectorAll('.sr-fact-v')].map(text)], ['Ruiny', 'Osnova (Beat Board)', ['3', '4', '12']]);
eq('continuation header names the outline', text(doc.cont()), 'RuinyOsnova – pokračování');
eq('an act heading is kept with its first beat (one block)', [text(blocks[0].querySelector('.ol-act')), text(blocks[0].querySelector('.ol-beat .ol-title'))], ['Akt 1 · 0–25 min', 'Úvod']);
eq('a beat: title, page, scene and lane, synopsis', [text(blocks[0].querySelector('.ol-page')), text(blocks[0].querySelector('.ol-meta')), text(blocks[0].querySelector('.ol-syn'))], ['str. 1', 'scéna 1 · A-linka', 'Krátce.']);
eq('#259: the tags line under the facts, before the synopsis', [text(blocks[0].querySelector('.ol-tags')), blocks[0].querySelector('.ol-meta')!.nextElementSibling!.className], ['Střed · hodnota + (kladná)', 'ol-tags']);
eq('#259: no tags line for a card without tags', blocks[1].querySelector('.ol-tags'), null);
eq('a beat without a scene: no page', [text(blocks[1].querySelector('.ol-page')), text(blocks[1].querySelector('.ol-meta'))], ['—', 'bez scény · A-linka']);
const act2 = blocks[2];
eq('act + sequence heading + first beat stay together', [text(act2.querySelector('.ol-act')), text(act2.querySelector('.ol-seq')), text(act2.querySelector('.ol-in .ol-title'))], ['Akt 2 · 25–75 min', 'Útěk', 'Honička']);
const more = blocks.slice(3).filter((b) => b.classList.contains('ol-cont'));
eq('a long synopsis continues in further blocks (indented under the sequence), nothing lost', [more.length >= 2, more.every((b) => b.classList.contains('ol-in')), [act2.querySelector('.ol-syn'), ...more.map((b) => b.querySelector('.ol-syn'))].map(text).join(' ').replace(/\s+/g, ' ').trim()], [true, true, `${'slovo '.repeat(400)}Druhý odstavec.`.replace(/\s+/g, ' ').trim()]);
eq('an act without beats says so', text(blocks[blocks.length - 1]), 'Akt 3 · 75–100 minBez beatů');
const empty = outlineDocs({ ...o, beatCount: 0, acts: [] })[0].blocks as HTMLElement[];
eq('an empty board says so', text(empty[0]), 'Beat Board je prázdný.');

// G4: a synopsis of many short lines and a very long title never exceed a page (pieces of at most 15 lines).
{
  const list = Array.from({ length: 40 }, (_, i) => `bod ${i}`).join('\n');
  const long = { ...o, acts: [{ name: 'Akt 1', start: 0, end: 25, sequences: [{ name: null, beats: [{ ...beat('x'.repeat(700), 1), synopsis: list }] }] }] };
  const bl = outlineDocs(long)[0].blocks as HTMLElement[];
  const syn = bl.flatMap((b) => [...b.querySelectorAll('.ol-syn')].map(text));
  eq('long title: cut in the heading, the rest continues below (nothing lost)', [text(bl[0].querySelector('.ol-title')).length <= 300, syn[0].startsWith('…'), (text(bl[0].querySelector('.ol-title')) + syn[0].slice(1).replace(/ /g, '')).replace(/ /g, '').length], [true, true, 700]);
  eq('many lines: pieces of at most 15 lines, all lines there', [syn.slice(1).every((x) => x.split('\n').length <= 15), syn.slice(1).join('\n')], [true, list]);
}

// The Beat Board's button (only when the app wires the export) with the shortcut in its tooltip.
let opened = 0;
const mk = (withOutline: boolean) => {
  const host = document.createElement('div');
  const bar = document.createElement('div');
  document.body.append(bar, host);
  const ev = { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, ...(withOutline ? { exportOutline: () => void opened++ } : {}) };
  const b = new BeatBoard(host, ev, bar);
  b.load(emptyBoard());
  b.setVisible(true);
  return { host, bar };
};
const withBtn = mk(true);
await settle();
const btn = [...withBtn.host.querySelectorAll<HTMLButtonElement>('button'), ...withBtn.bar.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Osnova');
eq('Beat Board: „Osnova“ button, Ctrl+P in its tooltip', [!!btn, /Ctrl\+P/.test(btn?.title ?? '')], [true, true]);
btn?.click();
eq('Beat Board: the button opens the export', opened, 1);
const without = mk(false);
await settle();
eq('Beat Board without the event: no button', [...without.host.querySelectorAll('button'), ...without.bar.querySelectorAll('button')].some((b) => b.textContent === 'Osnova'), false);

// Where the app offers it.
const main = readProjectFile('src/main.ts');
const html = readProjectFile('index.html');
eq('File → Export: PDF with Ctrl+P on the Beat Board, and text', [/label: 'PDF osnovy Beat Boardu…', hint: printTarget\(layoutOf\(state\.view, state\.split\)\) === 'outline' \? 'Ctrl\+P'/.test(main), /label: 'Osnova Beat Boardu \(\.txt\)…', action: \(\) => cmdOutline\('txt'\)/.test(main)], [true, true]);
eq('Ctrl+P on the Beat Board opens the outline', /else if \(t === 'outline'\) cmdOutline\('pdf'\)/.test(main), true);
eq('the Beat Board wires the button', /exportOutline: \(\) => cmdOutline\(\)/.test(main), true);
eq('Export workspace: both buttons', [/data-action="outlinePdf"/.test(html), /data-action="outlineText"/.test(html), /outlinePdf: \(\) => cmdOutline\('pdf'\)/.test(main), /outlineText: \(\) => cmdOutline\('txt'\)/.test(main)], [true, true, true, true]);
eq('the dialog: format and content choices, remembered on the device', [/id="dlg-outline"/.test(html), ...['format', 'lanes', 'notes', 'tags'].map((n) => new RegExp(`id="form-outline"[\\s\\S]*name="${n}"[\\s\\S]*</form>`).test(html)), /localStorage\.setItem\(OUTLINE_KEY/.test(main)], [true, true, true, true, true, true]);
eq('#259: the tags choice is read and remembered like the others', [/\(el\('tags'\) as HTMLInputElement\)\.checked = o\.tags/.test(main), /tags: \(el\('tags'\) as HTMLInputElement\)\.checked/.test(main), /name="tags" \/> Štítky \(role, hodnota, linky, postavy a místa\)/.test(html)], [true, true, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
