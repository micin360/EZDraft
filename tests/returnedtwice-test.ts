// One stash item (an omitted scene, an alternate) returned by two or three people at once, before they hear of each other
// (#772): where only one of them wrote into a paragraph the script has that text, no record is made – whatever order the
// updates come in. Written into by both: as before, one in the script and nothing lost without a record.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { omitScene, returnItem, takeSelection, unomitScene, type ScriptResult } from '../src/stash';
import { cycleAlt } from '../src/alts';
import { newProject, type Block, type MarkedBlock, type Project } from '../src/types';
import { groupMarks, type Span } from '../src/textmarks';
import { cpuMs } from './cputime';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const ok = (r: ScriptResult): MarkedBlock[] => {
  if ('error' in r) throw new Error(r.error);
  return r.script;
};
let made = 0;
const nid = () => `n${++made}`;

class Person {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  marks = new Map<string, readonly Span[]>();
  constructor(readonly client: number) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  read() {
    this.p = clone(this.e.read(this.p));
    this.marks = groupMarks(this.p.textMarks);
  }
  /** Sends what is on the screen; the update of it. */
  push(): Uint8Array {
    const had = Y.encodeStateVector(this.e.doc);
    this.e.pushBlocks(this.p.blocks, this.marks, () => this.p.alts);
    this.e.pushData(this.p);
    return Y.encodeStateAsUpdate(this.e.doc, had);
  }
  text(id: string) {
    return this.p.blocks.find((b) => b.id === id)?.text;
  }
  write(id: string, f: (t: string) => string): Uint8Array {
    const b = this.p.blocks.find((x) => x.id === id)!;
    b.text = f(b.text);
    return this.push();
  }
}
const give = (from: Person, to: Person) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const records = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [String(c.kept ?? ''), String(c.other ?? '')]);
const shown = (p: Project) => JSON.stringify([p.blocks, p.textMarks ?? [], p.stash?.paras ?? [], records(p), p.alts ?? []]);
/** Everybody hears of everything; whether all of them have the same then and nobody writes any more. */
const settle = (all: Person[]): string => {
  for (let i = 0; i < 6; i++) {
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    for (const x of all) x.read();
  }
  const still = all.map((x) => Buffer.from(Y.encodeStateAsUpdate(x.e.doc)).toString('base64'));
  for (const x of all) for (const y of all) if (x !== y) give(x, y);
  for (const x of all) x.read();
  if (all.some((x, i) => Buffer.from(Y.encodeStateAsUpdate(x.e.doc)).toString('base64') !== still[i])) return 'writes on';
  return all.every((x) => shown(x.p) === shown(all[0].p)) ? '' : 'differs';
};
const permutations = <T>(l: T[]): T[][] => (l.length < 2 ? [l] : l.flatMap((x, i) => permutations([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));

const START = [B('s1', 'INT. DŮM - NOC', 'scene'), B('a', 'Ticho.'), B('k1', 'Klid v domě.'), B('k2', 'Hodiny tikají.'), B('k3', 'Pes spí.'), B('z', 'Konec.')];
/** `n` people with the script, the paragraphs `ids` put into the stash by the first one. */
const people = (clients: number[], ids: string[], change?: (p: Person) => void): Person[] => {
  const all = clients.map((c) => new Person(c));
  const start = newProject(clone(START));
  all[0].e.seed(start);
  all[0].e.pushData(start);
  all[0].read();
  change?.(all[0]);
  if (ids.length) {
    const last = all[0].p.blocks.find((b) => b.id === ids[ids.length - 1])!;
    all[0].p.blocks = ok(takeSelection(all[0].p, all[0].p.blocks, { id: ids[0], offset: 0 }, { id: last.id, offset: last.text.length }, '', 1, () => 'i1'));
    all[0].push();
  }
  for (const x of all.slice(1)) give(all[0], x);
  for (const x of all) x.read();
  return all;
};
const back = (x: Person, after = 'a') => {
  const at = x.p.blocks.find((b) => b.id === after)!;
  x.p.blocks = ok(returnItem(x.p, x.p.blocks, 'i1', { id: after, offset: at.text.length }, nid));
  return x.push();
};

// ---- two people, a third one looking on: every order of the updates, a read after each or only at the end
{
  const edits: [string, (t: string) => string][] = [
    ['typed after it', (t) => `${t} Venku prší. Někdo klepe.`],
    ['typed before it', (t) => `Noc. ${t}`],
    ['typed in the middle', (t) => t.replace('v domě', 've starém domě')],
    ['a word deleted', (t) => t.replace(' v domě', '')],
    ['a word replaced', (t) => t.replace('domě', 'lese')],
    ['cleared', () => ''],
    ['an emoji', (t) => `${t} 😀`],
  ];
  for (const [name, f] of edits) {
    const want = f('Klid v domě.');
    const bad: unknown[] = [];
    let n = 0;
    for (const clients of permutations([1, 2, 3])) {
      for (const order of permutations([0, 1, 2])) {
        for (const each of [true, false]) {
          for (const place of ['a', 'z']) {
            const all = people(clients, ['k1']);
            const [a, b, c] = all;
            const updates = [back(b, place), b.write('k1', f), back(a)];
            for (const i of order) {
              Y.applyUpdate(c.e.doc, updates[i], REMOTE_ORIGIN);
              if (each) c.read();
            }
            c.read();
            if (each) give(c, a);
            const end = settle(all);
            const got = [end, a.p.blocks.filter((x) => x.id === 'k1').map((x) => x.text), a.p.blocks.length, records(a.p)];
            n++;
            if (JSON.stringify(got) !== JSON.stringify(['', [want], 6, []])) bad.push([clients, order, each, place, got]);
          }
        }
      }
    }
    eq(`${name}: the script has it, no record (${n} orders)`, [bad.length, bad[0]], [0, undefined]);
  }
}

// ---- typing on while the others hear of it (a slow connection), three people returning it
{
  const bad: unknown[] = [];
  let n = 0;
  for (const clients of permutations([1, 2, 3])) {
    for (const steps of permutations(['A', 'C', 'a', 'c'])) {
      const all = people(clients, ['k1']);
      const [a, b, c] = all;
      for (const x of all) back(x);
      for (const [i, s] of steps.entries()) {
        b.write('k1', (t) => `${t}${' ježek'.slice(i * 2, i * 2 + 2)}`);
        // Capitals: hears of what B has; small ones: and B hears of them, its next letters are written over that.
        const x = s.toUpperCase() === 'A' ? a : c;
        give(b, x);
        x.read();
        if (s === 'a' || s === 'c') {
          give(x, b);
          if (n % 2) b.read();
        }
      }
      const end = settle(all);
      const got = [end, a.text('k1'), a.p.blocks.length, records(a.p)];
      n++;
      if (JSON.stringify(got) !== JSON.stringify(['', 'Klid v domě. ježek', 6, []])) bad.push([clients, steps, got]);
    }
  }
  eq(`three returned it, one types on meanwhile: all of it once, no record (${n} orders)`, [bad.length, bad[0]], [0, undefined]);
}

// ---- both wrote into it: one in the script, the other one in the list – as before
for (const clients of [[1, 2], [2, 1]]) {
  const all = people(clients, ['k1']);
  const [a, b] = all;
  for (const x of all) back(x);
  a.write('k1', (t) => `${t} Prší.`);
  b.write('k1', (t) => `${t} Sněží.`);
  const end = settle(all);
  eq(`written into by both (${clients}): one in the script, the other one told`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].sort(), records(a.p).length], ['', ['Klid v domě. Prší.', 'Klid v domě. Sněží.'], 1]);
}
// … a third one returned it and wrote nothing: one of the two texts, the other one told – never a mixture of them
for (const clients of permutations([1, 2, 3])) {
  for (const place of ['a', 'z']) {
    const all = people(clients, ['k1']);
    const [a, b, c] = all;
    back(a, place);
    back(b);
    back(c, place);
    a.write('k1', (t) => `${t} Prší.`);
    b.write('k1', (t) => `Noc. ${t}`);
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    const end = settle(all);
    eq(`written into by two of three (${clients}, ${place})`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].sort(), a.p.blocks.length], ['', ['Klid v domě. Prší.', 'Noc. Klid v domě.'], 6]);
  }
}
for (const clients of [[1, 2], [2, 1]]) {
  for (const [name, f, g] of [
    ['one deleted, the other one typed', (t: string) => t.replace(' v domě', ''), (t: string) => `${t} Sněží.`],
    ['both deleted', (t: string) => t.replace(' v domě', ''), (t: string) => t.replace('Klid ', '')],
    ['one wrote it over whole', () => 'Nahoře hoří.', (t: string) => `${t} Sněží.`],
  ] as [string, (t: string) => string, (t: string) => string][]) {
    const all = people(clients, ['k1']);
    const [a, b] = all;
    for (const x of all) back(x);
    a.write('k1', f);
    b.write('k1', g);
    const end = settle(all);
    eq(`${name} (${clients}): both texts there`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].sort()], ['', [f('Klid v domě.'), g('Klid v domě.')].sort()]);
  }
  // The only one who wrote wrote it over whole.
  {
    const all = people(clients, ['k1']);
    for (const x of all) back(x);
    all[1].write('k1', () => 'Nahoře hoří.');
    eq(`written over whole by one (${clients})`, [settle(all), all[0].text('k1'), records(all[0].p)], ['', 'Nahoře hoří.', []]);
  }
  // Longer than a record holds: merged, no copy under a new id.
  {
    const all = people(clients, ['k1'], (x) => void x.write('k1', () => 'x'.repeat(20_000)));
    for (const x of all) back(x);
    all[1].write('k1', (t) => `${t}Y`);
    eq(`a very long one (${clients})`, [settle(all), all[0].text('k1')?.length, all[0].p.blocks.length, records(all[0].p).length], ['', 20_001, 6, 0]);
  }
  // Bold in the stash already; written into, a bold word deleted.
  {
    const all = people(clients, ['k1'], (x) => {
      x.marks.set('k1', [{ s: 5, e: 11, k: 'bold' }]);
      x.push();
      x.read();
    });
    for (const x of all) {
      x.marks.set('k1', [{ s: 5, e: 11, k: 'bold' }]);
      back(x);
    }
    all[1].marks.set('k1', [{ s: 10, e: 16, k: 'bold' }]); // (the bold word goes on with the text)
    all[1].write('k1', (t) => `Noc. ${t}`);
    const end = settle(all);
    eq(`bold in the stash already (${clients})`, [end, all[0].text('k1'), (all[0].marks.get('k1') ?? []).map((m) => `${m.k} ${m.s}-${m.e}`), records(all[0].p)], ['', 'Noc. Klid v domě.', ['bold 10-16'], []]);
  }
  // Moved in the script after it was returned and written into; joined to the one before: as before, nothing lost.
  for (const joined of [false, true]) {
    const all = people(clients, ['k1']);
    const [a, b] = all;
    for (const x of all) back(x);
    b.write('k1', (t) => `${t} Sněží.`);
    const i = b.p.blocks.findIndex((x) => x.id === 'k1');
    const [k] = b.p.blocks.splice(i, 1);
    if (joined) b.p.blocks[i - 1].text += k.text;
    else b.p.blocks.push(k);
    b.push();
    const end = settle(all);
    eq(`${joined ? 'joined' : 'moved'} by the one who wrote (${clients}): its words are there`, [end, [...a.p.blocks.map((x) => x.text), ...records(a.p).flat()].some((t) => t.includes('Sněží.')), new Set(a.p.blocks.map((x) => x.id)).size === a.p.blocks.length], ['', true, true]);
  }
}
{
  // The stash item edited by one of them before it is returned: its new words are never taken for an untouched copy.
  // (Shortened there: the beginning of the other one's text, which nobody has written into.)
  const shorter = (t: string) => t;
  for (const clients of [[1, 2], [2, 1]]) {
    for (const f of [(t: string) => `${t} Sněží.`, (t: string) => t.replace('domě', ''), shorter]) {
      const all = people(clients, ['k1']);
      const [a, b] = all;
      const x = a.p.stash!.paras.find((y) => y.id === 'k1')!;
      x.text = f === shorter ? 'Klid v' : 'Klid v lese.';
      a.push();
      back(a);
      back(b);
      const mine = f('Klid v domě.');
      b.write('k1', () => mine);
      const end = settle(all);
      eq(`edited in the stash by one, written into by the other (${clients}): both texts there`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].sort()], ['', [mine, f === shorter ? 'Klid v' : 'Klid v lese.'].sort()]);
    }
  }
}

// … edited there to the very text the paragraph had long ago, the other one deletes the one word the two texts differ in
for (const clients of [[1, 2], [2, 1]]) {
  for (const how of ['moved', 'in the stash'] as const) {
    for (const old of ['Klid v lese.', 'Klid v parku.']) {
      const all = people(clients, ['k1'], (x) => {
        x.write('k1', () => old);
        if (how === 'moved') {
          const k = x.p.blocks.find((y) => y.id === 'k1')!;
          x.p.blocks = [...x.p.blocks.filter((y) => y !== k), k];
          x.push();
        } else {
          x.p.blocks = ok(takeSelection(x.p, x.p.blocks, { id: 'k1', offset: 0 }, { id: 'k1', offset: old.length }, '', 1, () => 'i0'));
          x.push();
          x.read();
          x.p.blocks = ok(returnItem(x.p, x.p.blocks, 'i0', { id: 'a', offset: 'Ticho.'.length }, nid));
          x.push();
        }
        x.write('k1', () => 'Klid v domě.');
        x.read();
      });
      const [a, b] = all;
      a.p.stash!.paras.find((y) => y.id === 'k1')!.text = 'Klid v lese.';
      a.push();
      back(a);
      back(b);
      b.write('k1', (t) => t.replace('domě', ''));
      const end = settle(all);
      eq(`edited in the stash, before it went there it was ${old} once, ${how} (${clients}): both texts there`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].sort()], ['', ['Klid v .', 'Klid v lese.']]);
      // Not edited there: one of another length long ago makes no record.
      if (old.length === 'Klid v domě.'.length) continue;
      const other = people(clients, ['k1'], (x) => {
        x.write('k1', () => old);
        const k = x.p.blocks.find((y) => y.id === 'k1')!;
        x.p.blocks = [...x.p.blocks.filter((y) => y !== k), k];
        x.push();
        x.write('k1', () => 'Klid v domě.');
        x.read();
      });
      for (const x of other) back(x);
      other[1].write('k1', (t) => t.replace('domě', ''));
      eq(`another text of another length long ago (${clients}): no record`, [settle(other), other[0].text('k1'), records(other[0].p)], ['', 'Klid v .', []]);
    }
  }
}

// … the other one was longer, all of it from that word on deleted; not edited there, but another text as long once: told too
for (const clients of [[1, 2], [2, 1]]) {
  for (const now of ['Klid v domě dnes.', 'Klid v domě.']) {
    const all = people(clients, ['k1'], (x) => {
      x.write('k1', () => 'Klid v lese.');
      const k = x.p.blocks.find((y) => y.id === 'k1')!;
      x.p.blocks = [...x.p.blocks.filter((y) => y !== k), k];
      x.push();
      x.write('k1', () => now);
      x.read();
    });
    const [a, b] = all;
    const edited = now !== 'Klid v domě.';
    if (edited) {
      a.p.stash!.paras.find((y) => y.id === 'k1')!.text = 'Klid v lese.';
      a.push();
    }
    back(a);
    back(b);
    b.write('k1', (t) => t.slice(0, 7));
    const end = settle(all);
    eq(`${now} deleted from its word on (${clients}): both texts there`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])]], ['', ['Klid v ', edited ? 'Klid v lese.' : now]]);
  }
}

// ---- formatted when it was returned: the bold word deleted by one, no longer bold for the other one who has not written
for (const clients of [[1, 2], [2, 1]]) {
  const bold: Span[] = [{ s: 5, e: 11, k: 'bold' }];
  const both = () => {
    const all = people(clients, ['k1'], (x) => {
      x.marks.set('k1', bold);
      x.push();
      x.read();
    });
    for (const x of all) {
      x.marks.set('k1', bold);
      back(x);
    }
    return all;
  };
  for (const w of [0, 1]) {
    const all = both();
    all[w].marks.delete('k1');
    all[w].write('k1', (t) => t.replace('v domě', ''));
    eq(`a bold word deleted (${clients}, ${w})`, [settle(all), all[0].text('k1'), records(all[0].p)], ['', 'Klid .', []]);
    const other = both();
    other[1 - w].marks.delete('k1');
    other[1 - w].push();
    other[w].write('k1', (t) => `${t} Prší.`);
    eq(`no longer bold for one, written into by the other one (${clients}, ${w})`, [settle(other), other[0].text('k1'), records(other[0].p)], ['', 'Klid v domě. Prší.', []]);
  }
}

// ---- taken over by a third one who is never heard of again; the copy it went into deleted or put into the stash meanwhile
for (const clients of permutations([1, 2, 3])) {
  for (const away of ['deleted', 'stashed'] as const) {
    for (const first of ['a', 'd', 'both'] as const) {
      for (const [how, f] of [['typed', (t: string) => `${t} Prší.`], ['written over whole', () => 'Nahoře Prší.']] as const) for (const returns of [false, true]) {
      const [a, b, d] = people(clients, ['k1']);
      back(a);
      back(b);
      b.write('k1', f);
      give(a, d);
      give(b, d);
      d.read();
      if (away === 'deleted') a.p.blocks = a.p.blocks.filter((x) => x.id !== 'k1');
      else a.p.blocks = ok(takeSelection(a.p, a.p.blocks, { id: 'k1', offset: 0 }, { id: 'k1', offset: 'Klid v domě.'.length }, '', 1, () => 'i2'));
      a.push();
      if (first === 'both') {
        Y.applyUpdate(b.e.doc, Y.mergeUpdates([a, d].map((x) => Y.encodeStateAsUpdate(x.e.doc))), REMOTE_ORIGIN);
        b.read();
      }
      for (const x of first === 'a' ? [a, d] : first === 'd' ? [d, a] : []) {
        give(x, b);
        b.read();
      }
      const real = Date.now;
      Date.now = () => real() + 120_000; // (what another one would tell is waited for a while)
      const words = () => [...a.p.blocks.map((x) => x.text), ...(a.p.stash?.paras ?? []).map((x) => x.text), ...records(a.p).map((r) => r[1])].filter((t) => t.includes('Prší.')).length;
      let end = settle([a, b]);
      const there = words();
      // (The one who took them over comes back after all: told once.)
      if (returns) end += settle([a, b, d]);
      // (And nothing is left behind: another edit of a paragraph deleted meanwhile is told too.)
      b.write('k2', (t) => `${t} Bijí.`);
      a.p.blocks = a.p.blocks.filter((x) => x.id !== 'k2');
      a.push();
      end += settle(returns ? [a, b, d] : [a, b]);
      Date.now = real;
      eq(`taken over (${how}), the copy ${away} meanwhile (${clients}, ${first} first${returns ? ', it is back' : ''}): the words are there once`, [end, there, words(), JSON.stringify([a.p.blocks, records(a.p)]).includes('Bijí.')], ['', 1, 1, true]);
      }
    }
  }
}
// … whoever wrote them wrote on meanwhile, or changed only a colour; the copy moved, or deleted
for (const clients of permutations([1, 2, 3])) {
  for (const more of ['words', 'a colour'] as const) {
    for (const away of ['moved', 'deleted'] as const) {
      const [a, b, d] = people(clients, ['k1']);
      back(a);
      back(b);
      b.write('k1', (t) => `${t} Prší.`);
      give(a, d);
      give(b, d);
      d.read();
      const k = a.p.blocks.find((x) => x.id === 'k1')!;
      a.p.blocks = a.p.blocks.filter((x) => x !== k);
      if (away === 'moved') a.p.blocks.push(k);
      a.push();
      if (more === 'words') b.write('k1', (t) => `${t} Víc.`);
      else {
        b.p.blocks.find((x) => x.id === 'k1')!.color = 'l1';
        b.push();
      }
      Y.applyUpdate(b.e.doc, Y.mergeUpdates([a, d].map((x) => Y.encodeStateAsUpdate(x.e.doc))), REMOTE_ORIGIN);
      b.read();
      const real = Date.now;
      Date.now = () => real() + 120_000;
      const end = settle([a, b]);
      const has = (w: string) => JSON.stringify([a.p.blocks, records(a.p)]).includes(w);
      const there = [has('Prší.'), more !== 'words' || has('Víc.')];
      const later = settle([a, b, d]);
      Date.now = real;
      eq(`taken over, then ${more} of the same one, the copy ${away} (${clients}): all of it there`, [end, there, later, has('Prší.'), a.p.blocks.filter((x) => x.id === 'k1').length <= 1], ['', [true, true], '', true, true]);
    }
  }
}
// … taken over by two, each into another copy, and deleted by one of them since: not put back without a word
for (const clients of permutations([1, 2, 3])) {
  const all = people(clients, ['k1']);
  const [a, b, c] = all;
  for (const x of all) back(x);
  c.write('k1', (t) => `${t} Prší.`);
  for (const x of [a, b]) {
    give(c, x);
    x.read();
  }
  a.write('k1', (t) => t.replace(' Prší.', ''));
  const end = settle(all);
  eq(`taken over by two, deleted by one (${clients})`, [end, [a.text('k1'), ...records(a.p).map((r) => r[1])].includes('Klid v domě.')], ['', true]);
}
// … both copies they went into come to somebody with an edit still to be merged, who writes before reading: nothing goes
for (const clients of permutations([1, 2, 3])) {
  for (const place of ['a', 'z']) {
    for (const first of [0, 1]) {
      const all = people(clients, ['k1']);
      const [a, b, c] = all;
      // (An edit of a paragraph deleted by another one: its record waits to be resolved.)
      c.write('k3', (t) => `${t} Štěká.`);
      a.p.blocks = a.p.blocks.filter((x) => x.id !== 'k3');
      a.push();
      for (let i = 0; i < 2; i++) for (const x of all) for (const y of all) if (x !== y) {
        give(x, y);
        y.read();
      }
      const waiting = records(c.p).length;
      back(a);
      back(b, place);
      back(c);
      c.write('k1', (t) => `${t} Prší.`);
      for (const x of [a, b]) {
        give(c, x);
        x.push();
        x.read();
      }
      for (const x of first ? [b, a] : [a, b]) {
        give(x, c);
        c.push();
        c.read();
      }
      const both = new Person(9);
      Y.applyUpdate(both.e.doc, Y.mergeUpdates([a, b, c].map((x) => Y.encodeStateAsUpdate(x.e.doc))), REMOTE_ORIGIN);
      both.read();
      const end = settle([...all, both]);
      eq(`taken over by two, somebody has an edit waiting (${clients}, ${place}, ${first})`, [waiting, end, a.text('k1'), records(a.p).length], [1, '', 'Klid v domě. Prší.', 1]);
    }
  }
}
// … a line written over by one, the same word written there by another one: nothing of it goes
for (const clients of permutations([1, 2, 3])) {
  const all = people(clients, []);
  const [a, b, c] = all;
  c.write('k1', (t) => t.replace(' v domě', ''));
  a.write('k1', () => 'Ne.');
  give(a, b);
  b.read();
  b.write('k1', (t) => `${t}Ne.`);
  eq(`the same word twice, written one after another (${clients})`, [settle(all), a.text('k1')], ['', 'Ne.Ne.']);
}

// ---- formatting, a footnote, a synopsis and a colour are joined
for (const clients of [[1, 2], [2, 1]]) {
  const all = people(clients, ['k1']);
  const [a, b] = all;
  back(a);
  back(b);
  a.marks.set('k1', [{ s: 0, e: 4, k: 'bold' }]);
  Object.assign(a.p.blocks.find((x) => x.id === 'k1')!, { synopsis: 'Shrnutí' });
  a.push();
  b.write('k1', (t) => `Noc. ${t}`);
  b.marks.set('k1', [{ s: 0, e: 3, k: 'italic' }, { s: 7, e: 8, k: 'footnote', n: { id: 'f1', text: 'Pozn.' } }]);
  Object.assign(b.p.blocks.find((x) => x.id === 'k1')!, { color: 'l1' });
  b.push();
  const end = settle(all);
  const k = a.p.blocks.find((x) => x.id === 'k1')!;
  eq(`the values of both are joined (${clients})`, [end, k.text, k.synopsis, k.color, (a.marks.get('k1') ?? []).map((m) => `${m.k} ${m.s}-${m.e} ${m.n?.text ?? ''}`.trim()).sort(), records(a.p)], ['', 'Noc. Klid v domě.', 'Shrnutí', 'l1', ['bold 5-9', 'footnote 7-8 Pozn.', 'italic 0-3'], []]);
}

// ---- more paragraphs at once, each written into by somebody else; at one place and at two
for (const clients of permutations([1, 2, 3])) {
  for (const place of ['a', 'z']) {
    const all = people(clients, ['k1', 'k2', 'k3']);
    const [a, b, c] = all;
    back(a);
    back(b, place);
    back(c, place);
    a.write('k1', (t) => `${t} A.`);
    b.write('k2', (t) => `B. ${t}`);
    c.write('k3', (t) => t.replace('spí', 'štěká'));
    const end = settle(all);
    const texts = a.p.blocks.map((x) => x.text);
    eq(`three paragraphs, three people (${clients}, ${place}): all the edits, in order`, [end, texts.filter((t) => t !== 'Ticho.' && t !== 'Konec.').slice(1), records(a.p)], ['', ['Klid v domě. A.', 'B. Hodiny tikají.', 'Pes štěká.'], []]);
  }
}

// ---- an omitted scene restored by two
for (const clients of [[1, 2], [2, 1]]) {
  const all = people(clients, []);
  const [a, b] = all;
  a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
  a.push();
  give(a, b);
  a.read();
  b.read();
  for (const x of all) {
    x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
    x.push();
  }
  b.write('k2', (t) => `${t} Bije půlnoc.`);
  const end = settle(all);
  eq(`an omitted scene restored by two, written into by one (${clients})`, [end, a.p.blocks.map((x) => x.text), records(a.p), a.p.stash?.items.length ?? 0], ['', START.map((x) => (x.id === 'k2' ? 'Hodiny tikají. Bije půlnoc.' : x.text)), [], 0]);
}

// ---- … by three, in every order; what two write over the same line at once differs (NOTE only: as before)
for (const clients of permutations([1, 2, 3])) {
  const all = people(clients, []);
  const [a, b, c] = all;
  a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
  a.push();
  for (const x of [b, c]) give(a, x);
  for (const x of all) {
    x.read();
    x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
    x.push();
  }
  give(b, c);
  c.read();
  const end = settle(all);
  eq(`… restored by three (${clients})`, [end, a.p.blocks.map((x) => x.text), records(a.p)], ['', START.map((x) => x.text), []]);
}
// … its heading written into right after that: never left empty, both texts there or told
for (const clients of [[1, 2], [2, 1]]) {
  for (const both of [false, true]) {
    const all = people(clients, []);
    const [a, b] = all;
    a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
    a.push();
    give(a, b);
    for (const x of all) {
      x.read();
      x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
      x.push();
    }
    b.write('s1', (t) => `${t} 2`);
    if (both) a.write('s1', (t) => t.replace('DŮM', 'LES'));
    const end = settle(all);
    const want = [both ? 'INT. LES - NOC' : 'INT. DŮM - NOC', 'INT. DŮM - NOC 2'];
    const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
    eq(`… its heading written into since by ${both ? 'both' : 'one'} (${clients})`, [end, want.includes(there[0]), there.includes(want[1]), !both || there.includes(want[0]), records(a.p).length <= 1], ['', true, true, true, true]);
    // (Typed on after the choice.)
    b.write('s1', (t) => `${t}!`);
    eq('… and it is written into on', [settle(all), a.text('s1')], ['', `${there[0]}!`]);
  }
}

// … its beginning changed at once; written into after the other one has left it out
for (const clients of permutations([1, 2, 3])) {
  for (const how of ['before', 'after'] as const) {
    for (const f of [(t: string) => t.replace('INT.', 'EXT.'), (t: string) => t.replace('DŮM', 'LES'), (t: string) => `${t} 2`]) {
      const all = people(clients, []);
      const [a, b] = all;
      a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
      a.push();
      for (const x of all) {
        if (x !== a) give(a, x);
        x.read();
      }
      for (const x of [a, b]) {
        x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
        x.push();
      }
      if (how === 'after') {
        give(b, a);
        a.read();
      }
      b.write('s1', f);
      const end = settle(all);
      const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
      eq(`an omitted scene restored by two, its heading written into (${clients}, ${how}): ${f('INT. DŮM')}`, [end, ['INT. DŮM - NOC', f('INT. DŮM - NOC')].includes(there[0]), there.includes(f('INT. DŮM - NOC')), there.length <= 2], ['', true, true, true]);
    }
  }
}

// … written on in the heading that stayed, then a third one's restored scene comes
for (const clients of permutations([1, 2, 3])) {
  const all = people(clients, []);
  const [a, b, c] = all;
  a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
  a.push();
  for (const x of all) {
    if (x !== a) give(a, x);
    x.read();
  }
  for (const x of all) {
    x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
    x.push();
  }
  const one = settle([a, b]);
  b.write('s1', (t) => `${t}!`);
  const end = settle([a, b]) + settle([c, b, a]);
  const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
  eq(`the heading written on in, then a third one's comes (${clients})`, [one, end, there.includes('INT. DŮM - NOC!'), ['INT. DŮM - NOC!', 'INT. DŮM - NOC'].includes(there[0])], ['', '', true, true]);
}

// … restored by two, written over by a third one who has seen one of them; every order, read after each
for (const clients of permutations([1, 2, 3])) {
  const bad: unknown[] = [];
  for (const order of permutations(['ab', 'ac', 'ba', 'bc', 'ca'])) {
    const all = people(clients, []);
    const [a, b, c] = all;
    a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
    a.push();
    for (const x of [b, c]) {
      give(a, x);
      x.read();
    }
    for (const x of [a, b]) {
      a.read();
      x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
      x.push();
    }
    give(b, c);
    c.read();
    c.write('s1', () => 'V autě');
    for (const o of order) {
      const [x, y] = [...o].map((n) => ({ a, b, c })[n]!);
      give(x, y);
      y.read();
    }
    const end = settle(all);
    const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
    if (end || !['V autě', 'INT. DŮM - NOC'].includes(there[0]) || !there.includes('V autě')) bad.push([order, end, there]);
  }
  eq(`restored by two, written over by a third one (${clients})`, [bad.length, bad[0] ?? null], [0, null]);
}
// … written over bit by bit by its writer (or a third one) before hearing of the other one; split and written on in
for (const clients of permutations([1, 2, 3])) {
  for (const who of ['its writer', 'a third one', 'split'] as const) {
    const all = people(clients, []);
    const [a, b, c] = all;
    a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
    a.push();
    for (const x of [b, c]) {
      give(a, x);
      x.read();
    }
    for (const x of [a, b]) {
      x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
      x.push();
    }
    give(a, b);
    b.read();
    const w = who === 'its writer' ? a : c;
    give(a, c);
    c.read();
    if (who === 'split') {
      w.p.blocks = w.p.blocks.flatMap((x) => (x.id === 's1' ? [{ ...x, text: 'INT. DŮM' }, B('s1b', ' - NOC')] : [x]));
      w.push();
      w.write('s1', (t) => `${t} 2`);
    } else {
      w.write('s1', () => 'EXT. LES - NOC');
      w.write('s1', () => 'EXT. LES');
    }
    const end = settle(all);
    const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
    const want = who === 'split' ? '2' : 'EXT. LES';
    // (Split: as any paragraph split meanwhile, both of the texts are somewhere.)
    const once = who === 'split' ? there.some((t) => t.includes('INT. DŮM')) : (there[0].match(/INT|EXT/g) ?? []).length === 1;
    eq(`the heading changed bit by bit, ${who} (${clients})`, [end, there[0] !== '', once, there.some((t) => t.includes(want))], ['', true, true, true]);
  }
}
// … the app started again by one of them (another client number) before its heading is changed
for (const [one, two, again] of permutations([1, 2, 3])) {
  for (const f of [(t: string) => t.replace('INT.', 'EXT.'), (t: string) => t.replace('DŮM', 'LES')]) {
    const [a, b] = people([one, two], []);
    a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
    a.push();
    give(a, b);
    for (const x of [a, b]) {
      x.read();
      x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
      x.push();
    }
    const c = new Person(again);
    give(b, c);
    c.read();
    c.write('s1', f);
    const end = settle([a, c]);
    const [want, start] = [f('INT. DŮM - NOC'), 'INT. DŮM - NOC'];
    const there = [a.text('s1')!, ...records(a.p).map((r) => r[1])];
    eq(`the app started again, then ${want} (${one},${two},${again})`, [end, [want, start].includes(there[0]), there.includes(want)], ['', true, true]);
  }
}
// … a heading with a letter of „OMITTED“; written over whole since by both; shortened; an alternate with the same text
for (const clients of [[1, 2], [2, 1]]) {
  const restored = (change?: (p: Person) => void) => {
    const all = people(clients, [], change);
    const [a, b] = all;
    a.p.blocks = ok(omitScene(a.p, a.p.blocks, 's1', 1, () => 'i1'));
    a.push();
    give(a, b);
    for (const x of all) {
      x.read();
      x.p.blocks = ok(unomitScene(x.p, x.p.blocks, 's1', nid));
      x.push();
    }
    return all;
  };
  const named = (text: string) => (p: Person) => void p.write('s1', () => text);
  for (const text of ['INT. SKLAD', 'OBCHOD', 'EXT. HRAD']) {
    const all = restored(named(text));
    eq(`the heading ${text} restored by two (${clients})`, [settle(all), all[0].text('s1'), records(all[0].p)], ['', text, []]);
  }
  {
    const all = restored();
    all[0].write('s1', () => 'EXT. LES');
    all[1].write('s1', () => 'V autě');
    const end = settle(all);
    eq(`the heading written over by both (${clients})`, [end, [all[0].text('s1'), ...records(all[0].p).map((r) => r[1])].sort()], ['', ['EXT. LES', 'V autě']]);
  }
  for (const w of [0, 1]) {
    const all = restored();
    all[w].write('s1', () => 'INT. DŮM');
    const end = settle(all);
    eq(`the heading shortened by one (${clients}, ${w})`, [end, [all[0].text('s1'), ...records(all[0].p).map((r) => r[1])].includes('INT. DŮM')], ['', true]);
  }
  {
    const all = restored((p) => {
      p.p.alts = [{ id: 'v1', b: 's1', type: 'scene', text: 'INT. DŮM - NOC', at: 1, o: 0 }];
      p.push();
    });
    eq(`the heading in an alternate too (${clients})`, [settle(all), all[0].text('s1'), records(all[0].p)], ['', 'INT. DŮM - NOC', []]);
  }
}

// ---- the same alternate taken in by two (one shared text of the paragraph wins, D-219)
for (const clients of [[1, 2], [2, 1]]) {
  const all = people(clients, [], (x) => {
    x.p.alts = [{ id: 'v1', b: 'k1', type: 'action', text: 'Klid v lese.', at: 1, o: 0 }];
    x.push();
  });
  const [a, b] = all;
  for (const x of all) {
    const k = x.p.blocks.find((y) => y.id === 'k1')!;
    const v = cycleAlt(x.p, k, 1, 5, `x${x.client}`)!;
    Object.assign(k, { type: v.type, text: v.text });
    x.push();
  }
  b.write('k1', (t) => `${t} Sova houká.`);
  const end = settle(all);
  eq(`the same alternate taken in by two, written into by one (${clients})`, [end, a.text('k1'), records(a.p)], ['', 'Klid v lese. Sova houká.', []]);
}

// ---- split after it was returned: as before, nothing lost
for (const clients of [[1, 2], [2, 1]]) {
  const all = people(clients, ['k1']);
  const [a, b] = all;
  back(a);
  back(b, 'z');
  const i = b.p.blocks.findIndex((x) => x.id === 'k1');
  b.p.blocks.splice(i, 1, B('k1', 'Klid'), B('q', ' v domě.'));
  b.push();
  b.write('q', (t) => `${t} Prší.`);
  const end = settle(all);
  eq(`split by one (${clients}): its words are there`, [end, a.p.blocks.some((x) => x.text.includes('Prší.')), [a.text('k1'), ...records(a.p).flat()].some((t) => t === 'Klid v domě.')], ['', true, true]);
}

// ---- random orders: returned at different places, written into, deleted from, heard of now and then
{
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (const n of [2, 3]) {
    const bad: unknown[] = [];
    let merged = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const R = rng(seed * 7919 + n);
      const int = (k: number) => Math.floor(R() * k);
      const all = people([1, 2, 3].slice(0, n).sort(() => R() - 0.5), ['k1', 'k2', 'k3']);
      const log: string[] = [];
      let next = 0x4e00;
      const cut = new Set<string>();
      const by = new Map<string, Set<Person>>();
      const last = new Map<string, string>();
      for (const x of all) back(x, R() < 0.6 ? 'a' : 'z');
      for (let i = 0; i < 4 + int(10); i++) {
        const x = all[int(n)];
        if (R() < 0.4) {
          const y = all.filter((z) => z !== x)[int(n - 1)];
          give(x, y);
          const reads = R() < 0.7;
          if (reads) y.read();
          log.push(`${x.client}⇒${y.client}${reads ? '' : ' (nečte)'}`);
          continue;
        }
        const id = ['k1', 'k2', 'k3'][int(3)];
        const t = x.text(id)!;
        const [s, e] = [int(t.length + 1), int(t.length + 1)].sort((p, q) => p - q);
        if (R() < 0.75) {
          const c = String.fromCharCode(next++);
          x.write(id, () => t.slice(0, s) + c + t.slice(s));
        } else if (e > s) {
          for (const c of t.slice(s, e)) cut.add(c);
          x.write(id, () => t.slice(0, s) + t.slice(e));
        } else continue;
        by.set(id, (by.get(id) ?? new Set()).add(x));
        last.set(id, x.text(id)!);
        log.push(`${x.client} ${id}=${x.text(id)}`);
      }
      const end = settle(all);
      const p = all[0].p;
      const why: string[] = end ? [end] : [];
      const ids = p.blocks.map((b) => b.id).filter((id) => /^k\d$/.test(id));
      if (ids.join() !== 'k1,k2,k3') why.push(`order ${ids}`);
      const there = [...p.blocks.map((b) => b.text), ...records(p).flat()].join('\n');
      for (let c = 0x4e00; c < next; c++) if (!there.includes(String.fromCharCode(c)) && !cut.has(String.fromCharCode(c))) why.push(`lost ${String.fromCharCode(c)}`);
      for (const id of ['k1', 'k2', 'k3']) {
        if ((by.get(id)?.size ?? 0) > 1) continue;
        const want = last.get(id) ?? START.find((b) => b.id === id)!.text;
        if (all[0].text(id) !== want) why.push(`${id}: ${all[0].text(id)} ≠ ${want}`);
        if ((p.mergeConflicts ?? []).some((c) => c.place?.item === id && c.state === 'open')) why.push(`${id}: record`);
        if (by.has(id)) merged++;
      }
      if (why.length) bad.push([seed, why, log]);
    }
    eq(`${n} people, 600 random orders: the only one who wrote has it all, nothing lost, the same everywhere`, [bad.length, ...bad.sort((x, y) => JSON.stringify(x).length - JSON.stringify(y).length).slice(0, 5)], [0]);
    eq(`… many of them written into by one only`, merged > 250, true);
  }
}

// ---- a long script: reading without two copies costs nothing more; many returned and written into at once
{
  const long = (x: Person) => {
    x.p.blocks = [...x.p.blocks, ...Array.from({ length: 3000 }, (_, i) => B(`l${i}`, `Odstavec číslo ${i}, trochu textu navíc.`))];
    x.push();
  };
  const [a, b] = people([1, 2], ['k1'], long);
  a.read();
  const dedupe = (x: Person) => (x.e as unknown as { dedupe(): void }).dedupe();
  const t0 = cpuMs();
  for (let i = 0; i < 20; i++) dedupe(a);
  const plain = (cpuMs() - t0) / 20;
  console.log(`NOTE dedupe of 3000 paragraphs, no copies: ${plain.toFixed(2)} ms`);
  eq('3000 paragraphs without copies: a few ms', plain < 25, true);
  back(a);
  back(b);
  b.write('k1', (t) => `${t} Prší.`);
  give(b, a);
  const t1 = cpuMs();
  dedupe(a);
  console.log(`NOTE … with one paragraph twice: ${(cpuMs() - t1).toFixed(2)} ms`);
  eq('… one of them twice', [settle([a, b]), a.text('k1'), records(a.p)], ['', 'Klid v domě. Prší.', []]);
}

{
  const ids = Array.from({ length: 300 }, (_, i) => `m${i}`);
  const all = people([1, 2], ids, (x) => {
    x.p.blocks.splice(2, 0, ...ids.map((id, i) => B(id, `Odstavec číslo ${i}, trochu textu navíc.`)));
    x.push();
    x.read();
  });
  const [a, b] = all;
  back(a);
  back(b);
  for (const x of b.p.blocks) if (x.id.startsWith('m')) x.text += ' Dál.';
  b.push();
  give(b, a);
  const t0 = cpuMs();
  a.read();
  const ms = cpuMs() - t0;
  console.log(`NOTE dedupe of 300 paragraphs returned twice, each written into: ${ms.toFixed(0)} ms`);
  eq('300 paragraphs returned twice, each written into: all of it', [settle(all), a.p.blocks.filter((x) => x.text.endsWith(' Dál.')).length, a.p.blocks.length, records(a.p).length, ms < 3000], ['', 300, 306, 0, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
