// A paragraph that went from the script whole and is back (#835) has the marks of revisions it had: by Zpět / Znovu, by
// „Obnovit scénu“, from the stash – in both modes, before the app's refresh or after it, and after the file is saved and
// opened. The real ScriptEditor, Revisions and StashView with the wiring of main.ts.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { CutTies } from '../src/editor';
import type { Block, BlockRevision, PageLock, Project } from '../src/types';
import { cpuMs } from './cputime';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { Revisions } = await import('../src/revisions');
const revs = await import('../src/revisions');
const { StashView } = await import('../src/stashview');
const { cutTies, DeletedShots } = await import('../src/cutpaste');
const { newProject, normalizeProject } = await import('../src/types');
const { deleteScene, getScenes } = await import('../src/scenes');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const div = () => document.body.appendChild(document.createElement('div'));
type Marks = Record<string, BlockRevision>;

let p: Project = newProject([]);
let dirty = false;
const root = div();
root.contentEditable = 'true';
const ed = new ScriptEditor(root, {
  change: () => (dirty = true),
  caret: () => {},
  // As main.ts.
  beforeStep: () => void (dirty && revisions.track(ed.getBlocks())),
  beforeReplay: () => void (dirty && revisions.track(ed.getBlocks())),
  textMoved: (move) => {
    const rev = revisions.moveText(move);
    return { undo: (on) => void rev.undo(on), redo: (on) => void rev.redo(on) };
  },
  cutOut: (paras): CutTies => cutTies({ project: () => p, revisions, shots: new DeletedShots(), shotSide: () => ({ undo: () => {}, redo: () => {} }), marked: () => {}, shotsBack: () => {} }, paras),
});
const revisions = new Revisions({ editor: ed, paperWrap: div(), project: () => p, change: () => {} });
const refresh = () => {
  p.blocks = ed.getBlocks();
  if (dirty) revisions.track(p.blocks);
  else revisions.accept(p.blocks);
  dirty = false;
};
const panel = div();
const view: InstanceType<typeof StashView> = new StashView(panel, {
  editor: ed,
  project: () => p,
  revisions,
  refused: () => false,
  readOnly: () => false,
  sync: refresh,
  changed: () => view.refresh(),
  say: () => {},
  showPanel: () => {},
  restoreCaret: () => {},
  showScript: () => {},
});

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const SCRIPT: Block[] = [
  B('s1', 'scene', 'INT. BYT - DEN'),
  B('a', 'action', 'Petr vaří. Jana spí.'),
  B('b', 'action', 'Venku prší a hřmí.'),
  B('c', 'action', 'Zvoní telefon. Nikdo ho nebere.'),
  B('s2', 'scene', 'EXT. KUCHYNĚ - NOC'),
  B('d', 'action', 'Tma.'),
  B('n', 'note', 'Ověřit počasí.'),
  B('h1', 'character', 'PETR'),
  B('h2', 'dialogue', 'Kde jsi byla?'),
  { ...B('h3', 'character', 'JANA'), dual: 1 },
  B('h4', 'dialogue', 'Venku.'),
  B('s3', 'scene', 'INT. SKLEP - NOC'),
  B('e', 'action', 'Konec příběhu.'),
];
const OLD: Marks = {
  a: { m: [[0, 4, 'r1'], [11, 15, 'r2']], l: 'r1' },
  b: { m: [[6, 10, 'r2']] },
  c: { m: [[0, 6, 'r2'], [21, 31, 'r1']] },
  s2: { m: [[5, 12, 'r1']], l: 'r2' },
  d: { m: [], l: 'r1' },
  h2: { m: [[0, 4, 'r2']] },
  h4: { m: [[0, 6, 'r1']], l: 'r2' },
  e: { m: [[0, 5, 'r1']] },
};
const show = async (q: Project) => {
  p = q;
  ed.load(p.blocks);
  await settle();
  dirty = false;
  view.load();
  refresh();
};
/** `on` = the revision mode is on, writing r3. */
const load = async (on: boolean, blocks = SCRIPT, marks = OLD, lock?: PageLock) => {
  const q = newProject(clone(blocks));
  q.revisions = { active: on, current: 'r3', list: ['r1', 'r2', 'r3'].map((id, i) => ({ id, name: id, date: '', colorIndex: i + 1, locked: i < 2 })), marks: clone(marks) };
  if (lock) q.pageLock = clone(lock);
  await show(q);
};
/** Saved and opened again. */
const reopen = async () => {
  refresh();
  await show(normalizeProject(JSON.parse(JSON.stringify({ ...p, blocks: ed.getBlocks() }))));
};
const look = (br: BlockRevision | undefined) => (br ? `${[...br.m].sort((x, y) => x[0] - y[0]).map((x) => x.join('-')).join(' ')}${br.l ? ` *${br.l}` : ''}` : '');
/** The script with the marks of every paragraph. */
const now = (q = p, blocks = ed.getBlocks()) => blocks.map((x) => `${x.id} ${x.text}|${look(q.revisions.marks[x.id])}`);
const of = (...ids: string[]) => now().filter((x) => ids.includes(x.split(' ')[0]));
const same = (name: string, a: string[], b: string[]) => eq(name, a.filter((x) => !b.includes(x)).concat(b.filter((x) => !a.includes(x)).map((x) => `(missing) ${x}`), a.length === b.length && a.join() !== b.join() && a.every((x) => b.includes(x)) ? ['order'] : []), []);

/** The script, or the small document of an item of the stash. */
let field: HTMLElement = root;
const point = (id: string, offset: number): [Node, number] => {
  const el = field.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let rest = offset;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el, 0];
};
const select = (id: string, from: number, toId = id, to = from) => {
  field.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
const input = (inputType: string, data: string | null = null) => field.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data }));
const del = () => input('deleteContentBackward');
const clip: Record<string, string> = {};
const clipboard = (kind: 'cut' | 'paste') => {
  const ev = new Event(kind, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => clip[t] ?? '', setData: (t: string, v: string) => void (clip[t] = v) } });
  field.dispatchEvent(ev);
};
const paste = (text: string) => {
  for (const k of Object.keys(clip)) delete clip[k];
  clip['text/plain'] = text;
  clipboard('paste');
};
const type = (id: string, at: number, text: string) => {
  select(id, at);
  input('insertText', text);
  const [n, o] = point(id, at);
  n.nodeValue = (n.nodeValue ?? '').slice(0, o) + text + (n.nodeValue ?? '').slice(o);
  root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
};
const all = () => {
  const l = ed.getBlocks();
  const z = l[l.length - 1];
  select(l[0].id, 0, z.id, z.text.length);
};
const removeScene = (id: string) => {
  const bl = ed.getBlocks();
  ed.replaceBlocks(deleteScene(bl, getScenes(bl).find((s) => s.id === id)!.index));
};
const take = (id: string, from = 0, toId = id, to = from) => (select(id, from, toId, to), view.take());
const item = () => p.stash!.items[p.stash!.items.length - 1].id;
type Doc = { editor: InstanceType<typeof ScriptEditor>; root: HTMLElement };
/** The small document of the last item opened, written into and closed. */
const inDoc = (f: (doc: Doc['editor']) => void) => {
  const v = view as unknown as { openDoc(id: string): void; doc: Doc };
  v.openDoc(item());
  field = v.doc.root;
  try {
    f(v.doc.editor);
  } finally {
    field = root;
  }
  view.endTyping();
};
const backToEnd = () => (select('e', p.blocks.find((b) => b.id === 'e')!.text.length), view.returnItem(item()));

/** The edits, all taken back, made again, taken back – in both modes, with the app's refresh after every step or only at the end. */
const both = async (name: string, edits: (() => void)[], blocks = SCRIPT, marks = OLD, stays = false) => {
  for (const on of [false, true])
    for (const slow of [true, false]) {
      const m = `${name} (${on ? 'the revision mode' : 'the mode off'}${slow ? '' : ', at once'})`;
      const step = (f: () => void) => (f(), slow && refresh());
      await load(on, blocks, marks);
      const start = now();
      const states = [start];
      for (const f of edits) (step(f), states.push(now()));
      refresh();
      const done = now();
      eq(`${m}: something went`, done.join() === start.join(), stays);
      for (const i of edits.keys()) {
        step(() => ed.undo());
        if (slow && i < edits.length - 1) same(`${m}, Zpět ${i + 1}×`, now(), states[edits.length - 1 - i]);
      }
      refresh();
      same(`${m}, Zpět: exactly as before`, now(), start);
      for (const i of edits.keys()) {
        step(() => ed.redo());
        if (slow && i < edits.length - 1) same(`${m}, Znovu ${i + 1}×`, now(), states[i + 1]);
      }
      refresh();
      same(`${m}, Znovu: exactly as after`, now(), done);
      for (const _ of edits) step(() => ed.undo());
      await reopen();
      same(`${m}, Zpět, saved and opened`, now(), start);
    }
};

// ---- Zpět / Znovu: the ways of the issue
await both('from the middle of one paragraph to the middle of the third, deleted', [() => (select('a', 5, 'c', 9), del())]);
await both('… replaced by a letter', [() => (select('a', 5, 'c', 9), input('insertText', 'X'))]);
await both('… replaced by Enter', [() => (select('a', 5, 'c', 9), input('insertParagraph'))]);
await both('… replaced by a pasted word', [() => (select('a', 5, 'c', 9), paste('slovo'))]);
await both('… replaced by pasted paragraphs', [() => (select('a', 5, 'c', 9), paste('EXT. LES - NOC\n\nTicho.'))]);
await both('… up to the end of the third, replaced by pasted paragraphs', [() => (select('a', 5, 'c', 31), paste('EXT. LES - NOC\n\nTicho.'))]);
await both('all of the script deleted', [() => (all(), del())]);
await both('a scene deleted in the panel', [() => removeScene('s2')]);
await both('a scene left out', [() => view.omit('s2')]);
await both('a paragraph put into the stash', [() => take('b')]);
await both('a part of a paragraph put into the stash', [() => take('c', 3, 'c', 25)]);
await both('from the middle of one paragraph to the middle of the third, into the stash', [() => take('a', 5, 'c', 9)]);
await both('cut out', [() => (select('a', 5, 'c', 9), clipboard('cut'))]);

// ---- a word inside a paragraph (#846)
/** A part of one paragraph replaced as the browser does it. */
const change = (id: string, from: number, to: number, text = '') => {
  select(id, from, id, to);
  const inputType = text ? 'insertText' : 'deleteContentBackward';
  const ev = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data: text || null });
  root.dispatchEvent(ev);
  if (ev.defaultPrevented) return;
  const el = ed.blockEl(id)!;
  const t = el.textContent ?? '';
  el.textContent = t.slice(0, from) + text + t.slice(to);
  select(id, from + text.length);
  root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data: text || null }));
};
const pause = () => (ed as unknown as { endBurst(): void }).endBurst();
const own = (f: () => void) => () => (pause(), f());
await both('a coloured word deleted', [own(() => change('b', 6, 11))]);
await both('… rewritten', [own(() => change('b', 6, 10, 'sněží'))]);
await both('… two colours at once', [own(() => change('a', 2, 15))]);
await both('… all of the text of a paragraph', [own(() => change('c', 0, 31))]);
await both('… after writing in the same paragraph, and another one after it', [own(() => change('c', 14, 14, ' dlouho')), own(() => change('c', 0, 7)), own(() => change('c', 20, 25)), own(() => change('c', 3, 3, 'X'))]);
await both('… then the paragraph is split and joined', [own(() => change('a', 0, 5)), own(() => (select('a', 4), input('insertParagraph'))), own(() => change('b', 6, 11))]);
{
  // Marked by hand between the steps.
  for (const on of [false, true]) {
    await load(on);
    const mark = () => {
      refresh();
      const { applyRevStep, revStep } = revs;
      const s = revisions.here(() => revStep(p, ['d'], () => void (p.revisions.marks.d = { m: [[0, 3, 'r3']] })))!;
      const run = (dir: 'undo' | 'redo') => void skipped.push(revisions.here(() => applyRevStep(p, s, dir)));
      ed.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
    };
    const skipped: string[] = [];
    const states = [now()];
    for (const f of [mark, own(() => change('d', 0, 4)), own(() => change('b', 6, 11))]) (f(), refresh(), states.push(now()));
    for (const i of [2, 1, 0]) (ed.undo(), refresh(), same(`marked by hand, then deleted, Zpět to ${i} (${on})`, now(), states[i]));
    for (const i of [1, 2, 3]) (ed.redo(), refresh(), same(`… Znovu to ${i} (${on})`, now(), states[i]));
    eq(`… no step is skipped (${on})`, skipped, ['applied', 'applied']);
  }
}
{
  // A collaborator writes before the word meanwhile, and marks what it wrote.
  for (const on of [false, true]) {
    await load(on);
    pause();
    change('b', 6, 11);
    refresh();
    const line = p.revisions.marks.b?.l;
    ed.applyExternal(ed.getBlocks().map((x) => (x.id === 'b' ? { ...x, text: `Tma. ${x.text}` } : x)), true, []);
    p.revisions.marks.b = { m: [[0, 4, 'r1']], ...(line ? { l: line } : {}) };
    refresh();
    ed.undo();
    refresh();
    eq(`a collaborator wrote before a deleted word, Zpět: both have their colours (${on})`, of('b'), ['b Tma. Venku prší a hřmí.|0-4-r1 11-15-r2']);
  }
}

/** `f` with the mode on and off, the script as loaded. */
const inBoth = async (f: (on: boolean) => void | Promise<void>) => {
  for (const on of [false, true]) {
    await load(on);
    await f(on);
  }
};
await inBoth((on) => {
  // A step forgotten again in between (an empty footnote, a colour picked back).
  const start = now();
  pause();
  change('b', 6, 11);
  refresh();
  const gone = now();
  const side = { undo: () => {}, redo: () => {} };
  ed.recordSide(side);
  ed.dropSide(side);
  ed.undo();
  refresh();
  same(`a step forgotten after the deletion, Zpět (${on})`, now(), start);
  ed.redo();
  refresh();
  same(`… Znovu (${on})`, now(), gone);
});
{
  // … a word written with the mode on, the step forgotten, the mode off: Znovu gives the word its colour.
  await load(true);
  pause();
  change('b', 0, 0, 'Dnes ');
  refresh();
  const side = { undo: () => {}, redo: () => {} };
  ed.recordSide(side);
  ed.dropSide(side);
  p.revisions.active = false;
  const end = now();
  ed.undo();
  refresh();
  ed.redo();
  refresh();
  same('a word written with the mode on, a step forgotten, the mode off, Zpět and Znovu', now(), end);
}
{
  // A step that cannot be taken back (a collaborator wrote there) is left out: the states after it stay right.
  await load(false);
  pause();
  change('a', 0, 4, 'Karel');
  refresh();
  pause();
  change('b', 6, 11);
  refresh();
  ed.applyExternal(ed.getBlocks().map((x) => (x.id === 'a' ? { ...x, text: x.text.replace('Karel', 'Karolína') } : x)), true, []);
  refresh();
  const left = of('b');
  ed.undo();
  refresh();
  const back = of('b');
  ed.undo();
  refresh();
  ed.redo();
  refresh();
  const again = of('b');
  ed.undo();
  refresh();
  eq('a step left out, Znovu and Zpět of the next one: the colours are right', [ed.getBlocks()[1].text.startsWith('Karolína'), back, again, of('b')], [true, ['b Venku prší a hřmí.|6-10-r2'], left, ['b Venku prší a hřmí.|6-10-r2']]);
}
await inBoth((on) => {
  // Zpět at once, Znovu and Zpět later.
  const start = now();
  pause();
  change('b', 6, 11);
  ed.undo();
  refresh();
  same(`deleted, Zpět at once (${on})`, now(), start);
  ed.redo();
  refresh();
  ed.undo();
  refresh();
  same(`… Znovu and Zpět later (${on})`, now(), start);
  pause();
  change('b', 0, 0, 'A');
  refresh();
  pause();
  change('b', 7, 7, 'velmi ');
  ed.undo();
  refresh();
  ed.redo();
  refresh();
  eq(`a word written, Zpět at once, Znovu: its colour (${on})`, of('b'), [`b AVenku velmi prší a hřmí.|${on ? '0-1-r3 7-13-r3 ' : ''}13-17-r2`]);
});
await inBoth((on) => {
  // Marked by hand, then deleted; both taken back at once.
  const start = now();
  const said: string[] = [];
  const s = revisions.here(() => revs.revStep(p, ['b'], () => void p.revisions.marks.b.m.unshift([0, 5, 'r3'])))!;
  const run = (dir: 'undo' | 'redo') => void said.push(revisions.here(() => revs.applyRevStep(p, s, dir)));
  ed.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  refresh();
  pause();
  change('b', 6, 11);
  refresh();
  const end = now();
  ed.undo();
  ed.undo();
  refresh();
  same(`marked by hand and deleted, Zpět twice at once (${on})`, now(), start);
  ed.redo();
  ed.redo();
  refresh();
  same(`… Znovu twice at once (${on})`, now(), end);
  eq(`… nothing skipped (${on})`, said, ['applied', 'applied']);
});
await inBoth((on) => {
  // A collaborator only changes a colour, between two places taken back at once.
  pause();
  change('b', 0, 5, 'Doma');
  refresh();
  pause();
  change('b', 12, 16, 'sněží');
  refresh();
  const line = p.revisions.marks.b.l;
  p.revisions.marks.b = { m: p.revisions.marks.b.m.map(([x, y, r]) => [x, y, r === 'r2' ? 'r1' : r]), ...(line ? { l: line } : {}) };
  ed.undo();
  ed.undo();
  refresh();
  eq(`a collaborator changed a colour meanwhile, Zpět twice: it stays (${on})`, of('b'), ['b Venku prší a hřmí.|6-10-r1']);
});
await inBoth((on) => {
  // After Zpět something else is done: the steps that are gone say nothing.
  const start = now();
  pause();
  change('b', 6, 11);
  refresh();
  ed.undo();
  refresh();
  pause();
  change('c', 3, 3, 'X');
  refresh();
  pause();
  change('b', 0, 6);
  refresh();
  ed.undo();
  ed.undo();
  refresh();
  same(`another edit after Zpět, Zpět twice (${on})`, now(), start);
});

// ---- … and those it does not name
const PIC: Block[] = [...SCRIPT.slice(0, 2), { ...B('i', 'image', 'Mapa města'), img: { src: 'x1', w: 60 } as unknown as Block['img'] }, ...SCRIPT.slice(2)];
const PICS: Marks = { ...OLD, i: { m: [[0, 4, 'r1']], l: 'r2' } };
await both('a picture between the paragraphs', [() => (select('a', 5, 'b', 9), del())], PIC, PICS);
await both('from the middle of a paragraph into the caption of a picture', [() => (select('a', 5, 'i', 6), del())], PIC, PICS);
await both('… replaced by a letter', [() => (select('a', 5, 'i', 6), input('insertText', 'X'))], PIC, PICS);
await both('… replaced by Enter', [() => (select('a', 5, 'i', 6), input('insertParagraph'))], PIC, PICS);
await both('from the caption into the next paragraph', [() => (select('i', 4, 'b', 9), del())], PIC, PICS);
await both('… Enter', [() => (select('i', 4, 'b', 9), input('insertParagraph'))], PIC, PICS);
await both('… a pasted word', [() => (select('i', 4, 'b', 9), paste('slovo'))], PIC, PICS);
await both('a whole picture and a part of the next paragraph', [() => (select('i', 0, 'b', 9), del())], PIC, PICS);
await both('… cut out', [() => (select('i', 0, 'b', 9), clipboard('cut'))], PIC, PICS);
await both('a working note with its paragraphs', [() => (select('d', 1, 'h1', 2), del())]);
await both('a dual dialogue', [() => (select('n', 3, 's3', 5), del())]);
await both('two scenes deleted one after another', [() => removeScene('s2'), () => removeScene('s1')]);
await both('a scene deleted, a word written elsewhere', [() => removeScene('s2'), () => type('e', 5, ' celého')]);
await both('a word written in a paragraph, then it goes with others', [() => type('b', 5, ' hodně'), () => (select('a', 5, 'c', 9), del())]);
await both('a word written in a paragraph, then it goes into the stash', [() => type('b', 5, ' hodně'), () => take('b')]);
await both('… and it is cut out with the next one', [() => type('b', 5, ' hodně'), () => (select('b', 0, 'c', 31), clipboard('cut'))]);
await both('… in the heading and in a paragraph, then the scene is left out', [() => type('s2', 12, ' PETRA'), () => type('d', 3, ' tmoucí'), () => view.omit('s2')]);
await both('split, then a part of it gone', [() => (select('b', 6), input('insertParagraph')), () => (select('a', 5, 'c', 9), del())]);
await both('new paragraphs pasted, then deleted', [() => (select('e', 14), paste('EXT. LES - NOC\n\nTicho.\n\nSova houká.')), () => (all(), del())]);
await both('a scene left out and restored', [() => view.omit('s2'), () => view.unomit('s2')], SCRIPT, OLD, true);
await both('put into the stash and back into the middle of a paragraph', [() => take('a', 5, 'c', 9), () => (select('e', 5), view.returnItem(item()))]);
await both('put into the stash, the item deleted', [() => take('a', 5, 'c', 9), () => (view as unknown as { remove(id: string, del: HTMLElement): void }).remove(item(), panel)]);
await both('put into the stash with a part of a caption', [() => take('a', 5, 'i', 6)], PIC, PICS);
await both('from the middle of a paragraph into the caption, cut out', [() => (select('a', 5, 'i', 6), clipboard('cut'))], PIC, PICS);
await both('put into the stash and back elsewhere', [() => take('a', 5, 'c', 9), () => (select('e', 14), view.returnItem(item()))]);

// ---- the locked pages keep their numbers and starts
{
  const lock: PageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 's2', o: 0, p: 2 }, { b: 'h2', o: 5, p: 3 }, { b: 's3', o: 0, p: 4 }] };
  for (const on of [false, true])
    for (const slow of [true, false]) {
      await load(on, SCRIPT, OLD, lock);
      const start = now();
      removeScene('s2');
      if (slow) refresh();
      ed.undo();
      refresh();
      same(`locked pages, a scene deleted, Zpět (${on ? 'the revision mode' : 'the mode off'}${slow ? '' : ', at once'})`, now(), start);
      eq('… the pages begin where they did', p.pageLock, lock);
    }
}

// ---- back from the stash: the marks it was put aside with, also after the project was closed
for (const on of [false, true]) {
  const m = on ? ' (the revision mode)' : ' (the mode off)';
  await load(on);
  const start = now();
  view.omit('s2');
  refresh();
  await reopen();
  view.unomit('s2');
  refresh();
  same(`a scene restored after the project was closed${m}`, now(), start);
  await reopen();
  same('… saved and opened', now(), start);
  eq('… nothing is left behind', Object.keys(p.revisions.marks).filter((k) => k.includes(':')), []);

  await load(on);
  take('b');
  refresh();
  await reopen();
  select('e', 14);
  view.returnItem(item());
  refresh();
  eq(`a paragraph returned elsewhere after the project was closed${m}`, [of('b'), now().length], [['b Venku prší a hřmí.|6-10-r2'], SCRIPT.length]);

  // A part of a paragraph: its words have their colours, in a paragraph of its own.
  await load(on);
  take('c', 0, 'c', 9);
  refresh();
  await reopen();
  select('e', 14);
  view.returnItem(item());
  refresh();
  eq(`a part returned${m}`, now().slice(-1)[0].split(' ').slice(1).join(' '), 'Zvoní tel|0-6-r2');

  await load(on);
  take('c', 3, 'c', 25);
  refresh();
  await reopen();
  backToEnd();
  refresh();
  eq(`… from the middle of it${m}`, now().slice(-1)[0].split(' ').slice(1).join(' '), 'ní telefon. Nikdo ho n|0-3-r2 18-22-r1');

  // Returned, taken back, the project closed, returned again.
  await load(on);
  take('b');
  refresh();
  backToEnd();
  refresh();
  ed.undo();
  refresh();
  await reopen();
  backToEnd();
  refresh();
  eq(`returned, taken back, closed, returned again${m}`, of('b'), ['b Venku prší a hřmí.|6-10-r2']);

  // A colleague marks a paragraph between Zpět and Znovu: the marks go and come with it.
  const THEIRS: BlockRevision = { m: [[0, 5, 'r1'], [6, 10, 'r2']], l: 'r1' };
  const theirs = ['b Venku prší a hřmí.|0-5-r1 6-10-r2 *r1'];
  const step = (f: () => void) => (f(), refresh());
  await load(on);
  step(() => take('b'));
  step(() => ed.undo());
  p.revisions.marks.b = clone(THEIRS);
  step(() => ed.redo());
  step(() => ed.undo());
  eq(`into the stash, Zpět, a colleague's marks, Znovu, Zpět${m}`, of('b'), theirs);
  step(() => ed.redo());
  await reopen();
  step(backToEnd);
  eq(`… Znovu, closed, returned${m}`, of('b'), theirs);
  await load(on);
  step(() => take('b'));
  step(backToEnd);
  p.revisions.marks.b = clone(THEIRS);
  step(() => ed.undo());
  step(() => ed.redo());
  eq(`returned, a colleague's marks, Zpět, Znovu${m}`, of('b'), theirs);
  step(() => ed.undo());
  await reopen();
  step(backToEnd);
  eq(`… Zpět, closed, returned${m}`, of('b'), theirs);
  // A colleague wrote into it: it stays as they have it.
  await load(on);
  step(() => take('b'));
  eq(`in the stash its marks are only there${m}`, [p.revisions.marks.b, look(p.revisions.marks['stash:b'])], [undefined, '6-10-r2']);
  step(() => ed.undo());
  ed.applyExternal(p.blocks.map((x) => (x.id === 'b' ? { ...x, text: 'Dnes venku prší a hřmí.' } : x)), true);
  p.revisions.marks.b = { m: [[11, 15, 'r2']] };
  refresh();
  step(() => ed.redo());
  eq(`into the stash, Zpět, a colleague's words, Znovu: it stays with its colour${m}`, of('b'), ['b Dnes venku prší a hřmí.|11-15-r2']);
  // … also the heading of a scene left out.
  const HEAD: BlockRevision = { m: [[0, 4, 'r2'], [5, 12, 'r1']] };
  const scene = ['s2 EXT. KUCHYNĚ - NOC|0-4-r2 5-12-r1', 'd Tma.|0-3-r2'];
  const mark = () => Object.assign(p.revisions.marks, { s2: clone(HEAD), d: { m: [[0, 3, 'r2']] } });
  await load(on);
  step(() => view.omit('s2'));
  step(() => ed.undo());
  mark();
  step(() => ed.redo());
  step(() => ed.undo());
  eq(`a scene left out, Zpět, a colleague's marks, Znovu, Zpět${m}`, of('s2', 'd'), scene);
  step(() => ed.redo());
  await reopen();
  step(() => view.unomit('s2'));
  eq(`… Znovu, closed, restored${m}`, of('s2', 'd'), scene);
  await load(on);
  step(() => view.omit('s2'));
  const left = of('s2');
  step(() => view.unomit('s2'));
  mark();
  step(() => ed.undo());
  eq(`restored, a colleague's marks, Zpět: the heading left out is as it was${m}`, of('s2'), left);
  step(() => ed.redo());
  eq(`… Znovu${m}`, of('s2', 'd'), scene);
  step(() => ed.undo());
  await reopen();
  step(() => view.unomit('s2'));
  eq(`… Zpět, closed, restored${m}`, of('s2', 'd'), scene);

  // The heading OMITTED deleted, the scene returned elsewhere with its heading.
  await load(on);
  step(() => view.omit('s2'));
  step(() => ed.replaceBlocks(ed.getBlocks().filter((x) => x.id !== 's2')));
  step(backToEnd);
  mark();
  step(() => ed.undo());
  await reopen();
  step(backToEnd);
  eq(`returned elsewhere, a colleague's marks, Zpět, closed, returned${m}`, of('s2', 'd'), scene);

  // A colleague marks a paragraph of the item open here, then it is written into here.
  await load(on);
  step(() => take('b'));
  inDoc((doc) => {
    p.revisions.marks['stash:b'] = { m: [[0, 5, 'r1']] };
    view.refresh();
    doc.setBlock('b', 'action', 'Venku prší a hodně hřmí.');
  });
  step(backToEnd);
  eq(`marked by a colleague while the item is open${m}`, of('b'), [`b Venku prší a hodně hřmí.|0-5-r1${on ? ' 14-20-r3' : ''}`]);

  // Its id is in the script meanwhile, with other marks there: under a new id, with its own.
  await load(on);
  take('b');
  refresh();
  const kept = clone(p.stash);
  const marks = clone(p.revisions.marks);
  ed.undo();
  refresh();
  p.stash = kept;
  p.revisions.marks = { ...marks, ...clone(OLD), b: { m: [[0, 5, 'r1']], l: 'r1' } };
  await reopen();
  select('e', 14);
  view.returnItem(item());
  refresh();
  eq(`its id is taken: the marks go with it to the new one${m}`, now().filter((x) => x.includes('Venku prší')).map((x) => x.split('|')[1]), ['0-5-r1 *r1', '6-10-r2']);

  // Written into while it was in the stash.
  await load(on);
  take('b');
  refresh();
  (view as unknown as { openDoc(id: string): void }).openDoc(item());
  const doc = (view as unknown as { doc: { editor: InstanceType<typeof ScriptEditor> } }).doc.editor;
  doc.setBlock('b', 'action', 'Venku hodně prší a hřmí.');
  view.endTyping();
  await reopen();
  select('e', 14);
  view.returnItem(item());
  refresh();
  eq(`written into in the stash: only that is new${m}`, of('b'), [`b Venku hodně prší a hřmí.|${on ? '6-12-r3 ' : ''}12-16-r2`]);

  // Deleted in the item's own document and taken back there.
  await load(on);
  take('a', 0, 'b', 18);
  refresh();
  (view as unknown as { openDoc(id: string): void }).openDoc(item());
  const doc2 = (view as unknown as { doc: { editor: InstanceType<typeof ScriptEditor> } }).doc.editor;
  doc2.replaceBlocks(doc2.getBlocks().slice(0, 1));
  doc2.undo();
  view.endTyping();
  select('e', 14);
  view.returnItem(item());
  refresh();
  eq(`a paragraph deleted in the item and back by its Zpět${m}`, of('a', 'b'), ['a Petr vaří. Jana spí.|0-4-r1 11-15-r2 *r1', 'b Venku prší a hřmí.|6-10-r2']);
}

// A file from before: the marks of a paragraph in the stash are under its id only.
await load(true);
take('b');
refresh();
p.revisions.marks = { ...clone(OLD) };
await reopen();
select('e', 14);
view.returnItem(item());
refresh();
eq('an older file: a paragraph returned has its marks', of('b'), ['b Venku prší a hřmí.|6-10-r2']);

// … returned, the marks taken off by a colleague, taken back: they stay off.
await load(false);
take('b');
refresh();
p.revisions.marks = { ...clone(OLD) };
await reopen();
backToEnd();
refresh();
delete p.revisions.marks.b;
ed.undo();
refresh();
await reopen();
backToEnd();
refresh();
eq('an older file: returned, its marks taken off, Zpět, returned', of('b'), ['b Venku prší a hřmí.|']);

// A letter written in the item and deleted there, then Zpět of putting it aside: nothing is left behind.
await load(true, SCRIPT, {});
take('b');
refresh();
inDoc((doc) => {
  doc.setBlock('b', 'action', 'Venku prší a hřmí.X');
  doc.setBlock('b', 'action', 'Venku prší a hřmí.');
});
ed.undo();
refresh();
eq('out of the stash nothing of the marks is left there', [p.stash!.paras.length, Object.keys(p.revisions.marks).filter((k) => k.startsWith('stash:'))], [0, []]);

// … and once its colours are gone in the item, the old ones do not come back.
await load(false);
take('b');
refresh();
p.revisions.marks = { ...clone(OLD) };
await reopen();
inDoc((doc) => doc.setBlock('b', 'action', 'Venku a hřmí.'));
await reopen();
backToEnd();
refresh();
eq('an older file: the coloured word deleted in the item', of('b'), ['b Venku a hřmí.|']);

// Written into in the stash, then the step is taken back: the paragraph is there and in the script. It has no marks in the
// stash, and those of the one in the script are not its.
for (const again of [false, true]) {
  await load(false, SCRIPT, {});
  take('b');
  refresh();
  inDoc((doc) => doc.setBlock('b', 'action', 'Venku prší a hodně hřmí.'));
  ed.undo();
  refresh();
  p.revisions.marks.b = { m: [[0, 5, 'r1']] };
  select('a', 5, 'c', 9);
  del();
  refresh();
  if (again) {
    inDoc((doc) => {
      doc.setBlock('b', 'action', 'Venku prší a hodně moc hřmí.');
      doc.setBlock('b', 'action', 'Venku prší a hodně moc a moc hřmí.');
    });
    ed.undo();
    refresh();
    eq('the same paragraph in the stash, written into there: the one in the script has its marks back', of('b'), ['b Venku prší a hřmí.|0-5-r1']);
  } else {
    await reopen();
    backToEnd();
    refresh();
    eq('the same paragraph in the stash has none of the marks of the one from the script', now().filter((x) => x.includes('hodně')).map((x) => x.split('|')[1]), ['']);
    // … nor after Zpět of the return.
    ed.undo();
    refresh();
    await reopen();
    backToEnd();
    refresh();
    eq('… nor taken back and returned again', now().filter((x) => x.includes('hodně')).map((x) => x.split('|')[1]), ['']);
  }
}
// … of a scene left out: what stays in the stash has the heading with its marks.
await load(false);
view.omit('s2');
refresh();
inDoc((doc) => doc.setBlock('d', 'action', 'Tma tmoucí.'));
ed.undo();
refresh();
backToEnd();
refresh();
eq('a scene left out, written into, Zpět, returned: both headings have their marks', now().filter((x) => x.includes('KUCHYNĚ')).map((x) => x.split('|')[1]), ['5-12-r1 *r2', '5-12-r1 *r2']);

// Split, joined, cut and pasted in the document of the item.
for (const on of [false, true]) {
  const m = on ? ' (the revision mode)' : ' (the mode off)';
  await load(on);
  take('a', 0, 'b', 18);
  refresh();
  inDoc(() => (select('b', 6), input('insertParagraph')));
  backToEnd();
  refresh();
  eq(`split in the item${m}`, now().filter((x) => /Petr vaří|prší/.test(x)).map((x) => x.slice(x.indexOf(' ') + 1)), ['Petr vaří. Jana spí.|0-4-r1 11-15-r2 *r1', 'prší a hřmí.|0-4-r2']);
  await load(on);
  take('a', 0, 'd', 4);
  refresh();
  inDoc(() => {
    select('b', 0, 'c', 31);
    clipboard('cut');
    select('d', 4);
    clipboard('paste');
  });
  backToEnd();
  refresh();
  eq(`cut and pasted in the item${m}: moved`, of('b', 'c'), ['b Venku prší a hřmí.|6-10-r2', 'c Zvoní telefon. Nikdo ho nebere.|0-6-r2 21-31-r1']);
}

// The revisions cleared while it was in the stash: nothing of them comes back.
await load(false);
view.omit('s2');
refresh();
revisions.here(() => revisions.clearAll());
view.unomit('s2');
refresh();
eq('the revisions cleared meanwhile: none comes back', now().filter((x) => !x.endsWith('|')), []);
await load(false);
view.omit('s2');
refresh();
revisions.here(() => revisions.clearAll());
ed.undo();
refresh();
eq('… by Zpět neither, and the stash is empty again', [now().filter((x) => !x.endsWith('|')), p.stash?.items.length, p.stash?.paras.length], [[], 0, 0]);

// ---- what is really new, and a copy, is new as ever
await load(true);
select('e', 14);
paste('EXT. LES - NOC\n\nTicho.');
refresh();
eq('pasted paragraphs are new', now().slice(-2).map((x) => x.split('|')[1]), ['0-14-r3', '0-6-r3']);
await load(true);
select('b', 0, 'c', 31);
clipboard('cut');
refresh();
select('e', 14);
clipboard('paste');
refresh();
eq('cut and pasted: moved', of('b', 'c'), ['b Venku prší a hřmí.|6-10-r2', 'c Zvoní telefon. Nikdo ho nebere.|0-6-r2 21-31-r1']);
select('d', 4);
clipboard('paste');
refresh();
eq('… pasted once more: a copy, all new', now().filter((x) => /Venku prší|Zvoní/.test(x)).map((x) => x.split('|')[1]).filter((x) => x.includes('r3')), ['0-18-r3', '0-31-r3']);

// ---- a shared project
for (const on of [false, true]) {
  const m = on ? ' (the revision mode)' : ' (the mode off)';
  await load(on);
  const A = new SyncEngine();
  const C = new SyncEngine();
  const send = (from: InstanceType<typeof SyncEngine>, to: InstanceType<typeof SyncEngine>) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), REMOTE_ORIGIN);
  const push = () => {
    refresh();
    A.pushBlocks(p.blocks);
    A.pushData(p);
    send(A, C);
  };
  /** The colleague's changes come here. */
  const get = () => {
    send(C, A);
    const q = A.read(newProject([]));
    ed.applyExternal(q.blocks, true);
    Object.assign(p, { revisions: q.revisions, stash: q.stash });
    dirty = false;
    refresh();
  };
  A.seed(p);
  send(A, C);
  const start = now();
  view.omit('s2');
  push();
  // The colleague restores the scene.
  const mine = p;
  await show(clone(C.read(newProject([]))));
  view.unomit('s2');
  refresh();
  same(`somebody else restores the scene${m}`, now(), start);
  C.pushBlocks(p.blocks);
  C.pushData(p);
  p = mine;
  await show(p);
  get();
  same('… and it comes back so', now(), start);
  eq('… no conflict', p.mergeConflicts?.length ?? 0, 0);

  // Deleted here; the colleague marks and writes elsewhere, and marked a word of it before they saw it go.
  removeScene('s2');
  refresh();
  const theirs = C.read(newProject([]));
  theirs.revisions.marks.d = { m: [[0, 3, 'r2']], l: 'r1' };
  theirs.blocks.find((x) => x.id === 'e')!.text = 'Konec celého příběhu.';
  theirs.revisions.marks.e = { m: [[0, 5, 'r1'], [5, 12, 'r2']] };
  C.pushBlocks(theirs.blocks);
  C.pushData(theirs);
  push();
  get();
  ed.undo();
  refresh();
  same(`a scene deleted, a colleague's marks and words meanwhile, Zpět${m}: theirs stay, the rest is as it was`, now(), start.map((x) => (x.startsWith('d ') ? 'd Tma.|0-3-r2 *r1' : x.startsWith('e ') ? 'e Konec celého příběhu.|0-5-r1 5-12-r2' : x)));
  push();
  const q = C.read(newProject([]));
  same('… the same at the colleague’s', now(q, q.blocks), now());
  eq('… no conflict', (q.mergeConflicts ?? []).length, 0);
}

// ---- a long script
{
  const many = Array.from({ length: 6000 }, (_, i) => B(`p${i}`, 'action', `Odstavec číslo ${i}.`));
  await load(true, many, Object.fromEntries(many.map((b) => [b.id, { m: [[0, 8, 'r1']] }])) as Marks);
  const last = revisions as unknown as { gone: Map<string, string> };
  const gone = many.slice(0, 3000);
  const time = (f: () => void) => {
    const t = cpuMs();
    f();
    return cpuMs() - t;
  };
  const rest = many.slice(3000);
  const ms = time(() => {
    for (let i = 0; i < 20; i++) {
      revisions.track(rest);
      (ed as unknown as { historyMoves: number }).historyMoves++;
      revisions.track(many);
    }
  });
  eq(`3000 paragraphs gone and back 20 times is quick (${Math.round(ms)} ms)`, [ms < 2000, last.gone?.size ?? -1, look(p.revisions.marks[gone[7].id])], [true, 0, '0-8-r1']);
}

{
  const main = readProjectFile('src/main.ts').replace(/\r/g, '');
  const at = main.indexOf('const stashView: StashView = new StashView(');
  const wired = main.slice(at, main.indexOf('\n});', at));
  eq('main.ts: wired', [wired.includes('stashed: (x) => revisions.stashed(x)'), wired.includes('marked: () => void (marksMoved = true)'), main.includes('withMarks(editor.getBlocks(), editor.marksById(), state.project.revisions.marks)')], [true, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
