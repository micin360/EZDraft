// Characters of two code units (emoji) are never cut (#614, D-216): the difference of two texts, the shared text with
// two and three people (real SyncEngines, fixed seeds), limits, drawing and export pieces, page breaks – and a text
// that has a lone half already (an older damage, a file) is harmless.
import * as Y from 'yjs';
import { updateAltText } from '../src/alts';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { workPrint } from '../src/cloud/ownersync';
import { keepDeletedEdit } from '../src/conflicts';
import { describe, mailtoOf } from '../src/crashlog';
import { parseFdx, toFdx } from '../src/fdx';
import { excerpt } from '../src/findreplace';
import { movedCaret } from '../src/livefield';
import { merge3 } from '../src/local/merge';
import { parseEmphasis, writeEmphasis } from '../src/markcodec';
import { findSplit } from '../src/paginate';
import { applyEdit } from '../src/revisions';
import { cleanShortText, clipText, dialogText, initialsOf, wellFormed } from '../src/shorttext';
import { applyImported } from '../src/scriptimport';
import { chunks } from '../src/tableread';
import { inPair, textDiff } from '../src/textdiff';
import { cleanFootNote, diffText, fromRuns, groupMarks, shift, sliceSpans, wholeRuns, type Span } from '../src/textmarks';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { readItem, readQuote } from '../src/zotero';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(a)} exp ${JSON.stringify(b)}`}`);
};
const fdx = (p: Pick<Project, 'meta' | 'blocks' | 'textMarks'>) => toFdx(p.meta, p.blocks, undefined, groupMarks(p.textMarks));
const BAD = /[\ud800-\udfff]|\ufffd/u; // (with `u` only a lone half matches)
const HI = '\ud83d';
const LO = '\ude00'; // 😀 = HI + LO
const NET = { net: true };
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// The same first half (😀 😁 👍 👩), the same second half (😀 U+1F600, U+1FA00), a skin tone, a flag, a family with joiners.
const SAME_LOW = '\u{1FA00}';
const PICS = ['😀', '😁', '👍', '👩', SAME_LOW, '👍🏽', '🇨🇿', '👩‍👩‍👧', '❤️'];

// ---- the difference of two texts
{
  const d = (a: string, b: string) => {
    const x = textDiff(a, b);
    return [a.slice(x.p, x.oldEnd), b.slice(x.p, x.newEnd)];
  };
  eq('T1 the same first half', d('a😀b', 'a😁b'), ['😀', '😁']);
  eq('T2 the same second half', d('a😀b', `a${SAME_LOW}b`), ['😀', SAME_LOW]);
  eq('T3 an emoji put before / after another one: only an insertion', [d('😀', '😁😀'), d('😀', '😀😁')], [['', '😁'], ['', '😁']]);
  eq('T4 … and deleted: only a deletion', [d('😁😀', '😀'), d('😀😁', '😀')], [['😁', ''], ['😁', '']]);
  eq('T5 a skin tone and one of a family: whole characters', [d('👍🏽', '👍🏿'), d('👩‍👩‍👧', '👩‍👩‍👦')], [['🏽', '🏿'], ['👧', '👦']]);
  eq('T6 plain text as before', d('Petr sedí.', 'Petr stojí.'), ['ed', 'toj']);
  let bad = '';
  const R = rng(614);
  const abc = [...PICS, 'a', 'b', ' '];
  const text = () => Array.from({ length: Math.floor(R() * 6) }, () => abc[Math.floor(R() * abc.length)]).join('');
  for (let i = 0; i < 20_000 && !bad; i++) {
    const a = text();
    const b = R() < 0.5 ? text() : a.replace(abc[Math.floor(R() * abc.length)], abc[Math.floor(R() * abc.length)]);
    for (const caret of [undefined, ...Array.from({ length: b.length + 1 }, (_, k) => k)]) {
      const x = caret === undefined ? textDiff(a, b) : diffText(a, b, caret);
      const ok = x.p <= x.oldEnd && x.p <= x.newEnd && a.slice(0, x.p) + b.slice(x.p, x.newEnd) + a.slice(x.oldEnd) === b;
      if (!ok || inPair(a, x.p) || inPair(b, x.p) || inPair(a, x.oldEnd) || inPair(b, x.newEnd)) bad = JSON.stringify([a, b, caret, x]);
    }
  }
  eq('T7 20 000 random pairs, any caret: right and never inside a character', bad, '');
  // A caret that could move the place among repeated emoji: only to a whole one.
  const m = diffText('😀😀😀', '😀😀', 2);
  eq('T8 one of three emoji deleted at the caret', [m.p, m.oldEnd, m.newEnd], [2, 4, 2]);
  eq('T9 a revision mark covers the whole emoji', applyEdit(undefined, 'a😀b', 'a😁b', 'r1')?.m, [[1, 3, 'r1']]);
  eq('T10 a footnote on an emoji stays when another one is put before it', shift([{ s: 1, e: 2, k: 'footnote', n: { id: 'n', text: 'x' } }], '😀', '😁😀').map((x) => x.s), [3]);
}

// ---- the shared text
const B = (id: string, text: string): Block => ({ id, type: 'action', text });
class Copy {
  readonly e = new SyncEngine();
  p: Project = newProject();
  constructor(client: number) {
    this.e.doc.clientID = client;
  }
  read() {
    this.p = this.e.read(this.p);
  }
  get text() {
    return this.p.blocks[0].text;
  }
  get spans(): Span[] {
    return groupMarks(this.p.textMarks).get('a') ?? [];
  }
  /** [from, to) replaced as the app sends it. */
  edit(from: number, to: number, ins: string, spans?: Span[]) {
    const was = this.text;
    const t = was.slice(0, from) + ins + was.slice(to);
    const s = spans ?? shift(this.spans, was, t, null, from + ins.length);
    this.p.blocks = [{ ...this.p.blocks[0], text: t }];
    this.p.textMarks = s.map((m) => ({ blockId: 'a', start: m.s, end: m.e, kind: m.k, ...(m.n ? { note: m.n } : {}), ...(m.c ? { color: m.c } : {}) })) as Project['textMarks'];
    this.e.pushBlocks(this.p.blocks, new Map([['a', s]]));
  }
}
const give = (from: Copy, to: Copy) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), NET);
const settle = (all: Copy[]) => {
  for (let i = 0; i < 2; i++) for (const x of all) for (const y of all) if (x !== y) give(x, y);
  for (const x of all) x.read();
};
const team = (text: string, ids: number[]) => {
  const all = ids.map((i) => new Copy(i));
  all[0].e.seed({ ...newProject(), blocks: [B('a', text)] });
  settle(all);
  return all;
};
for (const ids of [[1, 2], [2, 1]]) {
  for (const [from, to] of [['😀', '😁'], ['😀', SAME_LOW], ['👍🏽', '👍🏿'], ['🇨🇿', '🇨🇱'], ['👩‍👩‍👧', '👩‍👩‍👦']]) {
    const [a, b] = team(`Petr ${from} sedí.`, ids);
    a.edit(5, 5 + from.length, to);
    b.edit(5 + from.length, 5 + from.length, 'X'); // right after it
    b.edit(5, 5, 'Y'); // right before it
    settle([a, b]);
    // (Which of two things put at one place at once goes first is Yjs's; nothing is lost or damaged.)
    const chars = (t: string) => [...t].sort().join('');
    eq(`S1 ${ids} ${from} -> ${to} while a collaborator types on both sides`, [a.text === b.text, chars(a.text), BAD.test(a.text), /^Petr Y.* sedí\.$/u.test(a.text)], [true, chars(`Petr Y${to}X sedí.`), false, true]);
  }
  {
    const [a, b] = team('😀', ids);
    a.edit(0, 2, '😁');
    b.edit(0, 2, '👍');
    settle([a, b]);
    eq(`S2 ${ids} both replace the same emoji: both new ones, whole`, [a.text === b.text, [...a.text].sort(), BAD.test(a.text)], [true, ['👍', '😁'], false]);
  }
  {
    // The user's edit over a collaborator's that arrived but was not read yet.
    const [a, b] = team('A😀B', ids);
    b.edit(1, 3, '😁');
    give(b, a);
    a.edit(3, 3, '👍');
    settle([a, b]);
    eq(`S3 ${ids} typed after an emoji a collaborator replaced meanwhile`, [a.text, b.text], ['A😁👍B', 'A😁👍B']);
  }
  {
    // … and two edits before it is read (the app pushes once more right before reading): the collaborator's text stays.
    const [a, b] = team('AB', ids);
    b.edit(1, 1, '😁x');
    give(b, a);
    a.edit(2, 2, '👍');
    a.edit(4, 4, 'y');
    a.edit(0, 0, '');
    settle([a, b]);
    eq(`S6 ${ids} several edits over a collaborator’s not read yet: nothing of it is lost`, [a.text, b.text], ['A😁xB👍y', 'A😁xB👍y']);
  }
  {
    // Formatting that ends inside an emoji (from a file).
    const [a, b] = team('A😀B', ids);
    a.edit(3, 3, '😁C', [{ s: 0, e: 4, k: 'bold' }]);
    settle([a, b]);
    eq(`S4 ${ids} a format reaching half of an inserted emoji: the emoji whole`, [a.text, b.text, b.spans], ['A😀😁CB', 'A😀😁CB', [{ s: 0, e: 5, k: 'bold' }]]);
    a.edit(0, 0, '', [{ s: 0, e: 2, k: 'bold' }]);
    settle([a, b]);
    eq(`S5 ${ids} … and of one that is there`, [a.text, b.text, b.spans], ['A😀😁CB', 'A😀😁CB', [{ s: 0, e: 3, k: 'bold' }]]);
  }
}
/** Letters typed are unique (nothing may be lost or come back), emoji come from one small set. */
const run = (seed: number, people: number): string | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  let next = 0x4e00;
  const letter = () => String.fromCharCode(next++);
  const pic = () => PICS[int(PICS.length)];
  const all = team(letter() + pic() + letter() + pic() + pic() + letter(), [1, 2, 3].slice(0, people).sort(() => R() - 0.5));
  const typed = new Set(all[0].text.match(/[\u4e00-\u9fff]/g));
  const deleted = new Set<string>();
  const unread = new Set<Copy>();
  const kept = new Set<string>(); // deleted amid what a collaborator changed there, not read yet: it may stay (never the other way)
  const log: string[] = [];
  for (let i = 0; i < 12 + int(14); i++) {
    const w = int(people);
    const c = all[w];
    const at = [0];
    for (const ch of c.text) at.push(at[at.length - 1] + ch.length); // places between characters
    const k = int(at.length);
    const op = R();
    if (op < 0.3) {
      const t = letter();
      typed.add(t);
      c.edit(at[k], at[k], R() < 0.5 ? t + pic() : pic() + t);
      log.push(`${w} píše ${t} @${at[k]} = ${c.text}`);
    } else if (op < 0.62 && k + 1 < at.length) {
      const was = c.text.slice(at[k], at[k + 1]);
      if (typed.has(was)) (unread.has(c) ? kept : deleted).add(was);
      c.edit(at[k], at[k + 1], R() < 0.8 ? pic() : '');
      log.push(`${w} nahradí @${at[k]} ${was} = ${c.text}`);
    } else if (op < 0.7 && k + 1 < at.length) {
      const e = at[k + 1 + int(at.length - k - 1)];
      c.edit(0, 0, '', shift([...c.spans.filter((m) => m.k !== 'bold'), { s: at[k], e, k: 'bold' }], c.text, c.text));
      log.push(`${w} tučně ${at[k]}-${e}`);
    } else {
      const v = (w + 1 + int(people - 1)) % people;
      give(c, all[v]);
      // Else the next edit there is over what it has not read.
      if (R() < 0.6) {
        all[v].read();
        unread.delete(all[v]);
      } else unread.add(all[v]);
      log.push(`${w} -> ${v} = ${all[v].text}`);
    }
  }
  settle(all);
  const bad = (why: string) => `seed ${seed}: ${why} | ${all.map((x) => JSON.stringify(x.text)).join(' ')} | ${log.join('; ')}`;
  for (const c of all) {
    if (BAD.test(c.text)) return bad('neplatný znak');
    if (c.text !== all[0].text || JSON.stringify(c.spans) !== JSON.stringify(all[0].spans)) return bad('kopie se liší');
  }
  for (const t of typed) if (!kept.has(t) && all[0].text.includes(t) === deleted.has(t)) return bad(`znak ${t}`);
  return null;
};
for (const [people, runs] of [[2, 600], [3, 400]]) {
  const errs: string[] = [];
  for (let s = 1; s <= runs; s++) {
    const e = run(s * 7919 + people, people);
    if (e) errs.push(e);
  }
  eq(`R ${people} people: ${runs} random orders`, [errs.length, errs.sort((x, y) => x.length - y.length)[0] ?? ''], [0, '']);
}

// ---- a text that has a lone half already
{
  for (const [name, t] of [['first', `Petr ${HI} sedí.`], ['second', `Petr ${LO} sedí.`], ['at the end', `Petr sedí.${HI}`]] as const) {
    const fixed = t.replace(/[\ud800-\udfff]/u, '\ufffd');
    const p = normalizeProject({ ...newProject(), blocks: [B('a', t)], textMarks: [{ blockId: 'a', start: 0, end: 6, kind: 'bold' }] });
    const again = normalizeProject(JSON.parse(JSON.stringify(p)));
    eq(`H1 ${name}: opened and saved as it was`, [again.blocks[0].text, again.textMarks?.length], [t, 1]);
    const [a, b] = [new Copy(1), new Copy(2)];
    a.e.seed(p);
    settle([a, b]);
    eq(`H2 ${name}: shared – the same on both sides, only the half replaced`, [a.text, b.text], [fixed, fixed]);
    b.edit(4, 4, ' tiše');
    a.edit(0, 0, `${HI}!`); // a half typed / pasted
    settle([a, b]);
    const both = `\ufffd!${fixed.slice(0, 4)} tiše${fixed.slice(4)}`;
    eq(`H3 ${name}: edited on both sides`, [a.text, b.text], [both, both]);
    const bold = (x: Copy) => x.spans.filter((m) => m.k === 'bold').map((m) => x.text.slice(m.s, m.e)).join('');
    eq(`H3b ${name}: the formatting on the same letters`, [bold(a), bold(b)], Array(2).fill(`\ufffd!${fixed.slice(0, 4)} tiše${fixed.slice(4, 6)}`));
    const l = normalizeProject(JSON.parse(JSON.stringify(p)));
    l.blocks[0].text += ' Konec.';
    const r = normalizeProject(JSON.parse(JSON.stringify(p)));
    r.blocks[0].text = `Ráno. ${r.blocks[0].text}`;
    eq(`H4 ${name}: files merged`, wellFormed(merge3(p, l, r).project.blocks[0].text), `Ráno. ${fixed} Konec.`);
    eq(`H5 ${name}: Final Draft`, parseFdx(fdx(p)).blocks.map((x) => x.text).join('|').replace(/\s+/g, ' '), t.replace(/[\ud800-\udfff]/u, '').replace(/\s+/g, ' '));
  }
  // Several edits before anything is read (the app reads only when something arrives).
  const alone = (t: string, ...edits: [number, number, string][]) => {
    const [a, b] = team(t, [1, 2]);
    for (const [f, e, ins] of edits) a.edit(f, e, ins);
    settle([a, b]);
    return [a.text, b.text];
  };
  eq('H8 a half typed, then an edit between and a deletion', alone('a', [1, 1, `${HI}xy${HI}b`], [3, 3, 'Q'], [4, 5, '']), ['a\ufffdxQ\ufffdb', 'a\ufffdxQ\ufffdb']);
  eq('H9 a half typed and deleted', alone('ab', [1, 1, HI], [1, 2, '']), ['ab', 'ab']);
  eq('H10 an emoji that came in two events', alone('ab', [1, 1, HI], [1, 2, '😀']), ['a😀b', 'a😀b']);
  {
    // The synopsis: the same half with every next edit is no collaborator's change.
    const e = new SyncEngine();
    watchOverwrites(e, [REMOTE_ORIGIN]);
    e.seed({ ...newProject(), blocks: [B('a', 'x')] });
    for (const s of [`S${HI}`, `S${HI}a`, `S${HI}ab`]) e.pushBlocks([{ ...B('a', 'x'), synopsis: s }]);
    const p = e.read(newProject());
    eq('H11 a synopsis with a half typed on: no conflict', [p.blocks[0].synopsis, (p.mergeConflicts ?? []).length], ['S\ufffdab', 0]);
    const own = { ...newProject(), blocks: [{ ...B('a', `x${HI}`), synopsis: LO }] };
    const x = new SyncEngine();
    x.seed(own);
    x.read(newProject());
    eq('H12a a shared copy with a half replaced: nothing left to send', [x.differsFromRead(own), x.differsFromRead({ ...own, blocks: [B('a', 'x')] })], [false, true]);
    eq('H12 the owner’s file and its shared copy: the same print', [workPrint(own) === workPrint({ ...own, blocks: [{ ...B('a', 'x\ufffd'), synopsis: '\ufffd' }] }), workPrint(own) === workPrint({ ...own, blocks: [B('a', 'x')] })], [true, false]);
  }
  eq('H13 a system dialog', dialogText(`a${HI}b 😀`), 'a\ufffdb 😀');
  eq('H6 a mail and a title with a half', [mailtoOf({ to: '', subject: HI, body: 'a' }), cleanShortText(`Film ${HI}!`, 100)], ['mailto:?subject=%EF%BF%BD&body=a', 'Film \ufffd!']);
  eq('H7 whole emoji are left alone', wellFormed(PICS.join('')), PICS.join(''));
}

// ---- limits
{
  eq('L1 cut before an emoji that would not fit whole', [clipText('ab😀', 3), clipText('ab😀', 4), clipText('ab😀c', 4), clipText('abc', 3), clipText('😀', 1)], ['ab', 'ab😀', 'ab😀', 'abc', '']);
  const long = (n: number) => 'x'.repeat(n - 1) + '😀konec';
  const p = normalizeProject({
    ...newProject(),
    blocks: [B('a', 'Petr.')],
    alts: [{ id: 'al', b: 'a', type: 'action', text: long(50_000), at: 1, o: 0 }],
    translations: [{ id: 'x', b: 'a', l: 'en', text: long(50_000) }],
    research: { style: 'iso690', notes: [{ id: 'n', title: 'N', text: long(50_000), links: [], created: '', updated: '' }], refs: [], cites: [] },
  } as unknown as Project);
  eq('L2 kept texts end with a whole character', [p.alts?.[0].text.length, p.translations?.[0].text.length, p.research?.notes[0].text.length], [49_999, 49_999, 49_999]);
  eq('L3 an alternate edited', [updateAltText(p, 'al', long(50_000) + 'y'), updateAltText(p, 'al', 'z' + long(49_999)), p.alts?.[0].text.length], [false, true, 49_999]);
  eq('L4 a footnote', cleanFootNote({ id: 'n', text: long(1000) })?.text.length, 999);
  eq('L5 a piece around a found word', excerpt('😀ab😀', 2, 3, 1), ['…', 'a', 'b…']);
  eq('L6 … whose end would fall into an emoji', excerpt('ab😀', 0, 1, 2), ['', 'a', 'b…']);
  {
    const max = 16_384;
    const text = 'x'.repeat(max - 1) + '😀'.repeat(max);
    const q = newProject();
    keepDeletedEdit(q, { col: 'sdays', item: 'gone', field: 'notes' }, { id: 'gone', notes: '' }, text);
    const parts = [...(q.mergeConflicts ?? [])].sort((x, y) => (String(x.kept) < String(y.kept) ? -1 : 1)).map((c) => String(c.other));
    eq('L7 a long text of a deleted item in parts: all of it, whole characters', [parts.join('') === text, parts.length, parts.some((x) => BAD.test(x) || x.length > max)], [true, 3, false]);
  }
  const quote = readQuote(readItem({ key: 'NOTE2345', version: 7, data: { itemType: 'note', note: long(50_000) } })!);
  eq('L8 a note from Zotero', [quote?.text.length, BAD.test(quote?.text ?? '')], [49_999, false]);
  eq('L9 read aloud in pieces', [chunks('x' + '😀'.repeat(20), 10).join(''), chunks('x' + '😀'.repeat(20), 10).some((c) => BAD.test(c) || c.length > 10)], ['x' + '😀'.repeat(20), false]);
  eq('L10 initials', ['😀 Petr', 'Jan Novák', ' jan ', 'a b c', ''].map(initialsOf), ['😀P', 'JN', 'J', 'AB', '']);
  eq('L11 a crash message cut', BAD.test(describe('x'.repeat(3) + '😀'.repeat(5000)).message + describe('x'.repeat(4) + '😀'.repeat(5000)).message), false);
  {
    const q = { ...newProject(), blocks: [B('a', long(500))] };
    applyImported(q, { revisions: null, scriptNotes: [{ blockId: 'a', text: 'n' }] }, { revisions: false, notes: true }, 'A');
    eq('L13 an imported note on a long paragraph', [q.notes[0].end, BAD.test(q.notes[0].quote)], [499, false]);
  }
  {
    // A note on a part of its paragraph (FDX, #601): the ends never inside an emoji; the part's own limit.
    const part = (text: string, start: number, end: number) => {
      const q = { ...newProject(), blocks: [B('a', text)] };
      applyImported(q, { revisions: null, scriptNotes: [{ blockId: 'a', text: 'n', start, end }] }, { revisions: false, notes: true }, 'A');
      return [q.notes[0].start, q.notes[0].end, q.notes[0].quote.length > 9 ? BAD.test(q.notes[0].quote) : q.notes[0].quote];
    };
    eq('L14 an imported note on a part', [part('a😀b', 2, 4), part('a😀b', 0, 2), part('a😀b', 1, 3), part('Petr sedí.', 5, 9), part(long(3000), 0, 3003)], [[1, 4, '😀b'], [0, 3, 'a😀'], [1, 3, '😀'], [5, 9, 'sedí'], [0, 2999, false]]);
    const x = parseFdx(`<?xml version="1.0"?><FinalDraft DocumentType="Script" Version="5"><Content><Paragraph Type="Action"><ScriptNote ID="1"><Paragraph><Text>${long(10_000)}</Text></Paragraph></ScriptNote><Text>Petr.</Text></Paragraph></Content></FinalDraft>`);
    eq('L15 a long note of Final Draft', [x.scriptNotes?.[0].text.length, BAD.test(x.scriptNotes?.[0].text ?? '')], [9_999, false]);
  }
  // The caret of a field after a collaborator's edit.
  eq('L12 the caret never inside an emoji', [movedCaret('abc', '😀', 1), movedCaret('😀 ahoj', '😁 ahoj', 2), movedCaret('ab', 'aXb', 2), movedCaret('abcd', 'aXYd', 2)], [0, 2, 3, 2]);
}

// ---- pieces for drawing, export and printing
{
  const n = { id: 'n', text: 'x' };
  const runs = (spans: Span[]) => wholeRuns('a😀b', spans).map((r) => `${r.t}${r.f.bold ? '*' : ''}${r.f.fn ? '¹' : ''}`);
  eq('P1 a footnote on an emoji (either half): the whole emoji has it', [runs([{ s: 2, e: 3, k: 'footnote', n }]), runs([{ s: 1, e: 2, k: 'footnote', n }])], [['a', '😀¹', 'b'], ['a', '😀¹', 'b']]);
  eq('P2 a style to the middle of an emoji goes by its first half', [runs([{ s: 0, e: 2, k: 'bold' }]), runs([{ s: 2, e: 4, k: 'bold' }]), runs([{ s: 2, e: 3, k: 'bold' }])], [['a😀*', 'b'], ['a😀', 'b*'], ['a😀b']]);
  eq('P3 back from the pieces: the footnote after the emoji', fromRuns(wholeRuns('a😀b', [{ s: 2, e: 3, k: 'footnote', n }])), [{ s: 2, e: 3, k: 'footnote', n }]);
  const p = { ...newProject(), blocks: [B('a', 'a😀b')], textMarks: [{ blockId: 'a', start: 2, end: 3, kind: 'footnote' as const, note: n }, { blockId: 'a', start: 0, end: 2, kind: 'bold' as const }] };
  eq('P4 Final Draft keeps the emoji', parseFdx(fdx(p)).blocks.map((x) => x.text), ['a😀b']);
  for (const lead of ['', 'x']) {
    const t = lead + '😀'.repeat(300);
    const at = findSplit(t, 0, 61, 3, true)?.at ?? 0;
    eq(`P5 a page break in a long row of emoji (${lead || 'none'} before)`, [at > 0, inPair(t, at)], [true, false]);
  }
  eq('P6 slices of formatting stay as they were', sliceSpans([{ s: 0, e: 4, k: 'bold' }], 1, 3), [{ s: 0, e: 2, k: 'bold' }]);
}

// ---- Fountain and the revised parts of Final Draft
{
  const f = (s: number, e: number) => writeEmphasis('a😀b', [{ s, e, k: 'bold' }]);
  eq('F1 bold to / from the middle of an emoji in Fountain', [f(0, 2), f(2, 4), f(2, 3)], ['**a😀**b', 'a😀**b**', 'a😀b']);
  eq('F2 … and it reads back', parseEmphasis(f(0, 2)), { text: 'a😀b', spans: [{ s: 0, e: 3, k: 'bold' }] });
  const rev = (type: Block['type'], text: string, m: [number, number, string][]) => {
    const x = toFdx(newProject().meta, [{ id: 'a', type, text }], undefined, undefined, { active: true, current: 'r1', list: [{ id: 'r1', name: 'R', color: '#0000ff', date: '2026-01-01' }], marks: { a: { m } } } as unknown as Project['revisions']);
    return [parseFdx(x).blocks.map((b) => b.text).join('|'), [...x.matchAll(/RevisionID="\d+">([^<]*)</g)].map((r) => r[1])];
  };
  eq('F3 a revision of the second half: the whole emoji is revised', rev('action', 'a😁b', [[2, 3, 'r1']]), ['a😁b', ['😁']]);
  eq('F4 … of the first half', rev('action', 'a😁b', [[1, 2, 'r1']]), ['a😁b', ['😁']]);
  eq('F5 a cue longer in capitals', rev('character', 'Strauß 😀', [[7, 9, 'r1']]), ['STRAUSS 😀', [' 😀']]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
