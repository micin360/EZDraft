// Typing in a long script (#708, D-252), without measuring time: what is the same is not written into the page
// again (the style sheets of the notes and the revisions, the page's variables, the page breaks), a key goes
// through its own paragraph only, spelling is worked out again only for the paragraphs changed, and the scene
// panel keeps its rows – hidden it is not drawn at all and is right once shown.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
import type { Block } from '../src/types';
import { rndFrom } from './rnd';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// happy-dom has no `Option` constructor.
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
const { ScriptEditor } = await import('../src/editor');
const { ScriptNotes } = await import('../src/scriptnotes');
const { Revisions } = await import('../src/revisions');
const { Sidebar } = await import('../src/sidebar');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { paginate, pageRules } = await import('../src/paginate');
const { setGeometryVars } = await import('../src/pagelayout');
const { setRulesVars } = await import('../src/pagerules');
const { KeptKnown, ScriptMisses, findMisses, knownKey, knownWords, wordsToCheck } = await import('../src/spell/words');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string, more: Partial<Block> = {}): Block => ({ id, type, text, ...more });
const div = () => document.body.appendChild(document.createElement('div'));
/** How many writes into `node` (its children, texts and attributes) `f` makes. */
const writes = (node: Node, f: () => void): number => {
  const o = new MutationObserver(() => {});
  o.observe(node, { childList: true, subtree: true, characterData: true, attributes: true });
  f();
  const n = o.takeRecords().length;
  o.disconnect();
  return n;
};
const long = (n: number): Block[] =>
  Array.from({ length: n }, (_, i) => (i % 5 === 0 ? B(`p${i}`, 'scene', `INT. MÍSTO ${i} - DEN`) : i % 5 === 2 ? B(`p${i}`, 'character', 'PETR') : i % 5 === 3 ? B(`p${i}`, 'dialogue', 'Ahoj, kdo je tam?') : B(`p${i}`, 'action', `Venku prší, okno ${i} je zavřené a nikdo nejde kolem domu.`)));
const editor = (blocks: Block[], ev: { change?: () => void; caret?: () => void } = {}) => {
  const root = div();
  root.contentEditable = 'true';
  const ed = new ScriptEditor(root, { change: ev.change ?? (() => {}), caret: ev.caret ?? (() => {}) });
  ed.load(blocks);
  return { root, ed, el: (id: string) => root.querySelector<HTMLElement>(`.el[data-id="${id}"]`)! };
};
/** A letter typed natively at the end of an element, as the browser does it: its text node, then `input`. */
const type = (el: HTMLElement, s: string) => {
  const t = el.firstChild as Text;
  t.data += s;
  getSelection()!.collapse(t, t.data.length);
  el.parentElement!.dispatchEvent(new Event('input'));
};

// ---------------------------------------------------------------- the same style is not written again
{
  const p = newProject(long(20));
  const { ed } = editor(p.blocks);
  await settle();
  const wrap = div();
  const notes = new ScriptNotes({ editor: ed, paperWrap: wrap, panel: div(), project: () => p, change() {}, showPanel() {}, count() {} });
  const noteCss = document.getElementById('sn-style')!;
  notes.refresh();
  eq('notes: the style sheet is there', noteCss.textContent!.includes('::highlight(sn-active)'), true);
  eq('notes: refreshed with the same tags, the style sheet is not written', writes(noteCss, () => (notes.refresh(), notes.refresh())), 0);
  p.noteTags[0].color = '#123456';
  eq('notes: a tag of another colour is written', [writes(noteCss, () => notes.refresh()) > 0, noteCss.textContent!.includes('rgba(18, 52, 86, 0.3)')], [true, true]);

  const before = new Set(document.head.querySelectorAll('style'));
  const rev = new Revisions({ editor: ed, paperWrap: wrap, project: () => p, change() {} });
  const revCss = [...document.head.querySelectorAll('style')].find((s) => !before.has(s))!;
  rev.setActive(true);
  rev.paint();
  eq('revisions: the style sheet is there', revCss.textContent!.includes('::highlight(rev-'), true);
  eq('revisions: painted again, the style sheet is not written', writes(revCss, () => (rev.paint(), rev.paint())), 0);
  rev.lockAndNext();
  eq('revisions: the next one is written', [writes(revCss, () => rev.paint()) > 0, revCss.textContent!.split('::highlight(').length], [true, 3]);
}

// ---------------------------------------------------------------- the page: variables, breaks, numbers, colours
{
  const { ed, root } = editor(long(200));
  await settle();
  const wrap = div();
  const rules = pageRules(newProject());
  const geo = { lpi: 6.5, top: 0.9, bottom: 0.8 } as never;
  const draw = () => {
    const blocks = ed.getBlocks();
    setGeometryVars(wrap, geo);
    setRulesVars(wrap, { ...rules, width: 61 });
    ed.applyPagination(paginate(blocks, 'a4', undefined, rules), rules);
    ed.applySceneLabels(new Map(getScenes(blocks).map((s) => [s.id, s.label])));
    ed.applyColors(new Map([['p5', '#3e63dd']]));
  };
  draw();
  eq('page: the variables are set', [wrap.style.getPropertyValue('--line'), wrap.style.getPropertyValue('--mt'), wrap.style.getPropertyValue('--full-w')], ['calc(1in / 6.5)', '0.9in', '6.1in']);
  eq('page: (setup) it has breaks', root.querySelectorAll('[data-break]').length > 1, true);
  eq('page: drawn again the same, nothing is written', [writes(wrap, draw), writes(root, draw)], [0, 0]);
  setGeometryVars(wrap, undefined);
  setRulesVars(wrap, rules);
  eq('page: the standard layout takes the variables away', ['--line', '--mt', '--mb', '--full-w'].map((v) => wrap.style.getPropertyValue(v)), ['', '', '', '']);
}

// ---------------------------------------------------------------- a key goes through its own paragraph only
{
  const seen: string[] = [];
  const { ed, root, el } = editor(long(300), { change: () => void ed.blockIds(), caret: () => void ed.dualAction() });
  await settle();
  type(el('p101'), 'a'); // the first key after loading looks through all of them once
  // Every look at another paragraph is written down.
  for (const x of root.querySelectorAll<HTMLElement>('.el')) {
    if (x.dataset.id === 'p101') continue;
    const { dataset, childNodes } = x;
    const id = dataset.id!;
    Object.defineProperty(x, 'dataset', { configurable: true, get: () => (seen.push(id), dataset) });
    Object.defineProperty(x, 'childNodes', { configurable: true, get: () => (seen.push(id), childNodes) });
  }
  for (const c of 'bcd') {
    type(el('p101'), c);
    document.dispatchEvent(new Event('selectionchange'));
  }
  // (el() of this test asks the page itself, never the elements' properties.)
  eq('key: three keys look only at the speeches beside theirs (the dual dialogue)', [...new Set(seen)].filter((id) => !['p100', 'p102', 'p103', 'p104'].includes(id)), []);
  for (const x of root.querySelectorAll<HTMLElement>('.el')) for (const k of ['dataset', 'childNodes']) delete (x as unknown as Record<string, unknown>)[k];
  eq('key: (setup) a look at another paragraph is seen', seen.includes('p102'), true);
  // The whole script is asked for with every key in a shared project: only the paragraph typed in is read (#715).
  ed.getBlocks();
  const read: string[] = [];
  const text = Object.getOwnPropertyDescriptor(Element.prototype, 'textContent') ?? Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
  for (const x of root.querySelectorAll<HTMLElement>('.el')) Object.defineProperty(x, 'textContent', { configurable: true, get: () => (read.push(x.dataset.id!), text.get!.call(x)) });
  type(el('p101'), 'e');
  const last = ed.getBlocks()[101].text;
  ed.getBlocks();
  eq('key: the script asked for reads only its paragraph', [[...new Set(read)], last.endsWith('domu.abcde')], [['p101'], true]);
  type(el('p101'), 'f');
  for (const x of root.querySelectorAll<HTMLElement>('.el')) delete (x as unknown as Record<string, unknown>).textContent;
  el('p101').textContent = el('p101').textContent!.replace(/ef$/, '');
  root.dispatchEvent(new Event('input'));
  eq('key: the text is typed', ed.getBlocks()[101].text.endsWith('domu.abcd'), true);
  eq('key: the ids are the same set as long as they are the same', ed.blockIds() === ed.blockIds(), true);
}

// ---------------------------------------------------------------- a key in a shared project goes through the script once (#715)
{
  const { CloudController } = await import('../src/cloud/controller');
  const { SyncEngine } = await import('../src/cloud/engine');
  const { watchOverwrites } = await import('../src/cloud/overwrites');
  const { groupMarks } = await import('../src/textmarks');
  // The open project as main.ts gives it to the controller (main.ts can't run here: its own lines are taken).
  const given = /\n(  project: \(\) => \{\n    if \(state\.localEdit\)[^]*?)\n  loadShared:/.exec(readProjectFile('src/main.ts').replace(/\r\n/g, '\n'))?.[1] ?? '';
  for (const kind of ['plain', 'an alternate, formatting'] as const) {
    const p = newProject(long(200));
    if (kind !== 'plain') {
      p.alts = [{ id: 'v1', b: 'p1', type: 'action', text: 'Jinak.', at: 1, o: 0 }];
      p.textMarks = [{ blockId: 'p6', start: 0, end: 5, kind: 'bold' }];
    }
    const state = { localEdit: false, noRevision: false, project: p };
    const counts = { blocks: 0, tracked: 0 };
    const engine = new SyncEngine();
    watchOverwrites(engine, []);
    engine.seed(p);
    engine.pushData(p);
    engine.read(p);
    let localEdit = () => {};
    const { ed, el, root } = editor(p.blocks, { change: () => ((state.localEdit = true), localEdit()) });
    ed.load(p.blocks, p.textMarks);
    const revisions = new Revisions({ editor: ed, paperWrap: div(), project: () => p, change() {} });
    revisions.accept(ed.getBlocks());
    revisions.setActive(true);
    const track = revisions.track.bind(revisions);
    revisions.track = (...a: Parameters<typeof track>) => (counts.tracked++, track(...a));
    const host = { editor: ed, ...(new Function('state', 'revisions', 'editor', `return {\n${given}\n};`)(state, revisions, ed) as { project(): typeof p }) };
    let altsGiven: unknown;
    const session = {
      pushBlocks: (...a: Parameters<typeof engine.pushBlocks>) => ((altsGiven = a[2]?.()), engine.pushBlocks(...a)),
      pushData: engine.pushData.bind(engine),
    };
    const ctrl = Object.create(CloudController.prototype, { host: { value: host }, session: { value: session }, canSend: { value: true } }) as InstanceType<typeof CloudController>;
    localEdit = () => ctrl.localEdit();
    type(el('p1'), 'a'); // (the first key begins a step of Zpět)
    const get = ed.getBlocks.bind(ed);
    ed.getBlocks = () => (counts.blocks++, get());
    const looked = new Set<string>();
    const query = Element.prototype.querySelector;
    for (const x of root.querySelectorAll<HTMLElement>('.el')) Object.defineProperty(x, 'querySelector', { configurable: true, value: (s: string) => (looked.add(x.dataset.id!), query.call(x, s)) });
    counts.blocks = counts.tracked = 0;
    type(el('p1'), 'b');
    eq(`shared key (${kind}): the script is gone through once, the revisions wait for the refresh`, counts, { blocks: 1, tracked: 0 });
    eq(`shared key (${kind}): no other paragraph is looked into for its formatting`, [...looked].filter((id) => id !== 'p1' && id !== 'p6'), []);
    const there = engine.read(newProject([]));
    eq(`shared key (${kind}): what was typed is in the shared document`, [there.blocks[1].text.endsWith('domu.ab'), there.alts?.length ?? 0, there.textMarks ?? []], [true, p.alts?.length ?? 0, p.textMarks ?? []]);
    eq(`shared key (${kind}): the formatting read for it is the editor's`, [...groupMarks(ed.getTextMarks())], [...ed.marksById()]);
    eq(`shared key (${kind}): the alternates go with it`, altsGiven ?? null, p.alts ?? null);
    // The rest of the project goes 150 ms later, with the revision marks of what was typed (#345).
    ctrl.changed();
    await new Promise((r) => setTimeout(r, 250));
    eq(`shared key (${kind}): its revision marks are in the shared document soon after`, [Object.keys(p.revisions.marks), engine.read(newProject([])).revisions.marks], [['p1'], p.revisions.marks]);
    // Saved before that (Ctrl+S right after a key): main.ts lets the store have the project with its marks too.
    const main = readProjectFile('src/main.ts').replace(/\r\n/g, '\n');
    const src = /\nfunction trackTyped\(\) \{[^]*?\n\}\n/.exec(main)?.[0] ?? '';
    const trackTyped = new Function('state', 'revisions', 'editor', `let trackedEarly = false;${src}return () => ((trackedEarly = false), trackTyped(), trackedEarly);`)(state, revisions, ed) as () => boolean;
    const marked = () => JSON.stringify(p.revisions.marks);
    const before = marked();
    type(el('p1'), 'c');
    eq(`shared key (${kind}): saved right after it, its marks are there and the refresh knows to send them`, [marked() === before, trackTyped(), marked() === before], [true, true, false]);
    state.localEdit = false;
    type(el('p3'), 'c');
    state.localEdit = false; // (a colleague's change, a project loaded)
    const kept = marked();
    eq(`shared key (${kind}): nothing typed here, nothing marked`, [trackTyped(), marked() === kept], [false, true]);
    eq('app: the store gets the project with what was typed tracked', main.includes('new ProjectStore({\n  // Saved right after a key') && /new ProjectStore\(\{[^{]*project: \(\) => \{\n    trackTyped\(\);\n    return currentProject\(\);/.test(main), true);
  }
}

// ---------------------------------------------------------------- the formatting asked for fits the page (#715: only the formatted are looked at)
{
  const { ed, el } = editor(long(20));
  ed.load(long(20), [{ blockId: 'p1', start: 6, end: 11, kind: 'bold' }, { blockId: 'p6', start: 0, end: 5, kind: 'italic' }]);
  await settle();
  const first = el('p1').firstChild as Text;
  first.data = `Ano. ${first.data}`; // changed on the page, the editor not told yet
  el('p6').remove();
  eq('formatting: moved with its text, that of a paragraph gone is gone', [...ed.marksById()], [['p1', [{ s: 11, e: 16, k: 'bold' }]]]);
}

// ---------------------------------------------------------------- a cue offered: the other paragraphs are not read again (#715)
{
  const { ed, root, el } = editor(long(100));
  await settle();
  ed.getBlocks();
  const read = new Set<string>();
  const text = Object.getOwnPropertyDescriptor(Element.prototype, 'textContent') ?? Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
  for (const x of root.querySelectorAll<HTMLElement>('.el')) Object.defineProperty(x, 'textContent', { configurable: true, get: () => (read.add(x.dataset.id!), text.get!.call(x)) });
  type(el('p2'), 'A');
  eq('cue: a letter in it reads only its paragraph', [...read], ['p2']);
}

// ---------------------------------------------------------------- one paragraph asked for (#695: with every key in a synopsis)
{
  const { ed, root, el } = editor(long(100));
  await settle();
  ed.setMeta('p0', { synopsis: 'O čem to je' });
  type(el('p3'), '!');
  eq('one paragraph: as in the whole script', [ed.getBlock('p0'), ed.getBlock('p3')], [ed.getBlocks()[0], ed.getBlocks()[3]]);
  type(el('p3'), '?');
  eq('one paragraph: what was typed is in it at once', ed.getBlock('p3')?.text, 'Ahoj, kdo je tam?!?');
  const read = new Set<string>();
  const text = Object.getOwnPropertyDescriptor(Element.prototype, 'textContent') ?? Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
  for (const x of root.querySelectorAll<HTMLElement>('.el')) Object.defineProperty(x, 'textContent', { configurable: true, get: () => (read.add(x.dataset.id!), text.get!.call(x)) });
  type(el('p3'), '.');
  read.clear();
  ed.getBlock('p0');
  eq('one paragraph: no other is read for it', [...read].filter((id) => id !== 'p0'), []);
  eq('one paragraph: not there', ed.getBlock('nikde'), undefined);
}

// ---------------------------------------------------------------- a colleague's change: the caret stays where it stands (#715)
{
  const { ed, root, el } = editor(long(12));
  await settle();
  root.tabIndex = 0;
  root.focus();
  const sel = getSelection()!;
  const put = (id: string, at: number) => sel.collapse(el(id).firstChild, at);
  const caret = () => [(sel.focusNode?.parentElement?.closest('.el') as HTMLElement | null)?.dataset.id, sel.focusOffset, sel.isCollapsed];
  const theirs = (f: (b: Block) => Block) => ed.applyExternal(ed.getBlocks().map(f), true, []);
  put('p1', 7);
  theirs((b) => (b.id === 'p6' ? { ...b, text: 'Kolega psal jinde.' } : b));
  eq('colleague: writes elsewhere, the caret stays', [document.activeElement === root, caret(), el('p6').textContent], [true, ['p1', 7, true], 'Kolega psal jinde.']);
  theirs((b) => (b.id === 'p1' ? { ...b, text: `Ano. ${b.text}` } : b));
  eq('colleague: writes before the caret, it moves with its text', caret(), ['p1', 12, true]);
  const blocks = ed.getBlocks();
  ed.applyExternal([blocks[1], blocks[0], ...blocks.slice(2)], true, []);
  eq('colleague: moves the paragraph with the caret, it stays in it', caret(), ['p1', 12, true]);
  sel.setBaseAndExtent(el('p1').firstChild!, 2, el('p1').firstChild!, 5);
  theirs((b) => (b.id === 'p6' ? { ...b, text: 'A znovu.' } : b));
  eq('colleague: writes elsewhere, a selection stays (#823)', [caret(), sel.anchorOffset], [['p1', 5, false], 2]);
}

// ---------------------------------------------------------------- what the browser leaves behind is still put right
{
  const { ed, root, el } = editor(long(12));
  await settle();
  type(el('p1'), 'x');
  const input = () => root.dispatchEvent(new Event('input'));
  const now = () => ed.getBlocks().map((b) => b.id);

  // Foreign markup in one paragraph.
  el('p4').innerHTML = 'Jedna <b>dvě</b> tři';
  input();
  eq('repair: markup in the paragraph changed becomes text', [ed.getBlocks()[4].text, el('p4').querySelector('b')], ['Jedna dvě tři', null]);
  // A text put straight into the script.
  root.insertBefore(document.createTextNode('Volný text'), el('p6'));
  const had = ed.blockIds();
  input();
  eq('repair: a text beside the paragraphs becomes one', [ed.getBlocks()[6].text, ed.getBlocks()[6].type, ed.getBlocks().length], ['Volný text', 'action', 13]);
  eq('repair: …and has an id at once', [had.size, ed.blockIds().size, ed.blockIds().has(now()[6])], [12, 13, true]);
  // The browser split a paragraph in two with the same id.
  const twin = el('p8').cloneNode(true) as HTMLElement;
  el('p8').after(twin);
  eq('repair: with two of one id, the first is found', ed.blockEl('p8') === el('p8') && el('p8') !== twin, true);
  input();
  eq('repair: the second one gets an id of its own', [new Set(now()).size === now().length, now().filter((x) => x === 'p8').length, ed.blockEl(twin.dataset.id!) === twin], [true, 1, true]);
  // Only an id changed.
  el('p9').dataset.id = 'p10';
  input();
  eq('repair: an id changed to one that is there', [new Set(now()).size === now().length, now().includes('p10')], [true, true]);
  eq('repair: … read as it is on the page', now(), Array.from(root.children, (x) => (x as HTMLElement).dataset.id));
  // An unknown type.
  el('p1').dataset.type = 'nesmysl';
  input();
  eq('repair: an unknown type is action', el('p1').dataset.type, 'action');
  // A paragraph emptied.
  el('p2').replaceChildren();
  input();
  eq('repair: an emptied one can be clicked into', el('p2').innerHTML, '<br>');
  // Taken out by the browser: known right away, before any event.
  const gone = el('p3');
  ed.blockEl('p3');
  gone.remove();
  eq('at once: a paragraph taken out is not found, asked first of all', ed.blockEl('p3'), null);
  eq('at once: a paragraph taken out is gone from every list', [ed.blockIds().has('p3'), ed.blockEl('p3'), ed.blockOrder().has('p3'), now().includes('p3')], [false, null, false, false]);
  root.append(gone);
  eq('at once: …and put elsewhere it is there', [ed.blockIds().has('p3'), ed.blockEl('p3') === gone, ed.blockIdAt(now().length - 1)], [true, true, 'p3']);
  // Changed while it was out of the page, where nothing is watched.
  gone.remove();
  ed.getBlocks();
  gone.textContent = 'Jinde napsané';
  gone.dataset.type = 'shot';
  root.append(gone);
  eq('at once: …changed meanwhile, it is read again', ed.getBlocks().filter((b) => b.id === 'p3').map((b) => [b.type, b.text]), [['shot', 'Jinde napsané']]);
  const given = ed.getBlocks();
  given[0].text = 'Změněno v kopii';
  eq('the blocks given out are copies', ed.getBlocks()[0].text === 'Změněno v kopii', false);
  root.replaceChildren();
  input();
  eq('repair: an emptied script has a paragraph', [root.children.length, ed.getBlocks()[0].type], [1, 'action']);
}

// ---------------------------------------------------------------- the changed paragraphs only = all of them
{
  const rnd = rndFrom(5);
  const start = long(30);
  const marks = [{ blockId: 'p1', start: 0, end: 5, kind: 'bold' as const }, { blockId: 'p4', start: 6, end: 12, kind: 'italic' as const }];
  const pair = [editor(start), editor(start)];
  for (const { ed } of pair) ed.load(start, marks);
  await settle();
  /** The second editor looks through all its paragraphs on every key, as before #708. */
  const whole = pair[1].ed as unknown as { all: boolean };
  /** What an editor holds and shows; new ids by their order. */
  const state = ({ ed, root }: (typeof pair)[number]) => {
    const ids = new Map(ed.getBlocks().map((b, i) => [b.id, `#${i}`]));
    const plain = (x: string) => x.replace(/data-id="([^"]*)"/g, (_, id: string) => ids.get(id) ?? '?');
    return JSON.stringify([ed.getBlocks().map((b) => ({ ...b, id: ids.get(b.id) })), [...ed.marksById()].map(([id, m]) => [ids.get(id), m]), plain(root.innerHTML)]);
  };
  eq('repair: (setup) the editor has the switch', typeof whole.all, 'boolean');
  let bad = '';
  let undone = 0;
  for (let step = 0; step < 400 && !bad; step++) {
    const [op, i, j, at] = [rnd(13), rnd(1000), rnd(1000), rnd(8)];
    pair.forEach(({ ed, root }, n) => {
      const kids = root.children;
      const el = kids[i % kids.length] as HTMLElement;
      const other = kids[j % kids.length] as HTMLElement;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const t = w.nextNode() as Text | null;
      if (op < 4 && t) {
        // As the browser types: asked first (the editor starts a step of Zpět), then the letter.
        getSelection()!.collapse(t, Math.min(at, t.data.length));
        const e = new InputEvent('beforeinput', { inputType: 'insertText', data: 'ab'[at % 2], bubbles: true, cancelable: true });
        root.dispatchEvent(e);
        if (!e.defaultPrevented) t.data = t.data.slice(0, at) + 'ab'[at % 2] + t.data.slice(at);
      }
      else if (op === 4) el.append(Object.assign(document.createElement('i'), { textContent: 'cizí' }));
      else if (op === 5) root.insertBefore(document.createTextNode('volný'), el);
      else if (op === 6 && el !== other) (el.append(...other.childNodes), other.remove()); // joined by the browser
      else if (op === 7) el.after(el.cloneNode(true)); // split by the browser: the same id twice
      else if (op === 8 && t) (t.data += ' pryč', el.remove()); // changed and taken out right after
      else if (op === 9) {
        const blocks = ed.getBlocks().map((b, k) => (k === i % kids.length ? { ...b, text: `${b.text} kolega` } : b));
        ed.applyExternal([...blocks, B(`x${step}`, 'action', 'od kolegy')], true, ed.getTextMarks(blocks));
      } else if (op === 10) {
        const was = JSON.stringify(ed.getBlocks());
        ed.undo();
        if (JSON.stringify(ed.getBlocks()) !== was) undone++;
      }
      else if (op === 11) ed.applyPagination(paginate(ed.getBlocks(), 'a4'));
      else if (op === 12) {
        // A colleague changes only the formatting of a paragraph.
        const blocks = ed.getBlocks();
        const b = blocks[i % blocks.length];
        const others = ed.getTextMarks(blocks).filter((m) => m.blockId !== b.id);
        ed.applyExternal(blocks, true, j % 2 && b.text ? [...others, { blockId: b.id, start: 0, end: Math.max(1, at % (b.text.length + 1)), kind: 'bold' }] : others);
      }
      if (n) whole.all = true;
      root.dispatchEvent(new Event('input'));
    });
    if (state(pair[0]) !== state(pair[1])) bad = `step ${step}, change ${op}`;
    // What the editor keeps of the paragraphs is what is on the page.
    const page = [...pair[0].root.children].map((x) => [(x as HTMLElement).dataset.id, (x as HTMLElement).dataset.type, x.textContent]);
    if (JSON.stringify(pair[0].ed.getBlocks().map((b) => [b.id, b.type, b.text])) !== JSON.stringify(page)) bad = `step ${step}, change ${op}: not as on the page`;
    // The formatting drawn is the one it has: nowhere missing, nowhere left behind.
    const by = pair[0].ed.marksById();
    const drawn = [...pair[0].root.children].filter((x) => x.querySelector('.fm')).map((x) => (x as HTMLElement).dataset.id);
    if (JSON.stringify(drawn) !== JSON.stringify(pair[0].ed.getBlocks().filter((b) => by.get(b.id)?.length).map((b) => b.id))) bad = `step ${step}, change ${op}: another formatting drawn`;
    if (pair[0].ed.getBlocks().some((b, k, l) => l.findIndex((x) => x.id === b.id) !== k)) bad = `step ${step}: an id twice`;
  }
  eq('repair: the changed paragraphs only leave the same script as all of them, over 400 changes', bad, '');
  eq('repair: (setup) Zpět really took steps back among them', undone > 10, true);
}

// ---------------------------------------------------------------- dual dialogue: the row of speeches around the caret
{
  const c = (i: number, dual = false) => [B(`c${i}`, 'character', 'PETR', dual ? { dual: 1 } : {}), B(`n${i}`, 'note', 'pozn'), B(`d${i}`, 'dialogue', 'Ahoj.')];
  const { ed, el, root } = editor([B('a', 'action', 'x'), ...c(1), ...c(2, true), ...c(3), B('b', 'action', 'y'), ...c(4), B('z', 'action', 'z'), ...c(5), ...c(6)]);
  await settle();
  const at = (id: string) => {
    const t = el(id).firstChild!;
    getSelection()!.collapse(t, 1);
    return ed.dualAction();
  };
  eq('dual: in a pair, beside one, alone, two alone, in an action', ['c1', 'd2', 'd3', 'd4', 'd5', 'n6', 'a', 'z'].map(at), ['break', 'break', null, null, 'make', 'make', null, null]);
  at('d6');
  ed.toggleDual();
  eq('dual: made on the right cue', ed.getBlocks().filter((b) => b.dual).map((b) => b.id), ['c2', 'c6']);
  const draw = () => ed.applyPagination(paginate(ed.getBlocks(), 'a4'));
  draw();
  eq('dual: (setup) the columns are drawn', [root.querySelectorAll('[data-dual-up]').length, root.querySelectorAll('[data-dual-after]').length], [2, 1]);
  eq('dual: drawn again the same, nothing is written', writes(root, draw), 0);
}

// ---------------------------------------------------------------- spelling
{
  const words = ['dům', 'okno', 'chiba', 'Petr', 'PETROVI', 'don’t', 'vlak', 'zpatky', 'noc', 'Kuba'];
  const wrong = new Set(['chiba', 'zpatky', "don't"]);
  const rnd = rndFrom(11);
  const text = () => Array.from({ length: 1 + rnd(6) }, () => words[rnd(words.length)]).join(' ');
  const answered = new Set<string>();
  const asked: string[] = [];
  const from = { verdict: (w: string) => (asked.push(w), answered.has(w) ? !wrong.has(w) : undefined) };
  let blocks = Array.from({ length: 40 }, (_, i) => B(`b${i}`, i % 7 ? 'action' : 'character', text()));
  const found = new ScriptMisses();
  let known = knownWords(blocks, undefined, [], 'cs');
  let key = knownKey(blocks, undefined, [], 'cs');
  let same = true;
  for (let step = 0; step < 300; step++) {
    const k = rnd(10);
    const i = rnd(blocks.length);
    if (k < 6) blocks = blocks.map((b, j) => (j === i ? { ...b, text: text() } : b));
    else if (k === 6) blocks = blocks.filter((_, j) => j !== i || blocks.length < 10);
    else if (k === 7) blocks = [...blocks.slice(0, i), B(`n${step}`, 'action', text()), ...blocks.slice(i)];
    const learned = step > 200 ? ['chiba'] : [];
    const now = knownKey(blocks, undefined, learned, 'cs');
    if (now !== key) [known, key] = [knownWords(blocks, undefined, learned, 'cs'), now];
    const ignored = new Set(step % 3 ? [] : ['zpatky']);
    const pure = () => findMisses(blocks, knownWords(blocks, undefined, learned, 'cs'), (w) => (answered.has(w) ? !wrong.has(w) : undefined), ignored);
    const mine = () => found.misses(blocks, known, from, ignored);
    const flat = (l: ReturnType<typeof pure>) => l.map((m) => `${m.blockId} ${m.index} ${m.start} ${m.end} ${m.word}`);
    same &&= JSON.stringify(flat(mine())) === JSON.stringify(flat(pure()));
    // Everything the dictionary has not answered yet is asked about; the answers come only sometimes.
    const ask = new Set(found.words(blocks, known, from));
    same &&= wordsToCheck(blocks, known).every((w) => answered.has(w) || ask.has(w));
    if (rnd(3) === 0) for (const w of ask) answered.add(w);
    same &&= JSON.stringify(flat(mine())) === JSON.stringify(flat(pure()));
    found.tidy(blocks);
  }
  eq('spelling: by paragraph the same as the whole script, over 300 changes', same, true);

  for (const w of wordsToCheck(blocks, known)) answered.add(w);
  found.misses(blocks, known, from);
  asked.length = 0;
  found.misses(blocks, known, from);
  eq('spelling: nothing changed, no word is looked up', [asked.length, found.words(blocks, known, from).length], [0, 0]);
  blocks = blocks.map((b, j) => (j === 3 ? { ...b, type: 'action', text: 'stůl lampa' } : b));
  answered.add('stůl').add('lampa'); // (never a name of a character here)
  found.misses(blocks, known, from);
  eq('spelling: one paragraph changed, only its words are', [...new Set(asked)].sort(), ['lampa', 'stůl']);
  asked.length = 0;
  found.misses(blocks, known, { verdict: from.verdict });
  eq('spelling: another checker, all of them again', new Set(asked).size > 2, true);
  eq('spelling: the known words change with a cue, a name and a learned word', new Set([
    knownKey([B('a', 'character', 'PETR')], undefined, [], 'cs'),
    knownKey([B('a', 'character', 'PETRA')], undefined, [], 'cs'),
    knownKey([B('a', 'character', 'PETR')], undefined, ['x'], 'cs'),
    knownKey([B('a', 'character', 'PETR')], undefined, [], 'en'),
    knownKey([B('a', 'character', 'PETR')], { entities: [{ kind: 'prop', name: 'Meč', aliases: [] }] } as never, [], 'cs'),
    knownKey([B('a', 'character', 'PETR')], { entities: [{ kind: 'character', name: 'Meč', aliases: [] }] } as never, [], 'cs'),
    knownKey([B('a', 'character', 'PETR')], { entities: [{ kind: 'character', name: 'Meč', aliases: ['Dýka'] }] } as never, [], 'cs'),
  ]).size, 7);
  const keep = new KeptKnown();
  const cue = (name: string, text: string) => [B('a', 'character', name), B('b', 'action', text)];
  const first = keep.of(cue('PETR', 'x'), undefined, [], 'cs');
  eq('spelling: the known words stay the same object when only another text changed', keep.of(cue('PETR', 'y'), undefined, [], 'cs') === first, true);
  const second = keep.of(cue('KUBA', 'y'), undefined, [], 'cs');
  eq('spelling: …and are new with another cue', [second === first, second.has('Kuba'), second.has('Petr')], [false, true, false]);
}

// ---------------------------------------------------------------- the scene panel
{
  let on = true;
  let beats: Record<string, { id: string; title: string }[]> = {};
  let words = '';
  let chip = '';
  const chips = () => (chip ? Object.assign(document.createElement('span'), { className: 'test-chip', textContent: chip }) : null);
  const host = div();
  const sb = new Sidebar(host, { select() {}, move() {}, remove() {}, insert() {}, onScreen: () => on, beatsOf: (id) => beats[id] ?? [], workWords: () => words, workChips: chips });
  const list = host.querySelector<HTMLElement>('.scene-list')!;
  const heads = () => [...list.querySelectorAll('.heading')].map((x) => x.textContent);
  const active = () => [...list.querySelectorAll<HTMLElement>('.scene-item.active')].map((x) => x.dataset.index);
  const S = (...names: string[]) => getScenes(names.map((n) => B(n, 'scene', `INT. ${n.toUpperCase()} - DEN`)));
  sb.update(S('a', 'b', 'c'), [], 1);
  eq('panel: the scenes', [heads(), active(), list.querySelectorAll('.scene-add').length], [['INT. A - DEN', 'INT. B - DEN', 'INT. C - DEN'], ['1'], 4]);
  eq('panel: the same scenes, nothing is written', writes(host, () => sb.update(S('a', 'b', 'c'), [], 1)), 0);

  const rows = [...list.children];
  const changed = getScenes([B('a', 'scene', 'INT. A - DEN'), B('b', 'scene', 'INT. JINDE - NOC'), B('c', 'scene', 'INT. C - DEN')]);
  sb.update(changed, [], 1);
  eq('panel: a heading changed, only its row is new', [heads()[1], [...list.children].map((x, i) => x === rows[i])], ['INT. JINDE - NOC', [true, true, true, false, true, true, true]]);
  sb.update(S('a', 'b', 'c'), [], 2);
  eq('panel: the active scene follows', active(), ['2']);
  beats = { b: [{ id: 'x', title: 'Kartička' }] };
  sb.refresh();
  eq('panel: a card linked to a scene shows', [...list.querySelectorAll('.scene-beat')].map((x) => x.textContent), ['Kartička']);
  words = 'stav: Hotovo';
  sb.refresh();
  eq('panel: a status in words too', list.querySelector('.scene-main')!.getAttribute('aria-description'), 'stav: Hotovo');
  sb.update(S('c', 'a', 'b'), [], 0);
  eq('panel: moved scenes', [heads(), active()], [['INT. C - DEN', 'INT. A - DEN', 'INT. B - DEN'], ['0']]);
  // The rows' order after a drag that changed nothing in the script (refused): back as the script is.
  list.append(list.children[1]);
  sb.update(S('c', 'a', 'b'), [], 0);
  eq('panel: rows left elsewhere by a drag go back', heads(), ['INT. C - DEN', 'INT. A - DEN', 'INT. B - DEN']);
  // Locked numbers: a new scene in front changes only the order, not the numbers shown.
  const locked = (...names: string[]) => getScenes(names.map((n) => B(n, 'scene', `INT. ${n.toUpperCase()} - DEN`)), { locked: true, numbers: { a: '1', b: '2' } } as never);
  const at = () => [...list.querySelectorAll<HTMLElement>('.scene-item')].map((x) => `${x.dataset.index} ${x.querySelector('.heading')!.textContent}`);
  sb.update(locked('a', 'b'), [], 0);
  sb.update(locked('x', 'a', 'b'), [], 0);
  eq('panel: locked numbers, a new scene in front: every row leads to its own scene', at(), ['0 INT. X - DEN', '1 INT. A - DEN', '2 INT. B - DEN']);
  // What else a row shows: the plot line's colour, the synopsis, the chips.
  const one = (more: Partial<Block>) => getScenes([B('a', 'scene', 'INT. A - DEN', more)]);
  const line = (color: string) => [{ id: 'l1', name: 'Linka', color }];
  const item = () => list.querySelector<HTMLElement>('.scene-item')!;
  sb.update(one({ color: 'l1' }), line('#111111'), 0);
  const c1 = item().style.getPropertyValue('--c');
  sb.update(one({ color: 'l1' }), line('#222222'), 0);
  eq('panel: the plot line has another colour', [c1, item().style.getPropertyValue('--c')], ['#111111', '#222222']);
  sb.update(one({ synopsis: 'Nová synopse' }), [], 0);
  eq('panel: another synopsis', item().querySelector('.scene-synopsis')?.textContent, 'Nová synopse');
  chip = 'natočeno';
  sb.refresh();
  eq('panel: another chip', item().querySelector('.test-chip')?.textContent, 'natočeno');
  chip = '';
  sb.update([], [], -1);
  eq('panel: no scenes', list.querySelectorAll('.sb-empty').length, 1);
  sb.update(S('a'), [], 0);
  eq('panel: the first scene', [heads(), list.querySelectorAll('.sb-empty').length], [['INT. A - DEN'], 0]);

  // Hidden: nothing is drawn; shown again, it is right.
  on = false;
  eq('hidden panel: nothing is drawn', writes(host, () => (sb.update(S('a', 'b', 'd'), [], 0), sb.setActive(2), sb.refresh())), 0);
  eq('hidden panel: still hidden, still nothing', [writes(host, () => sb.update(S('a', 'b', 'd', 'e'), [], 2)), heads()], [0, ['INT. A - DEN']]);
  on = true;
  sb.shown();
  eq('shown panel: the scenes as they are now, the active one, the count', [heads().length, heads()[3], active(), host.querySelector('.sb-count')!.textContent], [4, 'INT. E - DEN', ['2'], '4']);
  eq('shown panel: shown again, nothing to draw', writes(host, () => sb.shown()), 0);
  // Only what the rows show besides the script changed in a hidden panel.
  on = false;
  beats = { a: [{ id: 'y', title: 'Jiná kartička' }] };
  eq('hidden panel: a card linked meanwhile is not drawn', writes(host, () => sb.refresh()), 0);
  on = true;
  sb.shown();
  eq('shown panel: the card is there', [...list.querySelectorAll('.scene-beat')].map((x) => x.textContent), ['Jiná kartička']);
  // A filter whose value went while the panel was hidden is gone, also when the value came back later.
  const loc = host.querySelector<HTMLSelectElement>('.sb-loc')!;
  loc.value = 'B';
  loc.dispatchEvent(new Event('change'));
  eq('filter: (setup) one scene', heads(), ['INT. B - DEN']);
  on = false;
  sb.update(S('a', 'c'), [], 0);
  sb.update(S('a', 'b'), [], 0);
  on = true;
  sb.shown();
  eq('filter: its value gone in a hidden panel, all scenes again', [loc.value, heads()], ['', ['INT. A - DEN', 'INT. B - DEN']]);
}

// ---------------------------------------------------------------- the app (main.ts can't run here)
{
  const main = readProjectFile('src/main.ts').replace(/\r\n/g, '\n');
  const body = (name: string) => new RegExp(`function ${name}\\([^]*?\\n}\\n`).exec(main)?.[0] ?? '';
  eq('app: the panel says whether it is on screen', /onScreen: \(\) => !\$\('#sidebar'\)\.hidden && !document\.body\.classList\.contains\('sidebar-hidden'\)/.test(main), true);
  eq('app: what came meanwhile is drawn when the panel is shown – another workspace, its button', [body('applyScenePanel').includes('sidebar.shown();'), body('toggleScenePanel').includes('sidebar.shown();')], [true, true]);
  eq('app: the workspace sets the panel before it is drawn', main.indexOf("$('#sidebar').hidden = !sidebarOnScreen(layout);") < main.indexOf('  applyScenePanel(layout);\n'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
