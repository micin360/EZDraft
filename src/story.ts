/**
 * Story structure logic for the Beat Board (pure, testable without a browser):
 * act ranges on the timeline, beats per act, moving beats between acts, resizing / adding /
 * removing acts and lanes, structure templates, and where the script's scenes lie on the timeline.
 */
import { ACT_COLORS, AKA_MAX, Beat, BeatBoardData, Block, CARD_TYPES, CardType, DEFAULT_CARD_TYPE, hasOwn, LANE_COLORS, laneOf, PageSize, safeKey, StoryAct, StoryLane, uid } from './types';
import type { SceneInfo } from './scenes';
import { sceneEighths } from './schedule';
import { removeLinksOfBeats } from './links';

export const fmtMin = (n: number) => (Math.round(n * 10) / 10).toLocaleString('cs-CZ');

export interface ActRange {
  act: StoryAct;
  index: number;
  start: number;
  end: number;
}

export function actRanges(b: BeatBoardData): ActRange[] {
  let t = 0;
  return b.acts.map((act, index) => {
    const r = { act, index, start: t, end: t + act.length };
    t = r.end;
    return r;
  });
}

export const totalLength = (b: BeatBoardData) => b.acts.reduce((s, a) => s + a.length, 0);

/** Index of the act a moment belongs to (beyond the end = the last act). */
export function actIndexAt(b: BeatBoardData, t: number): number {
  const r = actRanges(b);
  const i = r.findIndex((x) => t < x.end);
  return i === -1 ? r.length - 1 : i;
}

/** Story order: time, then lane order, then id (stable on every device). */
export function sortBeats(b: BeatBoardData, beats: Beat[]): Beat[] {
  const lane = new Map(b.lanes.map((l, i) => [l.id, i]));
  return [...beats].sort((x, y) => x.start - y.start || (lane.get(x.laneId) ?? 0) - (lane.get(y.laneId) ?? 0) || (x.id < y.id ? -1 : 1));
}

export function beatsByAct(b: BeatBoardData, filter: (beat: Beat) => boolean = () => true): (ActRange & { beats: Beat[] })[] {
  const ranges = actRanges(b);
  const groups = ranges.map((r) => ({ ...r, beats: [] as Beat[] }));
  for (const beat of sortBeats(b, b.beats.filter(filter))) groups[actIndexAt(b, beat.start)]?.beats.push(beat);
  return groups;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Acts view drop: puts the beat into act `actIndex` at position `index` among `column`
 * (the beats shown in that column, without the moved one) by giving it a time between its new
 * neighbours. When the neighbours share the same time, the column is spread evenly first.
 */
export function dropIntoAct(b: BeatBoardData, beatId: string, actIndex: number, index: number, column: Beat[]): void {
  const beat = b.beats.find((x) => x.id === beatId);
  const r = actRanges(b)[actIndex];
  if (!beat || !r) return;
  const col = column.filter((x) => x.id !== beatId);
  const timeFor = () => {
    const prev = col[index - 1];
    const next = col[index];
    if (prev && next) return next.start - prev.start >= 0.02 ? (prev.start + next.start) / 2 : null;
    if (prev) return Math.min(prev.start + Math.min(2, (r.end - prev.start) / 2), r.end - 0.01);
    if (next) return Math.max(r.start, next.start - Math.min(2, (next.start - r.start) / 2));
    return r.start + Math.min(1, r.act.length / 4);
  };
  let t = timeFor();
  if (t === null || t < r.start || t >= r.end) {
    // No room: spread the column evenly over the act, keeping its order.
    const step = r.act.length / (col.length + 1);
    col.forEach((x, i) => (x.start = round(r.start + step * (i + (i >= index ? 1.5 : 0.5)))));
    t = r.start + step * (index + 0.5);
  }
  beat.start = round(Math.max(r.start, Math.min(t, r.end - 0.01)));
}

/** Changes an act's length; everything after it moves with its end (beats stay in their act). */
export function resizeAct(b: BeatBoardData, actIndex: number, length: number): void {
  const r = actRanges(b)[actIndex];
  if (!r) return;
  const len = Math.max(1, round(length));
  const delta = len - r.act.length;
  if (!delta) return;
  for (const beat of b.beats) {
    if (beat.start >= r.end) beat.start = round(beat.start + delta);
    else if (beat.start >= r.start + len) beat.start = round(Math.max(r.start, r.start + len - 0.5)); // act shrank under the beat
  }
  r.act.length = len;
}

export function addAct(b: BeatBoardData, afterIndex = b.acts.length - 1, length = 20): StoryAct {
  const ranges = actRanges(b);
  const at = afterIndex + 1;
  const boundary = ranges[afterIndex]?.end ?? 0;
  for (const beat of b.beats) if (beat.start >= boundary) beat.start = round(beat.start + length);
  const act: StoryAct = { id: 'a' + uid(), name: `Akt ${b.acts.length + 1}`, color: ACT_COLORS[b.acts.length % ACT_COLORS.length], length };
  b.acts.splice(at, 0, act);
  return act;
}

/** Removes an act; later beats move back, beats inside it go to where it was. */
export function removeAct(b: BeatBoardData, actIndex: number): void {
  if (b.acts.length <= 1) return;
  const r = actRanges(b)[actIndex];
  if (!r) return;
  for (const beat of b.beats) {
    if (beat.start >= r.end) beat.start = round(beat.start - r.act.length);
    else if (beat.start >= r.start) beat.start = r.start;
  }
  b.acts.splice(actIndex, 1);
  dropSequencesOf(b, [r.act.id]);
}

/** Sequences of removed acts go with them, in the same step (D-142); an unknown section stays unknown. */
function dropSequencesOf(b: BeatBoardData, actIds: Iterable<string>): void {
  const gone = new Set(actIds);
  const seq = b.canvas.seq;
  if (seq) for (const id of Object.keys(seq)) if (gone.has(seq[id].a)) delete seq[id];
}

export function addLane(b: BeatBoardData, name = ''): StoryLane {
  const lane: StoryLane = { id: 'l' + uid(), name: name || `Linka ${b.lanes.length + 1}`, color: LANE_COLORS[b.lanes.length % LANE_COLORS.length] };
  b.lanes.push(lane);
  return lane;
}

/**
 * Removes a lane; its beats move to `moveTo` or are deleted (null). Its scenes (D-132) go along to `moveTo`:
 * the lane's id and aliases become the target's aliases (the target keeps its own scene key) – no scene is
 * rewritten; without a target they keep their line's key and show no line (an undo brings it back).
 */
export function removeLane(b: BeatBoardData, laneId: string, moveTo: string | null): void {
  if (b.lanes.length <= 1) return;
  const gone = b.lanes.find((l) => l.id === laneId);
  b.lanes = b.lanes.filter((l) => l.id !== laneId);
  const to = moveTo ? b.lanes.find((l) => l.id === moveTo) : undefined;
  // Only what validation keeps (cleanAka) – an alias over the limit would leave its scenes without a line.
  if (gone && to) to.aka = [...(to.aka ?? [to.id]), gone.id, ...(gone.aka ?? [])].filter((a, i, all) => all.indexOf(a) === i && a.length <= 200 && safeKey(a)).slice(0, AKA_MAX);
  if (moveTo) for (const beat of b.beats) if (beat.laneId === laneId) beat.laneId = moveTo;
  deleteBeats(
    b,
    b.beats.filter((beat) => beat.laneId === laneId).map((beat) => beat.id),
  );
}

/**
 * The one way beats are deleted: removes them with everything that belongs to them outside the
 * beat (canvas position, card type, causal links, further scenes, its place in the chronology and its tags).
 */
export function deleteBeats(b: BeatBoardData, ids: Iterable<string>): void {
  const del = new Set(ids);
  if (!del.size) return;
  b.beats = b.beats.filter((beat) => !del.has(beat.id));
  const { pos, type, scenes, chrono, tags } = b.canvas;
  for (const id of del) {
    if (!safeKey(id)) continue;
    if (tags && hasOwn(tags, id)) delete tags[id];
    if (pos && hasOwn(pos, id)) delete pos[id];
    if (type && hasOwn(type, id)) delete type[id];
    if (scenes && hasOwn(scenes, id)) delete scenes[id];
    if (chrono && hasOwn(chrono, id)) delete chrono[id];
  }
  removeLinksOfBeats(b, del);
}

/** Card type of a beat (no stored type / unknown type = the default). */
export function cardTypeOf(b: BeatBoardData, id: string): CardType {
  const t = b.canvas.type && hasOwn(b.canvas.type, id) ? b.canvas.type[id] : undefined;
  return CARD_TYPES.includes(t as CardType) ? (t as CardType) : DEFAULT_CARD_TYPE;
}

/** Sets the card type of beats; the default type is stored as "no entry". */
export function setCardTypes(b: BeatBoardData, ids: Iterable<string>, t: CardType): void {
  const type = (b.canvas.type ??= {});
  const exist = new Set(b.beats.map((x) => x.id));
  for (const id of ids) {
    if (!safeKey(id) || !exist.has(id)) continue;
    if (t === DEFAULT_CARD_TYPE) delete type[id];
    else type[id] = t;
  }
}

/**
 * Takes the shared Beat Board content from collaborators (or a merge) into the local board IN PLACE
 * (the Beat Board view keeps a reference to it); the local view (mode, zoom, canvas pan) stays.
 */
export function applySharedBoard(dst: BeatBoardData, src: BeatBoardData): void {
  dst.acts = src.acts;
  dst.lanes = src.lanes;
  dst.beats = src.beats;
  dst.canvas = src.canvas;
}

/**
 * The line of a card's main scene when it differs from the card's (D-132: never forced – shown, and put
 * right by one click either way); undefined = the same, no main scene, or a scene without a known line.
 * Only the main scene counts (`Beat.sceneId`), not the further ones (D-112).
 */
export function sceneLineMismatch(b: BeatBoardData, beat: Beat, scenes: readonly { id: string; color?: string }[]): StoryLane | undefined {
  if (!beat.sceneId) return undefined;
  const line = laneOf(b.lanes, scenes.find((s) => s.id === beat.sceneId)?.color);
  return line && line.id !== beat.laneId ? line : undefined;
}

export function newBeat(b: BeatBoardData, laneId: string, start: number, patch: Partial<Beat> = {}): Beat {
  const beat: Beat = { id: 'b' + uid(), title: '', text: '', color: '', laneId, start: round(Math.max(0, start)), length: 4, comments: [], ...patch };
  b.beats.push(beat);
  return beat;
}

// ------------------------------------------------------------------ structure templates

export interface StructureTemplate {
  id: string;
  name: string;
  description: string;
  acts: [string, number][];
  /** [title, start %, length %, description] */
  beats: [string, number, number, string][];
}

export const STRUCTURE_TEMPLATES: StructureTemplate[] = [
  {
    id: 'three',
    name: 'Tři akty',
    description: 'Klasická struktura: expozice, konfrontace, rozuzlení.',
    acts: [
      ['Akt 1 – Expozice', 25],
      ['Akt 2 – Konfrontace', 50],
      ['Akt 3 – Rozuzlení', 25],
    ],
    beats: [
      ['Úvod', 0, 4, 'Svět a hrdina před změnou.'],
      ['Rozvíjející událost', 11, 3, 'Něco naruší hrdinův svět.'],
      ['První zlom', 24, 3, 'Hrdina se rozhodne a vstoupí do příběhu.'],
      ['Střed (Midpoint)', 49, 3, 'Zvrat, který mění cíl nebo sázky.'],
      ['Druhý zlom', 74, 3, 'Nejtěžší chvíle, nová cesta k cíli.'],
      ['Vyvrcholení', 86, 6, 'Rozhodující střet.'],
      ['Rozuzlení', 95, 5, 'Nový stav světa.'],
    ],
  },
  {
    id: 'stc',
    name: 'Save the Cat (15 beatů)',
    description: 'Beat sheet podle Blakea Snydera, akty 1 / 2A / 2B / 3.',
    acts: [
      ['Akt 1', 25],
      ['Akt 2A', 25],
      ['Akt 2B', 25],
      ['Akt 3', 25],
    ],
    beats: [
      ['Úvodní obraz', 0, 1, 'Výchozí stav hrdiny.'],
      ['Vyslovené téma', 4, 1, 'Někdo vysloví, o čem příběh je.'],
      ['Expozice', 1, 9, 'Hrdinův svět, co mu chybí.'],
      ['Katalyzátor', 10, 2, 'Událost, která všechno spustí.'],
      ['Váhání', 12, 12, 'Hrdina pochybuje.'],
      ['Zlom do 2. aktu', 24, 2, 'Hrdina se rozhodne vstoupit do nového světa.'],
      ['B-příběh', 27, 3, 'Vedlejší linka, často vztah.'],
      ['Zábava a hry', 30, 19, 'Slib premisy.'],
      ['Střed (Midpoint)', 50, 2, 'Falešné vítězství nebo porážka, sázky rostou.'],
      ['Padouši se blíží', 52, 16, 'Tlak zvenku i zevnitř.'],
      ['Vše je ztraceno', 68, 2, 'Nejnižší bod.'],
      ['Temná noc duše', 70, 6, 'Hrdina se vyrovnává se ztrátou.'],
      ['Zlom do 3. aktu', 76, 2, 'Řešení se ukáže.'],
      ['Finále', 78, 20, 'Hrdina použije, co se naučil.'],
      ['Závěrečný obraz', 99, 1, 'Opak úvodního obrazu.'],
    ],
  },
  {
    id: 'hero',
    name: 'Hrdinova cesta',
    description: '12 fází podle Christophera Voglera.',
    acts: [
      ['Odloučení', 25],
      ['Zasvěcení', 50],
      ['Návrat', 25],
    ],
    beats: [
      ['Běžný svět', 0, 5, ''],
      ['Volání po dobrodružství', 8, 3, ''],
      ['Odmítnutí volání', 12, 3, ''],
      ['Setkání s mentorem', 17, 4, ''],
      ['Překročení prahu', 23, 2, ''],
      ['Zkoušky, spojenci, nepřátelé', 27, 12, ''],
      ['Přiblížení k nejhlubší jeskyni', 41, 7, ''],
      ['Zkouška ohněm', 50, 5, ''],
      ['Odměna', 58, 10, ''],
      ['Cesta zpět', 76, 6, ''],
      ['Vzkříšení', 85, 8, ''],
      ['Návrat s elixírem', 95, 5, ''],
    ],
  },
  {
    id: 'game',
    name: 'Videohra',
    description: 'Úvod a tutoriál, hlavní herní smyčka, finále.',
    acts: [
      ['Akt 1 – Úvod a tutoriál', 20],
      ['Akt 2 – Hlavní smyčka', 60],
      ['Akt 3 – Finále', 20],
    ],
    beats: [
      ['Úvodní cinematic', 0, 3, 'Svět, hrdina, hlavní otázka.'],
      ['Tutoriál', 4, 10, 'Základní mechaniky.'],
      ['Háček', 16, 3, 'Důvod hrát dál.'],
      ['První boss', 30, 5, ''],
      ['Zvrat uprostřed', 48, 4, 'Nová mechanika nebo odhalení.'],
      ['Druhý boss', 65, 5, ''],
      ['Poslední úroveň', 82, 10, ''],
      ['Závěrečný boss', 92, 5, ''],
      ['Outro cinematic', 97, 3, ''],
    ],
  },
];

/** Replaces the acts with the template's and adds its beats into a "Struktura" lane (other beats stay). */
export function applyTemplate(b: BeatBoardData, tpl: StructureTemplate): StoryLane {
  dropSequencesOf(b, b.acts.map((a) => a.id));
  b.acts = tpl.acts.map(([name, length], i) => ({ id: 'a' + uid(), name, color: ACT_COLORS[i % ACT_COLORS.length], length }));
  const total = totalLength(b);
  let lane = b.lanes.find((l) => l.name === 'Struktura');
  if (!lane) {
    lane = { id: 'l' + uid(), name: 'Struktura', color: '#9a9ca8' };
    b.lanes.unshift(lane);
  }
  for (const [title, startPct, lenPct, text] of tpl.beats) {
    newBeat(b, lane.id, (startPct / 100) * total, { title, text, length: Math.max(0.5, round((lenPct / 100) * total)) });
  }
  return lane;
}

// ------------------------------------------------------------------ the script on the timeline

export interface SceneSpan {
  scene: SceneInfo;
  start: number;
  length: number;
  /** Real runtime position (minutes, 1 page = 1 minute). */
  realStart: number;
  realLength: number;
}

/**
 * Scenes laid along the timeline. Positions follow the script's estimated runtime (1/8 page
 * lengths); when the script is shorter or longer than the timeline, it is scaled to fit, so the
 * scene order lines up with the structure while drafting.
 */
export function scriptTimeline(blocks: Block[], scenes: SceneInfo[], size: PageSize, total: number): SceneSpan[] {
  const lens = scenes.map((s) => sceneEighths(blocks, s, size) / 8);
  const real = lens.reduce((a, x) => a + x, 0);
  const k = real > 0 ? total / real : 1;
  let t = 0;
  return scenes.map((scene, i) => {
    const span = { scene, start: round(t * k), length: round(lens[i] * k), realStart: round(t), realLength: round(lens[i]) };
    t += lens[i];
    return span;
  });
}

/**
 * Where a new scene for `beat` goes in the script: right after the scene of the nearest earlier
 * beat that has a scene, else before the scene of the nearest later beat, else at the end.
 * Returns a block index.
 */
export function sceneInsertIndex(b: BeatBoardData, beat: Beat, scenes: SceneInfo[], blockCount: number): number {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const linked = sortBeats(b, b.beats.filter((x) => x.id !== beat.id && x.sceneId && byId.has(x.sceneId)));
  const before = linked.filter((x) => x.start <= beat.start);
  if (before.length) return byId.get(before[before.length - 1].sceneId!)!.end;
  const after = linked.find((x) => x.start > beat.start);
  if (after) return byId.get(after.sceneId!)!.start;
  return blockCount;
}
