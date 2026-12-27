// A scene moved, put away or deleted while its synopsis or colour waits for somebody else (#769): one by one what the
// orders of `moved-fields-test.ts` do not have – a field empty at first, a conflict resolved before, a text still to come,
// the stash and back, a text taken away letter by letter, a choice made after the move.
import * as Y from 'yjs';
import { LOCAL_ORIGIN } from '../src/cloud/engine';
import { valueHash } from '../src/conflicts';
import type { Block, Project } from '../src/types';
import { App, base, clone, converge, scene, START } from './movedapp';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** Devices of these numbers, all with the same project (`start` = its scene). */
const devices = (ids: number[], start: (b: Block) => void = () => {}): App[] => {
  const first = new App(ids[0]);
  start(scene(first.p));
  first.e.seed(first.p);
  first.read();
  return [first, ...ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(Y.encodeStateAsUpdate(first.e.doc));
    d.p = clone(d.e.read(base()));
    return d;
  })];
};
const all = (d: App) => Y.encodeStateAsUpdate(d.e.doc);
/** What is deleted in `d`, without what was written instead. */
const gone = (d: App) => Y.encodeStateAsUpdate(d.e.doc, Y.encodeStateVector(d.e.doc));
const syn = (v: string) => (p: Project) => void (scene(p).synopsis = v);
const move = (at: number) => (p: Project) => {
  const [b] = p.blocks.splice(p.blocks.findIndex((x) => x.id === 's1'), 1);
  p.blocks.splice(at, 0, b);
};
const stash = (p: Project) => {
  const [x] = p.blocks.splice(p.blocks.findIndex((b) => b.id === 's1'), 1);
  p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 }], paras: [{ ...x, s: 'st1', o: 0 }] } as never;
};
const unstash = (at: number) => (p: Project) => {
  const { s: _s, o: _o, ...x } = p.stash!.paras[0] as unknown as Record<string, unknown>;
  p.blocks.splice(at, 0, x as unknown as Block);
  p.stash = { items: [], paras: [] } as never;
};
/** The version of the synopsis in `d`. */
const version = (d: App) => ((it) => `${it.id.client}:${it.id.clock + it.length - 1}`)(d.e.doc.getArray<Y.Map<unknown>>('blocks').toArray().find((y) => y.get('id') === 's1')!._map.get('synopsis')!);
const open = (d: App) => (d.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
/** The scene's field in the script or in the stash, and everything the records say of it. */
const field = (d: App, k: 'synopsis' | 'color') => (scene(d.p) ?? (d.p.stash?.paras as unknown as Block[] | undefined)?.find((x) => x.id === 's1'))?.[k] ?? '';
const texts = (d: App, k: 'synopsis' | 'color') => [field(d, k), ...open(d).flatMap((c) => [c.kept, c.other])].join(' | ');
const missing = (d: App, k: 'synopsis' | 'color', words: string[]) => words.filter((w) => !texts(d, k).includes(w));
const ends = (name: string, ...apps: App[]) => {
  eq(`${name}: it ends`, converge(...apps), true);
  eq(`${name}: the same everywhere`, new Set(apps.map((d) => JSON.stringify([field(d, 'synopsis'), field(d, 'color'), open(d).map((c) => [c.kept, c.other]).sort()]))).size, 1);
};

for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
  const n = (s: string) => `clients ${ids.join('/')}: ${s}`;
  // The first synopsis (colour) written after the move, the scene moved by another one too: above that copy or below it.
  for (const [at, other] of [[1, 3], [3, 1]]) {
    const [, x, y] = devices(ids, (b) => (delete b.synopsis, delete b.color));
    x.edit(move(at));
    x.edit((p) => ((scene(p).synopsis = 'První'), (scene(p).color = '#00aa00')));
    y.edit(move(other));
    ends(n(`written after the move, moved by two to ${at} and ${other}`), x, y);
    eq(n(`… no record, ${at} and ${other}`), open(x).length, 0);
    eq(n(`… it is there, ${at} and ${other}`), [field(x, 'synopsis'), field(x, 'color')], ['První', '#00aa00']);
  }
  // Moved by two, only one of them changed it: that value, no record.
  for (const [at, other] of [[1, 3], [3, 1]]) {
    const [, x, y] = devices(ids);
    x.edit(syn('Dnes'));
    x.edit(move(at));
    y.edit(move(other));
    ends(n(`changed by one, moved by two to ${at} and ${other}`), x, y);
    eq(n(`… that value, no record, ${at} and ${other}`), [field(x, 'synopsis'), open(x).length], ['Dnes', 0]);
  }
  // The first one written after the move, another one's where the scene was.
  {
    const [, x, y] = devices(ids, (b) => (delete b.synopsis, delete b.color));
    x.edit(move(3));
    x.edit((p) => ((scene(p).synopsis = 'První'), (scene(p).color = '#00aa00')));
    y.edit((p) => ((scene(p).synopsis = 'Druhá'), (scene(p).color = '#0000ff')));
    ends(n('written after the move and where it was'), x, y);
    eq(n('… both are there'), [...missing(x, 'synopsis', ['První', 'Druhá']), ...missing(x, 'color', ['00aa00', '0000ff'])], []);
  }
  // A conflict decided before; somebody away all the time wrote elsewhere in it and moved the scene.
  for (const how of ['open', 'resolved']) {
    const [a, b, c] = devices(ids);
    a.edit(syn('Ráno je zima'));
    b.edit(syn('Ráno je světlo'));
    converge(a, b);
    if (how === 'resolved') a.edit((p) => void (p.mergeConflicts = p.mergeConflicts!.map((r) => ({ ...r, state: 'resolved', res: { how: 'kept' } }) as never)));
    converge(a, b);
    const shown = field(a, 'synopsis').split(' ').pop()!;
    c.edit(syn('Dnes Ráno je tma'));
    c.edit(move(3));
    ends(n(`a conflict ${how} before the move`), a, b, c);
    eq(n(`… ${how}: what was shown and what came are both in the scene`), ['Dnes', shown].filter((w) => !(how === 'open' ? field(a, 'synopsis') : texts(a, 'synopsis')).includes(w)), []);
  }
  // Moved while the text written over the one shown is still to come.
  {
    const [a, b, c] = devices(ids);
    b.edit(syn('Dnes Ráno je tma'));
    a.get(all(b));
    c.get(all(b));
    c.read();
    c.edit(syn('Dnes Ráno je velká tma'));
    a.get(gone(c));
    a.edit(move(3));
    ends(n('moved, a text awaited'), a, b, c);
    eq(n('… no word is missing'), a && missing(a, 'synopsis', ['Dnes', 'velká']), []);
  }
  // … this device having written its own.
  {
    const [a, b, c] = devices(ids);
    a.edit(syn('Ráno je tma venku'));
    b.edit(syn('Dnes Ráno je tma'));
    a.get(all(b));
    c.get(all(b));
    c.read();
    c.edit(syn('Dnes Ráno je velká tma'));
    a.get(gone(c));
    a.edit(move(3));
    ends(n('moved, written, a text awaited'), a, b, c);
    eq(n('… written: no word is missing'), missing(a, 'synopsis', ['Dnes', 'velká', 'venku']), []);
  }
  // Into the stash, two others wrote at once.
  {
    const [a, x, c] = devices(ids);
    x.edit(syn('Ráno je tma venku'));
    c.edit(syn('Dnes Ráno je tma'));
    a.edit(stash);
    x.get(all(c));
    x.get(all(a));
    ends(n('put away, written by two'), a, x);
    eq(n('… both are there'), missing(a, 'synopsis', ['Dnes', 'venku']), []);
  }
  // Put away (deleted) before what two others wrote is merged here: also the one not shown is told.
  for (const [how, f] of [['put away', stash], ['deleted', (p: Project) => void p.blocks.splice(p.blocks.findIndex((x) => x.id === 's1'), 1)]] as const) {
    const [a, x, y] = devices(ids);
    x.edit((p) => ((scene(p).synopsis = 'Ráno je tma venku'), (scene(p).color = '#ff0000')));
    y.edit((p) => ((scene(p).synopsis = 'Dnes Ráno je tma'), (scene(p).color = '#0000ff')));
    a.get(all(x));
    a.get(all(y));
    a.edit(f);
    ends(n(`${how}, two others’ texts unread`), a, x, y);
    const said = JSON.stringify([open(a), a.p.stash]);
    eq(n(`… ${how}: all of it is told`), ['Dnes', 'venku', 'ff0000', '0000ff'].filter((w) => !said.includes(w)), []);
  }
  // Put away and written there; another one wrote on where the scene was; a third one hears of both writings of that one at once.
  {
    const [a, x, c] = devices(ids);
    a.edit(syn('Dnes Ráno je tma'));
    x.get(all(a));
    x.read();
    a.edit(syn('Dnes Ráno je tma venku'));
    x.edit(stash);
    x.edit((p) => void ((p.stash!.paras[0] as unknown as Block).synopsis = 'Zítra Dnes Ráno je tma'));
    c.get(all(a));
    ends(n('written in the stash and twice where it was'), a, x, c);
    eq(n('… no word of it is missing'), missing(c, 'synopsis', ['Dnes', 'venku', 'Zítra']), []);
  }
  // Put away and the first synopsis written there, another one's where the scene was.
  {
    const [, x, y] = devices(ids, (b) => void delete b.synopsis);
    x.edit(stash);
    x.edit((p) => void ((p.stash!.paras[0] as unknown as Block).synopsis = 'První'));
    y.edit(syn('Druhá'));
    ends(n('written in the stash and where it was'), x, y);
    eq(n('… both are there, one in the stash'), missing(x, 'synopsis', ['První', 'Druhá']), []);
  }
  // Moved by one; by another one put away, changed there by a third and returned.
  for (const [at, other] of [[1, 3], [3, 1]]) {
    const [a, b, c] = devices(ids);
    b.edit(move(other));
    c.edit(syn('Dnes Ráno je tma'));
    a.edit(stash);
    converge(a, c);
    a.edit(unstash(at));
    ends(n(`returned from the stash to ${at}, moved to ${other}`), a, b, c);
    eq(n(`… the change is there, ${at} and ${other}`), missing(a, 'synopsis', ['Dnes']), []);
  }
  // Written and taken away letter by letter; the one who moves had it whole.
  {
    const [a, x] = devices(ids.slice(0, 2));
    converge(a, x);
    for (let k = START.length - 1; k > 0; k--) x.edit(syn(START.slice(0, k)));
    x.edit((p) => void delete scene(p).synopsis);
    a.edit(move(3));
    ends(n('taken away letter by letter'), a, x);
    eq(n('… it stays away, no record'), [field(a, 'synopsis'), open(a).length], ['', 0]);
  }
  // Merged by both; the other one's merge comes back late, the one who moved has chosen the other version since (or before).
  for (const when of ['after', 'before']) {
    const [a, x] = devices(ids.slice(0, 2));
    a.edit(syn('Ráno je zima'));
    x.edit(syn('Ráno je světlo'));
    const [mine, theirs] = [all(a), all(x)];
    x.get(mine);
    x.read();
    a.get(theirs);
    a.read();
    const other = field(a, 'synopsis').endsWith('zima') ? 'Ráno je světlo' : 'Ráno je zima';
    if (when === 'after') a.edit(move(3));
    a.edit(syn(other));
    if (when === 'before') a.edit(move(3));
    ends(n(`chosen ${when} the move`), a, x);
    eq(n(`… the choice holds, ${when}`), [field(a, 'synopsis'), field(x, 'synopsis')], [other, other]);
  }
  // The scene deleted: the colour of this device that waited to be merged is told.
  {
    const [a, b, c] = devices(ids);
    a.edit((p) => void (scene(p).color = '#ff0000'));
    b.edit((p) => void (scene(p).color = '#0000ff'));
    c.edit((p) => void p.blocks.splice(p.blocks.findIndex((x) => x.id === 's1'), 1));
    a.get(all(b));
    a.get(all(c));
    a.read();
    converge(a, b, c);
    eq(n('deleted, two colours set: both told'), ['ff0000', '0000ff'].filter((w) => !JSON.stringify(open(a)).includes(w)), []);
  }
  // Written and cleared by one while another one wrote; moved by a third.
  {
    const [a, b, c] = devices(ids);
    a.edit(syn('Ráno je tma venku'));
    a.get(b.edit(syn('Dnes Ráno je tma')));
    b.edit((p) => void delete scene(p).synopsis);
    c.edit(move(3));
    a.get(all(b));
    a.get(all(c));
    ends(n('written, cleared, another one wrote; moved'), a, c);
    eq(n('… what was not cleared is there'), missing(a, 'synopsis', ['venku']), []);
    eq(n('… what was cleared does not come back'), field(a, 'synopsis').includes('Dnes'), false);
  }
}

for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
  const n = (s: string) => `clients ${ids.join('/')}: ${s}`;
  // Written and cleared by one (away meanwhile), moved by another one; written on there: the clearing is of what was there before.
  for (const who of [1, 2]) {
    const [a, b, c] = devices(ids);
    const wrote = a.edit(syn('Ráno je tma dnes'));
    a.edit((p) => void delete scene(p).synopsis);
    c.get(wrote);
    c.get(b.edit(move(3)));
    c.read();
    b.get(all(c));
    b.read();
    const w = who === 1 ? b : c;
    w.edit(syn(`${field(w, 'synopsis')} venku`));
    a.get(all(w));
    a.read();
    ends(n(`cleared by one away, written on after the move by ${who}`), a, b, c);
    eq(n(`… what was written on is there, ${who}`), missing(a, 'synopsis', ['dnes', 'venku']), []);
  }
  // Two wrote at once and nobody merged it; a third one opens the project only then (the text not shown is gone from the
  // document, its number is not), it and the one whose text it was both move the scene. (The other way round only the one
  // who is gone has the text not shown.)
  for (const k of ids[1] > ids[0] ? (['synopsis', 'color'] as const) : []) for (const said of [false, true]) {
    const [x, y] = devices(ids);
    const [one, two] = k === 'color' ? ['#ff0000', '#0000ff'] : ['První', 'Druhá'];
    x.edit((p) => void (scene(p)[k] = one));
    y.edit((p) => void (scene(p)[k] = two));
    const stored = new Y.Doc();
    Y.applyUpdate(stored, all(x));
    Y.applyUpdate(stored, all(y));
    // (An older version of the app of somebody else had said the one shown holds the other one: it does not.)
    if (said) {
      const last = (d: Y.Doc) => ((it) => `${it.id.client}:${it.id.clock}`)((d.getArray<Y.Map<unknown>>('blocks').toArray().find((m) => m.get('id') === 's1')!)._map.get(k)!);
      stored.getMap('mv').set(`${last(y.e.doc)}>${last(x.e.doc)}`, '1');
    }
    const c = new App(ids[2]);
    c.get(Y.encodeStateAsUpdate(stored));
    c.p = clone(c.e.read(base()));
    c.edit(move(3));
    x.edit(move(1));
    ends(n(`${k}${said ? ' (said to be merged)' : ''} not known to one of the two who moved it`), x, c);
    eq(n(`… ${k}${said ? ' (said to be merged)' : ''}: both are there`), missing(c, k, [one, two]), []);
  }
  // Two others' texts merged by the very move, one of the two moved the scene too: the merged one, no record.
  for (const [at, other] of [[1, 3], [3, 1]]) {
    const [r, x, y] = devices(ids);
    r.get(x.edit(syn('Ráno je tma venku')));
    r.get(y.edit(syn('Dnes Ráno je tma')));
    r.edit(move(at));
    x.edit(move(other));
    ends(n(`merged by the move, ${at} and ${other}`), r, x);
    eq(n(`… both in the scene, no record, ${at} and ${other}`), [field(r, 'synopsis'), open(r).length], ['Dnes Ráno je tma venku', 0]);
  }
  // Merged by both at once (one of the two merges stays aside), then moved: what was merged is no news any more.
  for (const who of [0, 1]) {
    const start = () => {
      const [a, x] = devices(ids);
      const [one, two] = [a.edit(syn('Ráno je tma venku')), x.edit(syn('Dnes Ráno je tma'))];
      a.get(two);
      x.get(one);
      a.read();
      x.read();
      converge(a, x);
      return who ? [x, a] : [a, x];
    };
    {
      const [a, x] = start();
      a.edit(move(3));
      a.edit((p) => void delete scene(p).synopsis);
      x.get(all(a));
      x.read();
      ends(n(`merged by both, moved and cleared by ${who}`), a, x);
      eq(n(`… it stays cleared, no record, ${who}`), [field(x, 'synopsis'), open(x).length], ['', 0]);
    }
    {
      const [a, x] = start();
      a.edit(syn('Nová'));
      converge(a, x);
      x.edit(move(3));
      ends(n(`merged by both, written on by ${who}, moved`), a, x);
      eq(n(`… the last text, no record, ${who}`), [field(x, 'synopsis'), open(x).length], ['Nová', 0]);
      a.edit(move(1));
      ends(n(`… moved back by ${who}`), a, x);
      eq(n(`… the last text again, ${who}`), [field(x, 'synopsis'), open(x).length], ['Nová', 0]);
    }
    {
      const [a, x] = start();
      a.edit(syn('Nová'));
      a.edit(move(1));
      x.edit(move(3));
      ends(n(`merged by both, written on by ${who}, moved by both`), a, x);
      eq(n(`… the last text, no record, ${who}, moved by both`), [field(x, 'synopsis'), open(x).length], ['Nová', 0]);
    }
  }
  // Written at one place by both; one has its own put back over the other's (as while typing), the scene moved before that came.
  for (const then of ['moved', 'moved by both', 'moved, written elsewhere', 'moved, written there', 'put away', 'deleted']) {
    const [a, x] = devices(ids);
    const one = a.edit(syn('Ráno je zima'));
    a.get(x.edit(syn('Ráno je světlo')));
    x.get(one);
    a.read();
    x.read();
    converge(a, x);
    const was = field(x, 'synopsis');
    const back = was === 'Ráno je zima' ? 'Ráno je světlo' : 'Ráno je zima';
    const m = a.e.doc.getArray<Y.Map<unknown>>('blocks').toArray().find((y) => y.get('id') === 's1')!;
    const seen = version(a);
    a.e.doc.transact(() => {
      m.set('synopsis', back);
      a.e.doc.getMap('mv').set(`${version(a)}>${seen}`, 'm');
    }, LOCAL_ORIGIN);
    a.p = clone(a.e.read(base()));
    const before = open(x).length;
    if (then === 'moved by both') a.edit(move(1));
    x.edit(then === 'put away' ? stash : then === 'deleted' ? (p: Project) => void p.blocks.splice(p.blocks.findIndex((x) => x.id === 's1'), 1) : move(3));
    if (then === 'moved, written elsewhere') x.edit(syn(`Dnes ${was}`));
    if (then === 'moved, written there') x.edit(syn('Ráno je šero'));
    ends(n(`a text put back, ${then} without it`), a, x);
    eq(n(`… ${then}: nothing missing`), missing(x, 'synopsis', [back, ...(then === 'moved, written elsewhere' ? ['Dnes'] : then === 'moved, written there' ? ['šero'] : [])]), []);
    if (['moved', 'moved by both', 'put away'].includes(then)) eq(n(`… ${then}: the one put back is there, no record more`), [field(x, 'synopsis'), open(x).length], [back, before]);
  }
  // Written at one place by both, merged by each on its own; one of them changes it or decides and moves the scene, all of it
  // comes at once: the merge of the other one is nothing new.
  for (const k of ['color', 'synopsis'] as const) for (const act of ['cleared', 'written anew', 'decided', 'decided, record deleted']) for (const how of ['moved then', 'moved before', 'put away']) for (const third of [false, true]) {
    const [a, x, y] = devices(ids);
    const [va, vx, vn] = k === 'color' ? ['#ff0000', '#0000ff', '#00aa00'] : ['Ráno je zima', 'Ráno je světlo', 'Večer'];
    const one = a.edit((p) => void (scene(p)[k] = va));
    const two = x.edit((p) => void (scene(p)[k] = vx));
    a.get(two);
    x.get(one);
    y.get(Y.mergeUpdates([one, two]));
    a.read();
    x.read();
    if (third) y.read();
    const shown = field(x, k);
    if (how === 'moved before') x.edit(move(3));
    x.edit((p) => {
      if (act === 'cleared') delete scene(p)[k];
      else if (act === 'written anew') scene(p)[k] = vn;
      else p.mergeConflicts = act === 'decided' ? p.mergeConflicts!.map((r) => ({ ...r, state: 'resolved', res: { how: 'kept' } }) as never) : [];
    });
    if (how === 'moved then') x.edit(move(3));
    if (how === 'put away') x.edit(stash);
    // (A record deleted here only: the other one told of its own merge, the scene moved or not.)
    const records = open(x).length + (act === 'decided, record deleted' ? 1 : 0);
    const name = `${k} merged by each, ${act}, ${how}${third ? ', three' : ''}`;
    a.get(all(x));
    if (third) y.get(all(x));
    ends(n(name), ...(third ? [a, x, y] : [a, x]));
    eq(n(`… ${name}: as it was left, no record more`), [field(x, k), open(x).length], [act === 'cleared' ? '' : act === 'written anew' ? vn : shown, records]);
  }
  // … one of them kept its own (as while typing), deleted the record and moved the scene.
  {
    const [a, x] = devices(ids);
    const one = a.edit(syn('Ráno je zima'));
    const other = version(a);
    a.get(x.edit(syn('Ráno je světlo')));
    a.read();
    const m = x.e.doc.getArray<Y.Map<unknown>>('blocks').toArray().find((y) => y.get('id') === 's1')!;
    const own = version(x);
    x.get(one);
    x.e.doc.transact(() => {
      m.set('synopsis', 'Ráno je světlo');
      for (const v of [own, other]) x.e.doc.getMap('mv').set(`${version(x)}>${v}`, 'm');
    }, LOCAL_ORIGIN);
    x.p = clone(x.e.read(base()));
    x.edit((p) => void (p.mergeConflicts = []));
    x.edit(move(3));
    a.get(all(x));
    ends(n('its own kept, record deleted, moved'), a, x);
    eq(n('… its own is not lost'), missing(x, 'synopsis', ['světlo']), []);
  }
  // Another one's text here unread; its next one comes together with the move by somebody who knew neither.
  {
    const [d, x, m] = devices(ids);
    d.edit(syn('Ráno je tma venku'));
    d.get(x.edit(syn('Dnes Ráno je tma')));
    const next = x.edit(syn('Dnes Ráno je tma pořád'));
    d.get(Y.mergeUpdates([next, m.edit(move(3))]));
    ends(n('the next text together with the move'), d, m);
    eq(n('… what was here before the move is there'), missing(d, 'synopsis', ['venku', 'Dnes']), []);
  }
  // Which texts are this device's own is not known (its stored rows lost); moved by an older version of the app, unmerged.
  {
    const [d, y, m] = devices(ids);
    d.edit(syn('Ráno je tma venku'));
    y.edit(syn('Dnes Ráno je tma'));
    const again = new App(ids[0] + 10);
    (again as unknown as { anc: { opened(copy: boolean, queued: number[]): void } }).anc.opened(true, []);
    again.get(all(d));
    again.p = clone(again.e.read(base()));
    m.get(all(d));
    m.get(all(y));
    (m.e as unknown as { concurrent: { settleAt(): void } }).concurrent.settleAt = () => {};
    m.edit(move(3));
    for (const [k, v] of [...m.e.doc.getMap<string>('pd').entries()]) m.e.doc.getMap<string>('pd').set(k, v.replace(',"w":1', ''));
    again.get(all(y));
    again.get(all(m));
    ends(n('own texts not known, moved by an older version'), again, m);
    eq(n('… both are there'), missing(again, 'synopsis', ['venku', 'Dnes']), []);
  }
  // Cleared and moved by one, only moved by the other one, who hears of it once the two copies are one again.
  for (const [at, other] of [[1, 3], [3, 1]]) {
    const [a, b] = devices(ids);
    const moved = a.edit(move(at));
    b.edit((p) => void delete scene(p).synopsis);
    b.edit(move(other));
    b.get(moved);
    b.read();
    a.get(all(b));
    a.read();
    a.read();
    ends(n(`cleared and moved, moved by another one, ${at} and ${other}`), a, b);
  }
  // Decided by one; a third one moved it before, the one whose version it was hears of all of it at once.
  for (const how of ['kept', 'other'] as const)
    for (const state of ['resolved', 'gone'] as const)
      for (const k of ['synopsis', 'color'] as const) {
        const [a, b, c] = devices(ids);
        const set = (v: string) => (p: Project) => void (scene(p)[k] = v);
        const [one, two] = k === 'color' ? ['#ff0000', '#0000ff'] : ['Červená je', 'Modrá je'];
        c.get(a.edit(set(one)));
        c.read();
        a.get(b.edit(set(two)));
        a.read();
        const rec = (a.p.mergeConflicts ?? [])[0];
        const chosen = String(how === 'kept' ? rec.kept : rec.other);
        a.edit((p) => {
          set(chosen)(p);
          Object.assign(p.mergeConflicts![0], { state, res: { how, chosen: valueHash(chosen) } });
        });
        b.get(Y.mergeUpdates([all(a), c.edit(move(3))]));
        const name = `${k} decided (${how}, ${state}), moved by a third one`;
        ends(n(name), a, b, c);
        // (Its record deleted: the choice may stand in a new one, as before #769.)
        eq(n(`… ${name}: the choice stays`), state === 'gone' ? missing(b, k, [chosen]) : field(b, k), state === 'gone' ? [] : chosen);
      }
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
