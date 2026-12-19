/**
 * Outline export of the Beat Board (#252, D-141): a document with the acts, sequences, beat titles,
 * synopses and the script page on which each beat begins – as plain text or as a paginated PDF
 * (printpages.ts, the system print dialog → "Uložit jako PDF").
 *
 * Sequences (named sections of an act) are not in the data model yet: until they are, every act has one
 * section without a heading and its beats sit directly under the act. Nothing in the project is ever
 * changed here.
 */
import type { Beat, Block, Project } from './types';
import { laneOf } from './types';
import { beatsByAct, cardTypeOf, fmtMin } from './story';
import { scenesOfBeat } from './beatscenes';
import { paginate } from './paginate';
import type { SceneInfo } from './scenes';
import type { PageDoc } from './printpages';

export interface OutlineOptions {
  /** Include cards of the type Poznámka (not story beats). */
  notes: boolean;
  /** Show the beat's story line. */
  lanes: boolean;
}

export const DEFAULT_OUTLINE: OutlineOptions = { notes: false, lanes: true };

/** The export dialog's choices, remembered on the device (localStorage). */
export type OutlinePrefs = OutlineOptions & { format: 'pdf' | 'txt' };

/** Reads the remembered choices; anything missing or malformed falls back to the defaults. */
export function readOutlinePrefs(raw: string | null): OutlinePrefs {
  const d: OutlinePrefs = { format: 'pdf', lanes: DEFAULT_OUTLINE.lanes, notes: DEFAULT_OUTLINE.notes };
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
  };
}

export interface OutlineBeat {
  id: string;
  title: string;
  /** The card's text; when empty, the synopsis of its first scene in the script. */
  synopsis: string;
  /** Script page on which the beat's first scene (in script order) begins; null = no scene. */
  page: number | null;
  /** Label of that scene („12“, „12A“); '' = no scene. */
  scene: string;
  lane: string;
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
}

/** Characters of a synopsis piece in the PDF (a piece is never split across pages). */
const CHUNK_MAX = 1200;

const clean = (s: string) => s.replace(/\r\n?/g, '\n').trim();

/** The outline of a project (pure). `scenes` must come from the same `blocks`. */
export function buildOutline(p: Project, scenes: readonly SceneInfo[], opts: OutlineOptions = DEFAULT_OUTLINE): Outline {
  const board = p.beatBoard;
  const blocks: Block[] = p.blocks;
  const hasText = blocks.some((b) => b.text.trim());
  const pag = hasText ? paginate(blocks, p.pageSize) : null;
  const sceneById = new Map(scenes.map((s) => [s.id, s]));

  const item = (beat: Beat): OutlineBeat => {
    // The scene that comes first in the script (a card may cover several, in any order).
    let first: SceneInfo | undefined;
    for (const id of scenesOfBeat(board, beat)) {
      const s = sceneById.get(id);
      if (s && (!first || s.start < first.start)) first = s;
    }
    const own = clean(beat.text);
    const synopsis = own || clean((first && blocks[first.start]?.synopsis) || '');
    return {
      id: beat.id,
      title: clean(beat.title).replace(/\s*\n\s*/g, ' '),
      synopsis,
      page: first && pag ? (pag.blockPage[first.start] ?? null) : null,
      scene: first?.label ?? '',
      lane: opts.lanes ? (laneOf(board.lanes, beat.laneId)?.name ?? '') : '',
    };
  };

  let beatCount = 0;
  const acts: OutlineAct[] = beatsByAct(board, (b) => opts.notes || cardTypeOf(board, b.id) !== 'note').map(({ act, start, end, beats }) => {
    beatCount += beats.length;
    return { name: clean(act.name) || 'Akt', start, end, sequences: beats.length ? [{ name: null, beats: beats.map(item) }] : [] };
  });
  return { title: clean(p.meta.title) || 'Bez názvu', acts, beatCount, pageCount: pag?.pageCount ?? 0 };
}

/** „str. 3 · sc. 2 · A-linka“ (only the parts there are). */
export function beatFacts(b: OutlineBeat): string {
  return [b.page !== null ? `str. ${b.page}` : 'bez scény', b.scene ? `sc. ${b.scene}` : '', b.lane].filter(Boolean).join(' · ');
}

const actSpan = (a: OutlineAct) => `${fmtMin(a.start)}–${fmtMin(a.end)} min`;
const indent = (s: string, pad: string) => s.split('\n').map((l) => (l ? pad + l : '')).join('\n');

/** The outline as plain text (lines end with \n). */
export function outlineText(o: Outline): string {
  const out: string[] = [];
  const head = `${o.title} – osnova`;
  out.push(head, '='.repeat(head.length), `Beatů: ${o.beatCount} · Stran scénáře: ${o.pageCount}`, '');
  if (!o.beatCount) out.push('Beat Board je prázdný.', '');
  for (const a of o.acts) {
    const t = `${a.name.toUpperCase()} (${actSpan(a)})`;
    out.push(t, '-'.repeat(t.length), '');
    if (!a.sequences.length) out.push('  (bez beatů)', '');
    for (const s of a.sequences) {
      if (s.name !== null) out.push(`  SEKVENCE: ${s.name || 'Bez názvu'}`, '');
      const pad = s.name !== null ? '    ' : '  ';
      for (const b of s.beats) {
        out.push(`${pad}• ${b.title || 'Bez názvu'} (${beatFacts(b)})`);
        if (b.synopsis) out.push(indent(b.synopsis, `${pad}  `));
        out.push('');
      }
    }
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

/** Splits a synopsis into pieces that each fit on a page: paragraphs, long ones at a space. */
export function synopsisChunks(text: string, max = CHUNK_MAX): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    let rest = para.trim();
    while (rest.length > max) {
      const cut = rest.lastIndexOf(' ', max);
      const at = cut > max / 2 ? cut : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

/** The beat as page blocks: title, page, scene and the first piece of the synopsis, then the rest. */
function beatEls(b: OutlineBeat, cls: string): HTMLElement[] {
  const el = h('div', cls);
  const row = h('div', 'ol-row');
  row.append(h('span', 'ol-title', b.title || 'Bez názvu'), h('span', 'ol-page', b.page !== null ? `str. ${b.page}` : '—'));
  el.append(row);
  const meta = [b.scene ? `scéna ${b.scene}` : 'bez scény', b.lane].filter(Boolean).join(' · ');
  el.append(h('div', 'ol-meta', meta));
  const [syn, ...more] = synopsisChunks(b.synopsis);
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
  for (const [k, v] of [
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
    pending.append(h('h3', 'ol-act', `${a.name} · ${actSpan(a)}`));
    const put = (el: HTMLElement) => {
      if (pending) {
        pending.append(el);
        blocks.push(pending);
        pending = null;
      } else blocks.push(el);
    };
    if (!a.sequences.length) put(h('div', 'ol-none', 'Bez beatů'));
    for (const s of a.sequences) {
      const els = s.beats.flatMap((b) => beatEls(b, s.name !== null ? 'ol-beat ol-in' : 'ol-beat'));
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
  return [{ first, cont, blocks }];
}
