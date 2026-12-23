// #518: the cue's suggestions in the real ScriptEditor offer the Bible's characters (its own and, in an episode,
// the season's – D-180, they are the episode Bible's linked items) before they first speak – the names come from
// the app (`knownNames`, main.ts reads the project's Bible), after the script's own names.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const START: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
  { id: 'c1', type: 'character', text: 'PETR' },
  { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
  { id: 'c2', type: 'character', text: '' },
];

/** An editor whose app knows `names` besides the script (undefined = an app without the hook). */
async function editorWith(names: string[] | undefined) {
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, ...(names ? { knownNames: () => names } : {}) });
  ed.load(START.map((b) => ({ ...b })));
  await settle();
  return { root, ed };
}

/** Types `text` into the cue `c2` as the browser does (the text, the caret at its end, an input event). */
function typeInto(root: HTMLElement, text: string) {
  const el = root.querySelector<HTMLElement>('[data-id="c2"]')!;
  el.textContent = text;
  root.focus();
  const node = el.firstChild ?? el;
  const r = document.createRange();
  r.setStart(node, node === el ? 0 : text.length);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  root.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The suggestions shown now (none = the list is hidden). */
const shown = (): string[] => {
  const pops = [...document.querySelectorAll<HTMLElement>('.ac-popup')].filter((p) => !p.hidden);
  return pops.flatMap((p) => [...p.querySelectorAll('.ac-item')].map((i) => i.textContent ?? ''));
};

{
  const { root, ed } = await editorWith(['Eva', 'Olga', 'Petr']);
  typeInto(root, 'E');
  eq('#518 „E“ offers EVA from the Bible (not yet in the script)', shown(), ['EVA']);
  typeInto(root, 'O');
  eq('#518 „O“ offers OLGA', shown(), ['OLGA']);
  typeInto(root, 'P');
  eq('#518 „P“: PETR once (in the script and in the Bible)', shown(), ['PETR']);
  ed.hidePopup();
  root.remove();
}
{
  const { root } = await editorWith(undefined);
  typeInto(root, 'P');
  eq('#518 without the Bible: the script\'s names as before', shown(), ['PETR']);
  typeInto(root, 'E');
  eq('#518 … and nothing else', shown(), []);
  root.remove();
}

// The app gives the editor the Bible's characters with their aliases – the episode's Bible holds the season's too.
const main = readProjectFile('src/main.ts');
eq('#518 main.ts: knownNames = the Bible\'s characters and their aliases', /knownNames: \(\) => state\.project\.bible\.entities\.flatMap\(\(e\) => \(e\.kind === 'character' \? \[e\.name, \.\.\.e\.aliases\] : \[\]\)\)/.test(main), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
