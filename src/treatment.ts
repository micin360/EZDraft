/**
 * Treatment of the Beat Board (#268): the acts, sequences and the beats' synopses as readable prose – shown as
 * the board's fourth view and exported (with the story bible: characters, places and story lines) as plain
 * text or a paginated PDF (printpages.ts, the system print dialog → "Uložit jako PDF").
 *
 * Built like the outline (outline.ts, D-141): the same order (acts, sequences, story order), the same
 * synopsis (the card's text, an empty card the synopsis of its first scene) and without cards of the type
 * Poznámka. Nothing in the project is ever changed here.
 */
import type { Beat, BeatBoardData, BibleEntity, Block, Project } from './types';
import { appendCited, CiteCollector, citedSources, type CitedSources } from './textrefs';
import { laneOf } from './types';
import { beatsByAct, cardTypeOf, sortBeats } from './story';
import { cardEntities, hasLine } from './beattags';
import { groupBySequence, seqRanges } from './sequences';
import { beatSynopsis, synopsisChunks } from './outline';
import type { SceneInfo } from './scenes';
import type { PageDoc } from './printpages';

export interface TreatmentOptions {
  /** The treatment itself: acts, sequences and the beats as prose. */
  beats: boolean;
  /** The Bible's characters (name, category, description, the beats they are tagged in). */
  characters: boolean;
  /** The Bible's places. */
  places: boolean;
  /** The story lines with their beats. */
  lines: boolean;
  /** The lines' colours (PDF: a swatch and a strip at each beat; text: the colour's code). */
  colors: boolean;
}

export const DEFAULT_TREATMENT: TreatmentOptions = { beats: true, characters: true, places: true, lines: true, colors: true };

/** The export dialog's choices, remembered on the device (localStorage). */
export type TreatmentPrefs = TreatmentOptions & { format: 'pdf' | 'txt' };

const OPTION_KEYS = ['beats', 'characters', 'places', 'lines', 'colors'] as const;

/** Reads the remembered choices; anything missing or malformed falls back to the defaults. */
export function readTreatmentPrefs(raw: string | null): TreatmentPrefs {
  const d: TreatmentPrefs = { format: 'pdf', ...DEFAULT_TREATMENT };
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '{}');
  } catch {
    return d;
  }
  if (!v || typeof v !== 'object') return d;
  const o = v as Record<string, unknown>;
  const out: TreatmentPrefs = { ...d, format: o.format === 'txt' ? 'txt' : 'pdf' };
  for (const k of OPTION_KEYS) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  return out;
}

/** Nothing chosen = nothing to export. */
export const hasContent = (o: TreatmentOptions) => o.beats || o.characters || o.places || o.lines;

export interface TreatmentBeat {
  id: string;
  title: string;
  /** As it reads (citations written out from their sources – D-194). */
  synopsis: string;
  /** The synopsis with its citation marks (shown as labels on screen); absent = none. */
  marked?: string;
  /** The colour of the beat's main line (#rrggbb or whatever the line has); '' = none. */
  color: string;
}

export interface TreatmentSequence {
  /** Sequence heading; null = beats directly under the act. */
  name: string | null;
  beats: TreatmentBeat[];
}

export interface TreatmentAct {
  name: string;
  sequences: TreatmentSequence[];
}

export interface TreatmentEntity {
  name: string;
  category: string;
  description: string;
  /** Titles of the beats tagged with it (story order). */
  beats: string[];
}

export interface TreatmentLine {
  name: string;
  color: string;
  /** Titles of its beats (main or further line), in story order. */
  beats: string[];
}

export interface Treatment {
  title: string;
  acts: TreatmentAct[];
  beatCount: number;
  characters: TreatmentEntity[];
  places: TreatmentEntity[];
  lines: TreatmentLine[];
  /** Sources cited by part (D-194): ids and how many citations lead to a missing source. */
  cites?: Record<CitePart, { refs: string[]; missing: number }>;
  /** The research the citations come from (formats the list of sources). */
  research?: Pick<Project, 'research'>;
}

type CitePart = 'beats' | 'characters' | 'places';

export interface TreatmentInput {
  title: string;
  board: BeatBoardData;
  blocks: readonly Block[];
  /** Must come from the same `blocks`. */
  scenes: readonly SceneInfo[];
  entities: readonly BibleEntity[];
  /** Only the beats whose main line this is (the board's lane filter); none = all. */
  laneId?: string;
  /** Citations of research sources in the texts (#286, D-194); none = the texts as they are. */
  research?: Pick<Project, 'research'>;
}

/** Characters of a piece of a beat's title in the PDF (a piece is never split across pages). */
const TITLE_MAX = 300;

const clean = (s: string) => s.replace(/\r\n?/g, '\n').trim();
const oneLine = (s: string) => clean(s).replace(/\s*\n\s*/g, ' ');
const titleOf = (b: Beat) => oneLine(b.title) || 'Bez názvu';

/** The treatment of a board (pure). */
export function buildTreatment(inp: TreatmentInput): Treatment {
  const { board } = inp;
  const sceneById = new Map(inp.scenes.map((s) => [s.id, s]));
  const story = (b: Beat) => cardTypeOf(board, b.id) !== 'note';
  // The lane filter as in the board's other views (#195): the card's main line.
  const shown = (b: Beat) => story(b) && (!inp.laneId || b.laneId === inp.laneId);
  const ranges = seqRanges(board);
  let beatCount = 0;
  // Citations (D-194): written out from their sources now, counted per part (the export's options choose parts).
  const research = inp.research;
  const cols = research ? { beats: new CiteCollector(research), characters: new CiteCollector(research), places: new CiteCollector(research) } : null;
  const read = (part: CitePart, text: string) => (cols ? cols[part].text(text) : text);
  const acts = beatsByAct(board, shown).map(({ act, index, beats }) => {
    beatCount += beats.length;
    const sequences = groupBySequence(board, index, beats, ranges).map((g) => ({
      name: g.name,
      beats: g.beats.map((b) => {
        const raw = beatSynopsis(board, b, inp.blocks, sceneById);
        const synopsis = read('beats', raw);
        return { id: b.id, title: oneLine(b.title), synopsis, ...(synopsis !== raw ? { marked: raw } : {}), color: laneOf(board.lanes, b.laneId)?.color ?? '' };
      }),
    }));
    return { name: clean(act.name) || 'Akt', sequences };
  });
  const storyBeats = sortBeats(board, board.beats.filter(story));
  const entity = (e: BibleEntity): TreatmentEntity => ({
    name: oneLine(e.name) || 'Bez názvu',
    category: oneLine(e.category),
    description: clean(read(e.kind === 'character' ? 'characters' : 'places', e.description)),
    beats: storyBeats.filter((b) => cardEntities(board, b, inp.entities).some((x) => x.id === e.id)).map(titleOf),
  });
  return {
    title: oneLine(inp.title) || 'Bez názvu',
    acts,
    beatCount,
    characters: inp.entities.filter((e) => e.kind === 'character').map(entity),
    places: inp.entities.filter((e) => e.kind === 'location').map(entity),
    lines: board.lanes.map((l) => ({ name: oneLine(l.name) || 'Linka', color: l.color, beats: storyBeats.filter((b) => hasLine(board, b, l.id)).map(titleOf) })),
    ...(cols && research
      ? {
          research,
          cites: {
            beats: { refs: cols.beats.refs, missing: cols.beats.missing },
            characters: { refs: cols.characters.refs, missing: cols.characters.missing },
            places: { refs: cols.places.refs, missing: cols.places.missing },
          },
        }
      : {}),
  };
}

const partsOf = (o: TreatmentOptions): CitePart[] => [...(o.beats ? (['beats'] as const) : []), ...(o.characters ? (['characters'] as const) : []), ...(o.places ? (['places'] as const) : [])];

/** The sources cited in the parts the export has (D-194); null = none. */
export function treatmentSources(t: Treatment, o: TreatmentOptions): CitedSources | null {
  if (!t.cites || !t.research) return null;
  return citedSources(t.research, partsOf(o).flatMap((k) => t.cites![k].refs));
}

/** How many citations of the exported parts lead to a missing source (left out – the export says so). */
export const treatmentMissing = (t: Treatment, o: TreatmentOptions): number => (t.cites ? partsOf(o).reduce((n, k) => n + t.cites![k].missing, 0) : 0);

/**
 * A beat as a sentence of prose: „Title. Synopsis“ – no full stop added after a title that already ends with
 * a punctuation mark; an empty title = the synopsis alone.
 */
export function proseLead(title: string): string {
  const t = title.trim();
  if (!t) return '';
  return /[.!?…:;]$/.test(t) ? t : `${t}.`;
}

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

/** A beat as one paragraph of plain text. */
export function beatProse(b: TreatmentBeat): string {
  return [proseLead(b.title), b.synopsis].filter(Boolean).join(' ') || 'Bez názvu.';
}

const underline = (s: string, c: string) => [s, c.repeat(s.length)];

/** The treatment as plain text (lines end with \n). */
export function treatmentText(t: Treatment, o: TreatmentOptions): string {
  const out: string[] = [];
  out.push(...underline(`${t.title} – ${o.beats ? 'treatment' : 'bible příběhu'}`, '='), '');
  if (o.beats) {
    if (!t.beatCount) out.push('Beat Board je prázdný.', '');
    else
      for (const a of t.acts) {
        const beats = a.sequences.some((s) => s.beats.length);
        if (!beats) continue;
        out.push(...underline(a.name.toUpperCase(), '-'), '');
        for (const s of a.sequences) {
          if (!s.beats.length) continue;
          if (s.name !== null) out.push(`[${s.name || 'Bez názvu'}]`, '');
          for (const b of s.beats) out.push(beatProse(b), '');
        }
      }
  }
  const entities = (head: string, list: TreatmentEntity[], none: string) => {
    out.push(...underline(head.toUpperCase(), '-'), '');
    if (!list.length) out.push(none, '');
    for (const e of list) {
      out.push(e.category ? `${e.name} (${e.category})` : e.name);
      if (e.description) out.push(e.description.split('\n').map((l) => (l ? `  ${l}` : '')).join('\n'));
      if (e.beats.length) out.push(`  Beaty: ${e.beats.join(', ')}`);
      out.push('');
    }
  };
  if (o.characters) entities('Postavy', t.characters, 'Bible nemá žádné postavy.');
  if (o.places) entities('Místa', t.places, 'Bible nemá žádná místa.');
  if (o.lines) {
    out.push(...underline('DĚJOVÉ LINKY', '-'), '');
    for (const l of t.lines) {
      out.push(`${l.name}${o.colors && l.color ? ` (${l.color})` : ''} – ${plural(l.beats.length, 'beat', 'beaty', 'beatů')}`);
      l.beats.forEach((b, i) => out.push(`  ${i + 1}. ${b}`));
      out.push('');
    }
  }
  const src = treatmentSources(t, o);
  if (src) {
    out.push(...underline(src.title.toUpperCase(), '-'), '');
    for (const e of src.entries) out.push(e.map((r) => r.t).join(''), '');
  }
  return out.join('\n').replace(/\n+$/, '\n');
}

// ------------------------------------------------------------------ DOM (view and PDF)

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A safe CSS colour (#rgb / #rrggbb), else ''. */
export function safeColor(c: string): string {
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c.trim()) ? c.trim() : '';
}

/** A beat's paragraph: the title bold at the start, then the synopsis. `strip` = the line's colour at its side. */
export function beatParagraph(b: TreatmentBeat, strip: boolean, text = b.synopsis, research?: Pick<Project, 'research'>): HTMLElement {
  const p = h('p', 'tr-beat');
  p.dataset.id = b.id;
  const lead = proseLead(b.title);
  if (lead) p.append(h('strong', 'tr-lead', lead));
  // On screen the citations are labels (D-194): the synopsis with its marks.
  if (research && b.marked && text === b.synopsis) {
    if (lead) p.append(' ');
    appendCited(p, research, b.marked);
  } else if (text) p.append(document.createTextNode(lead ? ` ${text}` : text));
  if (!lead && !text) p.append(h('strong', 'tr-lead', 'Bez názvu.'));
  const c = strip ? safeColor(b.color) : '';
  if (c) {
    p.classList.add('tr-strip');
    p.style.borderLeftColor = c;
  }
  return p;
}

/** The treatment as page blocks for printpages.ts (headings stay with the item under them). */
export function treatmentDocs(t: Treatment, o: TreatmentOptions): PageDoc[] {
  const first = h('header', 'sr-head');
  const top = h('div', 'sr-head-top');
  const left = h('div');
  left.append(h('div', 'sr-project', t.title), h('div', 'sr-kind', o.beats ? 'Treatment' : 'Bible příběhu'));
  top.append(left);
  const facts = h('div', 'sr-facts');
  const rows: [string, string][] = [];
  if (o.beats) rows.push(['Beaty', String(t.beatCount)]);
  if (o.characters) rows.push(['Postavy', String(t.characters.length)]);
  if (o.places) rows.push(['Místa', String(t.places.length)]);
  if (o.lines) rows.push(['Linky', String(t.lines.length)]);
  for (const [k, v] of rows) {
    const f = h('div', 'sr-fact');
    f.append(h('span', 'sr-fact-k', k), h('span', 'sr-fact-v', v));
    facts.append(f);
  }
  first.append(top, facts);
  const cont = () => {
    const c = h('header', 'sr-head sr-head-cont');
    c.append(h('span', 'sr-project', t.title), h('span', '', `${o.beats ? 'Treatment' : 'Bible příběhu'} – pokračování`));
    return c;
  };

  const blocks: HTMLElement[] = [];
  /** A heading waits for the first item under it (one block – never alone at a page's bottom). */
  let pending: HTMLElement | null = null;
  const head = (el: HTMLElement) => {
    if (!pending) pending = h('div', 'tr-block');
    pending.append(el);
  };
  const put = (el: HTMLElement) => {
    if (pending) {
      pending.append(el);
      blocks.push(pending);
      pending = null;
    } else blocks.push(el);
  };
  /** Long text in pieces that fit on a page; the first one with `lead`. */
  const pieces = (lead: HTMLElement, text: string, cls: string) => {
    const [one, ...more] = synopsisChunks(text);
    if (one) lead.append(h('div', cls, one));
    put(lead);
    for (const m of more) put(h('div', `${cls} tr-cont`, m));
  };

  if (o.beats) {
    if (!t.beatCount) put(h('div', 'sr-empty', 'Beat Board je prázdný.'));
    for (const a of t.acts) {
      if (!a.sequences.some((s) => s.beats.length)) continue;
      head(h('h3', 'tr-act', a.name));
      for (const s of a.sequences) {
        if (!s.beats.length) continue;
        if (s.name !== null) head(h('h4', 'tr-seq', s.name || 'Bez názvu'));
        for (const b of s.beats) {
          const strip = (el: HTMLElement) => {
            const c = o.colors ? safeColor(b.color) : '';
            if (c) {
              el.classList.add('tr-strip');
              el.style.borderLeftColor = c;
            }
            return el;
          };
          const [one, ...more] = synopsisChunks(b.synopsis);
          // A very long title: in bold pieces that each fit on a page (never cut off); the last ends the sentence.
          const titles = synopsisChunks(b.title, TITLE_MAX, 1);
          for (const piece of titles.slice(0, -1)) {
            const c = strip(h('p', 'tr-beat tr-cont'));
            c.append(h('strong', 'tr-lead', piece));
            put(c);
          }
          put(beatParagraph({ ...b, title: titles[titles.length - 1] ?? '' }, o.colors, one ?? ''));
          for (const m of more) put(strip(h('p', 'tr-beat tr-cont', m)));
        }
      }
    }
  }
  const entities = (title: string, list: TreatmentEntity[], none: string) => {
    head(h('h3', 'tr-act', title));
    if (!list.length) put(h('div', 'tr-none', none));
    for (const e of list) {
      const el = h('div', 'tr-ent');
      const name = h('div', 'tr-ent-name', e.name);
      if (e.category) name.append(h('span', 'tr-ent-cat', ` · ${e.category}`));
      el.append(name);
      // The list of beats in pieces too (a main character may have hundreds – never cut off by the page).
      const [first, ...rest] = e.beats.length ? synopsisChunks(`Beaty: ${e.beats.join(', ')}`) : [];
      if (first) el.append(h('div', 'tr-ent-beats', first));
      const desc = synopsisChunks(e.description);
      if (!rest.length) {
        pieces(el, e.description, 'tr-desc');
        continue;
      }
      put(el);
      for (const r of rest) put(h('div', 'tr-ent-beats tr-cont', r));
      for (const d of desc) put(h('div', 'tr-desc tr-cont', d));
    }
  };
  if (o.characters) entities('Postavy', t.characters, 'Bible nemá žádné postavy.');
  if (o.places) entities('Místa', t.places, 'Bible nemá žádná místa.');
  if (o.lines) {
    head(h('h3', 'tr-act', 'Dějové linky'));
    for (const l of t.lines) {
      const el = h('div', 'tr-line');
      const name = h('div', 'tr-ent-name');
      const c = o.colors ? safeColor(l.color) : '';
      if (c) {
        const sw = h('span', 'tr-swatch');
        sw.style.background = c;
        name.append(sw);
      }
      name.append(document.createTextNode(l.name), h('span', 'tr-ent-cat', ` · ${plural(l.beats.length, 'beat', 'beaty', 'beatů')}`));
      el.append(name);
      pieces(el, l.beats.map((b, i) => `${i + 1}. ${b}`).join('\n'), 'tr-desc');
    }
  }
  const src = treatmentSources(t, o);
  if (src) {
    head(h('h3', 'tr-act', src.title));
    for (const e of src.entries) {
      const el = h('div', 'tr-desc tr-src');
      for (const r of e) el.append(r.i ? h('i', '', r.t) : document.createTextNode(r.t));
      put(el);
    }
  }
  if (pending) blocks.push(pending);
  if (!blocks.length) blocks.push(h('div', 'sr-empty', 'Nic k exportu.'));
  return [{ first, cont, blocks }];
}
