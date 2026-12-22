// Image paragraphs in the real ScriptEditor (#359, D-177): inserting (one step of Zpět / Znovu, an empty
// line reused), the width and the picture changed, removed; Enter, Backspace and Delete never join an image
// paragraph with another; its type never changes; a paste into the caption stays one line; the picture drawn
// (or the placeholder); the printed picture.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { BlockImage } from '../src/scriptimages';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { imageEl, printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const H1 = '1.' + 'a'.repeat(32);
const H2 = '1.' + 'b'.repeat(32);
const IMG = (src = H1, size?: 25 | 50 | 75): BlockImage => ({ src, w: 1600, h: 900, ...(size ? { size } : {}) });
const B = (id: string, text: string, type: Block['type'] = 'action', img?: BlockImage): Block => ({ id, type, text, ...(img ? { img } : {}) });
const rows = (bs: Block[]) => bs.map((b) => `${b.type}|${b.text}${b.img ? `|${b.img.src.slice(2, 3)}${b.img.size ?? 100}` : ''}`);

const urls: Record<string, string> = { [H1]: 'blob:one' };
const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, imageUrl: (src) => urls[src] ?? null });
const elOf = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const els = () => [...root.querySelectorAll<HTMLElement>('.el')];
const key = (k: string) => root.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
const input = (inputType: string) => root.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
const paste = (text: string) => {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
  root.dispatchEvent(ev);
};
const caretId = () => {
  const n = window.getSelection()?.anchorNode ?? null;
  const el = (n instanceof HTMLElement ? n : n?.parentElement)?.closest<HTMLElement>('.el');
  return el?.dataset.id ?? null;
};
const START = [B('s', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr vejde.'), B('e', '')];

// ---- inserting
ed.load(START.map((b) => ({ ...b })));
await settle();
root.focus();
ed.focusBlock('a');
eq('insert below the caret: one step', ed.insertImages([IMG(), IMG(H2, 50)]), true);
eq('… two paragraphs under „Petr vejde.“', rows(ed.getBlocks()), ['scene|INT. DŮM - DEN', 'action|Petr vejde.', 'image||a100', 'image||b50', 'action|']);
eq('… the caret in the last one\'s caption', ed.imageAtCaret()?.img?.src, H2);
ed.undo();
eq('Zpět: both gone at once', rows(ed.getBlocks()), rows(START));
ed.redo();
eq('Znovu: both back', rows(ed.getBlocks()).length, 5);
ed.undo();
ed.focusBlock('e');
ed.insertImages([IMG()]);
const bs = ed.getBlocks();
eq('an empty action line becomes the image paragraph (its id stays)', [bs.length, bs[2].id, bs[2].type, bs[2].img?.src], [3, 'e', 'image', H1]);
ed.undo();

// ---- the picture drawn
ed.load([B('s', 'INT. DŮM - DEN', 'scene'), B('i', 'Mapa', 'image', IMG()), B('j', '', 'image', IMG(H2, 50)), B('a', 'Text')]);
await settle();
const one = elOf('i');
eq('drawn: width, height in lines, the picture', [one.style.getPropertyValue('--img-w'), one.style.getPropertyValue('--img-lines'), one.style.getPropertyValue('--img').includes('blob:one'), one.dataset.imgMissing], ['6in', '21', true, undefined]);
eq('a picture not at hand: the placeholder, half width', [elOf('j').dataset.imgMissing, elOf('j').style.getPropertyValue('--img-w')], ['', '3in']);
urls[H2] = 'blob:two';
ed.refreshImages();
eq('… it arrives: drawn', [elOf('j').dataset.imgMissing, elOf('j').style.getPropertyValue('--img').includes('blob:two')], [undefined, true]);
eq('the caption is the element\'s only text', [one.textContent, one.children.length], ['Mapa', 0]);

// ---- width, replace, remove
eq('width 50 %: one step', ed.setImage('i', IMG(H1, 50)), true);
eq('… the same again: no step', ed.setImage('i', IMG(H1, 50)), false);
eq('… drawn narrower', elOf('i').style.getPropertyValue('--img-w'), '3in');
ed.undo();
eq('Zpět: full width again', [ed.getBlocks()[1].img?.size, elOf('i').style.getPropertyValue('--img-w')], [undefined, '6in']);
ed.setImage('i', IMG(H2));
eq('replaced picture', ed.getBlocks()[1].img?.src, H2);
ed.undo();
eq('setImage on a text element: refused', ed.setImage('a', IMG()), false);
eq('remove: one step', ed.removeImage('i'), true);
eq('… gone with its caption, the caret on the scene heading', [rows(ed.getBlocks()), caretId()], [['scene|INT. DŮM - DEN', 'image||b50', 'action|Text'], 's']);
ed.undo();
eq('Zpět: back with its caption and picture', rows(ed.getBlocks()), ['scene|INT. DŮM - DEN', 'image|Mapa|a100', 'image||b50', 'action|Text']);

// ---- keys
const load = async () => {
  ed.load([B('s', 'INT. DŮM - DEN', 'scene'), B('i', 'Mapa', 'image', IMG()), B('a', 'Text'), B('x', ''), B('j', '', 'image', IMG(H2))]);
  await settle();
  root.focus();
};
await load();
ed.focusBlockEnd('i');
key('Enter');
eq('Enter in a caption: an empty action below', rows(ed.getBlocks()).slice(1, 4), ['image|Mapa|a100', 'action|', 'action|Text']);
await load();
ed.focusBlock('a');
input('deleteContentBackward');
eq('Backspace after an image paragraph: no join, the caret to the caption\'s end', [rows(ed.getBlocks()).length, caretId()], [5, 'i']);
ed.focusBlock('i');
input('deleteContentBackward');
eq('Backspace at the start of a caption with text: nothing removed', [rows(ed.getBlocks()).length, caretId()], [5, 's']);
ed.focusBlock('j');
input('deleteContentBackward');
eq('Backspace in an empty caption: the paragraph removed', [rows(ed.getBlocks()).map((r) => r.split('|')[0]), caretId()], [['scene', 'image', 'action', 'action'], 'x']);
ed.undo();
eq('… Zpět brings it back', rows(ed.getBlocks()).length, 5);
await load();
ed.focusBlockEnd('i');
input('deleteContentForward');
eq('Delete at the end of a caption: no join, the caret moves on', [rows(ed.getBlocks()).length, caretId()], [5, 'a']);
ed.focusBlock('x');
input('deleteContentForward');
eq('Delete in an empty line before an image paragraph: the line removed', [rows(ed.getBlocks()).map((r) => r.split('|')[0]), caretId()], [['scene', 'image', 'action', 'image'], 'j']);
await load();
ed.focusBlock('i');
key('Tab');
ed.setTypeAtCaret('dialogue');
eq('Tab / a type: the image paragraph stays one', ed.getBlocks()[1].type, 'image');
ed.focusBlock('a');
ed.setTypeAtCaret('image' as Block['type']);
eq('… no text element becomes one', ed.getBlocks()[2].type, 'action');
ed.focusBlockEnd('i');
paste('okolí\n\nINT. KUCHYŇ - NOC');
eq('a paste into a caption stays one line of it', [ed.getBlocks().length, ed.getBlocks()[1].text.includes('\n'), ed.getBlocks()[1].text.startsWith('Mapa')], [5, false, true]);

// ---- G4: a selection over image paragraphs never joins them, „[[“ in a caption, a drop target gone
const selectRange = (fromId: string, from: number, toId: string, to: number) => {
  const pt = (id: string, off: number): [Node, number] => {
    const el = elOf(id);
    const t = el.firstChild;
    return t && t.nodeType === Node.TEXT_NODE ? [t, off] : [el, 0];
  };
  const r = document.createRange();
  r.setStart(...pt(fromId, from));
  r.setEnd(...pt(toId, to));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
await load();
selectRange('i', 2, 'a', 2);
input('deleteContentBackward');
eq('from the middle of a caption into the next paragraph: no join, the picture stays', rows(ed.getBlocks()).slice(1, 3), ['image|Ma|a100', 'action|xt']);
ed.undo();
eq('… Zpět: as before', rows(ed.getBlocks()).slice(1, 3), ['image|Mapa|a100', 'action|Text']);
selectRange('s', 3, 'i', 2);
input('deleteContentBackward');
eq('from a heading into a caption: the heading keeps its start, the picture its caption\'s rest', rows(ed.getBlocks()).slice(0, 2), ['scene|INT', 'image|pa|a100']);
await load();
selectRange('s', 0, 'j', 0);
input('deleteContentBackward');
eq('everything up to an empty last caption: the pictures go, one empty heading line stays', rows(ed.getBlocks()), ['scene|']);
ed.load([B('i', 'Mapa', 'image', IMG()), B('a', 'Text')]);
await settle();
root.focus();
selectRange('i', 0, 'a', 4);
input('deleteContentBackward');
eq('a first image paragraph wholly selected with the rest: gone, one empty line left', rows(ed.getBlocks()), ['action|']);
ed.load([B('a', 'Text'), B('j', '[', 'image', IMG(H2))]);
await settle();
root.focus();
ed.focusBlockEnd('j');
root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '[', bubbles: true, cancelable: true }));
eq('„[[“ in a caption never turns the image paragraph into a working note (nor empties it)', [ed.getBlocks()[1].type, ed.getBlocks()[1].img?.src, ed.getBlocks()[1].text], ['image', H2, '[']);
ed.load([B('j', '', 'image', IMG(H2)), B('a', 'Text')]);
await settle();
root.focus();
ed.focusBlock('j');
input('deleteContentForward');
eq('Delete in an empty caption before a paragraph: nothing removed, the caret moves on', [rows(ed.getBlocks()), caretId()], [['image||b100', 'action|Text'], 'a']);
await load();
eq('a drop target gone meanwhile: nothing inserted elsewhere', [ed.insertImages([IMG()], 'gone'), ed.getBlocks().length], [false, 5]);

// ---- read-only
root.contentEditable = 'false';
eq('read-only: nothing inserted, changed or removed', [ed.insertImages([IMG()]), ed.setImage('i', IMG(H2)), ed.removeImage('i')], [false, false, false]);
root.contentEditable = 'true';

// ---- printed
const p1 = imageEl(IMG(H1, 25), { [H1]: 'data:image/png;base64,AAAA' });
eq('print: the picture at its width and height', [p1.tagName, (p1 as HTMLImageElement).src.startsWith('data:image/png'), p1.style.getPropertyValue('--img-w'), p1.className], ['IMG', true, '1.5in', 'pimg']);
const p2 = imageEl(IMG('1.' + 'c'.repeat(32)), undefined);
eq('print: a picture not at hand – the placeholder', [p2.tagName, p2.textContent], ['DIV', 'Obrázek není k dispozici']);

{
  // The printed page (print.ts): the picture inside its paragraph, an empty caption keeps its line.
  (window as unknown as { print: () => void }).print = () => {};
  const proot = document.createElement('div');
  proot.id = 'print-root';
  document.body.append(proot);
  const p = newProject([B('s', 'INT. DŮM - DEN', 'scene'), B('i', 'Mapa', 'image', IMG()), B('j', '', 'image', IMG('1.' + 'c'.repeat(32)))]);
  p.scriptImages = { [H1]: 'data:image/png;base64,AAAA' };
  const scenes = getScenes(p.blocks);
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) });
  const els = [...proot.querySelectorAll<HTMLElement>('.el[data-type="image"]')];
  eq('print: each image paragraph with its picture first, then its caption', els.map((e) => [e.firstElementChild?.className, e.firstElementChild?.tagName, e.textContent?.endsWith('Mapa') || e.textContent?.endsWith('\u00a0')]), [['pimg', 'IMG', true], ['pimg', 'DIV', true]]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
