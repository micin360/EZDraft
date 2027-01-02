// Marks stay on their words while the text around them is edited (#805): a ScriptNote, a citation and a mark of the
// breakdown on one of the same words of a paragraph, text written and deleted before them (by letters and at once), Zpět
// and Znovu, a file saved and opened again, a collaborator writing into the paragraph, both at once. The real ScriptEditor
// with the wiring of main.ts, and shared documents of two devices.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { Block, Project } from '../src/types';
import { rndFrom } from './rnd';
import { cpuMs } from './cputime';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  o.value = value ?? text;
  return o;
};
const { ScriptEditor } = await import('../src/editor');
const { ScriptNotes } = await import('../src/scriptnotes');
const { carry, moveMarks } = await import('../src/anchormove');
const { MarkFollower } = await import('../src/markfollow');
const { newProject, normalizeProject } = await import('../src/types');
const { addCite, addRef, applyResearchStep, diffResearch, researchEntries } = await import('../src/research');
const { addMark } = await import('../src/breakdowntags');
const { decideOpened, decideOwnerOf, placelessPrint, workPrint } = await import('../src/cloud/ownersync');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
type Move = import('../src/anchormove').TextMove;
type Scripts = import('../src/anchormove').Scripts;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const div = () => document.body.appendChild(document.createElement('div'));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** One device: the editor with its marks, wired as main.ts. */
class Device {
  p: Project = newProject([]);
  root = div();
  /** Edits after which places wait to be written. */
  moved = 0;
  now = 0;
  places = new MarkFollower({ project: () => this.p, text: (id) => this.ed.getBlock(id)?.text, caret: (id) => this.caret(id), history: () => ({ at: this.ed.historyAt, from: this.ed.historyFrom }), senders: () => this.from }, () => this.now);
  ed: InstanceType<typeof ScriptEditor>;
  notes: InstanceType<typeof ScriptNotes>;
  /** The shared document (`share`). */
  engine: InstanceType<typeof SyncEngine> | null = null;
  records = 0;
  updates = 0;
  /** Its connection, and whose changes it has just got. */
  id = '';
  from: ReadonlySet<string> = new Set();
  constructor() {
    this.root.contentEditable = 'true';
    this.ed = new ScriptEditor(this.root, {
      beforeStep: () => this.places.step(),
      change: () => {
        if (this.places.edited(this.ed.replaying)) this.moved++;
        this.engine?.pushBlocks(this.ed.getBlocks());
      },
      caret: () => {},
      textMoved: (move: Move) => {
        let done = moveMarks(this.p, move);
        const placed = (on?: Scripts, texts = move.now) => {
          const next = on && new Map(on.next.map((b) => [b.id, b.text]));
          this.places.moved(done.placed, (id) => (next ?? texts).get(id));
        };
        placed();
        return {
          undo: (on) => (done.back(this.p, on), placed(on, move.was)),
          redo: (on) => ((done = moveMarks(this.p, move, on)), placed(on)),
        };
      },
    });
    this.notes = new ScriptNotes({ editor: this.ed, paperWrap: div(), panel: div(), project: () => this.p, change() {}, showPanel() {}, count() {} });
  }
  caret(id: string) {
    const at = this.ed.selectionInfo();
    return at?.blockId === id && at.start === at.end ? at.start : undefined;
  }
  refresh() {
    this.places.look();
    this.p.blocks = this.ed.getBlocks();
    this.notes.refresh();
  }
  async load(p: Project) {
    this.p = p;
    this.ed.load(p.blocks);
    await settle();
    this.refresh();
  }
  text(id = 'a') {
    return this.ed.getBlock(id)?.text ?? '';
  }
  /** All three kinds of marks at `start`. */
  mark(start: number, quote: string, blockId = 'a') {
    const at = { blockId, start, end: start + quote.length, quote };
    const n = this.p.notes.length;
    this.p.notes.push({ id: `n${n}`, ...at, tag: 'tfix', text: `Poznámka ${n}`, author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
    const ref = this.p.research?.refs[0] ?? addRef(this.p, { title: 'Kronika', authors: [], type: 'book' })!;
    addCite(this.p, at, ref.id);
    if (!this.p.bible.entities.length) this.p.bible.entities.push({ id: 'e1', kind: 'prop', name: 'Nůž', aliases: [], category: '', description: '', images: [] } as unknown as Project['bible']['entities'][number]);
    addMark(this.p.bible, at, 'e1');
  }
  /** Where the marks are: one number when all three agree and each is exactly on its words. */
  where(i = 0): unknown {
    const shown = [this.p.notes[i], this.p.research!.cites[i], this.p.bible.marks![i]].map((m) => (this.text(m.blockId).slice(m.start, m.end) === m.quote ? m.start : `${m.start}–${m.end}?`));
    return new Set(shown).size === 1 ? shown[0] : shown;
  }
  select(id: string, from: number, to = from) {
    const point = (offset: number): [Node, number] => {
      const el = this.ed.blockEl(id)!;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const n = w.nextNode();
      return n ? [n, offset] : [el, 0];
    };
    this.root.focus();
    const r = document.createRange();
    r.setStart(...point(from));
    r.setEnd(...point(to));
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  }
  /** Text of a paragraph replaced as the browser does it: `from`–`to` by `text`, the caret after it. */
  put(from: number, to: number, text: string, id = 'a') {
    this.select(id, from, to);
    const inputType = text ? 'insertText' : 'deleteContentBackward';
    const ev = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data: text || null });
    this.root.dispatchEvent(ev);
    if (ev.defaultPrevented) return;
    const el = this.ed.blockEl(id)!;
    const t = el.textContent ?? '';
    const n = el.firstChild;
    if (n?.nodeType === Node.TEXT_NODE && el.childNodes.length === 1) n.nodeValue = t.slice(0, from) + text + t.slice(to);
    else el.textContent = t.slice(0, from) + text + t.slice(to);
    this.select(id, from + text.length);
    this.root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data: text || null }));
  }
  type(at: number, text: string, id = 'a') {
    for (const [i, c] of [...text].entries()) this.put(at + i, at + i, c, id);
  }
  erase(end: number, n: number, id = 'a') {
    for (let i = 0; i < n; i++) this.put(end - i - 1, end - i, '', id);
  }
  /** What is written next is a step of its own. */
  pause() {
    (this.ed as unknown as { endBurst(): void }).endBurst();
  }
  undo() {
    this.ed.undo();
    this.refresh();
  }
  redo() {
    this.ed.redo();
    this.refresh();
  }

  // ---- the shared document
  share(id: number, from?: Device) {
    const e = (this.engine = new SyncEngine());
    e.doc.clientID = id;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    if (from) Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(from.engine!.doc), REMOTE_ORIGIN);
    else e.seed(this.p);
    e.doc.on('update', (_u: Uint8Array, origin: unknown) => void (origin !== REMOTE_ORIGIN && this.updates++));
    for (const col of ['notes', 'rcite', 'bmark']) e.doc.getMap(col).observe((ev, tr) => void (tr.origin !== REMOTE_ORIGIN && (this.records += ev.keysChanged.size)));
  }
  /** What the app sends 150 ms after an edit; `places` = after a pause, the places too. */
  push(places: boolean | 'all' = false) {
    this.engine!.pushBlocks(this.ed.getBlocks());
    const all = !places || this.places.release(places === 'all');
    this.engine!.pushData(this.p, undefined, (k) => this.places.hold(k));
    if (places) this.places.sent();
    return all;
  }
  /** Takes in what `o` has sent (controller.ts `remote`, main.ts `applyRemoteProject`; `live` false = opened just now). True = places to be written again. */
  receive(o: Device, live = true) {
    if (live) this.push();
    this.from = new Set([o.id]);
    Y.applyUpdate(this.engine!.doc, Y.encodeStateAsUpdate(o.engine!.doc, Y.encodeStateVector(this.engine!.doc)), REMOTE_ORIGIN);
    const p = this.engine!.read(this.p);
    this.places.look();
    this.ed.applyExternal(p.blocks, true, p.textMarks ?? []);
    this.p.notes = p.notes;
    this.p.research = p.research;
    this.p.bible = p.bible;
    const again = this.places.remote((k, b) => this.engine!.placeRecord(k, b), live);
    this.refresh();
    return again;
  }
}
/** Both devices exchange everything; the pauses pass. */
const exchange = (x: Device, y: Device) => {
  for (let i = 0; i < 4; i++) {
    for (const d of [x, y]) {
      d.now += 6_000;
      d.push(true);
    }
    x.receive(y);
    y.receive(x);
  }
};

/** Where the jump to a note goes: what is shown, not what the project has. */
const shown = (x: Device, i = 0) => {
  x.notes.reveal(x.p.notes[i].id);
  return x.ed.selectionInfo()?.start;
};
const LINE = 'slovo jedna, slovo dva, slovo tri.';
const MID = 13;
const project = (...blocks: Block[]) => newProject(blocks.length ? blocks : [B('a', LINE), B('z', 'Konec.')]);
const d = new Device();
const fresh = async (text = LINE, at = MID, quote = 'slovo') => {
  await d.load(project(B('a', text), B('z', 'Konec.')));
  d.mark(at, quote);
  d.refresh();
};
const FILL = 'Dlouhá věta o tom, co se stalo dřív, než přišla Jana do sálu.';

// ---- written and deleted before the marks
{
  const wrong: string[] = [];
  const check = (what: string, want: number) => {
    const at = d.where();
    if (at !== want) wrong.push(`${what}: ${JSON.stringify(at)} ≠ ${want}`);
  };
  for (const how of ['by letters', 'at once'] as const) {
    for (let n = 1; n <= 60; n++) {
      const text = FILL.slice(0, n);
      await fresh();
      if (how === 'by letters') d.type(0, text);
      else d.put(0, 0, text);
      check(`${how} +${n}, before the refresh`, MID === d.p.notes[0].start ? -1 : MID + n);
      d.refresh();
      check(`${how} +${n}`, MID + n);
      const saved = normalizeProject(clone({ ...d.p, blocks: d.ed.getBlocks() }));
      d.undo();
      check(`${how} +${n} Zpět`, MID);
      d.redo();
      check(`${how} +${n} Znovu`, MID + n);
      d.undo();
      d.redo();
      check(`${how} +${n} Zpět, Znovu again`, MID + n);
      await d.load(saved);
      check(`${how} +${n} opened again`, MID + n);
      // The same number of characters deleted before them.
      await fresh(FILL.slice(0, n) + LINE, MID + n);
      if (how === 'by letters') d.erase(n, n);
      else d.put(0, n, '');
      d.refresh();
      check(`${how} -${n}`, MID);
      d.undo();
      check(`${how} -${n} Zpět`, MID + n);
      d.redo();
      check(`${how} -${n} Znovu`, MID);
    }
  }
  eq('1 to 60 characters written and deleted before the marks: on the middle word, also after Zpět, Znovu and opened again', wrong.slice(0, 5), []);
}

// ---- the same words written beside the marked ones
await fresh();
d.type(MID, 'slovo ');
d.refresh();
eq('the same word typed right before the marked one: the marks go on', [d.text(), d.where()], ['slovo jedna, slovo slovo dva, slovo tri.', MID + 6]);
d.undo();
eq('… Zpět', d.where(), MID);
d.redo();
eq('… Znovu', d.where(), MID + 6);
await fresh();
d.put(MID, MID, 'slovo ');
eq('… pasted there', d.where(), MID + 6);
await fresh();
d.put(MID + 5, MID + 5, ' slovo');
eq('… pasted right after it: they stay', [d.text(), d.where()], ['slovo jedna, slovo slovo dva, slovo tri.', MID]);
await fresh('Jana slovo slovo dva', 11);
d.put(5, 11, '');
d.refresh();
eq('the same word before the marked one deleted', [d.text(), d.where()], ['Jana slovo dva', 5]);
d.select('a', 0);
d.undo();
eq('… Zpět: on the second one again', d.where(), 11);

// ---- after the marks, in their words, in another paragraph
await fresh();
d.moved = 0;
d.type(LINE.length, ' A dál.');
d.type(0, 'Text. ', 'z');
eq('written after the marks and in another paragraph: nothing moves', [d.where(), d.moved], [MID, 0]);
await fresh();
d.type(MID + 2, 'xy');
eq('written into the marked word: the marks hold their words', [d.p.notes[0].quote, d.p.research!.cites[0].start], ['slovo', MID]);
d.refresh();
eq('… the note is shown at the nearest same word, its place stays (#849)', [shown(d), d.p.notes[0].start], [0, MID]);
d.erase(MID + 4, 2);
d.refresh();
eq('… and deleted again: on the word they were on', d.where(), MID);
await fresh();
d.type(MID + 2, 'xy');
d.refresh();
d.undo();
eq('… or Zpět', d.where(), MID);
await fresh();
d.put(MID, MID + 5, '');
d.refresh();
d.pause();
d.type(0, 'Tma. ');
d.refresh();
d.undo();
d.undo();
eq('the marked word deleted, text written before it, Zpět twice', [d.text(), d.where()], [LINE, MID]);
await fresh('Jana a Jana', 7, 'Jana');
d.put(0, 11, '');
d.refresh();
d.undo();
eq('the whole paragraph deleted and Zpět', d.where(), 7);

// ---- one step in two places, replacements
await fresh();
d.put(LINE.length, LINE.length, ' Konec.');
d.put(0, 0, 'Tma. ');
d.refresh();
d.undo();
eq('one step before and after the marks, Zpět', [d.text(), d.where()], [LINE, MID]);
d.redo();
eq('… Znovu', d.where(), MID + 5);
await fresh('Jana jde. slovo a slovo a Jana.', 18);
d.ed.replaceSpans([{ blockId: 'a', field: 'text', start: 0, end: 4, expect: 'Jana', text: 'Magdaléna' }, { blockId: 'a', field: 'text', start: 26, end: 30, expect: 'Jana', text: 'Magdaléna' }] as unknown as Parameters<typeof d.ed.replaceSpans>[0]);
d.refresh();
eq('Nahradit vše around the marks', [d.text(), d.where()], ['Magdaléna jde. slovo a slovo a Magdaléna.', 23]);
d.undo();
eq('… Zpět', d.where(), 18);
await fresh('Jna a slovo a slovo', 14);
d.ed.replaceText('a', 0, 3, 'Jna', 'Jana');
eq('a spelling fix before the marks', d.where(), 15);
await fresh('Jna a slovo a slovo a dm', 14);
d.ed.replaceBlocks([B('a', 'Jana a slovo a slovo a dům'), B('z', 'Konec.')]);
eq('a panel changing two places at once', d.where(), 15);

// ---- together with a move to another paragraph (#790)
await fresh();
d.type(0, 'Text před. ');
d.select('a', 11 + MID);
d.root.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' }));
const id2 = d.ed.getBlocks()[1].id;
d.type(0, 'slovo ', id2);
d.refresh();
eq('written before the marks, Enter, written again: on their word', [d.p.notes[0].blockId, d.where()], [id2, 6]);
d.undo();
d.undo();
eq('… Zpět of both', [d.text(), d.p.notes[0].blockId, d.where()], ['Text před. ' + LINE, 'a', 11 + MID]);
d.undo();
eq('… and of the first', [d.text(), d.where()], [LINE, MID]);
for (let i = 0; i < 3; i++) d.redo();
eq('… Znovu of all', [d.p.notes[0].blockId, d.where()], [id2, 6]);

// ---- a citation deleted, text written before its place, brought back by the history of Rešerše
await fresh();
{
  const was = researchEntries(d.p);
  const kept = d.p.research!.cites;
  d.p.research!.cites = [];
  const step = diffResearch(was, researchEntries(d.p))!;
  d.type(0, FILL.slice(0, 13));
  d.refresh();
  eq('a deleted citation comes back on its word', [applyResearchStep(d.p, step, 'undo'), d.p.research!.cites[0]?.start, kept[0].start], [true, MID + 13, MID]);
}

{
  // The words are brought back, more is written, then the same step once more.
  await fresh();
  const was = researchEntries(d.p);
  d.p.research!.cites = [];
  const step = diffResearch(was, researchEntries(d.p))!;
  applyResearchStep(d.p, step, 'undo');
  d.refresh();
  d.type(0, FILL.slice(0, 13));
  d.refresh();
  applyResearchStep(d.p, step, 'redo');
  applyResearchStep(d.p, step, 'undo');
  eq('… also when it was written before it between two such steps', d.p.research!.cites[0]?.start, MID + 13);
  d.refresh();
  const later = researchEntries(d.p);
  d.p.research!.cites = [];
  const second = diffResearch(later, researchEntries(d.p))!;
  d.type(0, 'Tma. ');
  d.refresh();
  d.undo();
  applyResearchStep(d.p, second, 'undo');
  d.refresh();
  d.type(0, 'Ticho před bouří. ');
  d.refresh();
  const third = researchEntries(d.p);
  const at = d.p.research!.cites[0].start;
  d.p.research!.cites = [];
  applyResearchStep(d.p, diffResearch(third, researchEntries(d.p))!, 'undo');
  eq('… never where it was once', d.p.research!.cites[0].start, at);
}

// ---- another version of the project put in with its places: a branch's merge
{
  const T = 'slovo jedna, slovo dva, slovo tři, slovo čtyři.';
  await fresh(T, 13);
  d.pause();
  const merge = (text: string, start: number) => {
    const p = clone({ ...d.p, blocks: d.ed.getBlocks() });
    p.blocks[0].text = text;
    for (const m of [...p.notes, ...p.research!.cites, ...p.bible.marks!]) Object.assign(m, { start, end: start + m.quote.length });
    Object.assign(d.p, { notes: p.notes, research: p.research, bible: p.bible });
    d.places.arrived(p.blocks);
    d.ed.replaceBlocks(p.blocks, undefined, true);
    d.refresh();
  };
  merge(`Tma a zima ${T}`, 24);
  eq('a branch merged: the place it came with', d.where(), 24);
  d.undo();
  eq('… Zpět', [d.text(), d.where()], [T, 13]);
  d.redo();
  eq('… Znovu', d.where(), 24);
  d.type(0, 'Ano. ');
  d.refresh();
  eq('… written before it then', d.where(), 29);
  // The branch's change of the text refused, its marks taken: they stay on their words.
  const T2 = d.text();
  merge(T2, T2.indexOf('slovo čtyři'));
  eq('the text of the branch refused: the place stays', d.where(), 29);
  // A choice in Konflikty changes the text only.
  merge(`Ne. ${d.text()}`, 29);
  eq('only the text of the other version: the place goes with it', d.where(), 33);
  // The branch wrote the same word right before the marked one: Zpět knows where it was.
  await fresh('jedna slovo dva', 6);
  d.pause();
  merge('jedna slovo slovo dva', 12);
  const merged = d.where();
  d.undo();
  eq('the same word written in the branch right before it, Zpět', [merged, d.text(), d.where()], [12, 'jedna slovo dva', 6]);
  await fresh('jedna slovo slovo dva', 12);
  d.pause();
  merge('jedna slovo dva', 6);
  const joined = d.where();
  d.undo();
  eq('… deleted there, Zpět', [joined, d.text(), d.where()], [6, 'jedna slovo slovo dva', 12]);
}

// ---- the same text twice in the history, the words at another place
await fresh('Jana slovo slovo dva', 11);
d.put(5, 11, '');
d.pause();
d.put(10, 10, ' slovo');
d.refresh();
eq('a word cut and written behind the marked one: the same text, another place', [d.text(), d.where()], ['Jana slovo slovo dva', 5]);
d.undo();
d.undo();
eq('… Zpět twice: where they were', [d.text(), d.where()], ['Jana slovo slovo dva', 11]);
d.redo();
d.redo();
eq('… Znovu twice', d.where(), 5);

// ---- at the start and the end of a paragraph, over each other, joined paragraphs
await fresh('slovo a slovo', 0);
d.mark(8, 'slovo');
d.mark(6, 'a slovo');
d.refresh();
d.type(0, FILL.slice(0, 8));
d.type(8 + 13, ' slovo');
d.refresh();
eq('marks at the start, at the end and over each other', [d.where(0), d.where(1), d.where(2)], [8, 16, 14]);
await d.load(project(B('a', 'Petr vaří. '), B('b', 'slovo a slovo')));
d.mark(8, 'slovo', 'b');
d.refresh();
d.select('b', 0);
d.root.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }));
d.type(0, 'Tma. ');
d.refresh();
eq('a paragraph joined to the one before, then written before the marks', [d.text(), d.where()], ['Tma. Petr vaří. slovo a slovo', 24]);
d.undo();
d.undo();
eq('… Zpět of both', [d.text('b'), d.p.notes[0].blockId, d.where()], ['slovo a slovo', 'b', 8]);
await d.load(project(B('a', ''), B('z', 'Konec.')));
d.p.notes.push({ id: 'line', blockId: 'a', start: 0, end: 0, quote: '', tag: 'tfix', text: 'Sem přijde scéna', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
d.refresh();
d.type(0, 'Petr vaří. Jana spí.');
d.refresh();
eq('a note on an empty line stays on the line', [d.p.notes[0].blockId, d.p.notes[0].start], ['a', 0]);

// ---- a project of an older app: a place that no longer fits
await d.load(project(B('a', 'Tma. ' + LINE)));
d.mark(MID, 'slovo');
d.refresh();
d.type(0, FILL.slice(0, 13));
d.refresh();
eq('an old place: the nearest word, from then on it stays on it', d.where(), MID + 5 + 13);

// ---- random edits against a model that knows every letter
{
  const wrong: string[] = [];
  for (let seed = 1; seed <= 60; seed++) {
    const int = rndFrom(seed);
    const rnd = () => int(1000) / 1000;
    const words = ['ano ', 'ne ', 'ano, ', 'a ', 'aa ', 'ano ano '];
    let text = '';
    while (text.length < 40) text += words[int(words.length)];
    const all = [...text.matchAll(/ano/g)].map((m) => m.index);
    if (!all.length) continue;
    const at = all[int(all.length)];
    await fresh(text, at, 'ano');
    let n = 0;
    /** The letters by their names; the marked ones. */
    let ids = [...text].map(() => n++);
    const mine = ids.slice(at, at + 3);
    const back: number[][] = [];
    let on: number[][] = [];
    for (let i = 0; i < 40; i++) {
      const what = rnd();
      if (what < 0.2 && back.length) {
        on.push(ids);
        ids = back.pop()!;
        d.undo();
      } else if (what < 0.35 && on.length) {
        back.push(ids);
        ids = on.pop()!;
        d.redo();
      } else {
        back.push(ids);
        on = [];
        d.pause();
        const from = int(ids.length + 1);
        if (rnd() < 0.6 || !ids.length) {
          const t = words[int(words.length)];
          if (rnd() < 0.5) d.type(from, t);
          else d.put(from, from, t);
          ids = [...ids.slice(0, from), ...[...t].map(() => n++), ...ids.slice(from)];
        } else {
          const to = Math.min(ids.length, from + 1 + int(6));
          if (from < to) d.put(from, to, '');
          ids = [...ids.slice(0, from), ...ids.slice(to)];
          if (from >= to) back.pop();
        }
        if (rnd() < 0.7) d.refresh();
      }
      const want = ids.indexOf(mine[0]);
      const whole = want >= 0 && mine.every((x, j) => ids[want + j] === x);
      // (Words rewritten and there again are told only from the text.)
      if (whole && d.where() !== want) {
        wrong.push(`seed ${seed} step ${i}: ${JSON.stringify(d.where())} ≠ ${want} in „${d.text()}“`);
        break;
      }
      if (!whole) break;
    }
  }
  eq('random edits, Zpět and Znovu: always on the very letters marked', wrong.slice(0, 3), []);
}

// ---- a shared project
const e = new Device();
const both = async (text = LINE, at = MID, quote = 'slovo', ids = [1, 2]) => {
  d.engine = e.engine = null;
  await fresh(text, at, quote);
  d.share(ids[0]);
  await e.load(newProject([]));
  e.share(ids[1], d);
  await e.load(e.engine!.read(newProject([])));
  [d.id, e.id] = ['d', 'e'];
  for (const x of [d, e]) x.now += 600_000; // (open for a while)
  for (const x of [d, e]) x.records = x.updates = x.moved = 0;
};
for (const ids of [[1, 2], [2, 1]]) {
  const wrong: string[] = [];
  for (let n = 1; n <= 60; n++) {
    await both(LINE, MID, 'slovo', ids);
    d.type(0, FILL.slice(0, n));
    d.refresh();
    d.push();
    e.receive(d);
    if (e.where() !== MID + n) wrong.push(`+${n} before the pause: ${JSON.stringify(e.where())}`);
    exchange(d, e);
    if (d.where() !== MID + n || e.where() !== MID + n) wrong.push(`+${n}: ${JSON.stringify([d.where(), e.where()])}`);
    if (e.records) wrong.push(`+${n}: the reader wrote ${e.records}`);
    const third = e.engine!.read(newProject([]));
    if (third.notes[0].start !== MID + n || third.research!.cites[0].start !== MID + n || third.bible.marks![0].start !== MID + n) wrong.push(`+${n}: the shared document has ${third.notes[0].start}`);
  }
  eq(`a collaborator writes 1 to 60 characters before the marks (${ids}): right at once, written only by them`, wrong.slice(0, 5), []);
}
for (const ids of [[1, 2], [2, 1]]) {
  const wrong: string[] = [];
  for (let n = 1; n <= 30; n++) {
    await both(LINE, MID, 'slovo', ids);
    d.type(0, FILL.slice(0, n));
    e.type(12, FILL.slice(0, 31 - n));
    d.refresh();
    e.refresh();
    const want = MID + 31;
    if (n % 2) (d.push(true), e.push(true));
    exchange(d, e);
    const third = e.engine!.read(newProject([]));
    const got = [d.where(), e.where(), third.notes[0].start, third.research!.cites[0].start, third.bible.marks![0].start];
    if (d.text() !== e.text() || got.some((x) => x !== want)) wrong.push(`${n}: ${JSON.stringify(got)} ≠ ${want}`);
    const before = [d.records, e.records];
    exchange(d, e);
    if (d.records !== before[0] || e.records !== before[1]) wrong.push(`${n}: they go on writing`);
  }
  eq(`both write before the marks at once (${ids}): the same word on both and in the shared document`, wrong.slice(0, 5), []);
}
await both();
d.type(MID, 'slovo ');
d.push();
e.receive(d);
exchange(d, e);
eq('the same word written right before the marked one: the reader learns it from the writer', [d.where(), e.where()], [MID + 6, MID + 6]);
await both();
e.type(0, 'Tma. ');
d.type(MID, 'slovo ');
exchange(d, e);
eq('… also when the other one writes too', [d.text() === e.text(), d.where(), e.where()], [true, MID + 11, MID + 11]);
await both();
d.type(0, FILL.slice(0, 13));
d.push(true);
e.receive(d);
d.receive(e);
e.type(13 + 11, ' dnes');
e.push(true);
d.receive(e);
d.undo();
exchange(d, e);
eq('one writes, the other too, the first takes its own back', [d.text(), d.where(), e.where()], ['slovo jedna dnes, slovo dva, slovo tri.', MID + 5, MID + 5]);
// The reader was away: everything arrives at once, the last of it written after the place.
await both();
d.put(MID, MID, 'slovo ');
d.push(true);
d.put(d.text().length, d.text().length, ' Konec');
exchange(d, e);
eq('… written in two places and read at once', [d.where(), e.where()], [MID + 6, MID + 6]);
await both();
e.type(e.text().length, ' Ano.');
exchange(d, e);
d.put(MID, MID, 'slovo ');
exchange(d, e);
eq('… the reader wrote in the paragraph before', [d.where(), e.where()], [MID + 6, MID + 6]);
await both('ano ne ano', 0, 'ano');
e.put(3, 3, ',');
exchange(d, e);
d.put(0, 0, 'ano ');
d.put(d.text().length, d.text().length, ' x');
exchange(d, e);
{
  const third = e.engine!.read(newProject([]));
  eq('… in two places, by the reader’s own words: the right place is not written over', [d.text(), d.where(), e.where(), third.notes[0].start, third.research!.cites[0].start], ['ano ano, ne ano x', 4, 4, 4, 4]);
}
await both();
e.type(0, FILL.slice(0, 13));
e.push(true);
d.receive(e);
exchange(d, e);
eq('the one who made the marks only reads: writes nothing', [d.where(), d.records], [MID + 13, 0]);
await both();
for (const x of [d, e]) for (const m of [...x.p.notes, ...x.p.research!.cites, ...x.p.bible.marks!]) Object.assign(m, { start: 15, end: 20 });
e.refresh();
e.type(0, FILL.slice(0, 13));
e.push();
d.receive(e);
eq('an old place and a collaborator writing: with the nearest word', d.where(), MID + 13);
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
eq('places moved with a collaborator’s text are nothing unsent', [e.where(), e.engine!.differsFromRead({ ...e.p, blocks: e.ed.getBlocks() })], [MID + 5, false]);
await both();
// Each writes without the other's text; the place of the other one is on another „slovo“ of the joined text.
d.type(0, 'Tma a potom. ');
e.type(0, 'Ano ');
e.push(true);
d.receive(e);
eq('a place written without knowing what was written here: not taken', [d.text().slice(MID + 4, MID + 9), d.where()], ['slovo', MID + 17]);
await both();
{
  // Two versions merged on this device: there is nobody else to write the places.
  const merged = clone(d.ed.getBlocks());
  merged[0].text = `Tma. ${merged[0].text}`;
  d.places.look();
  d.ed.applyExternal(merged, false, []);
  const writes = d.places.remote(null, false);
  d.refresh();
  d.push('all');
  eq('versions merged on this device: it writes the places', [writes, d.where(), d.engine!.read(newProject([])).notes[0].start], [true, MID + 5, MID + 5]);
}
{
  // The owner's file opened on a device without the shared copy: `at` in the file.
  const opened = async (at: number) => {
    const file = clone({ ...d.p, blocks: d.ed.getBlocks() });
    for (const m of [...file.notes, ...file.research!.cites, ...file.bible.marks!]) Object.assign(m, { start: at, end: at + 5 });
    e.engine = null;
    await e.load(file);
    e.share(7, d);
    e.receive(d, false);
    e.records = 0;
    e.push('all');
    return [e.records, e.engine!.read(newProject([])).research!.cites[0].start];
  };
  await both();
  d.type(MID, 'slovo ');
  d.push('all');
  eq('a file with an older place opened: the shared one is not written over', await opened(MID), [0, MID + 6]);
  d.type(d.text().length, ' Konec');
  d.push();
  eq('… nor when its writer wrote on elsewhere in the paragraph', await opened(MID), [0, MID + 6]);
  await both();
  d.type(0, 'Ano. ');
  d.push();
  eq('… the one who wrote did not get to write the places: written from the file', await opened(MID + 5), [3, MID + 5]);
  await both();
  e.type(0, 'Ano. ');
  e.push();
  d.receive(e);
  eq('… nor did a collaborator who did not make the marks', await opened(MID + 5), [3, MID + 5]);
}
await both();
{
  // The words themselves are rewritten: the one who reads writes nothing, whatever arrives.
  const words = e.text().slice(0, 9);
  e.p.notes[0].quote = d.p.notes[0].quote = words;
  for (const x of [d, e]) Object.assign(x.p.notes[0], { start: 0, end: 9 });
  d.push('all');
  exchange(d, e);
  d.refresh();
  e.refresh();
  e.records = 0;
  for (let i = 0; i < 5; i++) {
    d.type(3 + i, 'x');
    d.push();
    e.receive(d);
    e.refresh();
    e.push();
  }
  eq('words rewritten by a collaborator: the reader writes nothing', [e.records, e.p.notes[0].start, e.p.notes[0].end], [0, 0, 9]);
}
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
{
  // The reader's file has the new places, the shared document not yet: not two versions of the project.
  const file = clone({ ...e.p, blocks: e.ed.getBlocks() });
  const there = e.engine!.read(newProject([]));
  const loc = 'local:/x';
  const synced = { print: workPrint(file), loc, rest: placelessPrint(file) };
  const wrote = { print: workPrint(file), loc };
  const none = new Set<never>();
  eq('a file saved before the places came: the same project, no copy', [workPrint(file) === workPrint(there), decideOwnerOf(file, there, none, { loc, synced, wrote }), decideOwnerOf(file, there, none, { loc, synced: null, wrote: null })], [false, 'show', 'same']);
  const typed = clone(file);
  typed.blocks[1].text = 'Konec. A dál.';
  eq('… typed on in the file: goes to the shared project', decideOwnerOf(typed, there, none, { loc, synced, wrote: { print: workPrint(typed), loc } }), 'replay');
  // Opened and typed on at once, not saved yet.
  const asLoaded = (l: Project, wroteIt: Project, sync: typeof synced | null) => decideOpened(typed, l, none, { loc, synced: sync, wrote: { print: workPrint(wroteIt), loc } }, workPrint(file), placelessPrint(file));
  const more = clone(typed);
  more.blocks[1].text = 'Konec. A dál. Ještě.';
  eq('… with something not sent yet in the file: the same', decideOpened(more, there, none, { loc, synced, wrote: { print: workPrint(typed), loc } }, workPrint(typed), placelessPrint(typed)), 'replay');
  eq('… typed on right after it was opened: the same', [asLoaded(there, file, synced), asLoaded(there, file, null)], ['replay', 'replay']);
  const other = clone(there);
  other.blocks[1].text = 'Jinak.';
  eq('… and written there meanwhile: a copy as before', asLoaded(other, file, synced), 'copy');
  eq('… both changed: a copy as before', decideOwnerOf(typed, other, none, { loc, synced, wrote: { print: workPrint(typed), loc } }), 'copy');
}
await both();
d.select('a', MID);
d.root.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' }));
{
  const id = d.ed.getBlocks()[1].id;
  d.push();
  d.type(0, 'slovo a slovo. ', id);
  d.push();
  e.receive(d);
  exchange(d, e);
  eq('Enter before the marked word, text written there: the reader ends on the same word', [e.p.notes[0].blockId, d.where(), e.where()], [id, 15, 15]);
}
await both();
e.put(MID, MID + 5, 'Jana');
e.push(true);
d.receive(e);
e.undo();
exchange(d, e);
eq('a collaborator rewrites the marked word and takes it back', [d.where(), e.where()], [MID, MID]);
await both();
d.type(0, 'Tma. ');
e.p.notes[0].text = 'Kolega: jinak.';
exchange(d, e);
eq('a note written into while its text moves: both kept, no conflict', [d.p.notes[0].text, e.p.notes[0].text, d.where(), e.where(), (d.engine!.read(d.p).mergeConflicts ?? []).length], ['Kolega: jinak.', 'Kolega: jinak.', MID + 5, MID + 5, 0]);

// ---- the app of the one who writes ends after the text was sent, before the places are written (#817)
/** Each of `xs` looks, every 10 s for `ms`, whether to write the places of one who is gone; `peers` = who is connected. */
const watch = (xs: Device[], peers: string[], ms = 120_000) => {
  for (let t = 0; t < ms; t += 10_000)
    for (const x of xs) {
      x.now += 10_000;
      if (x.places.takeOver(peers.filter((id) => id !== x.id), x.id)) x.push(true);
      for (const y of xs) if (y !== x) y.receive(x);
    }
};
/** What a device that opens the project now has. */
const openedNow = (from: Device) => {
  const p = from.engine!.read(newProject([]));
  return [p.notes[0].start, p.research!.cites[0].start, p.bible.marks![0].start];
};
/** Nobody else is connected for a minute. */
const gone = (x: Device) => {
  x.places.takeOver([], x.id);
  for (let i = 0; i < 3; i++) {
    x.now += 20_000;
    if (i < 2) x.places.takeOver([], x.id);
  }
};
for (const n of [1, 13, 40]) {
  await both();
  d.type(0, FILL.slice(0, n));
  d.push();
  e.receive(d);
  // (`d` is gone; only `e` has the project open.)
  watch([e], ['e']);
  eq(`#817 the one who wrote ${n} characters is gone: a device opened then has the marks on their words`, [openedNow(e), e.where(), e.records], [[MID + n, MID + n, MID + n], MID + n, 3]);
}

eq('#817 … without a conflict', (e.engine!.read(e.p).mergeConflicts ?? []).length, 0);
/** `f` opens the project `from` has now. */
const f = new Device();
const opens = async (from: Device, id = 3) => {
  f.engine = null;
  await f.load(newProject([]));
  f.share(id, from);
  f.now = from.now;
  await f.load(f.engine!.read(newProject([])));
  f.id = 'f';
  f.records = f.updates = 0;
};
await both();
d.type(0, FILL.slice(0, 13));
d.push();
e.receive(d);
watch([e], ['e'], 60_000);
eq('#817 not sooner than after a minute without them', [e.records, openedNow(e)], [0, [MID, MID, MID]]);
watch([e], ['d', 'e']);
eq('#817 … nor while the one who wrote is connected', [e.records, openedNow(e)], [0, [MID, MID, MID]]);
d.push(true);
e.receive(d);
watch([e], ['e']);
eq('#817 … who wrote them later: nothing more is written', [e.records, d.records, openedNow(e), e.places.waits()], [0, 3, [MID + 13, MID + 13, MID + 13], false]);
for (const peers of [['e', 'f'], ['e', 'f', 'a', 'b']]) {
  await both();
  await opens(e);
  f.now += 600_000;
  d.type(0, FILL.slice(0, 13));
  d.push();
  e.receive(d);
  f.receive(d);
  watch([f, e], peers, 300_000);
  eq(`#817 two who know the places (${peers}): one of them writes each once`, [e.records + f.records, openedNow(e), openedNow(f), e.where(), f.where()], [3, [MID + 13, MID + 13, MID + 13], [MID + 13, MID + 13, MID + 13], MID + 13, MID + 13]);
}
await both();
await opens(e);
f.now += 600_000;
d.type(0, FILL.slice(0, 13));
d.push();
e.receive(d);
f.receive(d);
// Neither knows of the other (their presence did not come): both write.
for (const x of [e, f]) {
  gone(x);
  if (x.places.takeOver([], x.id)) x.push(true);
}
eq('#817 both at once: each wrote', [e.records, f.records], [3, 3]);
exchange(e, f);
exchange(e, f);
eq('… the same places: nothing more is written, no conflict', [e.records, f.records, openedNow(e), openedNow(f), (e.engine!.read(e.p).mergeConflicts ?? []).length], [3, 3, [MID + 13, MID + 13, MID + 13], [MID + 13, MID + 13, MID + 13], 0]);
{
  // Both look at the same moments; what one wrote comes to the other only after that.
  await both();
  await opens(e);
  f.now += 600_000;
  d.type(0, FILL.slice(0, 13));
  d.push();
  e.receive(d);
  f.receive(d);
  for (let t = 0; t < 12; t++) {
    for (const x of [e, f]) {
      x.now += 10_000;
      if (x.places.takeOver(['e', 'f'].filter((id) => id !== x.id), x.id)) x.push(true);
    }
    e.receive(f);
    f.receive(e);
  }
  eq('#817 two who look at the same time: the first in turn writes', [e.records, f.records, openedNow(f)], [3, 0, [MID + 13, MID + 13, MID + 13]]);
}
for (const [ids, sleep, hidden] of [[[1, 2], 3_600_000, false], [[2, 1], 3_600_000, true], [[1, 2], 80_000, false], [[2, 1], 80_000, false]] as [number[], number, boolean][]) {
  // The device slept while the one who wrote went on and wrote the places.
  await both(LINE, MID, 'slovo', ids);
  d.type(0, 'Tma. ');
  d.push();
  e.receive(d);
  e.now += 10_000;
  const first = e.places.takeOver([], 'e', hidden);
  d.type(MID + 5, 'slovo ');
  d.push(true);
  e.now += sleep;
  const woken = e.places.takeOver([], 'e', hidden);
  e.receive(d);
  exchange(d, e);
  eq(`#817 after a sleep nothing is written before the others are heard (${ids}, ${sleep / 1000} s)`, [first, woken, e.records, d.where(), e.where(), openedNow(e)], [false, false, 0, MID + 11, MID + 11, [MID + 11, MID + 11, MID + 11]]);
}
// The one who wrote comes and goes: a minute from when they are gone again.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
watch([e], ['e'], 50_000);
watch([e], ['d', 'e'], 10_000);
watch([e], ['e'], 60_000);
{
  const early = e.records;
  watch([e], ['e'], 10_000);
  eq('#817 gone, back and gone again: waited for anew', [early, e.records], [0, 3]);
}
// Somebody else goes on behind the words: the places are still waited for from the one who moved them.
await both();
await opens(e);
f.now += 600_000;
d.type(0, 'Tma. ');
d.push();
e.receive(d);
f.receive(d);
f.type(f.text().length, ' Ano');
f.push();
e.receive(f);
watch([e], ['d', 'e']);
{
  const early = e.records;
  watch([e], ['e', 'f']);
  eq('#817 another one writes behind the words: it is about the one who moved them', [early, e.records, openedNow(e)], [0, 3, [MID + 5, MID + 5, MID + 5]]);
}
// A hidden window looks once a minute.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
{
  const looks = [0, 1, 2].map(() => ((e.now += 60_000), e.places.takeOver([], 'e', true)));
  eq('#817 a hidden window writes too', looks, [false, true, false]);
}
// Two guess the same place and one of them writes it: that makes the other one no surer.
await both();
await opens(e);
f.now += 600_000;
d.type(MID, 'slovo ');
d.push();
e.receive(d);
f.receive(d);
f.type(0, 'Tma. ');
f.now += 6_000;
f.push(true);
e.receive(f);
d.receive(f);
d.type(0, 'Ne. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 a guess written by another one does not count as known', e.records, 0);
// Once in doubt, then written by the one who wrote: known again.
await both();
d.type(0, 'Tma. ');
d.type(d.text().length, ' Ano.');
d.push();
e.receive(d);
d.push(true);
e.receive(d);
d.type(0, 'Ne. ');
d.push();
e.receive(d);
watch([e], ['e']);
eq('#817 in doubt once, then confirmed: written later', [e.records, openedNow(e)], [3, [MID + 9, MID + 9, MID + 9]]);
await both();
d.type(MID, 'slovo ');
d.push();
e.receive(d);
d.type(0, 'Ne. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 in doubt and not confirmed: not written after another change either', e.records, 0);
// Waited for without knowing for sure (opened a moment ago): not even when more is written later.
await both();
await opens(e);
f.now += 10_000;
d.type(0, 'Tma. ');
d.push();
f.receive(d);
f.now += 600_000;
d.type(0, 'Ne. ');
d.push();
f.receive(d);
watch([f], ['f'], 300_000);
eq('#817 not known at first: not written later either', f.records, 0);
// A place of an older app, only near its words.
await both();
for (const m of [...d.p.notes, ...d.p.research!.cites, ...d.p.bible.marks!]) Object.assign(m, { start: MID + 2, end: MID + 7 });
d.engine!.pushData(d.p);
e.receive(d);
e.push();
e.records = 0;
d.type(0, 'Tma. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 an old place only near its words: not written', e.records, 0);
// … the same in a project opened with it.
await both();
for (const m of [...d.p.notes, ...d.p.research!.cites, ...d.p.bible.marks!]) Object.assign(m, { start: MID + 2, end: MID + 7 });
d.engine!.pushData(d.p);
e.receive(d);
await opens(d);
f.now += 600_000;
f.push();
f.records = 0;
d.type(0, 'Tma. ');
d.push();
f.receive(d);
watch([f], ['f'], 300_000);
eq('#817 … nor by one who opened the project with it', f.records, 0);
// Read anew from the shared document (connected again): not known until some time passes.
await both();
e.receive(d, false);
d.type(0, 'Tma. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 taken in anew a moment ago: not written', e.records, 0);
// In doubt with the places as they were: nobody confirmed them.
for (const first of [false, true]) {
  await both();
  if (first) {
    // (Confirmed once, then in doubt again.)
    d.type(0, 'Tma. ');
    d.type(d.text().length, ' Ano.');
    d.push();
    e.receive(d);
    d.push(true);
    e.receive(d);
  }
  const at = d.text().indexOf('tri');
  d.type(at, 'x');
  d.type(d.text().length, ' Konec');
  d.push();
  e.receive(d);
  d.type(0, 'Ne. ');
  d.push();
  e.receive(d);
  watch([e], ['e'], 300_000);
  eq(`#817 in doubt, the places not written since${first ? ' (confirmed before)' : ''}: not written`, e.records, 0);
}
// … written before that by somebody else: no confirmation either.
await both();
await opens(e);
f.type(0, 'Ano. ');
f.push(true);
d.receive(f);
e.receive(f);
d.type(d.text().indexOf('tri'), 'x');
d.type(d.text().length, ' Konec');
d.push();
e.receive(d);
d.type(0, 'Ne. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 in doubt, the places written before that by another one: not written', e.records, 0);
// … nor places written before some of the text that came with them.
await both();
d.type(0, 'Tma. ');
d.type(d.text().length, ' Ano.');
d.push();
e.receive(d);
d.push(true);
d.type(d.text().length, ' Konec');
d.push();
e.receive(d);
d.type(0, 'Ne. ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 in doubt, the places of an older text: not written', e.records, 0);
// Written before the marks here too: the places are this device's own to write, after its pause.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
gone(e);
e.type(0, 'Ne. ');
eq('#817 written here meanwhile: nothing to take over', e.places.takeOver([], 'e'), false);
// Their paragraph is not in the script here any more.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
gone(e);
e.ed.applyExternal(e.ed.getBlocks().filter((b) => b.id !== 'a'), true, []);
eq('#817 the paragraph is gone: nothing to take over', e.places.takeOver([], 'e'), false);
// The words are rewritten here while the places are waited for.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
e.put(0, e.text().length, 'Jinak.');
gone(e);
eq('#817 words not there any more: not taken over', e.places.takeOver([], 'e'), false);
{
  // A note deleted by one while another writes its place.
  await both();
  await opens(e);
  f.now += 600_000;
  d.type(0, 'Tma. ');
  d.push();
  e.receive(d);
  f.receive(d);
  f.p.notes = [];
  f.push();
  gone(e);
  if (e.places.takeOver([], 'e')) e.push(true);
  const wrote = e.records;
  exchange(e, f);
  exchange(e, f);
  eq('#817 a note deleted at the same moment stays deleted', [wrote, e.p.notes.length, f.p.notes.length, e.engine!.read(newProject([])).notes.length], [3, 0, 0, 0]);
}
// What cannot be told is not written.
await both();
d.type(MID, 'slovo ');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 the same word written right before the marked one: not known for sure, nothing is written', [e.records, openedNow(e), e.where()], [0, [MID, MID, MID], MID]);
await both();
d.type(0, 'Tma. ');
d.type(d.text().length, ' Ano.');
d.push();
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 written in two places and read at once: nothing is written', e.records, 0);
await both();
d.type(0, 'Tma. ');
d.push();
d.id = ''; // (whose change it was is not known)
e.receive(d);
watch([e], ['e'], 300_000);
eq('#817 not known who wrote: nothing is written', e.records, 0);
// Opened when the shared places were just waiting for somebody: this device has the wrong ones.
await both();
d.type(0, FILL.slice(0, 13));
d.push();
e.receive(d);
await opens(e);
const wrongOne = f.p.notes[0].start;
e.type(0, 'Tma. ');
e.push();
f.receive(e);
watch([f], ['f'], 150_000);
eq('#817 a device that has just opened the project does not write', [wrongOne, f.records], [MID, 0]);
// The one who wrote was only offline and comes back with places and text of their own.
await both();
d.type(0, FILL.slice(0, 13));
d.push();
e.receive(d);
d.type(0, 'Ano. ');
watch([e], ['e']);
exchange(d, e);
{
  const wrote = [d.records, e.records];
  exchange(d, e);
  eq('#817 the one who wrote comes back: the right places, nobody goes on writing', [openedNow(d), openedNow(e), d.where(), e.where(), d.records === wrote[0], e.records === wrote[1]], [[MID + 18, MID + 18, MID + 18], [MID + 18, MID + 18, MID + 18], MID + 18, MID + 18, true, true]);
}
// The marked words are deleted here, or their paragraph, while the places are waited for.
await both();
d.type(0, 'Tma. ');
d.push();
e.receive(d);
e.p.notes = [];
e.push();
watch([e], ['e']);
eq('#817 a note deleted meanwhile does not come back', [e.engine!.read(newProject([])).notes.length, e.engine!.read(newProject([])).research!.cites[0].start], [0, MID + 5]);
{
  // Anyone writes anywhere in the paragraph, then is gone; two others have the project open, a third opens it afterwards.
  const wrong: string[] = [];
  let [most, written, one] = [0, 0, 0];
  for (let seed = 1; seed <= 60; seed++) {
    const int = rndFrom(seed);
    await both(LINE, MID, 'slovo', seed % 2 ? [1, 2] : [2, 1]);
    await opens(e);
    f.now += 600_000;
    let want = MID;
    let whole = true;
    for (let i = 1 + int(8); i > 0; i--) {
      const t = d.text();
      const s = FILL.slice(int(20), 20 + int(20));
      if (int(3) || want < 3) {
        const at = int(2) ? int(want) : want + 6 + int(t.length - want - 6);
        d.put(at, at, s);
        if (at < want) want += s.length;
      } else {
        const at = int(want - 2);
        d.put(at, at + 2, '');
        want -= 2;
      }
      d.push();
      // (Some of it comes at once.)
      if (seed % 3 === 0 || int(4)) e.receive(d);
      else whole = false;
      if (int(4)) f.receive(d);
    }
    e.receive(d);
    f.receive(d);
    const text = d.text();
    const known = [e, f].filter((x) => x.where() === want && x.places.waits()).length;
    watch(int(2) ? [e, f] : [f, e], ['e', 'f'], 200_000);
    const got = openedNow(e);
    const n = e.records + f.records;
    most = Math.max(most, n);
    if (n) written++;
    if (e.text() !== text || f.text() !== text) wrong.push(`${seed}: the text changed`);
    if (n && got.some((x) => x !== want)) wrong.push(`${seed}: written ${got} ≠ ${want}`);
    if (known && want !== MID && !n) wrong.push(`${seed}: known, not written`);
    if (whole && want !== MID && n !== 3) wrong.push(`${seed}: every change came alone, written ${n}`);
    if (whole && want !== MID) one++;
    if (JSON.stringify(openedNow(f)) !== JSON.stringify(got) || e.where() !== f.where()) wrong.push(`${seed}: ${[e.where(), f.where()]}`);
  }
  eq('#817 random texts: only right places are written, each once at most', [wrong.slice(0, 3), most, written > 20, one > 10], [[], 3, true, true]);
}

// ---- a project opened after that (#849): nothing of it is written, a place only found never takes the right one's place
const N = 40;
const raw = (x: Device) => [...x.p.notes, ...x.p.research!.cites, ...x.p.bible.marks!].map((m) => [m.start, m.end]);
/** `d` writes before the marks and ends before it writes their places; `f` opens the project. */
const crashed = async (line = LINE, at = MID, quote = 'slovo') => {
  await both(line, at, quote);
  for (const c of FILL.slice(0, N)) {
    d.type(d.text().length - line.length, c);
    d.push();
    e.receive(d);
  }
  await opens(e);
};
const settled = (name: string, want = MID + N) => {
  for (let i = 0; i < 3; i++) exchange(e, f);
  const wrote = [e.records, f.records];
  exchange(e, f);
  eq(`#849 ${name}: everybody has the right word, nobody goes on writing`, [openedNow(e), e.where(), f.where(), [e.records, f.records].join() === wrote.join()], [[want, want, want], want, want, true]);
};
await crashed();
{
  const before = JSON.stringify(raw(f));
  const at = shown(f);
  f.refresh();
  f.push('all');
  eq('#849 opened and drawn: the note is shown at the nearest word, the project stays as it was', [at, JSON.stringify(raw(f)) === before, raw(f)[0], f.records], [N, true, [MID, MID + 5], 0]);
  watch([e, f], ['e', 'f'], 200_000);
  eq('#849 … the one who knows the places writes them, each once', [openedNow(f), f.where(), shown(f), e.records, f.records], [[MID + N, MID + N, MID + N], MID + N, MID + N, 3, 0]);
}
for (const at of ['before the marks', 'after them'] as const) {
  await crashed();
  f.type(at === 'after them' ? f.text().length : 0, 'Ano');
  const want = MID + N + (at === 'after them' ? 0 : 3);
  f.push(true);
  eq(`#849 the one who opened it writes ${at}: now its place is saved`, [f.records, f.where()], [3, want - MID]);
  eq('#849 … the one who knows better does not take it and writes its own', [e.receive(f), e.where()], [true, want]);
  settled(`… ${at}`, want);
}
await crashed();
{
  // It writes on and on, each message a moment late.
  for (let i = 0; i < 24; i++) {
    f.type(i, 'x');
    for (const x of [e, f]) x.now += 1_000;
    f.push(i % 8 === 7);
    if (i % 2) e.receive(f);
    if (i % 6 === 5) e.push(true);
    if (i % 5 === 4) f.receive(e);
  }
  settled('it writes for a while', MID + N + 24);
}
{
  // The right place comes late to the one who guessed and writes on: the marks on the third word, other same words between.
  const wrong: string[] = [];
  for (const more of [1, 3, 7, 10, 11, 13, 17, 24]) {
    for (const on of [0, 1, 2]) {
      const at = [0, 13, 24][on];
      await crashed(LINE, at);
      f.type(0, 'Ano');
      f.push(true);
      e.receive(f);
      e.now += 6_000;
      e.push(true);
      f.put(0, 0, 'Dlouhé přidané věty.....'.slice(0, more));
      f.push();
      f.receive(e);
      f.type(0, '!');
      f.now += 2_000;
      f.push(true);
      if (on && f.records !== 3) wrong.push(`word ${on}, +${more}: written again by the one who only guessed (${f.records})`);
      for (let i = 0; i < 3; i++) exchange(e, f);
      const want = at + N + 4 + more;
      if (on && f.records !== 3) wrong.push(`word ${on}, +${more}: … later (${f.records})`);
      if (f.where() !== want || e.where() !== want || openedNow(f).some((x) => x !== want)) wrong.push(`word ${on}, +${more}: ${JSON.stringify([e.where(), f.where(), openedNow(f)])} ≠ ${want}`);
      const before = [e.records, f.records].join();
      exchange(e, f);
      if ([e.records, f.records].join() !== before) wrong.push(`word ${on}, +${more}: they go on writing`);
      // … and when that is settled, the writer writes the places again.
      f.type(0, 'Oh. ');
      f.push(true);
      if (openedNow(f).some((x) => x !== want + 4)) wrong.push(`word ${on}, +${more}: not written by the writer: ${openedNow(f)}`);
    }
  }
  eq('#849 the right place comes while the other one writes on: all end on the right word', wrong.slice(0, 4), []);
}
for (const back of [false, true]) {
  // … and the one who knows it is gone before it gets the last text: after a while the other one writes it.
  await crashed(LINE, 24);
  f.type(0, 'Ano');
  f.push(true);
  e.receive(f);
  e.now += 6_000;
  e.push(true);
  f.type(0, 'Pak ');
  f.push();
  f.receive(e);
  const want = 24 + N + 7;
  const wrote = f.records;
  eq('#849 the right place for an earlier text: shown where it is now, not written yet', [f.where(), f.records, f.places.waits()], [want, wrote, true]);
  watch([f], back ? ['e', 'f'] : ['f'], 200_000);
  eq(`#849 … ${back ? 'still not while that one is connected' : 'written when that one is gone'}`, [openedNow(f)[0] === want, f.records - wrote], back ? [false, 0] : [true, 3]);
  for (let i = 0; i < 3; i++) exchange(e, f);
  eq('#849 … that one back: all the same', [e.where(), f.where(), openedNow(e)], [want, want, [want, want, want]]);
}
{
  // Corrected when all of the text was known, after letters whose number could mean another same word too.
  const wrong: string[] = [];
  for (const n of [5, 11, 12, 13, 20, 24, 26, 40])
    for (const how of ['stays', 'goes', 'writes on'] as const) {
      await crashed();
      f.type(0, 'Ano');
      f.push(true);
      e.receive(f);
      f.type(0, FILL.slice(0, n));
      f.push();
      e.receive(f);
      e.now += 6_000;
      e.push(true);
      f.receive(e);
      let want = MID + N + 3 + n;
      const at = [f.where()];
      if (how !== 'goes') for (let i = 0; i < 3; i++) exchange(e, f);
      watch([f], ['f'], 200_000);
      if (how === 'writes on') {
        f.type(0, 'Oh. ');
        want += 4;
        f.push(true);
        for (let i = 0; i < 4; i++) exchange(e, f);
      }
      at.push(f.where(), openedNow(f)[0]);
      if (at[0] !== MID + N + 3 + n || at[1] !== want || at[2] !== want) wrong.push(`${n}, ${how}: ${JSON.stringify(at)} ≠ ${want}`);
    }
  eq('#849 corrected knowing all of the text: that place stays, whoever goes', wrong.slice(0, 4), []);
}
{
  // Two corrections, each of an earlier text; the second one is on another same word of the first text.
  await crashed();
  f.type(0, 'Ano');
  f.push(true);
  e.receive(f);
  e.now += 6_000;
  e.push(true);
  f.put(0, 0, 'Dlouhé věty');
  f.push();
  f.receive(e);
  e.receive(f);
  e.now += 6_000;
  f.type(0, '!');
  f.push();
  e.push(true);
  f.receive(e);
  eq('#849 corrected twice, each time for an earlier text: on the right word', [openedNow(e)[0], f.where()], [MID + N + 14, MID + N + 15]);
  for (let i = 0; i < 3; i++) exchange(e, f);
  eq('#849 … and all have it', [e.where(), f.where(), openedNow(f)[0]], [MID + N + 15, MID + N + 15, MID + N + 15]);
}
{
  // Zpět after the right place came.
  await crashed();
  f.type(0, 'Ano');
  f.refresh();
  f.pause();
  f.type(3, 'Ne.');
  f.push(true);
  e.receive(f);
  e.now += 6_000;
  e.push(true);
  f.receive(e);
  f.undo();
  eq('#849 Zpět after the right place came: on the right word', f.where(), MID + N + 3);
  f.undo();
  eq('#849 … once more', f.where(), MID + N);
}
{
  // The old place is on another same word by chance: the one who opened it cannot know.
  await both('Petr vešel. Petr seděl. Petr mlčel.', 12, 'Petr');
  d.put(0, 12, '');
  d.push();
  e.receive(d);
  await opens(e);
  f.type(0, 'Zase ráno');
  f.type(0, 'Nic.', 'z');
  e.p.notes[0].text = 'Jinak.';
  e.push();
  f.receive(e);
  f.push(true);
  const first = f.records;
  e.receive(f);
  e.now += 6_000;
  e.push(true);
  f.receive(e);
  f.now += 6_000;
  f.push(true);
  e.receive(f); // (nothing came in between: what it wrote itself is known)
  e.now += 6_000;
  e.push(true);
  eq('#849 … written again by the one who knows, whatever comes', openedNow(e), [9, 9, 9]);
  for (let i = 0; i < 6; i++) exchange(e, f);
  eq('#849 … the other one insists once at most', f.records - first <= 3, true);
  eq('#849 the old place on another same word by chance: the one who knows it wins', [e.where(), f.where(), openedNow(e)], [9, 9, [9, 9, 9]]);
}
await crashed();
{
  // Only the note is edited.
  f.notes.reveal('n0');
  const list = (f.notes as unknown as { listEl: HTMLElement }).listEl;
  [...list.querySelectorAll('button')].find((x) => x.textContent === 'Vyřešit')!.click();
  eq('#849 a note edited is saved where it is shown', [f.p.notes[0].resolved, f.p.notes[0].start, f.p.research!.cites[0].start], [true, N, MID]);
  f.push();
  e.receive(f);
  eq('#849 … not taken by the one who knows better, the edit is', [e.p.notes[0].resolved, e.p.notes[0].start], [true, MID + N]);
  watch([e, f], ['e', 'f'], 200_000);
  settled('a note edited');
  eq('#849 … and it stays resolved', [e.p.notes[0].resolved, f.p.notes[0].resolved], [true, true]);
}
{
  // The one who writes is still there, in the pause before it writes the places.
  await both();
  d.type(0, FILL.slice(0, N));
  d.push();
  await opens(d);
  f.type(f.text().length, ' Ano');
  f.push(true);
  eq('#849 opened while somebody writes: that one keeps its places', [d.receive(f), d.where()], [true, MID + N]);
  for (let i = 0; i < 3; i++) exchange(d, f);
  eq('#849 … and all have them', [openedNow(d), d.where(), f.where()], [[MID + N, MID + N, MID + N], MID + N, MID + N]);
}
{
  // The one whose app ended opens the project again, from the shared document or from its file.
  for (const file of ['none', 'with the old places', 'with the right places'] as const) {
    await crashed();
    const p = clone({ ...d.p, blocks: d.ed.getBlocks() });
    const at = file === 'with the right places' ? MID + N : MID;
    for (const m of [...p.notes, ...p.research!.cites, ...p.bible.marks!]) Object.assign(m, { start: at, end: at + 5 });
    if (file !== 'none') {
      f.engine = null;
      await f.load(p);
      f.share(8, e);
      const again = f.receive(e, false);
      eq(`#849 its file ${file} opened: ${file === 'with the right places' ? 'they are written' : 'nothing to write'}`, [again, raw(f)[0][0], raw(f)[1][0]], [at !== MID, at, at]);
      f.records = 0;
    }
    f.now += 6_000;
    f.push(true);
    eq(`#849 opened again (file: ${file}): what it writes`, f.records, at === MID ? 0 : 3);
    watch([e, f], ['e', 'f'], 200_000);
    settled(`opened again (file: ${file})`);
  }
}
{
  // The words are not in the paragraph now.
  const line = 'Petr jde, Jana jde, Eva jde.';
  await both(line, 10, 'Jana');
  d.put(10, 14, 'Olga');
  d.type(0, 'Tma. ');
  d.push();
  e.receive(d);
  await opens(e);
  const before = JSON.stringify(raw(f));
  const el = (f.notes as unknown as { listEl: HTMLElement }).listEl;
  eq('#849 the words are gone: shown on the whole line, the place stays', [shown(f), !!el.textContent?.includes('Text se změnil'), (f.refresh(), f.push('all'), JSON.stringify(raw(f)) === before), f.records], [0, true, true, 0]);
  e.put(15, 19, 'Jana');
  e.push(true);
  f.receive(e);
  for (let i = 0; i < 3; i++) exchange(e, f);
  eq('#849 … somebody writes them back: on them', [e.where(), f.where(), openedNow(f)], [15, 15, [15, 15, 15]]);
}
{
  // A project in a file, its text changed by another program.
  const file = project(B('a', FILL.slice(0, N) + LINE), B('z', 'Konec.'));
  d.engine = null;
  await d.load(file);
  d.mark(MID, 'slovo');
  const text = () => JSON.stringify({ ...d.p, blocks: d.ed.getBlocks() });
  const before = text();
  d.refresh();
  eq('#849 a file whose text another program changed: opened and drawn, it is the same', [shown(d), (d.refresh(), text() === before)], [N, true]);
  d.type(0, 'Text. ', 'z');
  eq('#849 … written in another paragraph: the place stays', raw(d)[0][0], MID);
  d.type(d.text().length, ' A dál.');
  eq('#849 … written in this one: saved where it was shown', [d.where(), shown(d)], [N, N]);
}
{
  // Everything that lists the notes and citations has them where they are shown.
  const { notesInOrder, citedRefs } = await import('../src/research');
  const { teamReport } = await import('../src/report');
  await d.load(project(B('a', 'Dlouhý úvod věty, kočka a potom pes.'), B('z', 'Konec.')));
  d.mark(30, 'pes');
  d.mark(0, 'kočka');
  Object.assign(d.p.notes[0], { start: 0, end: 3 });
  Object.assign(d.p.notes[1], { start: 30, end: 35 });
  const second = addRef(d.p, { title: 'Druhá', authors: [], type: 'book' })!;
  Object.assign(d.p.research!.cites[0], { start: 0, end: 3 });
  Object.assign(d.p.research!.cites[1], { start: 30, end: 35, ref: second.id });
  d.refresh();
  d.notes.reveal('n0');
  const list = [...(d.notes as unknown as { listEl: HTMLElement }).listEl.querySelectorAll<HTMLElement>('[data-id]')].map((x) => x.dataset.id);
  const report = teamReport(d.p, [], new Map(d.p.blocks.map((b, i) => [b.id, i])));
  eq('#849 the panel, the report, the print and the sources: the order of the words in the text', [list, notesInOrder(d.p.notes, d.p.blocks).map((n) => n.id), report.indexOf('kočka') < report.indexOf('pes'), citedRefs(d.p).map((r) => r.title)], [['n1', 'n0'], ['n1', 'n0'], true, ['Druhá', 'Kronika']]);
  for (const [id, start] of [['g1', 30], ['g2', 5]] as const) d.p.notes.push({ ...d.p.notes[0], id, blockId: 'gone', start, end: start + 3 });
  d.refresh();
  const all = [...(d.notes as unknown as { listEl: HTMLElement }).listEl.querySelectorAll<HTMLElement>('[data-id]')].map((x) => x.dataset.id);
  eq('#849 … notes of a deleted paragraph too', [all, notesInOrder(d.p.notes, d.p.blocks).map((n) => n.id)], [['n1', 'n0', 'g2', 'g1'], ['n1', 'n0', 'g2', 'g1']]);
}

// ---- how much is written
{
  // Two watch while one writes for two minutes: what is written with the watching and without it.
  const count = async (watched: boolean) => {
    await both();
    await opens(e);
    f.now += 600_000;
    for (let i = 0; i < 120; i++) {
      d.type(i, FILL[i % FILL.length]);
      for (const x of [d, e, f]) x.now += 1_000;
      d.push(i % 10 === 9);
      for (const x of [e, f]) x.receive(d);
      if (watched && i % 10 === 5) for (const x of [e, f]) if (x.places.takeOver(['d', 'e', 'f'].filter((id) => id !== x.id), x.id)) x.push(true);
    }
    d.push(true);
    return [d.records, e.records, f.records, d.updates, e.updates, f.updates];
  };
  const [without, now] = [await count(false), await count(true)];
  eq('#817 two minutes of writing, two others connected: not one write more', [now, without.slice(0, 3)], [without, [36, 0, 0]]);
}
{
  const count = async (held: boolean) => {
    await both();
    for (let i = 0; i < 40; i++) {
      d.type(i, FILL[i]);
      d.refresh();
      d.push(!held);
    }
    d.push(true);
    return d.records;
  };
  const [without, now] = [await count(false), await count(true)];
  eq('40 letters before three marks: each place is written once, not with every letter', [without, now], [120, 3]);
  eq('… nothing is told as unsent meanwhile', (d.type(0, 'x'), e.engine!.differsFromRead(e.p)), false);
}

// ---- a long script
{
  // Whose version of a mark is shared is found by going through the script (`placeRecord`): not asked for marks as they are there.
  await both();
  d.type(LINE.length, ' Ano.');
  d.push();
  const real = e.engine!.placeRecord.bind(e.engine!);
  let asked = 0;
  e.engine!.placeRecord = (k, b) => (asked++, real(k, b));
  e.receive(d);
  eq('#817 text written behind the marks: nothing is looked up for them', asked, 0);
}
{
  const many = Array.from({ length: 2700 }, (_, i) => B(`b${i}`, `Odstavec ${i}: Petr jde a Petr stojí, pak Petr mluví o tom, co se stalo včera v lese za městem.`));
  d.engine = null;
  await d.load(project(...many));
  /** What following the marks costs with a key (the rest of a key is the same without it). */
  let spent = 0;
  const edited = d.places.edited.bind(d.places);
  d.places.edited = (replay) => {
    const from = cpuMs();
    const r = edited(replay);
    spent += cpuMs() - from;
    return r;
  };
  const cost = (id: string) => {
    spent = 0;
    for (let i = 0; i < 100; i++) d.put(0, 0, String.fromCharCode(97 + (i % 26)), id);
    return spent / 100;
  };
  for (let i = 0; i < 300; i++) d.mark(d.text(`b${i * 9}`).indexOf('Petr stojí'), 'Petr', `b${i * 9}`);
  d.refresh();
  const [beside, inside, again] = [cost('b1000'), cost('b900'), cost('b900')];
  // (Measured: 0.2 ms beside the marks, 0.4–0.7 ms in a paragraph with one, of ~17 ms a key takes here.)
  eq('900 marks: following them takes a small part of a key', [inside, beside, again].map((ms) => (ms < 4 ? 'fast' : ms)), ['fast', 'fast', 'fast']);
  eq('… and the marks stay', [d.p.notes[100].start, d.text('b900').slice(d.p.notes[100].start, d.p.notes[100].end)], [d.text('b900').indexOf('Petr stojí'), 'Petr']);
}

// ---- carry itself
eq('text written in the words: not told', carry(4, 9, 'slovo', 'Ano slovo', 'Ano slxovo'), null);
eq('the same words beside, no caret: both places are named', carry(2, 7, 'slovo', 'A slovo B', 'A slovo slovo B'), { start: 2, alt: 8, sure: false });
eq('… with the caret', [carry(2, 7, 'slovo', 'A slovo B', 'A slovo slovo B', () => 8)?.start, carry(2, 7, 'slovo', 'A slovo B', 'A slovo slovo B', () => 13)?.start], [8, 2]);

// ---- the app is wired as here
{
  const { readFileSync } = await import('node:fs');
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r/g, '');
  const at = (s: string) => main.indexOf(s);
  eq('main.ts: every edit moves the places, then they are sent after a pause', [at('markPlaces.edited(editor.replaying)') > 0, at('if (places) cloud.placesMoved();') > 0, at('    markPlaces.step();') > 0], [true, true, true]);
  eq('main.ts: another version put in', at('  markPlaces.arrived(p.blocks);\n  const now = editor.getBlocks();') > 0, true);
  eq('main.ts: a collaborator’s change', at('  markPlaces.look();\n  editor.applyExternal(') > 0 && at('if (markPlaces.remote(shared ? (k, block) => cloud.placeRecord(k, block) : null, keepHistory)) cloud.placesMoved();') > 0, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
