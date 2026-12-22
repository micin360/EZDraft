// Revision colours (#345, D-169): the industry order, revisions of an app before D-169 coloured by their
// place when read (never written on open – D-020), settled with the first real change, the colour list's
// edits and validation, the next revision, the page header and FDX import colours.
import { colorName, isDefaultPalette, makeColor, markFor, nextRevision, paletteEdits, paletteOf, revisionHeader, revisionLook, setPalette, settleColors } from '../src/revpalette';
import { cleanPageLock, cleanRevPalette, emptyRevisions, LEGACY_REVISION_COLORS, normalizeProject, REV_PALETTE_MAX, REVISION_COLORS, type Revision, type RevisionState } from '../src/types';
import { startRevision } from '../src/revisions';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const names = (rs: RevisionState) => rs.list.map((r) => revisionLook(rs, r).name);

// The industry order.
eq('default order: White, Blue, Pink, Yellow, Green, Goldenrod, Buff, Salmon, Cherry', REVISION_COLORS.map((c) => c.name), ['Bílá', 'Modrá', 'Růžová', 'Žlutá', 'Zelená', 'Zlatá', 'Béžová', 'Lososová', 'Třešňová']);
eq('a project without a list: the default', paletteOf(emptyRevisions()) === REVISION_COLORS, true);
eq('colour names on the next round', [colorName(REVISION_COLORS, 1), colorName(REVISION_COLORS, 9), colorName(REVISION_COLORS, 10)], ['Modrá', 'Bílá 2', 'Modrá 2']);

// Next revisions: Blue, Pink, Yellow … each with its own colour.
{
  const rs = emptyRevisions();
  const got: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = nextRevision(rs, '2026-12-22T10:00:00.000Z');
    rs.list.push(r);
    got.push(r.name);
  }
  eq('next revisions in the industry order, then the second round', got, ['Modrá', 'Růžová', 'Žlutá', 'Zelená', 'Zlatá', 'Béžová', 'Lososová', 'Třešňová', 'Bílá 2', 'Modrá 2']);
  eq('a new revision carries its own colour', rs.list[1].color, REVISION_COLORS[2]);
}

// Revisions of an app before D-169 (no colour): by their place in the industry order (Q1 c).
const old = (): RevisionState => ({
  active: false,
  current: 'r3',
  marks: {},
  list: [
    { id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-11-01', locked: true },
    { id: 'r2', colorIndex: 2, name: 'Žlutá', date: '2026-11-02', locked: true },
    { id: 'r3', colorIndex: 3, name: 'Zelená', date: '2026-11-03', locked: false },
  ],
});
{
  const rs = old();
  eq('old revisions shown in the industry order: Blue, Pink, Yellow', names(rs), ['Modrá', 'Růžová', 'Žlutá']);
  eq('… in its colours', rs.list.map((r) => revisionLook(rs, r).color.paper), [REVISION_COLORS[1].paper, REVISION_COLORS[2].paper, REVISION_COLORS[3].paper]);
  eq('… nothing written when only read', rs.list.map((r) => [r.name, r.color ?? null]), [['Modrá', null], ['Žlutá', null], ['Zelená', null]]);
  // Opening a project (normalizeProject) never writes them either (D-020).
  const p = normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'x' }], revisions: old() });
  eq('opened project: the revisions as they were in the file', p.revisions.list.map((r) => [r.name, 'color' in r]), [['Modrá', false], ['Žlutá', false], ['Zelená', false]]);
  // A real change settles them.
  eq('settle: written once', settleColors(rs), true);
  eq('settled: names and colours of the industry order', rs.list.map((r) => [r.name, r.color?.name]), [['Modrá', 'Modrá'], ['Růžová', 'Růžová'], ['Žlutá', 'Žlutá']]);
  eq('settle again: nothing to do', settleColors(rs), false);
}
{
  // A revision the user (or an FDX import) named: keeps the colour it had.
  const rs: RevisionState = { active: false, current: null, marks: {}, list: [{ id: 'r1', colorIndex: 4, name: 'Pink Revision', date: '', locked: true }] };
  eq('a named revision keeps its old colour', [revisionLook(rs, rs.list[0]).name, revisionLook(rs, rs.list[0]).color.paper], ['Pink Revision', LEGACY_REVISION_COLORS[4].paper]);
  const own: Revision = { id: 'r9', colorIndex: 1, name: 'Moje', date: '', locked: false, color: { name: 'Fialová', paper: '#e8d8ff', mark: '#7c3aed' } };
  eq('a revision with its own colour: that one', revisionLook(rs, own).color.name, 'Fialová');
}
{
  // Starting a revision in an old project settles the others first: the next is after them.
  const p = normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'x' }], revisions: old() });
  const r = startRevision(p);
  eq('next after three old revisions: Green, the others settled', [r.name, ...p.revisions.list.map((x) => x.color?.name)], ['Zelená', 'Modrá', 'Růžová', 'Žlutá', 'Zelená']);
}

// The colour list.
{
  const rs = old();
  const list = paletteEdits.move(REVISION_COLORS, 2, 1); // Yellow before Pink
  eq('move: Yellow before Pink', list.slice(0, 4).map((c) => c.name), ['Bílá', 'Modrá', 'Žlutá', 'Růžová']);
  eq('setPalette', setPalette(rs, list), true);
  eq('… stored in the project', rs.palette?.[2].name, 'Žlutá');
  eq('… started revisions keep their colours (settled first)', names(rs), ['Modrá', 'Růžová', 'Žlutá']);
  eq('… the next revision by the new list', nextRevision(rs).name, 'Zelená');
  eq('the default list is stored as none', [setPalette(rs, REVISION_COLORS.map((c) => ({ ...c }))), 'palette' in rs], [true, false]);
  eq('fewer than 2 colours refused', setPalette(rs, [REVISION_COLORS[0]]), false);
  eq('remove keeps at least 2', paletteEdits.remove(REVISION_COLORS.slice(0, 2), 0).length, 2);
  eq('remove', paletteEdits.remove(REVISION_COLORS, 8).length, REVISION_COLORS.length - 1);
  eq('add', paletteEdits.add(REVISION_COLORS, makeColor('Fialová', '#E8D8FF')).at(-1), { name: 'Fialová', paper: '#e8d8ff', mark: markFor('#e8d8ff') });
  const full = Array.from({ length: REV_PALETTE_MAX }, (_, i) => makeColor(`B${i}`, '#ffffff'));
  eq('add: at most REV_PALETTE_MAX', paletteEdits.add(full, makeColor('X', '#ffffff')).length, REV_PALETTE_MAX);
  eq('update', paletteEdits.update(REVISION_COLORS, 1, makeColor('Nebeská', '#cce5ff'))[1].name, 'Nebeská');
  eq('move out of the list: unchanged', paletteEdits.move(REVISION_COLORS, 0, -1), REVISION_COLORS);
  eq('isDefaultPalette', [isDefaultPalette(REVISION_COLORS), isDefaultPalette(list)], [true, false]);
}

// Mark colours: dark enough to read, grey stays grey.
{
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  // White's mark is the mid grey (its own case below); every coloured paper gets a dark mark.
  eq('markFor: dark (luma < 0.45) for every default coloured paper', REVISION_COLORS.filter((c) => c.paper !== '#ffffff' && lum(markFor(c.paper)) >= 0.45).map((c) => `${c.name} ${markFor(c.paper)}`), []);
  eq('markFor: the same hue family (yellow stays yellow: red and green over blue)', ((m) => m[0] > m[2] && m[1] > m[2])([1, 3, 5].map((i) => parseInt(markFor('#fff6c2').slice(i, i + 2), 16))), true);
  eq('markFor: white → grey', /^#([0-9a-f]{2})\1\1$/.test(markFor('#ffffff')), true);
  eq('markFor: not a colour → grey', markFor('nope'), '#8b8d98');
  eq('makeColor: empty name → „Barva“, bad colour → white', makeColor('  ', 'red'), { name: 'Barva', paper: '#ffffff', mark: markFor('#ffffff') });
}

// Validation (files, collaborators).
{
  eq('palette: invalid colours dropped', cleanRevPalette([{ name: 'A', paper: '#fff', mark: '#000000' }, { name: 'B', paper: '#ffffff', mark: '#000000' }, { name: 'C', paper: '#eeeeee', mark: '#111111' }])?.map((c) => c.name), ['B', 'C']);
  eq('palette: fewer than 2 = the default', cleanRevPalette([{ name: 'B', paper: '#ffffff', mark: '#000000' }]), undefined);
  eq('palette: not a list', cleanRevPalette('x'), undefined);
  eq('palette: names cleaned (invisible characters, length)', cleanRevPalette([{ name: '\u202EAb\u200B', paper: '#ffffff', mark: '#000000' }, { name: 'x'.repeat(100), paper: '#ffffff', mark: '#000000' }])?.map((c) => c.name.length), [2, 40]);
  eq('palette: at most REV_PALETTE_MAX', cleanRevPalette(Array.from({ length: 30 }, () => ({ name: 'A', paper: '#ffffff', mark: '#000000' })))?.length, REV_PALETTE_MAX);
  const p = normalizeProject({
    format: 'aidraft',
    version: 1,
    blocks: [{ id: 'a', type: 'action', text: 'x' }],
    revisions: { active: false, current: null, marks: {}, list: [{ id: 'r1', colorIndex: 1, name: 'X', date: '', locked: false, color: { name: 'Bad', paper: 'x', mark: '#000000' } }], palette: REVISION_COLORS },
  });
  eq('normalize: a bad own colour dropped, the palette kept', [('color' in p.revisions.list[0]), p.revisions.palette?.length], [false, REVISION_COLORS.length]);
  eq('normalize is idempotent', JSON.stringify(normalizeProject(JSON.parse(JSON.stringify(p))).revisions), JSON.stringify(p.revisions));
  eq('page lock: invalid anchors dropped, order of pages kept', cleanPageLock({ pages: [{ b: 'a', o: 0, p: 1 }, { b: '', o: 0, p: 2 }, { b: 'c', o: -3, p: 3 }, { b: 'd', o: 2, p: 3 }, { b: 'e', o: 1.5, p: 5 }] }), { pages: [{ b: 'a', o: 0, p: 1 }, { b: 'c', o: 0, p: 3 }, { b: 'e', o: 0, p: 5 }] });
  eq('page lock: none / empty = unlocked', [cleanPageLock(undefined), cleanPageLock({ pages: [] }), cleanPageLock({ pages: 'x' })], [undefined, undefined, undefined]);
  const q = normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'x' }], pageLock: { pages: [{ b: 'a', o: 0, p: 1 }] } });
  eq('normalize keeps the page lock', q.pageLock, { pages: [{ b: 'a', o: 0, p: 1 }] });
  eq('a project without one has none', 'pageLock' in normalizeProject({ format: 'aidraft', version: 1, blocks: [] }), false);
}

// The page header (print, the templates' {{rev}}).
{
  const rs = old();
  const h = revisionHeader(rs, 'r2', (d) => `[${d}]`);
  eq('header: name, colour and date', [h.name, h.colorName, h.paper, h.text], ['Růžová', 'Růžová', REVISION_COLORS[2].paper, 'Růžová revize · [2026-11-02]']);
  eq('header: unknown id = no text', revisionHeader(rs, 'nope').text, '');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
