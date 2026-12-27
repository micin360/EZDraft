// Formátování textu (#353, D-175) in the shared document and in merges: marks are attributes of the shared text,
// a push writes only what the user changed (a collaborator's formatting is never reverted), typed text carries
// exactly its own format, moved and new elements keep theirs, a collaborator's attributes are validated, files
// merge three-way like the text, and the comparison of versions sees a change of formatting alone.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { attrsFormat, fmtAttrs, insertRuns, newText, pushFormat, readSpans } from '../src/cloud/textfmt';
import { merge3, sameShared, sameWork } from '../src/local/merge';
import { findMarkers, withoutMarkers } from '../src/conflicts';
import { workPrint } from '../src/cloud/ownersync';
import { flatMarks, groupMarks, type Span, type TextMark } from '../src/textmarks';
import { diffVersions } from '../src/versiondiff';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const b = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const it = (s: number, e: number): Span => ({ s, e, k: 'italic' });
const hl = (s: number, e: number, c: 'yellow' | 'green' = 'yellow'): Span => ({ s, e, k: 'highlight', c });
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const proj = (blocks: Block[], marks?: Record<string, Span[]>): Project => {
  const p: Project = { ...newProject(), blocks };
  const tm = marks ? flatMarks(new Map(Object.entries(marks)), blocks) : [];
  if (tm.length) p.textMarks = tm;
  return p;
};
const marksOf = (p: Project) => Object.fromEntries([...groupMarks(p.textMarks)].map(([k, v]) => [k, v]));

/** Two windows of one shared project, every update delivered to the other one at once. */
function pair(p: Project) {
  const a = new SyncEngine();
  a.seed(p);
  const c = new SyncEngine();
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  c.read(p);
  const NET = { net: true };
  a.doc.on('update', (u: Uint8Array, o: unknown) => o !== NET && Y.applyUpdate(c.doc, u, NET));
  c.doc.on('update', (u: Uint8Array, o: unknown) => o !== NET && Y.applyUpdate(a.doc, u, NET));
  return { a, c, base: p };
}
/** What a window shows after the remote changes (read), as an editor would hold it. */
const shown = (e: SyncEngine, base: Project) => {
  const p = e.read(base);
  return { blocks: p.blocks.map((x) => ({ ...x })), marks: groupMarks(p.textMarks), p };
};

// ---- the attributes
{
  eq('Y1 a format as attributes and back', [fmtAttrs({ bold: true, highlight: 'green' }), attrsFormat({ b: true, hl: 'green' })], [{ b: true, hl: 'green' }, { bold: true, highlight: 'green' }]);
  eq('Y2 a collaborator’s values are validated (only true and the palette)', attrsFormat({ b: 'yes', i: 1, u: true, s: null, hl: 'red', x: true }), { underline: true });
  eq('Y3 not an object: no format', [attrsFormat(null), attrsFormat('b')], [{}, {}]);
  const d = new Y.Doc();
  const t = newText('Petr sedí.', [b(0, 4), hl(5, 9)]);
  d.getArray('x').push([t]);
  eq('Y4 a new shared text with its formatting', [t.toString(), readSpans(t)], ['Petr sedí.', [b(0, 4), hl(5, 9)]]);
  // Styles over each other, highlights next to each other, emoji: read as if written piece by piece (#772).
  {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const bad: unknown[] = [];
    for (let i = 0; i < 400; i++) {
      const text = Array.from({ length: rnd(9) }, () => ['a', 'b ', '😀', 'č'][rnd(4)]).join('');
      const spans: Span[] = [];
      for (const k of ['bold', 'italic', 'strike'] as const) {
        const s = rnd(text.length + 1);
        const e = Math.min(text.length, s + rnd(8));
        if (e > s) spans.push({ s, e, k });
      }
      for (let s = rnd(4); s < text.length; ) {
        const e = Math.min(text.length, s + 1 + rnd(4));
        spans.push({ ...hl(s, e), c: (['yellow', 'green', 'blue'] as const)[rnd(3)] });
        s = e + rnd(2);
      }
      const [x, y] = [newText(text, spans), new Y.Text()];
      d.getArray('x').push([x]);
      d.getArray('x').push([y]);
      insertRuns(y, 0, text, spans);
      if (x.toString() !== text || JSON.stringify(readSpans(x)) !== JSON.stringify(readSpans(y))) bad.push([text, spans, readSpans(x), readSpans(y)]);
    }
    eq('Y4b the whole text first, then its formatting: the same as piece by piece', bad.slice(0, 2), []);
  }
  const plain = newText('abc');
  d.getArray('x').push([plain]);
  eq('Y5 without formatting: a plain text (as before #353)', plain.toDelta(), [{ insert: 'abc' }]);
  eq('Y6 something that isn’t a shared text: no marks', [readSpans('abc'), readSpans(undefined)], [[], []]);
  // A faulty client's embed and odd attributes: skipped, positions stay those of the text.
  const odd = new Y.Text();
  d.getArray('x').push([odd]);
  odd.insert(0, 'ab', { b: true });
  odd.insertEmbed(2, { evil: 1 }, { b: true });
  odd.insert(3, 'cd', { hl: 'url(x)', i: true });
  eq('Y7 embeds and invalid attributes skipped', [odd.toString(), readSpans(odd)], ['abcd', [b(0, 2), it(2, 4)]]);
  // pushFormat writes only the changed characters.
  const w = new Y.Text();
  d.getArray('x').push([w]);
  w.insert(0, 'abcdef', { i: true });
  pushFormat(w, [it(0, 6)], [it(0, 6), b(1, 3)], 'abcdef');
  eq('Y8 pushFormat: only the change', readSpans(w), [b(1, 3), it(0, 6)]);
}

// ---- seed and read
{
  const p = proj([B('a', 'Petr sedí.'), B('d', 'Ahoj.', 'dialogue')], { a: [b(0, 4)], d: [hl(0, 5, 'green')] });
  const { a, c } = pair(p);
  eq('S1 seeded: the collaborator reads the same marks', c.read(p).textMarks, p.textMarks);
  eq('S2 … and so does the seeding window', a.read(p).textMarks, p.textMarks);
  eq('S3 nothing differs right after reading', a.differsFromRead(a.read(p)), false);
  eq('S4 a change of formatting alone differs (edits not sent yet, #140)', a.differsFromRead({ ...p, textMarks: [{ blockId: 'a', start: 0, end: 4, kind: 'italic' }] }), true);
  const none = proj([B('a', 'x')]);
  const e = new SyncEngine();
  e.seed(none);
  eq('S5 a project without formatting: no section after reading', 'textMarks' in e.read(none), false);
}

// ---- pushing formatting and text
{
  const p = proj([B('a', 'Petr sedí a Jana čte.')], { a: [] });
  const { a, c } = pair(p);
  let A = shown(a, p);
  let C = shown(c, p);
  // A makes „Petr“ bold, C makes „Jana“ italic – at the same time (neither saw the other's).
  a.pushBlocks(A.blocks, new Map([['a', [b(0, 4)]]]));
  c.pushBlocks(C.blocks, new Map([['a', [it(12, 16)]]]));
  eq('P1 both formats arrive on both sides', [marksOf(a.read(p)), marksOf(c.read(p))], [{ a: [b(0, 4), it(12, 16)] }, { a: [b(0, 4), it(12, 16)] }]);
  A = shown(a, p);
  C = shown(c, p);
  // C pushes again with what it shows (the merged state): nothing of A's is reverted.
  c.pushBlocks(C.blocks, C.marks);
  eq('P2 a push of the read state writes nothing back', marksOf(a.read(p)), { a: [b(0, 4), it(12, 16)] });
  // A types after the bold word: the typed text is bold (its own format, sent explicitly).
  A = shown(a, p);
  const typed = A.blocks.map((x) => ({ ...x, text: 'Petrovič sedí a Jana čte.' }));
  a.pushBlocks(typed, new Map([['a', [b(0, 8), it(16, 20)]]]));
  eq('P3 typed text with its format', [c.read(p).blocks[0].text, marksOf(c.read(p))], ['Petrovič sedí a Jana čte.', { a: [b(0, 8), it(16, 20)] }]);
  // A types plain text right after the bold word (Ctrl+B off): sent as plain – Yjs alone would make it bold.
  A = shown(a, p);
  a.pushBlocks(A.blocks.map((x) => ({ ...x, text: 'Petrovič2 sedí a Jana čte.' })), new Map([['a', [b(0, 8), it(17, 21)]]]));
  eq('P4 plain text typed right after bold stays plain', marksOf(c.read(p)), { a: [b(0, 8), it(17, 21)] });
  // C removes the italic; A (whose marks still have it – it hasn't read C's change) types at the start.
  A = shown(a, p);
  C = shown(c, p);
  c.pushBlocks(C.blocks, new Map([['a', [b(0, 8)]]]));
  a.pushBlocks(A.blocks.map((x) => ({ ...x, text: 'Pan Petrovič2 sedí a Jana čte.' })), new Map([['a', [b(4, 12), it(21, 25)]]]));
  eq('P5 a collaborator’s removal is not undone by a push that didn’t change it', [c.read(p).blocks[0].text, marksOf(c.read(p))], ['Pan Petrovič2 sedí a Jana čte.', { a: [b(4, 12)] }]);
  // Without marks (an older caller): the formatting in the document stays as it is, the text still goes.
  A = shown(a, p);
  a.pushBlocks(A.blocks.map((x) => ({ ...x, text: x.text + '!' })));
  eq('P6 a push without marks leaves the formatting', [c.read(p).blocks[0].text, marksOf(c.read(p))], ['Pan Petrovič2 sedí a Jana čte.!', { a: [b(4, 12)] }]);
}

// ---- structure: new and moved elements keep their formatting
{
  const p = proj([B('a', 'První.'), B('b', 'Druhý.'), B('c', 'Třetí.')], { a: [b(0, 5)], b: [hl(0, 5)], c: [it(0, 5)] });
  const { a, c } = pair(p);
  const A = shown(a, p);
  // A moves „c“ to the top and adds a new formatted element at the end.
  const moved = [A.blocks[2], A.blocks[0], A.blocks[1], B('n', 'Nový.')];
  const marks = new Map(A.marks);
  marks.set('n', [hl(0, 4, 'green')]);
  a.pushBlocks(moved, marks);
  const r = c.read(p);
  eq('M1 order as moved', r.blocks.map((x) => x.id), ['c', 'a', 'b', 'n']);
  eq('M2 the moved element keeps its formatting, the new one has its own', marksOf(r), { c: [it(0, 5)], a: [b(0, 5)], b: [hl(0, 5)], n: [hl(0, 4, 'green')] });
}

// ---- files merged three-way (merge3) like the text
{
  const base = proj([B('a', 'Petr sedí a Jana čte.'), B('d', 'Ahoj.', 'dialogue')], { a: [b(0, 4)] });
  const local = proj(base.blocks.map((x) => ({ ...x })), { a: [b(0, 4), it(12, 16)] });
  const remote = proj(base.blocks.map((x) => (x.id === 'd' ? { ...x, text: 'Ahoj, Jano.' } : { ...x })), { a: [], d: [hl(0, 4)] });
  const m = merge3(base, local, remote).project;
  eq('G1 each side’s own change of formatting kept (here: italic; there: bold removed, a highlight)', marksOf(m), { a: [it(12, 16)], d: [hl(0, 4)] });
  eq('G2 … and the text of both sides', m.blocks.map((x) => x.text), ['Petr sedí a Jana čte.', 'Ahoj, Jano.']);
  // Both edit the same sentence: the conflict markers go into the text; the formatting moves with the text.
  const l2 = proj([B('a', 'Petr sedí doma.'), B('d', 'Ahoj.', 'dialogue')], { a: [b(0, 4)] });
  const r2 = proj([B('a', 'Petr sedí venku.'), B('d', 'Ahoj.', 'dialogue')], { a: [b(0, 4)] });
  const b2 = proj([B('a', 'Petr sedí.'), B('d', 'Ahoj.', 'dialogue')], { a: [b(0, 4)] });
  const m2 = merge3(b2, l2, r2).project;
  const t = m2.blocks[0].text;
  const g = groupMarks(m2.textMarks).get('a') ?? [];
  eq('G3 with conflict markers: the bold still on „Petr“', g.map((x) => t.slice(x.s, x.e)), ['Petr']);
  // The whole sentence bold on both sides: the markers merged into it stay unformatted (D-175).
  const whole = (t: string) => ({ a: [b(0, t.length)] });
  const m3 = merge3(proj([B('a', 'Petr sedí.')], whole('Petr sedí.')), proj([B('a', 'Petr sedí doma.')], whole('Petr sedí doma.')), proj([B('a', 'Petr sedí venku.')], whole('Petr sedí venku.'))).project;
  const t3 = m3.blocks[0].text;
  const g3 = groupMarks(m3.textMarks).get('a') ?? [];
  const ms = findMarkers(t3);
  eq('G3b markers in bold text: the markers have no formatting, the text keeps it', [ms.length > 0, ms.every((k) => g3.every((x) => x.e <= k.start || x.s >= k.end)), g3.some((x) => t3.slice(x.s, x.e).includes('Petr'))], [true, true, true]);
  const none = merge3(proj([B('a', 'x')]), proj([B('a', 'xy')]), proj([B('a', 'zx')])).project;
  eq('G4 no formatting anywhere: no section', 'textMarks' in none, false);
  // One side moves an element, the other formats it (G4 data-sync: the document re-inserts a moved element).
  const b5 = proj([B('a', 'První.'), B('b', 'Druhý.'), B('c', 'Třetí.')], { a: [b(0, 5)] });
  const l5 = proj([B('c', 'Třetí.'), B('a', 'První.'), B('b', 'Druhý.')], { a: [b(0, 5)] });
  const r5 = proj([B('a', 'První.'), B('b', 'Druhý.'), B('c', 'Třetí.')], { a: [b(0, 5)], c: [it(0, 5)] });
  const m5 = merge3(b5, l5, r5).project;
  eq('G5 moved here, formatted there: both kept', [m5.blocks.map((x) => x.id), marksOf(m5)], [['c', 'a', 'b'], { c: [it(0, 5)], a: [b(0, 5)] }]);
  const m5b = merge3(b5, r5, l5).project;
  eq('G5b … the other way round too', marksOf(m5b), { c: [it(0, 5)], a: [b(0, 5)] });
  // The mover also edits the text; the other side removes a bold and highlights.
  const l6 = proj([B('c', 'Třetí.'), B('a', 'První. Ano.'), B('b', 'Druhý.')], { a: [b(0, 5)] });
  const r6 = proj([B('a', 'První.'), B('b', 'Druhý.'), B('c', 'Třetí.')], { b: [hl(0, 5)] });
  const m6 = merge3(b5, l6, r6).project;
  eq('G6 moved and edited here, formatting changed there: the text of one, the formatting of both', [m6.blocks.map((x) => x.text), marksOf(m6)], [['Třetí.', 'První. Ano.', 'Druhý.'], { b: [hl(0, 5)] }]);
}

// ---- same / different versions: a change of formatting alone is a change (saving merges, never overwrites)
{
  const p = proj([B('a', 'Petr sedí.')]);
  const q = proj([B('a', 'Petr sedí.')], { a: [b(0, 4)] });
  eq('C1 formatting alone: not the same shared content', [sameShared(p, q), sameWork(p, q)], [false, false]);
  eq('C2 the same formatting: same', sameShared(q, proj([B('a', 'Petr sedí.')], { a: [b(0, 2), b(2, 4)] })), true);
  eq('C3 no formatting vs an empty list: same (old projects compare as before)', sameShared(p, { ...p, textMarks: [] }), true);
}

// ---- conflict markers removed for print / export: the formatting moves with each one (G4)
{
  const text = 'Petr ⟦druhá verze: Pavel⟧ sedí ⟦druhá verze: stojí⟧ a čte.';
  const p = proj([B('a', text)], { a: [b(text.indexOf('sedí'), text.indexOf('sedí') + 4), it(text.indexOf('čte'), text.indexOf('čte') + 3)] });
  const out = withoutMarkers(p);
  const t = out.blocks[0].text;
  eq('X1 two markers: the formatting still on its words', [t, (groupMarks(out.textMarks).get('a') ?? []).map((x) => t.slice(x.s, x.e))], ['Petr sedí a čte.', ['sedí', 'čte']]);
}

// ---- over the limits: validation never rewrites the shared document (G4)
{
  const text = 'x'.repeat(5000);
  const many = Array.from({ length: 2500 }, (_, i) => b(i * 2, i * 2 + 1));
  const p = proj([B('a', text)], { a: many });
  const e = new SyncEngine();
  e.seed(p);
  const delta = () => JSON.stringify((e.blocks.get(0).get('text') as Y.Text).toDelta());
  const before = delta();
  const r = e.read(p);
  eq('Z1 read: only the limit of marks kept locally', (groupMarks(r.textMarks).get('a') ?? []).length, 2000);
  e.pushBlocks(r.blocks, groupMarks(r.textMarks));
  eq('Z2 a push of what was read leaves the marks over the limit in the document', [delta() === before, before.split('"b":true').length - 1], [true, 2500]);
}

// ---- the owner's file and the shared copy (ownersync): a file changed only in formatting is no „same“
{
  const p = proj([B('a', 'Petr sedí.')]);
  const q = proj([B('a', 'Petr sedí.')], { a: [b(0, 4)] });
  eq('O1 formatting changes the work print', workPrint(p) === workPrint(q), false);
  eq('O2 a project without formatting: the print as before (no empty part added)', workPrint(p) === workPrint({ ...p, textMarks: [] }), true);
}

// ---- the comparison of versions
{
  const blocks = [B('a', 'Petr sedí.'), B('b', 'Jana čte.')];
  const older: TextMark[] = [];
  const newer: TextMark[] = [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }];
  const d = diffVersions(blocks.map((x) => ({ ...x })), blocks.map((x) => ({ ...x })), undefined, { older, newer });
  eq('V1 a change of formatting alone is a change (said so)', d.scenes.flatMap((s) => s.changes).map((c) => [c.kind, c.text, c.old, c.fmt]), [['chg', 'Petr sedí.', 'Petr sedí.', true]]);
  const same = diffVersions(blocks.map((x) => ({ ...x })), blocks.map((x) => ({ ...x })), undefined, { older: newer, newer });
  eq('V2 the same formatting: no change', same.changed, 0);
  const plain = diffVersions(blocks.map((x) => ({ ...x })), blocks.map((x) => ({ ...x })));
  eq('V3 without marks (as before): no change', plain.changed, 0);
  const both = diffVersions(blocks.map((x) => ({ ...x })), [B('a', 'Petr stojí.'), B('b', 'Jana čte.')], undefined, { older, newer: [] });
  eq('V4 a text change without a formatting change: no „změněné formátování“', both.scenes.flatMap((s) => s.changes).map((c) => c.fmt ?? false), [false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
