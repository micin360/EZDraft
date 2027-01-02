// A colleague deletes or cuts the paragraph being written in (#839, D-282): what is written next gets a paragraph of its own
// there, never a part of somebody else's. And the line being read stays where it is while they write above it (#850).
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { Block, Project } from '../src/types';
import type { EditorEvents } from '../src/editor';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { newProject } = await import('../src/types');
const { paginateLines } = await import('../src/paginate');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const START = (): Block[] => [
  B('s1', 'INT. DŮM - NOC', 'scene'), B('a1', 'Hodiny tikají na stěně.'), B('s2', 'EXT. LES - DEN', 'scene'), B('a2', 'Vítr fouká mezi stromy.'), B('s3', 'INT. SKLEP - RÁNO', 'scene'), B('a3', 'Tma je všude.'),
];

// The browser tells of a selection later, this DOM at once (also half made): told later here too.
{
  let waits = false;
  let telling = false;
  for (const t of [window, document])
    t.addEventListener(
      'selectionchange',
      (e) => {
        if (telling) return;
        e.stopImmediatePropagation();
        if (waits) return;
        waits = true;
        setTimeout(() => {
          [waits, telling] = [false, true];
          document.dispatchEvent(new Event('selectionchange'));
          telling = false;
        });
      },
      true,
    );
}

/** One window: the real editor, keys as the browser gives them. */
class Window1 {
  readonly root = document.body.appendChild(document.createElement('div'));
  readonly ed: InstanceType<typeof ScriptEditor>;
  changes = 0;
  constructor(ev: Partial<EditorEvents> = {}) {
    this.root.contentEditable = 'true';
    this.root.tabIndex = 0;
    this.ed = new ScriptEditor(this.root, { change: () => void this.changes++, caret() {}, ...ev });
  }
  async load(blocks = START()) {
    this.ed.load(blocks);
    await settle();
  }
  el(id: string) {
    return this.root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  }
  caret(id: string, offset: number) {
    this.root.focus();
    const el = this.el(id);
    getSelection()!.collapse(el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild : el, offset);
  }
  at(): [string | undefined, number] {
    const p = this.ed.selectionPoints();
    return [p?.b.id, p?.b.offset ?? -1];
  }
  before(inputType: string, data: string | null = null, more: InputEventInit = {}) {
    const ev = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true, ...more });
    this.root.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  /** What the browser does with text nobody stopped: put at the caret. */
  native(data: string) {
    const sel = getSelection()!;
    let [n, o] = [sel.focusNode!, sel.focusOffset];
    if (n.nodeType !== Node.TEXT_NODE) {
      const t = document.createTextNode('');
      for (const br of Array.from((n as Element).querySelectorAll('br'))) br.remove();
      n.insertBefore(t, n.childNodes[o] ?? null);
      [n, o] = [t, 0];
    }
    (n as Text).data = (n as Text).data.slice(0, o) + data + (n as Text).data.slice(o);
    sel.collapse(n, o + data.length);
    this.root.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data, bubbles: true }));
  }
  type(text: string) {
    for (const c of text) if (this.before('insertText', c)) this.native(c);
  }
  key(key: string, more: KeyboardEventInit = {}) {
    const ev = new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...more });
    this.root.dispatchEvent(ev);
    return !ev.defaultPrevented;
  }
  paste(text: string) {
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
    this.root.dispatchEvent(ev);
  }
  compose(type: 'start' | 'end') {
    this.root.dispatchEvent(new Event(`composition${type}`, { bubbles: true }));
  }
  theirs(edit: (b: Block[]) => Block[]) {
    this.ed.applyExternal(edit(this.ed.getBlocks()), true);
  }
  /** `*` = a paragraph made here. */
  rows() {
    return this.ed.getBlocks().map((b) => `${/^[as]\d$/.test(b.id) ? b.id : '*'}|${b.type === 'action' ? '' : `${b.type}|`}${b.text}`);
  }
}
const without = (...ids: string[]) => (l: Block[]) => l.filter((b) => !ids.includes(b.id));
const write = (id: string, f: (t: string) => string) => (l: Block[]) => l.map((b) => (b.id === id ? { ...b, text: f(b.text) } : b));
const ROWS = ['s1|scene|INT. DŮM - NOC', 'a1|Hodiny tikají na stěně.', 's2|scene|EXT. LES - DEN', 'a2|Vítr fouká mezi stromy.', 's3|scene|INT. SKLEP - RÁNO', 'a3|Tma je všude.'];
const rowsWith = (gone: string[], at: number, ...own: string[]) => {
  const r = ROWS.filter((x) => !gone.includes(x.slice(0, 2)));
  return [...r.slice(0, at), ...own, ...r.slice(at)];
};

// ---- what is gone, where the caret was in it, what is done next
const w = new Window1();
const PLACES: [string, string, number[], string[], number][] = [
  ['a paragraph deleted', 'a1', [0, 7, 23], ['a1'], 1],
  ['the whole scene deleted', 'a2', [0, 5, 23], ['s2', 'a2'], 2],
  ['the heading written in deleted with its scene', 's2', [0, 4, 14], ['s2', 'a2'], 2],
  ['the last paragraph deleted', 'a3', [0, 3, 13], ['a3'], 5],
  ['the last scene deleted', 'a3', [3], ['s3', 'a3'], 4],
  ['the first scene deleted', 'a1', [7], ['s1', 'a1'], 0],
];
for (const [what, id, offsets, gone, at] of PLACES)
  for (const offset of offsets) {
    const how = `${what}, the caret at ${offset}`;
    const start = async () => {
      await w.load();
      w.caret(id, offset);
      w.theirs(without(...gone));
      await settle();
    };
    await start();
    const place = w.at();
    const n = w.changes;
    eq(`${how}: nothing is made until something is written`, [w.rows(), w.changes - n], [rowsWith(gone, at), 0]);
    for (const del of ['deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward']) eq(`… ${del}: nothing of theirs is deleted`, [w.before(del), w.rows(), w.at()], [false, rowsWith(gone, at), place]);
    w.type('dál jde.');
    eq('… letters: a paragraph of their own', [w.rows(), w.at()[1]], [rowsWith(gone, at, '*|dál jde.'), 8]);
    w.ed.undo();
    eq('… Zpět: only what was written is gone', [w.rows(), w.at()], [rowsWith(gone, at), place]);
    w.type('Ne');
    eq('… and written again after it: its own again', w.rows(), rowsWith(gone, at, '*|Ne'));
    w.ed.undo();
    w.ed.redo();
    eq('… Znovu: back', w.rows(), rowsWith(gone, at, '*|Ne'));

    await start();
    w.paste('vložená slova');
    eq('… pasted words', w.rows(), rowsWith(gone, at, '*|vložená slova'));
    w.ed.undo();
    eq('… Zpět', w.rows(), rowsWith(gone, at));

    await start();
    w.key('Enter');
    w.type('Ticho');
    eq('… Enter, then written', w.rows(), rowsWith(gone, at, '*|Ticho'));
    await start();
    eq('… Enter of a software keyboard', [w.before('insertParagraph'), w.rows()], [false, rowsWith(gone, at, '*|')]);
    await start();
    w.key('Enter', { shiftKey: true });
    w.type('Ticho');
    eq('… Shift+Enter', w.rows(), rowsWith(gone, at, '*|Ticho'));
    await start();
    w.key('Tab');
    eq('… Tab: nobody else\'s paragraph changes its type', w.rows(), rowsWith(gone, at, '*|character|'));
    await start();
    w.ed.setTypeAtCaret('dialogue');
    eq('… nor by the type chosen', w.rows(), rowsWith(gone, at, '*|dialogue|'));

    // A letter composed (a dead key, dictation): the browser writes it itself, it can't be stopped.
    await start();
    w.compose('start');
    if (w.before('insertCompositionText', 'á', { isComposing: true, cancelable: false })) w.native('á');
    w.compose('end');
    w.type('no');
    eq('… a composed letter', w.rows(), rowsWith(gone, at, '*|áno'));
    w.ed.undo();
    eq('… Zpět', w.rows(), rowsWith(gone, at));
    await start();
    w.compose('start');
    w.compose('end');
    eq('… composing given up: nothing stays', [w.rows(), w.at()], [rowsWith(gone, at), place]);
    w.type('Ano');
    eq('… and written then', w.rows(), rowsWith(gone, at, '*|Ano'));
    w.ed.undo();
    eq('… Zpět of it', w.rows(), rowsWith(gone, at));
    await start();
    if (w.before('insertCompositionText', 'á', { isComposing: true, cancelable: false })) w.native('á');
    eq('… composed without a start told', w.rows(), rowsWith(gone, at, '*|á'));
  }

// ---- all of the script gone
await w.load();
w.caret('a1', 7);
w.theirs(() => []);
w.type('Znovu');
eq('the whole script deleted: written under the empty heading', w.rows(), ['*|scene|', '*|Znovu']);
await w.load();
w.caret('a1', 7);
w.theirs(() => [B('s8', 'INT. JINDE - DEN', 'scene')]);
w.type('Znovu');
eq('… another one instead', w.rows(), ['*|Znovu', 's8|scene|INT. JINDE - DEN']);

// ---- more of theirs before anything is written
const gone1 = async () => {
  await w.load();
  w.caret('a1', 7);
  w.theirs(without('a1'));
  await settle();
};
await gone1();
w.theirs(write('s2', (t) => 'Nový ' + t));
await settle();
w.type('dál');
eq('the next heading written into at its start: still not mine', w.rows().slice(0, 3), ['s1|scene|INT. DŮM - NOC', '*|dál', 's2|scene|Nový EXT. LES - DEN']);
await gone1();
w.theirs(without('s2'));
await settle();
w.type('dál');
eq('the next one deleted too', w.rows().slice(0, 3), ['s1|scene|INT. DŮM - NOC', '*|dál', 'a2|Vítr fouká mezi stromy.']);
await w.load();
w.caret('a3', 4);
w.theirs(without('a3'));
w.theirs(write('s3', (t) => t + ' (ZIMA)'));
await settle();
w.type('dál');
eq('the last one deleted, the one above written into at its end', w.rows().slice(4), ['s3|scene|INT. SKLEP - RÁNO (ZIMA)', '*|dál']);
await gone1();
w.theirs((l) => [...l, B('a1', 'Hodiny tikají na stěně.')]);
await settle();
w.type('dál');
eq('pasted back elsewhere', w.rows(), rowsWith(['a1'], 1, '*|dál').concat('a1|Hodiny tikají na stěně.'));

// ---- a place the user chose is that paragraph
const MINE = 'x';
for (const [how, go] of [
  ['clicked there', () => w.root.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))],
  ['Home', () => void w.key('Home')],
  ['the scene opened from a panel', () => w.ed.focusBlock('s2', false)],
  ['away and back', async () => (w.caret('a2', 3), await settle(), w.caret('s2', 0))],
] as [string, () => void | Promise<void>][]) {
  await gone1();
  await go();
  w.type(MINE);
  eq(`${how}: written into the heading, as always`, w.rows().slice(0, 2), ['s1|scene|INT. DŮM - NOC', `s2|scene|${MINE}EXT. LES - DEN`]);
}

// ---- a selection all of which is gone ends as a caret (D-270): the same for it
await w.load();
w.caret('a1', 2);
getSelection()!.extend(w.el('a1').firstChild!, 9);
w.theirs(without('a1'));
w.type('dál');
eq('a selection, its paragraph deleted', w.rows(), rowsWith(['a1'], 1, '*|dál'));

// ---- the focus elsewhere, then back to the script
const button = document.body.appendChild(document.createElement('button'));
await w.load();
w.caret('a1', 7);
await settle();
getSelection()!.removeAllRanges();
button.focus();
w.theirs(without('a1'));
w.ed.restoreCaret();
eq('the focus on a button meanwhile: the caret where the paragraph was', w.at(), ['s2', 0]);
w.type('dál');
eq('… what is written is its own', w.rows(), rowsWith(['a1'], 1, '*|dál'));

// ---- moved in one step: the caret stays in it
await w.load();
w.caret('a1', 7);
w.theirs((l) => [...l.slice(2), ...l.slice(0, 2)]);
w.type('x');
eq('a scene moved in one step: written in its paragraph', w.rows().slice(4), ['s1|scene|INT. DŮM - NOC', 'a1|Hodiny xtikají na stěně.']);

// ---- an older step of Zpět whose paragraph is gone
await w.load();
w.caret('a1', 23);
w.type(' Bim.');
w.theirs(without('a1'));
w.type('dál');
w.ed.undo();
w.ed.undo();
eq('Zpět past it: a paragraph a colleague deleted never comes back', w.rows(), rowsWith(['a1'], 1));
w.type('x');
eq('… and written then: its own', w.rows(), rowsWith(['a1'], 1, '*|x'));

// … one whose own change can be taken back: the place where its paragraph was, also at the end and with theirs put above.
for (const [what, more] of [['', []], [', a paragraph of theirs put above', [B('a9', 'Prší.')]]] as [string, Block[]][]) {
  await w.load();
  w.caret('a3', 13);
  w.key('Enter');
  await settle();
  w.theirs((l) => [...more, ...without('a3')(l)]);
  w.ed.undo();
  w.type('x');
  eq(`Zpět of an Enter, the paragraph before it deleted${what}: written where it was`, w.rows().slice(more.length), rowsWith(['a3'], 5, '*|x'));
}
// … alone, the caret noted in a scene one has deleted oneself: nobody's place is gone.
await w.load();
w.caret('a1', 3);
await settle();
getSelection()!.removeAllRanges();
w.ed.replaceBlocks(without('s1', 'a1')(w.ed.getBlocks()));
w.ed.replaceBlocks(without('s2')(w.ed.getBlocks()));
w.ed.undo();
{
  const n = w.rows().length;
  w.type('x');
  eq('one\'s own scenes deleted from a panel, Zpět: no paragraph is made by writing', w.rows().length, n);
}

// ---- a picture put there
await gone1();
w.ed.insertImages([{ media: 'm1' } as never], w.ed.caretParagraph());
eq('a picture: where the paragraph was, not under the next heading', w.ed.getBlocks().slice(0, 3).map((b) => b.type), ['scene', 'image', 'scene']);
await w.load();
w.caret('a1', 7);
w.ed.setWriteLock(true);
w.theirs(without('s1', 'a1'));
eq('… with „Jen piš dál“, above everything else', [w.ed.insertImages([{ media: 'm1' }, { media: 'm2' }] as never, w.ed.caretParagraph()), w.ed.getBlocks().slice(0, 3).map((b) => b.type), w.ed.writeLocked], [true, ['image', 'image', 'scene'], true]);
w.ed.setWriteLock(false);
await w.load([...START(), B('a5', '')]);
w.caret('a3', 3);
w.theirs(without('a3'));
w.ed.insertImages([{ media: 'm1' } as never], w.ed.caretParagraph());
eq('… an empty line of theirs stays', w.ed.getBlocks().slice(5).map((b) => [b.id === 'a5', b.type]), [[false, 'image'], [true, 'action']]);

// ---- a format, smart typing
await gone1();
w.ed.toggleFormat('bold');
w.type('Ano');
eq('a format switched there is for what is written', [w.rows()[1], w.ed.getTextMarks().map((m) => [m.blockId === 's2', m.start, m.end, m.kind])], ['*|Ano', [[false, 0, 3, 'bold']]]);
{
  const s = new Window1({ smartTyping: () => ({ capitalize: false, punctuation: true, lang: 'cs' }) as never });
  await s.load();
  s.caret('a1', 7);
  s.theirs(without('a1'));
  s.type('"Ano');
  eq('smart typing of the first character', s.rows()[1], '*|„Ano');
  s.root.remove();
}

// ---- „Jen piš dál“
await w.load();
w.caret('a3', 7);
w.ed.setWriteLock(true);
w.theirs(without('a3'));
w.type('dál');
eq('„Jen piš dál“, the last paragraph deleted: written on, the one above it is locked', [w.rows()[5], w.ed.writeLocked, w.root.querySelector('.kw-from')?.textContent], ['*|dál', true, 'dál']);
w.ed.setWriteLock(false);
for (const [what, next, rows] of [
  ['its paragraph deleted', () => w.type('dál'), rowsWith(['a1'], 1, '*|dál')],
  ['… Enter', () => (w.key('Enter'), w.type('dál')), rowsWith(['a1'], 1, '*|dál')],
  ['… pasted', () => w.paste('dál'), rowsWith(['a1'], 1, '*|dál')],
] as [string, () => void, string[]][]) {
  await w.load();
  w.caret('a1', 7);
  w.ed.setWriteLock(true);
  w.theirs(without('a1'));
  await settle();
  next();
  w.type('e');
  const own = w.ed.getBlocks()[1].id;
  eq(`„Jen piš dál“, ${what}: written on, from the own paragraph`, [w.rows(), w.ed.writeLocked, w.root.querySelector<HTMLElement>('.kw-from')?.dataset.id === own], [rows.map((r) => (r === '*|dál' ? '*|dále' : r)), true, true]);
  w.ed.undo();
  w.ed.undo();
  w.ed.undo();
  eq('… Zpět: the lock is on', [w.rows(), w.ed.writeLocked], [rowsWith(['a1'], 1), true]);
  w.ed.setWriteLock(false);
}
// ---- two people on one shared project: one goes on writing, the other takes the paragraph away
class Person {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  constructor(client: number, readonly win?: Window1) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  send(blocks = this.win!.ed.getBlocks()) {
    this.p.blocks = clone(blocks);
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  take(from: Person) {
    if (this.win) this.send();
    Y.applyUpdate(this.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(this.e.doc)), REMOTE_ORIGIN);
    this.p = clone(this.e.read(this.p));
    this.win?.ed.applyExternal(this.p.blocks, true, this.p.textMarks ?? []);
  }
}
const LETTERS = 'бвгджзклмнптфцчшщэюя';
const OTHERS: [string, string, ((l: Block[]) => Block[])[]][] = [
  ['the paragraph deleted', 'a1', [without('a1')]],
  ['the scene cut and pasted at the end', 'a1', [(l) => without('a1')(write('s1', () => '')(l)), (l) => [...without('s1', 'a1')(l), ...START().slice(0, 2)]]],
  ['the scene deleted', 'a2', [without('s2', 'a2')]],
  ['the first scene deleted', 'a1', [without('s1', 'a1')]],
  ['the last paragraph deleted', 'a3', [without('a3')]],
];
/** One more key: a letter typed, pasted or composed. */
const HOW: Record<string, (win: Window1, c: string) => void> = {
  typed: (win, c) => win.type(c),
  pasted: (win, c) => win.paste(c),
  composed: (win, c) => {
    win.compose('start');
    if (win.before('insertCompositionText', c, { isComposing: true, cancelable: false })) win.native(c);
    win.compose('end');
  },
};
for (const [what, id, steps] of OTHERS)
  for (const how of Object.keys(HOW))
  for (const where of ['start', 'middle', 'end'])
    for (const [ca, cb] of [[1, 2], [2, 1]]) {
      const win = new Window1();
      const [a, b] = [new Person(ca), new Person(cb, win)];
      const first = newProject(START());
      a.e.seed(first);
      a.e.pushData(first);
      a.p = clone(a.e.read(a.p));
      Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
      b.p = clone(b.e.read(b.p));
      await win.load(b.p.blocks);
      const len = win.ed.getBlock(id)!.text.length;
      win.caret(id, where === 'start' ? 0 : where === 'end' ? len : 7);
      const todo = [...steps];
      for (const [i, c] of [...LETTERS].entries()) {
        HOW[how](win, c);
        if (i % 2) b.send();
        // (What A does reaches B three letters later.)
        if (i === 4 || i === 9) {
          const step = todo.shift();
          if (step) a.send(step(a.p.blocks));
        }
        if (i === 7 || i === 12) {
          b.take(a);
          await settle();
        }
      }
      for (let i = 0; i < 4; i++) {
        b.take(a);
        a.take(b);
      }
      const script = a.p.blocks.map((x) => x.text).join('\n');
      const all = script + JSON.stringify(a.p.mergeConflicts ?? []);
      const own = a.p.blocks.filter((x) => !/^[as]\d$/.test(x.id));
      eq(
        `${what}, ${how} at the ${where}, clients ${ca} ${cb}: the headings as they were, every letter there and none twice, both have the same`,
        [a.p.blocks.filter((x) => x.type === 'scene').map((x) => x.text).sort(), [...LETTERS].filter((c) => !all.includes(c)), [...LETTERS].filter((c) => script.split(c).length > 2), own.map((x) => [x.type, LETTERS.endsWith(x.text)]), JSON.stringify(win.ed.getBlocks()) === JSON.stringify(a.p.blocks)],
        [START().filter((x) => x.type === 'scene' && !(what === 'the scene deleted' && x.id === 's2') && !(what === 'the first scene deleted' && x.id === 's1')).map((x) => x.text).sort(), [], [], [['action', true]], true],
      );
      for (let i = 0; i < 12; i++) win.ed.undo();
      const after = win.ed.getBlocks();
      b.send();
      for (let i = 0; i < 2; i++) {
        a.take(b);
        b.take(a);
      }
      eq('… Zpět: both have the same', JSON.stringify(win.ed.getBlocks()), JSON.stringify(a.p.blocks));
      eq('… Zpět to the end: nothing of theirs comes back, nothing is twice', [new Set(after.map((x) => x.id)).size === after.length, steps.length === 1 ? after.some((x) => x.id === id) : after.filter((x) => x.id === id).length], [true, steps.length === 1 ? false : 1]);
      win.root.remove();
    }

// ---------------------------------------------------------------- the place on the screen while they write (#850)
{
  const view = document.body.appendChild(document.createElement('div'));
  view.className = 'scroll';
  const win = new Window1();
  view.append(win.root);
  Object.defineProperty(view, 'clientHeight', { get: () => 400 });
  const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100 }) as DOMRect;
  view.getBoundingClientRect = () => box(0, 400);
  // A paragraph is 20 px for every ten letters, a page break 300 px.
  const hidden = (e: HTMLElement) => win.root.classList.contains('kw') && !!(e.compareDocumentPosition(win.root.querySelector('.kw-prev') ?? win.root.querySelector('.kw-from')!) & Node.DOCUMENT_POSITION_FOLLOWING);
  const height = (e: HTMLElement) => hidden(e) ? 0 : Math.max(1, Math.ceil((e.textContent ?? '').length / 10)) * 20;
  const top = (e: Element | null) => {
    let y = parseFloat(win.root.style.getPropertyValue('--kw-space')) || 0;
    for (const x of Array.from(win.root.children) as HTMLElement[]) {
      if (x.dataset.break && !hidden(x)) y += 300;
      if (x === e) return y - view.scrollTop;
      y += height(x);
    }
    return NaN;
  };
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.parentNode === win.root ? box(top(this), height(this as HTMLElement)) : rect.call(this);
  };
  Range.prototype.getClientRects = function (this: Range) {
    let n: Node | null = this.startContainer;
    while (n && n.parentNode !== win.root) n = n.parentNode;
    const before = document.createRange();
    before.setStart(n!, 0);
    before.setEnd(this.startContainer, this.startOffset);
    return [box(top(n as Element) + Math.floor(before.toString().length / 10) * 20, 20)] as never;
  };
  const LONG = Array.from({ length: 60 }, (_, i) => B(`p${i}`, 'Jedenáct zn.'));
  const pages = () => win.ed.applyPagination(paginateLines(win.ed.getBlocks(), 14));
  /** As main.ts takes it in: the script, then its pages. */
  const theirs = (edit: (l: Block[]) => Block[], live = true) =>
    win.ed.keepPlace(() => {
      win.theirs(edit);
      pages();
    }, live);
  const MORE = ' A ještě další řádky textu k tomu, tolik, aby jich bylo víc i na stránce.'.repeat(2);
  const LINES = write('p1', (t) => t + MORE);
  const open = async (caret: string, scrollTo: string) => {
    await win.load(LONG);
    pages();
    win.caret(caret, 3);
    view.scrollTop = 0;
    view.scrollTop = top(win.el(scrollTo));
    // (No scrolling is under way.)
    await new Promise((r) => setTimeout(r, 220));
  };
  await open('p40', 'p38');
  const sel = Object.getPrototypeOf(getSelection()!) as Record<string, (...a: unknown[]) => unknown>;
  const set: string[] = [];
  const own = ['setBaseAndExtent', 'addRange', 'removeAllRanges', 'collapse'].map((k) => [k, sel[k]] as const);
  const y = [top(win.el('p40')), view.scrollTop];
  for (const [k, f] of own) sel[k] = function (this: unknown, ...x: unknown[]) { set.push(k); return f.apply(this, x); };
  theirs(LINES);
  for (const [k, f] of own) sel[k] = f;
  eq('they write above it: the line with the caret stays, by scrolling, the caret is not set again', [top(win.el('p40')), view.scrollTop > y[1], set], [y[0], true, []]);
  view.dispatchEvent(new Event('scroll'));
  theirs(write('p2', (t) => t + MORE));
  eq('… the scrolling that held it is none of the user\'s', top(win.el('p40')), y[0]);
  await open('p2', 'p38');
  const z = top(win.el('p38'));
  theirs(LINES);
  eq('the caret out of view: the first line in view stays', top(win.el('p38')), z);
  eq('(… and the pages above it changed)', win.root.querySelectorAll('[data-break]').length > 3, true);
  await open('p2', 'p38');
  theirs(write('p20', (t) => t + MORE));
  eq('… written between the caret and it', top(win.el('p38')), z);
  // A long paragraph: its line, not its start.
  const long = async (caret: [string, number], scroll: number) => {
    await open('p2', 'p38');
    win.theirs(write('p38', () => 'Slovo jde. '.repeat(40)));
    pages();
    win.caret(...caret);
    view.scrollTop += top(win.el('p38')) + scroll;
    await new Promise((r) => setTimeout(r, 220));
  };
  for (const [how, caret] of [['the caret elsewhere', ['p2', 3]], ['the caret in it, out of view', ['p38', 5]]] as [string, [string, number]][]) {
    await long(caret, 200);
    const under = top(win.el('p39'));
    theirs(write('p38', (t) => 'Přidáno dřív. Přidáno dřív. Přidáno dřív. ' + t));
    eq(`the first paragraph in view begins above it, they write at its start (${how}): what is read stays`, Math.abs(top(win.el('p39')) - under) <= 20, true);
  }
  await long(['p38', 150], 0);
  const line = () => getSelection()!.getRangeAt(0).getClientRects()[0].top;
  const end = line();
  theirs(write('p38', (t) => 'Přidáno dřív. Přidáno dřív. Přidáno dřív. Přidáno.' + t));
  eq('they write before the caret in its paragraph: its line stays', line(), end);
  // „Jen piš dál“, scrolled up to the dimmed paragraph, which their new one takes the place of.
  await open('p20', 'p20');
  win.theirs(write('p20', () => 'Slovo jde. '.repeat(60)));
  win.caret('p20', 600);
  await settle();
  win.ed.setWriteLock(true);
  view.scrollTop = 0;
  await new Promise((r) => setTimeout(r, 220));
  const dim = top(win.el('p20'));
  theirs((l) => l.flatMap((b) => (b.id === 'p20' ? [B('n1', 'Nový.'), b] : [b])));
  eq('„Jen piš dál“: a paragraph of theirs above the first one: no jump to the caret', top(win.el('p20')), dim);
  win.ed.setWriteLock(false);
  await open('p40', 'p38');
  const near = top(win.el('p41'));
  theirs((l) => without('p40')(LINES(l)));
  eq('the paragraph with the caret deleted: the next one in view stays', top(win.el('p41')), near);
  for (const [how, start] of [
    ['scrolling', () => ((view.scrollTop += 7), view.dispatchEvent(new Event('scroll')))],
    ['the wheel just turned', () => win.root.dispatchEvent(new Event('wheel', { bubbles: true }))],
  ] as [string, () => void][]) {
    await open('p40', 'p38');
    start();
    const now = view.scrollTop;
    theirs(LINES);
    eq(`${how}: not interrupted`, view.scrollTop, now);
    await new Promise((r) => setTimeout(r, 220));
    const t = top(win.el('p40'));
    theirs(write('p2', (x) => x + MORE));
    eq('… held again once it is over', top(win.el('p40')), t);
  }
  const touch = (type: string, n: number) => {
    const ev = new Event(type, { bubbles: true });
    Object.defineProperty(ev, 'touches', { value: Array(n).fill({}) });
    win.root.dispatchEvent(ev);
  };
  await open('p40', 'p38');
  touch('touchstart', 1);
  await new Promise((r) => setTimeout(r, 220));
  const held = view.scrollTop;
  theirs(LINES);
  eq('a finger on the script: not interrupted', view.scrollTop, held);
  touch('touchend', 0);
  await new Promise((r) => setTimeout(r, 220));
  const t = top(win.el('p40'));
  theirs(write('p2', (x) => x + MORE));
  eq('… let go: held again', top(win.el('p40')), t);
  for (const [how, end] of [['cancelled', () => touch('touchcancel', 0)], ['its paragraph gone, the end never told', () => win.theirs(without('p39'))]] as [string, () => void][]) {
    await open('p40', 'p38');
    const ev = new Event('touchstart', { bubbles: true });
    Object.defineProperty(ev, 'touches', { value: [{}] });
    win.el('p39').dispatchEvent(ev);
    end();
    await new Promise((r) => setTimeout(r, 220));
    const c = top(win.el('p40'));
    theirs(LINES);
    eq(`a touch ${how}: held again`, top(win.el('p40')), c);
  }
  await open('p40', 'p38');
  const away = new Event('touchstart', { bubbles: true });
  Object.defineProperty(away, 'touches', { value: [{}] });
  button.dispatchEvent(away);
  const beside = top(win.el('p40'));
  theirs(LINES);
  eq('a finger on a panel: held', top(win.el('p40')), beside);
  await open('p40', 'p38');
  view.scrollTop += 7;
  view.dispatchEvent(new Event('scroll'));
  const c = top(win.el('p40'));
  theirs(LINES, false);
  eq('another version of the file taken in (D-272): held always', top(win.el('p40')), c);
  Element.prototype.getBoundingClientRect = rect;
}
eq('main.ts: a collaborator\'s change is taken in with the place held', readProjectFile('src/main.ts').includes('editor.keepPlace(() => applyRemoteProject(p, live, true), true);'), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
