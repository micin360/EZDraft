// Working notes in the printed script (#341, D-165): never in the text and never counted in pages; with
// „na okraj“ ticked they are numbered boxes in the page margin, and whatever the margin has no room for is
// in full on a page at the end – no note text is lost. Off = nothing; sides = nothing.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
type Block = import('../src/types').Block;
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

(window as unknown as { print: () => void }).print = () => {};
const root = document.createElement('div');
root.id = 'print-root';
document.body.append(root);

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const filler = (n: string, count: number) => Array.from({ length: count }, (_, i) => B(`${n}${i}`, 'action', `Akce ${i} pro posun stránky.`));
const ctxOf = (p: Project) => {
  const scenes = getScenes(p.blocks);
  return { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };
};
const print = (p: Project, o: Partial<typeof DEFAULT_PRINT> = {}, sides?: { sceneIds: Set<string>; label: string }) => {
  printProject(p, { ...DEFAULT_PRINT, titlePage: false, ...o }, { ...ctxOf(p), sides });
};
const texts = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)].map((e) => e.textContent ?? '');
const pageText = () => texts('.print-page').join('\n');

const plain = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), ...filler('x', 70), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Ticho.')]);
const noted = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('n1', 'note', 'OVĚŘIT rok výstavby'),
  ...filler('x', 70),
  B('n2', 'note', 'ZKRÁTIT tuhle scénu'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('a2', 'action', 'Ticho.'),
]);
print(plain);
const pages = root.querySelectorAll('.print-page').length;

print(noted);
eq('off: the same pages as without the notes', root.querySelectorAll('.print-page').length, pages);
eq('off: no box, no list, no note text', [root.querySelectorAll('.pmn').length, root.querySelectorAll('.print-wnotes').length, root.textContent!.includes('OVĚŘIT')], [0, 0, false]);

print(noted, { inlineNotes: true, sceneNumbers: true });
eq('on: the same pages', root.querySelectorAll('.print-page').length, pages);
eq('on: numbered boxes in script order', texts('.pmn-full'), ['1: OVĚŘIT rok výstavby', '2: ZKRÁTIT tuhle scénu']);
eq('… never in the text of the page', [...root.querySelectorAll('.print-page')].some((pg) => [...pg.children].filter((c) => !c.classList.contains('pmn')).some((c) => c.textContent!.includes('OVĚŘIT'))), false);
eq('… on the page of the text that follows', [...root.querySelectorAll('.print-page')].findIndex((pg) => pg.textContent!.includes('2: ZKRÁTIT')), [...root.querySelectorAll('.print-page')].findIndex((pg) => pg.textContent!.includes('EXT. LES - NOC')));
eq('… nothing left over', root.querySelectorAll('.print-wnotes').length, 0);
{
  // #374: a note just before a heading – its box goes right below the scene number's line, no lines to spare.
  const { paginate } = await import('../src/paginate');
  const pag = paginate(noted.blocks, noted.pageSize);
  const s2 = noted.blocks.findIndex((b) => b.id === 's2');
  const box = [...root.querySelectorAll<HTMLElement>('.pmn-full')].find((e) => e.textContent!.startsWith('2:'))!;
  eq('… the box right under the scene number', Number(box.style.getPropertyValue('--y')), pag.blockLine![s2] + 1);
}

// Many long notes in one spot: the margin has no room for all – each one is in full somewhere.
{
  const many = Array.from({ length: 20 }, (_, i) => B(`m${i}`, 'note', `Poznámka ${i + 1}: ${'dlouhý text poznámky '.repeat(20)}konec ${i + 1}.`));
  const crowded = newProject([B('s1', 'scene', 'INT. BYT - DEN'), ...many, ...filler('z', 10)]);
  print(crowded, { inlineNotes: true });
  const full = texts('.pmn-full').join('\n') + '\n' + texts('.print-wnotes .pn-text').join('\n');
  eq('crowded: every note in full in a box or at the end', many.every((m) => full.includes(m.text)), true);
  eq('… the end says how many and from where', [texts('.print-wnotes .pn-title')[0]?.startsWith('Pracovní poznámky – celé znění ('), texts('.print-wnotes .pn-head')[0]?.includes('· strana 1 · Scéna 1 – INT. BYT - DEN')], [true, true]);
  const heads = texts('.print-wnotes .pn-head').map((h) => Number(/Poznámka (\d+)/.exec(h)?.[1]));
  eq('… in the order of the script', heads.join(), [...heads].sort((a, b) => a - b).join());
  eq('… a box that is cut short says so', texts('.pmn-short').every((t) => t.includes('→ příloha')), true);
  eq('… still one page of text', root.querySelectorAll('.print-page').length, 1);
}

// A script of notes only: no page to put them on – at the end.
print(newProject([B('o', 'note', 'Jen nápad.')]), { inlineNotes: true });
eq('notes only: in full at the end', texts('.print-wnotes .pn-text'), ['Jen nápad.']);

// #499 (#372): a print of only the revised pages carries no working notes – neither in the margin nor at the end.
{
  const rev = JSON.parse(JSON.stringify(noted)) as Project;
  rev.revisions = {
    active: false,
    current: 'r1',
    list: [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-20T00:00:00Z', locked: false }],
    marks: { s2: { m: [], l: 'r1' }, a2: { m: [[0, 6, 'r1']] } },
  };
  // A long note on the revised page too (it would go to the end in full).
  rev.blocks.splice(rev.blocks.findIndex((b) => b.id === 'a2'), 0, B('n3', 'note', `DLOUHÁ ${'poznámka na revidované straně '.repeat(60)}`));
  print(rev, { inlineNotes: true, onlyRevised: true });
  const printed = root.querySelectorAll('.print-page').length;
  eq('#499 … with „na okraj“: only the revised page(s), no box, no list at the end, no note text', [printed >= 1 && printed < pages, root.querySelectorAll('.pmn').length, root.querySelectorAll('.print-wnotes').length, root.textContent!.includes('ZKRÁTIT') || root.textContent!.includes('DLOUHÁ')], [true, 0, 0, false]);
  print(rev, { inlineNotes: true });
  eq('#499 the whole script with „na okraj“: the notes as before', [root.querySelectorAll('.pmn').length > 0, root.textContent!.includes('ZKRÁTIT')], [true, true]);
}

// Sides never carry notes.
print(noted, { inlineNotes: true }, { sceneIds: new Set(['s2']), label: 'SIDES' });
eq('sides: no box, no list', [root.querySelectorAll('.pmn').length, root.querySelectorAll('.print-wnotes').length, pageText().includes('ZKRÁTIT')], [0, 0, false]);

await settle();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
