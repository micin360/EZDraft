// Where a selection is after a colleague's change (#823, D-270) – the pure part: random scripts of words that are all different,
// random changes; no word that was there and not selected is ever selected, none selected and still in its place is lost.
import './offline-setup';
import { movedSelection, type Place } from '../src/keepselection';
import { movedRange } from '../src/livefield';
import { cpuMs } from './cputime';
import { rndFrom } from './rnd';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- one text (the script and every text field)
const at = (was: string, is: string, words: string) => {
  const s = was.indexOf(words);
  const [a, b] = movedRange(was, is, s, s + words.length);
  return is.slice(a, b);
};
for (const [was, is, words, exp] of [
  ['Petr jde domů.', 'Dnes Petr jde domů.', 'jde', 'jde'],
  ['Petr jde domů.', 'Petr jjde domů.', 'jde', 'jde'],
  ['Petr jde domů.', 'Petr jdee domů.', 'jde', 'jde'],
  ['Ano, jde. ano', 'Ano, jde. aano', 'ano', 'ano'],
  ['jde', '(jde)', 'jde', 'jde'],
  ['Petr jde domů.', 'Pan Petr jde pomalu domů.', 'jde', 'jde'],
  ['Petr jde domů.', 'Petr rychle běží domů.', 'jde', 'rychle běží'],
  ['Petr jde domů.', 'Petr domů.', 'jde ', ''],
  ['Petr jde. Pavel jde!', 'Petr jde.', 'jde!', ''],
  ['Ano. Ne, ne, ne.', 'Ano. Ne, ne.', 'ne.', 'ne.'],
  ['Vítr fouká mezi stromy.', 'Studený vítr fouká silně mezi starými stromy.', 'mezi stromy', 'mezi starými stromy'],
  ['a 😀 b', 'a x😀 b', '😀', '😀'],
]) eq(`„${words}“ selected in „${was}“, now „${is}“`, at(was, is, words), exp);
eq('a caret stays between its words', movedRange('Petr jde.', 'Pan Petr jde.', 5, 5), [9, 9]);

eq('deleted up to a word that starts the same', movedRange('mosty; mezi stromy', 'mezi stromy', 0, 7), [0, 0]);
eq('the same word twice, a letter before the second one doubled', movedRange('jde jde', 'jde jjde', 4, 7), [5, 8]);
eq('a word deleted, the same one elsewhere is not selected instead', movedRange('Petr jde. Pavel jde.', 'Petr jde.', 16, 20), [9, 9]);

{
  // The one above ends with the same words: written into, and the selected one deleted at once.
  const was = ['Vítr fouká mezi stromy.', 'Petr jde mezi stromy.', 'Prší.'].map((t) => ({ t }));
  const to = movedSelection(was, was.map((p) => p.t), [was[0], was[2]], (p) => (p === was[0] ? 'Vítr silně fouká mezi stromy.' : p.t), { el: was[1], offset: 9 }, { el: was[2], offset: 4 });
  eq('deleted, the one above ends the same: only what is left', [to?.s.el === was[2], to?.s.offset, to?.e.offset], [true, 0, 4]);
}

{
  // Only the full stop selected in a paragraph deleted, one more written above it at once.
  const was = ['Vítr fouká.', 'Petr jde.', 'Prší.'].map((t) => ({ t }));
  const to = movedSelection(was, was.map((p) => p.t), [was[0], was[2]], (p) => (p === was[0] ? 'Je noc. Vítr. Fouká.' : p.t), { el: was[1], offset: 8 }, { el: was[2], offset: 4 });
  eq('a full stop is no word that stayed', [to?.s.el === was[2], to?.s.offset, to?.e.offset], [true, 0, 4]);
}

for (const [what, above, gone, off, exp, was0 = 'Vítr fouká.'] of [
  ['a comma is the same', 'Vítr fouká. Ne, spí.', 'Ano, jde.', 0, null],
  ['the end of a word is the same', 'Vítr fouká. Je tu most.', 'Bylo mu dost.', 0, null],
  ['… selected from inside that word', 'Vítr fouká. Je tu most.', 'Bylo mu dost.', 10, null],
  ['a word further on is the same', 'Vítr fouká. Ano, spí.', 'Ano, jde.', 0, null],
  ['the end of a new word is the same', 'Vítr ji najde.', 'Ano, jde.', 0, null],
  ['its last words are left', 'Vítr jde domů.', 'Petr dnes jde domů.', 0, 5],
  ['its last words are left, another one written above', 'Studený vítr jde domů.', 'Petr dnes jde domů.', 0, 13],
  ['its words are left, one of them was in what was deleted too', 'Vítr jde na trh.', 'Petr jde na trh.', 0, 5, 'Vítr vane na jih.'],
  ['a word that starts as the deleted one is left', 'Vítr fúrie.', 'Petr fúrie.', 0, 5],
  ['joined to it', 'Vítr fouká.Petr jde.', 'Petr jde.', 0, 11],
  ['joined to it, a word written between, the same words in both', 'Vítr jde. Zas Petr jde.', 'Petr jde.', 0, 14, 'Vítr jde.'],
  ['the one above had the same words, a full stop added', 'Vítr jde.', 'Petr jde.', 0, null, 'Vítr jde'],
  ['the one above had the same words, more of them added', 'On jde. Vítr jde.', 'Petr jde.', 0, null, 'Vítr jde.'],
  ['the one above ended with it', 'Studený vítr. Ne.', 'Ne.', 0, null, 'Vítr. Ne.'],
  ['the one above ended with it, joined', 'Vítr. Ne.Ne.', 'Ne.', 0, 9, 'Vítr. Ne.'],
] as [string, string, string, number, number | null, string?][]) {
  // The one with the start of the selection deleted, the one above written into at once.
  const was = [was0, gone, 'Prší.'].map((t) => ({ t }));
  const text = (p: { t: string }) => (p === was[0] ? above : p.t);
  const go = (el: number, offset: number) => {
    const to = movedSelection(was, was.map((p) => p.t), [was[0], was[2]], text, { el: was[1], offset: off }, { el: was[el], offset });
    return to && [was.indexOf(to.s.el), to.s.offset, was.indexOf(to.e.el), to.e.offset];
  };
  eq(`deleted, written above: ${what}`, go(2, 4), exp === null ? [2, 0, 2, 4] : [0, exp, 2, 4]);
  eq(`… only it selected: ${what}`, go(1, gone.length), exp === null ? [2, 0, 2, 0] : [0, exp, 0, above.length]);
}

{
  // Many paragraphs between them deleted too.
  const was = ['Vítr fouká mezi stromy.', ...Array.from({ length: 700 }, (_, k) => `slovo${k} věta${k}.`), 'Petr jde mezi stromy.', 'Prší.'].map((t) => ({ t }));
  const [first, start, end] = [was[0], was[701], was[702]];
  const to = movedSelection(was, was.map((p) => p.t), [first, end], (p) => (p === first ? 'Vítr silně fouká mezi stromy.' : p.t), { el: start, offset: 0 }, { el: end, offset: 4 });
  eq('a long part deleted, written above: only what is left', [to?.s.el === end, to?.s.offset, to?.e.offset], [true, 0, 4]);
}

// ---- random changes
interface P { t: string }
let bad = 0;
let kept = 0;
for (let seed = 1; seed <= 6000 && bad < 5; seed++) {
  const n = rndFrom(seed);
  let seq = 0;
  const some = (tag: string) => Array.from({ length: 1 + n(4) }, () => `${tag}${seq++};`).join(' ');
  const was: P[] = Array.from({ length: 2 + n(7) }, () => ({ t: n(8) ? some('w') : '' }));
  const texts = was.map((p) => p.t);
  const point = (k: number): Place<P> => ({ el: was[k], offset: n(was[k].t.length + 1) });
  const i = n(was.length);
  const j = i + n(was.length - i);
  let [s, e] = [point(i), point(j)];
  if (i === j && s.offset > e.offset) [s, e] = [e, s];
  const full = (list: readonly P[], text: (p: P) => string, a: Place<P>, b: Place<P>, part = false): Set<string> => {
    const [x, y] = [list.indexOf(a.el), list.indexOf(b.el)];
    const out = new Set<string>();
    for (let k = x; k <= y; k++) {
      const t = text(list[k]);
      for (const m of t.matchAll(/[wn]\d+;/g)) if ((k > x || (part ? m.index + m[0].length > a.offset : m.index >= a.offset)) && (k < y || (part ? m.index + 1 < b.offset : m.index + m[0].length <= b.offset))) out.add(m[0]);
    }
    return out;
  };
  const before = full(was, (p) => p.t, s, e);
  /** Also those selected only partly. */
  const some0 = full(was, (p) => p.t, s, e, true);
  const now = [...was];
  const text = new Map(was.map((p) => [p, p.t]));
  const ops = 1 + (n(3) ? 0 : n(3));
  const did: string[] = [];
  let moved = false;
  /** One moved among the selected ones was joined to them: it is in the middle of the selection. */
  let mixed = false;
  for (let o = 0; o < ops; o++) {
    const k = n(now.length);
    const p = now[k];
    const t = text.get(p)!;
    const cut = [...t.matchAll(/ /g)].map((m) => m.index);
    const what = ['write', 'delete', 'split', 'join', 'move', 'insert', 'erase'][n(7)];
    did.push(`${what} ${k}`);
    if (what === 'write') {
      const c = [0, ...cut.map((x) => x + 1)][n(cut.length + 1)];
      text.set(p, `${t.slice(0, c)}${some('n')} ${t.slice(c)}`);
    } else if (what === 'delete' && now.length > 1) now.splice(k, 1);
    else if (what === 'split' && cut.length) {
      const c = cut[n(cut.length)];
      const q = { t: '' };
      text.set(p, t.slice(0, c)).set(q, t.slice(c + 1));
      now.splice(k + 1, 0, q);
    } else if (what === 'join' && k && t && text.get(now[k - 1])) {
      mixed ||= moved;
      text.set(now[k - 1], text.get(now[k - 1])! + t);
      now.splice(k, 1);
    } else if (what === 'move') {
      mixed ||= did.some((x) => /^(split|join|erase)/.test(x));
      now.splice(k, 1);
      now.splice(n(now.length + 1), 0, p);
      moved = true;
    } else if (what === 'erase' && k) {
      // From inside a paragraph into a later one: the start of the first with the end of the last.
      const u = Math.max(0, k - 1 - n(3));
      const head = text.get(now[u])!;
      const [c, x] = [n(head.length + 1), n(t.length + 1)];
      const word = (y: string, z: number) => (z && z < y.length ? y.lastIndexOf(' ', z) + 1 : z);
      text.set(now[u], head.slice(0, word(head, c)) + t.slice(word(t, x)));
      now.splice(u + 1, k - u);
      mixed ||= moved;
    } else if (what === 'insert') {
      const q = { t: '' };
      text.set(q, some('n'));
      now.splice(k, 0, q);
    }
  }
  const to = movedSelection(was, texts, now, (p) => text.get(p)!, s, e);
  const all = now.map((p) => text.get(p)!).join('|');
  const ends = to && [to.s, to.e].every((p) => now.includes(p.el) && p.offset >= 0 && p.offset <= text.get(p.el)!.length) && now.indexOf(to.s.el) <= now.indexOf(to.e.el);
  const after = ends ? full(now, (p) => text.get(p)!, to.s, to.e) : new Set<string>();
  const extra = mixed || (ends && to.s.el === to.e.el && to.s.offset === to.e.offset) ? [] : [...(ends ? full(now, (p) => text.get(p)!, to.s, to.e, true) : [])].filter((x) => x[0] === 'w' && !some0.has(x));
  const lost = ops === 1 && !moved ? [...before].filter((x) => all.includes(x) && !after.has(x)) : [];
  kept += after.size;
  if (ends && !extra.length && !lost.length) continue;
  bad++;
  console.log(`FAIL seed ${seed}: ${did.join(', ')}\n  was ${JSON.stringify(texts)} ${i}:${s.offset}–${j}:${e.offset}\n  now ${JSON.stringify(now.map((p) => text.get(p)))} ${to && `${now.indexOf(to.s.el)}:${to.s.offset}–${now.indexOf(to.e.el)}:${to.e.offset}`}\n  more ${extra} lost ${lost}`);
}
eq('random changes: nothing more selected, nothing lost', [bad, kept > 5000], [0, true]);

// ---- a whole script replaced: quickly, a caret or a place in it
{
  const mk = (tag: string) => Array.from({ length: 3000 }, (_, k) => ({ t: `${tag}${k} jde pomalu přes náměstí a dívá se do oken, kde se svítí. ` }));
  const [was, now] = [mk('Petr'), mk('Jana')];
  const t0 = cpuMs();
  const all = movedSelection(was, was.map((p) => p.t), now, (p) => p.t, { el: was[10], offset: 3 }, { el: was[2990], offset: 5 });
  const kept = movedSelection(was, was.map((p) => p.t), [was[0], ...now], (p) => p.t, { el: was[0], offset: 3 }, { el: was[2990], offset: 5 });
  const ms = cpuMs() - t0;
  eq('another script under the selection: a caret, or what stayed', [all?.s === all?.e, kept?.s.offset, kept?.e.el === was[0], kept?.e.offset === was[0].t.length], [true, 3, true, true]);
  eq(`… in no time (${Math.round(ms)} ms)`, ms < 400, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
