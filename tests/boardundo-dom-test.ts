// The Nástěnka and Zpět / Znovu (#193): a scene's colour and synopsis set from its card are steps of
// the script's history (the synopsis grouped like typing), and the board shows the result right away –
// not under a synopsis being typed, then once the focus leaves the board.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
const { ScriptEditor } = await import('../src/editor');
const { Board } = await import('../src/board');
const { getScenes } = await import('../src/scenes');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const root = document.createElement('div');
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
ed.load([
  { id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN', color: 'a' },
  { id: 'a1', type: 'action', text: 'Adam vaří.' },
  { id: 's2', type: 'scene', text: 'EXT. LES - NOC', synopsis: 'Útěk' },
]);
const meta = () => ed.getBlocks().filter((b) => b.type === 'scene').map((b) => [b.id, b.color ?? '', b.synopsis ?? '']);

{
  ed.setMeta('s2', { color: 'b' }, 'step');
  eq('colour: set', meta(), [['s1', 'a', ''], ['s2', 'b', 'Útěk']]);
  ed.undo();
  eq('colour: Zpět takes it back', meta(), [['s1', 'a', ''], ['s2', '', 'Útěk']]);
  ed.redo();
  eq('colour: Znovu puts it again', meta(), [['s1', 'a', ''], ['s2', 'b', 'Útěk']]);
}

{
  ed.setMeta('s1', { synopsis: 'V' }, 'typing');
  ed.setMeta('s1', { synopsis: 'Va' }, 'typing');
  ed.setMeta('s1', { synopsis: 'Var' }, 'typing');
  eq('synopsis: typed', meta()[0], ['s1', 'a', 'Var']);
  ed.undo();
  eq('synopsis: one Zpět takes the whole burst back (and nothing else)', meta(), [['s1', 'a', ''], ['s2', 'b', 'Útěk']]);
  ed.undo();
  eq('then the colour before it', meta(), [['s1', 'a', ''], ['s2', '', 'Útěk']]);
}

{
  ed.setMeta('s1', { color: 'c' });
  ed.undo();
  eq("default 'none': not recorded (the history was undone to its start: Zpět has nothing to take back)", meta()[0][1], 'c');
}

{
  ed.setMeta('a1', { color: 'x' }, 'step'); // a block that had no synopsis or colour at all
  ed.undo();
  eq('Zpět: a block without meta before has none again', ed.getBlocks().find((x) => x.id === 'a1')?.color ?? null, null);
}

{
  ed.setMeta('s1', { synopsis: 'A' }, 'typing');
  ed.setMeta('s2', { synopsis: 'B' }, 'typing'); // right after, in another card
  ed.undo();
  eq("synopsis: another card's typing is a step of its own", meta().map((m) => m[2]), ['A', 'Útěk']);
  ed.undo();
}

{
  const host = document.createElement('div');
  document.body.append(host);
  const noop = () => {};
  const plot = [{ id: 'a', name: 'A', color: '#ff0000' }, { id: 'b', name: 'B', color: '#0000ff' }];
  const typed: string[] = [];
  const board = new Board(host, { open: noop, move: noop, synopsis: (_id, t) => typed.push(t), color: noop, renamePlotLine: (id, n) => { plot.find((p) => p.id === id)!.name = n; }, addPlotLine: () => '', insert: noop, removePlotLine: noop, setPlotLineColor: noop, remove: noop });
  const scenes = (c: string, syn = '') => getScenes([{ id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN', color: c, synopsis: syn }, { id: 's2', type: 'scene', text: 'EXT. LES - NOC' }]);
  const shown = () => host.querySelector<HTMLElement>('.card')?.style.getPropertyValue('--c');
  const synEl = () => host.querySelector<HTMLTextAreaElement>('textarea.synopsis')!;
  board.render(scenes('a'), plot);
  board.update(scenes('b'), plot);
  eq('board: a change from elsewhere is shown at once', shown(), '#0000ff');

  // Typing a synopsis: the app's refresh comes back with the same text – the board is not re-rendered.
  const el = synEl();
  el.focus();
  el.value = 'Vaří';
  el.dispatchEvent(new Event('input', { bubbles: true }));
  board.update(scenes('b', 'Vaří'), plot);
  eq('board: its own typing never re-renders it (same field, still focused)', [synEl() === el, document.activeElement === el, typed], [true, true, ['Vaří']]);

  // Zpět while the synopsis is still focused: shown at once, the focus stays in that scene's synopsis.
  el.setSelectionRange(2, 2);
  board.update(scenes('b', 'Va'), plot);
  eq('board: Zpět under a focused synopsis – shown, focus and caret kept', [synEl() !== el, synEl().value, document.activeElement === synEl(), synEl().selectionStart], [true, 'Va', true, 2]);

  // Renaming a plot line in the legend: no re-render under the name being typed.
  const name = host.querySelector<HTMLInputElement>('.board-legend input[data-plot="a"]')!;
  name.focus();
  name.value = 'Áčko';
  name.dispatchEvent(new Event('input', { bubbles: true }));
  board.update(scenes('b', 'Va'), plot);
  eq('board: a line name being typed is not re-rendered', [host.querySelector('.board-legend input[data-plot="a"]') === name, document.activeElement === name], [true, true]);
  name.blur();
}

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
