// Formátování textu (#353, D-175) in the real ScriptEditor, the format bar and the printed script: formats drawn as
// spans (the text and its offsets unchanged), Ctrl/⌘+B / I / U, +Shift+X, +Shift+A and the bar as one step of
// Zpět / Znovu each (D-140), typing takes the format before it, Ctrl+B with no selection applies to what is typed,
// Enter / Backspace split and join the formatting, paste keeps only B / I / U / S from other apps (malicious HTML
// never gets into the page), copy writes HTML, read-only changes nothing, a collaborator's change of the same
// element skips Zpět, nothing is lost on a restart, dual dialogue columns print formatted, highlights only on request.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { Span, TextMark } from '../src/textmarks';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { FormatBar, bubbleAt, notifyFormat, FORMAT_KEYS } = await import('../src/formatbar');
const { getCommand } = await import('../src/commands');
const { setSetting, getSetting } = await import('../src/settings');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject, normalizeProject } = await import('../src/types');
const { groupMarks } = await import('../src/textmarks');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const b = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const it = (s: number, e: number): Span => ({ s, e, k: 'italic' });

const view = document.createElement('div');
const root = document.createElement('div');
root.contentEditable = 'true';
root.className = 'script';
view.append(root);
document.body.append(view);
let hlColor: 'yellow' | 'green' = 'yellow';
let skipped = 0;
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, format: () => notifyFormat(), highlightColor: () => hlColor, skipped: () => skipped++ });
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
/** The marks by element as the editor keeps them now. */
const fm = () => Object.fromEntries([...groupMarks(ed.getTextMarks())]);
/** What an element draws: its pieces of text and their classes. */
const drawn = (id: string) => Array.from(el(id).childNodes).filter((n) => n.nodeType === 3 || (n as HTMLElement).classList?.contains('fm')).map((n) => (n.nodeType === 3 ? n.nodeValue : `${(n as HTMLElement).className}${(n as HTMLElement).dataset.hl ? `[${(n as HTMLElement).dataset.hl}]` : ''}:${n.textContent}`));
function point(id: string, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el(id), NodeFilter.SHOW_TEXT);
  let n: Node | null;
  let rest = offset;
  while ((n = walker.nextNode())) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el(id), 0];
}
function select(id: string, from: number, toId = id, to = from) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
}
function keydown(key: string, opts: { ctrl?: boolean; shift?: boolean } = {}) {
  const e = new KeyboardEvent('keydown', { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, ctrlKey: !!opts.ctrl, shiftKey: !!opts.shift, bubbles: true, cancelable: true });
  root.dispatchEvent(e);
  return e.defaultPrevented;
}
/**
 * Types characters as a browser would: beforeinput, the text itself, input – and only then the caret's
 * selectionchange (a browser queues it; happy-dom sends it at once when the range is set, so it is set last).
 */
function type(text: string) {
  for (const ch of text) {
    const e = new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true });
    root.dispatchEvent(e);
    if (e.defaultPrevented) continue;
    const sel = window.getSelection()!;
    const node = sel.focusNode!;
    const at = sel.focusOffset;
    // The caret by its element and offset there: drawing the formats anew replaces the text nodes.
    const host = (node.nodeType === 3 ? node.parentElement : (node as Element))!.closest<HTMLElement>('[data-id]')!;
    const r0 = document.createRange();
    r0.selectNodeContents(host);
    r0.setEnd(node, at);
    const off = r0.toString().length;
    // insertData keeps the caret where it was (a rewrite of nodeValue would move it to the node's start).
    if (node.nodeType === 3) (node as Text).insertData(at, ch);
    else node.insertBefore(document.createTextNode(ch), node.childNodes[at] ?? null);
    root.dispatchEvent(new Event('input', { bubbles: true }));
    const [n2, o2] = point(host.dataset.id!, off + 1);
    const r = document.createRange();
    r.setStart(n2, o2);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}
function paste(text: string, html = '') {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : t === 'text/html' ? html : '') } });
  root.dispatchEvent(ev);
}
function copy(): Record<string, string> {
  const out: Record<string, string> = {};
  const ev = new Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (out[t] = v), getData: () => '' } });
  root.dispatchEvent(ev);
  return out;
}
const load = async (blocks: Block[], marks?: TextMark[]) => {
  ed.load(blocks.map((x) => ({ ...x })), marks);
  await settle();
};

// ---- drawn as spans; the text stays
{
  await load([B('a', 'Petr sedí u okna.'), B('d', 'Ahoj.', 'dialogue')], [
    { blockId: 'a', start: 0, end: 4, kind: 'bold' },
    { blockId: 'a', start: 5, end: 9, kind: 'highlight', color: 'green' },
    { blockId: 'd', start: 0, end: 5, kind: 'italic' },
  ]);
  eq('D1 drawn: a span per piece of one format', drawn('a'), ['fm fm-b:Petr', ' ', 'fm[green]:sedí', ' u okna.']);
  eq('D2 the text and the marks as loaded', [ed.getBlocks().map((x) => x.text), fm()], [['Petr sedí u okna.', 'Ahoj.'], { a: [b(0, 4), { s: 5, e: 9, k: 'highlight', c: 'green' }], d: [it(0, 5)] }]);
}

// ---- the keys and Zpět / Znovu
{
  await load([B('a', 'Petr sedí u okna.')], [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }]);
  select('a', 5, 'a', 9);
  eq('K1 Ctrl+B is taken by the editor', keydown('b', { ctrl: true }), true);
  eq('K2 … the selection is bold', fm(), { a: [b(0, 4), b(5, 9)] });
  const texts = ed.getBlocks();
  ed.undo();
  eq('K3 Zpět: one step back', fm(), { a: [b(0, 4)] });
  ed.redo();
  eq('K4 Znovu', fm(), { a: [b(0, 4), b(5, 9)] });
  eq('K5 a change of formatting never changes the text (no revision, Q2)', ed.getBlocks(), texts);
  select('a', 0, 'a', 9);
  keydown('b', { ctrl: true });
  eq('K6 over text partly bold: all bold', fm(), { a: [b(0, 9)] });
  keydown('b', { ctrl: true });
  eq('K7 again: none', fm(), {});
  keydown('i', { ctrl: true });
  keydown('u', { ctrl: true });
  keydown('x', { ctrl: true, shift: true });
  eq('K8 italic, underline, strikethrough', fm(), { a: [it(0, 9), { s: 0, e: 9, k: 'underline' }, { s: 0, e: 9, k: 'strike' }] });
  hlColor = 'green';
  keydown('a', { ctrl: true, shift: true });
  eq('K9 Ctrl+Shift+A highlights with the last colour', fm().a?.filter((m: Span) => m.k === 'highlight'), [{ s: 0, e: 9, k: 'highlight', c: 'green' }]);
  ed.clearFormat();
  eq('K10 Vymazat formátování', fm(), {});
  ed.undo();
  eq('K11 … one step back', fm().a?.length, 4);
  hlColor = 'yellow';
}

// ---- typing
{
  await load([B('a', 'Petr sedí.')], [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }]);
  select('a', 4);
  type('ovič');
  eq('T1 typed right after bold: bold', [ed.getBlocks()[0].text, fm()], ['Petrovič sedí.', { a: [b(0, 8)] }]);
  select('a', 14);
  keydown('i', { ctrl: true });
  eq('T2 Ctrl+I with no selection: the bar shows it on', ed.formatState()?.on.italic, true);
  type(' Ano');
  eq('T3 … what is typed then is italic', fm(), { a: [b(0, 8), it(14, 18)] });
  select('a', 8);
  keydown('b', { ctrl: true });
  type('X');
  eq('T4 Ctrl+B off at the end of bold: the typed text is plain', fm(), { a: [b(0, 8), it(15, 19)] });
  ed.undo();
  // One step back: the typing – the formats come back with the text.
  const back = JSON.stringify([ed.getBlocks()[0].text, fm()]);
  // (Typing in one element is one step until the caret leaves it – as before formatting.)
  const allowed = [['Petrovič sedí. Ano', { a: [b(0, 8), it(14, 18)] }], ['Petrovič sedí.', { a: [b(0, 8)] }], ['Petr sedí.', { a: [b(0, 4)] }]].map((x) => JSON.stringify(x));
  eq('T5 Zpět takes the typing back, the formats with it', allowed.includes(back) ? 'ok' : back, 'ok');
}

// ---- Enter, Backspace, page splits
{
  await load([B('a', 'Petr sedí. Jana čte.')], [{ blockId: 'a', start: 0, end: 20, kind: 'italic' }, { blockId: 'a', start: 11, end: 15, kind: 'bold' }]);
  select('a', 11);
  keydown('Enter');
  const [x, y] = ed.getBlocks();
  eq('E1 Enter splits the text and its formatting', [x.text, y.text, groupMarks(ed.getTextMarks()).get(x.id), groupMarks(ed.getTextMarks()).get(y.id)], ['Petr sedí. ', 'Jana čte.', [it(0, 11)], [b(0, 4), it(0, 9)]]);
  select(y.id, 0);
  root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
  eq('E2 Backspace at the start joins them again', [ed.getBlocks().length, fm()], [1, { a: [b(11, 15), it(0, 20)] }]);
}

// ---- paste
{
  await load([B('a', 'Začátek. ')]);
  select('a', 9);
  paste('Tučné a kurzíva', '<meta charset="utf-8"><b>Tučné</b> a <i>kurzíva</i>');
  eq('P1 HTML from another app: bold and italic kept', [ed.getBlocks()[0].text, fm()], ['Začátek. Tučné a kurzíva', { a: [b(9, 14), it(17, 24)] }]);
  ed.undo();
  eq('P2 Zpět takes the paste back', [ed.getBlocks()[0].text, fm()], ['Začátek. ', {}]);
  select('a', 9);
  const g = globalThis as unknown as Record<string, unknown>;
  paste('zlé', '<img src="http://evil.example/x.png" onerror="globalThis.__fmtEd = 1"><script>globalThis.__fmtEd = 2</script><b style="background:url(http://evil.example/y)" onclick="globalThis.__fmtEd = 3">zlé</b><span style="background-color:red">x</span>');
  await new Promise((r) => setTimeout(r, 20));
  eq('P3 malicious HTML: only the bold, nothing else in the page', [fm(), root.querySelectorAll('img, script, a, [onclick], [style*="url"]').length, g.__fmtEd], [{ a: [b(9, 12)] }, 0, undefined]);
  await load([B('a', '')]);
  select('a', 0);
  paste('INT. LES - NOC\n\n**Vítr** ve stromech.\n\nPETR\n_Ticho._');
  const out = ed.getBlocks();
  eq('P4 several elements in Fountain: emphasis as formatting', [out.map((x) => x.type + ':' + x.text), out.map((x) => groupMarks(ed.getTextMarks()).get(x.id) ?? [])], [['scene:INT. LES - NOC', 'action:Vítr ve stromech.', 'character:PETR', 'dialogue:Ticho.'], [[], [b(0, 4)], [], [{ s: 0, e: 6, k: 'underline' }]]]);
}

// ---- copy
{
  await load([B('a', 'Petr sedí.'), B('d', 'Ahoj.', 'dialogue')], [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }, { blockId: 'd', start: 0, end: 4, kind: 'highlight', color: 'yellow' }]);
  select('a', 0, 'a', 9);
  const c1 = copy();
  eq('C1 inside one element: the text, and HTML with the formatting', [c1['text/plain'], c1['text/html']?.includes('<b>Petr</b>')], ['Petr sedí', true]);
  select('a', 0, 'd', 5);
  const c2 = copy();
  eq('C2 across elements: Fountain with emphasis, HTML with the highlight', [c2['text/plain']?.startsWith('**Petr** sedí.'), c2['text/plain']?.includes('Ahoj.'), c2['text/html']?.includes('data-hl="yellow"')], [true, true, true]);
  // Pasted back here: the same formatting (the app's own highlight too).
  await load([B('z', '')]);
  select('z', 0);
  paste(c1['text/plain'], c1['text/html']);
  eq('C3 pasted back: the same', fm(), { z: [b(0, 4)] });
}

// ---- read-only, collaborators, a restart
{
  await load([B('a', 'Petr sedí.')]);
  root.contentEditable = 'false';
  select('a', 0, 'a', 4);
  eq('R1 read-only: nothing changes', [ed.toggleFormat('bold'), ed.setHighlight('green'), ed.clearFormat(), fm()], [false, false, false, {}]);
  root.contentEditable = 'true';
  select('a', 0, 'a', 4);
  ed.toggleFormat('bold');
  // A collaborator makes „sedí“ italic in the same element: Zpět of my bold is skipped (D-140).
  ed.applyExternal(ed.getBlocks(), true, [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }, { blockId: 'a', start: 5, end: 9, kind: 'italic' }]);
  eq('R2 a collaborator’s formatting shown', fm(), { a: [b(0, 4), it(5, 9)] });
  const before = skipped;
  ed.undo();
  eq('R3 Zpět of a step whose element they changed meanwhile: skipped and said', [skipped - before, fm()], [1, { a: [b(0, 4), it(5, 9)] }]);
  // Another element: Zpět works next to their change.
  await load([B('a', 'Petr sedí.'), B('b', 'Jana.')]);
  select('a', 0, 'a', 4);
  ed.toggleFormat('bold');
  ed.applyExternal(ed.getBlocks(), true, [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }, { blockId: 'b', start: 0, end: 4, kind: 'italic' }]);
  ed.undo();
  eq('R4 Zpět next to their change in another element: mine undone, theirs kept', fm(), { b: [it(0, 4)] });
  // A restart: what is saved is what comes back.
  select('a', 0, 'a', 4);
  ed.toggleFormat('underline');
  const saved = JSON.parse(JSON.stringify({ format: 'aidraft', version: 1, blocks: ed.getBlocks(), textMarks: ed.getTextMarks() }));
  const opened = normalizeProject(saved);
  await load(opened.blocks, opened.textMarks);
  eq('R5 saved and opened again: the same formatting', fm(), { a: [{ s: 0, e: 4, k: 'underline' }], b: [it(0, 4)] });
  // A panel's change at two places of one paragraph (a rename): the formatting between them stays (G4).
  await load([B('a', 'PETR vidí Janu a PETR odchází.')], [{ blockId: 'a', start: 5, end: 9, kind: 'bold' }]);
  ed.replaceBlocks([B('a', 'PAVEL vidí Janu a PAVEL odchází.')]);
  eq('R8 two places changed by a panel: the bold still on „vidí“', fm(), { a: [b(6, 10)] });
  // Taking an alternate version of the paragraph (#346): its plain text, not the old one's bold.
  await load([B('a', 'Petr sedí.')], [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }]);
  ed.setBlock('a', 'action', 'Jana odchází.');
  eq('R7 another version of the paragraph: no formatting taken over', [ed.getBlocks()[0].text, fm()], ['Jana odchází.', {}]);
  ed.undo();
  eq('R7b … Zpět brings the old text with its bold', [ed.getBlocks()[0].text, fm()], ['Petr sedí.', { a: [b(0, 4)] }]);
  // Ctrl+B with no selection, then a collaborator edits another element: what I type next is still bold.
  await load([B('a', 'Petr sedí.'), B('b', 'Jana.')]);
  select('a', 10);
  keydown('b', { ctrl: true });
  ed.applyExternal([B('a', 'Petr sedí.'), B('b', 'Jana čte.')], true, []);
  select('a', 10);
  type('!');
  eq('R6 a format switched at the caret survives a collaborator’s edit elsewhere', [ed.getBlocks().map((x) => x.text), fm()], [['Petr sedí.!', 'Jana čte.'], { a: [b(10, 11)] }]);
}

// ---- the format bar
{
  setSetting('formatBar', 'bottom');
  const bar = new FormatBar({ editor: ed, mount: view, shown: () => true, canEdit: () => root.contentEditable !== 'false', mac: false });
  await load([B('a', 'Petr sedí.')], [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }]);
  select('a', 0, 'a', 4);
  notifyFormat();
  const btn = (cls: string) => bar.el.querySelector<HTMLButtonElement>(`.${cls}`)!;
  eq('B1 at the bottom, shown', [bar.el.hidden, bar.el.classList.contains('bottom'), bar.el.getAttribute('role')], [false, true, 'toolbar']);
  eq('B2 the buttons say the selection’s format', ['fmt-bold', 'fmt-italic'].map((c) => btn(c).getAttribute('aria-pressed')), ['true', 'false']);
  eq('B3 tooltips with the shortcuts', ['fmt-bold', 'fmt-italic', 'fmt-underline', 'fmt-strike'].map((c) => btn(c).title), ['Tučné (Ctrl+B)', 'Kurzíva (Ctrl+I)', 'Podtržení (Ctrl+U)', 'Přeškrtnutí (Ctrl+Shift+X)']);
  eq('B4 the highlight’s tooltip too', btn('fmt-hl').title.endsWith(`(${FORMAT_KEYS.highlight})`), true);
  const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  btn('fmt-italic').dispatchEvent(md);
  eq('B5 a press on the bar keeps the selection in the script', md.defaultPrevented, true);
  btn('fmt-italic').click();
  eq('B6 a click formats (one step of Zpět)', fm(), { a: [b(0, 4), it(0, 4)] });
  ed.undo();
  eq('B7 … Zpět', fm(), { a: [b(0, 4)] });
  select('a', 0, 'a', 4);
  btn('fmt-hl-more').click();
  const pal = bar.el.querySelector<HTMLElement>('.fmt-pal')!;
  eq('B8 the palette: six colours and none', [pal.hidden, pal.querySelectorAll('.fmt-color').length], [false, 7]);
  pal.querySelector<HTMLButtonElement>('[data-hl="pink"]')!.click();
  eq('B9 a colour picked: highlighted, remembered for Ctrl+Shift+A, palette closed', [fm().a?.some((m: Span) => m.k === 'highlight' && m.c === 'pink'), getSetting('formatColor'), pal.hidden], [true, 'pink', true]);
  btn('fmt-clear').click();
  eq('B10 Vymazat formátování', fm(), {});
  // #487: the palette from the keyboard – the arrows move between its colours (round), Home / End, Esc back.
  {
    select('a', 0, 'a', 4);
    btn('fmt-hl-more').focus();
    btn('fmt-hl-more').click();
    const on = () => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label');
    const press = (key: string) => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(e);
      return e.defaultPrevented;
    };
    eq('B10a from the keyboard: the focus on the colour in use', on(), 'Růžová');
    const seen = [press('ArrowRight'), on(), press('ArrowDown'), on(), press('ArrowLeft'), on(), press('ArrowUp'), on()];
    eq('B10b arrows right / down to the next, left / up to the previous', seen, [true, 'Oranžová', true, 'Fialová', true, 'Oranžová', true, 'Růžová']);
    press('End');
    const end = on();
    press('ArrowRight');
    const round = on();
    press('ArrowLeft');
    eq('B10c End, then round to the first and back', [end, round, on()], ['Bez zvýraznění', 'Žlutá', 'Bez zvýraznění']);
    press('Home');
    eq('B10d Home', on(), 'Žlutá');
    press('Escape');
    eq('B10e Esc: closed, the focus back on its button', [pal.hidden, on()], [true, 'Barva zvýraznění']);
  }
  root.contentEditable = 'false';
  notifyFormat();
  eq('B11 read-only: the buttons are disabled', btn('fmt-bold').disabled, true);
  root.contentEditable = 'true';
  setSetting('formatBar', 'off');
  eq('B12 „Skrýt“: no bar', bar.el.hidden, true);
  // The bubble (its place over the selection needs a layout – checked in the browser run).
  setSetting('formatBar', 'bubble');
  select('a', 2);
  notifyFormat();
  eq('B13 the bubble: none without a selection', [bar.el.classList.contains('bubble'), bar.el.hidden], [true, true]);
  // #487: a selection in the first line under the editor's bars – the bubble goes below it, never over the bars.
  {
    const rangeBox = Range.prototype.getBoundingClientRect;
    const viewBox = view.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () => ({ left: 300, top: 130, bottom: 150, right: 360, width: 60, height: 20, x: 300, y: 130, toJSON: () => ({}) }) as DOMRect;
    view.getBoundingClientRect = () => ({ left: 0, top: 120, bottom: 800, right: 1000, width: 1000, height: 680, x: 0, y: 120, toJSON: () => ({}) }) as DOMRect;
    try {
      select('a', 0, 'a', 4);
      notifyFormat();
      const top = parseFloat(bar.el.style.top);
      eq('B13a the bubble shown below the selection, not above the script’s area', [bar.el.hidden, top >= 150, top >= 120], [false, true, true]);
    } finally {
      Range.prototype.getBoundingClientRect = rangeBox;
      view.getBoundingClientRect = viewBox;
    }
    select('a', 2);
    notifyFormat();
  }
  setSetting('formatBar', 'bottom');
  eq('B15 the commands in the palette registry with their keys', ['bold', 'italic', 'underline', 'strike', 'highlight', 'clear'].map((k) => getCommand(`format.${k}`)?.keys ?? null), ['Ctrl+B', 'Ctrl+I', 'Ctrl+U', 'Ctrl+Shift+X', 'Ctrl+Shift+A', null]);
  eq('B16 the bubble above the selection, centred', bubbleAt({ left: 100, top: 300, bottom: 320, width: 80 }, { w: 200, h: 40 }, { w: 1000, h: 800 }), { x: 40, y: 252 });
  eq('B17 … below it when there is no room above, inside the window', bubbleAt({ left: 950, top: 10, bottom: 30, width: 40 }, { w: 200, h: 40 }, { w: 1000, h: 800 }), { x: 792, y: 38 });
  eq('B18 the script’s area starting lower (the bars above it): below the selection, not over the bars', bubbleAt({ left: 100, top: 130, bottom: 150, width: 80 }, { w: 200, h: 40 }, { w: 1000, h: 800, top: 120 }), { x: 40, y: 158 });
  eq('B20 a selection scrolled above the area\'s top: the bubble at the top of the area', bubbleAt({ left: 100, top: 60, bottom: 80, width: 80 }, { w: 200, h: 40 }, { w: 1000, h: 800, top: 120 }), { x: 40, y: 128 });
  eq('B19 … room above inside the area: above it', bubbleAt({ left: 100, top: 300, bottom: 320, width: 80 }, { w: 200, h: 40 }, { w: 1000, h: 800, top: 120 }), { x: 40, y: 252 });
}

// ---- printing (dual dialogue columns; highlights only on request)
{
  (window as unknown as { print: () => void }).print = () => {};
  const pr = document.createElement('div');
  pr.id = 'print-root';
  document.body.append(pr);
  const p = newProject([B('s', 'INT. BYT - DEN', 'scene'), B('c1', 'ANNA', 'character'), B('d1', 'Ahoj.', 'dialogue'), { id: 'c2', type: 'character', text: 'BOB', dual: 1 }, B('d2', 'Čau, Anno.', 'dialogue'), B('a', 'Odejdou.')]);
  p.textMarks = [
    { blockId: 'd1', start: 0, end: 4, kind: 'bold' },
    { blockId: 'd2', start: 5, end: 9, kind: 'italic' },
    { blockId: 'a', start: 0, end: 7, kind: 'highlight', color: 'yellow' },
  ];
  const scenes = getScenes(p.blocks);
  const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((x, i) => [x.id, i])) };
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, ctx);
  const cols = [...pr.querySelectorAll('.pdual > .pcol')].map((c) => [...c.querySelectorAll('.fm')].map((s) => `${s.className}:${s.textContent}`));
  eq('PR1 both columns of the dual dialogue print their formatting', cols, [['fm fm-b:Ahoj'], ['fm fm-i:Anno']]);
  eq('PR2 the text printed as it is', [...pr.querySelectorAll('.pcol .el')].map((e) => e.textContent), ['ANNA', 'Ahoj.', 'BOB', 'Čau, Anno.']);
  eq('PR3 highlights left out by default (Q1)', pr.querySelectorAll('.fm[data-hl]').length, 0);
  printProject(p, { ...DEFAULT_PRINT, titlePage: false, highlight: true }, ctx);
  eq('PR4 … printed with „Zvýraznění textu“', [...pr.querySelectorAll('.fm[data-hl]')].map((s) => `${(s as HTMLElement).dataset.hl}:${s.textContent}`), ['yellow:Odejdou']);
  // A paragraph broken across pages: the formatting of each piece on its own words (#298).
  const long = Array.from({ length: 300 }, (_, i) => `Věta číslo ${i + 1} jde dál.`).join(' ') + ' Pak KONEC.';
  const q = newProject([B('s', 'INT. BYT - DEN', 'scene'), B('a', long)]);
  const at = long.indexOf('KONEC');
  q.textMarks = [
    { blockId: 'a', start: 0, end: 4, kind: 'italic' },
    { blockId: 'a', start: at, end: at + 5, kind: 'bold' },
  ];
  const qs = getScenes(q.blocks);
  printProject(q, { ...DEFAULT_PRINT, titlePage: false }, { labels: new Map(qs.map((s) => [s.id, s.label])), scenes: qs, blockOrder: new Map(q.blocks.map((x, i) => [x.id, i])) });
  const pieces = pr.querySelectorAll('.el[data-type="action"]').length;
  eq('PR5 a paragraph over several pages: each piece formatted on its own words', [pieces > 1, [...pr.querySelectorAll('.fm-b')].map((x) => x.textContent), [...pr.querySelectorAll('.fm-i')].map((x) => x.textContent)], [true, ['KONEC'], ['Věta']]);
}

await settle();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
