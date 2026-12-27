// The merge of texts and of their formatting gives the same as before it was made faster (#756, mergetext-before.ts and
// mergespans-before.ts): many random texts edited by two; and a long text is no longer gone through as a whole.
import * as now from '../src/local/mergetext';
import * as was from './mergetext-before';
import { mergeSpans, tidy, type Span } from '../src/textmarks';
import { mergeSpans as mergeSpansWas } from './mergespans-before';
import { inPair, textDiff } from '../src/textdiff';
import { isMarker } from '../src/conflicts';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const check = (name: string, ok: boolean, more = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` ${more}`}`);
};

let seed = 0;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T>(l: readonly T[]): T => l[int(l.length)];
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

const FEW = ['a', 'i', 'Petr', 'jde', 'jde', 'okno', 'Ano', 'ne'];
const WORDS = [...FEW, 'káva', 'káva'.normalize('NFD'), 'Žlutý', 'kůň'.normalize('NFD'), 'sedí', 'u', 'okna', 'např', 'dr', 'tj', 'atd', '3', '12', 'B', '😀', '👨‍👩‍👧', '🇨🇿', 'Dé', 'Řekl', '\u0301', 'slovo_dvě', '„ano', 'x-y', '(tak)', '[viz', 'dál]', '{', '}', '@', '|'];
const MARKS = ['[@Novák 2020|src-1a2b]', '[@Novák|src-1a2b, s. 5]', '[@|src-9]', '[[Petr]]', '[[Dům u lesa. Starý]]', '[[', ']]', '[@', '[[ ]]', '[@Kdo. Co|src-1a2b,\n s. 1]', '[[Dům u lesa.]]', '[@Kdo ví.|src-3]'];
const MARKERS = [' ⟦druhá verze: Petr jde.⟧', ' {{druhá verze: Ano. Ne.}}', ' ⟦druhá verze: ⟧', '⟦', '{{'];
const ENDS = ['.', '.', '.', '.', '!', '?', '…', '...', '?!', '.“', '.)', '."', '', ',', ':'];
const GAPS = [' ', ' ', ' ', ' ', ' ', ' ', '  ', '\n', '\n\n', ' \n', '\n ', '\u00a0', '\r\n', '', '\t'];

/** What texts are made of this time. */
interface Kind {
  words: readonly string[];
  marks: number;
  markers: number;
  /** Sentences said again and again. */
  again: number;
}
const sentence = (k: Kind, said: string[]): string => {
  if (said.length && rnd() < k.again) return pick(said);
  const s = times(1 + int(6), () => (rnd() < k.marks ? pick(MARKS) : rnd() < k.markers ? pick(MARKERS) : pick(k.words))).join(rnd() < 0.95 ? ' ' : pick(GAPS)) + pick(ENDS) + (rnd() < k.markers ? pick(MARKERS) : '');
  said.push(s);
  return s;
};
const make = (k: Kind, n: number, said: string[]): string => times(n, () => sentence(k, said) + pick(GAPS)).join('') + (rnd() < 0.5 ? sentence(k, said) : '');

/** One edit of a text near `at` (or anywhere). */
const edit = (t: string, at: number, k: Kind, said: string[]): string => {
  const near = rnd() < 0.85 ? Math.max(0, Math.min(t.length, at + int(30) - 15)) : int(t.length + 1);
  const word = () => (rnd() < k.marks ? pick(MARKS) : pick(k.words));
  const spot = (i: number) => {
    const j = t.indexOf(' ', i);
    return j < 0 ? t.length : j;
  };
  switch (int(9)) {
    case 0: // letters written somewhere
      return t.slice(0, near) + word().slice(0, 1 + int(3)) + t.slice(near);
    case 1: { // words after a word
      const s = spot(near);
      return t.slice(0, s) + ' ' + times(1 + int(3), word).join(' ') + t.slice(s);
    }
    case 2: { // a word again
      const s = spot(near);
      const e = spot(s + 1);
      return t.slice(0, e) + t.slice(s, e) + t.slice(e);
    }
    case 3: // a piece away
      return t.slice(0, near) + t.slice(near + 1 + int(rnd() < 0.3 ? 40 : 6));
    case 4: { // a word replaced
      const s = spot(near);
      return t.slice(0, s) + ' ' + word() + t.slice(spot(s + 1));
    }
    case 5: { // a whole sentence (also one said before)
      const s = /[.!?…]\s/.exec(t.slice(near));
      const i = s ? near + s.index + 2 : t.length;
      return t.slice(0, i) + sentence(k, said) + pick(GAPS) + t.slice(i);
    }
    case 6: { // a sentence away
      const s = /[.!?…]\s/.exec(t.slice(near));
      if (!s) return t.slice(0, near);
      const i = near + s.index + 2;
      const e = /[.!?…]\s/.exec(t.slice(i));
      return t.slice(0, i) + (e ? t.slice(i + e.index + 2) : '');
    }
    case 7: // white space
      return t.slice(0, near) + pick(GAPS) + t.slice(near + int(2));
    default: // a punctuation mark
      return t.slice(0, near) + pick(ENDS) + t.slice(near);
  }
};

const show = (r: unknown) => JSON.stringify(r);
const said1 = (kept: string, other: string): 'skip' | 'report' => ((kept.length * 7 + other.length) % 3 ? 'report' : 'skip');
const seen1 = (kept: string, other: string): boolean => (kept.length + other.length) % 4 === 0;
type Lib = Pick<typeof now, 'mergeMarked' | 'mergeShort' | 'mergeTyped' | 'writtenOn' | 'lettersApart' | 'alignVersions' | 'withWholeMarks'>;
const OPTS: [string, (m: Lib, b: string, l: string, r: string) => unknown][] = [
  ['mergeMarked', (m, b, l, r) => m.mergeMarked(b, l, r)],
  ['mergeMarked narrow', (m, b, l, r) => m.mergeMarked(b, l, r, undefined, { narrow: true })],
  ['mergeMarked narrow, marks', (m, b, l, r) => m.mergeMarked(b, l, r, undefined, { narrow: true, marks: true })],
  ['mergeMarked check', (m, b, l, r) => m.mergeMarked(b, l, r, said1, { marks: true })],
  ['mergeMarked check, seen, narrow', (m, b, l, r) => m.mergeMarked(b, l, r, said1, { narrow: true, seen: seen1 })],
  ['mergeShort', (m, b, l, r) => m.mergeShort(b, l, r)],
  ['mergeTyped', (m, b, l, r) => m.mergeTyped(b, l, r)],
  ['mergeTyped marks', (m, b, l, r) => m.mergeTyped(b, l, r, true)],
  ['writtenOn', (m, b, l) => m.writtenOn(b, l)],
  ['lettersApart', (m, _, l, r) => m.lettersApart(l, r)],
  ['lettersApart marks', (m, _, l, r) => m.withWholeMarks(() => m.lettersApart(l, r))],
  ['alignVersions', (m, b, l, r) => m.alignVersions(b, l, r)],
];
let told = 0;
const same = (what: string, b: string, l: string, r: string) => {
  for (const [name, f] of OPTS) {
    const x = show(f(now, b, l, r));
    const y = show(f(was, b, l, r));
    // (Asked again: the result remembered.)
    if (x === y && show(f(now, b, l, r)) === y) continue;
    fails++;
    if (told++ < 6) console.log(`FAIL ${what} ${name}\n     base ${show(b).slice(0, 1500)}\n     mine ${show(l).slice(0, 1500)}\n     thrs ${show(r).slice(0, 1500)}\n     got ${x.slice(0, 1500)}\n     exp ${y.slice(0, 1500)}`);
  }
};
const run = (what: string, from: number, runs: number, size: () => number) => {
  const before = fails;
  now.work.parts = 0;
  let conflicts = 0;
  let long = 0;
  for (let s = from; s < from + runs; s++) {
    seed = Math.imul(s, 7919) + 13;
    const k: Kind = { words: rnd() < 0.4 ? FEW : WORDS, marks: rnd() < 0.3 ? 0.12 : 0, markers: rnd() < 0.12 ? 0.08 : 0, again: pick([0, 0.2, 0.7]) };
    const said: string[] = [];
    const b = make(k, size(), said);
    const at = int(b.length + 1);
    let l = b;
    let r = b;
    // (The same edit on both sides first, now and then.)
    if (rnd() < 0.25) l = r = edit(b, at, k, said);
    for (let i = int(4); i >= 0; i--) l = edit(l, at, k, said);
    for (let i = int(4); i >= 0; i--) r = edit(r, at, k, said);
    long = Math.max(long, b.length);
    same(`${what}, seed ${s}:`, b, l, r);
    // A merge merged again.
    if (s % 5 === 0) {
      const m = was.mergeMarked(b, l, r, undefined, { narrow: true });
      if (m.found.length) conflicts++;
      same(`${what}, seed ${s} again:`, b, m.text, r);
    }
  }
  check(`${what}: ${runs} random texts merge as before`, fails === before, `${fails - before} differ`);
  console.log(`     (the longest ${long} characters, ${now.work.parts} merges on a part of the text, ${conflicts} with a conflict)`);
  // (A test that never takes a part, or never has a conflict, would say nothing.)
  check(`${what}: a part was taken often and there were conflicts`, now.work.parts > runs * 2 && conflicts > runs / 100, `${now.work.parts}, ${conflicts}`);
};
const env = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const from = Number(env.EZDRAFT_MERGE_SEED ?? 1);
const more = Number(env.EZDRAFT_MERGE_TIMES ?? 1);
run('short texts', from, 4000 * more, () => 1 + int(5));
run('longer texts', from, 1200 * more, () => 6 + int(30));
run('long texts', from, 40 * more, () => 150 + int(500));

// Both rewrite one sentence and put in the same one – often one said before or after it already.
{
  const before = fails;
  for (let s = from; s < from + 1500 * more; s++) {
    seed = Math.imul(s, 104729) + 5;
    const k: Kind = { words: rnd() < 0.5 ? FEW : WORDS, marks: rnd() < 0.5 ? 0.25 : 0, markers: 0, again: 0.2 };
    const said: string[] = [];
    const list = times(2 + int(8), () => sentence(k, said));
    const i = int(list.length);
    const put = rnd() < 0.7 ? pick(list) : sentence(k, said);
    const other = () => (rnd() < 0.3 ? edit(list[i], int(9), k, said) : sentence(k, said));
    const side = () => {
      const mine = rnd() < 0.2 ? [] : [rnd() < 0.2 ? list[i] : other()];
      return [...list.slice(0, i), ...(rnd() < 0.5 ? [put, ...mine] : [...mine, put]), ...list.slice(i + 1)].join(gap);
    };
    const gap = pick([' ', ' ', ' ', '\n']);
    same(`the same sentence put in, seed ${s}:`, list.join(gap), side(), side());
  }
  check('the same sentence put in by both: 1500 random texts merge as before', fails === before, `${fails - before} differ`);
}

// Lines put in by both in the middle of a line, right after a sentence: not at a line's start (D-098).
same('lines after a sentence:', 'Ano. Petr jde dál. Konec dne.', 'Ano. Pavel\nPetr jde dál. Konec dne.', 'Ano. Pan\nPetr jde dál. Konec dne.');
same('lines at a line start:', 'Ano.\nPetr jde dál. Konec dne.', 'Ano.\nPavel\nPetr jde dál. Konec dne.', 'Ano.\nPan\nPetr jde dál. Konec dne.');

eq('what is a marker', ['⟦druhá verze: x⟧', ' {{druhá verze: x}}', 'druhá verze: x⟧', '{{x}}', '}', '⟦druhá verze: x⟧ ', '⟦druhá verze: x⟧\n'].map(isMarker), [true, true, false, false, false, false, false]);

// ---- formatting
{
  const before = fails;
  const len = 60;
  const span = (): Span => {
    const s = int(len + 6) - 3;
    const e = s + int(14);
    const k = pick(['bold', 'italic', 'underline', 'strike', 'highlight', 'highlight', 'footnote'] as const);
    return k === 'highlight' ? { s, e, k, c: pick(['yellow', 'green', 'blue'] as const) } : k === 'footnote' ? { s, e: s + 1, k, n: { id: pick(['n1', 'n2', 'n3']), text: pick(['', 'pozn.', 'jiná']) } } : ({ s, e, k } as Span);
  };
  let empty = 0;
  for (let s = from; s < from + 20_000 * more; s++) {
    seed = s * 31;
    const text = times(len, () => pick(['a', 'b', ' ', '😀', 'č', '\n'])).join('').slice(0, int(len + 1));
    const b = times(int(4), span);
    const side = () => (rnd() < 0.2 ? [] : [...b.filter(() => rnd() < 0.7), ...times(int(3), span)]);
    const [l, r] = [side(), side()];
    const given = rnd() < 0.5 ? [b, l, r].map((x) => tidy(x, text.length)) : [b, l, r];
    const x = show(mergeSpans(given[0], given[1], given[2], text));
    const y = show(mergeSpansWas(given[0], given[1], given[2], text));
    if (y === '[]') empty++;
    if (x !== y && ++fails - before < 4) console.log(`FAIL formatting, seed ${s}: ${show([text, ...given])}\n     got ${x}\n     exp ${y}`);
  }
  check('formatting: random formats merge as before', fails === before);
  check('formatting: most of them had some', empty < 10_000 * more, String(empty));
}

// ---- where two texts differ (compared by pieces of 256 characters): as a character at a time
{
  const slow = (a: string, b: string) => {
    const max = Math.min(a.length, b.length);
    let p = 0;
    while (p < max && a[p] === b[p]) p++;
    if (inPair(a, p) || inPair(b, p)) p--;
    let s = 0;
    while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    if (inPair(a, a.length - s) || inPair(b, b.length - s)) s--;
    return { p, oldEnd: a.length - s, newEnd: b.length - s };
  };
  const before = fails;
  for (let s = from; s < from + 6000; s++) {
    seed = s * 17;
    const a = times(int(pick([4, 40, 900])), () => pick(['a', 'a', 'a', 'b', '😀', '😁'])).join('');
    const at = int(a.length + 1);
    const b = a.slice(0, at) + pick(['', 'a', 'b', '😀', a]) + a.slice(at + int(3));
    if (show(textDiff(a, b)) !== show(slow(a, b)) && ++fails - before < 4) console.log(`FAIL textDiff ${show([a, b])}: got ${show(textDiff(a, b))} exp ${show(slow(a, b))}`);
  }
  check('where two texts differ: as a character at a time', fails === before);
}

// ---- how much of a long text is gone through (the work, not the time)
{
  const NOTE = 'Kavárna stojí na rohu. Petr sedí u okna a čeká.';
  const rest = (n: number) => times(n, (i) => ` Slovo za slovem o kavárně číslo ${i % 50} dnes.`).join('');
  const work = (n: number, marks = false): [number, number] => {
    const base = `${rest(n).trim()} ${NOTE}${rest(n)}`;
    const mine = base.replace('čeká.', 'čeká na Janu.');
    const theirs = base.replace('čeká.', 'čeká u piana.');
    const before = { ...now.work };
    now.mergeMarked(base, mine, theirs, () => 'report', { narrow: true, marks });
    now.mergeTyped(base, mine, theirs, marks);
    now.writtenOn(base, mine);
    now.lettersApart(mine, theirs);
    return [now.work.split - before.split, now.work.chars - before.chars];
  };
  const small = work(10);
  const big = work(250);
  console.log(`     (splits and characters: ${small.join(' / ')} in a text of 800 characters, ${big.join(' / ')} in one of 20 000)`);
  check('a long text: no more work than in a short one', big[0] <= small[0] + 4 && big[1] <= small[1] * 1.2 + 200, show([small, big]));
  check('... a part of it, not the whole', big[1] < 20_000, String(big[1]));
  const again = work(250);
  check('the same merge again: remembered', again[1] < big[1] / 2, show([big, again]));
  const linked = work(251, true);
  check('a field with links and citations: the same', linked[1] < 20_000, String(linked[1]));

  // Written at both ends of it: all of it has to be taken, each version split only once.
  const all = `${NOTE}${rest(252)} Jana sedí.`;
  const start = now.work.chars;
  const both = now.mergeMarked(all, all.replace('čeká.', 'čeká na Janu.'), all.replace('sedí.', 'sedí doma.'), () => 'report', { narrow: true });
  eq('written at both ends of a long text: both kept', both, { text: all.replace('čeká.', 'čeká na Janu.').replace('Jana sedí.', 'Jana sedí doma.'), found: [] });
  check('... each version split once', now.work.chars - start < all.length * 5, `${now.work.chars - start} of ${all.length}`);

  // A remembered result is not given when the caller now says something else about it.
  const args = ['Petr jde domů.', 'Petr běží domů.', 'Petr letí domů.'] as const;
  const a = now.mergeMarked(...args, () => 'report');
  a.found[0].kept = 'changed by the caller';
  eq('the same conflict, resolved meanwhile', now.mergeMarked(...args, () => 'skip'), was.mergeMarked(...args, () => 'skip'));
  eq('... and reported again', now.mergeMarked(...args, () => 'report'), was.mergeMarked(...args, () => 'report'));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
