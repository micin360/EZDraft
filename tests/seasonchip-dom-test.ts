// A season's „Série · x/y scénářů“ in the status bar follows the Beat Board at once (#489): „+ Epizoda“,
// „Smazat epizodu“ and Zpět / Znovu change the count without the app's refresh. The real BeatBoard and
// SeasonView wired as in main.ts (the board's change → seasonView.boardChanged()); main.ts itself can't be
// loaded in Node, so its wiring is checked in its source.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BeatBoard } = await import('../src/beatboard');
const { SeasonView } = await import('../src/seasonview');
const { newSeason } = await import('../src/season');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- main.ts wires the board's change to the season's status (the source: main.ts never loads in Node)
{
  const main = readFileSync('src/main.ts', 'utf8');
  const start = main.indexOf('const beatBoard = new BeatBoard(');
  const change = main.slice(main.indexOf('change: () => {', start), main.indexOf('openScene:', start));
  eq('main.ts: the Beat Board’s change updates the season’s status', /\bseasonView\.boardChanged\(\)/.test(change), true);
}

// ---- the status bar's count follows the board
const project = newSeason('Hotel', 6);
const branch = document.createElement('span');
branch.id = 'st-branch';
const host = document.createElement('div');
const bar = document.createElement('div');
bar.id = 'context-bar';
document.body.append(branch, bar, host);
const nope = () => Promise.reject(new Error('v testu není'));
const season = new SeasonView({
  project: () => project,
  shown: () => project,
  locKey: () => null,
  refused: () => false,
  readKey: nope,
  openKey: async () => false,
  pickFile: async () => null,
  createNear: async () => ({ error: 'v testu není' }),
  apply: () => {},
  showBeat: () => {},
  author: () => '',
  say: () => {},
  confirm: async () => false,
});
let changes = 0;
const board = new BeatBoard(
  host,
  {
    change: () => {
      changes++;
      season.boardChanged();
    },
    openScene: () => {},
    exportTeam: () => {},
    toggleSplit: () => {},
    createScene: () => null,
  },
  bar,
);
board.season = season.hooks;
board.load(project.beatBoard);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
season.refresh();
await settle();

const chip = () => document.querySelector('.st-season')?.textContent ?? null;
const buttonOf = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text) ?? null;
eq('a new season of 6 episodes', chip(), 'Série · 0/6 scénářů');

const add = buttonOf('+ Epizoda');
eq('the board offers „+ Epizoda“', !!add, true);
add?.click();
await settle();
eq('„+ Epizoda“: the board has 7 columns', project.beatBoard.acts.length, 7);
eq('…and the status bar counts them at once', chip(), 'Série · 0/7 scénářů');

// The new episode is selected: its inspector offers „Smazat epizodu“ (no cards – no question).
const del = buttonOf('Smazat epizodu');
eq('the inspector offers „Smazat epizodu“', !!del, true);
del?.click();
await settle();
eq('„Smazat epizodu“: 6 columns again', project.beatBoard.acts.length, 6);
eq('…and the status bar follows', chip(), 'Série · 0/6 scénářů');

board.undo();
await settle();
eq('Zpět brings the episode back – counted', chip(), 'Série · 0/7 scénářů');
board.redo();
await settle();
eq('Znovu removes it again – counted', chip(), 'Série · 0/6 scénářů');

// The dialog Série, when open, lists the episodes the board has now.
await season.open();
const items = () => season.el.querySelectorAll('.ssn-ep').length;
eq('the dialog lists 6 episodes', items(), 6);
board.undo();
await settle();
eq('…and 7 after Zpět, while open', items(), 7);
eq('every step went out through the board’s change', changes, 5);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
