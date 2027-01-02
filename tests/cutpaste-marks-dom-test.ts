// A scene cut and pasted (#804) whose paragraphs have a ScriptNote, a citation and a mark of the breakdown on one of several
// same words (#805): after the cut, the paste, Zpět and Znovu each is on its own word – also when text was written before it
// in between, when a part of a paragraph was cut or pasted into, and at a collaborator's. The wiring of main.ts.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { CutTies } from '../src/editor';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { ScriptNotes } = await import('../src/scriptnotes');
const { Revisions } = await import('../src/revisions');
const { moveMarks } = await import('../src/anchormove');
const { MarkFollower } = await import('../src/markfollow');
const { cutTies, DeletedShots, pointedTo } = await import('../src/cutpaste');
const { newProject } = await import('../src/types');
const { addCite, addRef } = await import('../src/research');
const { addMark } = await import('../src/breakdowntags');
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
const div = () => document.body.appendChild(document.createElement('div'));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Which of the same words: told by the one after it. */
const NTH = ['jedna', 'dva', 'tri'];
const LINE = 'slovo jedna, slovo dva, slovo tri.';
const HEAD = 'INT. SLOVO JEDNA, SLOVO DVA, SLOVO TRI';
const START: Block[] = [
  { id: 's1', type: 'scene', text: HEAD },
  { id: 'a1', type: 'action', text: LINE },
  { id: 'a2', type: 'action', text: LINE },
  { id: 's2', type: 'scene', text: HEAD },
  { id: 'a3', type: 'action', text: LINE },
  { id: 'z', type: 'action', text: 'Konec.' },
];

class Device {
  p: Project = newProject([]);
  root = div();
  now = 0;
  /** The app's refresh follows every edit (else: edits come faster than it). */
  slow = true;
  clip: Record<string, string> = {};
  engine: InstanceType<typeof SyncEngine> | null = null;
  places = new MarkFollower({ project: () => this.p, text: (id) => this.ed.getBlock(id)?.text, caret: (id) => this.caret(id), history: () => ({ at: this.ed.historyAt, from: this.ed.historyFrom }) }, () => this.now);
  lost = new DeletedShots();
  ed: InstanceType<typeof ScriptEditor>;
  revisions: InstanceType<typeof Revisions>;
  notes: InstanceType<typeof ScriptNotes>;
  constructor() {
    this.root.contentEditable = 'true';
    this.ed = new ScriptEditor(this.root, {
      beforeStep: () => {
        this.revisions.track(this.ed.getBlocks());
        this.places.step();
      },
      beforeReplay: () => void this.revisions.track(this.ed.getBlocks()),
      change: () => {
        this.places.edited(this.ed.replaying);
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
        const rev = this.revisions.moveText(move);
        return {
          undo: (on) => (done.back(this.p, on), placed(on, move.was), void rev.undo(on)),
          redo: (on) => ((done = moveMarks(this.p, move, on)), placed(on), void rev.redo(on)),
        };
      },
      cutOut: (paras): CutTies =>
        cutTies({ project: () => this.p, revisions: this.revisions, shots: this.lost, shotSide: () => ({ undo: () => {}, redo: () => {} }), marked: () => {}, shotsBack: () => {} }, paras),
      pointedTo: (id) => pointedTo(this.p, id),
    });
    this.revisions = new Revisions({ editor: this.ed, paperWrap: div(), project: () => this.p, change: () => {} });
    this.notes = new ScriptNotes({ editor: this.ed, paperWrap: div(), panel: div(), project: () => this.p, change() {}, showPanel() {}, count() {} });
  }
  private caret(id: string) {
    const at = this.ed.selectionInfo();
    return at?.blockId === id && at.start === at.end ? at.start : undefined;
  }
  refresh() {
    this.places.look();
    this.p.blocks = this.ed.getBlocks();
    this.revisions.track(this.p.blocks);
    this.notes.refresh();
  }
  async load(p: Project) {
    this.p = p;
    this.ed.load(p.blocks);
    await settle();
    this.revisions.accept(p.blocks);
    this.refresh();
  }
  text(id: string) {
    return this.ed.getBlock(id)?.text;
  }
  /** A note, a citation and a breakdown mark on every one of the same words. */
  markAll() {
    const ref = addRef(this.p, { title: 'Kronika', authors: [], type: 'book' })!;
    this.p.bible.entities.push({ id: 'e1', kind: 'prop', name: 'Nůž', aliases: [], category: '', description: '', images: [] } as unknown as Project['bible']['entities'][number]);
    for (const b of START)
      for (const m of b.text.matchAll(/slovo(?= )/gi)) {
        const at = { blockId: b.id, start: m.index, end: m.index + 5, quote: m[0] };
        this.p.notes.push({ id: `n${this.p.notes.length}`, ...at, tag: 'tfix', text: 'Poznámka', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
        addCite(this.p, at, ref.id);
        addMark(this.p.bible, at, 'e1');
      }
    this.refresh();
  }
  /** Marks not on their word; those whose word is not in the script now are left out (`gone` = how many). */
  wrong() {
    const out: string[] = [];
    let gone = 0;
    for (const [kind, list] of [['note', this.p.notes], ['cite', this.p.research!.cites], ['mark', this.p.bible.marks!]] as const) {
      if (list.length !== 15) out.push(`${kind}s: ${list.length}`);
      list.forEach((m, i) => {
        // (In the order they were made: three in each paragraph.)
        const words = `${m.quote} ${m.quote === 'SLOVO' ? NTH[i % 3].toUpperCase() : NTH[i % 3]}`;
        const at = this.text(m.blockId)?.indexOf(words) ?? -1;
        if (at < 0) gone++;
        else if (m.start !== at || m.end !== at + 5) out.push(`${kind} ${words} in ${m.blockId}: ${m.start}–${m.end}, not ${at}`);
      });
    }
    return { out, gone };
  }
  select(from: [string, number], to = from) {
    const point = ([id, offset]: [string, number]): [Node, number] => {
      const el = this.ed.blockEl(id)!;
      const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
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
  private done() {
    if (this.slow) this.refresh();
  }
  cut(from: [string, number], to: [string, number]) {
    this.select(from, to);
    this.fire('cut');
  }
  paste(...at: [string, number]) {
    this.select(at);
    this.fire('paste');
  }
  private fire(type: 'cut' | 'paste') {
    if (type === 'cut') this.clip = {};
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (this.clip[t] = v), getData: (t: string) => (this.clip[t] ?? '').replace(/\n/g, '\r\n') } });
    this.root.dispatchEvent(ev);
    this.done();
  }
  /** Written at a place, as the browser does it; a step of its own. */
  type(id: string, at: number, text: string) {
    this.select([id, at]);
    const ev = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text });
    this.root.dispatchEvent(ev);
    if (!ev.defaultPrevented) {
      const el = this.ed.blockEl(id)!;
      const t = el.textContent ?? '';
      el.textContent = t.slice(0, at) + text + t.slice(at);
      this.select([id, at + text.length]);
      this.root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    (this.ed as unknown as { endBurst(): void }).endBurst();
    this.done();
  }
  enter() {
    this.root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    this.done();
  }
  undo() {
    this.ed.undo();
    this.done();
  }
  redo() {
    this.ed.redo();
    this.done();
  }
  share(id: number, from?: Device) {
    const e = (this.engine = new SyncEngine());
    e.doc.clientID = id;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    if (from) Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(from.engine!.doc), REMOTE_ORIGIN);
    else e.seed(this.p);
  }
  push(places = false) {
    this.engine!.pushBlocks(this.ed.getBlocks());
    if (places) this.places.release();
    this.engine!.pushData(this.p, undefined, (k) => this.places.hold(k));
    if (places) this.places.sent();
  }
  receive(o: Device) {
    this.push();
    Y.applyUpdate(this.engine!.doc, Y.encodeStateAsUpdate(o.engine!.doc, Y.encodeStateVector(this.engine!.doc)), REMOTE_ORIGIN);
    const p = this.engine!.read(this.p);
    this.places.look();
    this.ed.applyExternal(p.blocks, true, p.textMarks ?? []);
    this.p.notes = p.notes;
    this.p.research = p.research;
    this.p.bible = p.bible;
    this.places.remote((k, b) => this.engine!.placeRecord(k, b), true);
    this.refresh();
  }
}

/** Both take in what the other one has, as they do all the time. */
const both = (x: Device, y: Device) => (y.receive(x), x.receive(y));
type Act = (d: Device) => void;
const L = LINE.length;
const MOVES: [string, Act, Act][] = [
  ['the scene cut to its end, pasted at the end', (d) => d.cut(['s1', 0], ['a2', L]), (d) => d.paste('z', 6)],
  ['the scene cut up to the next one, pasted above another', (d) => d.cut(['s1', 0], ['s2', 0]), (d) => d.paste('a3', 0)],
  ['the scene cut and pasted right back', (d) => d.cut(['s1', 0], ['s2', 0]), (d) => d.paste('s1', 0)],
  ['a heading alone, back to its place', (d) => d.cut(['s1', 0], ['s1', HEAD.length]), (d) => d.paste('s1', 0)],
  ['a line cut, pasted above another one', (d) => d.cut(['a1', 0], ['a2', 0]), (d) => d.paste('a3', 0)],
  ['a line cut, pasted right back', (d) => d.cut(['a1', 0], ['a2', 0]), (d) => d.paste('a2', 0)],
  ['cut into the middle of a paragraph', (d) => d.cut(['s1', 0], ['a2', 13]), (d) => d.paste('z', 6)],
  ['cut into the middle of a paragraph, after one of the words', (d) => d.cut(['a1', 0], ['a2', 19]), (d) => d.paste('a3', 0)],
  ['cut from the middle of a paragraph', (d) => d.cut(['a1', 13], ['s2', 0]), (d) => d.paste('z', 6)],
  ['the scene pasted into the middle of a paragraph', (d) => d.cut(['s1', 0], ['a2', L]), (d) => d.paste('a3', 13)],
];
const FIRST: Act = (d) => d.type('a1', 0, 'Ráno ');
const LAST: Act = (d) => d.type('a1', 0, 'Večer ');

const d = new Device();
const fresh = async (x = d) => {
  await x.load(newProject(clone(START)));
  x.markAll();
};
await fresh();
eq('at the start every mark is on its word', d.wrong(), { out: [], gone: 0 });

for (const [name, cut, paste] of MOVES)
  for (const typed of [false, true])
    for (const slow of [true, false]) {
      d.slow = true;
      await fresh();
      d.slow = slow;
      const wrong: string[] = [];
      const seen: number[] = [];
      const look = (what: string, gone?: number) => {
        const w = d.wrong();
        if (w.out.length) wrong.push(`${what}: ${w.out[0]} (${w.out.length})`);
        if (gone !== undefined && w.gone !== gone) wrong.push(`${what}: ${w.gone} without their word, not ${gone}`);
        return w.gone;
      };
      // (Written into the line only where it is moved whole: else it is a new text.)
      const acts: [string, Act][] = [...(typed ? [['written before', FIRST] as [string, Act]] : []), ['cut', cut], ['pasted', paste], ...(typed && d.ed.getBlock('a1') ? [['written after', LAST] as [string, Act]] : [])];
      seen.push(look('start', 0));
      for (const [what, act] of acts) {
        act(d);
        seen.push(look(what));
      }
      for (const round of ['1st', '2nd']) {
        for (let i = acts.length; i > 0; i--) {
          d.undo();
          look(`${round} Zpět of ${acts[i - 1][0]}`, seen[i - 1]);
        }
        eq(`${name}${typed ? ', written into' : ''}${slow ? '' : ', at once'}: ${round} time all taken back: the script as at the start`, d.ed.getBlocks().map((b) => [b.id, b.text]), START.map((b) => [b.id, b.text]));
        for (let i = 0; i < acts.length; i++) {
          d.redo();
          look(`${round} Znovu of ${acts[i][0]}`, seen[i + 1]);
        }
      }
      d.slow = true;
      d.refresh();
      eq('… every mark on its word all the time', wrong.slice(0, 4), []);
      // What was cut whole is back with all its marks.
      const part = /middle/.test(name);
      if (!part) eq('… and none of them lost after the paste', seen[acts.length], 0);
    }

// ---- a collaborator: both have every mark on its word, with the same places in the document. The places are written after a
// pause (D-285): until then the text alone cannot tell the collaborator which of the same words came back.
{
  const e = new Device();
  for (const [name, cut, paste] of MOVES)
    for (const [c1, c2, pause] of [[1, 2, true], [2, 1, true], [1, 2, false], [2, 1, false]] as const) {
      await fresh();
      d.share(c1);
      await e.load(clone(d.p));
      e.share(c2, d);
      both(d, e);
      const wrong: string[] = [];
      const steps: [string, Act][] = [['written before', FIRST], ['cut', cut], ['pasted', paste], ['Zpět', (x) => x.undo()], ['Zpět twice', (x) => x.undo()], ['Znovu', (x) => x.redo()], ['Znovu twice', (x) => x.redo()]];
      for (const [what, act] of steps) {
        act(d);
        if (pause) d.now += 6_000;
        d.push(pause);
        both(d, e);
        const [a, b] = [d.wrong(), e.wrong()];
        if (a.out.length) wrong.push(`${what}, here: ${a.out[0]} (${a.out.length})`);
        if (pause && b.out.length) wrong.push(`${what}, the collaborator: ${b.out[0]} (${b.out.length})`);
        if (a.gone !== b.gone) wrong.push(`${what}: without their word ${a.gone} here, ${b.gone} there`);
      }
      for (let i = 0; i < 4; i++)
        for (const [x, y] of [[d, e], [e, d]]) {
          x.now += 6_000;
          x.push(true);
          y.receive(x);
        }
      if (d.wrong().out.length || e.wrong().out.length) wrong.push(`after the pause: ${[...d.wrong().out, ...e.wrong().out][0]}`);
      const where = (x: Device) => [x.p.notes, x.p.research!.cites, x.p.bible.marks!].map((l) => l.map((m) => `${m.id} ${m.blockId} ${m.start}`).sort());
      if (JSON.stringify(where(d)) !== JSON.stringify(where(e))) wrong.push('the places differ');
      eq(`shared, clients ${c1} ${c2}${pause ? '' : ', one step right after another'}: ${name}`, wrong.slice(0, 4), []);
    }
}

// ---- a mark on more words, cut in two: Zpět gives it back whole
{
  await fresh();
  const long = { start: 13, end: 22, quote: 'slovo dva' };
  Object.assign(d.p.notes[7], long);
  d.p.research!.cites[7] = { ...d.p.research!.cites[7], ...long };
  d.p.bible.marks![7] = { ...d.p.bible.marks![7], ...long };
  d.refresh();
  const at = () => [d.p.notes[7], d.p.research!.cites[7], d.p.bible.marks![7]].map((m) => `${m.start}–${m.end} ${m.quote}`);
  d.cut(['a1', 0], ['a2', 19]);
  for (const what of ['Zpět', 'Zpět after Znovu']) {
    d.undo();
    eq(`a mark on more words, one of them cut: ${what} gives it back whole`, at(), Array(3).fill('13–22 slovo dva'));
    d.redo();
  }
}

// ---- a collaborator writes before the word and after it, then Zpět and Znovu of the step
{
  const e = new Device();
  const steps: [string, Act][] = [
    ['cut into the middle of the paragraph', (x) => x.cut(['a1', 0], ['a2', 13])],
    ['Enter over a word further in it', (x) => (x.select(['a2', 26], ['a2', 31]), x.enter())],
  ];
  for (const [name, act] of steps)
    for (const [before, after] of [['Včera večer ', ' tam'], ['Ó ', ' tam u lesa, kde stál dům'], ['', ' tam'], ['Včera večer ', '']]) {
      await fresh();
      d.share(1);
      await e.load(clone(d.p));
      e.share(2, d);
      both(d, e);
      act(d);
      d.now += 6_000;
      d.push(true);
      both(d, e);
      if (after) e.type('a2', e.text('a2')!.indexOf('dva') + 3, after);
      if (before) e.type('a2', 0, before);
      e.now += 6_000;
      e.push(true);
      both(e, d);
      const wrong: string[] = [];
      const look = (what: string) => {
        const at = d.text('a2')!.indexOf('slovo dva');
        // (The marks on the middle one of the same words.)
        for (const [kind, m] of [['note', d.p.notes[7]], ['cite', d.p.research!.cites[7]], ['mark', d.p.bible.marks![7]]] as const) if (m.blockId !== 'a2' || m.start !== at) wrong.push(`${what}: ${kind} ${m.blockId} ${m.start}, not ${at}`);
        if (!d.text('a2')!.includes(before) || !d.text('a2')!.includes(`dva${after}`)) wrong.push(`${what}: ${d.text('a2')}`);
      };
      look('the collaborator wrote');
      d.undo();
      look('Zpět');
      // (Written on both sides: the cut is not taken back, D-140.)
      if (name.startsWith('cut') && d.text('a2')!.includes('slovo jedna') !== !(before && after)) wrong.push(`Zpět: ${d.text('a2')}`);
      d.redo();
      // (Znovu of Enter over a collaborator's two edits: as without the cut and paste.)
      if (name.startsWith('cut')) {
        look('Znovu');
        d.undo();
        look('Zpět again');
      }
      eq(`${name}, a collaborator wrote „${before}“ before and „${after}“ after`, wrong.slice(0, 4), []);
    }
}

// ---- … and on both sides of a word further in what stayed: the step is taken back, the marks go with the word
{
  const e = new Device();
  await fresh();
  d.share(1);
  await e.load(clone(d.p));
  e.share(2, d);
  both(d, e);
  d.cut(['a1', 0], ['a2', 13]);
  d.now += 6_000;
  d.push(true);
  both(d, e);
  e.type('a2', e.text('a2')!.indexOf('tri') + 3, ' a potom ještě jedno slovo navíc');
  e.type('a2', e.text('a2')!.indexOf('dva') + 3, ', slovo tam'); // (one more of the same words, where the marked one was)
  e.now += 6_000;
  e.push(true);
  both(e, d);
  const look = (what: string, begin: string) => {
    const t = d.text('a2')!;
    const at = t.indexOf('slovo tri');
    eq(`a collaborator wrote on both sides of a word that stayed: ${what}`, [t, d.p.notes[8].start, d.p.research!.cites[8].start, d.p.bible.marks![8].start], [`${begin}slovo dva, slovo tam, slovo tri a potom ještě jedno slovo navíc.`, at, at, at]);
  };
  look('before', '');
  d.undo();
  look('Zpět', 'slovo jedna, ');
  d.redo();
  look('Znovu', '');
  d.undo();
  look('Zpět again', 'slovo jedna, ');

  // Before the cut words, and after Zpět at the end: Znovu.
  await fresh();
  d.share(1);
  await e.load(clone(d.p));
  e.share(2, d);
  const send = (x: Device, y: Device) => {
    x.now += 6_000;
    x.push(true);
    both(x, y);
  };
  both(d, e);
  d.cut(['a1', 0], ['a2', 13]);
  send(d, e);
  e.type('a2', 0, 'Včera večer ');
  send(e, d);
  d.undo();
  send(d, e);
  e.type('a2', e.text('a2')!.length, ' Tma.');
  send(e, d);
  const at = () => [d.text('a2')!.indexOf('slovo tri'), d.p.notes[8].start, d.p.research!.cites[8].start, d.p.bible.marks![8].start];
  eq('written before the cut words, after Zpět at the end', new Set(at()).size, 1);
  d.redo();
  eq('… Znovu', [d.text('a2'), new Set(at()).size], ['Včera večer slovo dva, slovo tri. Tma.', 1]);
  d.undo();
  eq('… Zpět', [d.text('a2'), new Set(at()).size], ['Včera večer slovo jedna, slovo dva, slovo tri. Tma.', 1]);

  // Before the cut words, and after Znovu on both sides of the word: Zpět again.
  const start = async () => {
    await fresh();
    d.share(1);
    await e.load(clone(d.p));
    e.share(2, d);
    both(d, e);
    d.cut(['a1', 0], ['a2', 13]);
    send(d, e);
  };
  await start();
  e.type('a2', 0, 'Včera večer ');
  send(e, d);
  d.undo();
  d.redo();
  send(d, e);
  e.type('a2', e.text('a2')!.indexOf('dva') + 3, ' tam u lesa, kde stál dům');
  send(e, d);
  e.type('a2', e.text('a2')!.indexOf('tri') + 3, ' navíc');
  send(e, d);
  d.undo();
  eq('written before the cut words, after Znovu on both sides: Zpět', [d.text('a2'), new Set(at()).size], ['Včera večer slovo jedna, slovo dva tam u lesa, kde stál dům, slovo tri navíc.', 1]);

  // … and one more of the same words, right where the marked one was before.
  await start();
  e.type('a2', 0, 'Včera ');
  send(e, d);
  d.undo();
  d.redo();
  send(d, e);
  e.type('a2', e.text('a2')!.indexOf('dva') + 3, ', slovo tam');
  send(e, d);
  d.undo();
  eq('… one more of the same words there: Zpět', [d.text('a2'), new Set(at()).size], ['Včera slovo jedna, slovo dva, slovo tam, slovo tri.', 1]);

  // A mark the collaborator made on what they wrote: it stays there, though the same word comes back.
  await start();
  e.type('a2', 0, 'jedna, ');
  e.p.notes = [...e.p.notes, { ...e.p.notes[8], id: 'new', start: 0, end: 5, quote: 'jedna' }];
  e.refresh();
  send(e, d);
  d.undo();
  const made = d.p.notes.find((n) => n.id === 'new');
  eq('a mark made on a word written since: Zpět leaves it there', [d.text('a2'), made?.start], ['jedna, slovo jedna, slovo dva, slovo tri.', 0]);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
