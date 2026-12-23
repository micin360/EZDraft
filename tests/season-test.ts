// TV season outline (#361, D-180): a new season (episodes as columns), validation of its records and of an
// episode's link (ordinary files stay without), making an episode (its column's cards in „Ze série“, the season's
// characters and places as linked Bible items), the exchange both ways (one side's change taken, both changed =
// this side's kept and the other recorded as a conflict, stable afterwards, deletions never travel, new cards of
// the column added once, the Bible from the season), the shared document and file merges, the device's places.
import './offline-setup';
import * as Y from 'yjs';
import {
  cardLink,
  columnsToMake,
  episodeBeatId,
  episodeColumns,
  episodeEntityId,
  episodeName,
  exchange,
  makeEpisode,
  markMade,
  newSeason,
  SEASON_LANE,
  seasonShows,
  threeWay,
} from '../src/season';
import { episodePlace, exchangeSentence, rememberEpisode, rememberSeason, seasonPlace } from '../src/seasonview';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { resolveConflict, viewConflict } from '../src/conflicts';
import { actRanges } from '../src/story';
import { cleanEpisode, cleanSeason, newProject, normalizeProject, type Beat, type BibleEntity, type Project } from '../src/types';
import { templateProject } from '../src/templates';
import { mergeEntities } from '../src/breakdowntags';
import { buildOutline, outlineText } from '../src/outline';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** With object keys sorted (records read from a shared document come in its order). */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
/** Through the file format: what a save and a reopen give. */
const saved = (p: Project): Project => normalizeProject(JSON.parse(JSON.stringify(p)));

/** A season with cards in its first two episodes and two characters, a place and a prop in its Bible. */
function season(): Project {
  const s = newSeason('Hotel', 3);
  const [r1, r2] = actRanges(s.beatBoard);
  const card = (id: string, title: string, text: string, start: number): Beat => ({ id, title, text, color: '', laneId: s.beatBoard.lanes[0].id, start, length: 1, comments: [] });
  s.beatBoard.beats.push(card('c1', 'Příjezd', 'Eva přijede do hotelu.', r1.start + 1), card('c2', 'Klíč', 'Recepční dá klíč.', r1.start + 5), card('c3', 'Požár', 'Hoří kuchyně.', r2.start + 2));
  const ent = (id: string, kind: BibleEntity['kind'], name: string): BibleEntity => ({ id, kind, name, description: `${name} – popis`, category: '', aliases: [], images: [], updatedAt: 1 });
  s.bible.entities.push(ent('e1', 'character', 'Eva'), ent('e2', 'location', 'Hotel'), ent('e3', 'prop', 'Klíč'));
  return saved(s);
}
const actId = (s: Project, i: number) => s.beatBoard.acts[i].id;
const beat = (p: Project, id: string) => p.beatBoard.beats.find((b) => b.id === id)!;

// ---- a new season and validation
{
  const s = newSeason(' Hotel ', 4);
  eq('a new season: its acts are the episodes, the board shows them as columns', [s.beatBoard.acts.map((a) => a.name), s.beatBoard.view.mode, s.meta.title], [['Epizoda 1', 'Epizoda 2', 'Epizoda 3', 'Epizoda 4'], 'acts', 'Hotel']);
  eq('…with its id, no episode made, no card linked', [typeof s.season!.id, s.season!.eps, s.season!.cards], ['string', {}, {}]);
  eq('the template „Série (TV)“ makes a season', !!templateProject('series', 'Hotel').season, true);
  eq('an ordinary project has neither section', ['season' in newProject(), 'episode' in newProject()], [false, false]);
  eq('validation keeps a season (idempotent)', saved(saved(s)), saved(s));
  eq('a season record: bad episodes / cards dropped, bases only as texts', cleanSeason({ id: 's1', eps: { a: 5, b: 'x', __proto__: 1, c: -1 }, cards: { k1: { e: 'a', t: 'T', x: 7 }, k2: { t: 'no episode' }, constructor: { e: 'a' } } }), { id: 's1', eps: { a: 5 }, cards: { k1: { e: 'a', t: 'T' } } });
  eq('a season without an id is none', cleanSeason({ eps: {} }), undefined);
  eq('an episode link: ids, name, cards with their season card', cleanEpisode({ sid: 's1', eid: 'a', name: ' Hotel ', cards: { x: { s: 'c1', t: 'A', x: 'B' }, y: { t: 'no card' } } }), { sid: 's1', eid: 'a', name: 'Hotel', cards: { x: { s: 'c1', t: 'A', x: 'B' } } });
  eq('an episode link without its season is none', cleanEpisode({ eid: 'a' }), undefined);
  eq('a season shows its board, Bible and research only', ['beats', 'bible', 'research', 'editor', 'schedule'].map((v) => seasonShows(s, v)), [true, true, true, false, false]);
  eq('an ordinary project shows every workspace', seasonShows(newProject(), 'editor'), true);
  eq('an episode’s name', [episodeName('Hotel', s.beatBoard.acts[0], 0), episodeName('', { ...s.beatBoard.acts[1], name: '' }, 1)], ['Hotel – Epizoda 1', 'Epizoda 2']);
}

// ---- making episodes
{
  const s = season();
  eq('columns: the cards of each episode', episodeColumns(s).map((c) => c.beats.map((b) => b.id)), [['c1', 'c2'], ['c3'], []]);
  const ep = saved(makeEpisode(s, actId(s, 0), 50)!);
  eq('the episode: named after the season, linked to its column', [ep.meta.title, ep.episode!.sid === s.season!.id, ep.episode!.eid, ep.episode!.name], ['Hotel – Epizoda 1', true, actId(s, 0), 'Hotel']);
  const lane = ep.beatBoard.lanes.find((l) => l.id === SEASON_LANE);
  eq('…with the lane „Ze série“ (also among the plot lines)', [lane?.name, ep.plotLines.some((l) => l.id === SEASON_LANE)], ['Ze série', true]);
  const cards = ep.beatBoard.beats.filter((b) => b.laneId === SEASON_LANE);
  eq('…the column’s cards in it, in their order, with ids derived from the season’s', cards.map((b) => [b.id, b.title]), [[episodeBeatId('c1'), 'Příjezd'], [episodeBeatId('c2'), 'Klíč']]);
  eq('…linked with the common base', ep.episode!.cards[episodeBeatId('c1')], { s: 'c1', t: 'Příjezd', x: 'Eva přijede do hotelu.' });
  eq('…the season’s characters and places as linked items (a prop is not shared)', ep.bible.entities.map((e) => [e.id, e.name, e.src]), [[episodeEntityId('e1'), 'Eva', 'e1'], [episodeEntityId('e2'), 'Hotel', 'e2']]);
  eq('…and a script to write', ep.blocks.length > 0, true);
  eq('a column the season does not have makes nothing', makeEpisode(s, 'nope'), null);
  eq('an ordinary project makes no episode', makeEpisode(newProject(), 'a'), null);
  markMade(s, ep, 60);
  eq('marked made in the season, its cards linked with the base', [s.season!.eps[actId(s, 0)], s.season!.cards.c1], [60, { e: actId(s, 0), t: 'Příjezd', x: 'Eva přijede do hotelu.' }]);
  eq('only the others are still to make', columnsToMake(s).map((c) => c.index), [1, 2]);
  eq('a linked card points to the other side', [cardLink(s, 'c1'), cardLink(ep, episodeBeatId('c2')), cardLink(s, 'c3')], [{ kind: 'episode', eid: actId(s, 0), beat: episodeBeatId('c1') }, { kind: 'season', beat: 'c2' }, null]);
  markMade(s, ep, 99);
  eq('marking again keeps when it was made', s.season!.eps[actId(s, 0)], 60);
}

// ---- the exchange
{
  eq('three-way: one side changed – it wins; both the same – agreed', [threeWay('a', 'a', undefined, 'b', 'a'), threeWay('a', 'a', undefined, 'a', 'c'), threeWay('a', 'a', undefined, 'x', 'x')], [{ value: 'b', agreed: 'a' }, { value: 'c', agreed: 'c' }, { value: 'x', agreed: 'x' }]);
  eq('three-way: both changed – mine stays, theirs reported once', [threeWay('a', 'a', undefined, 'b', 'c'), threeWay('a', 'a', 'c', 'b', 'c')], [{ value: 'b', agreed: 'a', reported: 'c', other: 'c' }, { value: 'b', agreed: 'a', reported: 'c' }]);
  eq('three-way: the other took mine and changed it again – taken (no conflict)', threeWay('old', 'X', undefined, 'X', 'Y'), { value: 'Y', agreed: 'Y' });
  eq('three-way: an older copy (unchanged since it agreed) – never taken', threeWay('new', 'old', undefined, 'new', 'old'), { value: 'new', agreed: 'new' });
  eq('three-way: the reported version taken here, then changed there – taken', threeWay('a', 'a', 'c', 'c', 'd'), { value: 'd', agreed: 'd' });

  const s = season();
  const ep = saved(makeEpisode(s, actId(s, 0), 50)!);
  markMade(s, ep, 50);
  const e1 = episodeBeatId('c1');
  const e2 = episodeBeatId('c2');
  // The episode edits a card's text, the season another card's title.
  beat(ep, e1).text = 'Eva přijede v dešti.';
  beat(s, 'c2').title = 'Klíč od 13';
  const r1 = exchange(s, saved(ep), { now: 100, by: 'A' });
  eq('the season takes the episode’s change', [beat(s, 'c1').text, r1.taken, r1.conflicts], ['Eva přijede v dešti.', 1, 0]);
  eq('…and keeps its own', beat(s, 'c2').title, 'Klíč od 13');
  const r2 = exchange(ep, saved(s), { now: 110 });
  eq('the episode takes the season’s change', [beat(ep, e2).title, r2.taken], ['Klíč od 13', 1]);
  // One more round records the agreed bases; then nothing changes any more.
  exchange(s, saved(ep));
  exchange(ep, saved(s));
  eq('exchanged both ways: nothing more to do', [exchange(s, saved(ep)).changed, exchange(ep, saved(s)).changed], [false, false]);

  // Both change the same text.
  beat(s, 'c1').text = 'Verze série.';
  beat(ep, e1).text = 'Verze epizody.';
  const r3 = exchange(s, saved(ep), { now: 200, by: 'A' });
  eq('both changed: the season keeps its version, records the episode’s as a conflict', [beat(s, 'c1').text, r3.conflicts, s.mergeConflicts?.map((c) => [c.kind, c.place, c.kept, c.other, c.state])], [
    'Verze série.',
    1,
    [['value', { col: 'beats', item: 'c1', field: 'text' }, 'Verze série.', 'Verze epizody.', 'open']],
  ]);
  eq('…reported again never (the same exchange once more)', exchange(s, saved(ep), { now: 210 }), { changed: false, taken: 0, conflicts: 0, added: 0, entities: 0 });
  eq('the reported version survives a save', saved(s).season!.cards.c1.ox, 'Verze epizody.');
  const lost = clone(s);
  delete lost.season!.cards.c1.ox;
  eq('…its record lost (a merge): the open conflict is not added twice', [exchange(lost, saved(ep), { now: 210 }).conflicts, lost.mergeConflicts!.length], [0, 1]);
  const r4 = exchange(ep, saved(s), { now: 220 });
  eq('the episode keeps its version too, the season’s as its conflict', [beat(ep, e1).text, r4.conflicts], ['Verze epizody.', 1]);
  eq('stable afterwards on both sides', [exchange(s, saved(ep)).changed, exchange(ep, saved(s)).changed], [false, false]);
  // Resolved in the season by taking the episode's version: both agree, nothing travels back.
  const cid = s.mergeConflicts![0].id;
  eq('the conflict offers the other version', viewConflict(s, s.mergeConflicts![0]).canUseOther, true);
  eq('…resolved with it', resolveConflict(s, cid, 'other').ok, true);
  eq('…the card has the episode’s text', beat(s, 'c1').text, 'Verze epizody.');
  exchange(s, saved(ep));
  exchange(ep, saved(s));
  eq('agreed after resolving', [beat(s, 'c1').text, beat(ep, e1).text], ['Verze epizody.', 'Verze epizody.']);
  // Both keep their own: a later change of one side is a new conflict on the other (never taken over its version).
  beat(s, 'c2').title = 'Série';
  beat(ep, e2).title = 'Epizoda';
  exchange(s, saved(ep));
  exchange(ep, saved(s));
  beat(s, 'c2').title = 'Konečně';
  eq('a later change against a kept version: a new conflict, the version stays', [exchange(ep, saved(s)).conflicts, beat(ep, e2).title], [1, 'Epizoda']);
  // The episode takes the season's version from its list: agreed, the next change travels.
  const last = ep.mergeConflicts!.filter((c) => c.state === 'open' && c.other === 'Konečně')[0];
  eq('…taken from the list', resolveConflict(ep, last.id, 'other').ok, true);
  beat(s, 'c2').title = 'Úplně nový';
  exchange(ep, saved(s));
  eq('…then the season’s next change travels', beat(ep, e2).title, 'Úplně nový');

  // Deletions never travel; a card the episode deleted never comes back.
  const before = ep.beatBoard.beats.length;
  s.beatBoard.beats = s.beatBoard.beats.filter((b) => b.id !== 'c2');
  exchange(ep, saved(s));
  eq('a card deleted in the season stays in the episode', ep.beatBoard.beats.length, before);
  ep.beatBoard.beats = ep.beatBoard.beats.filter((b) => b.id !== e1);
  const sBefore = s.beatBoard.beats.length;
  exchange(s, saved(ep));
  exchange(ep, saved(s));
  eq('a card deleted in the episode: stays in the season, not added back', [s.beatBoard.beats.length, ep.beatBoard.beats.some((b) => b.id === e1)], [sBefore, false]);

  // A new card of the episode's column: added once (even when both devices add it – the same id).
  const r1s = actRanges(s.beatBoard)[0];
  s.beatBoard.beats.push({ id: 'c9', title: 'Nová', text: 'Nová scéna.', color: '', laneId: s.beatBoard.lanes[0].id, start: r1s.start + 8, length: 1, comments: [] });
  const twin = clone(ep);
  const epBase = clone(ep);
  const r5 = exchange(ep, saved(s), { now: 300 });
  exchange(twin, saved(s), { now: 301 });
  eq('a new card of its column is added to „Ze série“', [r5.added, beat(ep, episodeBeatId('c9'))?.laneId], [1, SEASON_LANE]);
  eq('…the same on another device (one card after a merge)', merge3(saved(epBase), saved(twin), saved(ep)).project.beatBoard.beats.filter((b) => b.id === episodeBeatId('c9')).length, 1);
  eq('…once', exchange(ep, saved(s)).added, 0);
  exchange(s, saved(ep));
  eq('the season links it on its next exchange', s.season!.cards.c9?.e, actId(s, 0));
  // A card of another episode's column never comes in.
  eq('cards of another column stay out', ep.beatBoard.beats.some((b) => b.id === episodeBeatId('c3')), false);

  // The Bible: the season's texts flow in, the episode's own parts stay.
  const ev = ep.bible.entities.find((x) => x.src === 'e1')!;
  ev.dayRate = 500;
  ep.bible.links.push({ id: 'l1', sceneId: ep.blocks[0].id, entityId: ev.id, note: '' });
  const se = s.bible.entities.find((x) => x.id === 'e1')!;
  se.description = 'Nový popis.';
  se.aliases = ['EVIČKA'];
  const r6 = exchange(ep, saved(s));
  const ev2 = ep.bible.entities.find((x) => x.src === 'e1')!;
  eq('a season’s character: texts from the season, the rate and scenes the episode’s', [r6.entities, ev2.description, ev2.aliases, ev2.dayRate, ep.bible.links.length], [1, 'Nový popis.', ['EVIČKA'], 500, 1]);
  s.bible.entities.push({ id: 'e4', kind: 'character', name: 'Petr', description: '', category: '', aliases: [], images: [], updatedAt: 2 });
  exchange(ep, saved(s));
  eq('a new character of the season comes in', ep.bible.entities.some((x) => x.src === 'e4'), true);
  s.bible.entities = s.bible.entities.filter((x) => x.id !== 'e4');
  exchange(ep, saved(s));
  eq('a character deleted in the season stays in the episode', ep.bible.entities.some((x) => x.src === 'e4'), true);
  eq('the linked item survives a save', saved(ep).bible.entities.find((x) => x.src === 'e1')?.src, 'e1');

  // Files of another season / ordinary projects change nothing.
  const other = season();
  eq('another season’s episode changes nothing', exchange(other, saved(ep)).changed, false);
  eq('an ordinary project changes nothing', [exchange(newProject(), saved(s)).changed, exchange(s, newProject()).changed], [false, false]);
  // The season renamed: the episode follows its name.
  s.meta.title = 'Grand Hotel';
  exchange(ep, saved(s));
  eq('the season’s name follows into the episode', ep.episode!.name, 'Grand Hotel');
}

// ---- changes in turns, an older copy, a card moved to another episode
{
  const s = season();
  const ep = saved(makeEpisode(s, actId(s, 0), 50)!);
  markMade(s, ep, 50);
  const e1 = episodeBeatId('c1');
  // The season changes a title, the episode takes it and changes it again before the season's next exchange.
  beat(s, 'c1').title = 'X';
  exchange(ep, saved(s));
  beat(ep, e1).title = 'Y';
  const r = exchange(s, saved(ep));
  eq('changes in turns: taken, no conflict', [beat(s, 'c1').title, r.conflicts, (s.mergeConflicts ?? []).length], ['Y', 0, 0]);
  // …and the other way round: the season takes, changes again; the episode takes it.
  beat(s, 'c1').title = 'Z';
  const r2 = exchange(ep, saved(s));
  eq('…the other way round too', [beat(ep, e1).title, r2.conflicts], ['Z', 0]);
  // The season changes again before its own exchange: the episode (unchanged since taking) never wins back.
  beat(s, 'c1').title = 'W';
  exchange(s, saved(ep));
  eq('the side that changed again keeps it', beat(s, 'c1').title, 'W');
  exchange(ep, saved(s));
  eq('…and it travels', beat(ep, e1).title, 'W');

  // An older copy of the episode (opened instead of it): its old text is never taken.
  const old = clone(ep);
  beat(ep, e1).text = 'Nové.';
  exchange(s, saved(ep));
  exchange(ep, saved(s));
  const ro = exchange(s, saved(old));
  eq('an older copy of the episode: the season keeps the newer text', [beat(s, 'c1').text, ro.taken], ['Nové.', 0]);
  exchange(ep, saved(s));
  eq('…and the episode too', beat(ep, e1).text, 'Nové.');

  // A card moved in the season to another episode's column: it stays linked with its first episode only.
  const ep2 = saved(makeEpisode(s, actId(s, 1), 60)!);
  markMade(s, ep2, 60);
  beat(s, 'c1').start = actRanges(s.beatBoard)[1].start + 4;
  eq('a moved card does not come into the other episode', [exchange(ep2, saved(s)).added, ep2.beatBoard.beats.some((b) => b.id === e1)], [0, false]);
  beat(ep, e1).text = 'Z epizody 1.';
  exchange(s, saved(ep));
  exchange(s, saved(ep2));
  eq('…its first episode’s change stays in the season (the other episode never takes it back)', beat(s, 'c1').text, 'Z epizody 1.');
  exchange(s, saved(ep));
  exchange(s, saved(ep2));
  eq('…stable', [exchange(s, saved(ep)).changed, exchange(s, saved(ep2)).changed], [false, false]);
  eq('…the link still opens the first episode', (cardLink(s, 'c1') as { eid?: string } | null)?.eid, actId(s, 0));
  // The other episode linked it too (made on a device that did not know the first link): exchanged with neither of them.
  const elsewhere = clone(s);
  delete elsewhere.season!.cards.c1;
  const ep3 = saved(makeEpisode(elsewhere, actId(s, 1), 70)!);
  eq('…made elsewhere, the other episode has it', ep3.beatBoard.beats.some((b) => b.id === e1), true);
  beat(ep3, e1).text = 'Z jiné epizody.';
  beat(s, 'c1').title = 'Jen série';
  exchange(s, saved(ep3));
  exchange(ep3, saved(s));
  eq('…its changes never travel through the other episode', [beat(s, 'c1').text, beat(ep3, e1).title], ['Z epizody 1.', 'W']);
}

// ---- merging a season's item in the episode's Bible
{
  const s = season();
  const ep = saved(makeEpisode(s, actId(s, 0), 50)!);
  const linked = ep.bible.entities.find((x) => x.src === 'e1')!;
  const own = { id: 'own1', kind: 'character' as const, name: 'EVA', description: '', category: '', aliases: [], images: [], updatedAt: 3 };
  ep.bible.entities.push(own);
  ep.bible.links.push({ id: 'l9', sceneId: ep.blocks[0].id, entityId: 'own1', note: '' });
  eq('merging a plain duplicate into… it: the season’s item is kept, the scene moves to it', [mergeEntities(ep, 'own1', linked.id), ep.bible.entities.some((x) => x.id === 'own1'), ep.bible.entities.some((x) => x.id === linked.id), ep.bible.links.find((l) => l.id === 'l9')?.entityId], [true, false, true, linked.id]);
  eq('…its texts unchanged', [linked.name, linked.description, linked.aliases], ['Eva', 'Eva – popis', []]);
  ep.bible.entities.push({ ...own, id: 'own2', description: 'Vlastní popis.' });
  eq('a duplicate with its own description: not merged (it would be lost)', [mergeEntities(ep, linked.id, 'own2'), ep.bible.entities.some((x) => x.id === 'own2')], [false, true]);
  const hotel = ep.bible.entities.find((x) => x.src === 'e2')!;
  eq('two season items: never merged', mergeEntities(ep, linked.id, hotel.id), false);
  ep.bible.entities.push({ ...linked, id: 'sb-twin', src: 'e9' });
  eq('…not even two with the same texts', [mergeEntities(ep, linked.id, 'sb-twin'), ep.bible.entities.some((x) => x.id === 'sb-twin')], [false, true]);
}

// ---- the season's outline (print / export)
{
  const text = outlineText(buildOutline(season(), []));
  eq('a season’s outline: episodes, no minutes, pages or scenes', [text.includes('Epizod: 3'), /min\)|Stran scénáře|bez scény/.test(text), text.includes('EPIZODA 1')], [true, false, true]);
}

// ---- an episode made on another device
{
  const s = season();
  const ep = saved(makeEpisode(s, actId(s, 1), 50)!);
  // The season here never marked it: its first exchange does, with the episode's base.
  const r = exchange(s, ep, { now: 70 });
  eq('the season learns of an episode made elsewhere', [s.season!.eps[actId(s, 1)], s.season!.cards.c3], [70, { e: actId(s, 1), t: 'Požár', x: 'Hoří kuchyně.' }]);
  eq('…which is a change, nothing taken', [r.changed, r.taken], [true, 0]);
}

// ---- the shared document and file merges
{
  const s = season();
  const ep = saved(makeEpisode(s, actId(s, 0), 50)!);
  markMade(s, ep, 50);
  const keys = [...projectEntries(s).keys()];
  eq('season entries: its id once, a record per made episode and linked card', [keys.includes('f/season'), keys.filter((k) => k.startsWith('sep/')).length, keys.filter((k) => k.startsWith('scard/')).sort()], [true, 1, ['scard/c1', 'scard/c2']]);
  const a = new SyncEngine('inline');
  a.seed(s);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('a collaborator reads the season back', sorted(b.read(newProject()).season), sorted(s.season));
  const ea = new SyncEngine('inline');
  ea.seed(ep);
  const eb = new SyncEngine('inline');
  Y.applyUpdate(eb.doc, Y.encodeStateAsUpdate(ea.doc));
  const got = eb.read(newProject());
  eq('…and an episode’s link with its cards', sorted(got.episode), sorted(ep.episode));
  eq('…and the linked Bible items', got.bible.entities.map((x) => x.src), ['e1', 'e2']);
  // An ordinary file pushed into the season's document deletes none of its records.
  const c = new SyncEngine('inline');
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  const plain = newProject();
  c.read(plain);
  c.pushData(plain);
  eq('a file without the season deletes none of its records', Object.keys(c.read(newProject()).season?.cards ?? {}).length, 2);
  eq('an ordinary project reads without the sections', [new SyncEngine('inline').read(newProject()).season, new SyncEngine('inline').read(newProject()).episode], [undefined, undefined]);

  // Two devices: one makes an episode, the other links a card – both kept.
  const base = clone(s);
  const l = clone(s);
  const r = clone(s);
  l.season!.eps[actId(s, 1)] = 80;
  r.season!.cards.c3 = { e: actId(s, 1), t: 'Požár', x: 'x' };
  const m = merge3(base, l, r).project;
  eq('file merge: both sides’ records kept', [m.season!.eps[actId(s, 1)], m.season!.cards.c3?.e], [80, actId(s, 1)]);
  const noSeason = newProject();
  eq('neither side a season: stays none', merge3(noSeason, clone(noSeason), clone(noSeason)).project.season, undefined);
}

// ---- the device's places and the sentences
(async () => {
  eq('no place known', [await seasonPlace('s1'), await episodePlace('s1', 'a')], [null, null]);
  await rememberSeason('s1', 'local:C:/P/Hotel/Hotel.aidraft.json');
  await rememberEpisode('s1', 'a', 'drive:abc');
  eq('places remembered', [await seasonPlace('s1'), await episodePlace('s1', 'a'), await episodePlace('s1', 'b')], ['local:C:/P/Hotel/Hotel.aidraft.json', 'drive:abc', null]);
  await rememberEpisode('s1', 'b', 'nonsense');
  eq('a place that is no location key is never read back', await episodePlace('s1', 'b'), null);
  eq('the sentence of an exchange', exchangeSentence({ taken: 2, added: 1, entities: 0, conflicts: 1 }, 'ze série', 'v sérii'), 'Převzato ze série: 2 úpravy kartiček, 1 nová kartička. 1 kartička se změnila tady i v sérii – zůstala verze tohoto souboru, druhá je v seznamu Konflikty sloučení.');
  eq('nothing exchanged: no sentence', exchangeSentence({ taken: 0, added: 0, entities: 0, conflicts: 0 }, 'ze série', 'v sérii'), '');
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
