// Cut and pasted in the same script = moved (#804, D-286): whole paragraphs come back with their ids, so the synopsis, notes,
// citations, shots, revisions … go with them; a copy, a second paste, another text or another script is new text as before.
// The real ScriptEditor and Revisions with the wiring of main.ts.
import { settle } from './dom-setup';
import type { CutTies } from '../src/editor';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { Revisions } = await import('../src/revisions');
const { newProject } = await import('../src/types');
const { cutTies, DeletedShots, pointedTo } = await import('../src/cutpaste');
const { addShot, deleteGoneScenesShots, deleteShot, applyShotStep } = await import('../src/shots');
const { flatMarks, groupMarks } = await import('../src/textmarks');
const { SyncEngine, REMOTE_ORIGIN } = await import('../src/cloud/engine');
const Y = await import('yjs');
type Editor = InstanceType<typeof ScriptEditor>;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action', more: Partial<Block> = {}): Block => ({ id, type, text, ...more });
const div = () => document.body.appendChild(document.createElement('div'));

let p: Project = newProject([]);
let dirty = false;
let linked = new Set<string>();
const lost = new DeletedShots();
const root = div();
root.contentEditable = 'true';
let known: ReadonlySet<string> = new Set();
// happy-dom tells of the caret at once, a browser when the edit is done: `later` does it as a browser.
let quiet = false;
for (const t of [window, document]) t.addEventListener('selectionchange', (e) => void (quiet && e.stopImmediatePropagation()), true);
const later = (f: () => void) => {
  quiet = true;
  f();
  quiet = false;
  document.dispatchEvent(new Event('selectionchange'));
};
const ed = new ScriptEditor(root, {
  change: () => {
    dirty = true;
    const before = known;
    known = ed.blockIds();
    if (ed.replaying) return;
    const had = p.shots ?? [];
    const del = deleteGoneScenesShots(p, before, known);
    if (!del) return;
    lost.add(had, p.shots ?? []);
    ed.addSide({ undo: () => void applyShotStep(p, del.step, 'undo'), redo: () => void applyShotStep(p, del.step, 'redo') });
  },
  caret: () => {},
  beforeStep: () => void (dirty && revisions.track(ed.getBlocks())),
  beforeReplay: () => void (dirty && revisions.track(ed.getBlocks())),
  textMoved: (move) => {
    const rev = revisions.moveText(move);
    return { undo: (on) => void rev.undo(on), redo: (on) => void rev.redo(on) };
  },
  cutOut: (paras): CutTies =>
    cutTies(
      {
        project: () => p,
        revisions,
        shots: lost,
        shotSide: (step) => ({ undo: () => void applyShotStep(p, step, 'undo'), redo: () => void applyShotStep(p, step, 'redo') }),
        marked: () => {},
        shotsBack: () => {},
      },
      paras,
    ),
  pointedTo: (id) => linked.has(id) || pointedTo(p, id),
});
const revisions = new Revisions({ editor: ed, paperWrap: div(), project: () => p, change: () => {} });
const refresh = () => {
  p.blocks = ed.getBlocks();
  if (dirty) revisions.track(p.blocks);
  else revisions.accept(p.blocks);
  dirty = false;
};
const load = async (blocks: Block[], set: (q: Project) => void = () => {}) => {
  p = newProject(blocks);
  set(p);
  linked = new Set();
  lost.clear();
  ed.load(p.blocks, p.textMarks);
  known = ed.blockIds();
  await settle();
  dirty = false;
  refresh();
};
const point = (r: HTMLElement, id: string, offset: number): [Node, number] => {
  const el = r.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let rest = offset;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el, 0];
};
const select = (id: string, from: number, toId = id, to = from, on = root) => {
  on.focus();
  const r = document.createRange();
  r.setStart(...point(on, id, from));
  r.setEnd(...point(on, toId, to));
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
let clip: Record<string, string> = {};
const fire = (type: 'copy' | 'cut' | 'paste', on = root) => {
  if (type !== 'paste') clip = {};
  const ev = new Event(type, { bubbles: true, cancelable: true });
  // (Windows gives lines back with CRLF.)
  Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (clip[t] = v), getData: (t: string) => (clip[t] ?? '').replace(/\n/g, '\r\n') } });
  on.dispatchEvent(ev);
  if (on === root) refresh();
  return ev;
};
const rows = (e: Editor = ed) => e.getBlocks().map((b) => [b.id.length > 3 ? '*' : b.id, b.type, b.text, ...(b.synopsis ? [`=${b.synopsis}`] : []), ...(b.color ? [`#${b.color}`] : []), ...(b.dual ? ['^'] : [])].join('|'));
const all = () => JSON.stringify([ed.getBlocks(), ed.getTextMarks(), p.notes, p.revisions.marks, [...(p.shots ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1))]);
const undo = () => (ed.undo(), refresh());
const redo = () => (ed.redo(), refresh());

const TWO = (): Block[] => [
  B('s1', 'INT. BYT - DEN', 'scene', { synopsis: 'Petr vaří', color: 'l1' }),
  B('a1', 'Petr vaří a Petr zpívá.'),
  B('s2', 'EXT. LES - NOC', 'scene', { synopsis: 'Les' }),
  B('a2', 'Vítr.'),
  B('s3', 'INT. SKLEP - NOC', 'scene', { synopsis: 'Sklep' }),
  B('a3', 'Tma.'),
];
const MOVED = ['s3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.', 's1|scene|INT. BYT - DEN|=Petr vaří|#l1', 'a1|action|Petr vaří a Petr zpívá.', 's2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.'];

// ---- the reported case: two scenes cut and pasted at the end – everything with them; Zpět / Znovu both ways
for (const [what, toId, to] of [['up to their end', 'a2', 5], ['up to the start of the next scene', 's3', 0]] as const) {
  await load(TWO(), (q) => {
    q.notes = [
      { id: 'n1', blockId: 'a1', start: 12, end: 16, quote: 'Petr' },
      { id: 'n2', blockId: 's1', start: 8, end: 9, quote: 'T' },
    ] as unknown as Project['notes'];
    q.revisions = { active: true, current: 'r2', list: ['r1', 'r2'].map((id) => ({ id, name: id, date: '' })) as unknown as Project['revisions']['list'], marks: { s1: { m: [[5, 8, 'r1']] }, a1: { m: [[0, 4, 'r1']], l: 'r1' } } };
    q.shotOpts = { orphans: 'delete' };
    addShot(q, 's1', undefined, { name: 'K1' });
    addShot(q, 's2', undefined, { name: 'K2' });
  });
  const start = all();
  select('s1', 0, toId, to);
  fire('cut');
  eq(`cut ${what}: only the empty heading stays, with its synopsis; the next scene is itself`, rows(), ['s1|scene||=Petr vaří|#l1', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.']);
  const cut = all();
  eq('… the option deletes the shots of the scene gone', p.shots?.map((s) => s.name), ['K1']);
  p.notes[1].start = p.notes[1].end = 0; // as the notes' panel puts one on an emptied line
  select('a3', 4);
  fire('paste');
  eq('… pasted: moved whole, the empty heading is gone', rows(), MOVED);
  eq('… the shots too', p.shots?.map((s) => `${s.sceneId} ${s.name}`).sort(), ['s1 K1', 's2 K2']);
  eq('… the notes on their words', p.notes.map((n) => [n.blockId, n.start, n.end]), [['a1', 12, 16], ['s1', 8, 9]]);
  eq('… nothing in it is new for the revision', p.revisions.marks, { s1: { m: [[5, 8, 'r1']] }, a1: { m: [[0, 4, 'r1']], l: 'r1' } });
  const done = all();
  undo();
  eq('Zpět: as after the cut', [rows(), p.shots?.map((s) => s.name)], [(JSON.parse(cut) as [Block[]])[0].map((b) => [b.id, b.type, b.text, ...(b.synopsis ? [`=${b.synopsis}`] : []), ...(b.color ? [`#${b.color}`] : [])].join('|')), ['K1']]);
  undo();
  eq('Zpět: exactly as at the start', all(), start);
  redo();
  redo();
  eq('Znovu twice: exactly as after the paste', all(), done);
  undo();
  select('s3', 0);
  fire('paste');
  eq('pasted elsewhere after Zpět: moved again', rows(), [...MOVED.slice(2), ...MOVED.slice(0, 2)]);
  fire('paste');
  eq('a second paste is a copy: new ids, no synopsis', [ed.getBlocks().length, new Set(ed.getBlocks().map((b) => b.id)).size, ed.getBlocks().filter((b) => b.synopsis).length], [10, 10, 3]);
}

// ---- Zpět of a cut without the revision mode gives the older marks back too
{
  const marks = { s1: { m: [[5, 8, 'r1']] }, a1: { m: [[0, 4, 'r1']] }, s2: { m: [], l: 'r1' } };
  await load(TWO(), (q) => {
    q.revisions = { active: false, current: 'r1', list: [{ id: 'r1', name: 'r1', date: '' }] as unknown as Project['revisions']['list'], marks: JSON.parse(JSON.stringify(marks)) as Project['revisions']['marks'] };
  });
  select('s1', 0, 'a2', 5);
  fire('cut');
  undo();
  const kept = () => Object.keys(marks).map((id) => p.revisions.marks[id]);
  eq('the mode off: Zpět of the cut gives the marks back', kept(), Object.values(marks));
  redo();
  select('a3', 4);
  fire('paste');
  eq('… and the paste too', kept(), Object.values(marks));
}

// ---- what is a copy
{
  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('copy');
  select('a3', 4);
  fire('paste');
  eq('copied: new ids without a synopsis', rows().slice(6), ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']);

  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  clip = { 'text/plain': 'EXT. MOST - DEN\n\nDéšť.' }; // another program wrote into the clipboard
  select('a3', 4);
  fire('paste');
  eq('another text in the clipboard: new text, the empty heading stays', [rows()[0], ...rows().slice(-2)], ['s1|scene||=Petr vaří|#l1', '*|scene|EXT. MOST - DEN', '*|action|Déšť.']);

  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  undo();
  select('a3', 4);
  fire('paste');
  eq('the cut taken back, then pasted: a copy', [rows().slice(0, 2), rows().slice(6)], [['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', 'a1|action|Petr vaří a Petr zpívá.'], ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']]);

  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  const other = div();
  other.contentEditable = 'true';
  const ed2 = new ScriptEditor(other, { change: () => {}, caret: () => {} });
  ed2.load([B('x', 'Jiný.')]);
  await settle();
  select('x', 5, 'x', 5, other);
  fire('paste', other);
  eq('into another script: new text', rows(ed2).slice(1), ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']);
  ed.load(TWO());
  await settle();
  ed.replaceBlocks(TWO().slice(4));
  select('a3', 4);
  fire('paste');
  eq('another project opened meanwhile: new text', rows().slice(2), ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']);
  other.remove();
}

// Pasted once; what was moved so and deleted again does not come back by another paste as itself.
{
  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  select('a3', 4);
  fire('paste');
  ed.replaceBlocks(ed.getBlocks().filter((b) => b.id !== 's1' && b.id !== 'a1'));
  refresh();
  select('a3', 4);
  fire('paste');
  eq('pasted, deleted, pasted again: a copy', rows().slice(4), ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']);

  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  undo();
  ed.replaceBlocks(ed.getBlocks().filter((b) => b.id !== 's1' && b.id !== 'a1'));
  refresh();
  select('a3', 4);
  fire('paste');
  eq('the cut taken back, the scene then deleted: the paste is a copy', rows().slice(4), ['*|scene|INT. BYT - DEN', '*|action|Petr vaří a Petr zpívá.']);

  // The same words copied from another place after the cut.
  await load([...TWO(), B('s4', 'EXT. LES - NOC', 'scene'), B('a4', 'Vítr.')]);
  select('s2', 0, 'a2', 5);
  fire('cut');
  select('s4', 0, 'a4', 5);
  fire('copy');
  select('a4', 5);
  fire('paste');
  eq('cut, then the same words copied elsewhere: a copy', [rows()[2], rows().slice(-2)], ['s2|scene||=Les', ['*|scene|EXT. LES - NOC', '*|action|Vítr.']]);

  // The empty heading deleted by hand before the paste: the scene comes back with what it was cut with.
  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  ed.replaceBlocks(ed.getBlocks().filter((b) => b.id !== 's1'), undefined, true);
  refresh();
  select('a3', 4);
  fire('paste');
  eq('the empty heading deleted meanwhile: the scene has its synopsis', rows().slice(4), MOVED.slice(2, 4));
}

// ---- the empty heading written into meanwhile (a collaborator): it stays, the pasted heading is new, the rest is moved
{
  await load(TWO());
  select('s1', 0, 'a2', 5);
  fire('cut');
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 's1' ? { ...b, text: 'EXT. MOST' } : b)), true);
  refresh();
  select('a3', 4);
  fire('paste');
  eq('text in the empty heading stays with it', rows(), ['s1|scene|EXT. MOST|=Petr vaří|#l1', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.', '*|scene|INT. BYT - DEN', ...MOVED.slice(3)]);

  await load(TWO());
  select('s1', 0, 'a2', 5);
  fire('cut');
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 's1' ? { ...b, synopsis: 'Kolegova' } : b)), true);
  refresh();
  select('a3', 4);
  fire('paste');
  eq('a synopsis written there meanwhile goes with the scene', rows()[2], 's1|scene|INT. BYT - DEN|=Kolegova|#l1');

  // An id used elsewhere (the stash) is not given twice; one a collaborator brought back neither.
  await load(TWO());
  select('s1', 0, 'a2', 5);
  fire('cut');
  p.stash = { items: [{ id: 'i1', title: '', at: 1, o: 1 }], paras: [{ id: 's2', s: 'i1', o: 1, type: 'scene', text: 'EXT. LES' }] } as unknown as Project['stash'];
  ed.applyExternal([...ed.getBlocks(), B('a2', 'Vítr.')], true);
  refresh();
  select('a3', 4);
  fire('paste');
  eq('ids taken meanwhile: only the free ones', rows().slice(2), [MOVED[2], MOVED[3], '*|scene|EXT. LES - NOC', '*|action|Vítr.', 'a2|action|Vítr.']);
}

// ---- where it is pasted
{
  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  select('s1', 0);
  fire('paste');
  eq('back into the empty heading: as it was', rows(), TWO().map((b) => [b.id, b.type, b.text, ...(b.synopsis ? [`=${b.synopsis}`] : []), ...(b.color ? [`#${b.color}`] : [])].join('|')));

  const empty = (type: Block['type']) => [...TWO(), B('e', '', type)];
  for (const [type, link, want] of [['action', false, []], ['scene', false, []], ['scene', true, ['e|scene|']]] as const) {
    await load(empty(type));
    if (link) linked.add('e');
    select('s1', 0, 'a2', 5);
    fire('cut');
    select('e', 0);
    fire('paste');
    eq(`into an empty ${type}${link ? ' something points to: it stays under it' : ': in its place'}`, rows(), [...MOVED, ...want]);
  }

  await load(TWO());
  select('s2', 0, 'a2', 5);
  fire('cut');
  select('a1', 9);
  fire('paste');
  eq('into the middle of a paragraph', rows().slice(0, 5), ['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', 'a1|action|Petr vaří', 's2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.', '*|action|a Petr zpívá.']);

  // Over a selection starting in the empty rest: the end of the other paragraph is never lost.
  await load(TWO());
  select('s1', 0, 'a2', 5);
  fire('cut');
  select('s1', 0, 's3', 5);
  fire('paste');
  eq('over a selection from the empty heading into the next one: no text is lost', rows(), ['*|scene|INT. BYT - DEN', ...MOVED.slice(3), 's1|scene|SKLEP - NOC|=Petr vaří|#l1', 'a3|action|Tma.']);
}

// ---- a part of a paragraph
{
  for (const from of [23, 5]) {
    await load(TWO());
    select('a1', from, 's3', 0);
    fire('cut');
    eq(`from ${from} up to the start of the next scene: it stays itself`, rows(), ['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', `a1|action|${'Petr vaří a Petr zpívá.'.slice(0, from)}`, 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.']);
    fire('paste');
    eq('… and pasted right back', rows().filter((r) => !r.startsWith('*')).slice(2), ['s2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.']);
  }
  await load(TWO());
  select('a1', 23, 's2', 0);
  fire('cut');
  eq('only the break between two paragraphs: joined as before', rows()[1], 'a1|action|Petr vaří a Petr zpívá.EXT. LES - NOC');

  await load(TWO());
  select('a1', 5, 'a2', 5);
  fire('cut');
  eq('from the middle: its start stays', rows().slice(0, 3), ['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', 'a1|action|Petr ', 's3|scene|INT. SKLEP - NOC|=Sklep']);
  select('a3', 4);
  fire('paste');
  eq('… the part is new text, the whole ones are moved', rows().slice(4), ['*|action|vaří a Petr zpívá.', 's2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.']);

  await load(TWO());
  select('a1', 23, 'a2', 5);
  fire('cut');
  select('a3', 4);
  fire('paste');
  eq('from the end of the paragraph before: the scene is moved, no empty line', rows(), ['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', 'a1|action|Petr vaří a Petr zpívá.', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.', 's2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.']);
}

// ---- one paragraph alone
{
  await load([...TWO(), B('e', '')]);
  select('s1', 0, 's1', 14);
  fire('cut');
  eq('one heading cut: empty, its synopsis on it', [rows()[0], clip['text/plain']], ['s1|scene||=Petr vaří|#l1', 'INT. BYT - DEN']);
  select('e', 0);
  fire('paste');
  eq('… pasted on a new line: moved', [rows()[0], rows()[5]], ['a1|action|Petr vaří a Petr zpívá.', 's1|scene|INT. BYT - DEN|=Petr vaří|#l1']);
  undo();
  undo();
  eq('… Zpět twice', rows()[0], 's1|scene|INT. BYT - DEN|=Petr vaří|#l1');

  await load(TWO());
  select('a2', 0, 'a2', 5);
  fire('cut');
  select('a3', 4);
  fire('paste');
  eq('… into another text: joined to it as before', rows().slice(3), ['a2|action|', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.Vítr.']);

  await load(TWO());
  select('a1', 0, 's2', 0); // a triple click
  fire('cut');
  eq('a line cut up to the start of the next one: it goes, the next one is itself', rows().slice(0, 2), ['s1|scene|INT. BYT - DEN|=Petr vaří|#l1', 's2|scene|EXT. LES - NOC|=Les']);
}

// ---- formatting, footnotes, a dual dialogue, a picture
{
  const blocks = [
    B('s1', 'INT. BYT', 'scene'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue'), B('c2', 'JANA', 'character', { dual: 1 }), B('d2', 'Nazdar.', 'dialogue'),
    B('i1', 'Mapa', 'image', { img: { src: 'i-1', w: 100, h: 50 } as unknown as Block['img'] }), B('g1', '', 'action'), B('z', 'Konec.'),
  ];
  const marks = flatMarks(new Map([['d1', [{ s: 0, e: 4, k: 'bold' as const }, { s: 4, e: 5, k: 'footnote' as const, n: { id: 'f1', text: 'Pozn.' } }]]]), blocks);
  await load(blocks, (q) => (q.textMarks = marks));
  const start = all();
  select('c1', 0, 'g1', 0);
  fire('cut');
  select('z', 6);
  fire('paste');
  const out = ed.getBlocks();
  eq('all of it moved: types, the pair side by side, the picture, the empty line', [rows(), !!out.find((b) => b.id === 'i1')?.img], [['s1|scene|INT. BYT', 'z|action|Konec.', 'c1|character|PETR', 'd1|dialogue|Ahoj.', 'c2|character|JANA|^', 'd2|dialogue|Nazdar.', 'i1|image|Mapa', 'g1|action|'], true]);
  eq('… the formatting and the footnote with its id', [...groupMarks(ed.getTextMarks())].map(([id, l]) => [id, l.map((m) => m.k), l.find((m) => m.n)?.n?.id]), [['d1', ['bold', 'footnote'], 'f1']]);
  undo();
  undo();
  eq('… Zpět twice: as at the start', all(), start);
}

// ---- a picture as the first and as the last one of what is cut
for (const ids of [['i1', 'a1'], ['a1', 'i2']]) {
  const pic = (id: string) => B(id, 'Mapa', 'image', { img: { src: id, w: 100, h: 50 } as unknown as Block['img'] });
  await load([B('s1', 'INT. BYT', 'scene'), pic('i1'), B('a1', 'Petr.'), pic('i2'), B('z', 'Konec.'), B('e', '')]);
  const start = all();
  const next = ids.includes('i1') ? 'i2' : 'z';
  select(ids[0], 0, next, 0);
  fire('cut');
  select('e', 0);
  fire('paste');
  const out = ed.getBlocks();
  eq(`a picture ${ids[0] === 'i1' ? 'first' : 'last'}: moved with its image`, [out.slice(-2).map((b) => [b.id, b.img?.src]), out.length], [ids.map((id) => [id, id === 'a1' ? undefined : id]), 5]);
  undo();
  undo();
  eq('… Zpět twice', all(), start);
}

// ---- up to the middle of a paragraph; from the middle to the next one
{
  await load(TWO(), (q) => (q.notes = [{ id: 'n', blockId: 'a3', start: 0, end: 3, quote: 'Tma' }] as unknown as Project['notes']));
  const start = all();
  select('s1', 0, 'a2', 2);
  fire('cut');
  eq('from a heading into a paragraph: its end stays in it, the heading is empty', rows(), ['s1|scene||=Petr vaří|#l1', 'a2|action|tr.', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.']);
  select('a3', 4);
  fire('paste');
  eq('… the whole paragraphs are moved, the part is new', rows(), ['a2|action|tr.', 's3|scene|INT. SKLEP - NOC|=Sklep', 'a3|action|Tma.', ...MOVED.slice(2, 5), '*|action|Ví']);
  undo();
  undo();
  eq('… Zpět twice', all(), start);

  // Which of the same words went is known from the selection, not from the texts.
  const same = TWO().map((b) => (b.id === 'a2' ? { ...b, text: 'ha ha ha' } : b));
  await load(same, (q) => {
    q.revisions = { active: false, current: 'r1', list: [{ id: 'r1', name: 'r1', date: '' }] as unknown as Project['revisions']['list'], marks: { a2: { m: [[6, 8, 'r1']] } } };
    q.textMarks = flatMarks(new Map([['a2', [{ s: 6, e: 8, k: 'bold' as const }]]]), same);
  });
  select('s2', 0, 'a2', 6);
  fire('cut');
  eq('the end that stays keeps its formatting and revision marks', [rows()[3], p.revisions.marks.a2, groupMarks(ed.getTextMarks()).get('a2')?.map((m) => [m.s, m.e])], ['a2|action|ha', { m: [[0, 2, 'r1']] }, [[0, 2]]]);

  await load(TWO());
  select('a1', 5, 's2', 0);
  fire('cut');
  eq('from the middle up to the next heading: it stays itself', rows().slice(1, 4), ['a1|action|Petr ', 's2|scene|EXT. LES - NOC|=Les', 'a2|action|Vítr.']);

  await load(TWO());
  select('a1', 0, 's2', 0);
  fire('cut');
  fire('paste');
  eq('a line cut (a triple click) and pasted right back', rows(), TWO().map((b) => [b.id, b.type, b.text, ...(b.synopsis ? [`=${b.synopsis}`] : []), ...(b.color ? [`#${b.color}`] : [])].join('|')));
}

// ---- the left one of two speeches cut: the right one is not put beside another
{
  const S = [B('c0', 'EVA', 'character'), B('d0', 'Hej.', 'dialogue'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue'), B('c2', 'JANA', 'character', { dual: 1 }), B('d2', 'Nazdar.', 'dialogue')];
  await load(S);
  select('c1', 0, 'c2', 0);
  fire('cut');
  eq('the left speech cut', rows().slice(2), ['c2|character|JANA', 'd2|dialogue|Nazdar.']);
  undo();
  eq('… Zpět: side by side again', rows()[4], 'c2|character|JANA|^');
  await load(S.slice(2));
  select('c1', 0, 'c2', 0);
  fire('cut');
  fire('paste');
  eq('… with nothing before it: pasted back they are side by side', rows()[2], 'c2|character|JANA|^');
}

// ---- the right one of two speeches side by side, back in its place; elsewhere alone
{
  const pair = () => [B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue'), B('c2', 'JANA', 'character', { dual: 1 }), B('d2', 'Nazdar.', 'dialogue'), B('z', 'Konec.')];
  await load(pair());
  select('c2', 0, 'z', 0);
  fire('cut');
  eq('the right speech cut', rows(), ['c1|character|PETR', 'd1|dialogue|Ahoj.', 'z|action|Konec.']);
  select('d1', 5);
  fire('paste');
  eq('… back in its place: side by side', rows(), ['c1|character|PETR', 'd1|dialogue|Ahoj.', 'c2|character|JANA|^', 'd2|dialogue|Nazdar.', 'z|action|Konec.']);
  undo();
  select('z', 6);
  fire('paste');
  eq('… elsewhere: alone', rows().slice(3), ['c2|character|JANA', 'd2|dialogue|Nazdar.']);
}

// ---- locked pages: the page whose first paragraph is taken away begins with the next one
{
  const lock = (b: string) => async () => load([...TWO(), B('e', '')], (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b, o: 0, p: 2 }] }));
  const page = () => p.pageLock?.pages[1].b;
  await lock('a1')();
  select('a1', 0, 's2', 0);
  fire('cut');
  eq('a line cut: its page begins with the next one', page(), 's2');
  undo();
  eq('… Zpět', page(), 'a1');
  redo();
  eq('… Znovu', page(), 's2');
  fire('paste');
  eq('… pasted right back: with the line again', [page(), rows().length], ['a1', 7]);
  undo();
  eq('… Zpět of the paste', page(), 's2');
  select('a3', 0);
  fire('paste');
  eq('… pasted elsewhere: with the next one', page(), 's2');
  // Where it began inside the line, too.
  await lock('a1')();
  p.pageLock!.pages[1].o = 5;
  select('a1', 0, 's2', 0);
  fire('cut');
  fire('paste');
  eq('a page that began inside the line', p.pageLock!.pages[1], { b: 'a1', o: 5, p: 2 });
  // Above a paragraph that begins another page: that page stays its own, the line's one with the next paragraph.
  await load(TWO(), (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 0, p: 2 }, { b: 's3', o: 0, p: 3 }] }));
  select('a1', 0, 's2', 0);
  fire('cut');
  select('s3', 0);
  fire('paste');
  eq('… pasted above another page', p.pageLock!.pages.map((x) => x.b), ['s1', 's2', 's3']);
  // Two pages that begin in one paragraph; the pages locked anew after the cut; pasted over the paragraph the page was given to.
  const pages = () => p.pageLock!.pages.slice(1).map((x) => `${x.b} ${x.o}`);
  const cutLine = async (...at: [string, number][]) => {
    await load(TWO(), (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, ...at.map(([b, o], i) => ({ b, o, p: i + 2 }))] }));
    select('a1', 0, 's2', 0);
    fire('cut');
  };
  await cutLine(['a1', 0], ['a1', 5]);
  fire('paste');
  eq('two pages that began in the line: both again', pages(), ['a1 0', 'a1 5']);
  await cutLine(['a1', 0], ['s2', 5]);
  eq('a page inside the next paragraph: the one before begins at its start', pages(), ['s2 0', 's2 5']);
  fire('paste');
  eq('… and back', pages(), ['a1 0', 's2 5']);
  await cutLine(['a1', 0]);
  p.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 's2', o: 4, p: 2 }] };
  fire('paste');
  eq('the pages locked anew after the cut stay', pages(), ['s2 4']);
  await load(TWO(), (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 0, p: 2 }] }));
  select('a1', 0, 'a2', 0);
  fire('cut');
  select('a2', 0, 'a2', 5);
  fire('paste');
  eq('pasted over the paragraph the page begins with', [pages(), rows().map((r) => r.slice(0, 2))], [['a1 0'], ['s1', 'a1', 's2', 's3', 'a3']]);
  undo();
  undo();
  eq('… Zpět twice', [pages(), rows().length], [['a1 0'], 6]);
  // To an empty line above its place: the line goes, the page begins with what was cut.
  await load([B('s1', 'INT. BYT', 'scene'), B('e', ''), B('a1', 'Petr.'), B('s2', 'EXT. LES', 'scene')], (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 0, p: 2 }] }));
  select('a1', 0, 's2', 0);
  fire('cut');
  select('e', 0);
  fire('paste');
  eq('… to an empty line above its place', [page(), rows()], ['a1', ['s1|scene|INT. BYT', 'a1|action|Petr.', 's2|scene|EXT. LES']]);
  // A page that begins with the next scene stays its own.
  await load(TWO(), (q) => (q.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 's3', o: 0, p: 2 }] }));
  select('s2', 0, 's3', 0);
  fire('cut');
  select('s3', 0);
  fire('paste');
  eq('… of the next scene: stays', [page(), rows()[2].slice(0, 2)], ['s3', 's2']);
  for (const [name, to] of [['above the next scene', ['s3', 0]], ['after the paragraph before', ['a1', 23]]] as [string, [string, number]][]) {
    await lock('s2')();
    select('s2', 0, 's3', 0);
    fire('cut');
    select(...to);
    fire('paste');
    eq(`a scene pasted back where it was (${name}): its page begins with it`, [page(), rows()[2].slice(0, 2), rows()[4].slice(0, 2)], ['s2', 's2', 's3']);
    undo();
    undo();
    eq('… Zpět twice', page(), 's2');
  }
  await lock('s2')();
  select('s2', 0, 'a2', 5);
  fire('cut');
  eq('a scene cut: the page begins with its empty heading', page(), 's2');
  select('a3', 4);
  fire('paste');
  eq('… pasted elsewhere: with what is there now', page(), 's3');
  undo();
  eq('… Zpět', page(), 's2');
  await lock('e')();
  select('s2', 0, 'a2', 5);
  fire('cut');
  select('e', 0);
  fire('paste');
  eq('pasted in place of an empty line a page begins with', [page(), rows().length], ['s2', 6]);
}

// ---- shots: one deleted by the user meanwhile does not come back
{
  const set = (q: Project) => {
    q.shotOpts = { orphans: 'delete' };
    addShot(q, 's2', undefined, { name: 'K1' });
    addShot(q, 's2', undefined, { name: 'K2' });
  };
  const names = () => (p.shots ?? []).map((s) => s.name);
  const drop = () => deleteShot(p, p.shots!.find((s) => s.name === 'K2')!.id);
  await load(TWO(), set);
  select('s1', 0, 'a2', 5);
  fire('cut');
  undo();
  drop();
  redo();
  select('a3', 4);
  fire('paste');
  eq('deleted after Zpět of the cut', names(), ['K1']);
  await load(TWO(), set);
  select('s1', 0, 'a2', 5);
  fire('cut');
  select('a3', 4);
  fire('paste');
  drop();
  undo();
  select('s3', 0);
  fire('paste');
  eq('deleted after the paste, then Zpět and pasted elsewhere', names(), ['K1']);
}

// ---- a collaborator's revision marks that came between the cut and the paste stay
{
  await load(TWO(), (q) => {
    q.revisions = { active: false, current: 'r1', list: [{ id: 'r1', name: 'r1', date: '' }] as unknown as Project['revisions']['list'], marks: { a1: { m: [[0, 4, 'r1']] } } };
  });
  select('s1', 0, 'a1', 23);
  fire('cut');
  p.revisions = { ...p.revisions, marks: { ...p.revisions.marks, a1: { m: [[0, 9, 'r1']] } } };
  select('a3', 4);
  fire('paste');
  eq('a collaborator marked more of it meanwhile', p.revisions.marks.a1, { m: [[0, 9, 'r1']] });
}

// ---- citations and breakdown marks on repeated words
{
  await load(TWO(), (q) => {
    q.research = { notes: [], refs: [], cites: [{ id: 'k', blockId: 'a1', start: 12, end: 16, quote: 'Petr', ref: 'r' }], style: 'iso690' } as unknown as Project['research'];
    q.bible.marks = [{ id: 'm', blockId: 'a1', start: 12, end: 16, quote: 'Petr', entityId: 'x' }];
  });
  select('s1', 0, 'a1', 23);
  fire('cut');
  p.research!.cites = [{ ...p.research!.cites[0], start: 0, end: 0 }];
  p.bible.marks = [{ ...p.bible.marks![0], start: 0, end: 0 }];
  select('a3', 4);
  fire('paste');
  eq('citations and breakdown marks at their places', [p.research!.cites[0].start, p.bible.marks![0].start], [12, 12]);
}

// ---- „Jen piš dál“: what was locked stays locked, what is pasted is writable
{
  const lockFrom = () => (ed as unknown as { lockFrom: string }).lockFrom;
  await load(TWO());
  select('s1', 0);
  ed.setWriteLock(true);
  select('s1', 0, 'a1', 23);
  fire('cut');
  select('a3', 4);
  fire('paste');
  eq('cut and pasted below: moved, what is pasted is writable', [rows(), lockFrom()], [[...MOVED.slice(4), ...MOVED.slice(0, 4)], 'a3']);
  ed.setWriteLock(false);

  // The first writable line cut, then Zpět: it is writable again.
  await load(TWO());
  select('a1', 0);
  ed.setWriteLock(true);
  select('a1', 0, 's2', 0);
  later(() => fire('cut'));
  eq('the first writable line cut: the next one is the first', lockFrom(), 's2');
  later(undo);
  eq('… Zpět: it is writable again', lockFrom(), 'a1');
  ed.setWriteLock(false);

  await load(TWO());
  select('a1', 0);
  ed.setWriteLock(true);
  select('a1', 0, 'a2', 2);
  later(() => fire('cut'));
  eq('cut into the middle of another one: what is left of it is the first', [lockFrom(), rows()[1]], ['a2', 'a2|action|tr.']);
  later(undo);
  eq('… Zpět', [lockFrom(), rows()], ['a1', [...MOVED.slice(2), ...MOVED.slice(0, 2)]]);
  ed.setWriteLock(false);

  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  select('a3', 4);
  ed.setWriteLock(true);
  fire('paste');
  eq('locked after the cut: moved as well, the empty heading above goes', [rows(), lockFrom()], [[...MOVED.slice(4), ...MOVED.slice(0, 4)], 'a3']);
  ed.setWriteLock(false);

  // Pasted at the very start of the writable part: what is pasted is writable, what is above stays locked.
  await load(TWO());
  select('s1', 0, 'a1', 23);
  fire('cut');
  select('s3', 0);
  ed.setWriteLock(true);
  fire('paste');
  eq('… at the start of the writable part', [rows().slice(0, 4), lockFrom()], [[...MOVED.slice(4), ...MOVED.slice(2, 4)], 's1']);
  undo();
  eq('… Zpět: what was locked is locked again', lockFrom(), 's3');
  ed.setWriteLock(false);
}

// ---- a shared project: the collaborator sees the paragraphs go and come back, both the same
{
  await load(TWO());
  const [mine, theirs] = [new SyncEngine(), new SyncEngine()];
  mine.seed(p);
  const send = () => (mine.pushBlocks(p.blocks), mine.pushData(p), Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc), REMOTE_ORIGIN), theirs.read(newProject([])).blocks.map((b) => [b.id, b.type, b.text, b.synopsis ?? ''].join('|')));
  const own = () => ed.getBlocks().map((b) => [b.id, b.type, b.text, b.synopsis ?? ''].join('|'));
  eq('shared: the same at the start', send(), own());
  select('s1', 0, 'a2', 5);
  fire('cut');
  eq('… after the cut', send(), own());
  select('a3', 4);
  fire('paste');
  eq('… after the paste', [send(), rows()], [own(), MOVED]);
  undo();
  eq('… after Zpět', send(), own());
  redo();
  eq('… after Znovu', send(), own());
}

// ---- what points to a paragraph
{
  const q = newProject(TWO());
  eq('nothing points to it', pointedTo(q, 's1'), false);
  q.sceneLock = { locked: true, numbers: { s1: '1' } };
  eq('a locked number', pointedTo(q, 's1'), true);
  addShot(q, 's2');
  eq('a shot', [pointedTo(q, 's2'), pointedTo(q, 's3')], [true, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
