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
const { NoticeHost } = await import('../src/noticehost');
const { getSetting, setSetting } = await import('../src/settings');
const { newEntity } = await import('../src/bible');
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
  // A side-only step that changed nothing leaves the history (only when it is the last one).
  ed.redo();
  await settle();
  const noop = { undo: () => {}, redo: () => {} };
  ed.recordSide(noop);
  ed.dropSide(noop);
  ed.undo();
  await settle();
  eq('a dropped empty step: Zpět goes to the step before it', p.scriptColors!.chars.PETR, undefined);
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
  const steps: ColorStep[] = [];
  let ro = false;
  let undos = 0;
  let redos = 0;
  let forgotten = 0;
  const view = new ScriptColorsView({
    project: () => q,
    blocks: () => q.blocks,
    locked: () => (ro ? 'Projekt je jen pro čtení – barvy nejde měnit.' : null),
    step: (s) => {
      steps.push(s);
      return applyColorStep(q, s, 'redo') === 'applied';
    },
    restep: (s) => void applyColorStep(q, s, 'redo', true),
    forget: (s) => {
      forgotten++;
      steps.splice(steps.indexOf(s), 1);
    },
    undo: () => undos++,
    redo: () => redos++,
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
  const key = (target: EventTarget, shift = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? 'Z' : 'z', code: 'KeyZ', ctrlKey: true, shiftKey: shift, bubbles: true }));
  const form = view.rulesDlg.querySelector('form')!;
  key(form);
  eq('Ctrl+Z in the dialog (outside a text field): the editor’s Zpět', undos, 1);
  key(view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!);
  eq('Ctrl+Z in a text field: its own (not the colours)', undos, 1);
  key(form, true);
  eq('Ctrl+Shift+Z: Znovu of what the dialog undid', redos, 1);
  key(form, true);
  eq('Ctrl+Shift+Z with nothing undone in the dialog: nothing', redos, 1);
  for (let i = 0; i < 10; i++) key(form);
  eq('Ctrl+Z reaches only the steps made in this dialog (6 – one undone and redone before), never the script’s typing before it', undos, 7);
  view.rulesDlg.close();
  view.openRules();
  key(view.rulesDlg.querySelector('form')!);
  eq('a dialog opened anew: nothing of its own to undo', undos, 7);
  // A collaborator's change of something else (refresh): the list is not redrawn, a text being typed stays.
  const typing = view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!;
  typing.focus();
  typing.value = 'rozepsan';
  view.refresh();
  eq('refresh without a change of the colours: not redrawn, the typed text stays', [view.rulesDlg.querySelector('input[data-text]') === typing, typing.value], [true, 'rozepsan']);
  q.scriptColors!.rules.push({ id: 'their', field: 'any', text: 'BYT', color: '#333333' });
  view.refresh();
  const again = view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!;
  eq('a collaborator’s rule: redrawn, the focused field keeps what was typed', [view.rulesDlg.querySelectorAll('.hr-row').length, again.value, document.activeElement === again], [2, 'rozepsan', true]);
  q.scriptColors!.rules.pop();
  view.refresh();
  // Left without more typing (the browser sends no `change` for a text put back by the redraw): saved (#572).
  const unsent = steps.length;
  view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!.blur();
  eq('… and is saved, as one step, when the field is left', [steps.length - unsent, q.scriptColors!.rules[0].text], [1, 'rozepsan']);
  // A colour picked twice in one open picker: one step; picked back to where it was: no step at all.
  const before = steps.length;
  const swatch = () => view.rulesDlg.querySelector<HTMLButtonElement>('.hr-row .swatch')!;
  swatch().click();
  const pal = () => [...view.rulesDlg.querySelectorAll<HTMLButtonElement>('.color-pop-swatch')];
  eq('the picker opens inside the dialog (the page around a modal dialog is inert)', pal().length > 0, true);
  const byColor = (c: string) => pal().find((x) => x.getAttribute('aria-label') === `Barva ${c.toUpperCase()}`)!;
  byColor('#e5484d').click();
  byColor('#46a758').click();
  eq('two picks in one open picker: one step, the last colour', [steps.length - before, q.scriptColors!.rules[0].color], [1, '#46a758']);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  eq('closed: the focus back on the swatch', document.activeElement === swatch(), true);
  const n = steps.length;
  swatch().click();
  byColor('#3e8ef7').click();
  byColor('#46a758').click();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  eq('a colour picked back to where it was: the step leaves the history', [forgotten, steps.length, q.scriptColors!.rules[0].color], [1, n, '#46a758']);
  view.rulesDlg.close();
  ro = true;
  view.openRules();
  eq('read-only: nothing can be changed, the reason shown', [view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.disabled, view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!.readOnly, view.rulesDlg.querySelector<HTMLElement>('.colors-lock')!.hidden, view.rulesDlg.querySelector('.colors-lock')!.textContent], [true, true, false, 'Projekt je jen pro čtení – barvy nejde měnit.']);
  view.rulesDlg.close();
  ro = false;
  q.scriptColors!.chars.JANA = '#123456';
  view.openChars();
  eq('characters: every one with its colour, own / automatic', [...view.charsDlg.querySelectorAll<HTMLElement>('.cc-row')].map((r) => [r.dataset.char, r.querySelector('.muted')!.textContent]), [['JANA', '1 replika · vlastní barva']]);
  const k0 = steps.length;
  view.charsDlg.querySelector<HTMLButtonElement>('[aria-label="Vrátit automatickou barvu postavy JANA"]')!.click();
  eq('„Automaticky“: a step, automatic again', [steps.length - k0, q.scriptColors!.chars, view.charsDlg.querySelector('.cc-row .muted')!.textContent], [1, {}, '1 replika · automatická']);
  eq('the key of „Zvýraznit postavy“ named in the dialog', view.charsDlg.textContent!.includes(HIGHLIGHT_KEY), true);
  view.charsDlg.close();
  // A Bible character: one row under its entity, a colour set under its name before follows it; „Automaticky“
  // clears that one too (one step, undone as one).
  const jana = newEntity('character', 'Jana', { aliases: ['JANA'] });
  q.bible.entities.push(jana);
  q.scriptColors!.chars.JANA = '#123456';
  view.openChars();
  const jk = 'ent:' + jana.id;
  eq('a Bible character: its row by the entity, its Bible name, the colour set under its name', [...view.charsDlg.querySelectorAll<HTMLElement>('.cc-row')].map((r) => [r.dataset.char, r.querySelector('.cc-name')!.textContent, r.querySelector('.muted')!.textContent]), [[jk, 'Jana', '1 replika · vlastní barva']]);
  const k1 = steps.length;
  view.charsDlg.querySelector<HTMLButtonElement>('[aria-label="Vrátit automatickou barvu postavy Jana"]')!.click();
  eq('„Automaticky“ of a Bible character: one step, the name’s colour gone', [steps.length - k1, q.scriptColors!.chars], [1, {}]);
  applyColorStep(q, steps[steps.length - 1], 'undo');
  eq('… undone as one', q.scriptColors!.chars, { JANA: '#123456' });
  view.charsDlg.close();
}

// ---- #306, #307, #309: the dialog with the app's own host (a step redraws through refresh, the real
// editor's history under it, a step changed by a collaborator said in the message bar – over the dialog, #320)
{
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
  const q = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Ráno.')]);
  ed.load(q.blocks);
  await settle();
  const SKIP = 'Tuto změnu mezitím upravil kolega – zůstala beze změny.';
  // The app's message bar at its place, moved over an open modal dialog (#320).
  const app = document.createElement('div');
  const bar = document.createElement('div');
  bar.id = 'notice-test';
  bar.setAttribute('role', 'status');
  bar.hidden = true;
  app.append(bar);
  document.body.append(app);
  const barHost = new NoticeHost(bar);
  let skipped = 0;
  // As main.ts (colorStep, colorsChanged): applied, one side-only step, the open dialog refreshed.
  const view: InstanceType<typeof ScriptColorsView> = new ScriptColorsView({
    project: () => q,
    blocks: () => ed.getBlocks(),
    locked: () => null,
    step: (s) => {
      if (applyColorStep(q, s, 'redo') !== 'applied') return false;
      const run = (dir: 'undo' | 'redo') => {
        const r = applyColorStep(q, s, dir);
        if (r === 'skipped') {
          skipped++;
          bar.textContent = SKIP;
          bar.hidden = false;
        }
        if (r === 'applied') view.refresh();
      };
      ed.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
      view.refresh();
      return true;
    },
    restep: () => {},
    forget: () => {},
    undo: () => ed.undo(),
    redo: () => ed.redo(),
  });
  // Typing in the script before the dialog: a step of its own in the editor's history.
  ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === 'a1' ? { ...b, text: 'Ráno. XYZ' } : b)), undefined, true);
  await settle();
  const script = () => ed.getBlocks()[1].text;
  view.openRules();
  view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.click();
  // #309: the text committed as the pointer goes down on ✕ – the row is not redrawn, the click lands.
  const text = view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!;
  const del = view.rulesDlg.querySelector<HTMLButtonElement>('[aria-label="Smazat pravidlo 1"]')!;
  text.value = 'kavárna';
  text.dispatchEvent(new Event('change', { bubbles: true }));
  eq('#309 text committed: a step, the row not redrawn (its buttons the same)', [q.scriptColors!.rules[0].text, view.rulesDlg.querySelector('[aria-label="Smazat pravidlo 1"]') === del, view.rulesDlg.querySelector('input[data-text]') === text, view.rulesDlg.querySelector('.hr-count')!.textContent], ['kavárna', true, true, '1 scéna']);
  del.click();
  eq('#309 … so the first click on ✕ deletes the rule', q.scriptColors!.rules.length, 0);
  // A collaborator's change (refresh) still redraws the dialog after a commit.
  q.scriptColors!.rules.push({ id: 'their', field: 'any', text: 'BYT', color: '#333333' });
  view.refresh();
  eq('#309 refresh after a commit: a collaborator’s rule shown', view.rulesDlg.querySelectorAll('.hr-row').length, 1);
  q.scriptColors!.rules.pop();
  view.refresh();
  // #306: Ctrl+Z on the dialog itself (its title clicked – the dialog focused) reaches only its steps.
  const zkey = (target: EventTarget) => {
    const e = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const rulesNow = () => q.scriptColors!.rules.length;
  eq('#306 Ctrl+Z on the dialog: the delete undone, the browser’s own undo stopped', [zkey(view.rulesDlg), rulesNow(), script()], [true, 1, 'Ráno. XYZ']);
  zkey(view.rulesDlg);
  zkey(view.rulesDlg);
  eq('#306 … the text and the added rule undone, the script’s typing kept', [rulesNow(), script()], [0, 'Ráno. XYZ']);
  eq('#306 more Ctrl+Z on the dialog: nothing more (the browser’s own undo stopped too)', [zkey(view.rulesDlg), rulesNow(), script()], [true, 0, 'Ráno. XYZ']);
  // The browser's own undo arriving at the script while the focus is elsewhere (a field whose own steps ran out).
  const input = () => new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true });
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  const ev = input();
  root.dispatchEvent(ev);
  await settle();
  eq('#306 the browser’s undo with the focus outside the script: nothing undone, stopped', [script(), ev.defaultPrevented], ['Ráno. XYZ', true]);
  field.remove();
  view.rulesDlg.close();
  root.focus();
  root.dispatchEvent(input());
  await settle();
  eq('#306 … with the focus in the script: its Zpět (the typing undone)', script(), 'Ráno.');
  ed.redo();
  await settle();
  // The colour picker in the dialog: Ctrl+Z there changes nothing (its choice is one step still being made).
  view.openRules();
  view.rulesDlg.querySelector<HTMLButtonElement>('[data-add]')!.click();
  view.rulesDlg.querySelector<HTMLButtonElement>('.hr-row .swatch')!.click();
  const pop = view.rulesDlg.querySelector<HTMLElement>('.color-pop')!;
  const modes = pop.querySelector<HTMLElement>('.color-pop-modes')!;
  eq('#308 the picker’s modes in Czech, named for screen readers', [[...modes.querySelectorAll('button')].map((b) => b.textContent), modes.getAttribute('role'), modes.getAttribute('aria-label')], [['Vzorník', 'Barevné kolo'], 'group', 'Způsob výběru barvy']);
  eq('#306 Ctrl+Z in the open colour picker: nothing undone', [zkey(pop.querySelector('button')!), rulesNow()], [true, 1]);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  // #307: Zpět of a rule a collaborator changed meanwhile – skipped and said in the message bar, which is
  // in the open dialog (#320: the page under a modal dialog is inert), back at its place once it closes.
  await settle();
  const said = () => (bar.hidden ? '' : bar.textContent);
  eq('#307 the bar in the open dialog, nothing said yet', [bar.parentElement === view.rulesDlg, said()], [true, '']);
  const t2 = view.rulesDlg.querySelector<HTMLInputElement>('input[data-text]')!;
  t2.value = 'les';
  t2.dispatchEvent(new Event('change', { bubbles: true }));
  q.scriptColors!.rules[0] = { ...q.scriptColors!.rules[0], text: 'KOLEGA' };
  view.refresh();
  zkey(view.rulesDlg);
  eq('#307 Zpět of a rule changed by a collaborator: theirs kept, said in the bar over the dialog', [q.scriptColors!.rules[0].text, skipped, said(), bar.parentElement === view.rulesDlg], ['KOLEGA', 1, SKIP, true]);
  view.rulesDlg.close();
  await settle();
  eq('#307 the dialog closed: the bar back at its place', bar.parentElement === app, true);
  barHost.disconnect();
  app.remove();
  root.remove();
}

// ---- where the app offers it
{
  const main = readProjectFile('src/main.ts');
  const html = readProjectFile('index.html');
  eq('the context bar: „Barvy“ with the key in its tooltip', /id="btn-colors"[^>]*data-tool="colors"[^>]*data-action="colorsMenu"[^>]*title="[^"]*Ctrl\+Shift\+H/.test(html), true);
  eq('the File menu: Barvy scénáře with the commands and the key', [/label: 'Barvy scénáře', submenu: colorsMenu\(\)/.test(main), /hint: HIGHLIGHT_KEY, action: \(\) => toggleCharHighlight\(\)/.test(main), /'Barvy záhlaví scén…'/.test(main), /'Barvy postav…'/.test(main)], [true, true, true, true]);
  eq('Ctrl+Shift+H toggles it, not under another dialog or the hub', /e\.shiftKey && letter === 'h'[\s\S]{0,600}!c\.hubOpen && \(!c\.modalOpen \|\| own\)[\s\S]{0,120}toggleCharHighlight\(\)/.test(main), true);
  // The second argument of showNotice is the number of conflicts, not a time: a number there would show
  // „Zobrazit konflikty“ and keep the bar up.
  eq('„Zvýraznit postavy“ said as a plain message (no conflicts, goes by itself)', /function toggleCharHighlight\(\)[\s\S]{0,400}'Zvýraznění postav je vypnuté\.', 0\)/.test(main), true);
  eq('no message anywhere in the app with a time given as its number of conflicts', /showNotice\([^;]*, [1-9]\d{2,}\)/.test(main), false);
  eq('a shared project’s unknown colours are locked until the shared ones are shown', /state\.project\.share && !state\.project\.scriptColors\) return 'Barvy sdíleného projektu/.test(main), true);
  eq('Zpět / Znovu of a colour step: skipped and said when a collaborator changed it (D-140), in the bar (over the dialog, #307, #320)', /const r = applyColorStep\(state\.project, s, dir\);[^;]*?if \(r === 'skipped'\) showNotice\(UNDO_SKIPPED_MSG, 0\);/.test(main), true);
  eq('the print and sides dialogs: the colours option', [/id="form-print"[\s\S]*name="colors"[\s\S]*<\/form>/.test(html), /id="form-sides"[\s\S]*name="colors"[\s\S]*<\/form>/.test(html)], [true, true]);
  eq('a change of the colours is a step of the editor’s history; drawn on every refresh', [/editor\.recordSide\(/.test(main), /editor\.applyColors\(scriptColorMap\(blocks\)\)/.test(main)], [true, true]);
  eq('collaborators’ colours applied, no longer partial', /pr\.scriptColors = p\.scriptColors;\s*colorsPartial\.delete\(pr\);/.test(main), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
