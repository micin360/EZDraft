// #825 (D-271): a project's JSON made only of what changed, a big text worked on in steps. Every result is compared with
// the plain way of doing it – to the letter.
import './offline-setup';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { valueHash } from '../src/conflicts';
import { contentHash, hashAhead, pieces, utf8Of } from '../src/bigtext';
import { projectJson, sameContentExceptRev } from '../src/projecttext';
import { sameExceptRev } from '../src/local/merge';
import { nextRev, stampOf, tooNew, tooNewJson, APP_LEVEL } from '../src/caps';
import { contentId } from '../src/local/drivelineage';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};
// The same run every time.
let seed = 825;
const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
const TEXT = ['', 'dům', 'příběh "v uvozovkách"', 'řádek\n\tdalší \\ zpět', 'e\u0301 a \u0301', '👩‍👩‍👧 a 𝒳', '\ud800 sám', '\u2028\u2029', '"rev":{', '"rw":99', '}', 'x'.repeat(300)];
const value = (depth: number): unknown => {
  const k = rnd(depth > 0 ? 11 : 7);
  return k === 0 ? pick(TEXT) : k === 1 ? rnd(1000) - 500 : k === 2 ? pick([null, true, false]) : k === 3 ? pick([undefined, NaN, Infinity, -0, 0.1, 1e21]) : k === 4 ? pick(TEXT) + rnd(9) : k === 5 ? () => 1 : k === 6 ? pick([new Date(rnd(1e9)), new String('s'), new Map([[1, 2]]), { toJSON: () => ({ a: 1 }) }])
    : k < 9 ? Array.from({ length: rnd(5) }, () => value(depth - 1))
    : Object.fromEntries(Array.from({ length: rnd(5) }, () => [pick(['a', 'b', 'id', 'rev', '7', '10', 'č', 'toJSON2', 'text']), value(depth - 1)]));
};
type Any = Record<string, unknown>;
const project = (n: number): Any => {
  const p = newProject() as unknown as Any;
  p.blocks = Array.from({ length: n }, (_, i) => ({ id: `b${i}`, type: 'action', text: pick(TEXT) + i, x: value(2) }));
  p.more = value(4);
  return p;
};

// ==================================================================== the text of a project
{
  // Changed in place or replaced, items added, removed, moved, keys in another order – the same as JSON.stringify every time
  const change = (p: Any): Any => {
    const blocks = p.blocks as Any[];
    const at = rnd(blocks.length || 1);
    switch (rnd(12)) {
      case 0: if (blocks[at]) blocks[at].text = `${String(blocks[at].text)}a`; return p;
      case 1: if (blocks[at]) blocks[at] = { ...blocks[at], text: pick(TEXT) }; return p;
      case 2: blocks.splice(at, 0, { id: `n${rnd(1e6)}`, text: pick(TEXT) }); return p;
      case 3: blocks.splice(at, 1); return p;
      case 4: blocks.pop(); return p;
      case 5: return { ...p, blocks: [...blocks].reverse() };
      case 6: p.more = value(4); return p;
      case 7: return Object.fromEntries(Object.entries(p).reverse());
      case 8: if (p.extra) delete p.extra; else p.extra = value(3); return p;
      case 9: blocks.push(...blocks.slice(at, at + 2)); return p; // the same id twice
      case 10: p.blocks = rnd(4) ? blocks.map((b) => ({ ...b })) : []; return p;
      default: return rnd(3) ? { ...p } : project(rnd(6));
    }
  };
  let bad = 0;
  for (let run = 0; run < 60; run++) {
    let p = project(rnd(12));
    for (let i = 0; i < 60; i++) {
      if (projectJson(p) !== JSON.stringify(p)) bad++;
      p = change(p);
    }
  }
  eq('random projects changed step by step: the text is that of JSON.stringify to the letter', bad, 0);
  // The last item gone, all of them, only the first: parts all known, the list is another one
  const p = project(5);
  const cuts = [5, 4, 4, 1, 0, 3].map((n) => ({ ...p, blocks: (p.blocks as Any[]).slice(0, n) }));
  eq('items gone from the end', cuts.map((c) => projectJson(c) === JSON.stringify(c)), Array(6).fill(true));
  // Two projects by turns (the window's and another one's)
  const [a, b] = [project(4), project(7)];
  eq('two projects by turns', [a, b, a, b].map((x) => projectJson(x) === JSON.stringify(x)), Array(4).fill(true));
}
{
  // Writing in one paragraph of a big project: nothing else is put into text again
  const p = normalizeProject(JSON.parse(JSON.stringify({ ...newProject(), blocks: Array.from({ length: 2000 }, (_, i) => ({ id: `b${i}`, type: 'action', text: `Odstavec ${i} ${'slovo '.repeat(12)}` })) }))) as Project;
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'Osoba', aliases: [], images: [`data:image/png;base64,${'A'.repeat(3_000_000)}`] } as never);
  const plain = JSON.stringify;
  let made = 0;
  const counted = (f: () => string) => {
    made = 0;
    JSON.stringify = ((...a: Parameters<typeof plain>) => {
      const r = plain(...a) as string | undefined;
      made += r?.length ?? 0;
      return r;
    }) as typeof plain;
    try {
      return f();
    } finally {
      JSON.stringify = plain;
    }
  };
  const first = counted(() => projectJson(p));
  const whole = made;
  const same = counted(() => projectJson(p));
  const none = made;
  p.blocks[700] = { ...p.blocks[700], text: `${p.blocks[700].text}a` };
  const next = counted(() => projectJson({ ...p, blocks: p.blocks.map((b) => ({ ...b })) }));
  const one = made;
  p.blocks.splice(10, 0, { id: 'novy', type: 'action', text: 'nový' } as Block);
  const more = counted(() => projectJson(p));
  eq('a big project: whole once, nothing when nothing changed, one paragraph when one did', [whole > 3_000_000, first === same, none, one > 0 && one < 1000, made > 0 && made < 1000, next.length, more === plain(p)], [true, true, 0, true, true, first.length + 1, true]);
}

// ==================================================================== a big text in steps
{
  const parts = ['běžný text ', 'e\u0301\u0301', '\u0301', '👩‍👩‍👧', '𝒳', '\ud800', '한국 \u1112\u1161\u11ab', '\u0344', 'ﬁ', 'A'.repeat(50), '\n'];
  const long = (n: number) => {
    let s = '';
    while (s.length < n) s += pick(parts);
    return s;
  };
  const s = long(30_000);
  const cut = [1, 7, 100, 9999].map((step) => pieces(s, step));
  eq('pieces: the whole text, each beginning where nothing joins it to the one before', cut.map((c) => [c.join('') === s, c.slice(1).every((x) => /^[ -~]/.test(x)), c.map((x) => x.normalize('NFC')).join('') === s.normalize('NFC')]), Array(4).fill([true, true, true]));
  const big = `${long(1_300_000)}ř${'\u0301'.repeat(3)}`;
  const want = valueHash(big);
  const id = await contentId(big);
  await hashAhead(big);
  let asked = 0;
  const nfc = String.prototype.normalize;
  String.prototype.normalize = function (this: string, ...a) {
    asked++;
    return nfc.apply(this, a as unknown as []);
  };
  const got = contentHash(big);
  String.prototype.normalize = nfc;
  eq('the hash worked out ahead is the hash, not made again', [got, asked], [want, 0]);
  eq('… and a text of a few characters', contentHash('žluť e\u0301'), valueHash('žluť e\u0301'));
  const plainBytes = new TextEncoder().encode(big);
  const bytes = await utf8Of(big);
  eq('the bytes in steps are those of TextEncoder', [bytes.length, Buffer.compare(Buffer.from(bytes), Buffer.from(plainBytes))], [plainBytes.length, 0]);
  const sum = Buffer.from(await crypto.subtle.digest('SHA-256', plainBytes)).subarray(0, 6).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  eq('a content’s id is the same as before', id, sum);
}
{
  // Alone in the task: never more than one step between two turns of the window
  const big = 'ř'.repeat(4_200_000).replace(/ř{1000}/g, (x) => `${x.slice(1)} `);
  let turns = 0;
  let going = true;
  const tick = () => void (turns++, going && setTimeout(tick, 0));
  setTimeout(tick, 0);
  await hashAhead(big);
  const hashing = turns;
  await utf8Of(big);
  going = false;
  eq('a big text lets the window go on between the steps', [hashing >= 3, turns - hashing >= 3], [true, true]);
}

{
  const own = { a: 1, toJSON: () => ({ b: [1] }) };
  const p = { blocks: [own, { id: 'x', own }, [own]], own };
  eq('an object that says itself what it is written as', projectJson(p), JSON.stringify(p));
}

// ==================================================================== the same but for the stamp
{
  const base = (pad: number) => ({ ...(JSON.parse(JSON.stringify(project(3))) as Any), pad: 'p'.repeat(pad), rev: { updatedAt: 1, version: 1, id: 'aaaaaaaaaa.1', rw: 3 } });
  const other = (p: Any): Any => {
    const q = JSON.parse(JSON.stringify(p)) as Any;
    switch (rnd(8)) {
      case 0: q.rev = { updatedAt: 2, version: 22, id: 'aaaaaaaaaa.2', rw: 3, by: pick(['Jan', 'a}b', '"rev":{']) }; return q;
      case 1: delete q.rev; return q;
      case 2: return Object.fromEntries(Object.entries(q).reverse());
      case 3: (q.blocks as Any[])[0].text = 'jiný'; return q;
      case 4: (q.blocks as Any[])[0].x = { rev: { a: 1 } }; return q;
      case 5: q.rev = { updatedAt: 9, version: 2, anc: { bbbbbbbbbb: 3 } }; return q;
      case 6: (q.blocks as Any[])[1].text = `${String((q.blocks as Any[])[1].text).slice(0, -1)}#`; return q;
      default: return q;
    }
  };
  let bad = 0;
  let yes = 0;
  for (const pad of [10, 1_000_100]) {
    for (let i = 0; i < (pad > 1000 ? 40 : 300); i++) {
      const p = base(pad);
      const [a, b] = [JSON.stringify(other(p)), JSON.stringify(other(p))];
      const want = sameExceptRev(JSON.parse(a) as Project, JSON.parse(b) as Project);
      if (want) yes++;
      if ((await sameContentExceptRev(a, b)) !== want) bad++;
    }
  }
  eq('the same project apart from its stamp: as comparing it whole says', [bad, yes > 60], [0, true]);
}
{
  // The stamps as they are saved: big contents are told apart by their length, never read
  const p = { ...newProject(), blocks: [{ id: 'b1', type: 'action', text: 'x'.repeat(1_000_100) } as Block] } as Project;
  p.rev = nextRev(p);
  const q = { ...p, rev: nextRev(p) };
  const longer = { ...q, blocks: [...q.blocks, { id: 'b2', type: 'action', text: 'a' } as Block] };
  const parse = JSON.parse;
  let long = 0;
  JSON.parse = ((t: string, ...r: []) => ((long += t.length > 100_000 ? 1 : 0), parse(t, ...r))) as typeof JSON.parse;
  const same = await sameContentExceptRev(JSON.stringify(p), JSON.stringify(q));
  const differs = await sameContentExceptRev(JSON.stringify(p), JSON.stringify(longer));
  JSON.parse = parse;
  eq('big contents with the stamps of real saves: told apart without being read', [same, differs, long, !!p.rev?.anc], [true, false, 0, true]);
}
{
  const cases = [{ rev: { version: 1, updatedAt: 1, rw: APP_LEVEL } }, { rev: { version: 1, updatedAt: 1, rw: APP_LEVEL + 1 } }, { rev: { version: 1, updatedAt: 1, rw: 1.5e3 } }, { rw: 99, rev: { version: 1, updatedAt: 1 } }, { a: '"rw":99' }, { rev: { version: 1, updatedAt: 1, rw: '99' } }, ...[0, -1, 1.5, null].map((rw) => ({ rev: { version: 1, updatedAt: 1, rw } })), { rev: null }, {}].flatMap((x) => [JSON.stringify(x), JSON.stringify(x, null, 2)]);
  eq('a newer app’s version told as by reading it', cases.map((c) => tooNewJson(c)), cases.map((c) => tooNew(stampOf(c))));
  eq('… not JSON: no', [tooNewJson('{"rw":99'), tooNewJson(''), tooNewJson(undefined)], [false, false, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
