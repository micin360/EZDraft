// #172, D-120: every text the user writes outside the script (cards, lanes, acts, plot lines, the Bible,
// notes, note tags, comments, the schedule, the budget, revisions, the title page) passes the cleaning of
// normalizeProject – also from a file, another device or an older version. The field lists below are
// typed `Record<keyof T, …>`: a new field of these types does not compile until it is listed here as
// text (cleaned) or other (ids, colours, numbers, the script's own text), so a new text never slips past.
import { normalizeProject } from '../src/types';
import type { Beat, BibleEntity, BudgetItem, Comment, NoteTag, PlotLine, Revision, SceneEntityLink, ScriptNote, ShootingDay, StoryAct, StoryLane, StripItem, TitleMeta } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

type Kinds<T> = Record<keyof T, 'text' | 'other'>;
const BEAT: Kinds<Beat> = { id: 'other', title: 'text', text: 'text', color: 'other', laneId: 'other', start: 'other', length: 'other', image: 'other', sceneId: 'other', comments: 'other' };
const COMMENT: Kinds<Comment> = { id: 'other', author: 'text', text: 'text', created: 'other' };
const ACT: Kinds<StoryAct> = { id: 'other', name: 'text', color: 'other', length: 'other' };
const LANE: Kinds<StoryLane> = { id: 'other', name: 'text', color: 'other', aka: 'other' };
const PLOT: Kinds<PlotLine> = { id: 'other', name: 'text', color: 'other', m: 'other' };
const TAG: Kinds<NoteTag> = { id: 'other', name: 'text', color: 'other' };
// `quote` is a copy of the script's text (the note's anchor): kept exactly as the script has it.
const NOTE: Kinds<ScriptNote> = { id: 'other', blockId: 'other', start: 'other', end: 'other', quote: 'other', tag: 'other', text: 'text', author: 'text', created: 'other', draft: 'text', resolved: 'other', replies: 'other' };
// `color` (D-169): its name is cleaned by cleanRevColor (tests/revpalette-test.ts).
const REVISION: Kinds<Revision> = { id: 'other', colorIndex: 'other', name: 'text', date: 'other', locked: 'other', color: 'other' };
const ENTITY: Kinds<BibleEntity> = { id: 'other', kind: 'other', name: 'text', description: 'text', category: 'text', aliases: 'other', images: 'other', dayRate: 'other', updatedAt: 'other', bd: 'other', src: 'other' };
const ELINK: Kinds<SceneEntityLink> = { id: 'other', sceneId: 'other', entityId: 'other', note: 'text' };
const DAY: Kinds<ShootingDay> = { id: 'other', date: 'other', title: 'text', callTime: 'other', notes: 'text', items: 'other' };
const STRIP: Kinds<StripItem> = { id: 'other', sceneId: 'other', isBanner: 'other', bannerKind: 'other', label: 'text', pageCountEighths: 'other', rank: 'other' };
const BUDGET: Kinds<BudgetItem> = { id: 'other', category: 'other', description: 'text', unit: 'other', quantity: 'other', rate: 'other', perShootDay: 'other', note: 'text' };
// The optional fields of the title page, intro pages and header / footer (#344, D-168) are text too.
const META: Kinds<TitleMeta> = { title: 'text', credit: 'text', author: 'text', source: 'text', draftDate: 'text', contact: 'text', subtitle: 'text', contactR: 'text', intro: 'text', hdrL: 'text', hdrC: 'text', hdrR: 'text', ftrL: 'text', ftrC: 'text', ftrR: 'text', hfFirst: 'other' };

/** Bidi override + zero-width space + bidi isolate + BOM around the text, a LRM inside. */
const dirty = (s: string) => `\u202E${s.slice(0, 1)}\u200E${s.slice(1)}\u200B\u2066\uFEFF`;
const texts = <T>(kinds: Kinds<T>) => (Object.keys(kinds) as (keyof T)[]).filter((k) => kinds[k] === 'text') as string[];
/** An object with every text field dirty (`base` holds the other fields). */
function make<T>(kinds: Kinds<T>, base: Record<string, unknown>, tag: string): Record<string, unknown> {
  const o: Record<string, unknown> = { ...base };
  for (const k of texts(kinds)) o[k] = dirty(`${tag}.${k} Žluťoučký`);
  return o;
}

const comment = (t: string) => make(COMMENT, { id: `c-${t}`, created: '2026-12-17T00:00:00.000Z' }, t);
const raw = {
  format: 'aidraft',
  version: 1,
  meta: make(META, {}, 'meta'),
  plotLines: [make(PLOT, { id: 'pl1', color: '#e5484d' }, 'plot')],
  pageSize: 'a4',
  blocks: [
    { id: 's1', type: 'scene', text: 'INT. BYT\u200B - DEN' },
    { id: 'a1', type: 'action', text: 'Text\u202E scénáře.' },
  ],
  beatBoard: {
    acts: [make(ACT, { id: 'act1', color: '#111111', length: 100 }, 'act')],
    lanes: [make(LANE, { id: 'lane1', color: '#222222' }, 'lane')],
    beats: [make(BEAT, { id: 'b1', color: '', laneId: 'lane1', start: 1, length: 4, sceneId: 's1', comments: [comment('beat-comment')] }, 'beat')],
    view: { mode: 'timeline', zoom: 0 },
  },
  noteTags: [make(TAG, { id: 't1', color: '#333333' }, 'tag')],
  notes: [make(NOTE, { id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Text\u202E', tag: 't1', created: '2026-12-17', resolved: false, replies: [comment('reply')] }, 'note')],
  revisions: { active: true, current: 'r1', list: [make(REVISION, { id: 'r1', colorIndex: 1, date: '2026-12-17', locked: false }, 'rev')], marks: {} },
  sceneLock: { locked: true, numbers: { s1: '\u202E12A' } },
  bible: {
    entities: [make(ENTITY, { id: 'e1', kind: 'character', aliases: ['\u200BJA\u202ENA'], images: [], updatedAt: 1 }, 'entity')],
    links: [make(ELINK, { id: 'l1', sceneId: 's1', entityId: 'e1' }, 'elink')],
  },
  schedule: {
    days: [make(DAY, { id: 'd1', date: '2026-12-17', callTime: '7:00', items: [make(STRIP, { id: 'i1', isBanner: true, bannerKind: 'note' }, 'strip'), { id: 'i2', sceneId: 's1' }] }, 'day')],
  },
  budget: { currency: 'CZK', items: [make(BUDGET, { id: 'bi1', category: 'cast', unit: 'day', quantity: 1, rate: 100 }, 'budget')] },
  mergeConflicts: [
    { id: 'mcbeattext1', state: 'open', kind: 'text', place: { col: 'beats', item: 'b1', field: 'text' }, kept: 'Jedna\u200B.', other: '\u202EDruhá.', by: '\u202EJana' },
    { id: 'mcblocktext1', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Text\u202E.', other: 'Jiný\u200B.' },
    { id: 'mcresolved1', state: 'resolved', kind: 'value', place: { col: 'f', item: 'meta', field: 'title' }, kept: '"a"', other: '"b"', res: { by: '\u2066Petr\u2069', how: 'kept' } },
  ],
};

const p = normalizeProject(JSON.parse(JSON.stringify(raw)));
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const checks: [string, Record<string, unknown> | undefined, Kinds<never> | Record<string, string>][] = [
  ['meta', p.meta as never, META],
  // One list of lines (D-132): the plot line (another name) is a line of its own, mirrored in plotLines.
  ['plot line', p.plotLines.find((x) => x.id === 'pl1') as never, PLOT],
  ['plot line as a line', p.beatBoard.lanes.find((x) => x.id === 'pl1') as never, LANE],
  ['act', p.beatBoard.acts[0] as never, ACT],
  ['lane', p.beatBoard.lanes[0] as never, LANE],
  ['card', p.beatBoard.beats[0] as never, BEAT],
  ['card comment', p.beatBoard.beats[0]?.comments[0] as never, COMMENT],
  ['note tag', p.noteTags[0] as never, TAG],
  ['note', p.notes[0] as never, NOTE],
  ['note reply', p.notes[0]?.replies[0] as never, COMMENT],
  ['revision', p.revisions.list[0] as never, REVISION],
  ['Bible entity', p.bible.entities[0] as never, ENTITY],
  ['Bible link', p.bible.links[0] as never, ELINK],
  ['shooting day', p.schedule.days[0] as never, DAY],
  ['banner', p.schedule.days[0]?.items[0] as never, STRIP],
  ['budget item', p.budget.items[0] as never, BUDGET],
];
let n = 0;
for (const [what, obj, kinds] of checks) {
  const fields = texts(kinds as Kinds<Record<string, unknown>>);
  const got = fields.map((k) => obj?.[k]);
  const tag = { meta: 'meta', 'plot line': 'plot', 'plot line as a line': 'plot', act: 'act', lane: 'lane', card: 'beat', 'card comment': 'beat-comment', 'note tag': 'tag', note: 'note', 'note reply': 'reply', revision: 'rev', 'Bible entity': 'entity', 'Bible link': 'elink', 'shooting day': 'day', banner: 'strip', 'budget item': 'budget' }[what]!;
  eq(`${what}: every text field cleaned, its text kept (${fields.join(', ')})`, got, fields.map((k) => `${tag}.${k} Žluťoučký`));
  n += fields.length;
}
eq('… all 39 text fields checked (a plot line twice: mirrored and as a line, D-132; 9 optional title page fields #344)', n, 39);
eq('Bible aliases and scene numbers cleaned', [p.bible.entities[0]?.aliases, p.sceneLock.numbers.s1], [['JANA'], '12A']);
// The script's own text stays as written (the editor, the notes' anchors and revision marks count on it).
eq('the script and a note quote are NOT changed', [p.blocks.map((b) => b.text), p.notes[0]?.quote], [['INT. BYT\u200B - DEN', 'Text\u202E scénáře.'], 'Text\u202E']);
// Conflict records (D-037): versions of a text outside the script cleaned as that text is (they still
// match the field and its marker; "use the other version" writes nothing invisible), authors cleaned;
// the script's own text stays as it is.
const mc = new Map((p.mergeConflicts ?? []).map((c) => [c.id, c]));
eq('conflict outside the script: versions and author cleaned', [mc.get('mcbeattext1')?.kept, mc.get('mcbeattext1')?.other, mc.get('mcbeattext1')?.by], ['Jedna.', 'Druhá.', 'Jana']);
eq('conflict in the script: versions as they are', [mc.get('mcblocktext1')?.kept, mc.get('mcblocktext1')?.other], ['Text\u202E.', 'Jiný\u200B.']);
eq('a resolved conflict: who resolved it cleaned', mc.get('mcresolved1')?.res?.by, 'Petr');
// Nothing invisible anywhere outside the script.
const leaks: string[] = [];
const walk = (v: unknown, path: string) => {
  if (typeof v === 'string') {
    if (INVISIBLE.test(v)) leaks.push(path);
  } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
};
const { blocks: _b, notes, mergeConflicts, ...rest } = p;
walk(rest, 'project');
walk((mergeConflicts ?? []).filter((c) => c.place?.col !== 'blocks'), 'project.mergeConflicts');
walk(notes.map(({ quote: _q, ...n }) => n), 'project.notes');
eq('no invisible character left anywhere outside the script', leaks, []);
// Validation again: the same (idempotent – a second device never sees a change to write).
eq('cleaning again changes nothing', JSON.stringify(normalizeProject(JSON.parse(JSON.stringify(p)))) === JSON.stringify(p), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
