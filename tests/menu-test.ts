// Context menu – where the focus goes when the menu closes (D-061, PR A). Pure choice, no DOM.
import { focusAfterClose, CloseReason } from '../src/contextmenu';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const el = (name: string, isConnected = true) => ({ name, isConnected });
const card = el('card');
const canvas = el('canvas');
const gone = el('deleted card', false);
const pick = (reason: CloseReason, to: { name: string; isConnected: boolean } | null, fb: { name: string; isConnected: boolean } | null) =>
  focusAfterClose(reason, to, fb)?.name ?? null;

eq('Esc: focus back where it was', pick('escape', card, canvas), 'card');
eq('chosen item: focus back where it was (before the action runs)', pick('item', card, canvas), 'card');
eq('the element was removed meanwhile (deleted card): the fallback', [pick('escape', gone, canvas), pick('item', gone, canvas)], ['canvas', 'canvas']);
eq('removed and no fallback / fallback removed too: nowhere', [pick('escape', gone, null), pick('item', gone, el('x', false))], [null, null]);
eq('nothing to return to (opened from the page body): the fallback', pick('escape', null, canvas), 'canvas');
const elsewhere: CloseReason[] = ['outside', 'scroll', 'resize', 'blur', 'api'];
eq(
  'click / tap elsewhere, scroll, resize, window blur, closed by code: the focus is left alone',
  elsewhere.map((r) => pick(r, card, canvas)),
  elsewhere.map(() => null),
);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
