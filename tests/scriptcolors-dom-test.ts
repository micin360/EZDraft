// Colours of the script in the DOM (#278, D-147): the real ScriptEditor draws the block colours and a change
// of the colours is one step of its Zpět / Znovu (the script stays); the print keeps them when asked (also
// sides, never on a crossed-out scene); the dialogs record a step per change; where the app offers it, with
// the key of „Zvýraznit postavy“ in the tooltip and the File menu.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { applyColorStep, colorMap, charStep, rulesStep, newRule } = await import('../src/scriptcolors');
const { ScriptColorsView, HIGHLIGHT_KEY } = await import('../src/scriptcolorsview');
const { getSetting, setSetting } = await import('../src/settings');
type Block = import('../src/types').Block;
type ColorStep = import('../src/scriptcolors').ColorStep;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

const p = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.')]);

// ---- the editor: colours drawn, a step of Zpět / Znovu
{
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  let changes = 0;
  const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
  ed.load(p.blocks);
  await settle();
  const paint = () => ed.applyColors(colorMap(ed.getBlocks(), p.scriptColors, { characters: getSetting('charHighlight') === 'on', bible: p.bible }));
  const hl = () => [...root.querySelectorAll<HTMLElement>('.el')].map((el) => el.dataset.hl ?? '');
  eq('„Zvýraznit postavy“ is off by default (a device preference)', getSetting('charHighlight'), 'off');
  paint();
  eq('no rules, characters off: nothing coloured', hl(), ['', '', '', '', '']);
  // A rule added as the app does it: applied, then one side-only step.
  const step = (s: ColorStep) => {
    applyColorStep(p, s, 'redo');
    ed.recordSide({ undo: () => (applyColorStep(p, s, 'undo'), paint()), redo: () => (applyColorStep(p, s, 'redo'), paint()) });
    paint();
  };
  step(rulesStep(p.scriptColors!.rules, { add: newRule('time', 'noc', '#3e63dd') })!);
  eq('a rule colours its heading: tint and mark', [hl(), root.querySelector<HTMLElement>('[data-id="s2"]')!.style.getPropertyValue('--hl-mark'), root.querySelector<HTMLElement>('[data-id="s2"]')!.style.getPropertyValue('--hl').startsWith('rgba(62, 99, 221')], [['', '', '', '#3e63dd', ''], '#3e63dd', true]);
  const text = () => ed.getBlocks().map((b) => b.text).join('|');
  const before = text();
  ed.undo();
  await settle();
  eq('Zpět: the rule is gone, the heading plain, the script the same', [p.scriptColors!.rules.length, hl(), text()], [0, ['', '', '', '', ''], before]);
  ed.redo();
  await settle();
  eq('Znovu: back', [p.scriptColors!.rules.length, hl()[3]], [1, '#3e63dd']);
  // Characters on: a character's dialogue tinted; its own colour a step too.
  setSetting('charHighlight', 'on');
  paint();
  eq('characters on: the cue and its dialogue', [hl()[1] !== '', hl()[1] === hl()[2], hl()[4]], [true, true, '']);
  step(charStep(p.scriptColors, 'PETR', '#123456')!);
  eq('a character’s own colour', [hl()[1], hl()[2]], ['#123456', '#123456']);
  ed.undo();
  await settle();
  eq('Zpět: automatic again', [p.scriptColors!.chars, hl()[1] !== '#123456'], [{}, true]);
  ed.redo();
  await settle();
  eq('Znovu: own colour again', hl()[1], '#123456');
  // A typed edit after a colour step: Zpět undoes the typing first, then the colour.
  ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === 'a2' ? { ...b, text: 'Tma. Ticho.' } : b)), undefined, true);
  await settle();
  ed.undo();
  await settle();
  eq('the typing undone first, the colour stays', [text(), p.scriptColors!.chars.PETR], [before, '#123456']);
  ed.undo();
  await settle();
  eq('then the colour', p.scriptColors!.chars.PETR, undefined);
  setSetting('charHighlight', 'off');
  eq('the editor fired its change events (saved like any edit)', changes > 0, true);
  root.remove();
}

// ---- print
{
  let printed = 0;
  (window as unknown as { print: () => void }).print = () => void printed++;
  const root = document.createElement('div');
  root.id = 'print-root';
  document.body.append(root);
  const q = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('c1', 'character', 'JANA'), B('d1', 'dialogue', 'Ahoj.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.')]);
  q.scriptColors = { rules: [{ id: 'r', field: 'time', text: 'NOC', color: '#3e63dd' }], chars: { JANA: '#e5484d' } };
  const scenes = getScenes(q.blocks);
  const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(q.blocks.map((b, i) => [b.id, i])), colors: colorMap(q.blocks, q.scriptColors, { characters: true }) };
  const hl = () => [...root.querySelectorAll<HTMLElement>('.print-body .el')].map((el) => el.dataset.hl ?? '');
  printProject(q, { ...DEFAULT_PRINT, titlePage: false }, ctx);
  eq('print without the option: no colours', hl(), ['', '', '', '', '']);
  printProject(q, { ...DEFAULT_PRINT, titlePage: false, colors: true }, ctx);
  eq('print with the option: the editor’s colours', hl(), ['', '#e5484d', '#e5484d', '#3e63dd', '']);
  eq('the tint is set on the printed element', root.querySelector<HTMLElement>('.print-body .el[data-hl]')!.style.getPropertyValue('--hl').startsWith('rgba('), true);
  printProject(q, { ...DEFAULT_PRINT, colors: true }, { ...ctx, sides: { sceneIds: new Set(['s2']), label: 'SIDES' } });
  eq('sides: never on a crossed-out scene', [...root.querySelectorAll<HTMLElement>('.sides-cut .el')].map((el) => el.dataset.hl ?? ''), ['', '', '']);
  eq('sides: the chosen scene coloured', [...root.querySelectorAll<HTMLElement>('.print-body > .el')].map((el) => el.dataset.hl ?? ''), ['#3e63dd', '']);
  eq('printed', printed, 3);
  root.remove();
}

// ---- the dialogs
{
  const q = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('c1', 'character', 'JANA'), B('d1', 'dialogue', 'Ahoj.'), B('s2', 'scene', 'EXT. LES - NOC')]);
  const steps: ColorSteps = [];
  type ColorSteps = ColorStep[];
  let ro = false;
  let undos = 0;
  const view = new ScriptColorsView({
    project: () => q,
    blocks: () => q.blocks,
    readOnly: () => ro,
    step: (s) => {
      steps.push(s);
      applyColorStep(q, s, 'redo');
    },
    restep: (s) => applyColorStep(q, s, 'redo'),
    undo: () => undos++,
    redo: () => {},
  });
  view.openRules();
  eq('rules: an empty list says what a rule is', view.rulesDlg.querySelector('.hr-list p')?.textContent?.includes('Denní doba'), true);
  view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.click();
  eq('„Přidat pravidlo“: one step, one row', [steps.length, view.rulesDlg.querySelectorAll('.hr-row').length], [1, 1]);
  const input = view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!;
  input.value = 'kavarna';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  eq('typing a text: a step on change, the row counts its scenes', [steps.length, q.scriptColors!.rules[0].text, view.rulesDlg.querySelector('.hr-count')!.textContent], [2, 'kavarna', '1 scéna']);
  const sel = view.rulesDlg.querySelector<HTMLSelectElement>('.hr-row select')!;
  sel.value = 'time';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  eq('changing the part: a step', [steps.length, q.scriptColors!.rules[0].field, view.rulesDlg.querySelector('.hr-count')!.textContent], [3, 'time', '0 scén']);
  view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.click();
  const rows = () => [...view.rulesDlg.querySelectorAll<HTMLElement>('.hr-row')].map((r) => r.dataset.rule);
  const second = rows()[1];
  view.rulesDlg.querySelectorAll<HTMLButtonElement>('.hr-row')[1].querySelector<HTMLButtonElement>('[aria-label^="Posunout pravidlo 2 výš"]')!.click();
  eq('moving a rule up: a step', [steps.length, rows()[0]], [5, second]);
  view.rulesDlg.querySelector<HTMLButtonElement>('[aria-label="Smazat pravidlo 1"]')!.click();
  eq('deleting a rule: a step', [steps.length, rows().length], [6, 1]);
  view.rulesDlg.querySelector('form')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }));
  eq('Ctrl+Z in the dialog (outside a text field): the editor’s Zpět', undos, 1);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }));
  eq('Ctrl+Z in a text field: its own (not the colours)', undos, 1);
  view.rulesDlg.close();
  ro = true;
  view.openRules();
  eq('read-only: nothing can be changed', [view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.disabled, view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!.readOnly], [true, true]);
  view.rulesDlg.close();
  ro = false;
  q.scriptColors!.chars.JANA = '#123456';
  view.openChars();
  eq('characters: every one with its colour, own / automatic', [...view.charsDlg.querySelectorAll<HTMLElement>('.cc-row')].map((r) => [r.dataset.char, r.querySelector('.muted')!.textContent]), [['JANA', '1 replika · vlastní barva']]);
  view.charsDlg.querySelector<HTMLButtonElement>('[aria-label="Vrátit automatickou barvu postavy JANA"]')!.click();
  eq('„Automaticky“: a step, automatic again', [steps.length, q.scriptColors!.chars, view.charsDlg.querySelector('.cc-row .muted')!.textContent], [7, {}, '1 replika · automatická']);
  eq('the key of „Zvýraznit postavy“ named in the dialog', view.charsDlg.textContent!.includes(HIGHLIGHT_KEY), true);
  view.charsDlg.close();
}

// ---- where the app offers it
{
  const main = readProjectFile('src/main.ts');
  const html = readProjectFile('index.html');
  eq('the context bar: „Barvy“ with the key in its tooltip', /id="btn-colors"[^>]*data-tool="colors"[^>]*data-action="colorsMenu"[^>]*title="[^"]*Ctrl\+Shift\+H/.test(html), true);
  eq('the File menu: Barvy scénáře with the commands and the key', [/label: 'Barvy scénáře', submenu: colorsMenu\(\)/.test(main), /hint: HIGHLIGHT_KEY, action: \(\) => toggleCharHighlight\(\)/.test(main), /'Barvy záhlaví scén…'/.test(main), /'Barvy postav…'/.test(main)], [true, true, true, true]);
  eq('Ctrl+Shift+H toggles it', /e\.shiftKey && letter === 'h'[\s\S]{0,200}toggleCharHighlight\(\)/.test(main), true);
  eq('the print and sides dialogs: the colours option', [/id="form-print"[\s\S]*name="colors"[\s\S]*<\/form>/.test(html), /id="form-sides"[\s\S]*name="colors"[\s\S]*<\/form>/.test(html)], [true, true]);
  eq('a change of the colours is a step of the editor’s history; drawn on every refresh', [/editor\.recordSide\(/.test(main), /editor\.applyColors\(scriptColorMap\(blocks\)\)/.test(main)], [true, true]);
  eq('collaborators’ colours applied, no longer partial', /pr\.scriptColors = p\.scriptColors;\s*colorsPartial\.delete\(pr\);/.test(main), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
