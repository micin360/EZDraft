// Target page count in the DOM (#281, D-148): a change of the layout is one step of the real ScriptEditor's
// Zpět / Znovu (the script stays); the dialog records a step per change (target, fit, reset), refuses a bad
// target, follows „Zachovat standard“ and a read-only project; the print puts the fitted margins and line
// spacing on the script's pages only; the paper's CSS uses the variables; the app offers the commands
// (File › Stránky, the status bar) and the project option in Nastavení.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile, readStyle } from './css-util';
// happy-dom has no showModal on dialogs in every version: a plain open flag is enough here.
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject, pageGeometry } = await import('../src/types');
const { applyLayoutStep, geometryStep, hasFitted, targetStep, keepStandardStep, setGeometryVars } = await import('../src/pagelayout');
const { PageTargetView } = await import('../src/pagetargetview');
const { NoticeHost } = await import('../src/noticehost');
const { paginate, STANDARD_RULES } = await import('../src/paginate');
type Block = import('../src/types').Block;
type LayoutStep = import('../src/pagelayout').LayoutStep;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
function script(n: number): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ id: `s${i}`, type: 'scene', text: `INT. MÍSTO ${i} - DEN` });
    out.push({ id: `a${i}`, type: 'action', text: 'Slovo '.repeat(40 + (i % 7) * 9).trim() });
    out.push({ id: `c${i}`, type: 'character', text: i % 2 ? 'PETR' : 'JANA' });
    out.push({ id: `d${i}`, type: 'dialogue', text: 'Řekne něco. '.repeat(3 + (i % 5)).trim() });
  }
  return out;
}

// ---- the editor: a layout change is a step of Zpět / Znovu, the script stays
{
  const p = newProject(script(3));
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  await settle();
  const text = () => ed.getBlocks().map((b) => b.text).join('|');
  const before = text();
  const step = (s: LayoutStep) => {
    applyLayoutStep(p, s, 'redo');
    ed.recordSide({ undo: () => applyLayoutStep(p, s, 'undo'), redo: () => applyLayoutStep(p, s, 'redo') });
  };
  step(targetStep(p, 2)!);
  step(geometryStep(p, { top: 1, bottom: 0.75, lpi: 6.2 })!);
  eq('two steps: target and fitted layout', p.pageLayout, { top: 1, bottom: 0.75, lpi: 6.2, target: 2 });
  ed.undo();
  await settle();
  eq('Zpět: the fit undone, the target stays, the script the same', [p.pageLayout, text()], [{ top: 1, bottom: 1, lpi: 6, target: 2 }, before]);
  ed.undo();
  await settle();
  eq('Zpět again: nothing left', p.pageLayout, undefined);
  ed.redo();
  ed.redo();
  await settle();
  eq('Znovu twice: all back', p.pageLayout, { top: 1, bottom: 0.75, lpi: 6.2, target: 2 });
  // Typing after the layout step: Zpět undoes the typing first.
  ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === 'a0' ? { ...b, text: 'Jinak.' } : b)), undefined, true);
  await settle();
  ed.undo();
  await settle();
  eq('the typing undone first, the layout stays', [text(), p.pageLayout?.bottom], [before, 0.75]);
  // The paper: the variables of the fitted layout, removed with the standard.
  const wrap = document.createElement('div');
  setGeometryVars(wrap, pageGeometry(p));
  eq('paper variables of a fitted layout', [wrap.style.getPropertyValue('--line'), wrap.style.getPropertyValue('--mt'), wrap.style.getPropertyValue('--mb')], ['calc(1in / 6.2)', '1in', '0.75in']);
  setGeometryVars(wrap, undefined);
  eq('… and gone with the standard', wrap.style.getPropertyValue('--mb'), '');
  root.remove();
}

// ---- print: the fitted pages, the variables on the script's pages only
{
  (window as unknown as { print: () => void }).print = () => {};
  const root = document.createElement('div');
  root.id = 'print-root';
  document.body.append(root);
  const q = newProject(script(40));
  q.meta.title = 'TEST';
  const scenes = getScenes(q.blocks);
  const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(q.blocks.map((b, i) => [b.id, i])) };
  printProject(q, { ...DEFAULT_PRINT, titlePage: true, notes: 'hide' }, ctx);
  const std = root.querySelectorAll('.print-page.screenplay:not(.title-page)').length;
  eq('standard print: as many pages as the editor', std, paginate(q.blocks, q.pageSize).pageCount);
  q.pageLayout = { top: 0.75, bottom: 0.5, lpi: 6.3, target: 1 };
  printProject(q, { ...DEFAULT_PRINT, titlePage: true, notes: 'hide' }, ctx);
  const pages = [...root.querySelectorAll<HTMLElement>('.print-page.screenplay:not(.title-page)')];
  eq('fitted print: the pages of the fitted layout (fewer)', [pages.length, pages.length < std], [paginate(q.blocks, q.pageSize, pageGeometry(q)).pageCount, true]);
  eq('the variables on every script page', pages.every((el) => el.style.getPropertyValue('--mb') === '0.5in' && el.style.getPropertyValue('--line') === 'calc(1in / 6.3)'), true);
  eq('the title page stays standard', root.querySelector<HTMLElement>('.title-page')?.style.getPropertyValue('--mb') ?? 'none', '');
  q.pageLayout.std = true;
  printProject(q, { ...DEFAULT_PRINT, titlePage: false, notes: 'hide' }, ctx);
  eq('„Zachovat standard“: printed standard', [root.querySelectorAll('.print-page.screenplay:not(.title-page)').length, root.querySelector<HTMLElement>('.print-page:not(.title-page)')!.style.getPropertyValue('--mb')], [std, '']);
  root.remove();
}

// ---- the dialog
{
  const q = newProject(script(40));
  const steps: LayoutStep[] = [];
  let locked: string | null = null;
  const said: string[] = [];
  let settings = 0;
  const view = new PageTargetView({
    project: () => q,
    pages: () => paginate(q.blocks, q.pageSize, pageGeometry(q)).pageCount,
    locked: () => locked,
    step: (s) => {
      if (applyLayoutStep(q, s, 'redo') !== 'applied') return false;
      steps.push(s);
      return true;
    },
    say: (t) => void said.push(t),
    openSettings: () => void settings++,
    flush: () => {},
    undo: () => {},
    redo: () => {},
  });
  const d = view.dlg;
  const input = d.querySelector<HTMLInputElement>('input[name="target"]')!;
  const btn = (a: string) => d.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
  view.open();
  const std = paginate(q.blocks, q.pageSize).pageCount;
  eq('open: the pages now, no target; fit and reset off', [d.querySelector('.pt-now')!.textContent, btn('fit').disabled, btn('reset').disabled, btn('clear').disabled], [`Aktuálně ${std} stran. Cíl není nastaven.`, true, true, true]);
  input.value = '0';
  btn('set').click();
  eq('a bad target: refused and said, no step', [steps.length, d.querySelector<HTMLElement>('.pt-err')!.hidden, input.getAttribute('aria-invalid')], [0, false, 'true']);
  input.value = String(std - 1);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('Enter sets the target: one step, the comparison shown, the error gone', [steps.length, q.pageLayout?.target, d.querySelector('.pt-now')!.textContent!.includes('o 1 strana víc'), d.querySelector<HTMLElement>('.pt-err')!.hidden, d.open], [1, std - 1, true, true, true]);
  input.dispatchEvent(new Event('change'));
  eq('the same target again (change event): no second step', steps.length, 1);
  btn('fit').click();
  eq('„Přizpůsobit automaticky“: one step, the target met, said', [steps.length, paginate(q.blocks, q.pageSize, pageGeometry(q)).pageCount, said.at(-1)!.startsWith('Rozvržení přizpůsobeno'), btn('reset').disabled], [2, std - 1, true, false]);
  eq('the layout in words', d.querySelector('.pt-layout')!.textContent!.startsWith('Rozvržení: dolní okraj'), true);
  btn('reset').click();
  eq('„Obnovit standard“: one step, standard, the target stays', [steps.length, pageGeometry(q), q.pageLayout?.target], [3, undefined, std - 1]);
  // „Zachovat standard“ (Nastavení): no fitting; the target and comparison still shown.
  applyLayoutStep(q, keepStandardStep(q, true)!, 'redo');
  view.refresh();
  eq('kept standard: fit off with a reason, the comparison shown', [btn('fit').disabled, btn('fit').title.includes('Nastavení'), d.querySelector('.pt-now')!.textContent!.includes(`cíl ${std - 1}`), d.querySelector('.pt-layout')!.textContent!.includes('zachovává standard')], [true, true, true, true]);
  view.fit();
  eq('fit from the menu while kept standard: said, no step', [steps.length, said.at(-1)!.includes('Nastavení')], [3, true]);
  btn('settings').click();
  eq('„Nastavení…“ opens the settings', settings, 1);
  applyLayoutStep(q, keepStandardStep(q, false)!, 'redo');
  // Text the number field can't read ("-"): the value is empty but the target is never cleared (G4).
  input.value = '';
  Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true });
  btn('set').click();
  eq('unreadable text: said, the target kept, no step', [steps.length, q.pageLayout?.target, d.querySelector<HTMLElement>('.pt-err')!.hidden], [3, std - 1, false]);
  Object.defineProperty(input, 'validity', { value: { badInput: false }, configurable: true });
  btn('clear').click();
  eq('„Zrušit cíl“: a step, the field empty', [steps.length, q.pageLayout?.target, input.value], [4, undefined, '']);
  locked = 'Projekt je jen pro čtení.';
  view.refresh();
  eq('read-only: everything off', [input.disabled, btn('set').disabled, btn('fit').disabled, btn('reset').disabled], [true, true, true, true]);
  view.reset();
  eq('reset from the menu while read-only: said, no step', [steps.length, said.at(-1)], [4, 'Projekt je jen pro čtení.']);
  d.close();
}

// ---- #345: locked pages – a change adding A-pages is asked first (the host's step a Promise of the answer)
{
  const q = newProject(script(40));
  const said: string[] = [];
  let answer = false;
  let asked = 0;
  const view = new PageTargetView({
    project: () => q,
    pages: () => paginate(q.blocks, q.pageSize, pageGeometry(q)).pageCount,
    locked: () => null,
    step: async (s) => {
      asked++;
      if (!answer) return false;
      return applyLayoutStep(q, s, 'redo') === 'applied';
    },
    say: (t) => void said.push(t),
    openSettings: () => {},
    flush: () => {},
    undo: () => {},
    redo: () => {},
  });
  const d = view.dlg;
  const input = d.querySelector<HTMLInputElement>('input[name="target"]')!;
  const btn = (a: string) => d.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
  view.open();
  input.value = '7';
  btn('set').click();
  await settle();
  eq('declined: nothing changed, the field back to the project’s target', [asked, q.pageLayout?.target, input.value], [1, undefined, '']);
  answer = true;
  input.value = '7';
  btn('set').click();
  await settle();
  eq('accepted: the target set', [asked, q.pageLayout?.target], [2, 7]);
  const target = paginate(q.blocks, q.pageSize).pageCount - 1;
  applyLayoutStep(q, targetStep(q, target)!, 'redo');
  answer = false;
  const before = said.length;
  btn('fit').click();
  await settle();
  eq('fit declined: the layout standard, nothing said', [pageGeometry(q), said.length], [undefined, before]);
  answer = true;
  btn('fit').click();
  eq('fit asked: said only once answered', said.length, before);
  await settle();
  eq('fit accepted: fitted and said', [hasFitted(q), said.at(-1)!.startsWith('Rozvržení přizpůsobeno')], [true, true]);
  answer = false;
  btn('reset').click();
  await settle();
  eq('reset declined: still fitted, nothing said', [hasFitted(q), said.at(-1)!.startsWith('Rozvržení přizpůsobeno')], [true, true]);
  d.close();
}

// ---- #345: Nastavení › Stránky – a change asked first and declined puts the radio back; accepted keeps it
{
  const { registerProjectSettings, openSettings } = await import('../src/settingsview');
  let width: 60 | 61 = 60;
  let answer = false;
  registerProjectSettings({
    orphanMode: () => 'keep',
    setOrphanMode: () => {},
    keepStandard: () => false,
    setKeepStandard: () => undefined,
    pageRules: () => ({ ...STANDARD_RULES, width }),
    setPageWidth: async (w) => {
      if (answer) width = w;
      return answer;
    },
    setBreakAnywhere: () => undefined,
    setSplitDual: () => undefined,
    readOnly: () => false,
  });
  openSettings('pages');
  const d = document.querySelector<HTMLDialogElement>('.settings-dialog')!;
  const radio = (v: string) => d.querySelector<HTMLInputElement>(`input[name="pageWidth"][value="${v}"]`)!;
  radio('61').click();
  await settle();
  eq('Nastavení declined: the width radio back to the project’s', [width, radio('60').checked, radio('61').checked], [60, true, false]);
  answer = true;
  radio('61').click();
  await settle();
  eq('Nastavení accepted: the width changed, its radio checked', [width, radio('61').checked], [61, true]);
  d.close();
}

// ---- #338: Ctrl+Z / Znovu in the open dialog reach only its steps (the real editor's history under it, as
// main.ts pageLayoutStep); the script's typing from before stays; a step changed by a collaborator is said in
// the message bar – over the dialog (#320)
{
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
  const q = newProject(script(30));
  ed.load(q.blocks);
  await settle();
  const SKIP = 'Tuto změnu mezitím upravil kolega – zůstala beze změny.';
  const app = document.createElement('div');
  const bar = document.createElement('div');
  bar.setAttribute('role', 'status');
  bar.hidden = true;
  app.append(bar);
  document.body.append(app);
  const barHost = new NoticeHost(bar);
  let refused = false;
  // As main.ts pageLayoutStep: applied, one side-only step of the editor, the dialog told – for the dialog's own
  // steps and the ones of Nastavení opened from it alike.
  const hostStep = (s: LayoutStep): boolean => {
    if (refused || applyLayoutStep(q, s, 'redo') !== 'applied') return false;
    const run = (dir: 'undo' | 'redo') => {
      const r = applyLayoutStep(q, s, dir);
      if (r === 'skipped') {
        bar.textContent = SKIP;
        bar.hidden = false;
      }
      if (r === 'applied') view.refresh();
    };
    ed.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
    view.recorded();
    return true;
  };
  const view: InstanceType<typeof PageTargetView> = new PageTargetView({
    project: () => q,
    pages: () => paginate(q.blocks, q.pageSize, pageGeometry(q)).pageCount,
    locked: () => null,
    step: hostStep,
    say: () => {},
    openSettings: () => {},
    flush: () => {},
    undo: () => ed.undo(),
    redo: () => ed.redo(),
  });
  const d = view.dlg;
  const input = d.querySelector<HTMLInputElement>('input[name="target"]')!;
  const btn = (a: string) => d.querySelector<HTMLButtonElement>(`[data-act="${a}"]`)!;
  const key = (target: EventTarget, k: 'z' | 'Z' | 'y', shift = false, mods: KeyboardEventInit = { ctrlKey: true }) => {
    const e = new KeyboardEvent('keydown', { key: k, code: k === 'y' ? 'KeyY' : 'KeyZ', shiftKey: shift, bubbles: true, cancelable: true, ...mods });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  // A layout step before the dialog (from the menu) and typing in the script: neither the dialog's.
  const menuTarget = targetStep(q, 50)!;
  applyLayoutStep(q, menuTarget, 'redo');
  ed.recordSide({ undo: () => applyLayoutStep(q, menuTarget, 'undo'), redo: () => applyLayoutStep(q, menuTarget, 'redo') });
  ed.replaceBlocks(ed.getBlocks().map((b) => (b.id === 'a0' ? { ...b, text: b.text + ' XYZ' } : b)), undefined, true);
  await settle();
  const typed = () => ed.getBlocks().find((b) => b.id === 'a0')!.text.endsWith(' XYZ');
  // „Přizpůsobit rozvržení cíli“ from the menu (the dialog closed): a layout step, not the dialog's.
  view.fit();
  const menuFit = JSON.stringify(q.pageLayout);
  eq('#338 a fit from the menu with the dialog closed: applied, the dialog not opened', [pageGeometry(q) !== undefined, d.open], [true, false]);
  view.open();
  const std = paginate(q.blocks, q.pageSize).pageCount;
  btn('reset').click(); // 1: standard
  input.value = String(std - 1);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); // 2: the target
  btn('fit').click(); // 3: fitted to it
  btn('fit').focus(); // the user's last click: the field not focused
  const layout = () => JSON.stringify(q.pageLayout ?? null);
  const fitted = layout();
  eq('#338 three steps in the dialog: standard, the target, the fit', [q.pageLayout?.target, pageGeometry(q) !== undefined, typed()], [std - 1, true, true]);
  eq('#338 Ctrl+Z on a button: the fit undone, the key stopped', [key(btn('fit'), 'z'), pageGeometry(q), q.pageLayout?.target], [true, undefined, std - 1]);
  eq('#338 Ctrl+Shift+Z on the dialog itself: the fit again', [key(d, 'Z', true), layout()], [true, fitted]);
  key(d, 'z');
  key(d, 'z');
  eq('#338 Zpět twice more: the target undone, the field follows it', [q.pageLayout?.target, input.value], [50, '50']);
  key(d, 'z');
  eq('#338 all the dialog’s steps undone: the menu’s fit back, the script’s typing kept', [layout(), typed()], [menuFit, true]);
  eq('#338 more Ctrl+Z: stopped, nothing more undone (not the menu’s steps, not the typing)', [key(d, 'z'), key(btn('set'), 'z'), layout(), typed()], [true, true, menuFit, true]);
  eq('#338 Ctrl+Y: Znovu of the dialog’s first step (standard)', [key(d, 'y'), pageGeometry(q), q.pageLayout?.target], [true, undefined, 50]);
  // Ctrl+Z in the number field: its own (typing), never the dialog's steps.
  input.focus();
  eq('#338 Ctrl+Z in the field: not taken (the field’s own undo)', [key(input, 'z'), pageGeometry(q)], [false, undefined]);
  // A refused step (the host says no) is not counted; a step made clears Znovu.
  refused = true;
  input.value = String(std - 2);
  input.dispatchEvent(new Event('change'));
  refused = false;
  input.value = String(std - 3);
  input.dispatchEvent(new Event('change'));
  btn('set').focus();
  eq('#338 a step made: Znovu cleared (nothing to redo)', [key(d, 'y'), q.pageLayout?.target], [true, std - 3]);
  // A collaborator changed the target meanwhile: Zpět skipped and said – in the bar over the dialog.
  q.pageLayout = { ...q.pageLayout!, target: 77 };
  key(d, 'z');
  await settle();
  eq('#338 a collaborator’s change: the step skipped, said in the bar inside the open dialog', [q.pageLayout?.target, bar.textContent, bar.hidden, bar.parentElement === d], [77, SKIP, false, true]);
  eq('#338 the refused step not counted: the next Zpět the dialog’s „standard“', [key(d, 'z'), JSON.stringify(pageGeometry(q)) === JSON.stringify(pageGeometry({ ...q, pageLayout: JSON.parse(menuFit) }))], [true, true]);
  const afterStd = layout();
  eq('#338 … and then nothing more (not the menu’s fit, not its target)', [key(d, 'z'), layout(), q.pageLayout?.target], [true, afterStd, 77]);
  // G4: a layout step made in Nastavení opened from the dialog (the same host step) is one of the dialog's –
  // Znovu after it has nothing to redo, and Zpět never reaches past the dialog's steps.
  input.value = '10';
  input.dispatchEvent(new Event('change'));
  input.value = '11';
  input.dispatchEvent(new Event('change'));
  btn('settings').focus();
  key(d, 'z');
  key(d, 'z');
  eq('#338 two steps undone', [q.pageLayout?.target, layout()], [77, afterStd]);
  hostStep(keepStandardStep(q, true)!); // Nastavení › Stránky › Zachovat standard, opened from the dialog
  const kept = layout();
  eq('#338 after a step in Nastavení: Znovu has nothing (the dialog’s undone steps gone)', [key(d, 'y'), key(d, 'y'), layout()], [true, true, kept]);
  key(d, 'z');
  key(d, 'z');
  key(d, 'z');
  eq('#338 … Zpět: the Nastavení step undone, then nothing (not the menu’s fit, not the typing)', [layout(), q.pageLayout?.target, typed()], [afterStd, 77, true]);
  // Closed: the counts start again; reopened, Ctrl+Z reaches nothing from before.
  input.value = '12';
  input.dispatchEvent(new Event('change'));
  d.close();
  await settle();
  eq('#338 closed: the bar back home', bar.parentElement === app, true);
  view.open();
  btn('set').focus();
  eq('#338 reopened: Ctrl+Z stopped, the step before closing not undone', [key(d, 'z'), q.pageLayout?.target, typed()], [true, 12, true]);
  // Cmd+Z (macOS) as Ctrl+Z; Ctrl+Alt+Z (AltGr) not taken.
  input.value = '13';
  input.dispatchEvent(new Event('change'));
  btn('set').focus();
  eq('#338 Ctrl+Alt+Z: not taken, nothing undone', [key(d, 'z', false, { ctrlKey: true, altKey: true }), q.pageLayout?.target], [false, 13]);
  eq('#338 Cmd+Z: the dialog’s step undone', [key(d, 'z', false, { metaKey: true }), q.pageLayout?.target], [true, 12]);
  d.close();
  barHost.disconnect();
  root.remove();
  app.remove();
}

// ---- the paper's CSS uses the variables
{
  const paper = readStyle('paper.css');
  const print = readStyle('print.css');
  const tokens = readStyle('tokens.css');
  eq('tokens: the standard margins', [/--mt: 1in;/.test(tokens), /--mb: 1in;/.test(tokens)], [true, true]);
  eq('editor page: margins from the variables, the page break too', [/padding: var\(--mt\) [^;]*calc\(var\(--mb\) \+ var\(--tail/.test(paper), /--brk: calc\(var\(--pad, 0px\) \+ var\(--mb\) \+ var\(--mt\) \+ var\(--gap\)\)/.test(paper)], [true, true]);
  eq('no fixed 1in / 2in vertical margins left in the paper', /calc\([^)]*\b[12]in\b[^)]*\)/.test(paper.replace(/0\.5in/g, '')), false);
  eq('printed page: margins from the variables', /padding: var\(--mt\) calc\(var\(--page-w\) - 7\.5in\) var\(--mb\) 1\.5in;/.test(print), true);
}

// ---- where the app offers it
{
  const main = readProjectFile('src/main.ts');
  const html = readProjectFile('index.html');
  const settings = readProjectFile('src/settingsview.ts');
  eq('File › Stránky with the three commands', [/label: 'Stránky', submenu: pagesMenu\(\)/.test(main), /'Cílový počet stran…'/.test(main), /'Přizpůsobit rozvržení cíli'/.test(main), /'Obnovit standardní rozvržení'/.test(main)], [true, true, true, true]);
  eq('the status bar: the pages are a button with the target', /<button type="button" id="st-pages-btn"[^>]*>[\s\S]*?id="st-pages"[\s\S]*?id="st-target"[\s\S]*?<\/button>/.test(html), true);
  const view = readProjectFile('src/pagetargetview.ts');
  eq('#338 the keys on the dialog itself (not its form), the counts reset on close; the host’s undo / redo the editor’s', [/d\.addEventListener\('keydown'[\s\S]*?shortcutLetter\(e\)[\s\S]*?e\.preventDefault\(\);[\s\S]*?this\.host\.undo\(\)/.test(view), /d\.addEventListener\('close', \(\) => \{\s*this\.done = 0;\s*this\.undone = 0;/.test(view), /new PageTargetView\(\{[\s\S]*?undo: \(\) => editor\.undo\(\),\s*redo: \(\) => editor\.redo\(\),/.test(main), /function pageLayoutStep[\s\S]*?editor\.recordSide\([^;]*;\s*(\/\/[^\n]*\n\s*)?pageTarget\.recorded\(\);/.test(main)], [true, true, true, true]);
  eq('a layout step is a step of the editor’s history; skipped steps said (D-140)', /function pageLayoutStep[\s\S]*?editor\.recordSide\([\s\S]*?\n}/.test(main) && /if \(r === 'skipped'\) showNotice\(UNDO_SKIPPED_MSG, 0\);/.test(main), true);
  eq('paged with the project’s layout; the runtime standard', [/paginate\(blocks, state\.project\.pageSize, geo(, rules)?\)|pagesOf\(state\.project, blocks, geo, rules\)/.test(main), /state\.minutes = runtimeMinutes\(/.test(main), /formatRuntime\(state\.minutes\)/.test(main)], [true, true, true]);
  eq('collaborators’ layout applied; a conflict opens the dialog', [/pr\.pageLayout = p\.pageLayout;/.test(main), /pl\.item === 'pageLayout'\) pageTarget\.open\(\)/.test(main)], [true, true]);
  eq('Nastavení: the project option „Zachovat standard“', [/name="pageLayout"/.test(settings), /'Zachovat standard'/.test(settings)], [true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
