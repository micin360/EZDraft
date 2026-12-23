// The rich text of research notes (#352 part B, D-176): line marks in the text (headings, lists, checklists,
// pictures) and their edits (Enter, Backspace, Delete, a kind set on lines, a box ticked, pictures put in),
// bold / italic / underline as spans outside the text – kept by validation, a restart, renamed links, a file
// merge, the shared document (pictures once in `img/<address>`, never cleaned up while a note shows them),
// conflict markers removed for the PDF and a conflict resolved – and the keys of the note's text.
import './offline-setup';
import * as Y from 'yjs';
import {
  backspace,
  bareMarks,
  del,
  enter,
  fitCaret,
  imageLine,
  insert,
  insertImages,
  keptNoteImages,
  lineKind,
  noteImages,
  noteLines,
  notePictures,
  plainNote,
  replace,
  setKind,
  toggleDone,
  toggleMark,
  type NoteDoc,
} from '../src/notedoc';
import { noteKey } from '../src/noteeditor';
import { SyncEngine } from '../src/cloud/engine';
import { GONE_MAP, IMG_GRACE_MS, IMG_MAP, imageAddress } from '../src/cloud/doclayout';
import { merge3 } from '../src/local/merge';
import { addNote, researchOf, saveAsTemplate, addFromTemplate, updateNote } from '../src/research';
import { renameLinks } from '../src/notelinks';
import { keptImages } from '../src/scriptimages';
import { resolveConflict, withoutMarkers } from '../src/conflicts';
import { cleanResearchNote, newProject, normalizeProject, type Project } from '../src/types';
import type { Span } from '../src/textmarks';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const doc = (text: string, spans: Span[] = []): NoteDoc => ({ text, spans });
const at = (r: { text: string; s: number; e: number }) => [r.text, r.s, r.e];

let seed = 7;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const pic = (n = 3000) => {
  let s = 'data:image/jpeg;base64,';
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    s += B64[seed & 63];
  }
  return s;
};
const P1 = pic();
const P2 = pic();
const H1 = imageAddress(P1);
const H2 = imageAddress(P2);
const IMG1 = imageLine(H1);
const IMG2 = imageLine(H2, 'Mapa');

// ---- line kinds
{
  eq('headings # / ## / ### (#### is text)', ['# A', '## A', '### A', '#### A', '#A'].map((l) => lineKind(l).kind), ['h1', 'h2', 'h3', 'p', 'p']);
  eq('list items „- “ / „* “ (not „-a“)', ['- a', '* a', '-a'].map((l) => [lineKind(l).kind, lineKind(l).pre]), [['ul', 2], ['ul', 2], ['p', 0]]);
  eq('checklist items („- [ ] “ to do, „- [x] “ / „- [X] “ done)', ['- [ ] a', '- [x] a', '- [X] a', '- [] a'].map((l) => [lineKind(l).kind, lineKind(l).pre]), [['todo', 6], ['done', 6], ['done', 6], ['ul', 2]]);
  eq('a picture line: its address and caption (a mark as a whole)', [lineKind(IMG2).kind, lineKind(IMG2).img, lineKind(IMG2).alt, lineKind(IMG2).pre], ['img', H2, 'Mapa', IMG2.length]);
  eq('…not with another address, nor with text after it', [lineKind('![x](2.abc)').kind, lineKind(`${IMG1} a`).kind], ['p', 'p']);
  eq('lines with their offsets', noteLines('a\n# b\n').map((l) => [l.start, l.end, l.kind]), [[0, 1, 'p'], [2, 5, 'h1'], [6, 6, 'p']]);
  eq('plain text: marks as signs, a picture as its caption', plainNote(`# T\n- a\n- [ ] b\n- [x] c\n${IMG2}`), 'T\n• a\n☐ b\n☑ c\nMapa');
  eq('the pictures a text shows (each once, in order)', noteImages(`${IMG2}\nx\n${IMG1}\n${IMG2}`), [H2, H1]);
  eq('notes as holders of pictures (one per address)', notePictures([{ text: `${IMG1}\n${IMG1}` }, { text: IMG2 }, { text: 5 }]).map((x) => x.img.src), [H1, H2]);
}

// ---- Enter
{
  eq('Enter in a list item: a new item', at(enter(doc('- a'), 3, 3)), ['- a\n- ', 6, 6]);
  eq('Enter in an empty item: the list ends (its mark goes)', at(enter(doc('- a\n- '), 6, 6)), ['- a\n', 4, 4]);
  eq('Enter in a checklist item: a new unticked item', at(enter(doc('- [x] a'), 7, 7)), ['- [x] a\n- [ ] ', 14, 14]);
  eq('Enter at the start of a heading: an empty line above it', at(enter(doc('# T'), 2, 2)), ['\n# T', 3, 3]);
  eq('Enter inside a heading: the rest is text', at(enter(doc('# Ti'), 3, 3)), ['# T\ni', 4, 4]);
  eq('Enter after a picture: a new line', at(enter(doc(IMG1), IMG1.length, IMG1.length)), [`${IMG1}\n`, IMG1.length + 1, IMG1.length + 1]);
  eq('Enter over a selection replaces it', at(enter(doc('abcd'), 1, 3)), ['a\nd', 2, 2]);
}

// ---- Backspace / Delete
{
  eq('Backspace at the start of an item removes its mark', at(backspace(doc('- a'), 2, 2)), ['a', 0, 0]);
  eq('…of a heading too', at(backspace(doc('x\n## a'), 5, 5)), ['x\na', 2, 2]);
  eq('Backspace at a line start joins it to the line before', at(backspace(doc('a\nb'), 2, 2)), ['ab', 1, 1]);
  eq('Backspace after a picture removes the picture line', at(backspace(doc(`${IMG1}\nx`), IMG1.length + 1, IMG1.length + 1)), ['x', 0, 0]);
  eq('Backspace on a picture line (the last line) removes it', at(backspace(doc(`x\n${IMG1}`), IMG1.length + 2, IMG1.length + 2)), ['x\n', 2, 2]);
  eq('Backspace removes one character (an emoji as one)', [backspace(doc('ab'), 2, 2).text, backspace(doc('a😀'), 3, 3).text], ['a', 'a']);
  eq('Ctrl+Backspace removes a word', backspace(doc('ab cd'), 5, 5, true).text, 'ab ');
  eq('Backspace in the first line at its start: nothing', at(backspace(doc('ab'), 0, 0)), ['ab', 0, 0]);
  eq('Delete at a line end: the next line joins without its mark', at(del(doc('a\n- b'), 1, 1)), ['ab', 1, 1]);
  eq('Delete before a picture line removes it', del(doc(`a\n${IMG1}\nc`), 1, 1).text, 'a\nc');
  eq('Ctrl+Delete removes a word', del(doc('ab cd'), 0, 0, true).text, ' cd');
  const L = IMG1.length;
  eq('Delete after a picture: an empty line after it goes, never the picture', at(del(doc(`${IMG1}\n\nx`), L, L)), [`${IMG1}\nx`, L, L]);
  eq('…text after it: nothing (text never joins a picture line)', at(del(doc(`${IMG1}\nx`), L, L)), [`${IMG1}\nx`, L, L]);
  eq('…a picture after it: that one goes', del(doc(`${IMG1}\n${IMG2}`), L, L).text, IMG1);
}

// ---- kinds of lines, ticking, marks
{
  eq('a list set on two lines (the selection follows the text)', at(setKind(doc('a\nb'), 0, 3, 'ul')), ['- a\n- b', 0, 7]);
  eq('…set again: back to text', setKind(doc('- a\n- b'), 2, 7, 'ul').text, 'a\nb');
  eq('a checklist: added, ticked, unticked (one key)', [setKind(doc('a'), 0, 0, 'todo').text, setKind(doc('- [ ] a'), 6, 6, 'todo').text, setKind(doc('- [x] a'), 6, 6, 'todo').text], ['- [ ] a', '- [x] a', '- [ ] a']);
  eq('…just unticked by the key: removed (#486)', [setKind(doc('- [ ] a'), 6, 6, 'todo', true).text, setKind(doc('- [x] a'), 6, 6, 'todo', true).text], ['a', '- [ ] a']);
  eq('…mixed ticked and unticked: all ticked', setKind(doc('- [ ] a\n- [x] b'), 0, 13, 'todo').text, '- [x] a\n- [x] b');
  eq('a heading over a list item replaces its mark', setKind(doc('- a'), 2, 2, 'h1').text, '# a');
  eq('a picture line stays', setKind(doc(`${IMG1}\na`), 0, IMG1.length + 2, 'ul').text, `${IMG1}\n- a`);
  const b = setKind(doc('ab', [{ s: 0, e: 2, k: 'bold' }]), 0, 0, 'ul');
  eq('bold follows its words, never onto the hidden mark', [b.text, b.spans], ['- ab', [{ s: 2, e: 4, k: 'bold' }]]);
  const t = toggleDone(doc('x\n- [ ] a', [{ s: 8, e: 9, k: 'italic' }]), 1)!;
  eq('a box ticked: „[x]“, the formatting stays', [t.text, t.spans], ['x\n- [x] a', [{ s: 8, e: 9, k: 'italic' }]]);
  eq('…not on a line without a box', toggleDone(doc('a'), 0), null);
  eq('a ticked box clicked: unticked', toggleDone(doc('- [x] a'), 0)?.text, '- [ ] a');
  const m = toggleMark(doc('abc'), 0, 2, 'bold');
  eq('Ctrl+B over a selection: bold; again: off', [m.spans, toggleMark(m, 0, 2, 'bold').spans], [[{ s: 0, e: 2, k: 'bold' }], []]);
  eq('…partly bold: all of it bold', toggleMark(doc('abc', [{ s: 0, e: 1, k: 'bold' }]), 0, 3, 'bold').spans, [{ s: 0, e: 3, k: 'bold' }]);
  eq('…a heading’s hidden mark stays plain', toggleMark(doc('# ab'), 0, 4, 'underline').spans, [{ s: 2, e: 4, k: 'underline' }]);
  const two = toggleMark(doc('- a\n- b'), 0, 7, 'bold');
  eq('bold over two list items, then again: off (the hidden marks never count)', [two.spans, toggleMark(two, 0, 7, 'bold').spans], [[{ s: 2, e: 4, k: 'bold' }, { s: 6, e: 7, k: 'bold' }], []]);
  eq('only bold / italic / underline are kept (a highlight from elsewhere goes)', bareMarks('ab', replace(doc('ab', [{ s: 0, e: 2, k: 'highlight', c: 'yellow' }, { s: 0, e: 1, k: 'bold' }]), 2, 2, '').spans), [{ s: 0, e: 1, k: 'bold' }]);
}

// ---- typing, pasting and pictures
{
  eq('typed text takes the format before it', replace(doc('ab', [{ s: 0, e: 2, k: 'bold' }]), 2, 2, 'c').spans, [{ s: 0, e: 3, k: 'bold' }]);
  eq('…a format switched off for it (pending)', replace(doc('ab', [{ s: 0, e: 2, k: 'bold' }]), 2, 2, 'c', { bold: false }).spans, [{ s: 0, e: 2, k: 'bold' }]);
  eq('pasted text with its own spans', replace(doc('ab'), 1, 1, 'XY', null, [{ s: 0, e: 2, k: 'bold' }]).spans, [{ s: 1, e: 3, k: 'bold' }]);
  eq('text typed after a picture goes on a new line', at(insert(doc(IMG1), IMG1.length, IMG1.length, 'x')), [`${IMG1}\nx`, IMG1.length + 2, IMG1.length + 2]);
  const r = insertImages(doc('ab'), 1, [H1]);
  eq('a picture in the middle of a line splits it (the caret after it)', at(r), [`a\n${IMG1}\nb`, IMG1.length + 2, IMG1.length + 2]);
  eq('…into an empty text: just its line', insertImages(doc(''), 0, [H1, H2]).text, `${IMG1}\n${imageLine(H2)}`);
  eq('…at the end of a line: after it', insertImages(doc('ab'), 2, [H1]).text, `ab\n${IMG1}`);
  eq('…on a picture line: after it', insertImages(doc(IMG1), IMG1.length, [H2]).text, `${IMG1}\n${imageLine(H2)}`);
  eq('…into an empty list item: the item becomes the picture', [insertImages(doc('- '), 2, [H1]).text, noteImages(insertImages(doc('a\n- '), 4, [H1]).text)], [IMG1, [H1]]);
  eq('…before a heading’s words: above the heading (never in its mark)', at(insertImages(doc('# T'), 2, [H1])), [`${IMG1}\n# T`, IMG1.length, IMG1.length]);
  eq('…before a checklist item’s words: above it', insertImages(doc('- [ ] a'), 6, [H1]).text, `${IMG1}\n- [ ] a`);
  eq('kept pictures: anywhere in the text (a conflict’s marks may join a picture’s line), shown ones: whole lines', [keptNoteImages(`a ${IMG1} ⟦druhá verze: b⟧`), noteImages(`a ${IMG1} ⟦druhá verze: b⟧`), keptNoteImages('bez')], [[H1], [], []]);
  eq('the caret never stands in a hidden mark', [fitCaret('- a', 0), fitCaret(IMG1, 0), fitCaret('ab', 1)], [2, IMG1.length, 1]);
}

// ---- keys
{
  const k = (key: string, m: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => noteKey({ key, code: m.code ?? '', ctrlKey: !!m.ctrlKey, metaKey: !!m.metaKey, altKey: !!m.altKey, shiftKey: !!m.shiftKey });
  eq('Ctrl+B / I / U (⌘ too, by the letter typed)', [k('b', { ctrlKey: true }), k('I', { ctrlKey: true }), k('u', { metaKey: true })], ['bold', 'italic', 'underline']);
  eq('Ctrl+Shift+1/2/3/8/9 by the physical key (a Czech layout types „+ě š“)', [k('+', { code: 'Digit1', ctrlKey: true, shiftKey: true }), k('ě', { code: 'Digit2', ctrlKey: true, shiftKey: true }), k('š', { code: 'Digit3', ctrlKey: true, shiftKey: true }), k('á', { code: 'Digit8', ctrlKey: true, shiftKey: true }), k('í', { code: 'Digit9', ctrlKey: true, shiftKey: true })], ['h1', 'h2', 'h3', 'ul', 'todo']);
  eq('never with Alt (AltGr) nor without Ctrl', [k('b', { ctrlKey: true, altKey: true }), k('b'), k('1', { code: 'Digit1', ctrlKey: true })], [null, null, null]);
}

// ---- the note keeps its formatting: validation, a restart, templates, renamed links
{
  const n = cleanResearchNote({ id: 'n1', title: 'A', text: 'abcdef', links: [], fm: [{ s: 0, e: 2, k: 'bold' }, { s: 1, e: 3, k: 'highlight', c: 'yellow' }, { s: 2, e: 99, k: 'italic' }, { s: 4, e: 5, k: 'footnote', n: { id: 'f', text: 'x' } }, { s: 3, e: 4, k: 'nope' }], created: 't', updated: 't' })!;
  eq('validation keeps bold / italic / underline inside the text, drops the rest', n.fm, [{ s: 0, e: 2, k: 'bold' }, { s: 2, e: 6, k: 'italic' }]);
  const p = newProject([]);
  const a = addNote(p, { title: 'Stará', text: '# Stará\n- bod' });
  const b = addNote(p, { title: 'B', text: 'Viz [[Stará]] a konec', fm: [{ s: 16, e: 21, k: 'bold' }] });
  const back = normalizeProject(clone(p));
  eq('a restart (the file read back): the formatting is there', researchOf(back).notes[1].fm, [{ s: 16, e: 21, k: 'bold' }]);
  updateNote(p, b.id, { fm: undefined });
  eq('no formatting left: the field goes', 'fm' in researchOf(p).notes[1], false);
  updateNote(p, b.id, { fm: [{ s: 16, e: 21, k: 'bold' }] });
  renameLinks(p, a.id, 'Stará', 'Nová jména');
  const nb = researchOf(p).notes[1];
  eq('a renamed link: the words after it keep their formatting', [nb.text, nb.text.slice(nb.fm![0].s, nb.fm![0].e)], ['Viz [[Nová jména]] a konec', 'konec']);
  const t = saveAsTemplate(p, b.id)!;
  const c = addFromTemplate(p, { title: t.title, text: t.text, kind: t.kind, fm: t.fm })!;
  eq('a template keeps the formatting, a note from it too', [t.fm, c.fm], [nb.fm, nb.fm]);
}

// ---- a file merge: each side's formatting follows the merged text
{
  const base = newProject([]);
  base.rev = { updatedAt: 1, version: 1, lv: 11, rw: 11 };
  const n = addNote(base, { title: 'N', text: 'Ahoj světe' });
  const local = clone(base);
  const remote = clone(base);
  updateNote(local, n.id, { fm: [{ s: 5, e: 10, k: 'bold' }] });
  updateNote(remote, n.id, { text: 'X Ahoj světe' });
  const m = researchOf(merge3(base, local, remote).project).notes[0];
  eq('formatted here, text changed there: both kept, the format on its words', [m.text, m.fm, m.text.slice(m.fm![0].s, m.fm![0].e)], ['X Ahoj světe', [{ s: 7, e: 12, k: 'bold' }], 'světe']);
  const l2 = clone(base);
  const r2 = clone(base);
  updateNote(l2, n.id, { fm: [{ s: 0, e: 4, k: 'italic' }] });
  updateNote(r2, n.id, { fm: [{ s: 5, e: 10, k: 'underline' }] });
  const m2 = researchOf(merge3(base, l2, r2).project).notes[0];
  eq('both formatted other words: both kept (no conflict record)', [m2.fm, merge3(base, l2, r2).project.mergeConflicts?.length ?? 0], [[{ s: 0, e: 4, k: 'italic' }, { s: 5, e: 10, k: 'underline' }], 0]);
}
{
  // A picture put into a note on one side: the merged file keeps it – also when the other side wrote at the same
  // place (a conflict's marks then join the picture's line, G4 data-sync Z1).
  const base = newProject([]);
  base.rev = { updatedAt: 1, version: 1, lv: 11, rw: 11 };
  const n = addNote(base, { title: 'N', text: 'Text' });
  const withPic = clone(base);
  updateNote(withPic, n.id, { text: `Text\n${IMG1}` });
  withPic.scriptImages = { [H1]: P1 };
  const other = clone(base);
  updateNote(other, n.id, { text: 'Text další.' });
  const calm = clone(base);
  addNote(calm, { title: 'Jiná', text: 'x' });
  const kept = (m: Project) => [m.scriptImages?.[H1] === P1, researchOf(m).notes[0].text.includes(IMG1)];
  eq('a picture added here, another note there: kept', kept(merge3(base, withPic, calm).project), [true, true]);
  eq('…the same note written there too: kept (either side local)', [kept(merge3(base, withPic, other).project), kept(merge3(base, other, withPic).project)], [[true, true], [true, true]]);
}

// ---- conflict markers: removed for the PDF and by a resolved record, the formatting follows
{
  const p = newProject([]);
  const n = addNote(p, { title: 'N', text: 'Jedna. ⟦druhá verze: Dvě.⟧ Konec', fm: [{ s: 27, e: 32, k: 'bold' }] });
  const w = researchOf(withoutMarkers(p)).notes[0];
  eq('without markers (the PDF): the format stays on its word', [w.text, w.text.slice(w.fm![0].s, w.fm![0].e)], ['Jedna. Konec', 'Konec']);
  p.mergeConflicts = [{ id: 'c1', kind: 'text', state: 'open', place: { col: 'rnote', item: n.id, field: 'text' }, kept: 'Jedna.', other: 'Dvě.', at: 't' } as never];
  const r = resolveConflict(p, 'c1', 'kept');
  const x = researchOf(p).notes[0];
  eq('a conflict resolved (the marker goes): the format stays on its word', [r.ok, x.text, x.text.slice(x.fm![0].s, x.fm![0].e)], [true, 'Jedna. Konec', 'Konec']);
}

// ---- the shared document: the note's formatting and pictures (once, in img/<address>)
const sync = (...ds: { doc: Y.Doc }[]) => {
  for (const a of ds) for (const b of ds) if (a !== b) Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)));
};
{
  const p = newProject([]);
  addNote(p, { title: 'S obrázkem', text: `Mapa:\n${IMG1}`, fm: [{ s: 0, e: 4, k: 'bold' }] });
  p.scriptImages = { [H1]: P1 };
  const a = new SyncEngine('split');
  a.seed(p);
  const rec = String(a.doc.getMap('rnote').values().next().value);
  eq('seed: the note’s record carries only the reference, the picture once in img/<address>', [rec.includes('data:'), a.doc.getMap(IMG_MAP).get(H1) === P1], [false, true]);
  const b = new SyncEngine('split');
  sync(a, b);
  const got = b.read(newProject([]));
  eq('a collaborator reads the note, its formatting and its picture', [researchOf(got).notes[0].text, researchOf(got).notes[0].fm, got.scriptImages?.[H1] === P1], [`Mapa:\n${IMG1}`, [{ s: 0, e: 4, k: 'bold' }], true]);
  // A picture added to the note: written with the note's record in one update.
  const q = clone(got);
  updateNote(q, researchOf(q).notes[0].id, { text: `Mapa:\n${IMG1}\n${IMG2}` });
  q.scriptImages = { ...q.scriptImages, [H2]: P2 };
  const updates: Uint8Array[] = [];
  b.doc.on('update', (u: Uint8Array) => updates.push(u));
  b.pushData(q);
  eq('a picture added: the record and the picture in one update', [updates.length, b.doc.getMap(IMG_MAP).get(H2) === P2], [1, true]);
  sync(a, b);
  eq('…it arrives', a.read(p).scriptImages?.[H2] === P2, true);
  eq('the pictures a project keeps on saving: those its notes show', Object.keys(keptImages(notePictures(researchOf(q).notes), q.scriptImages) ?? {}), [H1, H2]);
}
{
  // The cleanup (D-084): a picture a note shows is never removed; once none does, it is (after the grace).
  const p = newProject([]);
  const n = addNote(p, { title: 'N', text: IMG1 });
  p.scriptImages = { [H1]: P1 };
  const owner = new SyncEngine('split');
  owner.doc.getMap('layout').set('img', 1);
  let now = 1_000_000;
  owner.clock = () => now;
  owner.seed(p);
  const base = owner.read(p);
  owner.pushData({ ...base, scriptImages: undefined, meta: { ...base.meta, title: 'A' } });
  now += IMG_GRACE_MS * 2;
  owner.read({ ...base, scriptImages: undefined });
  owner.pushData({ ...base, scriptImages: undefined, meta: { ...base.meta, title: 'B' } });
  eq('a picture a note shows is never cleaned up', [owner.doc.getMap(IMG_MAP).has(H1), owner.doc.getMap(GONE_MAP).has(H1)], [true, false]);
  const without = clone(base);
  updateNote(without, n.id, { text: 'bez obrázku' });
  delete without.scriptImages;
  owner.pushData(without);
  owner.read(without);
  owner.pushData({ ...without, meta: { ...without.meta, title: 'C' } });
  eq('…removed from the note: marked for the cleanup', owner.doc.getMap(GONE_MAP).has(H1), true);
}

{
  // A note's picture missing in the document (a collaborator deleted it): written again once per session when
  // the note isn't written, with the note's record when it is (G4 data-sync Z2, as D-084).
  const p = newProject([]);
  const n = addNote(p, { title: 'N', text: IMG1 });
  p.scriptImages = { [H1]: P1 };
  const e = new SyncEngine('split');
  e.seed(p);
  const base = e.read(p);
  const imgs = e.doc.getMap(IMG_MAP);
  imgs.delete(H1);
  e.pushData({ ...base, meta: { ...base.meta, title: 'A' } });
  const first = imgs.get(H1) === P1;
  imgs.delete(H1);
  e.pushData({ ...base, meta: { ...base.meta, title: 'B' } });
  const second = imgs.has(H1);
  const q = clone(base);
  updateNote(q, n.id, { text: `${IMG1}\nx` });
  e.pushData(q);
  eq('a deleted picture: repaired once, never again on each push; with its note written: always', [first, second, imgs.get(H1) === P1], [true, false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
