// Issues #61, #30 (D-083): the pure size logic of the Firestore update log – planning documents and
// commits within Firestore's limits, assembling the parts of a large update, delete batches.
import { STALE_GROUP_MS, UPDATE_BYTES, commitTimeoutMs, COMMIT_BYTES, COMMIT_DOCS, deleteBatches, DOC_BYTES, PartAssembler, partId, planCommits } from '../src/cloud/updatelog';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
let seed = 7;
const bytes = (n: number) => {
  const u = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    u[i] = seed & 255;
  }
  return u;
};
const join = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return all;
};
const same = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

// 1. Small updates: one document each, packed into one commit.
{
  const c = planCommits([{ id: 'a', update: bytes(10) }, { id: 'b', update: bytes(20) }]);
  eq('1 small: one commit, two update documents', c.map((x) => [x.docs.map((d) => [d.kind, d.id]), x.completes]), [[[['update', 'a'], ['update', 'b']], ['a', 'b']]]);
}

// 2. Exactly UPDATE_BYTES stays one document (as earlier versions sent it); one byte more becomes parts of ≤ DOC_BYTES.
{
  eq('2 limit: UPDATE_BYTES = one update document', planCommits([{ id: 'a', update: bytes(UPDATE_BYTES) }])[0].docs.map((d) => d.kind), ['update']);
  const c = planCommits([{ id: 'a', update: bytes(UPDATE_BYTES + 1) }]);
  eq('2 limit: UPDATE_BYTES + 1 = two parts', c[0].docs.map((d) => (d.kind === 'part' ? [d.id, d.part, d.parts, d.len, d.data.length] : d.kind)), [[partId('a', 0), 0, 2, UPDATE_BYTES + 1, DOC_BYTES], [partId('a', 1), 1, 2, UPDATE_BYTES + 1, UPDATE_BYTES + 1 - DOC_BYTES]]);
}

// 3. 25 MB: several commits, each within the byte limit; the item completes with the last one only.
{
  const big = bytes(25_000_000);
  const c = planCommits([{ id: 'g', update: big }, { id: 'small', update: bytes(5) }]);
  eq('3 large: several commits', c.length >= 6, true);
  eq('3 large: every commit within COMMIT_BYTES', c.every((x) => x.bytes <= COMMIT_BYTES), true);
  eq('3 large: every document within DOC_BYTES', c.every((x) => x.docs.every((d) => (d.kind === 'part' ? d.data.length : d.u.length) <= DOC_BYTES)), true);
  eq('3 large: completes only once, in order', c.map((x) => x.completes).filter((x) => x.length), [['g', 'small']]);
  const parts = c.flatMap((x) => x.docs).filter((d) => d.kind === 'part');
  eq('3 large: the parts join to the update', same(join(parts.map((d) => (d.kind === 'part' ? d.data : new Uint8Array()))), big), true);
}

// 3b. A group that fits one commit is never split over two (an incomplete group would stay for good).
{
  const c = planCommits([...Array.from({ length: 4 }, (_, i) => ({ id: `k${i}`, update: bytes(700_000) })), { id: 'G', update: bytes(1_500_000) }]);
  const where = c.map((x) => x.docs.filter((d) => d.kind === 'part').length);
  eq('3b group whole in one commit', [where.filter((n) => n > 0).length, where.reduce((a, b) => a + b, 0)], [1, 2]);
  eq('3b still within COMMIT_BYTES, completes in order', [c.every((x) => x.bytes <= COMMIT_BYTES), c.flatMap((x) => x.completes)], [true, ['k0', 'k1', 'k2', 'k3', 'G']]);
}

// 4. Many medium updates: the document count per commit is limited too.
{
  const items = Array.from({ length: 450 }, (_, i) => ({ id: `m${i}`, update: bytes(100) }));
  const c = planCommits(items);
  eq('4 count: ≤ COMMIT_DOCS documents per commit', c.map((x) => x.docs.length), [COMMIT_DOCS, COMMIT_DOCS, 50]);
  eq('4 count: each item completed once, in order', c.flatMap((x) => x.completes), items.map((i) => i.id));
  const med = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, update: bytes(700_000) }));
  eq('4 bytes: 40 × 700 kB within COMMIT_BYTES per commit', planCommits(med).every((x) => x.bytes <= COMMIT_BYTES), true);
}

// 5. Assembler: any order, over several calls; only complete groups; once.
{
  const big = bytes(2_500_000);
  const docs = planCommits([{ id: 'G', update: big }]).flatMap((x) => x.docs);
  const meta = (d: (typeof docs)[number]) => (d.kind === 'part' ? { group: d.group, part: d.part, parts: d.parts, len: d.len, data: d.data } : {});
  const a = new PartAssembler();
  eq('5 asm: parts 2 and 0 – not yet', [a.add(docs[2].id, meta(docs[2])), a.add(docs[0].id, meta(docs[0]))], [null, null]);
  eq('5 asm: not reported as complete yet', a.completedGroups(), []);
  eq('5 asm: the last part gives the whole update', same(a.add(docs[1].id, meta(docs[1])), big), true);
  eq('5 asm: a repeated part gives nothing again', a.add(docs[1].id, meta(docs[1])), null);
  eq('5 asm: complete group with all its documents', a.completedGroups().map((g) => g.sort()), [docs.map((d) => d.id).sort()]);

  // Inconsistent metadata, a part out of range, a wrong id, wrong total, different bytes for one part.
  const bad = (name: string, edit: (m: Record<string, unknown>, i: number) => Record<string, unknown>, ids = docs.map((d) => d.id)) => {
    const b = new PartAssembler();
    const got = docs.map((d, i) => b.add(ids[i], edit(meta(d) as Record<string, unknown>, i)));
    eq(`5 asm bad: ${name} – never applied`, [got.every((g) => g === null), b.completedGroups()], [true, []]);
  };
  bad('another part count', (m, i) => (i === 1 ? { ...m, parts: 4 } : m));
  bad('another length', (m, i) => (i === 2 ? { ...m, len: 1 } : m));
  bad('index out of range', (m, i) => (i === 1 ? { ...m, part: 5 } : m));
  bad('document id not of its part', (m) => m, ['x', 'y', 'z']);
  bad('missing data', (m, i) => (i === 0 ? { ...m, data: undefined } : m));
  bad('parts shorter than the length', (m, i) => (i === 2 ? { ...m, data: (m.data as Uint8Array).subarray(0, 10) } : m));
  {
    const b = new PartAssembler();
    b.add(docs[0].id, meta(docs[0]));
    b.add(docs[0].id, { ...meta(docs[0]), data: bytes(10) });
    b.add(docs[1].id, meta(docs[1]));
    eq('5 asm bad: one part with other bytes – never applied', b.add(docs[2].id, meta(docs[2])), null);
  }
  {
    // Hostile metadata never drives an allocation (security A1): huge / negative length, huge part.
    const b = new PartAssembler();
    const one = bytes(1);
    const tries: [string, Record<string, unknown>][] = [
      [partId('X', 0), { group: 'X', part: 0, parts: 1, len: 2 ** 40, data: one }],
      [partId('Y', 0), { group: 'Y', part: 0, parts: 1, len: -1, data: one }],
      [partId('Z', 0), { group: 'Z', part: 0, parts: 1, len: 2_000_000, data: bytes(2_000_000) }],
      [partId('W', 0), { group: 'W', part: 0, parts: 1_000_000, len: 1_000_000, data: one }],
    ];
    let threw = false;
    let got: unknown[] = [];
    try {
      got = tries.map(([id, m]) => b.add(id, m));
    } catch {
      threw = true;
    }
    eq('5 asm hostile: no exception, nothing applied, reported bad', [threw, got, b.hasBad(), b.completedGroups()], [false, [null, null, null, null], true, []]);
  }
  {
    // A document that is not the part it claims (other id, index out of its own range) neither damages
    // the group it names nor is deleted with it (security G4 Z4).
    const b = new PartAssembler();
    const m0 = meta(docs[0]) as Record<string, unknown>;
    b.add('aaa', m0);
    b.add(partId(m0.group as string, -1), { ...m0, part: -1 });
    b.add(partId(m0.group as string, 9), { ...m0, part: 9 });
    let whole: Uint8Array | null = null;
    for (const d of docs) whole = b.add(d.id, meta(d)) ?? whole;
    eq('5 asm foreign: the group still completes, only its own documents', [same(whole, big), b.hasBad(), b.completedGroups().map((g) => g.sort())], [true, false, [docs.map((d) => d.id).sort()]]);
  }
  {
    const b = new PartAssembler();
    for (const d of docs) b.add(d.id, meta(d));
    b.reject(docs[0].id);
    eq('5 asm: a rejected group is not reported for deletion', b.completedGroups(), []);
  }
  {
    // A retry wrote the same content as another group (new attempt id): both complete, both apply.
    const second = planCommits([{ id: 'G2', update: big }]).flatMap((x) => x.docs);
    const b = new PartAssembler();
    let n = 0;
    for (const d of [...docs, ...second]) if (b.add(d.id, meta(d))) n++;
    eq('5 asm: two groups of one content – both complete', [n, b.completedGroups().length], [2, 2]);
  }
}

// 5b. Stale groups: only incomplete ones nothing was added to for STALE_GROUP_MS; a part without a time
// (not written by the server yet) keeps its group; never a damaged or a complete one.
{
  const now = 1_000 * STALE_GROUP_MS;
  const old = now - STALE_GROUP_MS - 1;
  const b = new PartAssembler();
  const one = bytes(10);
  b.add(partId('old', 0), { group: 'old', part: 0, parts: 2, len: 20, data: one, at: old });
  b.add(partId('fresh', 0), { group: 'fresh', part: 0, parts: 2, len: 20, data: one, at: old });
  b.add(partId('fresh', 1), { group: 'fresh', part: 1, parts: 3, len: 20, data: one, at: now }); // inconsistent: bad
  b.add(partId('mixed', 0), { group: 'mixed', part: 0, parts: 2, len: 20, data: one, at: old });
  b.add(partId('mixed', 1), { group: 'mixed', part: 1, parts: 2, len: 20, data: bytes(5), at: { toMillis: () => now } }); // sum ≠ len: bad
  b.add(partId('notime', 0), { group: 'notime', part: 0, parts: 2, len: 20, data: one });
  b.add(partId('ts', 0), { group: 'ts', part: 0, parts: 2, len: 20, data: one, at: { toMillis: () => old } });
  b.add(partId('done', 0), { group: 'done', part: 0, parts: 1, len: 10, data: one, at: old });
  eq('5b stale: only the old incomplete ones (number or Timestamp)', b.staleGroups(now).sort(), [[partId('old', 0)], [partId('ts', 0)]]);
}

// 5c. A group is its author's: another account's part naming it (other metadata) never damages it.
{
  const big = bytes(2_000_000);
  const docs = planCommits([{ id: 'A', update: big }]).flatMap((x) => x.docs);
  const b = new PartAssembler();
  const d0 = docs[0];
  if (d0.kind === 'part') b.add(d0.id, { group: d0.group, part: 0, parts: d0.parts + 1, len: d0.len, data: d0.data, by: 'evil' });
  let whole: Uint8Array | null = null;
  for (const d of docs) if (d.kind === 'part') whole = b.add(d.id, { group: d.group, part: d.part, parts: d.parts, len: d.len, data: d.data, by: 'author' }) ?? whole;
  eq('5c the author’s group completes despite a foreign part', [same(whole, big), b.completedGroups().length], [true, 1]);
}

// 6. Delete batches keep a group's parts together.
{
  const groups = [Array.from({ length: 150 }, (_, i) => `a${i}`), Array.from({ length: 300 }, (_, i) => `b${i}`)];
  const singles = Array.from({ length: 500 }, (_, i) => `u${i}`);
  const batches = deleteBatches(singles, groups);
  eq('6 deletes: ≤ 400 per batch', batches.every((b) => b.length <= 400), true);
  eq('6 deletes: every id once', batches.flat().sort(), [...groups.flat(), ...singles].sort());
  eq('6 deletes: each group in one batch', groups.map((g) => batches.filter((b) => b.includes(g[0])).every((b) => g.every((id) => b.includes(id)))), [true, true]);
}

// 7. The commit time limit grows with the size.
eq('7 timeout: 20 s for a small commit, more for 4 MiB, ≤ 5 min', [commitTimeoutMs(100), commitTimeoutMs(COMMIT_BYTES) > 120_000, commitTimeoutMs(1e9)], [21_000, true, 300_000]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
