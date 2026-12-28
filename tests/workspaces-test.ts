// Workspaces (issue #83, #85, D-081, D-087, D-088): the registry of the seven workspaces, the tool table
// per layout, Alt+1–7, Ctrl+P / zoom per layout, leaving the Bible, applying the table to elements, and
// that index.html, the registry and main.ts agree.
import './offline-setup';
import {
  applyTools,
  escPanel,
  scrollEdges,
  barVisible,
  historyOwner,
  isWorkspaceId,
  keyContext,
  pageKeyFree,
  layoutOf,
  mayLeave,
  panesFor,
  presenceNote,
  scenePanelSetting,
  printTarget,
  scriptOnScreen,
  sidebarOnScreen,
  TOOLS,
  toolState,
  undoKey,
  workspaceForKey,
  altDigit,
  workspaceLabel,
  workspaceSwitcher,
  WORKSPACES,
  zoomKeyStep,
  type KeyLike,
  type Layout,
  type ToolElement,
  type ToolId,
} from '../src/workspaces';
import { shortcutLetter } from '../src/keys';
import { declMap, readProjectFile, readStyle, rules } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const LAYOUTS: Layout[] = ['editor', 'board', 'beats', 'beats+script', 'bible', 'schedule', 'budget', 'export'];

// ---- registry
{
  // The ids are the `view` sent with presence: other clients read them, never rename.
  // A shared registry: a new workspace may be added at the end, so no fixed length (D-138) – the known
  // ones keep their place (their Alt+key) and their labels.
  const known = ['editor', 'board', 'beats', 'bible', 'schedule', 'budget', 'export'];
  eq('workspace ids: the known ones keep their order', WORKSPACES.slice(0, known.length).map((w) => w.id), known);
  eq('workspace ids are unique', new Set(WORKSPACES.map((w) => w.id)).size, WORKSPACES.length);
  eq('labels', WORKSPACES.slice(0, known.length).map((w) => w.label), ['Editor', 'Nástěnka', 'Beat Board', 'Bible', 'Natáčení', 'Rozpočet', 'Export']);
  eq('Alt+key = position', WORKSPACES.map((w) => w.key), WORKSPACES.map((_, i) => i + 1));
  eq('actions are unique', new Set(WORKSPACES.map((w) => w.action)).size, WORKSPACES.length);
  eq('isWorkspaceId', [isWorkspaceId('bible'), isWorkspaceId('beats+script'), isWorkspaceId(undefined), isWorkspaceId('toString')], [true, false, false, false]);
  eq('label of an untrusted value', [workspaceLabel('schedule'), workspaceLabel('nope'), workspaceLabel(42)], ['Natáčení', null, null]);
  eq('tool ids are unique', new Set(TOOLS.map((t) => t.id)).size, TOOLS.length);
  eq(
    'avatar note of an untrusted view (#85)',
    ['editor', 'board', 'beats', 'bible', 'schedule', 'budget', 'export', 'beats+script', 'toString', '__proto__', 42, null, undefined, '<b>'].map(presenceNote),
    ['', ' (Nástěnka)', ' (Beat Board)', ' (Bible)', ' (Natáčení)', ' (Rozpočet)', ' (Export)', '', '', '', '', '', '', ''],
  );
}

// ---- what each layout shows, prints and zooms (#85, D-087, D-088)
{
  const shown = (l: Layout) => panesFor(l).filter((p) => p.visible).map((p) => p.pane);
  eq('panes per layout', LAYOUTS.map(shown), [
    ['editor-view'], ['board-view'], ['beat-view'], ['editor-view', 'beat-view'], ['bible-view'], ['schedule-view'], ['budget-view'], ['export-view'],
  ]);
  eq('the scene panel is remembered per workspace that has it (D-088)', LAYOUTS.map(scenePanelSetting), [
    'scenePanelEditor', 'scenePanelBoard', 'scenePanelBeats', 'scenePanelBeats', null, null, null, null,
  ]);
  eq('every pane is named once', new Set(panesFor('editor').map((p) => p.pane)).size, WORKSPACES.length);
  eq('Ctrl+P: the schedule, the budget and the Beat Board (D-141) their own PDF, the rest the script', LAYOUTS.map((l) => printTarget(l)), [
    'script', 'script', 'outline', 'script', 'script', 'schedule', 'budget', 'script',
  ]);
  eq('#268: in the Beat Board\'s Treatment view Ctrl+P prints the treatment (only there)', LAYOUTS.map((l) => printTarget(l, true)), [
    'script', 'script', 'treatment', 'script', 'script', 'schedule', 'budget', 'script',
  ]);
  const k = (code: string, m: Partial<KeyLike> = {}): KeyLike => ({ code, altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, ...m });
  // Ctrl+Z / Y no view took (#195): the toolbar's ↶ / ↷; never in a field, the hub, a dialog / menu, with Alt / AltGr.
  eq(
    'undo keys: Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, ⌘+Z; other keys and Alt not',
    [k('KeyZ'), k('KeyZ', { shiftKey: true }), k('KeyY'), k('KeyZ', { ctrlKey: false, metaKey: true }), k('KeyY', { shiftKey: true }), k('KeyZ', { altKey: true }), k('KeyZ', { ctrlKey: false }), k('KeyX')].map((e) => undoKey(e, {}, 'board')),
    ['undo', 'redo', 'redo', 'undo', null, null, null, null],
  );
  eq(
    'undo keys: not in a field, under the hub, a dialog or a menu, with AltGr or while composing',
    [undoKey(k('KeyZ'), { inField: true }, 'board'), undoKey(k('KeyZ'), { hubOpen: true }, 'board'), undoKey(k('KeyZ'), { modalOpen: true }, 'board'), undoKey(k('KeyZ', { getModifierState: (x) => x === 'AltGraph' }), {}, 'board'), undoKey(k('KeyZ', { isComposing: true }), {}, 'board')],
    [null, null, null, null, null],
  );
  // D-134: by the letter the layout types – Czech QWERTZ has Z where QWERTY has Y (code KeyY, key 'z').
  eq(
    'undo keys on Czech QWERTZ: the key labelled Z (KeyY) undoes, the one labelled Y (KeyZ) redoes',
    [undoKey(k('KeyY', { key: 'z' }), {}, 'board'), undoKey(k('KeyZ', { key: 'y' }), {}, 'board'), undoKey(k('KeyY', { key: 'Z', shiftKey: true }), {}, 'board')],
    ['undo', 'redo', 'redo'],
  );
  eq(
    'undo keys on a layout without Latin letters (Russian „я“ on KeyZ): by the physical key',
    [undoKey(k('KeyZ', { key: 'я' }), {}, 'board'), undoKey(k('KeyY', { key: 'н' }), {}, 'board')],
    ['undo', 'redo'],
  );
  eq('shortcutLetter: the typed letter, else the physical key, else none', [shortcutLetter({ key: 'Z', code: 'KeyY' }), shortcutLetter({ key: 'ф', code: 'KeyA' }), shortcutLetter({ key: 'ě', code: 'Digit2' }), shortcutLetter({ code: 'KeyS' })], ['z', 'a', '', 's']);
  eq(
    'shortcutLetter: a symbol, a Latin letter with a mark (AltGr), a dead key – no letter, never the physical key (G4)',
    [shortcutLetter({ key: 'ż', code: 'KeyZ' }), shortcutLetter({ key: '#', code: 'KeyX' }), shortcutLetter({ key: 'Dead', code: 'KeyA' }), shortcutLetter({ key: 'Ω', code: 'KeyZ' })],
    ['', '', '', 'z'],
  );
  eq(
    'undo keys: only where there is a history (else the WebView keeps the key)',
    LAYOUTS.map((l) => undoKey(k('KeyZ'), {}, l)),
    ['undo', 'undo', 'undo', 'undo', null, 'undo', null, null],
  );
  eq('paper zoom keys only where the paper is', LAYOUTS.map((l) => zoomKeyStep(k('Equal'), l)), [0.1, null, null, 0.1, null, null, null, null]);
  eq(
    'paper zoom keys: = + − on both rows, ⌘ too; not with Alt or without a modifier; other keys not',
    [
      zoomKeyStep(k('Equal'), 'editor'),
      zoomKeyStep(k('NumpadAdd'), 'editor'),
      zoomKeyStep(k('Minus'), 'editor'),
      zoomKeyStep(k('NumpadSubtract'), 'beats+script'),
      zoomKeyStep(k('Equal', { ctrlKey: false, metaKey: true }), 'editor'),
      zoomKeyStep(k('Equal', { shiftKey: true }), 'editor'),
      zoomKeyStep(k('Equal', { altKey: true }), 'editor'),
      zoomKeyStep(k('Equal', { ctrlKey: false }), 'editor'),
      zoomKeyStep(k('KeyP'), 'editor'),
    ],
    [0.1, 0.1, -0.1, -0.1, 0.1, 0.1, null, null, null],
  );

  // keyContext reads the page as main.ts passes it (Alt+N and Ctrl+P rely on it).
  const page = (classes: string[], found: string[]) => ({
    body: { classList: { contains: (c: string) => classes.includes(c) } },
    querySelector: (sel: string) => (sel.split(',').some((x) => found.includes(x.trim())) ? {} : null),
  });
  const field = { closest: (sel: string) => (sel.includes('textarea') ? {} : null) };
  const plain = { closest: () => null };
  eq('key context: nothing open', keyContext(page([], []), plain), { inField: false, hubOpen: false, modalOpen: false });
  eq('key context: a field, the hub, a dialog, a context menu', [
    keyContext(page([], []), field).inField,
    keyContext(page(['hub-open'], []), null).hubOpen,
    keyContext(page([], ['dialog[open]']), null).modalOpen,
    keyContext(page([], ['.ctx-menu']), null).modalOpen,
  ], [true, true, true, true]);

  // pageKeyFree (#304): a workspace's key pressed outside it – the page, a button; never a field, editable
  // text, a side panel, a dialog, a menu or the hub; an element in a hidden pane counts as the page.
  const el = (matches: string[], editable = false) => ({ isContentEditable: editable, closest: (sel: string) => (sel.split(',').some((x) => matches.includes(x.trim())) ? {} : null) });
  eq('pageKeyFree: the page, a button, a hidden script; not a field, editable text, a side panel, the hub, a dialog, a menu', [
    pageKeyFree(page([], []), null),
    pageKeyFree(page([], []), el([])),
    pageKeyFree(page([], []), el(['[hidden]', '[contenteditable="true"]', 'textarea'], true)),
    pageKeyFree(page([], []), el(['textarea'])),
    pageKeyFree(page([], []), el(['[contenteditable="true"]'], true)),
    pageKeyFree(page([], []), el([], true)), // contenteditable="plaintext-only" / "": editable without the "true" value
    pageKeyFree(page([], []), el(['aside'])),
    pageKeyFree(page(['hub-open'], []), null),
    pageKeyFree(page([], ['dialog[open]']), null),
    pageKeyFree(page([], ['.ctx-menu']), el([])),
  ], [true, true, true, false, false, false, false, false, false, false]);
}

// ---- leaving the Bible and switching (#85, D-088)
{
  const guard = (dirty: boolean, answer: boolean) => {
    const g = { asked: 0, isDirty: () => dirty, confirmLeave: async () => (g.asked++, answer) };
    return g;
  };
  const clean = guard(false, true);
  eq('a clean Bible: no question', [await mayLeave('bible', 'editor', clean), clean.asked], [true, 0]);
  const saved = guard(true, true);
  eq('an item being edited: asked, then leaves', [await mayLeave('bible', 'budget', saved), saved.asked], [true, 1]);
  const refused = guard(true, false);
  eq('saving refused: stays', [await mayLeave('bible', 'editor', refused), refused.asked], [false, 1]);
  const stay = guard(true, false);
  eq('into the Bible, or from another workspace: never asks', [await mayLeave('bible', 'bible', stay), await mayLeave('editor', 'schedule', stay), stay.asked], [true, true, 0]);

  const run = async (from: 'bible' | 'board', dirty: boolean, answer: boolean, to: 'editor' | 'budget') => {
    const log: string[] = [];
    let release: () => void = () => {};
    const g = {
      isDirty: () => dirty,
      confirmLeave: () => new Promise<boolean>((r) => { log.push('ask'); release = () => r(answer); }),
    };
    let cur: string = from;
    const sw = workspaceSwitcher({ current: () => cur as 'bible', bible: g, show: (v) => { cur = v; log.push(`show ${v}`); }, restoreCaret: () => log.push('caret') });
    const first = sw(to);
    const second = sw('schedule'); // while the first asks
    release();
    await first;
    await second;
    return log;
  };
  eq('switch to the Editor: shown, then the caret returns', await run('board', false, true, 'editor'), ['show editor', 'caret']);
  eq('switch elsewhere: no caret', await run('board', false, true, 'budget'), ['show budget']);
  eq('from an edited Bible: asks once, a second switch meanwhile is ignored', await run('bible', true, true, 'budget'), ['ask', 'show budget']);
  eq('saving refused: stays in the Bible', await run('bible', true, false, 'editor'), ['ask']);
}

// ---- layouts
{
  eq(
    'split counts only in the Beat Board',
    [layoutOf('beats', true), layoutOf('beats', false), layoutOf('editor', true), layoutOf('bible', true)],
    ['beats+script', 'beats', 'editor', 'bible'],
  );
  eq('script on screen', LAYOUTS.filter(scriptOnScreen), ['editor', 'beats+script']);
  eq(
    'scene panel only in the Editor, Board and Beat Board (D-081)',
    LAYOUTS.filter(sidebarOnScreen),
    ['editor', 'board', 'beats', 'beats+script'],
  );
  eq(
    'history owner: Nástěnka undoes through the editor (deleting / moving scenes), the Beat Board alone has its own',
    LAYOUTS.map(historyOwner),
    ['editor', 'editor', 'beatBoard', 'editor', null, 'schedule', null, null],
  );
}

// ---- tool table (D-081): V = visible + enabled, Z = visible + disabled, - = hidden
{
  const code = (t: ToolId, l: Layout) => {
    const s = toolState(t, l);
    return s.visible ? (s.enabled ? 'V' : 'Z') : '-';
  };
  //                                  editor board beats b+s bible sched budget export
  // The rows reviewed so far; TOOLS is a shared registry (D-138): a tool without a row is checked below
  // for what holds for every tool, a row once written is checked exactly.
  const table: Partial<Record<ToolId, string>> = {
    hub: '                            V V V V V V V V',
    file: '                           V V V V V V V V',
    workspaces: '                     V V V V V V V V',
    history: '                        V V V V Z V Z Z',
    sidebar: '                        V V V V - - - -',
    elements: '                       V - - V - - - -',
    zoom: '                           V - - V - - - -',
    notes: '                          V - - V - - - -',
    breakdown: '                      V - - V - - - -',
    revisions: '                      V - - V - - - -',
    sceneLock: '                      V - - V - - - -',
    stats: '                          V - - V - - - -',
    check: '                          V - - V - - - -',
    colors: '                         V - - V - - - -',
    beatTools: '                      - - V V - - - -',
    bibleTools: '                     - - - - V - - -',
    scheduleTools: '                  - - - - - V - -',
    budgetTools: '                    - - - - - - V -',
    stElement: '                      V - - V - - - -',
    stScript: '                       V V - V - - - V',
    stWords: '                        V - - V - - - -',
    stWorkspace: '                    - - V - V V V -',
    hint: '                           V - - V - - - -',
  };
  eq('every row of the table is a registry tool', Object.keys(table).filter((id) => !TOOLS.some((t) => t.id === id)), []);
  for (const t of TOOLS) {
    const row = table[t.id];
    if (row) eq(`tool "${t.id}" per layout`, LAYOUTS.map((l) => code(t.id, l)).join(' '), row.trim());
    // Every layout – also a workspace added after the table was written (D-138).
    else eq(`tool "${t.id}" (no row yet): shown in some layout`, [...LAYOUTS, ...WORKSPACES.map((w) => w.id)].some((l) => toolState(t.id, l).visible), true);
  }
  eq('global bar always visible', LAYOUTS.every((l) => barVisible('global', l)), true);
  eq('context bar where it has a tool (the views draw theirs into it – D-088)', LAYOUTS.filter((l) => barVisible('context', l)), ['editor', 'beats', 'beats+script', 'bible', 'schedule', 'budget']);
  eq('the status bar shows something everywhere', LAYOUTS.every((l) => barVisible('status', l)), true);
}

// ---- Alt+1–7
{
  const key = (code: string, mods: Partial<KeyLike> = {}, altGraph = false): KeyLike => ({
    code,
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    getModifierState: (k: string) => altGraph && k === 'AltGraph',
    ...mods,
  });
  eq(
    'Alt+Digit1–7 → the workspaces in order',
    WORKSPACES.map((w) => workspaceForKey(key(`Digit${altDigit(w)}`))),
    WORKSPACES.map((w) => w.id),
  );
  // Czech layout: the digit row gives "+ěščřž" – the physical key decides.
  eq('by the physical key, not the character', workspaceForKey({ ...key('Digit2'), key: 'ě' } as KeyLike), 'board');
  eq('AltGr on Windows (Ctrl+Alt) – typing ~ ˇ ^ … never switches', workspaceForKey(key('Digit1', { ctrlKey: true })), null);
  eq('AltGr reported as a modifier state', workspaceForKey(key('Digit3', {}, true)), null);
  eq('numpad (Alt codes on Windows)', workspaceForKey(key('Numpad1')), null);
  eq('with Shift / ⌘', [workspaceForKey(key('Digit1', { shiftKey: true })), workspaceForKey(key('Digit1', { metaKey: true }))], [null, null]);
  eq('Ctrl+digit without Alt stays the element type', workspaceForKey(key('Digit1', { altKey: false, ctrlKey: true })), null);
  eq('a digit without Alt', workspaceForKey(key('Digit1', { altKey: false })), null);
  eq('outside the workspaces', ['Numpad9', 'Numpad0', 'AltLeft', 'KeyE'].map((c) => workspaceForKey(key(c))), [null, null, null, null]);
  // The tenth workspace (#360, D-181) is on Alt+0.
  eq('Alt+0 → Překlad, the tenth', [workspaceForKey(key('Digit0')), altDigit(WORKSPACES.find((w) => w.id === 'translation')!)], ['translation', 0]);
  eq('Překlad: its own history (↶ ↷), Ctrl+P the script, no paper on screen', [historyOwner('translation'), printTarget('translation'), scriptOnScreen('translation')], ['translation', 'script', false]);
  eq('a held key does not repeat the switch', workspaceForKey(key('Digit2', { repeat: true })), null);
  eq('IME composition', workspaceForKey(key('Digit2', { isComposing: true })), null);
  eq('no getModifierState (plain object) still works', workspaceForKey({ code: 'Digit4', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }), 'bible');
  eq(
    'never in a field, under the hub or a dialog / menu',
    [{ inField: true }, { hubOpen: true }, { modalOpen: true }].map((ctx) => workspaceForKey(key('Digit2'), ctx)),
    [null, null, null],
  );
  eq('in the script (no field) it switches', workspaceForKey(key('Digit5'), { inField: false, hubOpen: false, modalOpen: false }), 'schedule');
}

// ---- applying the table to elements
{
  class FakeButton implements ToolElement {
    hidden = false;
    disabled = false;
    attrs = new Map<string, string>();
    constructor(public dataset: { tool?: string }) {}
    setAttribute(n: string, v: string) {
      this.attrs.set(n, v);
    }
    removeAttribute(n: string) {
      this.attrs.delete(n);
    }
  }
  class FakeSpan {
    hidden = false;
    attrs = new Map<string, string>();
    constructor(public dataset: { tool?: string }) {}
    setAttribute(n: string, v: string) {
      this.attrs.set(n, v);
    }
    removeAttribute(n: string) {
      this.attrs.delete(n);
    }
  }
  const undo = new FakeButton({ tool: 'history' });
  const stats = new FakeButton({ tool: 'stats' });
  const span = new FakeSpan({ tool: 'history' });
  const odd = new FakeButton({ tool: 'nope' });
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...a: unknown[]) => warned.push(a);
  applyTools([undo, stats, span, odd], 'bible');
  console.warn = warn;
  eq('a disabled button gets disabled, stays visible', [undo.hidden, undo.disabled], [false, true]);
  eq('a hidden tool is hidden', stats.hidden, true);
  eq('an element without `disabled` gets aria-disabled', span.attrs.get('aria-disabled'), 'true');
  eq('an unknown tool is left alone and reported', [odd.hidden, odd.disabled, warned.length], [false, false, 1]);
  applyTools([undo, stats, span], 'editor');
  eq('back in the Editor everything is on again', [undo.hidden, undo.disabled, stats.hidden, span.attrs.has('aria-disabled')], [false, false, false, false]);
}

// ---- index.html ↔ registry ↔ main.ts
{
  const html = readProjectFile('index.html');
  const main = readProjectFile('src/main.ts');
  const head = html.slice(html.indexOf('<header id="toolbar">'), html.indexOf('</header>'));
  const g = head.indexOf('id="global-bar"');
  const c = head.indexOf('id="context-bar"');
  eq('the header holds the global bar, then the context bar', g > 0 && c > g, true);

  const buttons = [...head.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
  eq('the toolbar has buttons', buttons.length > 15, true);
  eq('every toolbar button names its tool (data-tool)', buttons.filter((b) => !/\bdata-tool="/.test(b)), []);

  const statusHtml = html.slice(html.indexOf('<footer id="statusbar">'), html.indexOf('</footer>'));
  const tagged = [...head.matchAll(/data-tool="([\w]+)"/g)].map((m) => ({ id: m[1], at: m.index! }));
  const statusTagged = [...statusHtml.matchAll(/data-tool="([\w]+)"/g)].map((m) => m[1]);
  const ids = new Set(TOOLS.map((t) => t.id as string));
  const headIds = new Set(TOOLS.filter((t) => t.bar !== 'status').map((t) => t.id as string));
  const statusIds = new Set(TOOLS.filter((t) => t.bar === 'status').map((t) => t.id as string));
  eq('every data-tool is a registry tool', [...tagged.map((t) => t.id), ...statusTagged].filter((id) => !ids.has(id)), []);
  eq('every registry tool is in index.html', [
    ...[...headIds].filter((id) => !tagged.some((t) => t.id === id)),
    ...[...statusIds].filter((id) => !statusTagged.includes(id)),
  ], []);
  eq(
    'each tool sits in its own bar',
    tagged.filter((t) => (TOOLS.find((x) => x.id === t.id)!.bar === 'global') !== (t.at < c)).map((t) => t.id),
    [],
  );
  // The registry owns `hidden` of [data-tool] elements: never on one whose `hidden` other code sets.
  const taggedTags = [...head.matchAll(/<[a-z]+\b[^>]*\bdata-tool="[^"]*"[^>]*>/g)].map((m) => m[0]);
  const taggedIds = taggedTags.map((t) => /\bid="([\w-]+)"/.exec(t)?.[1]).filter((x): x is string => !!x);
  const hiddenElsewhere = taggedIds.filter((id) => new RegExp(`\\$\\(\\s*'#${id}'\\s*\\)\\.hidden\\s*=`).test(main));
  eq('no data-tool element is hidden by main.ts too', hiddenElsewhere, []);
  eq('presence, account and the notes badge are not registry tools', ['presence', 'account', 'notes-count'].filter((id) => taggedIds.includes(id)), []);

  const sw = [...head.matchAll(/<button\b[^>]*\bdata-workspace="(\w+)"[^>]*>([\s\S]*?)<\/button>/g)];
  eq('switcher buttons in registry order', sw.map((m) => m[1]), WORKSPACES.map((w) => w.id));
  for (const [i, w] of WORKSPACES.entries()) {
    const tag = sw[i]?.[0] ?? '';
    eq(
      `switcher "${w.id}": action, Alt+${altDigit(w)}, label, id`,
      [
        /data-action="(\w+)"/.exec(tag)?.[1],
        /aria-keyshortcuts="([^"]+)"/.exec(tag)?.[1],
        (sw[i]?.[2] ?? '').replace(/<[^>]+>/g, '').trim(),
        /\bid="([\w-]+)"/.exec(tag)?.[1],
      ],
      [w.action, `Alt+${altDigit(w)}`, w.label, `btn-view-${w.id}`],
    );
    eq(`main.ts switches to "${w.id}" from its action`, main.includes(`  ${w.action}: () => switchWorkspace('${w.id}'),`), true);
  }
  // #195: Ctrl+Z / Y no view took = ↶ / ↷; the Nástěnka's plot line chips and
  // the panel of scenes' menu write the scene's line as one step of the script's history.
  eq('main.ts: unhandled Ctrl+Z / Y run the toolbar’s undo / redo (the script’s wait for each other while the key is held, #741)', /undoKey\(e, keyContext\(document[^\n]*layoutOf\(state\.view, state\.split\)\);\n\s*if \(step\) \{\n\s*e\.preventDefault\(\);\n[^\n]*\n\s*const moves = editor\.historyMoves;\n\s*if \(historyOwner\(layoutOf\(state\.view, state\.split\)\) === 'editor'\) editor\.stepByKey\(step, e\);\n\s*else actions\[step\]\(\);\n\s*if \(e\.repeat && editor\.historyMoves !== moves\) refresh\(\);/.test(main), true);
  eq('main.ts: a held key waits for the refresh after a step too (#741)', /\n {2}editor\.untilDrawn\(\);\n\}\n\nfunction sceneAt/.test(main), true);
  // Every place that writes a scene's line (main.ts may get more of them) – at least the chips and the panel menu.
  const lineWrites = main.match(/editor\.setMeta\(id, \{ color \}[^)]*\)/g) ?? [];
  eq('main.ts: the scene’s plot line (chips, panel menu) is an undo step', [lineWrites.length >= 2, lineWrites.filter((w) => !/, 'step'\)$/.test(w))], [true, []]);
  // D-132 (D1): a deleted line's scenes keep their line's key (shown without a line) – nothing in the
  // script is rewritten, so the Beat Board's one undo step brings the line back to them too.
  eq('main.ts: deleting a line never rewrites the scenes’ line', [/setMeta\(b\.id, \{ color: '' \}\)/.test(main), /forgetColor/.test(main), /beatBoard\.deleteLine\(lane\.id\)/.test(main), /beatBoard\.lineDeleteMenu\(lane\.id, \(\) => \{\}\)/.test(main)], [false, false, true, true]);

  eq('main.ts takes View from the registry', /import \{[^}]*\btype View\b[^}]*\} from '\.\/workspaces'/.test(main) && !/^type View =/m.test(main), true);
  const show = main.slice(main.indexOf('function showView('), main.indexOf('function setSplit('));
  eq('showView applies the registry', /applyWorkspaceTools\(layout\)/.test(show) && /applyTools\(/.test(show) && /barVisible\('context'/.test(show), true);
  eq('showView hides the scene panel outside the layouts that own it', /\$\('#sidebar'\)\.hidden = !sidebarOnScreen\(layout\)/.test(show), true);
  eq('the keydown handler asks the registry for Alt+1–7', /workspaceForKey\(e, keyContext\(document, /.test(main), true);
  eq('showView shows the panes of the registry', /for \(const p of panesFor\(layout\)\) \$\(`#\$\{p\.pane\}`\)\.hidden = !p\.visible;/.test(show), true);
  eq('switching goes through the registry switcher (Bible guard, caret)', /const switchWorkspace = workspaceSwitcher\(\{/.test(main) && /restoreCaret: \(\) => editor\.restoreCaret\(\)/.test(main), true);
  eq('the panel button and Ctrl+\ toggle the remembered scene panel', /sidebar: \(\) => toggleScenePanel\(\)/.test(main) && /Backslash: \(\) => toggleScenePanel\(\)/.test(main) && !/classList\.toggle\('sidebar-hidden'\)\s*,/.test(main), true);
  eq('showView applies the remembered scene panel', /applyScenePanel\(layout\)/.test(show), true);
  eq('Ctrl+E switches like the switcher', /KeyE: \(\) => void switchWorkspace\(/.test(main), true);
  eq('Ctrl+P prints what is on screen (D-087)', /KeyP: cmdPrint\b/.test(main) === false && /printTarget\(layoutOf\(state\.view, state\.split\), state\.project\.beatBoard\.view\.mode === 'treatment'\)/.test(main) && /const t = printHere\(\);/.test(main), true);
  eq('Ctrl+P runs the workspace print outside the hub and dialogs', /if \(!c\.hubOpen && !c\.modalOpen\) cmdPrintHere\(\);/.test(main), true);
  eq('a narrow window keeps the scene panel closed', /toggle\('sidebar-hidden', scenePanelNarrow \|\| getSetting\(key\) === 'closed'\)/.test(main), true);
  eq('zoom keys ask the registry first', /zoomKeyStep\(e, layoutOf\(state\.view, state\.split\)\)/.test(main) && !/Equal: \(\) => stepZoom/.test(main), true);
  eq('↶ ↷ follow the registry', ['undo', 'redo'].map((a) => new RegExp(`\\n  ${a}: \\(\\) => \\{\\s*const owner = historyOwner\\(layoutOf\\(state\\.view, state\\.split\\)\\);`).test(main)), [true, true]);
  eq('the old hand-written switcher state is gone', /\$\('#btn-view-\w+'\)\.setAttribute\('aria-pressed'/.test(main), false);

  // Name and save state moved from the status bar to the global bar (same ids, D-081).
  const global = head.slice(g, c);
  eq('name, save and sync state are in the global bar', ['doc-name', 'save-status', 'sync-status', 'cloud-status'].filter((id) => !global.includes(`id="${id}"`)), []);
  const status = html.slice(html.indexOf('<footer id="statusbar">'), html.indexOf('</footer>'));
  eq('… and no longer in the status bar', /id="(doc-name|save-status|sync-status|cloud-status)"/.test(status), false);

  // Print: the bars live in #app, which print hides (print.css).
  eq('the bars are inside #app', html.indexOf('<div id="app">') < html.indexOf('id="global-bar"') && html.indexOf('id="context-bar"') < html.indexOf('<div id="main">'), true);
}

// ---- stylesheet bits the bars rely on
{
  const layout = rules(readStyle('layout.css'));
  const find = (sel: string) => layout.find((r) => r.path.length === 1 && r.path[0] === sel);
  const ctx = declMap(find('.bar-ctx')?.body ?? '');
  eq('the context bar scrolls sideways (no wrapping)', [ctx.get('overflow-x'), /wrap/.test(find('.bar-ctx')?.body ?? '')], ['auto', false]);
  const toolbar = layout.filter((r) => r.path.length === 1 && r.path[0] === '#toolbar').map((r) => r.body).join('\n');
  eq('the toolbar stacks its two bars', declMap(toolbar).get('flex-direction'), 'column');
  const tokens = readStyle('tokens.css');
  eq('bar heights are tokens', /--bar-h:/.test(tokens) && /--ctxbar-h:/.test(tokens), true);
}

// Esc in the side panels (D-088): closes ScriptNotes / the Rozpis scény, keeps a half-written text.
{
  const main = readProjectFile('src/main.ts');
  const at = (panel: string | null, tagName: string, value = '', type?: string) => ({ tagName, type, value, closest: () => (panel ? { id: panel } : null) });
  eq(
    'Esc: empty fields, buttons and checkboxes close the panel; written text keeps it; elsewhere not ours',
    [
      escPanel(at('notes-panel', 'TEXTAREA')),
      escPanel(at('notes-panel', 'TEXTAREA', '  ')),
      escPanel(at('notes-panel', 'TEXTAREA', 'rozepsaná odpověď')),
      escPanel(at('notes-panel', 'INPUT', 'hledám', 'search')),
      escPanel(at('notes-panel', 'INPUT', 'on', 'checkbox')),
      escPanel(at('breakdown-panel', 'BUTTON', '')),
      escPanel(at('breakdown-panel', 'SELECT', 'all')),
      escPanel(at(null, 'TEXTAREA')),
    ],
    ['notes-panel', 'notes-panel', null, null, 'notes-panel', 'breakdown-panel', 'breakdown-panel', null],
  );
  eq('main.ts lets escPanel decide', /const panel = escPanel\(e\.target/.test(main) && /if \(panel === 'notes-panel'\) scriptNotes\.open\(false\);/.test(main), true);
  eq('a conflict asks before leaving the Bible', /goTo: \(c\) => void goToConflictAsked\(c\),/.test(main) && /if \(!leaves \|\| \(await mayLeave\(state\.view, to, bibleView\)\)\) goToConflict\(c\);/.test(main), true);
  eq('Ctrl+P in Natáčení / Rozpočet commits the field being typed in first', /if \(t !== 'script' && document\.activeElement instanceof HTMLElement\) document\.activeElement\.blur\(\);/.test(main), true);
  const ctl = readProjectFile('src/cloud/controller.ts');
  const sn = readProjectFile('src/scriptnotes.ts');
  eq('Enter never cancels: the shared link opens, the note saves', [/if \(e\.key !== 'Enter' \|\| e\.isComposing\) return;\s*e\.preventDefault\(\);\s*go\.click\(\);/.test(ctl), /cancel\.type = 'button'/.test(ctl), /<button type="button" class="btn" value="cancel">Zrušit<\/button>/.test(sn)], [true, true, true]);
}

// The scrolled context bar fades the edges that hide tools.
eq('scrollEdges: start, middle, end, nothing to scroll', [scrollEdges(0, 300, 600), scrollEdges(150, 300, 600), scrollEdges(300, 300, 600), scrollEdges(0, 300, 300), scrollEdges(0.5, 300, 300.6)], [
  { start: false, end: true },
  { start: true, end: true },
  { start: true, end: false },
  { start: false, end: false },
  { start: false, end: false },
]);
{
  const m = readProjectFile('src/main.ts');
  eq('main.ts: an unhandled Ctrl+wheel never zooms the page; the bar fades its hidden edges', [/if \(\(e\.ctrlKey \|\| e\.metaKey\) && !e\.defaultPrevented\) e\.preventDefault\(\);/.test(m), /bar\.classList\.toggle\('fade-end', s\.end\)/.test(m)], [true, true]);
  const bb = readProjectFile('src/beatboard.ts');
  eq('beatboard.ts follows a scale set in another window, not its own writes', /onSetting\('timelineZoom', \(\) => \{\s*if \(!this\.ownZoom && this\.mode === 'timeline'\) this\.renderMain\(\);/.test(bb), true);
}

// #193: the conflict panel's synopsis / colour are part of the script's undo step (never set before it).
{
  const main = readProjectFile('src/main.ts');
  const body = main.slice(main.indexOf('function applyFromPanel('), main.indexOf('\n}\n', main.indexOf('function applyFromPanel(')));
  // exactMeta = true (a step's side and the formatting may follow, #358).
  eq('applyFromPanel: the meta exactly, in the step (replaceBlocks exactMeta), no setMeta before it', [/editor\.replaceBlocks\(p\.blocks, focus, true[,)]/.test(body), /editor\.setMeta\(/.test(body)], [true, false]);
}

// #193: a story line shown from another window – the Beat Board's lane, the Nástěnka's legend, gone said.
{
  const main = readProjectFile('src/main.ts');
  eq('revealIn handles a line: gone check, Beat Board showLine, Nástěnka revealLine by its scene key, its related', [/t\.kind === 'line' \? !state\.project\.beatBoard\.lanes\.some\(\(l\) => l\.id === t\.id\)/.test(main), /else if \(t\.kind === 'line'\) beatBoard\.showLine\(t\.id\);/.test(main), /board\.revealLine\(sceneKey\(lane\)\)/.test(main), /if \(t\.kind === 'line'\) return lineRelated\(/.test(main), /lineMenu: \(key\) =>/.test(main)], [true, true, true, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
