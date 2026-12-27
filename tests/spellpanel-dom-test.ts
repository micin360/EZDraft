// The spelling panel in the real SpellCheck and ScriptEditor (#715), with a stand-in for the worker whose answers the
// test holds: a misspelling replaced by another misspelled word is underlined as soon as the answer comes – also when
// it comes after the check that follows the edit.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { SpellRequest, SpellResponse } from '../src/spell/protocol';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

const wrong = new Set(['chiba', 'chibba', 'chybba', 'zpatky']);
/** The words asked about and not answered yet. */
let held: (() => void)[] = [];
const asked: string[] = [];
class FakeWorker {
  private f: (e: { data: SpellResponse }) => void = () => {};
  addEventListener(type: string, f: (e: { data: SpellResponse }) => void) {
    if (type === 'message') this.f = f;
  }
  postMessage(m: SpellRequest) {
    const say = (data: SpellResponse) => this.f({ data });
    if (m.type === 'init') queueMicrotask(() => say({ type: 'ready', ms: 1 }));
    else if (m.type === 'suggest') queueMicrotask(() => say({ type: 'suggested', id: m.id, words: [] }));
    else {
      asked.push(...m.words);
      held.push(() => say({ type: 'checked', id: m.id, wrong: m.words.filter((w) => wrong.has(w)) }));
    }
  }
  terminate() {}
}
class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}
const highlights = new Map<string, FakeHighlight>();
const g = globalThis as unknown as Record<string, unknown>;
g.Worker = FakeWorker;
g.Highlight = FakeHighlight;
(CSS as unknown as { highlights: unknown }).highlights = highlights;
const { ScriptEditor } = await import('../src/editor');
const { SpellCheck, RECHECK_MS } = await import('../src/spell/spellview');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const answer = async () => {
  for (const f of held.splice(0)) f();
  await settle();
};
const checkAgain = () => new Promise((r) => setTimeout(r, RECHECK_MS + 50));

const root = document.body.appendChild(document.createElement('div'));
root.contentEditable = 'true';
const panel = document.body.appendChild(document.createElement('div'));
const viewport = document.body.appendChild(document.createElement('div'));
viewport.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800, left: 0, right: 800, width: 800 }) as DOMRect;
const project = newProject([]);
let lang: 'cs' | 'en' = 'cs';
const editor = new ScriptEditor(root, { change: () => spell.refresh(), caret: () => {} });
const spell = new SpellCheck({
  editor,
  script: root,
  panel,
  project: () => project,
  lang: () => lang,
  setLang: (l) => void (lang = l),
  readOnly: () => false,
  caret: () => null,
  viewport: () => viewport,
  typing: () => false,
  showPanel() {},
  restoreCaret() {},
  say() {},
  storage: () => localStorage,
  historyKey: (e) => e.key === 'z' && (editor.undo(), editor.redo(), true),
});
const B = (id: string, text: string): Block => ({ id, type: 'action', text });
const underlined = () => (highlights.get('spell')?.ranges ?? []).map((r) => r.toString());
const current = () => highlights.get('spell-current')?.ranges.map((r) => r.toString()) ?? [];

editor.load([B('a', 'Je tu chiba v textu.'), B('b', 'Jde zpatky domů.')]);
await settle();
spell.start(1);
await settle();
await answer();
eq('(setup) the misspellings are underlined, the panel is at the first', [underlined(), current()], [['chiba', 'zpatky'], ['chiba']]);

// The answer about the new word comes after the check that follows the edit.
spell.replace('chibba');
eq('replaced: the text', editor.getBlocks()[0].text, 'Je tu chibba v textu.');
eq('replaced: the new word is asked about at once', asked.includes('chibba'), true);
await checkAgain();
eq('no answer yet: only what is known is underlined', underlined(), ['zpatky']);
await answer();
eq('the answer came late: the new misspelling is underlined right away', underlined(), ['chibba', 'zpatky']);

// The answer comes first; a misspelling the panel is not at (from the context menu).
const other = spell.missAt({ index: 0, offset: 7 });
eq('(setup) the panel is at the other one', [current(), other?.word], [['zpatky'], 'chibba']);
spell.replace('chybba', other);
await answer();
eq('the answer came before that check: underlined with it, the panel stays where it was', [underlined(), current()], [['chybba', 'zpatky'], ['zpatky']]);
await checkAgain();
await answer();
eq('… and after it the same', underlined(), ['chybba', 'zpatky']);

// A right word: nothing underlined there.
spell.replace('zpátky');
await answer();
await checkAgain();
eq('replaced by a right word: no underline', underlined(), ['chybba']);

// The last misspelling replaced by a wrong word: the panel goes to it once it is known.
spell.step(1);
eq('(setup) the panel is at the last one', current(), ['chybba']);
spell.replace('chiba');
await settle();
eq('replaced by a word known as wrong: at it at once', [underlined(), current()], [['chiba'], ['chiba']]);
wrong.add('chibva');
spell.replace('chibva');
await checkAgain();
await answer();
eq('replaced by a word not known yet: at it once the answer comes', [underlined(), current()], [['chibva'], ['chibva']]);

// #724: the last misspelling put right – the panel stays where it is when another one is written later.
const status = () => panel.querySelector('.sp-status')!.textContent;
const write = (key: string, text: string) => {
  root.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: key, bubbles: true, cancelable: true }));
  const el = root.querySelector<HTMLElement>('.el[data-id="b"]')!;
  el.textContent = text;
  root.dispatchEvent(new Event('input'));
  spell.refresh();
};
const fresh = async (word: string) => {
  spell.close();
  editor.load([B('a', `Je tu ${word} v textu.`), B('b', 'Jde domů.')]);
  spell.refresh(true);
  await settle();
  await answer();
  spell.start(1);
  await settle();
  await answer();
};
const pageCentre: string[] = [];
Element.prototype.scrollIntoView = function (this: Element) {
  pageCentre.push((this as HTMLElement).dataset.id ?? '');
};
wrong.add('preklep').add('druhej').add('treti');
await fresh('chiba');
eq('#724 (setup) the panel is at the only misspelling', [current(), status()], [['chiba'], 'Chyba 1 z 1']);
spell.replace('ryba');
await settle();
await answer(); // right: no misspelling left
eq('#724 the last one put right: the panel says so', [current(), status()], [[], 'Ve scénáři není žádná chyba v pravopisu.']);
pageCentre.length = 0;
// (Not by a key – text dropped by a colleague, a panel: the check over ends it as well.)
editor.applyExternal(editor.getBlocks().map((b) => (b.id === 'b' ? { ...b, text: 'Jde preklep domů.' } : b)), true, []);
spell.refresh();
await checkAgain();
await answer();
eq('#724 a misspelling there later: underlined, the panel does not go to it', [underlined(), current(), pageCentre, status()], [['preklep'], [], [], 'Chyb ve scénáři: 1. Další najdete klávesou F7.']);

// Written in right after the replacement, before its answer.
await fresh('chiba');
wrong.add('chibwu');
spell.replace('chibwu');
pageCentre.length = 0;
write('d', 'Jde druhej domů.');
await checkAgain();
await answer();
eq('#724 writing goes on before the answer: both underlined, the panel goes nowhere', [underlined(), current(), pageCentre], [['chibwu', 'druhej'], [], []]);
spell.start(1);
eq('#724 … F7 goes to the first one', current(), ['chibwu']);

// The panel closed while its answer is on the way, and opened again later.
await fresh('chiba');
wrong.add('chibwy');
spell.replace('chibwy');
spell.close();
pageCentre.length = 0;
await answer();
await checkAgain();
eq('#724 closed before the answer: underlined, nothing moves', [underlined(), current(), pageCentre, spell.isOpen], [['chibwy'], [], [], false]);
// … and one replaced by a wrong word: gone to, as the answer to it.
await fresh('chiba');
wrong.add('chibwe');
spell.replace('chibwe');
await answer();
eq('#724 replaced by a wrong word, nothing written: the panel is at it', [current(), status()], [['chibwe'], 'Chyba 1 z 1']);
// Another language, the check switched off, Zpět from the panel: over as well.
for (const [name, word, end] of [
  ['another language', 'chibwf', () => {
    const pick = panel.querySelector<HTMLSelectElement>('.sp-lang select')!;
    pick.value = 'en';
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  }],
  ['switched off and on', 'chibwg', () => (spell.setEnabled(false), spell.setEnabled(true))],
  ['Zpět from the toolbar', 'chibwi', () => (editor.undo(), editor.redo())],
  ['another language from the menu', 'chibwj', () => ((lang = 'en'), spell.refresh(true))],
  ['Zpět from the panel', 'chibwh', () => void panel.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))],
] as [string, string, () => void][]) {
  await fresh('chiba');
  wrong.add(word);
  spell.replace(word);
  end();
  pageCentre.length = 0;
  await settle();
  await answer();
  await checkAgain();
  await answer();
  eq(`#724 ${name} before the answer: underlined, the panel goes nowhere`, [underlined(), current(), pageCentre], [[word], [], []]);
  lang = 'cs';
}
// F7 in the script before the words are known asks the panel to go.
await fresh('ryba');
editor.load([B('a', 'Je tu treti v textu.'), B('b', 'Jde domů.')]);
spell.refresh(true);
await settle();
spell.start(1);
root.dispatchEvent(new KeyboardEvent('keydown', { key: 'F7', bubbles: true, cancelable: true }));
await answer();
eq('#724 F7 before the answer: gone to once it comes', current(), ['treti']);
await fresh('chibva');

// The answer comes when the check is off, or for another language: nothing is drawn.
wrong.add('chibwa').add('chibqa');
spell.replace('chibwa');
spell.setEnabled(false);
await answer();
eq('switched off while the answer was on its way: nothing underlined', underlined(), []);
spell.setEnabled(true);
await answer();
await checkAgain();
eq('(setup) on again', underlined(), ['chibwa']);
spell.replace('chibqa', spell.missAt({ index: 0, offset: 7 }));
lang = 'en';
const drawn = highlights.get('spell');
await answer();
eq('another language chosen meanwhile: the late answer draws nothing', highlights.get('spell') === drawn, true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
