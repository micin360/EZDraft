// Formatting (#353) and footnotes (#359) carried with copies of text (#457): stash items and alternates keep
// them (validated), take them out of the script and put them back; a copy whose footnote id the script has gets
// a new one (the same on every device); a copy differing in them is another copy (the shared document keeps
// both, D-173 #446); two footnotes with one id in a file: the second renamed, never dropped. A merge with a
// conflict in a paragraph and Znovu next to a collaborator's edit never lose a footnote (#458): on its character
// where its words are, else at the end of the stretch in conflict / of the element; one removed on purpose or
// whose text was deleted stays gone.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { findMarkers } from '../src/conflicts';
import { rebaseMarks } from '../src/undorebase';
import { altsFor, applyAltStep, altEntries, cycleAlt, diffAlts, keepEdit, restoreOrphan, saveAsAlt, updateAltText } from '../src/alts';
import { cutRange, insertAt, itemBlocks, itemParas, knownVersions, marksOf, omitScene, returnItem, saveItemDoc, takeSelection, typedIntoStashed, unomitScene, versionKey, withMarks, type MBlock, type ScriptResult } from '../src/stash';
import { cleanSpans, cleanTextMarks, flatMarks, groupMarks, keepNotes, noteIds, renewNotes, shiftMany, type Span } from '../src/textmarks';
import { cleanAlt, cleanStashItem, cleanStashPara, newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 800)}\n     exp ${JSON.stringify(b)?.slice(0, 800)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fn = (s: number, id: string, text: string): Span => ({ s, e: s + 1, k: 'footnote', n: { id, text } });
const bold = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const ok = (r: ScriptResult): { script: MBlock[]; focus: { id: string; offset: number } } => {
  if ('error' in r) throw new Error(r.error);
  return r;
};
let n = 0;
const nid = () => `x${++n}`;
/** The footnotes of a list of spans: `id@char:text`. */
const notesOf = (spans: readonly Span[] | undefined) => (spans ?? []).filter((m) => m.k === 'footnote').map((m) => `${m.n!.id}@${m.s}:${m.n!.text}`);
const proj = (blocks: Block[], marks?: Record<string, Span[]>): Project => {
  const p: Project = { ...newProject(), blocks };
  const tm = marks ? flatMarks(new Map(Object.entries(marks)), blocks) : [];
  if (tm.length) p.textMarks = tm;
  return p;
};

// ---- validation of spans kept with a copy
{
  eq('S1 valid spans kept, tidy', cleanSpans([fn(3, 'n', 'a'), bold(0, 4), { s: 1, e: 2, k: 'highlight', c: 'yellow' }], 10), [bold(0, 4), { s: 1, e: 2, k: 'highlight', c: 'yellow' }, fn(3, 'n', 'a')]);
  eq('S2 invalid ones dropped: unknown kind, colour, footnote, outside the text, not a list', [
    cleanSpans([{ s: 0, e: 2, k: 'huge' }, { s: 0, e: 2, k: 'highlight', c: 'red' }, { s: 1, e: 2, k: 'footnote', n: { id: 'a b', text: 'x' } }, { s: 20, e: 22, k: 'bold' }, null, 'x'], 10),
    cleanSpans('x', 10),
    cleanSpans([bold(0, 2)], 0),
  ], [[], [], []]);
  const para = cleanStashPara({ id: 'p', s: 'i', type: 'action', text: 'Petr sedí.', o: 0, fm: [bold(0, 4), fn(3, 'n', 'Pozn.'), { s: 40, e: 41, k: 'bold' }] });
  eq('S3 a stashed paragraph keeps its formatting and footnotes (validated)', para?.fm, [bold(0, 4), fn(3, 'n', 'Pozn.')]);
  eq('S4 … none: no field', 'fm' in (cleanStashPara({ id: 'p', s: 'i', type: 'action', text: 'a', o: 0, fm: [] }) ?? {}), false);
  eq('S5 an omitted heading keeps its formatting', cleanStashItem({ id: 'i', title: '', at: 0, o: 0, omit: 'h', heading: 'INT. BYT', hfm: [bold(0, 3), bold(30, 31)] })?.hfm, [bold(0, 3)]);
  eq('S6 an alternate keeps its formatting and footnotes', cleanAlt({ id: 'a', b: 'b', type: 'action', text: 'Petr sedí.', at: 0, o: 0, fm: [fn(9, 'n', 'x')] })?.fm, [fn(9, 'n', 'x')]);
  const p = normalizeProject(clone({ ...newProject(), stash: { items: [{ id: 'i', title: '', at: 0, o: 0 }], paras: [{ id: 'p', s: 'i', type: 'action', text: 'Petr sedí.', o: 0, fm: [fn(3, 'n', 'Pozn.')] }] }, alts: [{ id: 'a', b: 'b', type: 'action', text: 'Jana.', at: 0, o: 0, fm: [bold(0, 4)] }] }));
  eq('S7 kept across a save and a restart (normalizeProject)', [p.stash?.paras[0].fm, p.alts?.[0].fm], [[fn(3, 'n', 'Pozn.')], [bold(0, 4)]]);
}

// ---- one id = one footnote in a file: the second renamed, never dropped
{
  const blocks = [B('a', 'Petr sedí.'), B('b', 'Petr sedí.')];
  const raw = [
    { blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id: 'n1', text: 'Jedna' } },
    { blockId: 'b', start: 3, end: 4, kind: 'footnote', note: { id: 'n1', text: 'Kopie' } },
  ];
  const once = cleanTextMarks(raw, blocks) ?? [];
  const ids = once.map((m) => m.note?.id ?? '');
  eq('U1 both kept, the second with an id of its own', [once.length, ids[0], ids[1] !== 'n1', /^n1-[a-z0-9]+$/.test(ids[1]), once.map((m) => m.note?.text)], [2, 'n1', true, true, ['Jedna', 'Kopie']]);
  eq('U2 the same id on every device (from where it is), the same again when read again', [cleanTextMarks(clone(raw), blocks)?.[1].note?.id, cleanTextMarks(once, blocks)?.[1].note?.id], [ids[1], ids[1]]);
  const used = new Set(['n1']);
  const r1 = renewNotes([fn(3, 'n1', 't'), fn(5, 'n2', 'u')], used, 'blk');
  const r2 = renewNotes([fn(3, 'n1', 't')], new Set(['n1']), 'blk');
  eq('U3 renewNotes: only an id in use renewed, from where it goes (the same twice); all now in use', [notesOf(r1)[1], r1[0].n!.id !== 'n1', r1[0].n!.id === r2[0].n!.id, [...used].length], ['n2@5:u', true, true, 3]);
}

// ---- the stash: a selection taken out with its formatting and footnotes, and back
{
  // 'Petr vaří kávu.' – Petr bold, a footnote on the „u“ of „kávu“ (13).
  const script: Block[] = [B('s1', 'INT. KUCHYNĚ - DEN', 'scene'), B('a1', 'Petr vaří kávu.'), B('a2', 'Konec.')];
  const by = new Map<string, Span[]>([['a1', [bold(0, 4), fn(13, 'f1', 'Turecká.')]]]);
  const p = newProject(script.map((b) => ({ ...b })));
  const r = ok(takeSelection(p, withMarks(script, by), { id: 'a1', offset: 5 }, { id: 'a1', offset: 14 }, '', 1, nid));
  const item = p.stash!.items[0].id;
  const rest = r.script.find((b) => b.id === 'a1')!;
  eq('T1 the part taken keeps its footnote (moved to its text)', [itemBlocks(p, item).map((b) => b.text), notesOf(itemParas(p, item)[0].fm)], [['vaří kávu'], ['f1@8:Turecká.']]);
  eq('T2 the rest keeps its own formatting', [rest.text, rest.fm], ['Petr .', [bold(0, 4)]]);
  const back = ok(returnItem(p, r.script, item, { id: 'a2', offset: 0 }, nid));
  const ret = back.script.find((b) => b.text === 'vaří kávu')!;
  eq('T3 back in the script with its footnote, its id kept (not in the script)', notesOf(ret.fm), ['f1@8:Turecká.']);
  eq('T4 the editor takes exactly these marks', groupMarks(marksOf(back.script)).get(ret.id), ret.fm);

  // A whole paragraph stashed; meanwhile its footnote's id is in the script (a copy): renewed when it comes back.
  const q = newProject(script.map((b) => ({ ...b })));
  const all = ok(takeSelection(q, withMarks(script, by), { id: 'a1', offset: 0 }, { id: 'a1', offset: 0 }, '', 1, nid));
  const it2 = q.stash!.items[0].id;
  eq('T5 a whole paragraph keeps its id and all its marks', [itemParas(q, it2)[0].id, itemParas(q, it2)[0].fm], ['a1', [bold(0, 4), fn(13, 'f1', 'Turecká.')]]);
  const withCopy = [...all.script, { ...B('cp', 'Kopie kávu.'), fm: [fn(9, 'f1', 'Turecká.')] }];
  const q2 = clone(q);
  const b1 = ok(returnItem(q, withCopy, it2, { id: 'a2', offset: 0 }, nid)).script.find((b) => b.id === 'a1')!;
  const b2 = ok(returnItem(q2, clone(withCopy), it2, { id: 'a2', offset: 0 }, nid)).script.find((b) => b.id === 'a1')!;
  const id1 = b1.fm?.find((m) => m.k === 'footnote')?.n?.id;
  eq('T6 a footnote id in the script meanwhile: a new one, the same on two devices; the formatting as it was', [id1 !== 'f1' && !!id1, id1 === b2.fm?.find((m) => m.k === 'footnote')?.n?.id, b1.fm?.filter((m) => m.k === 'bold')], [true, true, [bold(0, 4)]]);

  // Put back into the middle of a formatted paragraph: each part keeps its own formatting.
  const into = insertAt([{ ...B('x', 'Ahoj světe.'), fm: [bold(0, 4), bold(5, 10)] }], { id: 'x', offset: 5 }, [{ ...B('y', 'Vloženo.'), fm: [fn(6, 'f9', 'p')] }], nid);
  const multi = cutRange([{ ...B('p', 'Jedna dvě.'), fm: [bold(0, 5)] }, { ...B('q', 'Tři čtyři.'), fm: [bold(0, 3), bold(4, 9)] }], { id: 'p', offset: 6 }, { id: 'q', offset: 4 }, nid);
  eq('T13 a cut across paragraphs: each part and each rest with its own formatting', [multi?.taken.map((b) => [b.text, b.fm ?? []]), multi?.script.map((b) => [b.text, b.fm ?? []])], [[['dvě.', []], ['Tři ', [bold(0, 3)]]], [['Jedna ', [bold(0, 5)]], ['čtyři.', [bold(0, 5)]]]]);
  const lead = insertAt([{ ...B('x', 'Ahoj   světe.'), fm: [bold(7, 12)] }], { id: 'x', offset: 5 }, [B('y', 'Mezi.')], nid);
  eq('T14 split before spaces: the tail without them, its formatting moved', lead.script.map((b) => [b.text, b.fm ?? []]), [['Ahoj ', []], ['Mezi.', []], ['světe.', [bold(0, 5)]]]);
  eq('T7 split: the head, the inserted one and the tail each with theirs', into.script.map((b) => [b.text, b.fm ?? []]), [['Ahoj ', [bold(0, 4)]], ['Vloženo.', [fn(6, 'f9', 'p')]], ['světe.', [bold(0, 5)]]]);

  // An item's document: a change of the formatting only is a change.
  const d = newProject(script.map((b) => ({ ...b })));
  ok(takeSelection(d, withMarks(script, by), { id: 'a1', offset: 5 }, { id: 'a1', offset: 14 }, '', 1, nid));
  const di = d.stash!.items[0].id;
  const base = itemBlocks(d, di);
  const mine = base.map((b) => ({ ...b, fm: [...(b.fm ?? []), bold(0, 4)] }));
  eq('T8 the item document saved: formatting changed only', [saveItemDoc(d, di, base, mine), itemParas(d, di)[0].fm?.some((m) => m.k === 'bold')], [true, true]);
  eq('T9 … unchanged: nothing written', saveItemDoc(d, di, itemBlocks(d, di), itemBlocks(d, di)), false);

  // A collaborator stashed a paragraph while only its formatting was changed here (Z6): that is typing too.
  const was = newProject(script.map((b) => ({ ...b })));
  const next = newProject(script.filter((b) => b.id !== 'a1').map((b) => ({ ...b })));
  next.stash = { items: [{ id: 'i', title: '', at: 0, o: 0 }], paras: [{ id: 'a1', s: 'i', type: 'action', text: 'Petr vaří kávu.', o: 0, fm: [bold(0, 4)] }] };
  const mineFm = withMarks(script, new Map([['a1', [bold(0, 4), fn(13, 'f1', 'Turecká.')]]]));
  eq('T10 typed into a stashed paragraph: a footnote added only counts', typedIntoStashed(mineFm, was, next).map((b) => notesOf(b.fm)), [['f1@13:Turecká.']]);
  eq('T11 … the same text and formatting: nothing', typedIntoStashed(withMarks(script, new Map([['a1', [bold(0, 4)]]])), was, next).length, 0);
  eq('T12 known versions: the text with its formatting', [knownVersions(next).has(versionKey('Petr vaří kávu.', [bold(0, 4)])), knownVersions(next).has(versionKey('Petr vaří kávu.', []))], [true, false]);
}

// ---- an omitted scene keeps its heading's formatting
{
  const script: Block[] = [B('s1', 'INT. BYT - DEN', 'scene'), B('a1', 'Tma.'), B('s2', 'EXT. LES - NOC', 'scene'), B('a2', 'Vítr.')];
  const by = new Map<string, Span[]>([['s1', [bold(0, 4), fn(13, 'h1', 'Pozn.')]], ['a1', [fn(2, 'a1n', 'Tma.')]]]);
  const p = newProject(script.map((b) => ({ ...b })));
  const r = ok(omitScene(p, withMarks(script, by), 's1', 1, nid));
  eq('O1 omitted: the heading reads OMITTED without marks, its marks wait in the item', [r.script[0].fm, p.stash!.items[0].hfm, notesOf(itemParas(p, p.stash!.items[0].id)[0].fm)], [undefined, [bold(0, 4), fn(13, 'h1', 'Pozn.')], ['a1n@2:Tma.']]);
  const back = ok(unomitScene(p, r.script, 's1', nid));
  eq('O2 restored: the heading and the content with their marks', [back.script[0].text, back.script[0].fm, notesOf(back.script[1].fm)], ['INT. BYT - DEN', [bold(0, 4), fn(13, 'h1', 'Pozn.')], ['a1n@2:Tma.']]);
}

// ---- alternates
{
  const p = newProject([B('b1', 'Petr sedí u okna.')]);
  const block = { ...B('b1', 'Petr sedí u okna.'), fm: [bold(0, 4), fn(15, 'f1', 'Okno.')] };
  const s1 = saveAsAlt(p, block, 1, 'a1');
  eq('A1 saved with its formatting and footnote', 'alt' in s1 ? s1.alt.fm : s1, [bold(0, 4), fn(15, 'f1', 'Okno.')]);
  eq('A2 the same version again: refused', 'error' in saveAsAlt(p, block, 2, 'a2'), true);
  const other = saveAsAlt(p, { ...block, fm: [bold(0, 4), fn(15, 'f1', 'Jiná poznámka.')] }, 3, 'a3');
  eq('A3 the same text with another footnote is another version (#446: not the same copy)', 'alt' in other, true);
  const plain = saveAsAlt(p, { ...B('b1', 'Petr sedí u okna.') }, 4, 'a4');
  eq('A4 … the same text without formatting too', 'alt' in plain, true);

  const q = newProject([B('b1', 'Jana čte.')]);
  saveAsAlt(q, { ...B('b1', 'Petr sedí u okna.'), fm: [fn(15, 'f1', 'Okno.')] }, 1, 'a1');
  const v = cycleAlt(q, { ...B('b1', 'Jana čte.'), fm: [bold(0, 4)] }, 1, 2, 'a2');
  eq('A5 taken in: the version with its footnote; the script\'s goes out with its formatting', [v?.text, v?.fm, altsFor(q, 'b1').map((a) => [a.text, a.fm])], ['Petr sedí u okna.', [fn(15, 'f1', 'Okno.')], [['Jana čte.', [bold(0, 4)]]]]);
  const before = altEntries(q);
  updateAltText(q, 'a2', 'Jana teď čte.');
  eq('A6 an alternate\'s text edited: its formatting moves with it', altsFor(q, 'b1')[0].fm, [bold(0, 4)]);
  const u = newProject([B('z', 'Jiný.')]);
  u.alts = [{ id: 'u1', b: 'z', type: 'action', text: 'Jana čte.', at: 0, o: 0, fm: [bold(5, 8)] }];
  updateAltText(u, 'u1', 'Jana dnes čte.');
  eq('A7 text added before its formatting: the formatting moves with its word', u.alts[0].fm, [bold(10, 13)]);
  const kept = keepEdit(q, { b: 'b1', type: 'action', text: 'Petr sedí u okna.', fm: [fn(15, 'f1', 'Okno.')] }, 'Petr dlouho sedí u okna.', 5, 'k1');
  eq('A8 typing into a gone alternate: the new one keeps its footnote, moved', notesOf(kept?.fm), ['f1@22:Okno.']);
  const orphan = newProject([B('z', 'Jiný.')]);
  orphan.alts = [{ id: 'o1', b: 'gone', type: 'action', text: 'Ztracený.', at: 0, o: 0, fm: [fn(8, 'f5', 'x')] }];
  eq('A9 an alternate of a deleted paragraph back: with its footnote', restoreOrphan(orphan, 'o1', new Set(['z']))?.fm, [fn(8, 'f5', 'x')]);
  // Undo next to a collaborator who changed the alternate meanwhile: the step's version comes back beside it –
  // a version differing only in its footnote is not „there already“.
  const step = diffAlts(before, altEntries(q))!;
  q.alts!.find((a) => a.id === 'a2')!.fm = [bold(0, 3)];
  eq('A10 undo kept the collaborator\'s version and added the step\'s', [applyAltStep(q, step, 'undo', () => 'u1'), altsFor(q, 'b1').filter((a) => a.text === 'Jana čte.').map((a) => a.fm)], ['kept', [[bold(0, 4)]]]);
}

// ---- the shared document (#446): copies of one paragraph meet – the same copy only with the same marks
{
  const p = newProject([B('s1', 'INT. AUTO - NOC', 'scene'), B('a3', 'Jedou.')]);
  const run = (ma: Span[], mb: Span[]) => {
    const a = new SyncEngine('inline');
    a.seed(p);
    const b = new SyncEngine('inline');
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const pa = a.read(clone(p));
    const pb = b.read(clone(p));
    const back = (q: Project) => [...q.blocks, B('c', 'Jedou.')].map((x) => ({ ...x }));
    // Both return one stash item (its paragraph keeps its id `c`) before the other's change arrives.
    a.pushBlocks(back(pa), new Map([['c', ma]]));
    b.pushBlocks(back(pb), new Map([['c', mb]]));
    const ua = Y.encodeStateAsUpdate(a.doc);
    const ub = Y.encodeStateAsUpdate(b.doc);
    Y.applyUpdate(a.doc, ub);
    Y.applyUpdate(b.doc, ua);
    const ra = a.read(clone(pa));
    const rb = b.read(clone(pb));
    const va = Y.encodeStateAsUpdate(a.doc);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    Y.applyUpdate(b.doc, va);
    return { a: a.read(ra), b: b.read(rb) };
  };
  const copies = (q: Project) => q.blocks.filter((x) => x.text === 'Jedou.' && x.id !== 'a3');
  const notes = (q: Project) => (q.textMarks ?? []).filter((m) => m.kind === 'footnote').map((m) => m.note?.text).sort();
  {
    const { a, b } = run([fn(5, 'f1', 'Rychle.')], [fn(5, 'f1', 'Rychle.')]);
    eq('D1 the same copy with the same footnote: one paragraph, the footnote once', [copies(a).length, copies(b).length, notes(a), a.mergeConflicts?.length ?? 0], [1, 1, ['Rychle.'], 0]);
  }
  {
    const { a, b } = run([fn(5, 'f1', 'Rychle.')], []);
    eq('D2 a copy differing in a footnote: one paragraph (never twice), the footnote kept on both devices', [copies(a).length, copies(b).length, notes(a), notes(b)], [1, 1, ['Rychle.'], ['Rychle.']]);
  }
  {
    const { a, b } = run([bold(0, 5)], [fn(5, 'f2', 'Pomalu.')]);
    const bolds = (q: Project) => (q.textMarks ?? []).filter((m) => m.kind === 'bold').length;
    eq('D3 different formatting and footnotes: one paragraph with both', [copies(a).length, notes(a), bolds(a), notes(b), bolds(b)], [1, ['Pomalu.'], 1, ['Pomalu.'], 1]);
  }
  {
    const { a } = run([fn(5, 'f1', 'Rychle.')], [fn(5, 'f1', 'Pomalu.')]);
    eq('D4 one footnote id with two texts: one of them, never two footnotes on one character', [copies(a).length, notes(a).length], [1, 1]);
  }

  // A footnote the project renamed (two with one id in the document) removed here: removed in the document too.
  const e = new SyncEngine('inline');
  const p0 = newProject([B('a', 'Petr sedí.'), B('b', 'Jana sedí.')]);
  e.seed(p0);
  const r0 = e.read(clone(p0));
  // (As a document from before the records of footnotes, #596, may have them.)
  ['A', 'B'].forEach((text, i) => (e.blocks.get(i).get('text') as Y.Text).format(3, 1, { fn: { id: 'n1', text } }));
  const r1 = e.read(clone(r0));
  const ofB = (q: Project) => notesOf(groupMarks(q.textMarks).get('b'));
  eq('D5 two footnotes with one id in the document: the second renamed in the project', [ofB(r1).length, ofB(r1)[0]?.startsWith('n1-')], [1, true]);
  e.pushBlocks(r1.blocks.map((x) => ({ ...x })), new Map([['a', [fn(3, 'n1', 'A')]]]));
  const r2 = e.read(clone(r1));
  eq('D6 … removed here: gone from the document (never back on the next read)', [ofB(r2), notesOf(groupMarks(r2.textMarks).get('a'))], [[], ['n1@3:A']]);
}

// ---- merge3: two sides move paragraphs at once (copies in the document), one formats one of them
{
  const blocks = [B('H', 'INT. BYT - DEN', 'scene'), B('A', 'Petr sedí.'), B('B', 'Jana čte.'), B('C', 'Konec.')];
  const pick = (order: string[]) => order.map((id) => ({ ...blocks.find((x) => x.id === id)! }));
  const base = proj(pick(['H', 'A', 'B', 'C']));
  const local = proj(pick(['H', 'C', 'A', 'B']), { A: [bold(0, 4), fn(3, 'fa', 'Petr.')] });
  const remote = proj(pick(['H', 'B', 'A', 'C']));
  const m1 = merge3(clone(base), clone(local), clone(remote)).project;
  const m2 = merge3(clone(base), clone(local), clone(remote)).project;
  eq('G1 every paragraph once, its id kept', m1.blocks.map((x) => x.id).sort(), ['A', 'B', 'C', 'H']);
  eq('G2 the formatting and footnote of the moved paragraph kept', groupMarks(m1.textMarks).get('A'), [bold(0, 4), fn(3, 'fa', 'Petr.')]);
  // One side changed the text at both ends, the other bolded a word in the middle: the bold stays on its word.
  const b4 = proj([B('A', 'Petr sedí u okna a čte.')]);
  const l4 = proj([B('A', 'Pavel sedí u okna a píše.')]);
  const r4 = proj([B('A', 'Petr sedí u okna a čte.')], { A: [bold(12, 16)] });
  eq('G4 formatting between two changed places stays on its word (merge)', groupMarks(merge3(b4, l4, r4).project.textMarks).get('A'), [bold(13, 17)]);
  eq('G3 the same result twice (deterministic)', JSON.stringify([m1.blocks, m1.textMarks]) === JSON.stringify([m2.blocks, m2.textMarks]), true);
}

// ---- a merge with a conflict in a paragraph keeps every footnote of the affected text
{
  const T = 'Petr sedí u okna a čte noviny.';
  const at = (t: string, word: string) => t.indexOf(word) + word.length - 1;
  const base = proj([B('a', T), B('b', 'Konec.')]);
  const L = 'Petr sedí u okna a čte knihu.';
  const R = 'Petr sedí u okna a píše dopis.';
  const local = proj([B('a', L), B('b', 'Konec.')], { a: [fn(at(L, 'knihu'), 'mine', 'Moje.'), bold(0, 4)] });
  const remote = proj([B('a', R), B('b', 'Konec.')], { a: [fn(at(R, 'dopis'), 'theirs', 'Tvoje.')] });
  const m = merge3(base, local, remote).project;
  const text = m.blocks.find((x) => x.id === 'a')!.text;
  const spans = groupMarks(m.textMarks).get('a') ?? [];
  const markers = findMarkers(text);
  const inMarker = (i: number) => markers.some((k) => i >= k.start && i < k.end);
  const feet = spans.filter((x) => x.k === 'footnote');
  eq('C1 the merge put a marker into the paragraph (both changed one stretch)', markers.length > 0, true);
  eq('C2 both sides\' footnotes kept, each on a character outside the markers', [feet.map((x) => x.n!.text).sort(), feet.every((x) => !inMarker(x.s) && /\S/.test(text[x.s]))], [['Moje.', 'Tvoje.'], true]);
  eq('C3 the local one on its own word', feet.find((x) => x.n!.id === 'mine')?.s, at(text, 'knihu'));
  eq('C4 the formatting outside the conflict stays', spans.filter((x) => x.k === 'bold'), [bold(0, 4)]);

  // Removed on purpose (its mark only) on one side, the other side changed the paragraph: stays removed.
  const b2 = proj([B('a', T)], { a: [fn(at(T, 'okna'), 'old', 'Stará.')] });
  const l2 = proj([B('a', 'Petr sedí u okna a čte knihu.')]);
  const r2 = proj([B('a', 'Petr sedí u okna a píše dopis.')], { a: [fn(at(T, 'okna'), 'old', 'Stará.')] });
  const m2 = merge3(b2, l2, r2).project;
  eq('C5 a footnote removed on purpose stays removed', notesOf(groupMarks(m2.textMarks).get('a')), []);
  // Its text deleted on one side, the other side unchanged: goes with its text.
  const l3 = proj([B('a', 'Petr sedí a čte noviny.')]);
  const m3 = merge3(b2, l3, clone(b2)).project;
  eq('C6 a footnote whose text was deleted (no conflict) goes with it', [m3.blocks[0].text, notesOf(groupMarks(m3.textMarks).get('a'))], ['Petr sedí a čte noviny.', []]);
}

// ---- keepNotes on its own
{
  const from = [fn(3, 'n', 'x')];
  eq('K1 found again by its words', notesOf(keepNotes([], from, 'Petr sedí.', 'Nyní Petr sedí.', new Set())), ['n@8:x']);
  eq('K2 not found: dropped, unless `last`', [notesOf(keepNotes([], from, 'Petr sedí.', 'Jana stojí.', new Set())), notesOf(keepNotes([], from, 'Petr sedí. ', 'Jana stojí. ', new Set(), { last: true }))], [[], ['n@10:x']]);
  eq('K3 found only inside a marker: before it', notesOf(keepNotes([], from, 'Petr sedí.', 'Jana ⟦druhá verze: Petr⟧', new Set(), { markers: [{ start: 5, end: 23 }] })), ['n@3:x']);
  eq('K5 the word before it changed: found by its own word', notesOf(keepNotes([], [fn(13, 'n', 'x')], 'Jana čte knihu.', 'Jana píše knihu.', new Set())), ['n@14:x']);
  eq('K6 it stood on the first half of an emoji: after the whole of it', notesOf(keepNotes([], [fn(5, 'n', 'x')], 'Ahoj 😀', 'Nyní Ahoj 😀!', new Set())), ['n@11:x']);
  eq('K4 skipped: there elsewhere or removed on purpose', notesOf(keepNotes([], from, 'Petr sedí.', 'Petr sedí.', new Set(['n']))), []);
}

// ---- Znovu next to a collaborator's edit keeps the step's footnote
{
  const T = 'Petr sedí u okna a čte.';
  const theirs = 'Pavel sedí u okna a píše.';
  const at = (t: string, word: string) => t.indexOf(word) + word.length - 1;
  const ms = (t: string, spans: Span[]) => ({ blocks: [B('a', t)], marks: new Map([['a', spans]]) });
  const step = [fn(at(T, 'okna'), 'n', 'Okno.')];
  const r = rebaseMarks(ms(T, []), ms(T, step), ms(theirs, []), [B('a', theirs)]);
  eq('R1 the collaborator changed both ends: the footnote stays on its word', notesOf(r?.get('a')), [`n@${at(theirs, 'okna')}:Okno.`]);
  const gone = 'Pavel sedí a píše.';
  const r2 = rebaseMarks(ms(T, []), ms(T, step), ms(gone, []), [B('a', gone)]);
  eq('R2 its words deleted by the collaborator: kept at the end of the element', notesOf(r2?.get('a')), [`n@${gone.length - 1}:Okno.`]);
  const old = [fn(at(T, 'okna'), 'o', 'Stará.')];
  const r3 = rebaseMarks(ms(T, old), ms(T, [...old, ...[bold(0, 4)]]), ms(gone, []), [B('a', gone)]);
  eq('R3 a footnote the step did not change, deleted with its text by the collaborator: stays gone', notesOf(r3?.get('a')), []);
  eq('R4 formatting between two changed places stays on its words (shiftMany)', shiftMany([bold(5, 9)], T, theirs), [bold(6, 10)]);
  const r6 = rebaseMarks(ms(T, []), ms(T, [bold(5, 9)]), ms(theirs, []), [B('a', theirs)]);
  eq('R6 the step\'s bold between two places the collaborator changed stays on its word', r6?.get('a'), [bold(6, 10)]);
  eq('R5 noteIds', [...noteIds([[fn(0, 'a', 'x')], [fn(1, 'b', 'y'), bold(0, 1)]])], ['a', 'b']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
