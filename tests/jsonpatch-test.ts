// #759: what changed between two states of a project, applied to the first one gives the second to the letter.
import { applyChange, atLeast, changeOf, snapshot, type Change } from '../src/local/jsonpatch';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};
/** Through JSON, as it is stored. */
const there = (a: unknown, b: unknown) => {
  const from = JSON.stringify(a) ?? 'null';
  const c = changeOf(snapshot(a), b);
  const out = c ? applyChange(JSON.parse(from), JSON.parse(JSON.stringify(c)) as Change) : JSON.parse(from);
  return JSON.stringify(out);
};
const cases: [string, unknown, unknown][] = [
  ['the same', { a: 1, b: [1, { id: 'x' }] }, { a: 1, b: [1, { id: 'x' }] }],
  ['a text', { a: 'x', b: 'y' }, { a: 'x', b: 'z' }],
  ['a key added, one gone', { a: 1, b: 2 }, { b: 2, c: { d: [] } }],
  ['another order of keys', { a: 1, b: 2, c: 3 }, { c: 3, a: 1, b: 4 }],
  ['not there and undefined', { a: undefined, b: 1 }, { a: 1, b: undefined }],
  ['no numbers', { a: 1, b: 0 }, { a: NaN, b: -0, c: [undefined, Infinity] }],
  ['null, an object, an array', { a: null, b: {}, c: [] }, { a: {}, b: [], c: null }],
  ['a paragraph changed', [{ id: '1', t: 'a' }, { id: '2', t: 'b' }, { id: '3', t: 'c' }], [{ id: '1', t: 'a' }, { id: '2', t: 'bb' }, { id: '3', t: 'c' }]],
  ['moved, added, removed', [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }], [{ id: '4' }, { id: '9', t: 'new' }, { id: '1' }, { id: '2', t: 1 }]],
  ['two with the same id', [{ id: '1', t: 'a' }, { id: '1', t: 'b' }], [{ id: '1', t: 'b' }, { id: '1', t: 'c' }, { id: '1', t: 'a' }]],
  ['all gone', [1, 2, 3], []],
  ['repeated', ['a', 'a', 'a'], ['a', 'a']],
  ['without ids', [{ t: 1 }, { t: 2 }], [{ t: 1 }, { t: 3 }]],
  ['another kind of an item', [{ id: '1' }, 'x'], ['x', { id: '1', a: [null] }, null]],
];
for (const [name, a, b] of cases) eq(`${name}`, [there(a, b), there(b, a)], [JSON.stringify(b), JSON.stringify(a)]);

// Whatever it is
let seed = 7;
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const make = (deep: number): unknown => {
  if (rnd(25) === 0) return [undefined, NaN, -0][rnd(3)];
  const k = rnd(deep > 0 ? 9 : 5);
  if (k < 2) return ['a', 'bb', 'ccc', ''][rnd(4)];
  if (k < 5) return [0, 1.5, true, false, null][rnd(5)];
  if (k < 7) return Array.from({ length: rnd(6) }, () => make(deep - 1));
  return Object.fromEntries(Array.from({ length: rnd(6) }, () => [['id', 'x', 'y', '1', '0', 'z'][rnd(6)], make(deep - 1)]));
};
const alter = (v: unknown, deep: number): unknown => {
  if (rnd(9) === 0) return make(deep);
  if (Array.isArray(v)) {
    const out = v.map((x) => (rnd(3) ? x : alter(x, deep - 1)));
    if (rnd(3) === 0) out.splice(rnd(out.length + 1), rnd(2), make(deep - 1));
    if (rnd(5) === 0) out.reverse();
    return out;
  }
  if (v && typeof v === 'object') {
    const e = Object.entries(v).map(([k, x]) => [k, rnd(3) ? x : alter(x, deep - 1)] as const).filter(() => rnd(8));
    return Object.fromEntries(rnd(6) ? e : e.reverse());
  }
  return v;
};
let wrong = '';
for (let i = 0; i < 4000 && !wrong; i++) {
  const a = make(4);
  const b = alter(a, 3);
  if (there(a, b) !== (JSON.stringify(b) ?? 'null')) wrong = `${JSON.stringify(a)} -> ${JSON.stringify(b)}: ${there(a, b)}`;
}
eq('4000 random pairs', wrong, '');

{
  const live = { blocks: [{ id: 'a', text: 'jedna' }], bible: { images: ['velký obrázek'] } };
  const snap = snapshot(live) as typeof live;
  live.blocks[0].text = 'dvě';
  eq('the state taken doesn’t change with the project', [snap.blocks[0].text, JSON.stringify(changeOf(snap, live))], ['jedna', '[1,{"blocks":[2,0,0,[[0,0,[1,{"text":[0,"dvě"]}]]]]}]']);
  const c = changeOf(snap, live)!;
  live.blocks[0].text = 'tři';
  const out = applyChange(snap, c) as typeof live;
  eq('… nor do the changes, nor what they are put into', [out.blocks[0].text, snap.blocks[0].text], ['dvě', 'jedna']);
  live.blocks.push({ id: 'n', text: 'nový' });
  const added = changeOf(snap, live);
  const said = JSON.stringify(added);
  live.blocks[1].text = 'později';
  eq('… nor an item added', JSON.stringify(added), said);
}
{
  const many = Array.from({ length: 3000 }, (_, i) => ({ id: `b${i}`, text: 'odstavec '.repeat(10) + i }));
  const now = many.map((b, i) => (i === 0 || i === 2999 ? { ...b, text: 'jiný' } : b));
  eq('the first and the last paragraph of 3000: a short record', JSON.stringify(changeOf(many, now)).length < 300, true);
}
{
  const refuse = (a: unknown, c: unknown) => {
    try {
      applyChange(a, c as Change);
      return false;
    } catch {
      return true;
    }
  };
  eq('not of this state: refused', [refuse([1], [2, 1, 1, []]), refuse([1], [2, 0, 0, [[3, 1]]]), refuse('x', [1, {}]), refuse({}, [2, 0, 0, []]), refuse([1], [7])], [true, true, true, true, true]);
  // {"a":["xx","yy"]} = 17 characters
  eq('about as long as its JSON, never more', [atLeast({ a: ['xx', 'yy'] }, 14), atLeast({ a: ['xx', 'yy'], b: undefined }, 15), atLeast(null, 4), atLeast(Array(1000).fill({ on: 1 }), 5000)], [true, false, false, true]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
