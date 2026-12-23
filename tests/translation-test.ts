// Translation mode (#360, D-181): validation, setting / clearing / marking a translation, the changed original,
// the rows of the side-by-side view and the progress, deleting a language, the translated project of the
// exports, Zpět / Znovu (all or nothing with a collaborator's change), nothing lost after a restart, the shared
// document (one item per paragraph and language, an unknown section deletes nothing), file merges and the
// conflict list's label, the keys of the workspace and the export dialog's choice.
import * as Y from 'yjs';
import {
  applyTrStep,
  deleteLang,
  diffTr,
  fingerprint,
  langIds,
  langLabel,
  langsOf,
  markCurrent,
  progress,
  setTranslation,
  stateOf,
  TR_FULL_MSG,
  translatedProject,
  TrHistory,
  trEntries,
  trMap,
  trRows,
} from '../src/translation';
import { startLang, trKey } from '../src/translation';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { placeLabel, resolveConflict } from '../src/conflicts';
import { cleanTranslation, cleanTranslations, newProject, normalizeProject, translationsPartial, TRANSLATION_TEXT_MAX, TRANSLATIONS_MAX, TRANSLATIONS_TEXT_TOTAL, type Block, type Project, type Translation } from '../src/types';
import { otherChanges } from '../src/branchmerge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const blk = (p: Project, id: string) => p.blocks.find((b) => b.id === id)!;
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function project(): Project {
  return newProject([
    B('s1', 'scene', 'INT. KUCHYNĚ - DEN'),
    B('a1', 'action', 'Petr vaří.'),
    B('c1', 'character', 'PETR'),
    B('d1', 'dialogue', 'Dobré ráno.'),
    B('n1', 'note', 'pracovní poznámka'),
    B('e1', 'action', ''),
    B('s2', 'scene', 'EXT. LES - NOC'),
    B('a2', 'action', 'Tma.'),
  ]);
}

// ---- validation (normalizeProject is the only way in)
{
  eq('a valid translation (its id from language and paragraph)', cleanTranslation({ id: 'whatever', b: 'a1', l: 'en', text: 'Petr cooks.', h: 'abc1' }), { id: 'en:a1', b: 'a1', l: 'en', text: 'Petr cooks.', h: 'abc1' });
  eq('regional tags kept', [cleanTranslation({ b: 'a1', l: 'pt-BR', text: 'x' })?.id, cleanTranslation({ b: 'a1', l: 'en-GB', text: 'x' })?.l], ['pt-BR:a1', 'en-GB']);
  eq('no paragraph / a bad language / no text: dropped', [cleanTranslation({ l: 'en', text: 'x' }), cleanTranslation({ b: 'a1', l: 'EN', text: 'x' }), cleanTranslation({ b: 'a1', l: 'en<b>', text: 'x' }), cleanTranslation({ b: 'a1', l: 'en' })], [null, null, null, null]);
  eq('a bad fingerprint dropped, the translation kept', cleanTranslation({ b: 'a1', l: 'en', text: 'x', h: 'NOT A HASH' }), { id: 'en:a1', b: 'a1', l: 'en', text: 'x' });
  eq('an unsafe paragraph id dropped', cleanTranslation({ b: '__proto__', l: 'en', text: 'x' }), null);
  eq('text cut to the limit, invisible characters gone', [cleanTranslation({ b: 'a1', l: 'en', text: 'x'.repeat(TRANSLATION_TEXT_MAX + 5) })?.text.length, cleanTranslation({ b: 'a1', l: 'en', text: 'a\u200bb\nc' })?.text], [TRANSLATION_TEXT_MAX, 'ab\nc']);
  eq('a missing section stays unknown (an older file)', normalizeProject(clone(project())).translations, undefined);
  eq('an empty section is known', normalizeProject({ ...clone(project()), translations: [] }).translations, []);
  eq('the same paragraph and language twice: once', cleanTranslations([{ b: 'a', l: 'en', text: '1' }, { b: 'a', l: 'en', text: '2' }, { b: 'a', l: 'de', text: '3' }])!.map((t) => t.text), ['1', '3']);
  eq('not a list: unknown', cleanTranslations({ a: 1 }), undefined);
}

// ---- setting, clearing, the changed original
{
  const p = project();
  eq('the first translation makes the section known (partial until the shared one is applied)', [setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.'), p.translations!.length, translationsPartial.has(p)], [true, 1, true]);
  eq('the same text again: no change', setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.'), false);
  eq('a language that is no language: refused', setTranslation(p, 'english', blk(p, 'a1'), 'x'), false);
  const t = trMap(p, 'en').get('a1')!;
  eq('the record: id, paragraph, language, text, the original’s fingerprint', t, { id: 'en:a1', b: 'a1', l: 'en', text: 'Petr cooks.', h: fingerprint('Petr vaří.') });
  eq('done', stateOf(blk(p, 'a1'), t), 'done');
  blk(p, 'a1').text = 'Petr vaří polévku.';
  eq('the original changed: stale', stateOf(blk(p, 'a1'), trMap(p, 'en').get('a1')), 'stale');
  eq('an invisible character in the original changes nothing', fingerprint('Petr\u200b vaří.') === fingerprint('Petr vaří.'), true);
  eq('„Hotovo“ marks it current', [markCurrent(p, 'en', blk(p, 'a1')), stateOf(blk(p, 'a1'), trMap(p, 'en').get('a1')), markCurrent(p, 'en', blk(p, 'a1'))], [true, 'done', false]);
  blk(p, 'a1').text = 'Petr vaří guláš.';
  setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks goulash.');
  eq('editing the translation makes it current', stateOf(blk(p, 'a1'), trMap(p, 'en').get('a1')), 'done');
  eq('an empty text removes it', [setTranslation(p, 'en', blk(p, 'a1'), '   '), trMap(p, 'en').has('a1'), setTranslation(p, 'en', blk(p, 'a1'), '')], [true, false, false]);
  eq('no translation: none', stateOf(blk(p, 'a1'), undefined), 'none');
  eq('a record without a fingerprint (written elsewhere): done', stateOf(blk(p, 'a1'), { id: 'en:a1', b: 'a1', l: 'en', text: 'x' }), 'done');
  setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks goulash.');
  blk(p, 'a1').text = 'Petr vaří bramboračku.';
  eq('the same text after the original changed: current again', [setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks goulash.'), stateOf(blk(p, 'a1'), trMap(p, 'en').get('a1'))], [true, 'done']);
  eq('a paragraph id reading would drop: refused, nothing kept', [setTranslation(p, 'en', { id: 'x'.repeat(65), text: 'x' }, 'y'), setTranslation(p, 'en', { id: '', text: 'x' }, 'y'), trMap(p, 'en').size], [false, false, 1]);
}

// ---- the limits: a project that would not save is refused, never cut on reopening
{
  const p = project();
  p.translations = Array.from({ length: TRANSLATIONS_MAX }, (_, i) => ({ id: `en:x${i}`, b: `x${i}`, l: 'en', text: 'a' }));
  eq('past the most records: refused (full), an existing one still edited', [setTranslation(p, 'en', blk(p, 'a1'), 'x'), setTranslation(p, 'en', { id: 'x1', text: '' }, 'b'), p.translations.length], ['full', true, TRANSLATIONS_MAX]);
  const big = 'x'.repeat(TRANSLATION_TEXT_MAX);
  p.translations = Array.from({ length: TRANSLATIONS_TEXT_TOTAL / TRANSLATION_TEXT_MAX }, (_, i) => ({ id: `en:x${i}`, b: `x${i}`, l: 'en', text: big }));
  eq('past the most text: refused (full), a shorter text still saved', [setTranslation(p, 'en', blk(p, 'a1'), 'x'), setTranslation(p, 'en', { id: 'x0', text: '' }, 'short')], ['full', true]);
  eq('the message says why and what to do', TR_FULL_MSG.includes('Smažte'), true);
}

// ---- the rows, the progress, the languages
{
  const p = project();
  setTranslation(p, 'en', blk(p, 's1'), 'INT. KITCHEN - DAY');
  setTranslation(p, 'en', blk(p, 'd1'), 'Good morning.');
  setTranslation(p, 'de', blk(p, 'd1'), 'Guten Morgen.');
  blk(p, 'd1').text = 'Dobré ráno, Jano.';
  eq('rows: the script’s paragraphs with text, without working notes, in order', trRows(p, 'en').map((r) => r.block.id), ['s1', 'a1', 'c1', 'd1', 's2', 'a2']);
  eq('rows: their states', trRows(p, 'en').map((r) => r.state), ['done', 'none', 'none', 'stale', 'none', 'none']);
  eq('filter „K překladu“: missing and stale', trRows(p, 'en', 'todo').map((r) => r.block.id), ['a1', 'c1', 'd1', 's2', 'a2']);
  eq('filter „Změněný originál“', trRows(p, 'en', 'stale').map((r) => r.block.id), ['d1']);
  eq('progress', progress(p, 'en'), { done: 2, stale: 1, total: 6 });
  eq('languages: the most translated first', langsOf(p), ['en', 'de']);
  eq('a language’s Czech name (unknown tag as it is)', [langLabel('de'), langLabel('pt-BR'), langLabel('xx')], ['němčina', 'portugalština (brazilská)', 'xx']);
  // A deleted paragraph's translation stays (Zpět of the deletion brings it back) – it is only not shown.
  p.blocks = p.blocks.filter((b) => b.id !== 's1');
  eq('a deleted paragraph: its translation kept, not a row, not counted', [trMap(p, 'en').has('s1'), trRows(p, 'en').some((r) => r.block.id === 's1'), progress(p, 'en').done], [true, false, 1]);
  eq('deleting a language: all of it, other languages stay', [langIds(p, 'en').sort(), deleteLang(p, 'en'), langsOf(p), deleteLang(p, 'en')], [['en:d1', 'en:s1'], 2, ['de'], 0]);
}

// ---- the translated project (the exports and the print)
{
  const p = project();
  p.textMarks = [
    { blockId: 'a1', start: 0, end: 4, kind: 'bold' },
    { blockId: 'a1', start: 2, end: 5, kind: 'highlight' },
    { blockId: 'a1', start: 3, end: 4, kind: 'footnote', note: { id: 'fn1', text: 'Poznámka.' } },
    { blockId: 'a2', start: 0, end: 3, kind: 'italic' },
  ] as unknown as Project['textMarks'];
  p.revisions.list = [
    { id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-01-01', locked: true },
    { id: 'r2', colorIndex: 2, name: 'Růžová', date: '2026-02-01', locked: false },
  ];
  p.revisions.marks = { a1: { m: [[0, 2, 'r2'], [3, 5, 'r1']] }, a2: { m: [[0, 2, 'r1']] } };
  setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.');
  setTranslation(p, 'en', blk(p, 'c1'), 'PETER');
  setTranslation(p, 'en', blk(p, 'n1'), 'working note');
  setTranslation(p, 'en', blk(p, 'e1'), 'empty');
  const before = clone(p);
  const t = translatedProject(p, 'en');
  eq('translated paragraphs take their text, the others stay in the original', t.blocks.map((b) => b.text), ['INT. KUCHYNĚ - DEN', 'Petr cooks.', 'PETER', 'Dobré ráno.', 'pracovní poznámka', '', 'EXT. LES - NOC', 'Tma.']);
  eq('ids and types kept', t.blocks.map((b) => `${b.id}/${b.type}`), p.blocks.map((b) => `${b.id}/${b.type}`));
  eq('formatting and highlights of a translated paragraph left out, its footnote kept at its end, the rest kept', t.textMarks!.map((m) => `${m.blockId}/${m.kind}/${m.start}-${m.end}`), ['a1/footnote/10-11', 'a2/italic/0-3']);
  eq('revision marks: a translated paragraph whole with its latest revision, the others as they were', t.revisions.marks, { a1: { m: [[0, 11, 'r2']] }, a2: { m: [[0, 2, 'r1']] } });
  const om = project();
  blk(om, 's2').text = 'OMITTED';
  setTranslation(om, 'en', { id: 's2', text: 'EXT. LES - NOC' }, 'EXT. FOREST - NIGHT');
  eq('an omitted scene’s heading: no row, never translated in the export', [trRows(om, 'en').some((r) => r.block.id === 's2'), translatedProject(om, 'en').blocks.find((b) => b.id === 's2')!.text], [false, 'OMITTED']);
  eq('the project itself never changes', JSON.stringify(p), JSON.stringify(before));
  eq('a language without translations: the original', translatedProject(p, 'de').blocks.map((b) => b.text), p.blocks.map((b) => b.text));
}

// ---- Zpět / Znovu: steps of the touched records, typing joins, all or nothing
{
  let now = 1000;
  const h = new TrHistory(() => now);
  const p = project();
  const ed = (id: string, text: string, group?: string) => {
    const ids = [`en:${id}`];
    const before = trEntries(p, ids);
    setTranslation(p, 'en', blk(p, id), text);
    h.record(before, trEntries(p, ids), group);
  };
  ed('a1', 'P', 'a1');
  now += 300;
  ed('a1', 'Pe', 'a1');
  now += 300;
  ed('a1', 'Petr cooks.', 'a1');
  eq('typing into one field: one step', [h.undo(p), trMap(p, 'en').has('a1'), h.undo(p)], ['ok', false, 'none']);
  eq('redo brings it back', [h.redo(p), trMap(p, 'en').get('a1')?.text], ['ok', 'Petr cooks.']);
  now += 5000;
  ed('a1', 'Petr cooks soup.', 'a1');
  eq('after a pause: a step of its own', [h.undo(p), trMap(p, 'en').get('a1')?.text], ['ok', 'Petr cooks.']);
  h.redo(p);
  // A collaborator changes the translation meanwhile: the step is skipped, their text stays.
  const theirs = p.translations!.find((t) => t.id === 'en:a1')!;
  theirs.text = 'Peter is cooking soup.';
  eq('changed meanwhile by a collaborator: skipped, their text stays', [h.undo(p), trMap(p, 'en').get('a1')?.text], ['skipped', 'Peter is cooking soup.']);
  // Deleting a language is one step; Zpět brings every paragraph back.
  const q = project();
  setTranslation(q, 'de', blk(q, 'a1'), 'Petr kocht.');
  setTranslation(q, 'de', blk(q, 'd1'), 'Guten Morgen.');
  const h2 = new TrHistory(() => 0);
  const ids = langIds(q, 'de');
  const before = trEntries(q, ids);
  deleteLang(q, 'de');
  h2.record(before, trEntries(q, ids));
  eq('deleting a language: one step, Zpět brings it all back', [h2.undo(q), trMap(q, 'de').size, h2.redo(q), trMap(q, 'de').size], ['ok', 2, 'ok', 0]);
  // The step itself, applied on a project changed elsewhere (another record): applied.
  const r = project();
  const b0 = trEntries(r);
  setTranslation(r, 'en', blk(r, 'a2'), 'Dark.');
  const step = diffTr(b0, trEntries(r))!;
  setTranslation(r, 'en', blk(r, 'a1'), 'Other.');
  eq('a step touches only its records', [applyTrStep(r, step, 'undo'), trMap(r, 'en').has('a2'), trMap(r, 'en').get('a1')?.text], [true, false, 'Other.']);
  // A collaborator's change in the middle of typing is never joined into one's own step: Zpět takes back only one's own part.
  let t2 = 0;
  const h3 = new TrHistory(() => t2);
  const s = project();
  const type = (text: string) => {
    const before = trEntries(s, ['en:a1']);
    setTranslation(s, 'en', blk(s, 'a1'), text);
    h3.record(before, trEntries(s, ['en:a1']), 'a1');
  };
  type('Petr');
  s.translations!.find((x) => x.id === 'en:a1')!.text = 'Petr (theirs)';
  t2 += 100;
  type('Petr (theirs) cooks.');
  eq('a collaborator’s change while typing: never joined, Zpět leaves their part', [h3.undo(s), trMap(s, 'en').get('a1')?.text], ['ok', 'Petr (theirs)']);
  h3.seal();
  type('X');
  t2 += 100;
  const before3 = trEntries(s, ['en:d1']);
  setTranslation(s, 'en', blk(s, 'd1'), 'Hi.');
  h3.record(before3, trEntries(s, ['en:d1']), 'd1');
  eq('another field: a step of its own', [h3.undo(s), trMap(s, 'en').has('d1'), trMap(s, 'en').get('a1')?.text], ['ok', false, 'X']);
}

// ---- nothing lost after a restart (saved and read)
{
  const p = project();
  setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.\nSlowly.');
  setTranslation(p, 'he', blk(p, 'd1'), 'בוקר טוב.');
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('saved and read: the same translations', back.translations, p.translations);
}

// ---- the shared document: one item per paragraph and language; an unknown section deletes nothing
{
  const p = project();
  setTranslation(p, 'en', blk(p, 'a1'), 'Petr cooks.');
  setTranslation(p, 'de', blk(p, 'a1'), 'Petr kocht.');
  const a = new SyncEngine('inline');
  a.seed(p);
  eq('entries: one per paragraph and language', [...projectEntries(p).keys()].filter((k) => k.startsWith('tr/')).sort(), ['tr/de:a1', 'tr/en:a1']);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('read back', got.translations!.slice().sort(byId), p.translations!.slice().sort(byId));
  const odd = new SyncEngine('inline');
  Y.applyUpdate(odd.doc, Y.encodeStateAsUpdate(a.doc));
  {
    const m = odd.doc.getMap('tr');
    const v = m.get('en:a1');
    const wrong = typeof v === 'string' ? JSON.stringify({ ...JSON.parse(v), text: 'WRONG' }) : { ...(v as object), text: 'WRONG' };
    m.set('aa:a1', wrong); // sorts before its own key
  }
  eq('an item under another key than its own (language:paragraph): not read, never two of one paragraph', odd.read(project()).translations!.map((x) => `${x.id}=${x.text}`), ['de:a1=Petr kocht.', 'en:a1=Petr cooks.']);
  const q = clone(got);
  const writes: string[] = [];
  b.doc.getMap('tr').observe((ev) => writes.push(...ev.keysChanged));
  setTranslation(q, 'en', blk(q, 'd1'), 'Good morning.');
  b.pushData(q);
  eq('a new translation writes its item only', writes, ['en:d1']);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…and arrives', trMap(a.read(p), 'en').get('d1')?.text, 'Good morning.');
  const old = a.read(p);
  delete old.translations;
  a.pushData(old);
  eq('an unknown section deletes nothing', a.doc.getMap('tr').size, 3);
  const part = clone(old);
  setTranslation(part, 'fr', blk(part, 'a2'), 'Noir.'); // first translation before the shared ones were shown
  a.pushData(part);
  eq('a partial section adds, never deletes', a.doc.getMap('tr').size, 4);
  const del = a.read(p);
  deleteLang(del, 'de');
  a.pushData(del);
  eq('deleting a language deletes its items', [...a.doc.getMap('tr').keys()].sort(), ['en:a1', 'en:d1', 'fr:a2']);
  const none = project();
  eq('a project that never had translations stays without the section', new SyncEngine('inline').read(none).translations, undefined);
}

// ---- live: two people translate different paragraphs at once – both kept
{
  const p = project();
  setTranslation(p, 'en', blk(p, 's1'), 'INT. KITCHEN - DAY');
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = a.read(project());
  const pb = b.read(project());
  setTranslation(pa, 'en', blk(pa, 'a1'), 'Petr cooks.');
  setTranslation(pb, 'en', blk(pb, 'd1'), 'Good morning.');
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(project());
  const rb = b.read(project());
  eq('both see the same translations', JSON.stringify(ra.translations!.slice().sort(byId)), JSON.stringify(rb.translations!.slice().sort(byId)));
  eq('…all three', ra.translations!.map((t) => t.b).sort(), ['a1', 'd1', 's1']);
}

// ---- file merges: by fields; a text edited on both sides = a conflict in the list
{
  const base = project();
  setTranslation(base, 'en', blk(base, 'a1'), 'Petr cooks.');
  const local = clone(base);
  const remote = clone(base);
  setTranslation(local, 'en', blk(local, 'c1'), 'PETER');
  setTranslation(remote, 'de', blk(remote, 'c1'), 'PETER');
  const m = merge3(base, local, remote).project;
  eq('translations added on both sides: both kept', m.translations!.map((t) => t.id).sort(), ['de:c1', 'en:a1', 'en:c1']);
  // The same paragraph translated on two devices offline: one record (same id), both texts kept.
  const l2 = clone(base);
  const r2 = clone(base);
  setTranslation(l2, 'en', blk(l2, 'd1'), 'Good morning.');
  setTranslation(r2, 'en', blk(r2, 'd1'), 'Morning.');
  const m2 = merge3(base, l2, r2);
  const t2 = m2.project.translations!.filter((t) => t.id === 'en:d1');
  eq('the same paragraph translated on both sides: one record, nothing lost', [t2.length, t2[0].text.includes('Good morning') && t2[0].text.includes('Morning.')], [1, true]);
  const l3 = clone(base);
  const r3 = clone(base);
  l3.translations![0].text = 'Petr cooks. Mine.';
  r3.translations![0].text = 'Petr cooks. Theirs.';
  const m3 = merge3(base, l3, r3);
  const found = m3.report.found.find((c) => c.place?.col === 'tr');
  eq('a translation edited on both sides: both kept, in the conflict list', [m3.project.translations![0].text.includes('Mine') && m3.project.translations![0].text.includes('Theirs'), !!found], [true, true]);
  eq('…its place in words', found ? placeLabel(m3.project, found) : '', 'Překlad odstavce · text');
  const tc = m3.project.mergeConflicts!.find((c) => c.place?.col === 'tr')!;
  eq('…„Ponechat“ resolves it', resolveConflict(m3.project, tc.id, 'kept').ok, true);
  const l4 = clone(base);
  const r4 = clone(base);
  deleteLang(l4, 'en');
  r4.translations![0].text = 'Petr is cooking.';
  eq('deleted here, edited there: the edit kept', merge3(base, l4, r4).project.translations!.map((t) => t.text), ['Petr is cooking.']);
  const noBase = project();
  eq('neither side knows translations: stays unknown', merge3(noBase, clone(noBase), clone(noBase)).project.translations, undefined);
  const known = clone(noBase);
  known.translations = [{ id: 'en:a1', b: 'a1', l: 'en', text: 'x' } as Translation];
  eq('one side unknown (an older file): the other side’s translations kept', merge3(noBase, clone(noBase), known).project.translations!.map((t) => t.id), ['en:a1']);
  eq('a branch’s merge names the translations among the other parts', otherChanges(noBase, known).includes('Překlady'), true);
}

// ---- keys of the workspace and the language it starts in
{
  const k = (key: string, m: { ctrl?: boolean; shift?: boolean; alt?: boolean; code?: string } = {}) => trKey({ key, code: m.code ?? '', ctrlKey: !!m.ctrl, metaKey: false, altKey: !!m.alt, shiftKey: !!m.shift });
  eq('keys: Ctrl+Enter next, Ctrl+Shift+Enter done, Alt+Enter the Editor, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y', [k('Enter', { ctrl: true }), k('Enter', { ctrl: true, shift: true }), k('Enter', { alt: true }), k('z', { ctrl: true, code: 'KeyZ' }), k('Z', { ctrl: true, shift: true, code: 'KeyZ' }), k('y', { ctrl: true, code: 'KeyY' })], ['next', 'done', 'editor', 'undo', 'redo', 'redo']);
  eq('keys: Czech QWERTZ – the key labelled Z (KeyY) undoes (D-134)', k('z', { ctrl: true, code: 'KeyY' }), 'undo');
  eq('keys: plain Enter, AltGr (Ctrl+Alt), composing – not ours', [k('Enter'), k('z', { ctrl: true, alt: true, code: 'KeyZ' }), trKey({ key: 'Enter', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: true })], [null, null, null]);
  const p = project();
  eq('start language: the remembered one, never the script’s own', [startLang(p, 'cs', 'de'), startLang(p, 'cs', 'cs'), startLang(p, 'cs', 'nonsense')], ['de', 'en', 'en']);
  setTranslation(p, 'fr', blk(p, 'a1'), 'Pierre cuisine.');
  eq('start language: else one the project has, else English (Czech for an English script)', [startLang(p, 'cs', null), startLang(project(), 'en', null), startLang(project(), 'cs', null)], ['fr', 'cs', 'en']);
}

// #506: the translation field checks spelling only in the device check's one language (its check never follows
// `lang`, and the other languages the WebView lists – Chromium adds en-US, en – have no dictionary): a German or
// an English translation on a Czech device has no check at all – never the Czech one; said why, in the help too.
{
  const { trSpellcheck, trSpellOff } = await import('../src/translation');
  const { deviceSpellLang, systemSpellcheck } = await import('../src/spell/system');
  const { readProjectFile } = await import('./css-util');
  eq('#506 the device check is the first language the WebView reports, never the rest of the list', [deviceSpellLang({ language: 'cs-CZ', languages: ['cs-CZ', 'cs', 'en-US', 'en'] }), deviceSpellLang({ languages: ['de-AT', 'en'] }), deviceSpellLang({}), deviceSpellLang(undefined)], ['cs', 'de', '', '']);
  const cz = deviceSpellLang({ language: 'cs', languages: ['cs', 'en-US', 'en'] });
  eq('#506 Czech device (en-US, en listed too): German and English off, Czech on', [trSpellcheck('de', cz), trSpellcheck('en', cz), trSpellcheck('en-GB', cz), trSpellcheck('cs', cz)], [false, false, false, true]);
  eq('#506 English device: English on (en-GB ~ en-US), Czech off', [trSpellcheck('en-GB', 'en-US'), trSpellcheck('en', 'en'), trSpellcheck('cs', 'en-US')], [true, true, false]);
  eq('#506 nothing known: off', [trSpellcheck('cs', ''), trSpellcheck('', 'cs'), systemSpellcheck(' ', ' ')], [false, false, false]);
  eq('#506 the reason names both languages', [trSpellOff('en', 'cs').includes('angličtina'), trSpellOff('en', 'cs').includes('čeština'), trSpellOff('en', 'cs').includes('vypnutá'), trSpellOff('de', '').includes('vypnutá')], [true, true, true, true]);
  const view = readProjectFile('src/translationview.ts');
  eq('#506 the field asks the device check for its language (never spellcheck on for every language, never the list)', [/ta\.spellcheck = this\.spell\(l\);/.test(view), /ta\.spellcheck = true/.test(view), /return trSpellcheck\(l, deviceSpellLang\(\)\);/.test(view), /navigator\.languages/.test(view), /if \(!this\.spell\(l\)\) trCol\.append\(h\('span', 'tr-spell-off muted', trSpellOff\(l, deviceSpellLang\(\)\)\)\)/.test(view)], [true, false, true, false, true]);
  // The script's fallback to the device check (no own check there) follows the same rule.
  const spell = readProjectFile('src/spell/spellview.ts');
  eq('#506 the script falls back to the device check only in its language', [/this\.host\.script\.spellcheck = !own && this\.enabled && systemSpellcheck\(lang\);/.test(spell), /podtrhává systémová kontrola\./.test(spell)], [true, false]);
  const { helpTopics } = await import('../src/helptopics');
  eq('#506 the help says where the check comes from', helpTopics([], false).find((t) => t.id === 'translation')?.lines.some((x) => x.includes('jazyce zařízení') && x.includes('angličtina na českém zařízení')), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
