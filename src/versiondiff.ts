/**
 * Comparing two versions of a screenplay (#176, D-121): which elements were added, deleted, changed
 * (with the changed words) or moved, grouped by the scene they are in. Pure logic, no DOM.
 *
 * Elements equal in type and text are matched first (Myers' diff over the element sequence, the common
 * start and end trimmed). Then moves: an added element whose exact text was deleted in another gap (cues –
 * character, parenthetical, transition – and empty lines never). In each gap the remaining old and new
 * ones are paired – same id first, then the same type with ≥ 50 % common words (a scene heading by its
 * location) – as changed; the rest are deleted / added, deletions before an added scene heading. A
 * comparison bigger than the limit falls back to a rough one by scenes (`rough`).
 */
import { parseHeading } from './scenes';
import type { Block, ElementType } from './types';
import { groupMarks, spansKey, tidy, type TextMark } from './textmarks';

export type ChangeKind = 'add' | 'del' | 'chg' | 'move';

/** A piece of a changed element's text: kept, inserted or removed words. */
export interface WordPart {
  t: string;
  k: 'same' | 'ins' | 'del';
}

export interface Change {
  kind: ChangeKind;
  type: ElementType;
  /** The new text ('del': the old one). */
  text: string;
  /** 'chg': the old text (its word parts: wordDiff(old, text)). */
  old?: string;
  /** The element in the newer version (to jump to); none for 'del'. */
  id?: string;
  /** 'chg' of a cue whose dual dialogue mark changed (#350, D-170): the mark now. */
  dual?: boolean;
  /** 'chg' whose text formatting changed (#353, D-175). */
  fmt?: boolean;
}

export interface SceneChanges {
  /** The scene heading (newer version; a scene only in the older one: its heading). '' = before the first scene. */
  heading: string;
  /** The heading's element in the newer version (to jump to). */
  headingId?: string;
  /** The scene exists only in the older version. */
  removed?: boolean;
  changes: Change[];
}

export interface VersionDiff {
  scenes: SceneChanges[];
  added: number;
  deleted: number;
  changed: number;
  moved: number;
  /** Too big to compare element by element: only scenes whose text differs are listed. */
  rough: boolean;
}

/** The most edits compared element by element (beyond: rough). */
export const MAX_EDITS = 2000;
/** Words compared inside one changed element (beyond: the whole text replaced). */
const MAX_WORDS = 400;

/** A cue's dual dialogue mark (#350, D-170) is part of what an element is: turned on or off = changed. */
const markOf = (b: Block) => b.type === 'character' && b.dual === 1;
/** The formatting of the elements compared (#353): set by `diffVersions` for every element of a comparison. */
const FMT = new WeakMap<Block, string>();
const keyOf = (b: Block) => `${b.type}\u0000${b.text}${markOf(b) ? '\u0000^' : ''}${FMT.get(b) ? '\u0000' + FMT.get(b) : ''}`;

/** Myers' diff: pairs of matched indices (a[i] equals b[j]), or null when more than `max` edits are needed. */
export function matchSequences(a: readonly string[], b: readonly string[], max = MAX_EDITS): [number, number][] | null {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const head: [number, number][] = [];
  for (let i = 0; i < s; i++) head.push([i, i]);
  const tail: [number, number][] = [];
  for (let i = 0; ea + i < a.length; i++) tail.push([ea + i, eb + i]);
  const A = a.slice(s, ea);
  const B = b.slice(s, eb);
  const n = A.length;
  const m = B.length;
  if (!n || !m) return [...head, ...tail];
  const limit = Math.min(n + m, max);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  // Per round only the diagonals it can reach (-d-1 … d+1): memory ~ edits², not edits × length.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // Walk back through the trace.
  const mid: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vd = trace[d];
    const at = (kk: number) => vd[kk + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(prevK);
    const py = px - prevK;
    while (x > px && y > py) {
      x--;
      y--;
      mid.push([s + x, s + y]);
    }
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    mid.push([s + x, s + y]);
  }
  mid.reverse();
  return [...head, ...mid, ...tail];
}

const tokens = (s: string) => s.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
const wordsOf = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

function setSimilarity(wa: Set<string>, wb: Set<string>, a: string, b: string): number {
  if (!wa.size && !wb.size) return a.trim() === b.trim() ? 1 : 0;
  let same = 0;
  for (const w of wa) if (wb.has(w)) same++;
  return same / Math.max(wa.size, wb.size);
}

/** Share of words two texts have in common (0–1). */
export function similarity(a: string, b: string): number {
  return setSimilarity(wordsOf(a), wordsOf(b), a, b);
}

/** The words of a changed text: kept, removed and inserted (whole text replaced when too long). */
export function wordDiff(a: string, b: string): WordPart[] {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length > MAX_WORDS || tb.length > MAX_WORDS) return [...(a ? [{ t: a, k: 'del' as const }] : []), ...(b ? [{ t: b, k: 'ins' as const }] : [])];
  const pairs = matchSequences(ta, tb, ta.length + tb.length) ?? [];
  const out: WordPart[] = [];
  const push = (t: string, k: WordPart['k']) => {
    const last = out[out.length - 1];
    if (last && last.k === k) last.t += t;
    else out.push({ t, k });
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [ta.length, tb.length] as [number, number]]) {
    while (i < pi) push(ta[i++], 'del');
    while (j < pj) push(tb[j++], 'ins');
    if (pi < ta.length) push(ta[pi], 'same');
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

type Step = { kind: 'same'; b: Block } | { kind: 'del'; a: Block } | { kind: 'add'; b: Block } | { kind: 'chg'; a: Block; b: Block } | { kind: 'move'; b: Block };

/** Gaps bigger than this (old × new elements) pair changed elements by id only (no word comparison). */
const PAIR_MAX = 250_000;
/** Cues are short and repeat (PETR, (pauza), STŘIH NA:, DETAIL, AKT 2) – never taken as moved. */
const MOVABLE = (b: Block) => b.type !== 'character' && b.type !== 'parenthetical' && b.type !== 'transition' && b.type !== 'shot' && b.type !== 'act' && !!b.text.trim();

/** The words two elements are compared by: a scene heading by its location only (INT., DEN … are common). */
function compareText(b: Block): string {
  return b.type === 'scene' ? parseHeading(b.text).location : b.text;
}

/**
 * One gap between matched elements: old and new ones paired as changed (same id first, then the same
 * type with similar words); the rest deleted / added. `moved`: new elements that are moves (emitted as
 * such, never paired). Deleted elements come before an added scene heading, so they stay in their scene.
 */
function pairGap(olds: Block[], news: Block[], moved: Set<Block>): Step[] {
  const pairOf = new Map<number, number>(); // new index → old index
  const used = new Set<number>();
  const byId = new Map(olds.map((a, i) => [a.id, i]));
  news.forEach((b, j) => {
    if (moved.has(b)) return;
    const i = byId.get(b.id);
    if (i !== undefined && !used.has(i)) {
      pairOf.set(j, i);
      used.add(i);
    }
  });
  if (olds.length * news.length <= PAIR_MAX) {
    const ow = olds.map((a) => wordsOf(compareText(a)));
    news.forEach((b, j) => {
      if (pairOf.has(j) || moved.has(b)) return;
      const nw = wordsOf(compareText(b));
      let best = -1;
      let bestScore = 0.5;
      olds.forEach((a, i) => {
        if (used.has(i) || a.type !== b.type) return;
        const sc = setSimilarity(ow[i], nw, compareText(a), compareText(b));
        if (sc >= bestScore && (best < 0 || sc > bestScore)) {
          best = i;
          bestScore = sc;
        }
      });
      if (best >= 0) {
        pairOf.set(j, best);
        used.add(best);
      }
    });
  }
  const steps: Step[] = [];
  let i = 0;
  const flushTo = (end: number) => {
    for (; i < end; i++) if (!used.has(i)) steps.push({ kind: 'del', a: olds[i] });
  };
  news.forEach((b, j) => {
    const p = pairOf.get(j);
    if (p !== undefined) {
      flushTo(p);
      i = Math.max(i, p + 1);
      steps.push({ kind: 'chg', a: olds[p], b });
      return;
    }
    // A new scene starts: what was deleted before the next paired element belongs to the scene before it.
    if (b.type === 'scene') {
      let next = olds.length;
      for (let k = j + 1; k < news.length; k++) {
        const q = pairOf.get(k);
        if (q !== undefined) {
          next = q;
          break;
        }
      }
      flushTo(next);
    }
    steps.push(moved.has(b) ? { kind: 'move', b } : { kind: 'add', b });
  });
  flushTo(olds.length);
  return steps;
}

function roughDiff(older: Block[], newer: Block[]): VersionDiff {
  const split = (bs: Block[]) => {
    const scenes: { head?: Block; text: string }[] = [{ text: '' }];
    for (const b of bs) {
      if (b.type === 'scene') scenes.push({ head: b, text: '' });
      scenes[scenes.length - 1].text += keyOf(b) + '\n';
    }
    return scenes;
  };
  const olds = new Set(split(older).map((s) => s.text));
  const news = split(newer);
  const newTexts = new Set(news.map((s) => s.text));
  const scenes: SceneChanges[] = [];
  for (const s of news) if (!olds.has(s.text) && s.text) scenes.push({ heading: s.head?.text ?? '', headingId: s.head?.id, changes: [] });
  for (const s of split(older)) if (!newTexts.has(s.text) && s.text && !news.some((n) => n.head && s.head && n.head.id === s.head.id)) scenes.push({ heading: s.head?.text ?? '', removed: true, changes: [] });
  return { scenes, added: 0, deleted: 0, changed: 0, moved: 0, rough: true };
}

/** What changed from `older` to `newer`. Word parts of changed elements: `wordDiff` (on demand). */
export function diffVersions(older: Block[], newer: Block[], max = MAX_EDITS, marks?: { older?: readonly TextMark[]; newer?: readonly TextMark[] }): VersionDiff {
  // Formatting (#353): an element whose formatting changed is a changed one (its text may be the same).
  const fo = groupMarks(marks?.older);
  const fn = groupMarks(marks?.newer);
  for (const b of older) FMT.set(b, spansKey(tidy(fo.get(b.id) ?? [], b.text.length)));
  for (const b of newer) FMT.set(b, spansKey(tidy(fn.get(b.id) ?? [], b.text.length)));
  const pairs = matchSequences(older.map(keyOf), newer.map(keyOf), max);
  if (!pairs) return roughDiff(older, newer);
  // The gaps between matched elements.
  const gaps: { olds: Block[]; news: Block[]; same?: Block }[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [older.length, newer.length] as [number, number]]) {
    gaps.push({ olds: older.slice(i, pi), news: newer.slice(j, pj), same: pi < older.length ? newer[pj] : undefined });
    i = pi + 1;
    j = pj + 1;
  }
  // Moves first: an added element whose exact text was deleted elsewhere (not a cue, not empty).
  const deleted = new Map<string, { gap: number; block: Block }[]>();
  gaps.forEach((g, n) => {
    for (const a of g.olds) if (MOVABLE(a)) deleted.set(keyOf(a), [...(deleted.get(keyOf(a)) ?? []), { gap: n, block: a }]);
  });
  const moved = new Set<Block>();
  const movedFrom = new Set<Block>();
  gaps.forEach((g, n) => {
    for (const b of g.news) {
      if (!MOVABLE(b)) continue;
      const list = deleted.get(keyOf(b));
      const from = list?.find((x) => x.gap !== n && !movedFrom.has(x.block));
      if (!from) continue;
      movedFrom.add(from.block);
      moved.add(b);
    }
  });
  const steps: Step[] = [];
  for (const g of gaps) {
    steps.push(...pairGap(g.olds.filter((a) => !movedFrom.has(a)), g.news, moved));
    if (g.same) steps.push({ kind: 'same', b: g.same });
  }

  const diff: VersionDiff = { scenes: [], added: 0, deleted: 0, changed: 0, moved: 0, rough: false };
  let cur: SceneChanges = { heading: '', changes: [] };
  const flush = () => {
    if (cur.changes.length) diff.scenes.push(cur);
  };
  for (const s of steps) {
    // The scene an element belongs to: a heading in the newer version starts one; a heading only in the
    // older version starts a removed one (its elements that stayed are elsewhere now).
    if (s.kind !== 'del' && s.b.type === 'scene') {
      flush();
      cur = { heading: s.b.text, headingId: s.b.id, changes: [] };
    } else if (s.kind === 'del' && s.a.type === 'scene') {
      flush();
      cur = { heading: s.a.text, removed: true, changes: [] };
    }
    if (s.kind === 'same') continue;
    if (s.kind === 'move') {
      cur.changes.push({ kind: 'move', type: s.b.type, text: s.b.text, id: s.b.id });
      diff.moved++;
    } else if (s.kind === 'add') {
      cur.changes.push({ kind: 'add', type: s.b.type, text: s.b.text, id: s.b.id });
      diff.added++;
    } else if (s.kind === 'del') {
      cur.changes.push({ kind: 'del', type: s.a.type, text: s.a.text });
      diff.deleted++;
    } else {
      cur.changes.push({ kind: 'chg', type: s.b.type, text: s.b.text, old: s.a.text, id: s.b.id, ...(markOf(s.a) !== markOf(s.b) ? { dual: markOf(s.b) } : {}), ...(FMT.get(s.a) !== FMT.get(s.b) ? { fmt: true } : {}) });
      diff.changed++;
    }
  }
  flush();
  return diff;
}
