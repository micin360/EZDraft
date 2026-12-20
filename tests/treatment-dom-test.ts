// Treatment in a DOM (#268): the PDF page blocks (headings kept with the first item under them, colour strips
// and swatches only with „Barvy“, long text in pieces), the Beat Board's Treatment view (prose, picking a card,
// the lane filter, the export button with Ctrl+P in its tooltip there) and where the app offers the export
// (File → Export, the Export workspace, the dialog with its choices remembered on the device).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { readProjectFile, readStyle } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
const { treatmentDocs, DEFAULT_TREATMENT } = await import('../src/treatment');
const { BeatBoard } = await import('../src/beatboard');
const { emptyBoard } = await import('../src/types');
const { tagsOf } = await import('../src/beattags');
type Treatment = import('../src/treatment').Treatment;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const text = (e: Element | null) => e?.textContent ?? '';

// ---- PDF blocks
const tb = (id: string, title: string, synopsis = '', color = '#3e8ef7') => ({ id, title, synopsis, color });
const t: Treatment = {
  title: 'Ruiny',
  beatCount: 3,
  acts: [
    { name: 'Akt 1', sequences: [{ name: null, beats: [tb('b1', 'Úvod', 'Krátce.'), tb('b2', 'Otázka?', 'Proč.', 'red;x')] }] },
    { name: 'Akt 2', sequences: [{ name: 'Les', beats: [tb('b3', 'Útěk', `${'slovo '.repeat(400)}\n\nDruhý odstavec.`, '#e5484d')] }, { name: 'Prázdná', beats: [] }] },
    { name: 'Akt 3', sequences: [] },
  ],
  characters: [{ name: 'Petr', category: 'Hlavní', description: 'Kapitán.', beats: ['Otázka?'] }],
  places: [],
  lines: [{ name: 'A-linka', color: '#3e8ef7', beats: ['Úvod', 'Otázka?'] }],
};
const [doc] = treatmentDocs(t, DEFAULT_TREATMENT);
const blocks = doc.blocks as HTMLElement[];
eq('header: project, kind, facts', [text(doc.first.querySelector('.sr-project')), text(doc.first.querySelector('.sr-kind')), [...doc.first.querySelectorAll('.sr-fact-v')].map(text)], ['Ruiny', 'Treatment', ['3', '1', '0', '1']]);
eq('continuation header', text(doc.cont()), 'RuinyTreatment – pokračování');
eq('an act heading kept with its first beat (one block)', [text(blocks[0].querySelector('.tr-act')), text(blocks[0].querySelector('.tr-beat'))], ['Akt 1', 'Úvod. Krátce.']);
eq('the title bold at the start of the paragraph', text(blocks[0].querySelector('.tr-beat .tr-lead')), 'Úvod.');
eq('colours on: the line\'s colour as a strip; an unsafe colour never reaches the style', [blocks[0].querySelector<HTMLElement>('.tr-beat')!.style.borderLeftColor !== '', blocks[1].classList.contains('tr-strip'), blocks[1].getAttribute('style') ?? ''], [true, false, '']);
const act2 = blocks[2];
eq('act + sequence heading + first beat stay together', [text(act2.querySelector('.tr-act')), text(act2.querySelector('.tr-seq')), text(act2.querySelector('.tr-lead'))], ['Akt 2', 'Les', 'Útěk.']);
const all = blocks.map(text).join(' ');
eq('a long synopsis continues in pieces, nothing lost', all.replace(/\s+/g, ' ').includes(`Útěk. ${'slovo '.repeat(400)}Druhý odstavec.`.replace(/\s+/g, ' ')), true);
eq('an empty sequence and an act without beats are left out of the prose', [all.includes('Prázdná'), all.includes('Akt 3')], [false, false]);
eq('bible: characters with category, beats, description', [all.includes('Petr · Hlavní'), all.includes('Beaty: Otázka?'), all.includes('Kapitán.')], [true, true, true]);
eq('bible: no places says so', all.includes('Bible nemá žádná místa.'), true);
eq('lines: a colour swatch, the count and the beats', [blocks.some((b) => !!b.querySelector('.tr-swatch')), all.includes('A-linka · 2 beaty'), all.includes('1. Úvod\n2. Otázka?')], [true, true, true]);
{
  const [d2] = treatmentDocs(t, { ...DEFAULT_TREATMENT, colors: false });
  const b2 = d2.blocks as HTMLElement[];
  eq('colours off: no strips, no swatches', [b2.some((b) => !!b.querySelector('.tr-strip') || b.classList.contains('tr-strip')), b2.some((b) => !!b.querySelector('.tr-swatch'))], [false, false]);
  const [d3] = treatmentDocs(t, { ...DEFAULT_TREATMENT, beats: false });
  // G4: nothing taller than a page – a long list of beats and a very long title go on in pieces.
  const many = Array.from({ length: 400 }, (_, i) => `Beat číslo ${i}`);
  const [d4] = treatmentDocs({ ...t, characters: [{ name: 'Petr', category: '', description: 'Popis.', beats: many }] }, { ...DEFAULT_TREATMENT, beats: false });
  const b4 = d4.blocks as HTMLElement[];
  const beatsText = b4.flatMap((b) => [...(b.classList.contains('tr-ent-beats') ? [b] : b.querySelectorAll('.tr-ent-beats'))].map(text));
  eq('a long list of beats: pieces of at most 1200 characters, nothing lost, the description after it', [beatsText.length > 1, beatsText.every((x) => x.length <= 1200), beatsText.join(' ').replace(/\s+/g, ' ') === `Beaty: ${many.join(', ')}`, b4.map(text).join(' ').includes('Popis.')], [true, true, true, true]);
  const longTitle = 'slovo '.repeat(200).trim();
  const [d5] = treatmentDocs({ ...t, acts: [{ name: 'Akt 1', sequences: [{ name: null, beats: [tb('L', longTitle, 'Text.')] }] }] }, DEFAULT_TREATMENT);
  const leads = (d5.blocks as HTMLElement[]).flatMap((b) => [...b.querySelectorAll('.tr-lead')].map(text));
  eq('a very long title: bold pieces of at most 300 characters, one full stop at its end, nothing lost', [leads.length > 1, leads.every((x) => x.length <= 301), leads.slice(0, -1).some((x) => x.endsWith('.')), leads.join(' ').replace(/\s+/g, ' ')], [true, true, false, `${longTitle}.`]);
  eq('beats off: a story bible (no prose)', [text(d3.first.querySelector('.sr-kind')), (d3.blocks as HTMLElement[]).map(text).join(' ').includes('Úvod. Krátce.')], ['Bible příběhu', false]);
}
eq('print styles: the PDF classes exist and print colours exactly', [/\.tr-swatch \{/.test(readStyle('schedulereport.css')), /\.sr-body \.tr-strip \{/.test(readStyle('schedulereport.css')), /print-color-adjust: exact/.test(readStyle('schedulereport.css'))], [true, true, true]);

// ---- The Beat Board's Treatment view
let opened = 0;
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(
  host,
  { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, exportOutline: () => {}, exportTreatment: () => void opened++ },
  bar,
);
const data = emptyBoard();
const [L1, L2] = data.lanes;
data.beats.push(
  { id: 'x1', title: 'Úvod', text: 'Petr přijde.', color: '', laneId: L1.id, start: 1, length: 2, comments: [] },
  { id: 'x2', title: 'Útěk', text: 'Utíkají.', color: '', laneId: L2.id, start: 40, length: 2, comments: [] },
);
board.load(data);
board.setVisible(true);
await settle();
const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('button'), ...bar.querySelectorAll<HTMLButtonElement>('button')];
const byText = (s: string) => buttons().find((b) => b.textContent === s);
const view = () => host.querySelector<HTMLElement>('.bb-treat')!;
eq('a „Treatment“ view next to the others; hidden until chosen', [!!buttons().find((b) => b.textContent === 'Treatment' && b.getAttribute('aria-pressed') === 'false'), view().hidden], [true, true]);
const exportBtn = () => buttons().find((b) => b.classList.contains('bb-treat-export'));
eq('the export button: no Ctrl+P outside the Treatment view (there it is the outline\'s)', [!!exportBtn(), /Ctrl\+P/.test(exportBtn()?.title ?? ''), /Ctrl\+P/.test(byText('Osnova')?.title ?? '')], [true, false, true]);
// The story order chosen in the timeline (#167): the treatment still tells the script's order, without its tools.
byText('podle děje')!.click();
await settle();
eq('the fixture: the story order is on in the timeline', !!host.querySelector('.bb-chrono-clear') || !!bar.querySelector('.bb-chrono-clear'), true);
buttons().find((b) => b.textContent === 'Treatment' && b.hasAttribute('aria-pressed'))!.click();
await settle();
eq('choosing it: shown and remembered in the view settings', [view().hidden, data.view.mode], [false, 'treatment']);
eq('the prose: act headings and the beats as paragraphs', [[...view().querySelectorAll('.tr-act')].map(text), [...view().querySelectorAll('.tr-beat')].map(text)], [data.acts.map((a) => a.name), ['Úvod. Petr přijde.', 'Útěk. Utíkají.']]);
eq('in the Treatment view Ctrl+P is the treatment\'s (tooltips)', [/Ctrl\+P/.test(exportBtn()?.title ?? ''), /Ctrl\+P/.test(byText('Osnova')?.title ?? '')], [true, false]);
exportBtn()!.click();
eq('the button opens the export', opened, 1);
view().querySelector<HTMLElement>('.tr-beat[data-id="x2"]')!.click();
await settle();
eq('a click selects the card (marked in the prose)', [...view().querySelectorAll('.tr-beat.sel')].map((p) => (p as HTMLElement).dataset.id), ['x2']);
eq('one tab stop: the selected paragraph (marked as current)', [[...view().querySelectorAll<HTMLElement>('.tr-beat')].map((p) => p.tabIndex), view().querySelector('.tr-beat.sel')?.getAttribute('aria-current')], [[-1, 0], 'true']);
{
  const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const p2 = view().querySelector<HTMLElement>('.tr-beat[data-id="x2"]')!;
  p2.focus();
  key(p2, 'ArrowUp');
  eq('↑ moves the focus to the previous paragraph (and the tab stop with it)', [(document.activeElement as HTMLElement)?.dataset.id, [...view().querySelectorAll<HTMLElement>('.tr-beat')].map((p) => p.tabIndex)], ['x1', [0, -1]]);
  key(document.activeElement as HTMLElement, 'End');
  eq('End: the last paragraph', (document.activeElement as HTMLElement)?.dataset.id, 'x2');
  key(document.activeElement as HTMLElement, 'Enter');
  await settle();
  eq('Enter opens the card in the inspector', [!!(document.activeElement as HTMLElement)?.closest('.bb-inspector'), view().contains(document.activeElement)], [true, false]);
  // The board itself focused with a card selected: Delete and H never act on a card the prose does not show.
  host.focus();
  key(host, 'Delete');
  key(host, 'h');
  await settle();
  eq('Delete / H on the board in the Treatment view: nothing happens to the card', [data.beats.length, tagsOf(data, 'x2')?.v ?? null], [2, null]);
  eq('the story order\'s „Zrušit pořadí děje“ is not offered in the Treatment view', !!host.querySelector('.bb-chrono-clear') || !!bar.querySelector('.bb-chrono-clear'), false);
}
// The lane filter of the board applies to the prose.
const filter = host.querySelector<HTMLSelectElement>('.bb-lane-filter') ?? bar.querySelector<HTMLSelectElement>('.bb-lane-filter');
if (filter) {
  filter.value = L2.id;
  filter.dispatchEvent(new Event('change'));
  await settle();
}
eq('the lane filter: only its beats', [...view().querySelectorAll<HTMLElement>('.tr-beat')].map((p) => p.dataset.id), ['x2']);
// A changed card shows at once (the board renders again on a change).
data.beats[1].text = 'Utíkají lesem.';
board.load(data);
await settle();
eq('reloaded data: the prose follows and the view stays', [data.view.mode, text(view().querySelector('.tr-beat[data-id="x2"]'))], ['treatment', 'Útěk. Utíkají lesem.']);

// ---- Where the app offers it
const main = readProjectFile('src/main.ts');
const html = readProjectFile('index.html');
eq('File → Export: PDF with Ctrl+P in the Treatment view, and text', [/label: 'PDF treatmentu a bible příběhu…', hint: printHere\(\) === 'treatment' \? 'Ctrl\+P'/.test(main), /label: 'Treatment a bible příběhu \(\.txt\)…', action: \(\) => cmdTreatment\('txt'\)/.test(main)], [true, true]);
eq('Ctrl+P in the Treatment view opens the treatment export', /else if \(t === 'treatment'\) cmdTreatment\('pdf'\)/.test(main), true);
eq('the Beat Board wires the button', /exportTreatment: \(\) => cmdTreatment\(\)/.test(main), true);
eq('Export workspace: both buttons', [/data-action="treatmentPdf"/.test(html), /data-action="treatmentText"/.test(html), /treatmentPdf: \(\) => cmdTreatment\('pdf'\)/.test(main), /treatmentText: \(\) => cmdTreatment\('txt'\)/.test(main)], [true, true, true, true]);
eq(
  'the dialog: format and the five content choices, remembered on the device',
  [/id="dlg-treatment"/.test(html), ...['format', 'beats', 'characters', 'places', 'lines', 'colors'].map((n) => new RegExp(`id="form-treatment"[\\s\\S]*name="${n}"[\\s\\S]*</form>`).test(html)), /localStorage\.setItem\(TREATMENT_KEY/.test(main)],
  [true, true, true, true, true, true, true, true],
);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
