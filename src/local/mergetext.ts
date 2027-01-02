/**
 * 3-way merge of a text (D-035 core, D-063 rules): diff3 on words. Regions changed on both sides are
 * merged only when that is certain – one side changed, both the same, typing continued, or the same
 * edits plus more on one side. Anything else is a conflict: the local version stays and the other is
 * kept – in a longer text as a marker after the sentence („věta ⟦druhá verze: …⟧“), in a short text /
 * value only in the conflict list (the caller makes the record).
 */
import { isMarker, markerOther, markerTokenRe, formatMarker, sameVersion, stripMarkers } from '../conflicts';
import { citeTokenRe } from '../citemark';
import { textLinks } from '../notelinks';
import { sameEnd, sameStart, textDiff } from '../textdiff';

// ------------------------------------------------------------------ text

/** A change of the base: code points [s, e) replaced by `t`. */
interface Hunk {
  s: number;
  e: number;
  t: string[];
  side: 0 | 1;
}

/**
 * The end of a part of a longer text (#756, `Part`): the same tokens follow after both lists. `reached` = something here
 * depends on what follows – the result holds for the part only, a longer one has to be taken.
 */
interface Edge {
  reached: boolean;
}

/** Edits base -> other as hunks (Myers diff on code points; very different texts = one hunk). */
export function hunks(a: readonly string[], b: readonly string[], side: 0 | 1, overSpace = true, maxD = 500, edge?: Edge): Hunk[] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  // (One list used up: its first token after the part may be the other's next one.)
  if (edge && a.length !== b.length && p === Math.min(a.length, b.length)) edge.reached = true;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const A = a.slice(p, a.length - q);
  const B = b.slice(p, b.length - q);
  const n = A.length;
  const m = B.length;
  if (!n && !m) return [];
  if (!n || !m) return [{ s: p, e: p + n, t: B, side }];
  const max = Math.min(n + m, maxD);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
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
  }
  if (found < 0) return [{ s: p, e: p + n, t: B, side }];
  // Backtrack: one edit per step (insert one code point of B, or delete one of A).
  const edits: Omit<Hunk, 'side'>[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const w = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && w[off + k - 1] < w[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = w[off + pk];
    const py = px - pk;
    edits.push(down ? { s: p + px, e: p + px, t: [B[py]] } : { s: p + px, e: p + px + 1, t: [] });
    x = px;
    y = py;
  }
  // Adjacent single edits -> one hunk.
  const out: Hunk[] = [];
  for (const h of edits.reverse()) {
    const last = out[out.length - 1];
    if (last && h.s <= last.e) {
      last.e = Math.max(last.e, h.e);
      last.t.push(...h.t);
    } else out.push({ s: h.s, e: h.e, t: [...h.t], side });
  }
  return slideRight(a, overSpace ? joinOverSpace(a, out) : out, edge);
}

/**
 * Changes separated only by white space are one change: otherwise the space between them could be
 * "kept" by one diff and replaced by the other (both equally short), splitting the same edit
 * differently on the two sides.
 */
function joinOverSpace(a: readonly string[], hs: Hunk[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hs) {
    const last = out[out.length - 1];
    if (last && a.slice(last.e, h.s).every(blank)) {
      last.t.push(...a.slice(last.e, h.s), ...h.t);
      last.e = h.e;
    } else out.push(h);
  }
  return out;
}

// ------------------------------------------------------------------ only the part of a long text that changed (#756)

/**
 * A part of three long texts taken alone: what is before it (`from` characters) and after it is the same in all of them
 * and cannot change the result – it is cut only where a sentence (or a line) really ends, and `edge` tells when something
 * in the part would depend on what follows.
 */
interface Part {
  /** The whole base. */
  base: string;
  from: number;
  /** The part starts a line. */
  line: boolean;
  /** Only when something follows the part. */
  edge?: Edge;
  /** Something the cuts do not allow: the whole texts have to be taken (a safeguard, no such text is known). */
  misfit: boolean;
  /** Whether a sentence of the part is one of those before it or after it too (then it is not there once). */
  elsewhere(key: string): boolean;
  /** Whether a text put together from the part's begins and ends as they do (else the cuts would not hold for it). */
  fits(t: string): boolean;
}

const isSpace = (t: string, i: number): boolean => blank(t[i]);
/** Where the white space before `i` starts (`i` = there is none). */
function spaceBefore(t: string, i: number): number {
  while (i > 0 && isSpace(t, i - 1)) i--;
  return i;
}
function wordBefore(t: string, i: number): number {
  while (i > 0 && !isSpace(t, i - 1)) i--;
  return i;
}
/** Whether a sentence ends with t[s, e) – a run without white space, with white space around it. */
function endsWithin(t: string, s: number, e: number): boolean {
  if (e <= s || !(END.test(t[e - 1]) || CLOSE.test(t[e - 1]))) return false;
  const x = tokens(t.slice(s, e));
  return endsBefore([...x, ' '], x.length, 0);
}
/** Whether a link or a citation may go over the cut at `i`, judged by one side of it (whatever stands on the other). */
const openBefore = (t: string, i: number): boolean => {
  if (!wholeMarks) return false;
  const k = Math.max(t.lastIndexOf('[', i - 1), t.lastIndexOf(']', i - 1));
  return k >= 0 && t[k] === '[' && (t[k - 1] === '[' || t[k + 1] === '@');
};
const closedAfter = (t: string, i: number): boolean => {
  if (!wholeMarks) return false;
  const close = t.indexOf(']', i);
  const open = t.indexOf('[', i);
  return close >= 0 && (open < 0 || close < open);
};

/** The same for a cut: never at a bracket, which may be a piece of a link or a citation. */
const cutsAt = (t: string, s: number, e: number): boolean => endsWithin(t, s, e) && !(wholeMarks && /[[\]]/.test(t.slice(s, e)));

/** The last place in the first `p` characters where a sentence or a line starts (0 = none). */
function cutBefore(t: string, p: number): number {
  for (let i = p - 1; i > 0; i--) {
    if (isSpace(t, i) || !isSpace(t, i - 1)) continue;
    const w = spaceBefore(t, i);
    if (!w) return 0;
    if ((t.slice(w, i).includes('\n') || cutsAt(t, wordBefore(t, w), w)) && !openBefore(t, i)) return i;
    i = w;
  }
  return 0;
}

/**
 * The first place from `from` on where a sentence or a line starts, the end before it whole in the common text (from `q`
 * on), and where that end starts; the text's length = none.
 */
function cutAfter(t: string, q: number, from: number): { at: number; end: number } {
  let word = -1;
  for (let i = q; i < t.length; i++) {
    if (!isSpace(t, i)) continue;
    let e = i + 1;
    while (e < t.length && isSpace(t, e)) e++;
    if (e >= t.length) break;
    if (e >= from) {
      const nl = t.slice(i, e).indexOf('\n');
      const end = nl >= 0 ? i + nl : word > 0 && cutsAt(t, word, i) ? word - 1 : -1;
      if (end >= 0 && !closedAfter(t, e)) return { at: e, end };
    }
    word = e;
    i = e - 1;
  }
  return { at: t.length, end: t.length };
}

/** Whether `key` (a sentence) is a sentence of t[from, to): it starts and ends there as one. No markers, links or citations in `t`. */
function sentenceOf(t: string, key: string, from: number, to: number): boolean {
  for (let i = t.indexOf(key, from); i >= 0 && i + key.length <= to; i = t.indexOf(key, i + 1)) {
    const e = i + key.length;
    const w = spaceBefore(t, i);
    if ((i > 0 && w === i) || (e < t.length && !isSpace(t, e))) continue;
    if (w > 0 && !t.slice(w, i).includes('\n') && !endsWithin(t, wordBefore(t, w), w)) continue;
    let n = e;
    while (n < t.length && isSpace(t, n)) n++;
    if (n === t.length || t.slice(e, n).includes('\n') || endsWithin(t, wordBefore(t, e), e)) return true;
  }
  return false;
}
/** The sentences of a text with links or citations (`sentenceOf` does not judge those). */
const sentenceKeys = (t: string) => remember('keys', [t], null, () => new Set(sentencesOf(tokens(t)).map((x) => x.key)));

/**
 * `f` on the part of the texts around their changes, else on the whole of them: the result is the same (`head` and
 * `tail` = what was left out). For texts without conflict markers.
 */
function onPart<T>(base: string, local: string, remote: string, f: (base: string, local: string, remote: string, part?: Part) => T): { out: T; head: string; tail: string } {
  const n = Math.min(base.length, local.length, remote.length);
  const from = cutBefore(base, sameStart(base, remote, sameStart(base, local, n)));
  const q = sameEnd(base, remote, sameEnd(base, local, n - from));
  const marks = wholeMarks && (base.includes('[[') || base.includes('[@'));
  // (A longer part when something depended on what follows, in the end all of it.)
  // (A citation over a line break ends a sentence without white space after it: such a text is always taken whole.)
  const broken = marks && /\[@[^[\]]*\n/.test(base);
  for (let step = 0, least = 0; !broken; step++) {
    const { at, end } = step < 4 ? cutAfter(base, base.length - q, least) : { at: base.length, end: base.length };
    const rest = base.length - at;
    if (!from && !rest) break;
    const ending = base.slice(end, at);
    const part: Part = {
      base,
      from,
      line: !from || base.slice(spaceBefore(base, from), from).includes('\n'),
      edge: rest ? { reached: false } : undefined,
      misfit: false,
      elsewhere: (key) =>
        marks
          ? sentenceKeys(base.slice(0, from)).has(key) || sentenceKeys(base.slice(at)).has(key)
          : sentenceOf(base, key, 0, from) || sentenceOf(base, key, at, base.length),
      fits: (t) => t !== '' && !isSpace(t, 0) && t.endsWith(ending) && !hasMark(t),
    };
    const out = f(base.slice(from, at), local.slice(from, local.length - rest), remote.slice(from, remote.length - rest), part);
    if (part.misfit) break;
    if (part.edge?.reached) {
      least = at + 300 * 4 ** step;
      work.longer++;
      continue;
    }
    work.parts++;
    return { out, head: base.slice(0, from), tail: base.slice(at) };
  }
  work.whole++;
  return { out: f(base, local, remote), head: '', tail: '' };
}

/** The last results: one received change asks for the same merge again and again (#756). */
interface Kept {
  name: string;
  texts: string[];
  asked: { kind: 'check' | 'seen'; kept: string; other: string; answer: unknown }[];
  out: unknown;
}
const KEPT_MAX = 32;
/** ... and at most this many characters of texts together. */
const KEPT_CHARS = 600_000;
const recent: Kept[] = [];
type Answers = { check?: ConflictCheck; seen?: (kept: string, other: string) => boolean };

/** `make()`, or its result when the same was asked lately – and `fns` still give it the same answers. */
function remember<T>(name: string, texts: string[], fns: Answers | null, make: (ask: (kind: 'check' | 'seen', kept: string, other: string) => unknown) => T): T {
  if (wholeMarks) name += '+marks';
  const i = recent.findIndex((x) => x.name === name && x.texts.every((t, k) => t === texts[k]) && x.asked.every((a) => fns?.[a.kind]?.(a.kept, a.other) === a.answer));
  if (i >= 0) {
    const [x] = recent.splice(i, 1);
    recent.push(x);
    return x.out as T;
  }
  const asked: Kept['asked'] = [];
  const out = make((kind, kept, other) => {
    const was = asked.find((a) => a.kind === kind && a.kept === kept && a.other === other);
    if (was) return was.answer;
    const answer = fns?.[kind]?.(kept, other);
    asked.push({ kind, kept, other, answer });
    return answer;
  });
  recent.push({ name, texts, asked, out });
  let chars = 0;
  for (const x of recent) for (const t of x.texts) chars += t.length;
  while (recent.length > KEPT_MAX || (chars > KEPT_CHARS && recent.length > 1)) for (const t of recent.shift()!.texts) chars -= t.length;
  return out;
}

/**
 * A pure insertion / deletion that could sit at several places (inserting " x" before or after a
 * space that is already there) is moved as far right as it goes – so the same edit made on both
 * sides is always at the same place, whichever way each diff happened to align it.
 */
function slideRight(a: readonly string[], hs: Hunk[], edge?: Edge): Hunk[] {
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    const limit = i + 1 < hs.length ? hs[i + 1].s : a.length;
    if (h.s === h.e && h.t.length) {
      while (h.s < limit && a[h.s] === h.t[0]) {
        h.t.push(h.t.shift()!);
        h.s++;
        h.e++;
      }
    } else if (!h.t.length) {
      while (h.e < limit && a[h.s] === a[h.e]) {
        h.s++;
        h.e++;
      }
    } else continue;
    // (As far right as the part goes: perhaps further in the whole text.)
    if (edge && h.e === a.length) edge.reached = true;
  }
  return hs;
}

/**
 * Text as tokens: runs of letters / digits (a word), runs of white space, every other code point
 * on its own (an emoji is never split). Diffing words aligns the same edit the same way on both
 * sides – characters can be matched in many equally short ways.
 */
export function tokens(t: string): string[] {
  work.split++;
  work.chars += t.length;
  // A conflict marker is one token: never split, never merged into. So are, in fields where they mean
  // something (`MarkedOptions.marks`, #286, D-194), a citation `[@…|id]` and a research note's link `[[Název]]`
  // (D-176) – a merge keeps or drops them whole, never half of one.
  const out: string[] = [];
  let last = 0;
  for (const [s, e] of wholePieces(t)) {
    if (s > last) out.push(...(t.slice(last, s).match(WORDS) ?? []));
    out.push(t.slice(s, e));
    last = e;
  }
  if (last < t.length) out.push(...(t.slice(last).match(WORDS) ?? []));
  return out;
}
/** `tokens` of a whole text, a long one split once for all the steps of its merge (#756). Never changed by who asks. */
const split = (t: string): readonly string[] => (t.length < 500 ? tokens(t) : remember('tokens', [t], null, () => tokens(t)));
const WORDS = /\s+|[\p{L}\p{M}\p{N}_]+|[\s\S]/gu;
/** How many texts were split into tokens and how long they were together, merges done on a part, parts made longer and texts taken whole (the tests count the work, not the time). */
export const work = { split: 0, chars: 0, parts: 0, longer: 0, whole: 0 };
/** Marks are whole pieces in this merge (set by mergeMarked for its call only – synchronous). */
let wholeMarks = false;
/** Runs `f` with citations and links as whole pieces (as a merge of such a field does). */
export function withWholeMarks<T>(f: () => T): T {
  const was = wholeMarks;
  wholeMarks = true;
  try {
    return f();
  } finally {
    wholeMarks = was;
  }
}

/**
 * [start, end) of the pieces never split, in order: conflict markers; in a field with marks also citations
 * and links outside them. A piece over the separator of joined elements (U+0000, mergesplit.ts) never.
 */
function wholePieces(t: string): [number, number][] {
  const out: [number, number][] = [];
  if (hasMark(t)) for (const m of t.matchAll(markerTokenRe())) out.push([m.index!, m.index! + m[0].length]);
  if (!wholeMarks || (!t.includes('[@') && !t.includes('[['))) return out;
  const free = (s: number, e: number) => !out.some(([a, b]) => s < b && e > a) && !t.slice(s, e).includes('\u0000');
  const more: [number, number][] = [];
  if (t.includes('[@')) for (const m of t.matchAll(citeTokenRe())) if (free(m.index!, m.index! + m[0].length)) more.push([m.index!, m.index! + m[0].length]);
  out.push(...more);
  if (t.includes('[[')) for (const l of textLinks(t)) if (free(l.start, l.end)) out.push([l.start, l.end]);
  return out.sort((a, b) => a[0] - b[0]);
}

/** `a` is `b` with only tokens left out (every token of `a`, in order, is in `b`). */
function isSubsequence(a: string[], b: string[]): boolean {
  let j = 0;
  for (const t of b) if (j < a.length && a[j] === t) j++;
  return j === a.length;
}

/** A token that carries content (a word, a number, a marker) – what an alignment is anchored on. */
const ANCHOR = /[\p{L}\p{N}]/u;
const isAnchor = (t: string): boolean => {
  const c = t.charCodeAt(0);
  return (c > 96 && c < 123) || (c > 64 && c < 91) || ANCHOR.test(t);
};
/** Only white space (the first character says it for most tokens). */
const blank = (t: string): boolean => {
  const c = t.charCodeAt(0);
  return !(c > 32 && c < 160) && /^\s+$/.test(t);
};

/**
 * For every token of `a`: its index in `b` (kept unchanged), or -1 (deleted / replaced). Words are
 * aligned first and punctuation / white space only between them (#32): a full stop or a space matched
 * on its own could pull a sentence apart and repeat what both sides typed.
 */
export function matchMap(a: readonly string[], b: readonly string[], overSpace = true, edge?: Edge): Int32Array {
  const ai: number[] = [];
  const bi: number[] = [];
  a.forEach((t, i) => {
    if (isAnchor(t)) ai.push(i);
  });
  b.forEach((t, i) => {
    if (isAnchor(t)) bi.push(i);
  });
  const allWords = ai.length === a.length && bi.length === b.length;
  // (Words on one side only, or nothing but words: with those after the part it would go the other way below.)
  if (edge && (!ai.length !== !bi.length || (allWords && a.length))) edge.reached = true;
  if (!ai.length || !bi.length || allWords) return plainMatch(a, b, overSpace, edge);
  const mw = plainMatch(
    ai.map((i) => a[i]),
    bi.map((i) => b[i]),
    false,
    edge,
  );
  const m = new Int32Array(a.length).fill(-1);
  let pa = 0;
  let pb = 0;
  const gap = (ea: number, eb: number, last?: Edge) => {
    if (last && ea > pa !== eb > pb) last.reached = true;
    if (ea > pa && eb > pb) {
      const g = plainMatch(a.slice(pa, ea), b.slice(pb, eb), overSpace, last);
      g.forEach((j, k) => {
        if (j >= 0) m[pa + k] = pb + j;
      });
    }
  };
  mw.forEach((j, k) => {
    if (j < 0) return;
    const ia = ai[k];
    const ib = bi[j];
    gap(ia, ib);
    m[ia] = ib;
    pa = ia + 1;
    pb = ib + 1;
  });
  gap(a.length, b.length, edge);
  return m;
}

/**
 * `matchMap` anchored on whole sentences (#134): a sentence that is in both texts unchanged (once in
 * each) stays matched as a whole and words are aligned only between such sentences – an unchanged
 * sentence is never pulled apart to match its words with a neighbouring edited one.
 */
function sentenceMatch(a: readonly string[], b: readonly string[], both: Set<string>, part?: Part): Int32Array {
  const edge = part?.edge;
  const sa = sentencesOf(a);
  const sb = sentencesOf(b);
  // A sentence both sides typed the same (`both`, not in `a`) never takes words of `a` (#142): its words
  // matched there would pull a sentence the other side rewrote apart, and repeat them.
  if (sb.some((x) => both.has(x.key))) {
    const own = [...b];
    for (const x of sb) if (both.has(x.key)) for (let k = x.s; k < x.e; k++) own[k] = '\u0002' + b[k];
    b = own;
  }
  const once = (ss: readonly Seg[]) => {
    const n = new Map<string, number>();
    for (const x of ss) n.set(x.key, (n.get(x.key) ?? 0) + 1);
    return n;
  };
  const na = once(sa);
  const nb = once(sb);
  const inB = new Map(sb.filter((x) => nb.get(x.key) === 1).map((x) => [x.key, x]));
  const pairs = sa.filter((x) => na.get(x.key) === 1 && inB.has(x.key) && !part?.elsewhere(x.key)).map((x) => [x, inB.get(x.key)!] as const);
  if (!pairs.length) return matchMap(a, b, true, edge);
  // The longest run of them in the same order on both sides (patience sorting).
  const tails: number[] = [];
  const prev: number[] = [];
  pairs.forEach(([, y], k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1].s < y.s) lo = mid + 1;
      else hi = mid;
    }
    prev[k] = lo ? tails[lo - 1] : -1;
    tails[lo] = k;
  });
  const keep: (typeof pairs)[number][] = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) keep.unshift(pairs[k]);
  const m = new Int32Array(a.length).fill(-1);
  let pa = 0;
  let pb = 0;
  const gap = (ea: number, eb: number, last?: Edge) => {
    if (last && ea > pa !== eb > pb) last.reached = true;
    if (ea > pa && eb > pb) matchMap(a.slice(pa, ea), b.slice(pb, eb), true, last).forEach((j, k) => {
      if (j >= 0) m[pa + k] = pb + j;
    });
  };
  for (const [x, y] of keep) {
    gap(x.s, y.s);
    for (let k = 0; k < x.e - x.s; k++) m[x.s + k] = y.s + k;
    pa = x.e;
    pb = y.e;
  }
  gap(a.length, b.length, edge);
  return m;
}

/**
 * Whether `k` is in `text` where a sentence may start (the start, after a line break, or after a full
 * stop and white space – also an abbreviation's: "Řekl atd. Dé jde ven." has "Dé jde ven.").
 */
function sentenceIn(text: string, k: string): boolean {
  for (let i = text.indexOf(k); i >= 0; i = text.indexOf(k, i + 1)) {
    const w = spaceBefore(text, i);
    if (!w || text.slice(w, i).includes('\n') || (w < i && '.!?…"”’»)]“'.includes(text[w - 1]))) return true;
  }
  return false;
}

/** A sentence of a token list: tokens [s, e) (no white space around it) and its text. */
interface Seg {
  s: number;
  e: number;
  key: string;
}

/** The sentences of a token list with a word in them (and no marker); a line break ends one too. */
/** `findSentences`, once for a list (so a list of tokens is never changed after it was asked about). */
const sentencesOf = (t: readonly string[]): readonly Seg[] => {
  let out = foundSentences.get(t);
  if (!out) foundSentences.set(t, (out = findSentences(t)));
  return out;
};
const foundSentences = new WeakMap<readonly string[], readonly Seg[]>();

function findSentences(t: readonly string[]): Seg[] {
  const out: Seg[] = [];
  let i = 0;
  while (i < t.length) {
    while (i < t.length && blank(t[i])) i++;
    let j = i;
    let e = -1;
    for (; j < t.length; j++) {
      if (t[j].includes('\n')) break;
      const x = sentenceEnd(t, j);
      if (x >= 0) {
        e = x;
        break;
      }
    }
    if (e < 0) e = j;
    if (e <= i) {
      i = Math.max(e, i + 1);
      continue;
    }
    let c = e;
    while (c > i && blank(t[c - 1])) c--;
    const seg = t.slice(i, c);
    if (seg.some(isAnchor) && !seg.some(isMarker)) out.push({ s: i, e: c, key: seg.join('') });
    i = e;
  }
  return out;
}

/** `matchMap` on all tokens alike (Myers diff). */
function plainMatch(a: readonly string[], b: readonly string[], overSpace = true, edge?: Edge): Int32Array {
  const m = new Int32Array(a.length).fill(-1);
  let delta = 0;
  let i = 0;
  for (const h of hunks(a, b, 0, overSpace, undefined, edge)) {
    for (; i < h.s; i++) m[i] = i + delta;
    i = h.e;
    delta += h.t.length - (h.e - h.s);
  }
  for (; i < a.length; i++) m[i] = i + delta;
  return m;
}

/** A piece of a merged text: agreed text, or a place where the two sides really differ. */
type Piece = { s: string } | { l: string; r: string };

/** The other version of a text conflict (one sentence group), as found by this merge. */
export interface TextConflict {
  /** The sentence(s) as kept (local side, without markers). */
  kept: string;
  /** The other side's version of the same sentence(s). */
  other: string;
}

/**
 * Decides about a conflict found again: 'skip' = it was resolved with this local version (nothing to
 * report), otherwise the id of the record (a new one when it was resolved the other way).
 */
export type ConflictCheck = (kept: string, other: string) => 'skip' | 'report';

/** How `mergeMarked` writes new markers (D-098). */
export interface MarkedOptions {
  /** Narrow markers allowed (#112): both sides were saved by a version that writes them. */
  narrow?: boolean;
  /** Whether a conflict of these versions has a record already, in any state (the wide scope's guard). */
  seen?: (kept: string, other: string) => boolean;
  /**
   * The text is a field where citations `[@…|id]` and links `[[…]]` mean something (a card's or Bible entry's
   * description, a research note – #286, D-194, D-176): they merge as whole pieces. Elsewhere (the script,
   * where `[[…]]` is a Fountain note) they stay words, as before.
   */
  marks?: boolean;
}

/**
 * One region changed on both sides (whole tokens). Merged only when certain (D-063); otherwise a
 * conflict, decided by the caller.
 */
function resolve(b: string, l: string, r: string): string | { l: string; r: string } {
  if (l === r || r === b) return l;
  if (l === b) return r;
  // The same words, white space changed differently (#143): a line break typed on one side is kept –
  // never dropped unseen for the other's space (the same whichever side merges).
  const spaced = mergeSpace(l, r);
  if (spaced !== null) return spaced;
  // A side that only added / dropped markers: the other side's change, the markers kept where they
  // were (before / after it) and never twice.
  const bs = stripMarkers(b);
  if (stripMarkers(l) === bs) return withMarkers(b, l, r);
  if (stripMarkers(r) === bs) return withMarkers(b, r, l);
  // Typing continued: both extend the base, one further than the other -> the longer.
  if (l.startsWith(b) && r.startsWith(b)) {
    if (r && l.startsWith(r)) return l;
    if (l && r.startsWith(l)) return r;
  }
  const bt = tokens(b);
  // Both only typed here (nothing of the base changed – at most white space) and one typed
  // everything the other did, and more -> that side.
  if (!b.trim()) {
    if (isSubsequence(tokens(r), tokens(l))) return l;
    if (isSubsequence(tokens(l), tokens(r))) return r;
  }
  // One side only deleted words of the base, the other deleted them too (and typed something) -> the
  // other side (#32: both deletions agree; never a conflict over a word nobody kept).
  const wordsOf = (t: string) => tokens(t).filter((x) => !isMarker(x) && x.trim() !== '');
  const bw = wordsOf(b);
  const onlyDeleted = (x: string) => {
    if (tokens(x).some(isMarker)) return null;
    const w = wordsOf(x);
    if (w.length >= bw.length || !isSubsequence(w, bw)) return null;
    const left = [...w];
    return bw.filter((t) => {
      const k = left.indexOf(t);
      if (k < 0) return true;
      left.splice(k, 1);
      return false;
    });
  };
  // (Both deleted the same words only: not this rule – the result would depend on which side is local.)
  const rd = onlyDeleted(r);
  const ld = onlyDeleted(l);
  const same = !!rd && !!ld && [...rd].sort().join("\u0000") === [...ld].sort().join("\u0000");
  // The same words deleted, one side a sentence end more (#142): that side, whichever is local.
  const wordsDeleted = (d: string[]) => d.filter((t) => !END.test(t)).sort().join('\u0000');
  if (rd && ld && !same && wordsDeleted(rd) === wordsDeleted(ld)) {
    if (rd.length > ld.length) return r;
    if (ld.length > rd.length) return l;
  }
  // (A sentence end deleted with words is not judged: a full stop deleted with a sentence may be kept
  // by the other side after the sentence before it – #142. Any other mark still counts.)
  const noneIn = (d: string[], x: string) => {
    const xw = new Set(wordsOf(x));
    const dw = d.some((t) => ANCHOR.test(t)) ? d.filter((t) => !END.test(t)) : d;
    return dw.every((t) => !xw.has(t));
  };
  if (rd && !same && noneIn(rd, l)) return l;
  if (ld && !same && noneIn(ld, r)) return r;
  // The same edits on both sides, plus more on one side -> that side.
  const key = (h: { s: number; e: number; t: string[] }) => `${h.s}:${h.e}:${h.t.join('')}`;
  const fl = new Set(hunks(bt, tokens(l), 0, false).map(key));
  const fr = new Set(hunks(bt, tokens(r), 1, false).map(key));
  if (fl.size && fr.size) {
    if ([...fr].every((h) => fl.has(h))) return l;
    if ([...fl].every((h) => fr.has(h))) return r;
  }
  return { l, r };
}

/**
 * `l` and `r` with the same tokens apart from white space: each place's white space from the side with
 * more line breaks there (else the longer, else `l`'s). Otherwise null.
 */
function mergeSpace(l: string, r: string): string | null {
  const ws = (t: string) => /^\s+$/.test(t);
  const tl = tokens(l);
  const tr = tokens(r);
  let i = 0;
  let j = 0;
  let out = '';
  for (;;) {
    const sl = i < tl.length && ws(tl[i]) ? tl[i++] : '';
    const sr = j < tr.length && ws(tr[j]) ? tr[j++] : '';
    const nl = (t: string) => t.split('\n').length;
    out += nl(sl) !== nl(sr) ? (nl(sl) > nl(sr) ? sl : sr) : sr.length > sl.length ? sr : sl;
    if (i >= tl.length || j >= tr.length) return i >= tl.length && j >= tr.length ? out : null;
    if (tl[i] !== tr[j]) return null;
    out += tl[i++];
    j++;
  }
}

/**
 * `x` = the base `b` with markers added; `y` = the other side's change: `y` with those markers – the
 * ones at the start of `x` before it, the others after it – leaving out those `b` or `y` already has.
 */
function withMarkers(b: string, x: string, y: string): string {
  // Markers the base had and `x` removed (resolved by hand): removed from `y` too.
  const kept = tokens(x).filter(isMarker).map(markerOther);
  const removed = tokens(b)
    .filter(isMarker)
    .map(markerOther)
    .filter((o) => !kept.some((k) => sameVersion(k, o)));
  if (removed.length) y = tokens(y).filter((t) => !(isMarker(t) && removed.some((o) => sameVersion(o, markerOther(t))))).join('');
  const have = [...tokens(b), ...tokens(y)].filter(isMarker).map(markerOther);
  const xt = tokens(x);
  let lead = 0;
  while (lead < xt.length && isMarker(xt[lead])) lead++;
  const fresh = (t: string) => isMarker(t) && !have.some((h) => sameVersion(h, markerOther(t)));
  const norm = (t: string) => (/^[ \t]/.test(t) ? t : ' ' + t);
  const before = xt.slice(0, lead).filter(fresh).map(norm).join('');
  const after = xt.slice(lead).filter(fresh).map(norm).join('');
  return before + y + after;
}

/** diff3 regions of a text: agreed pieces and real conflicts. */
function pieces(base: string, local: string, remote: string, part?: Part): Piece[] {
  if (local === remote || remote === base) return [{ s: local }];
  if (local === base) return [{ s: remote }];
  const B = split(base);
  const L = split(local);
  const R = split(remote);
  // Sentences both sides typed the same (once in each, without a marker after it; nowhere in the base
  // text).
  const keysOf = (t: readonly string[]) => {
    const n = new Map<string, number>();
    for (const x of sentencesOf(t)) n.set(x.key, (n.get(x.key) ?? 0) + (x.e < t.length && isMarker(t[x.e]) ? 2 : 1));
    return n;
  };
  const kr = keysOf(R);
  const both = new Set([...keysOf(L)].filter(([k, n]) => n === 1 && kr.get(k) === 1 && !sentenceIn(part?.base ?? base, k)).map(([k]) => k));
  const mL = sentenceMatch(B, L, both, part);
  const mR = sentenceMatch(B, R, both, part);
  // Regions (base / local / remote text) and the agreed tokens between them.
  type Region = { b: string; l: string; r: string };
  const seq: (string | Region)[] = [];
  let i = 0;
  let l = 0;
  let r = 0;
  for (;;) {
    let k = i;
    while (k < B.length && !(mL[k] >= 0 && mR[k] >= 0)) k++;
    if (k === i && k < B.length && mL[k] === l && mR[k] === r) {
      seq.push(B[i]);
      i++;
      l++;
      r++;
      continue;
    }
    const le = k < B.length ? mL[k] : L.length;
    const re = k < B.length ? mR[k] : R.length;
    seq.push({ b: B.slice(i, k).join(''), l: L.slice(l, le).join(''), r: R.slice(r, re).join('') });
    if (k >= B.length) break;
    i = k;
    l = le;
    r = re;
  }
  // Neighbouring changes (only white space between them) are one place (D-063): changed differently
  // on each side they are a conflict, never glued together.
  const joined: (string | Region)[] = [];
  for (let x = 0; x < seq.length; x++) {
    const it = seq[x];
    if (typeof it === 'string') {
      joined.push(it);
      continue;
    }
    const last = joined[joined.length - 1];
    const ws = joined.length >= 2 && typeof last === 'string' && /^[^\S\n\r]+$/u.test(last) && typeof joined[joined.length - 2] !== 'string';
    if (ws && (it.b || it.l || it.r)) {
      joined.pop();
      const prev = joined[joined.length - 1] as Region;
      prev.b += last + it.b;
      prev.l += last + it.l;
      prev.r += last + it.r;
    } else joined.push(it);
  }
  const out: Piece[] = [];
  for (const it of joined) {
    for (const p of typeof it === 'string' ? [it] : resolveEdges(it.b, it.l, it.r)) {
      if (typeof p !== 'string') out.push(p);
      else if (p) {
        const last = out[out.length - 1];
        if (last && 's' in last) last.s += p;
        else out.push({ s: p });
      }
    }
  }
  return out;
}

/**
 * `resolve` for a region whose both sides start or end with the same new whole sentence(s) (#142: one
 * side typed a sentence, the other typed it too and rewrote the one next to it): those sentences are
 * agreed, the rest is resolved on its own – never a conflict of a sentence with itself, nor its words
 * twice.
 */
function resolveEdges(b: string, l: string, r: string): (string | { l: string; r: string })[] {
  const whole = resolve(b, l, r);
  if (typeof whole === 'string') return [whole];
  const tl = tokens(l);
  const tr = tokens(r);
  const ws = (t: string[], k: number) => k >= 0 && k < t.length && /^\s+$/.test(t[k]);
  /** A sentence ends exactly before token `k` of `t` (white space or the end after it). */
  const endsAt = (t: string[], k: number) => {
    if (k < t.length && !ws(t, k)) return false;
    let j = k - 1;
    while (j > 0 && CLOSE.test(t[j])) j--;
    return j >= 0 && END.test(t[j]) && sentenceEnd([...t.slice(0, k), ' '], j) === k;
  };
  /** Whole new sentences (a word, no marker, not in the base there). */
  const ok = (x: string[], inBase: boolean) => x.some((y) => ANCHOR.test(y)) && !x.some(isMarker) && !inBase;
  let n = 0;
  while (n < tl.length && n < tr.length && tl[n] === tr[n]) n++;
  let lead = 0;
  for (let k = n; k > 0 && !lead; k--) if (endsAt(tl, k) && endsAt(tr, k)) lead = k;
  if (lead && !ok(tl.slice(0, lead), b.startsWith(tl.slice(0, lead).join('')))) lead = 0;
  // The trailing ones: a sentence starts there on both sides (after white space after a sentence end).
  let m = 0;
  while (m < tl.length - lead && m < tr.length - lead && tl[tl.length - 1 - m] === tr[tr.length - 1 - m]) m++;
  let trail = 0;
  for (let k = m; k > 0 && !trail; k--) {
    const at = (t: string[]) => t.length - k;
    if (ws(tl, at(tl) - 1) && ws(tr, at(tr) - 1) && endsAt(tl, at(tl) - 1) && endsAt(tr, at(tr) - 1)) trail = k;
  }
  if (trail && !ok(tl.slice(tl.length - trail), b.endsWith(tl.slice(tl.length - trail).join('')))) trail = 0;
  if (!lead && !trail) return [whole];
  const pick = (x: string, y: string) => {
    const nl = (t: string) => t.split('\n').length;
    return nl(x) !== nl(y) ? (nl(x) > nl(y) ? x : y) : y.length > x.length ? y : x;
  };
  // Each side: [white space after the lead, middle, white space before the trail].
  const cut = (t: string[]) => {
    let s = lead;
    const s0 = s;
    if (lead && ws(t, s)) s++;
    let e = t.length - trail;
    const e0 = e;
    if (trail && e - 1 >= s && ws(t, e - 1)) e--;
    return [t.slice(s0, s).join(''), t.slice(s, e).join(''), t.slice(e, e0).join('')] as const;
  };
  const [ll, ml, tl2] = cut(tl);
  const [lr, mr, tr2] = cut(tr);
  const head = tl.slice(0, lead).join('');
  const tail = tl.slice(tl.length - trail).join('');
  const rest = resolve(b.trim(), ml, mr);
  // A conflict: each side keeps its own white space (the kept text exactly as it was).
  if (typeof rest !== 'string') return [head, { l: ll + rest.l + tl2, r: lr + rest.r + tr2 }, tail];
  if (!rest) return [head + (head && tail ? pick(ll || tl2, lr || tr2) : '') + tail];
  return [head + (head ? pick(ll, lr) : '') + rest + (tail ? pick(tl2, tr2) : '') + tail];
}

// ------------------------------------------------------------------ sentences

const one = (chars: string) => ({ test: (t: string): boolean => chars.includes(t) && t.length === 1 });
const END = one('.!?…');
const CLOSE = one('"”’»)]“');
/** Words after which a full stop does not end a sentence (abbreviations, titles). */
const ABBR = new Set(
  'např tj tzv atd apod resp mj cca dr mgr ing bc phdr mudr judr prof doc č str sv tzn popř viz vč aj ap kap obr tab mr mrs ms st'.split(' '),
);

/**
 * Sentence ends in a token list: index just past the end (after closing quotes / brackets) for a
 * token where a sentence ends, else -1. Deterministic everywhere (no locale data): a run of . ! ? …
 * followed by white space or the end; a full stop after an abbreviation, a single letter or a number
 * ("3. května") does not end one. A line break always does.
 */
function sentenceEnd(t: readonly string[], i: number): number {
  if (!END.test(t[i])) return -1;
  if (t[i] === '.') {
    const w = t[i - 1] ?? '';
    if (/^\p{N}+$/u.test(w) || /^\p{L}$/u.test(w) || ABBR.has(w.toLowerCase())) return -1;
  }
  let j = i + 1;
  while (j < t.length && (END.test(t[j]) || CLOSE.test(t[j]))) j++;
  // White space, the end, or a marker (it starts with its space) after it.
  return j >= t.length || blank(t[j]) || isMarker(t[j]) ? j : -1;
}

// ------------------------------------------------------------------ versions in markers (#32)

const hasMark = (t: string): boolean => t.includes('⟦') || t.includes('{{');
/** A version compared as in `sameVersion` (NFC, white space). */
const vnorm = (x: string) => x.normalize('NFC').replace(/\s+/g, ' ').trim();
/** Code point order (never locale order: the same on every device). */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A sentence with markers right after it: token range [s, e), its versions and their set. */
interface Unit {
  s: number;
  e: number;
  /** The kept sentence (core) first, then the markers' versions. */
  versions: string[];
  sig: string;
}

/** The sentences of a token list that have markers (as `mergeMarked` groups them). */
function markedUnits(t: string[]): Unit[] {
  const out: Unit[] = [];
  let floor = 0;
  for (let i = 0; i < t.length; i++) {
    if (!isMarker(t[i])) continue;
    let e = i;
    while (e < t.length && isMarker(t[e])) e++;
    // Start: after a line break, or after a sentence end and the white space after it.
    let s = floor;
    for (let j = i - 1; j >= floor; j--) {
      if (/\n/.test(t[j])) {
        s = j + 1;
        break;
      }
      if (/^\s+$/.test(t[j]) && endsBefore(t, j, floor)) {
        s = j + 1;
        break;
      }
    }
    // The white space before a sentence is not part of it (after a marker – never doubled in a marker).
    while (s < i && /^\s+$/.test(t[s])) s++;
    const core = t.slice(s, i).join('');
    const versions = [core, ...t.slice(i, e).map(markerOther)];
    const sig = [...new Set(versions.map(vnorm))].sort(cmp).join('\u0001');
    out.push({ s, e, versions, sig });
    floor = e;
    i = e - 1;
  }
  return out;
}

/** Whether a sentence ends exactly before token `j` (tokens before it, not before `floor`). */
function endsBefore(t: string[], j: number, floor: number): boolean {
  for (let k = j - 1; k >= floor && (END.test(t[k]) || CLOSE.test(t[k])); k--) {
    if (END.test(t[k]) && sentenceEnd(t, k) === j) return true;
  }
  return false;
}

/**
 * The canonical form of a sentence with its other versions (#32): the smallest version (code points
 * after NFC) kept, the others as markers in that order – the same on every device, whichever merged.
 */
function canonicalForm(u: Unit, ...more: Unit[]): string {
  const raw = new Map<string, string>();
  // The exact text of a version: as some side keeps it (core) if any, else from a marker.
  for (const x of [u, ...more]) if (!raw.has(vnorm(x.versions[0]))) raw.set(vnorm(x.versions[0]), x.versions[0]);
  for (const x of [u, ...more]) for (const v of x.versions.slice(1)) if (!raw.has(vnorm(v))) raw.set(vnorm(v), v.trim());
  // A deleted (empty) version is never the one kept in the text: the text stays visible.
  const keys = [...raw.keys()].sort((a, b) => (!a.trim() !== !b.trim() ? (a.trim() ? -1 : 1) : cmp(a.normalize('NFC'), b.normalize('NFC'))));
  const [first, ...rest] = keys;
  return raw.get(first)! + rest.map((k) => ' ' + formatMarker(raw.get(k)!)).join('');
}

function replaceUnits(t: string[], rep: Map<Unit, string>): string {
  if (!rep.size) return t.join('');
  const sorted = [...rep].sort((a, b) => a[0].s - b[0].s);
  let out = '';
  let pos = 0;
  for (const [u, f] of sorted) {
    out += t.slice(pos, u.s).join('') + f;
    pos = u.e;
  }
  return out + t.slice(pos).join('');
}

/**
 * Sentences with markers aligned before a merge (#32):
 *  - the same versions on both sides, another one kept -> one canonical form on both (both devices
 *    end up with the same text, whoever merged last);
 *  - a side holding exactly the base's versions, only in another order -> the base's form: reordering
 *    is not an edit, so the other side's edit wins and a side's own old version never comes back.
 */
export function alignVersions(base: string, local: string, remote: string): [string, string] {
  if (local === remote || !(hasMark(local) || hasMark(remote))) return [local, remote];
  const tl = tokens(local);
  const tr = tokens(remote);
  const ul = markedUnits(tl);
  const ur = markedUnits(tr);
  if (!ul.length && !ur.length) return [local, remote];
  const repL = new Map<Unit, string>();
  const repR = new Map<Unit, string>();
  const usedL = new Set<Unit>();
  const usedR = new Set<Unit>();
  const queue = (us: Unit[]) => {
    const q = new Map<string, Unit[]>();
    for (const u of us) q.set(u.sig, [...(q.get(u.sig) ?? []), u]);
    return (sig: string) => q.get(sig)?.shift();
  };
  const formOf = (t: string[], u: Unit) => t.slice(u.s, u.e).join('');
  const takeL = queue(ul);
  for (const u of ur) {
    const c = takeL(u.sig);
    if (!c) continue;
    usedL.add(c);
    usedR.add(u);
    // The same form on both sides: nobody changed it – it stays as it is (never re-ordered).
    if (formOf(tl, c).trim() === formOf(tr, u).trim()) continue;
    const f = canonicalForm(c, u);
    if (f !== formOf(tl, c)) repL.set(c, f);
    if (f !== formOf(tr, u)) repR.set(u, f);
  }
  if (hasMark(base)) {
    const tb = tokens(base);
    const ub = markedUnits(tb);
    for (const [us, t, used, rep] of [
      [ul, tl, usedL, repL],
      [ur, tr, usedR, repR],
    ] as const) {
      const takeB = queue(ub);
      for (const u of us) {
        if (used.has(u)) continue;
        const b = takeB(u.sig);
        if (b && formOf(tb, b) !== formOf(t, u)) rep.set(u, formOf(tb, b));
      }
    }
  }
  return [replaceUnits(tl, repL), replaceUnits(tr, repR)];
}

/**
 * Merges a longer text (D-063): conflicts become markers after their sentence. Several conflicts in
 * one sentence are one marker. A marker already in the text is kept, never nested or doubled; a
 * version equal to the kept one is dropped (merging a merge again changes nothing).
 * `check` decides about a conflict found again after it was resolved.
 */
export function mergeMarked(base: string, local: string, remote: string, check?: ConflictCheck, opts: MarkedOptions = {}): { text: string; found: TextConflict[] } {
  const was = wholeMarks;
  wholeMarks = !!opts.marks;
  try {
    // (`check` and `seen` only answer: asked once about the same versions, and again when a remembered result is used.)
    const m = remember(`marked${+!!check}${+!!opts.seen}${+!!opts.narrow}`, [base, local, remote], { check, seen: opts.seen }, (ask) => {
      const inPart = (b: string, l: string, r: string, part?: Part) =>
        mergeMarkedIn(b, l, r, check && ((k, o) => ask('check', k, o) as 'skip' | 'report'), { ...opts, seen: opts.seen && ((k, o) => ask('seen', k, o) as boolean) }, part);
      // Markers are looked for in the whole texts (a version may be anywhere in them).
      if (hasMark(base) || hasMark(local) || hasMark(remote)) return inPart(base, local, remote);
      const { out, head, tail } = onPart(base, local, remote, inPart);
      return { text: head + out.text + tail, found: out.found };
    });
    return { text: m.text, found: m.found.map((f) => ({ ...f })) };
  } finally {
    wholeMarks = was;
  }
}

function mergeMarkedIn(base: string, local: string, remote: string, check: ConflictCheck | undefined, opts: MarkedOptions, part?: Part): { text: string; found: TextConflict[] } {
  [local, remote] = alignVersions(base, local, remote);
  // A side that already has every edit of the other (merging a merge again with the old base, #134):
  // that side as it is – never a sentence or a marker twice.
  if (holds(base, local, remote, part)) return { text: local, found: [] };
  if (holds(base, remote, local, part)) return { text: remote, found: [] };
  if (!hasMark(base)) {
    // ... or has it as a marker's version (the other side's sentence kept in a marker): the local side
    // as it is.
    if (choices(local, base, remote).some((v) => holds(base, v, remote))) return { text: local, found: [] };
    // A marker of the remote side holding text the local side has (not the base's): the local side's
    // own version, kept by the other side in a marker – never brought back as a marker of itself.
    remote = withoutOwn(remote, local, base);
  }
  // Versions the base had in its markers / sentences that the local side has dropped since (resolved
  // or rewritten): never brought back from the other side's markers.
  const versionsOf = (t: string) => {
    const tt = tokens(t);
    const out = new Set<string>();
    for (const u of markedUnits(tt)) for (const v of u.versions) out.add(vnorm(v));
    return out;
  };
  const dropped = hasMark(base) ? versionsOf(base) : new Set<string>();
  if (dropped.size) {
    const kept = versionsOf(local);
    for (const v of [...dropped]) if (kept.has(v) || stripMarkers(local).includes(v)) dropped.delete(v);
  }
  const ps = pieces(base, local, remote, part);
  if (ps.every((p) => 's' in p)) return { text: ps.map((p) => (p as { s: string }).s).join(''), found: [] };
  // Atoms: agreed tokens and conflicts; sentence groups are found in agreed text only (the same on
  // both devices, so the groups and their ids are too).
  type Atom = { t: string } | { l: string; r: string };
  const atoms: Atom[] = [];
  for (const p of ps) if ('s' in p) for (const t of tokens(p.s)) atoms.push({ t });
  else atoms.push(p);
  const tok = (i: number) => {
    const a = atoms[i];
    return a && 't' in a ? a.t : null;
  };
  const toks = atoms.map((a) => ('t' in a ? a.t : '\u0000'));
  /**
   * Sentence groups of the conflicts: [start, end, narrow]. A narrow conflict (#112) is a group of its
   * own and a sentence border for the others; every other conflict takes its whole sentence (D-063).
   */
  const groupsOf = (narrow: Set<number>): [number, number, boolean][] => {
    const gs: [number, number, boolean][] = [];
    atoms.forEach((a, ci) => {
      if ('t' in a) return;
      if (narrow.has(ci)) {
        gs.push([ci, ci + 1, true]);
        return;
      }
      // Start: after the previous sentence end (and the space after it), after a line break, or after
      // a narrow conflict.
      let s = 0;
      for (let j = ci - 1; j >= 0; j--) {
        if (narrow.has(j)) {
          s = j + 1;
          break;
        }
        const t = tok(j);
        if (t === null) continue;
        if (/\n/.test(t)) {
          s = j + 1;
          break;
        }
        if (/^\s+$/.test(t) && j > 0) {
          // Markers right after a sentence belong to it: skip back over them.
          let p = j;
          while (p - 1 >= 0 && isMarker(tok(p - 1) ?? '')) p--;
          if (endsAt(p)) {
            s = j + 1;
            break;
          }
        }
      }
      // End: the next sentence end, plus the markers right after it (or a narrow conflict: its
      // sentence starts there).
      let e = atoms.length;
      for (let j = ci + 1; j < atoms.length; j++) {
        if (narrow.has(j)) {
          e = j;
          break;
        }
        const t = tok(j);
        if (t === null) continue;
        if (/\n/.test(t)) {
          e = j;
          break;
        }
        const x = sentenceEnd(toks, j);
        if (x >= 0 && x <= atoms.length && atoms.slice(j, x).every((y) => 't' in y)) {
          e = x;
          while (e < atoms.length && isMarker(tok(e) ?? '')) e++;
          break;
        }
      }
      if (part?.edge && e === atoms.length) part.edge.reached = true;
      const last = gs[gs.length - 1];
      if (last && !last[2] && s <= last[1]) last[1] = Math.max(last[1], e);
      else gs.push([s, e, false]);
    });
    return gs;
  };
  const side = (from: number, to: number, which: 'l' | 'r') =>
    atoms
      .slice(from, to)
      .map((a) => ('t' in a ? a.t : a[which]))
      .join('');

  // Narrow conflicts (#112, D-098): both sides put a different whole sentence at the same sentence
  // border – the marker holds only that sentence, never the unchanged one next to it. Only when both
  // sides were saved by a version that writes narrow markers (`opts.narrow`), and never for a conflict
  // the wide (older) scope already knows – a record of it in any state, or a marker with one of its
  // versions on either side: older projects stay as they are and nothing is reported again.
  const narrow = new Set<number>();
  // A narrow marker already there (written by a newer app) is kept as it is also when new ones may not
  // be written (one side older): never moved after the next sentence and reported again.
  const hasMarks = (a: Atom) => !('t' in a) && (hasMark(a.l) || hasMark(a.r));
  if (opts.narrow || atoms.some(hasMarks)) {
    const wide = groupsOf(narrow);
    const known = wide.map(([s, e]) => {
      const kept = side(s, e, 'l');
      const alt = side(s, e, 'r');
      const core = stripMarkers(kept).trim();
      const altCore = stripMarkers(alt).trim();
      const marks = [...tokens(kept), ...tokens(alt)].filter(isMarker).map(markerOther);
      if (marks.some((m) => sameVersion(m, core) || sameVersion(m, altCore))) return true;
      return !!opts.seen?.(core, altCore) || check?.(core, altCore) === 'skip';
    });
    atoms.forEach((a, ci) => {
      if ('t' in a) return;
      const g = wide.findIndex(([s, e]) => s <= ci && ci < e);
      if (g >= 0 && known[g]) return;
      const next = tok(ci + 1);
      if (part?.edge && ci + 1 === atoms.length) part.edge.reached = true;
      if (!opts.narrow && !hasMarks(a)) return;
      if (next !== null && isMarker(next)) return;
      const ul = unit(a.l, next);
      const ur = unit(a.r, next);
      if (!ul || !ur) return;
      // One whole sentence on each side at a sentence border, or one whole line at a line border (#111).
      if (ul.sentence && ur.sentence && startsSentence(ci, /^\s/.test(a.l) && /^\s/.test(a.r))) narrow.add(ci);
      else if (ul.line && ur.line && startsLine(ci, /^[^\S\n]*\n/.test(a.l) && /^[^\S\n]*\n/.test(a.r))) narrow.add(ci);
    });
  }
  const groups = groupsOf(narrow);

  /**
   * A side of a conflict as one unit (and the markers after it, from before): no sentence end inside;
   * `sentence` = it ends a sentence, `line` = a line ends after it (or the text). Else null.
   */
  function unit(x: string, next: string | null): { sentence: boolean; line: boolean } | null {
    const t = tokens(x);
    let a = 0;
    while (a < t.length && /^\s+$/.test(t[a])) a++;
    let c = t.length;
    while (c > a && (/^\s+$/.test(t[c - 1]) || isMarker(t[c - 1]))) c--;
    const body = t.slice(a, c);
    if (!body.some((y) => ANCHOR.test(y)) || body.some((y) => isMarker(y) || /\n/.test(y))) return null;
    // Judged with what follows it (white space, a marker, the end – or the next agreed token).
    const ctx = [...t.slice(0, c), ...(c < t.length ? [t[c]] : next !== null ? [next] : [])];
    let k = c - 1;
    while (k > a && CLOSE.test(t[k])) k--;
    while (k > a && END.test(t[k - 1])) k--;
    let sentence = false;
    for (let i = k; i < c; i++) if (END.test(t[i]) && sentenceEnd(ctx, i) === c) sentence = true;
    // No other sentence end inside.
    for (let i = a; i < (sentence ? k : c); i++) if (sentenceEnd(ctx, i) >= 0) return null;
    // A line ends after it: a line break in the white space after it (its own or the next agreed token), or the end.
    const after = t.slice(c).filter((y) => !isMarker(y)).join('');
    const line = /\n/.test(after) || (!after.trim() && (next === null ? true : /\n/.test(next) && /^\s+$/.test(next)));
    return sentence || line ? { sentence, line } : null;
  }
  /** Whether a line starts at conflict `ci` (`nl`: both its sides start with a line break). */
  function startsLine(ci: number, nl: boolean): boolean {
    let p = ci;
    while (p - 1 >= 0 && tok(p - 1) !== null && isMarker(tok(p - 1)!)) p--;
    if (nl) return true;
    if (p === 0) return !part || part.line;
    const t = tok(p - 1);
    return t !== null && /\n/.test(t);
  }
  /** Whether a sentence starts at conflict `ci` (`ws`: both its sides start with white space). */
  function startsSentence(ci: number, ws: boolean): boolean {
    let p = ci;
    while (p - 1 >= 0 && tok(p - 1) !== null && isMarker(tok(p - 1)!)) p--;
    if (p === 0) return true;
    if (narrow.has(p - 1)) return true;
    const t = tok(p - 1);
    if (t === null) return false;
    if (/\n/.test(t)) return true;
    if (/^\s+$/.test(t)) {
      let q = p - 1;
      while (q - 1 >= 0 && tok(q - 1) !== null && isMarker(tok(q - 1)!)) q--;
      return q === 0 || narrow.has(q - 1) || endsAt(q);
    }
    // Glued to the text before it: a sentence ends there only if both sides start with white space.
    if (!ws) return false;
    const before = [...toks.slice(0, p), ' '];
    for (let k = p - 1; k >= 0 && (END.test(before[k]) || CLOSE.test(before[k])); k--) {
      if (END.test(before[k]) && sentenceEnd(before, k) === p) return true;
    }
    return false;
  }
  function endsAt(p: number): boolean {
    // Whether a sentence ends exactly before token `p` (all agreed tokens).
    for (let k = p - 1; k >= 0 && tok(k) !== null && (END.test(tok(k)!) || CLOSE.test(tok(k)!)); k--) {
      if (END.test(tok(k)!) && sentenceEnd(toks, k) === p) return true;
    }
    return false;
  }

  let text = '';
  let pos = 0;
  const found: TextConflict[] = [];
  for (const [s, e] of groups) {
    text += side(pos, s, 'l');
    const kept = side(s, e, 'l');
    const alt = side(s, e, 'r');
    const core = stripMarkers(kept);
    // Other versions: the markers it had, the other side's sentence, the markers that side had.
    const others: string[] = [];
    const add = (v: string) => {
      if (!sameVersion(v, core) && !others.some((o) => sameVersion(o, v))) others.push(v);
    };
    for (const t of tokens(kept)) if (isMarker(t)) add(markerOther(t));
    const altCore = stripMarkers(alt);
    const fresh = !sameVersion(altCore, core) && !tokens(kept).some((t) => isMarker(t) && sameVersion(markerOther(t), altCore));
    let report = fresh;
    if (fresh && check?.(core.trim(), altCore.trim()) === 'skip') report = false;
    if (report) add(altCore.trim());
    for (const t of tokens(alt)) if (isMarker(t) && !dropped.has(vnorm(markerOther(t)))) add(markerOther(t));
    if (report) found.push({ kept: core.trim(), other: altCore.trim() });
    // The kept sentence (trailing space outside), then its markers.
    const m = /\s*$/.exec(core)!;
    const marks = others.map((o) => ' ' + formatMarker(o)).join('');
    text += core.slice(0, m.index) + (core.slice(0, m.index).trim() || text.trim() || part?.from ? marks : marks.trimStart()) + core.slice(m.index);
    pos = e;
  }
  text += side(pos, atoms.length, 'l');
  return { text, found };
}

/**
 * Merges a short text / value-like text (D-063): changes in different places merge; a real conflict
 * keeps the local version whole (no marker) and returns both versions (as merged elsewhere).
 */
export function mergeShort(base: string, local: string, remote: string): { text: string; conflict?: { kept: string; other: string } } {
  const m = remember('short', [base, local, remote], null, () => {
    const { out: ps, head, tail } = hasMark(base) || hasMark(local) || hasMark(remote) ? { out: pieces(base, local, remote), head: '', tail: '' } : onPart(base, local, remote, pieces);
    const side = (w: 'l' | 'r') => head + ps.map((p) => ('s' in p ? p.s : p[w])).join('') + tail;
    return { kept: side('l'), other: ps.every((p) => 's' in p) ? null : side('r') };
  });
  return m.other === null ? { text: m.kept } : { text: m.kept, conflict: { kept: m.kept, other: m.other } };
}

/**
 * Two texts written at different places that only look like one (#695): a word being typed next to the same one („piano
 * a a u okna“) may stand before it or after it. Only where both sides just put something in, one of them such a word,
 * and one way alone leaves the word between them, or both on lines of their own: the text with both; else null.
 */
function beside(base: string, mine: string, theirs: string): string | null {
  const [l, r] = [mine, theirs].map((to) => {
    const d = textDiff(base, to);
    return { ...d, t: to.slice(d.p, d.newEnd) };
  });
  if (l.oldEnd > l.p || r.oldEnd > r.p) return null;
  // (Inside a citation or a link: that is one piece, changed by both.)
  const inside = (at: number) => wholePieces(base).some(([a, b]) => at > a && at < b);
  if (inside(l.p) || inside(r.p)) return null;
  // On two lines: „N" on the empty line between two paragraphs, a word at the end of the first one.
  const [x0, y0] = l.p < r.p ? [l, r] : [r, l];
  if (base.slice(x0.p, y0.p).includes('\n')) return base.slice(0, x0.p) + x0.t + base.slice(x0.p, y0.p) + y0.t + base.slice(y0.p);
  const texts = new Set<string>();
  for (const [x, y] of [[l, r], [r, l]]) {
    if (!/^\s*\S+\s*$/.test(x.t)) continue;
    // (Moved back over the same word.)
    const s = x.p - x.t.length;
    if (s < 0 || base.slice(s, x.p) !== x.t || !/\s/.test(x.t) || y.p < x.p) continue;
    texts.add(base.slice(0, s) + x.t + base.slice(s, y.p) + y.t + base.slice(y.p));
  }
  return texts.size === 1 ? [...texts][0] : null;
}

/**
 * What is being written in a field (`mine`, not saved yet) with the change of the same text that came meanwhile
 * (#679, D-240); `base` = the text both started from. Changes in different places: both. The same place changed
 * differently: the text has mine, `other` = the text with theirs there (the caller records it – never lost silently).
 */
export function mergeTyped(base: string, mine: string, theirs: string, marks = false): { text: string; other?: string } {
  if (theirs === base || theirs === mine) return { text: mine };
  if (mine === base) return { text: theirs };
  const r = marks ? withWholeMarks(() => mergeShort(base, mine, theirs)) : mergeShort(base, mine, theirs);
  if (!r.conflict) return { text: r.text };
  const both = marks ? withWholeMarks(() => beside(base, mine, theirs)) : beside(base, mine, theirs);
  return both === null ? { text: r.text, other: r.conflict.other } : { text: both };
}

/**
 * Whether `now` is `was` written on (#695): 'whole' = nothing of `was` is missing; 'word' = at most the one word (or
 * number) being typed is another one; null = more of it is gone.
 */
export function writtenOn(was: string, now: string): 'whole' | 'word' | null {
  if (was === now) return 'whole';
  const one = textDiff(was, now);
  if (one.oldEnd === one.p) return 'whole';
  let words = 0;
  for (const { gone, put } of wordEdits(was, now)) {
    const d = textDiff(gone, put);
    const cut = gone.slice(d.p, d.oldEnd);
    if (!cut.trim()) continue;
    if (/\s/.test(cut.trim())) return null;
    words++;
  }
  return words === 0 ? 'whole' : words === 1 ? 'word' : null;
}

/** A sign between two digits („12:30“, „1,5“), and one within a word („e-mail“, „O’Neill“): a part of it (#821). */
const SIGN_IN = /^(?:\d[.,:/]\d|[\p{L}\p{M}\p{N}][-'’@][\p{L}\p{N}])$/u;
const inWord = (t: string, i: number): boolean => i >= 0 && i < t.length && (/[\p{L}\p{M}\p{N}]/u.test(t[i]) || SIGN_IN.test(t.slice(Math.max(0, i - 1), i + 2)));
/** Whether what `now` has more than `was` (`d`) begins and ends inside one word of `was`: that word is in two pieces. */
function partsWord(was: string, now: string, d: { p: number; newEnd: number }): boolean {
  // (One or two letters put into it are a correction; more may be another word begun there: „ozvěna“ and „ozvěnhrana“.)
  if (/^[\p{L}\p{M}]{1,2}$/u.test(now.slice(d.p, d.newEnd))) return false;
  // (The same text comes out with it put in sooner where the letters repeat: „žena“ and „žen a žena“.)
  for (let p = d.p; inWord(was, p - 1) && inWord(was, p); p--) if (now[p - 1 + d.newEnd - d.p] !== was[p - 1]) return true;
  return false;
}
/**
 * Whether all of `was` is in `now`, every word of it in one piece (#800) – where somebody else may have written too:
 * „žena“ is not in „žen a Jana“, though no letter is missing. (Who parts a word of their own writes on: `writtenOn`.)
 */
export function allIn(was: string, now: string): boolean {
  if (was === now) return true;
  const one = textDiff(was, now);
  if (one.oldEnd === one.p) return !partsWord(was, now, one);
  return wholeEdits(was, now).every(({ gone, put }) => {
    const d = textDiff(gone, put);
    return !gone.slice(d.p, d.oldEnd).trim() && !partsWord(gone, put, d);
  });
}

/** What of `was` is not in `now` (as `allIn` sees it), by the whole words changed: `gone` was there, `put` is there instead (#810). */
export function lostIn(was: string, now: string): { gone: string; put: string }[] {
  return wholeEdits(was, now).filter(({ gone, put }) => {
    const d = textDiff(gone, put);
    return !!gone.slice(d.p, d.oldEnd).trim() || partsWord(gone, put, d);
  });
}

/** Whether the words put into `base` in `was` are all in `now`, whatever became of the rest of the text (#800). */
export function addedIn(base: string, was: string, now: string): boolean {
  const count = (t: string, part: string) => {
    let n = 0;
    for (let i = t.indexOf(part); i >= 0; i = t.indexOf(part, i + 1)) {
      const e = i + part.length;
      if (!(inWord(t, i - 1) && inWord(t, i)) && !(inWord(t, e - 1) && inWord(t, e))) n++;
    }
    return n;
  };
  // (The same words may be there more than once.)
  return wordEdits(base, was).every(({ put }) => !put.trim() || count(now, put.trim()) >= count(was, put.trim()));
}

/** How many letters are not the same in two texts, their words matched (#695). */
export function lettersApart(a: string, b: string): number {
  return wordEdits(a, b).reduce((n, h) => {
    const d = textDiff(h.gone, h.put);
    return n + d.oldEnd - d.p + d.newEnd - d.p;
  }, 0);
}

/** What was changed from `a` to `b`, by whole words; `at` = where in `a`. */
function wordEdits(a: string, b: string): { gone: string; put: string; at: number }[] {
  const inPart = (x: string, y: string, _: string, part?: Part) => {
    const t = tokens(x);
    let [i, at] = [0, 0];
    return hunks(t, tokens(y), 0, false, undefined, part?.edge).map((h) => {
      while (i < h.s) at += t[i++].length;
      return { gone: t.slice(h.s, h.e).join(''), put: h.t.join(''), at };
    });
  };
  if (hasMark(a) || hasMark(b)) return inPart(a, b, b);
  const { out, head } = onPart(a, b, b, inPart);
  return out.map((h) => ({ ...h, at: h.at + head.length }));
}
/** The same with a time, a number or a word with a sign in it always whole (#821): „12:30“ made „12 a 15:30“, not „ a 15“ put in. */
function wholeEdits(a: string, b: string): { gone: string; put: string }[] {
  const out: { s: number; e: number; put: string }[] = [];
  const within = (i: number) => inWord(a, i - 1) && inWord(a, i);
  for (const { gone, put, at } of wordEdits(a, b)) {
    let [s, e] = [at, at + gone.length];
    while (within(s)) s--;
    while (within(e)) e++;
    const last = out[out.length - 1];
    const all = a.slice(s, at) + put + a.slice(at + gone.length, e);
    // (Two changes of one word.)
    if (last && s < last.e) [last.put, last.e] = [last.put.slice(0, last.put.length - (last.e - at)) + put + a.slice(at + gone.length, e), e];
    else out.push({ s, e, put: all });
  }
  return out.map(({ s, e, put }) => ({ gone: a.slice(s, e), put }));
}

/**
 * `l` already has every edit `r` made to `base` (#134): its own edits (r -> l) never touch r's
 * (r -> base) – something more than white space between them (as one place in `pieces`).
 */
function holds(base: string, l: string, r: string, part?: Part): boolean {
  if (l === r) return true;
  if (r === base) return false;
  const tr = split(r);
  const own = hunks(tr, split(base), 0, false, undefined, part?.edge);
  const other = hunks(tr, split(l), 0, false, undefined, part?.edge);
  const apart = (e: number, s: number) => e <= s && tr.slice(e, s).some((t) => !blank(t));
  // (A marker only added – a pure insertion – may sit right next to an edit: checked below.)
  const markerOnly = (h: Hunk) => h.s === h.e && h.t.some(isMarker) && h.t.every((t) => isMarker(t) || /^\s+$/.test(t));
  if (!other.every((h) => markerOnly(h) || own.every((o) => apart(h.e, o.s) || apart(o.e, h.s)))) return false;
  // The two diffs may align an edit differently (a full stop matched on one, not the other): checked
  // by merging l's own edits alone (the base with them) with r as usual – it must give l, no conflict.
  const t = [...tr];
  for (const h of [...own, ...other].sort((x, y) => y.s - x.s)) t.splice(h.s, h.e - h.s, ...h.t);
  const alone = t.join('');
  // (It has to begin and end as the texts of the part do.)
  if (part && !part.fits(alone)) {
    part.misfit = true;
    return false;
  }
  const ps = pieces(base, alone, r, part);
  return ps.every((p) => 's' in p) && ps.map((p) => (p as { s: string }).s).join('') === l;
}

/**
 * The text with sentences with markers replaced by one of their marker versions with a word `other`
 * typed (not in `base`: the other side's sentence kept in a marker, never a version the text's own side
 * added), in all ways – a few: more than 16 = none.
 */
function choices(t: string, base: string, other: string): string[] {
  if (!hasMark(t)) return [];
  const tt = tokens(t);
  const had = new Set(tokens(stripMarkers(base)));
  const typed = new Set(tokens(stripMarkers(other)).filter((w) => ANCHOR.test(w) && !had.has(w)));
  const vs = markedUnits(tt).map((u) => ({ u, vs: [u.versions[0], ...u.versions.slice(1).filter((v) => tokens(v).some((w) => typed.has(w)))] }));
  if (!vs.length || vs.reduce((n, x) => n * x.vs.length, 1) > 16) return [];
  let out: Map<Unit, string>[] = [new Map()];
  for (const { u, vs: us } of vs) out = out.flatMap((m) => us.map((v) => new Map(m).set(u, v)));
  return out.slice(1).map((m) => replaceUnits(tt, m));
}

/**
 * `t` without the markers that hold the `own` side's version of their sentence: the sentence with that
 * version instead (markers aside) has nothing `own` does not have – never a version that only happens
 * to be somewhere in `own`, nor one the base had.
 */
function withoutOwn(t: string, own: string, base: string): string {
  if (!hasMark(t)) return t;
  const o = stripMarkers(own);
  const b = stripMarkers(base);
  const bn = vnorm(b);
  const tt = tokens(t);
  // The own side with the certain edits of `t` (#145): a marker of the first merge holds the own
  // sentence with them (D-063 – "use the other" never drops them), still the own version.
  let withSure: string | null | undefined;
  const sure = () => {
    if (withSure === undefined) {
      const ps = pieces(b, o, stripMarkers(t));
      withSure = ps.some((p) => !('s' in p)) ? ps.map((p) => ('s' in p ? p.s : p.l)).join('') : null;
    }
    return withSure;
  };
  const drop = new Set<number>();
  for (const u of markedUnits(tt)) {
    for (let i = u.s; i < u.e; i++) {
      if (!isMarker(tt[i])) continue;
      const v = markerOther(tt[i]);
      if (!vnorm(v) || bn.includes(vnorm(v))) continue;
      const tv = stripMarkers(replaceUnits(tt, new Map([[u, v]])));
      if (holds(b, o, tv)) drop.add(i);
      else {
        const s = sure();
        if (s !== null && s !== o && holds(b, s, tv)) drop.add(i);
      }
    }
  }
  return drop.size ? tt.filter((_, i) => !drop.has(i)).join('') : t;
}
