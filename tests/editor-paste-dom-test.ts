// Pasting into the script (#305): the element pasted into stays itself – its id, which shots, Beat Board
// cards, ScriptNotes, citations, revision marks and the scene lock point to. Only the pasted text gets new
// elements (and the rest of an element split in the middle, like Enter). At the start, in the middle and at
// the end of every element type; into an empty element; over a selection.
import { settle } from './dom-setup';
import type { Block, ElementType } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { ELEMENT_ORDER, newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { addShot, shotGroups } = await import('../src/shots');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: ElementType = 'action'): Block => ({ id, type, text });
const rows = (bs: Block[]) => bs.map((b) => `${b.id}|${b.type}|${b.text}`);

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });

const elOf = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
/** A caret (or a selection) by text offsets inside elements. */
function point(id: string, offset: number): [Node, number] {
  const el = elOf(id);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  let rest = offset;
  while ((n = walker.nextNode())) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el, 0];
}
function select(id: string, from: number, toId = id, to = from) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
}
function paste(text: string) {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
  root.dispatchEvent(ev);
}

/** The pasted text: a whole scene as the editor's own copy / cut puts it on the clipboard (Fountain). */
const CLIP = 'EXT. LES - NOC\n\nVítr ve stromech.';
const SAMPLE: Record<ElementType, string> = {
  scene: 'INT. KAVÁRNA U MOSTU - DEN',
  action: 'Petr sedí u okna.',
  character: 'PETR',
  parenthetical: '(tiše)',
  dialogue: 'Ahoj, Jano.',
  transition: 'STŘIH NA:',
  shot: 'DETAIL RUKY',
  general: 'Titulek na začátku.',
  act: 'AKT 2',
  note: 'Ověřit rok výstavby.',
  // Pasting into an image paragraph's caption is its own case (scriptimages-dom-test).
  image: 'Mapa okolí',
};

// ---- every element type: at the start, in the middle, at the end – the element keeps its id
for (const type of ELEMENT_ORDER) {
  const text = SAMPLE[type];
  for (const [where, at] of [['start', 0], ['middle', Math.floor(text.length / 2)], ['end', text.length]] as const) {
    const start = [B('s0', 'INT. BYT - DEN', 'scene'), B('t', text, type), B('z', 'Konec.')];
    ed.load(start);
    await settle();
    select('t', at);
    paste(CLIP);
    const out = ed.getBlocks();
    const kept = out.find((b) => b.id === 't');
    const fresh = out.filter((b) => !['s0', 't', 'z'].includes(b.id));
    const expectKept = at === 0 ? text : text.slice(0, at);
    // The rest of a split element: its leading spaces dropped, like Enter.
    const rest = text.slice(at).replace(/^ +/, '');
    eq(`${type} / ${where}: the element keeps its id, type and its text`, [kept?.type, kept?.text], [type, expectKept]);
    eq(`${type} / ${where}: the neighbours keep theirs`, [out[0].id, out[out.length - 1].id], ['s0', 'z']);
    // New ids: the pasted scene and its action (+ the rest of a split element, like Enter).
    eq(`${type} / ${where}: new ids only for the pasted text${where === 'middle' ? ' and the split rest' : ''}`, fresh.map((b) => b.text), where === 'middle' ? ['EXT. LES - NOC', 'Vítr ve stromech.', rest] : ['EXT. LES - NOC', 'Vítr ve stromech.']);
    const order = out.map((b) => (b.id === 't' ? 'T' : b.id === 's0' || b.id === 'z' ? b.id : b.text));
    eq(`${type} / ${where}: the order`, order, at === 0 ? ['s0', 'EXT. LES - NOC', 'Vítr ve stromech.', 'T', 'z'] : where === 'middle' ? ['s0', 'T', 'EXT. LES - NOC', 'Vítr ve stromech.', rest, 'z'] : ['s0', 'T', 'EXT. LES - NOC', 'Vítr ve stromech.', 'z']);
    ed.undo();
    eq(`${type} / ${where}: Zpět gives the script back`, rows(ed.getBlocks()), rows(start));
  }
}

// ---- the reported case (#305): a cut scene pasted at the start of another scene's heading – every binding stays
{
  const p = newProject([
    B('s1', 'INT. KUCHYNĚ - DEN', 'scene'),
    B('a1', 'Ráno.'),
    B('s2', 'INT. KAVÁRNA U MOSTU - DEN', 'scene'),
    B('a2', 'Petr sedí u okna.'),
    B('s3', 'EXT. LES - NOC', 'scene'),
    B('a3', 'Vítr.'),
  ]);
  addShot(p, 's2', undefined, { name: 'K1' });
  p.sceneLock = { locked: true, numbers: { s1: '1', s2: '2', s3: '3' } };
  ed.load(p.blocks);
  await settle();
  // Cut scene 3 (Ctrl+X puts Fountain on the clipboard), then paste it at the start of the KAVÁRNA heading.
  const before = getScenes(ed.getBlocks(), p.sceneLock).find((s) => s.id === 's2');
  select('s2', 0);
  paste('EXT. LES - NOC\n\nVítr.');
  const out = ed.getBlocks();
  const scenes = getScenes(out, p.sceneLock);
  const kav = scenes.find((s) => s.id === 's2');
  eq('#305 the KAVÁRNA heading keeps its id and text', kav?.heading, before?.heading);
  eq('#305 its locked number stays', kav?.label, '2');
  eq('#305 its shot K1 stays with it (not without a scene)', shotGroups(p.shots ?? [], scenes).find((g) => g.scene?.id === 's2')?.shots.map((s) => s.name), ['K1']);
  // ScriptNotes, citations and revision marks point to element ids; Beat Board cards, the schedule and the
  // Bible's links to scene ids – all of them still find the element (with its text).
  for (const id of ['s1', 'a1', 's2', 'a2']) {
    eq(`#305 element ${id} found again with its text`, out.find((b) => b.id === id)?.text, p.blocks.find((b) => b.id === id)?.text);
  }
}

// ---- into an empty element of the same type: the first pasted element is it (its id stays)
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('e', '', 'scene'), B('z', 'Konec.')]);
  await settle();
  select('e', 0);
  paste(CLIP);
  const out = ed.getBlocks();
  eq('empty scene: the pasted scene keeps its id', rows(out).slice(0, 2), ['s0|scene|INT. BYT - DEN', 'e|scene|EXT. LES - NOC']);
  eq('empty scene: the rest new', [out.map((b) => b.text), ['s0', 'e', 'z'].includes(out[2].id)], [['INT. BYT - DEN', 'EXT. LES - NOC', 'Vítr ve stromech.', 'Konec.'], false]);
  ed.undo();
  eq('empty scene: Zpět gives the empty scene back', rows(ed.getBlocks()), ['s0|scene|INT. BYT - DEN', 'e|scene|', 'z|action|Konec.']);
}
// … of another type: the paste replaces it (as before – no empty line left)
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('e', ''), B('z', 'Konec.')]);
  await settle();
  select('e', 0);
  paste(CLIP);
  eq('empty action, pasted scene: no empty line left', ed.getBlocks().map((b) => b.text), ['INT. BYT - DEN', 'EXT. LES - NOC', 'Vítr ve stromech.', 'Konec.']);
}

// ---- over a selection of the element's whole text: the element stays (the paste fills it)
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('s2', 'INT. KAVÁRNA - DEN', 'scene'), B('z', 'Konec.')]);
  await settle();
  select('s2', 0, 's2', 'INT. KAVÁRNA - DEN'.length);
  paste(CLIP);
  // The pasted scene is other content: the heading's bindings (shots, number, cards) must not move to it (G4).
  eq('a whole selected heading replaced by a pasted scene: its id not given to the pasted scene', [ed.getBlocks().some((b) => b.id === 's2'), ed.getBlocks().map((b) => b.text)], [false, ['INT. BYT - DEN', 'EXT. LES - NOC', 'Vítr ve stromech.', 'Konec.']]);
  ed.undo();
  eq('…Zpět gives the heading back with its id', rows(ed.getBlocks()), ['s0|scene|INT. BYT - DEN', 's2|scene|INT. KAVÁRNA - DEN', 'z|action|Konec.']);
}
// ---- a selection over two elements from the start of one: the first keeps its id with the rest of the second
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('a', 'Petr sedí.'), B('b', 'Jana stojí.'), B('z', 'Konec.')]);
  await settle();
  select('a', 0, 'b', 5);
  paste(CLIP);
  const out = ed.getBlocks();
  eq('a selection over two elements: the rest stays in the first one (its id) under the paste', [out.find((x) => x.id === 'a')?.text, out.map((x) => x.text)], ['stojí.', ['INT. BYT - DEN', 'EXT. LES - NOC', 'Vítr ve stromech.', 'stojí.', 'Konec.']]);
}
// ---- spaces before the caret at the start of the text: the element still stays itself
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('a', '  Petr sedí.'), B('z', 'Konec.')]);
  await settle();
  select('a', 2);
  paste(CLIP);
  const out = ed.getBlocks();
  eq('spaces before the caret: the element keeps its id under the paste', [out.find((x) => x.id === 'a')?.text, out.map((x) => x.id).indexOf('a')], ['Petr sedí.', 3]);
}
// ---- over a selection from the start of the text: the rest of the element stays itself
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('a', 'Petr sedí u okna.'), B('z', 'Konec.')]);
  await settle();
  select('a', 0, 'a', 5);
  paste(CLIP);
  eq('a selection at the start replaced: the element keeps its id and the rest', [ed.getBlocks().find((b) => b.id === 'a')?.text, ed.getBlocks().map((b) => b.id).indexOf('a')], ['sedí u okna.', 3]);
}

// ---- one line: typed into the element (its id stays, as always)
{
  ed.load([B('s0', 'INT. BYT - DEN', 'scene'), B('a', 'Petr sedí.')]);
  await settle();
  select('a', 0);
  paste('Ráno ');
  eq('one line pasted at the start: the same element', rows(ed.getBlocks()), ['s0|scene|INT. BYT - DEN', 'a|action|Ráno Petr sedí.']);
}

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
