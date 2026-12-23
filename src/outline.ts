/**
 * Outline export of the Beat Board (#252, D-141): a document with the acts, sequences, beat titles,
 * synopses and the script page on which each beat begins – as plain text or as a paginated PDF
 * (printpages.ts, the system print dialog → "Uložit jako PDF").
 *
 * Sequences (named sections of an act, D-142, sequences.ts) give headings inside their act, with their
 * cards under them; cards outside any sequence sit directly under the act. Nothing in the project is ever
 * changed here.
 *
 * The tags of a card (#256, D-143) – role, story value, further lines, Bible characters and places – are a
 * line under its facts when „Štítky“ is on (#259, on by default).
 */
import type { Beat, BeatBoardData, BibleEntity, Block, Project } from './types';
import { laneOf, pageGeometry } from './types';
import { beatsByAct, cardTypeOf, fmtMin } from './story';
import { scenesOfBeat } from './beatscenes';
import { cardEntities, extraLines, roleLabel, tagsOf, valueLabel } from './beattags';
import { groupBySequence, seqRanges } from './sequences';
import { pageRules } from './paginate';
import { lastPageNumber, pageLabel, pagesOf } from './pagelock';
import type { SceneInfo } from './scenes';
import type { PageDoc } from './printpages';
import { CiteCollector, type CitedSources } from './textrefs';

export interface OutlineOptions {
  /** Include cards of the type Poznámka (not story beats). */
  notes: boolean;
  /** Show the beat's story line. */
  lanes: boolean;
  /** Show the card's tags (role, value, further lines, characters and places; #259). */
  tags: boolean;
}

export const DEFAULT_OUTLINE: OutlineOptions = { notes: false, lanes: true, tags: true };

/** The export dialog's choices, remembered on the device (localStorage). */
export type OutlinePrefs = OutlineOptions & { format: 'pdf' | 'txt' };

/** Reads the remembered choices; anything missing or malformed falls back to the defaults. */
export function readOutlinePrefs(raw: string | null): OutlinePrefs {
  const d: OutlinePrefs = { format: 'pdf', lanes: DEFAULT_OUTLINE.lanes, notes: DEFAULT_OUTLINE.notes, tags: DEFAULT_OUTLINE.tags };
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '{}');
  } catch {
    return d;
  }
  if (!v || typeof v !== 'object') return d;
  const o = v as Record<string, unknown>;
  return {
    format: o.format === 'txt' ? 'txt' : 'pdf',
    lanes: typeof o.lanes === 'boolean' ? o.lanes : d.lanes,
    notes: typeof o.notes === 'boolean' ? o.notes : d.notes,
    // Remembered before #259: missing = on (the default).
    tags: typeof o.tags === 'boolean' ? o.tags : d.tags,
  };
}

export interface OutlineBeat {
  id: string;
  title: string;
  /** The card's text; when empty, the synopsis of its first scene in the script. */
  synopsis: string;
  /** Script page on which the beat's first scene (in script order) begins; null = no scene. */
  page: number | null;
  /** That page's label when the pages are locked (#345, „12A“); absent = its number. */
  pageLabel?: string;
  /** Label of that scene („12“, „12A“); '' = no scene. */
  scene: string;
  lane: string;
  /** „Střed · hodnota ± (smíšená) · další linky: B-linka · postavy: Petr · místa: Byt“; '' = none or off. */
  tags: string;
}

export interface OutlineSequence {
  /** Sequence heading; null = beats directly under the act (no sequence). */
  name: string | null;
  beats: OutlineBeat[];
}

export interface OutlineAct {
  name: string;
  start: number;
  end: number;
  sequences: OutlineSequence[];
}

export interface Outline {
  title: string;
  acts: OutlineAct[];
  /** Beats listed. */
  beatCount: number;
  /** Pages of the script (0 = empty script). */
  pageCount: number;
  /** A TV season's outline (#361, D-180): episodes, no script – no minutes, pages or scenes. */
  season?: true;
  /** The sources cited in the cards' texts (#286, D-194) for the end of the export; absent = none. */
  sources?: CitedSources;
  /** Citations leading to a missing source (left out – the export says so). */
  missing?: number;
}

/** Characters of a synopsis piece in the PDF (a piece is never split across pages). */
const CHUNK_MAX = 1200;
/** Lines of a synopsis piece in the PDF (a list of short lines must fit on a page too). */
const CHUNK_LINES = 15;
/** Characters of a beat title in the PDF heading; the rest continues as the first piece below it. */
const TITLE_MAX = 300;

const clean = (s: string) => s.replace(/\r\n?/g, '\n').trim();
/** A title on one line (a Fountain title page may have several). */
const oneLine = (s: string) => clean(s).replace(/\s*\n\s*/g, ' ');

/** The tags of a card as one line for the outline (only the parts there are; names on one line). */
export function outlineTags(b: BeatBoardData, beat: Beat, entities: readonly BibleEntity[]): string {
  const t = tagsOf(b, beat.id);
  if (!t) return '';
  const name = (s: string, none: string) => oneLine(s) || none;
  const ents = cardEntities(b, beat, entities);
  const list = (kind: BibleEntity['kind']) => ents.filter((x) => x.kind === kind).map((x) => name(x.name, 'Bez názvu')).join(', ');
  const lines = extraLines(b, beat).map((l) => name(l.name, 'Linka')).join(', ');
  const chars = list('character');
  const places = list('location');
  return [roleLabel(t.r), valueLabel(t.v), lines && `další linky: ${lines}`, chars && `postavy: ${chars}`, places && `místa: ${places}`].filter(Boolean).join(' · ');
}

/**
 * The synopsis of a card: its text; an empty card the synopsis of its first scene (in script order) that has
 * one (D-141). Also the treatment's prose (#268).
 */
export function beatSynopsis(board: BeatBoardData, beat: Beat, blocks: readonly Block[], sceneById: ReadonlyMap<string, SceneInfo>): string {
  const own = clean(beat.text);
  if (own) return own;
  for (const s of [...scenesOfBeat(board, beat)].map((id) => sceneById.get(id)).filter((x): x is SceneInfo => !!x).sort((a, b) => a.start - b.start)) {
    const fromScene = clean(blocks[s.start]?.synopsis ?? '');
    if (fromScene) return fromScene;
  }
  return '';
}

/** The outline of a project (pure). `scenes` must come from the same `blocks`. */
export function buildOutline(p: Project, scenes: readonly SceneInfo[], opts: OutlineOptions = DEFAULT_OUTLINE): Outline {
  const board = p.beatBoard;
  const blocks: Block[] = p.blocks;
  const hasText = blocks.some((b) => b.type !== 'note' && b.text.trim()); // working notes are no text (D-165)
  // Always paginated (an empty heading still starts on page 1); the page count says 0 for an empty script.
  // Locked pages (#345): their labels („12A“) and the last page number.
  const pag = pagesOf(p, blocks, pageGeometry(p), pageRules(p));
  const sceneById = new Map(scenes.map((s) => [s.id, s]));
  // Citations of research sources (D-194): written out from their sources now, listed at the end.
  const cites = new CiteCollector(p);

  const item = (beat: Beat): OutlineBeat => {
    // The scene that comes first in the script (a card may cover several, in any order).
    let first: SceneInfo | undefined;
    for (const id of scenesOfBeat(board, beat)) {
      const s = sceneById.get(id);
      if (s && (!first || s.start < first.start)) first = s;
    }
    const synopsis = cites.text(beatSynopsis(board, beat, blocks, sceneById));
    return {
      id: beat.id,
      title: oneLine(beat.title),
      synopsis,
      page: first ? (pag.blockPage[first.start] ?? null) : null,
      ...(first && pag.labels ? { pageLabel: pageLabel(pag, pag.blockPage[first.start] ?? 1) } : {}),
      scene: first?.label ?? '',
      lane: opts.lanes ? (laneOf(board.lanes, beat.laneId)?.name ?? '') : '',
      tags: opts.tags ? outlineTags(board, beat, p.bible.entities) : '',
    };
  };

  let beatCount = 0;
  const ranges = seqRanges(board);
  const acts: OutlineAct[] = beatsByAct(board, (b) => opts.notes || cardTypeOf(board, b.id) !== 'note').map(({ act, index, start, end, beats }) => {
    beatCount += beats.length;
    const sequences = groupBySequence(board, index, beats, ranges).map((g) => ({ name: g.name, beats: g.beats.map(item) }));
    return { name: clean(act.name) || 'Akt', start, end, sequences };
  });
  const sources = cites.sources();
  return {
    title: oneLine(p.meta.title) || 'Bez názvu',
    acts,
    beatCount,
    pageCount: hasText ? lastPageNumber(pag) : 0,
    ...(sources ? { sources } : {}),
    ...(cites.missing ? { missing: cites.missing } : {}),
    ...(p.season ? { season: true as const } : {}),
  };
}

/** „str. 3 · sc. 2 · A-linka“ (only the parts there are). */
export function beatFacts(b: OutlineBeat, season = false): string {
  if (season) return b.lane;
  return [b.scene ? `str. ${b.pageLabel ?? b.page ?? '?'}` : 'bez scény', b.scene ? `sc. ${b.scene}` : '', b.lane].filter(Boolean).join(' · ');
}

const actSpan = (a: OutlineAct) => `${fmtMin(a.start)}–${fmtMin(a.end)} min`;
const indent = (s: string, pad: string) => s.split('\n').map((l) => (l ? pad + l : '')).join('\n');

/** The outline as plain text (lines end with \n). */
export function outlineText(o: Outline): string {
  const out: string[] = [];
  const head = `${o.title} – osnova`;
  out.push(head, '='.repeat(head.length), o.season ? `Epizod: ${o.acts.length} · Beatů: ${o.beatCount}` : `Beatů: ${o.beatCount} · Stran scénáře: ${o.pageCount}`, '');
  if (!o.beatCount) out.push('Beat Board je prázdný.', '');
  for (const a of o.acts) {
    const t = o.season ? a.name.toUpperCase() : `${a.name.toUpperCase()} (${actSpan(a)})`;
    out.push(t, '-'.repeat(t.length), '');
    if (!a.sequences.length) out.push('  (bez beatů)', '');
    for (const s of a.sequences) {
      if (s.name !== null) out.push(`  SEKVENCE: ${s.name || 'Bez názvu'}`, '');
      const pad = s.name !== null ? '    ' : '  ';
      for (const b of s.beats) {
        const facts = beatFacts(b, !!o.season);
        out.push(`${pad}• ${b.title || 'Bez názvu'}${facts ? ` (${facts})` : ''}`);
        if (b.tags) out.push(`${pad}  [${b.tags}]`);
        if (b.synopsis) out.push(indent(b.synopsis, `${pad}  `));
        out.push('');
      }
    }
  }
  if (o.sources) {
    const t = o.sources.title.toUpperCase();
    out.push(t, '-'.repeat(t.length), '');
    for (const e of o.sources.entries) out.push(e.map((r) => r.t).join(''), '');
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

// ------------------------------------------------------------------ PDF (DOM)

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * Splits a synopsis into pieces that each fit on a page (a piece is never split across pages): paragraphs,
 * then at most `maxLines` lines and `max` characters a piece – cut at a space, never inside a character.
 */
export function synopsisChunks(text: string, max = CHUNK_MAX, maxLines = CHUNK_LINES): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const lines = para.trim().split('\n');
    for (let i = 0; i < lines.length; i += maxLines) {
      let rest = lines.slice(i, i + maxLines).join('\n').trim();
      while (rest.length > max) {
        const cut = rest.lastIndexOf(' ', max);
        let at = cut > max / 2 ? cut : max;
        // Never between the two halves of a character outside the BMP (an emoji).
        const c = rest.charCodeAt(at - 1);
        if (c >= 0xd800 && c <= 0xdbff) at--;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) out.push(rest);
    }
  }
  return out;
}

/** The beat as page blocks: title, page, scene and the first piece of the synopsis, then the rest. */
function beatEls(b: OutlineBeat, cls: string, season = false): HTMLElement[] {
  const el = h('div', cls);
  const row = h('div', 'ol-row');
  // A very long title: its rest goes on as the first piece below (never cut off by the page).
  const [title, ...titleRest] = synopsisChunks(b.title, TITLE_MAX, 1);
  row.append(h('span', 'ol-title', title || 'Bez názvu'));
  if (!season) row.append(h('span', 'ol-page', b.scene && b.page !== null ? `str. ${b.pageLabel ?? b.page}` : '—'));
  el.append(row);
  const meta = season ? b.lane : [b.scene ? `scéna ${b.scene}` : 'bez scény', b.lane].filter(Boolean).join(' · ');
  if (meta) el.append(h('div', 'ol-meta', meta));
  if (b.tags) el.append(h('div', 'ol-tags', b.tags));
  const [syn, ...more] = [...(titleRest.length ? [`…${titleRest.join(' ')}`] : []), ...synopsisChunks(b.synopsis)];
  if (syn) el.append(h('div', 'ol-syn', syn));
  return [el, ...more.map((t) => {
    const m = h('div', `${cls} ol-cont`);
    m.append(h('div', 'ol-syn', t));
    return m;
  })];
}

/**
 * The outline as page blocks for printpages.ts. A heading is kept on the same page as the first item
 * under it (one block), so no act or sequence heading stays alone at the bottom of a page.
 */
export function outlineDocs(o: Outline): PageDoc[] {
  const first = h('header', 'sr-head');
  const top = h('div', 'sr-head-top');
  const left = h('div');
  left.append(h('div', 'sr-project', o.title), h('div', 'sr-kind', 'Osnova (Beat Board)'));
  top.append(left);
  const facts = h('div', 'sr-facts');
  for (const [k, v] of o.season
    ? [
        ['Epizody', String(o.acts.length)],
        ['Beaty', String(o.beatCount)],
      ]
    : [
        ['Akty', String(o.acts.length)],
        ['Beaty', String(o.beatCount)],
        ['Stran scénáře', String(o.pageCount)],
      ]) {
    const f = h('div', 'sr-fact');
    f.append(h('span', 'sr-fact-k', k), h('span', 'sr-fact-v', v));
    facts.append(f);
  }
  first.append(top, facts);
  const cont = () => {
    const c = h('header', 'sr-head sr-head-cont');
    c.append(h('span', 'sr-project', o.title), h('span', '', 'Osnova – pokračování'));
    return c;
  };

  const blocks: HTMLElement[] = [];
  if (!o.beatCount) blocks.push(h('div', 'sr-empty', 'Beat Board je prázdný.'));
  for (const a of o.acts) {
    // Act heading + its first item (sequence heading and / or beat) = one block.
    let pending: HTMLElement | null = h('div', 'ol-block');
    pending.append(h('h3', 'ol-act', o.season ? a.name : `${a.name} · ${actSpan(a)}`));
    const put = (el: HTMLElement) => {
      if (pending) {
        pending.append(el);
        blocks.push(pending);
        pending = null;
      } else blocks.push(el);
    };
    if (!a.sequences.length) put(h('div', 'ol-none', 'Bez beatů'));
    for (const s of a.sequences) {
      const els = s.beats.flatMap((b) => beatEls(b, s.name !== null ? 'ol-beat ol-in' : 'ol-beat', !!o.season));
      if (s.name !== null) {
        // Sequence heading + the start of its first beat = one block.
        const seq = h('div', 'ol-block');
        seq.append(h('h4', 'ol-seq', s.name || 'Bez názvu'));
        const firstEl = els.shift();
        if (firstEl) seq.append(firstEl);
        put(seq);
      }
      for (const e of els) put(e);
    }
  }
  if (o.sources) {
    // The list of sources (D-194): its heading with the first entry, never alone at a page's bottom.
    const [one, ...more] = o.sources.entries;
    const entry = (e: typeof one) => {
      const el = h('div', 'ol-syn ol-src');
      for (const r of e) el.append(r.i ? h('i', '', r.t) : document.createTextNode(r.t));
      return el;
    };
    const head = h('div', 'ol-block');
    head.append(h('h3', 'ol-act', o.sources.title), entry(one));
    blocks.push(head, ...more.map(entry));
  }
  return [{ first, cont, blocks }];
}
