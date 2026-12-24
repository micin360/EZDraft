// The table of all combinations of concurrent work on one item (#571, D-199): every pair (and triple) of what devices
// can do offline with a card and its parts on the canvas, and with a day of the shooting schedule and its strips –
// edited, moved, deleted, brought back, new, one after another – in either order of the client ids, delivered as a
// whole state, update by update, with the devices restarted, or two devices first and the third later; then once more
// from what the first exchange left. For each one the same rules are checked, worked out from what each device had:
//   - no value and no part (place on the canvas, type, tags, mark, link, strips) goes without a record;
//   - a field changed by one device only has its value;
//   - an item only one side deleted comes back with an edit of the other one, a mere move leaves it deleted;
//   - a record is only about a field really changed on both sides, or changed in an item really deleted;
//   - the devices end with the same document, and merging the same again writes nothing.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow, type Ancestors } from '../src/cloud/overwrites';
import { newProject, type Project } from '../src/types';

let fails = 0;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const base = (): Project => newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Petr vstane.' }]);
const first = (): Project => {
  const p = base();
  const laneId = p.beatBoard.lanes[0]?.id ?? '';
  p.beatBoard.beats.push({ id: 'k1', title: 'Karta', text: 'Text', color: '', laneId, start: 0, length: 5, comments: [] }, { id: 'k2', title: 'Druhá', text: '', color: '', laneId, start: 20, length: 5, comments: [] });
  Object.assign(p.beatBoard.canvas, { pos: { k1: { x: 1, y: 1 } }, type: { k1: 'turn' }, tags: { k1: { v: '+' } }, work: { 'c:k1': { s: 'draft', w: 'Jana' } }, links: { l1: { f: 'k1', t: 'k2' } } });
  const banner = (id: string, label: string) => ({ id, isBanner: true, bannerKind: 'note', label }) as never;
  p.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '07:00', notes: 'Nic', items: [banner('b1', 'Oběd'), banner('b2', 'Přesun')] });
  p.schedule.days.push({ id: 'd2', date: '2027-01-02', title: 'Druhý', callTime: '07:00', notes: '', items: [] });
  return p;
};

interface Dev {
  e: SyncEngine;
  anc: Ancestors;
  rows: Map<string, AncestorRow>;
  /** The updates written here, for the others. */
  out: Uint8Array[];
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const { ancestors } = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  const out: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && out.push(u)));
  return { e, anc: ancestors, rows, out };
};
/** The app started again: a new document from the local copy, the kept versions from the device's database. */
const restart = (d: Dev, client: number) => {
  const n = dev(client, d.rows);
  n.anc.load([...d.rows.values()]);
  Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(d.e.doc), REMOTE_ORIGIN);
  n.e.read(base());
  n.out.unshift(...d.out);
  Object.assign(d, n);
};
const send = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const view = (d: Dev): Project => clone(d.e.read(base()));
const push = (d: Dev, p: Project) => {
  d.e.pushBlocks(p.blocks);
  d.e.pushData(p);
};
/** Rounds until nothing more is written (99 = never). */
const converge = (list: Dev[]): number => {
  for (let n = 0; n < 12; n++) {
    const before = list.map((d) => d.out.length);
    for (const x of list) for (const y of list) if (x !== y) send(x, y);
    for (const d of list) push(d, view(d));
    if (list.every((d, i) => d.out.length === before[i])) return n;
  }
  return 99;
};
const content = (d: Dev) => {
  const o: Record<string, unknown> = {};
  for (const [k, t] of [...d.e.doc.share].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (t === (d.e.blocks as unknown)) o[k] = d.e.blocks.toJSON();
    else {
      const m = Object.entries(d.e.doc.getMap(k).toJSON()).sort(([a], [b]) => (a < b ? -1 : 1));
      if (m.length) o[k] = m;
    }
  }
  return JSON.stringify(o);
};

// ------------------------------------------------------------------ what a device does

type Op = (p: Project, tag: string) => void;
const card = (p: Project) => p.beatBoard.beats.find((b) => b.id === 'k1');
const day = (p: Project, id = 'd1') => p.schedule.days.find((d) => d.id === id);
type Strip = { id: string; label?: string };
const strips = (p: Project) => p.schedule.days.flatMap((d) => (d.items as Strip[]).map((s) => ({ s, day: d.id })));
const dropCard = (p: Project) => {
  p.beatBoard.beats = p.beatBoard.beats.filter((b) => b.id !== 'k1');
  const c = p.beatBoard.canvas as unknown as Record<string, Record<string, unknown> | undefined>;
  for (const k of ['pos', 'type', 'tags']) delete c[k]?.k1;
  delete c.work?.['c:k1'];
  delete c.links?.l1;
};
const dropStrip = (p: Project, id: string): Strip | undefined => {
  for (const d of p.schedule.days) {
    const i = (d.items as Strip[]).findIndex((s) => s.id === id);
    if (i >= 0) return d.items.splice(i, 1)[0] as Strip;
  }
  return undefined;
};
const OPS: Record<string, Op> = {
  // The card.
  title: (p, t) => void (card(p) && (card(p)!.title = `název ${t}`)),
  text: (p, t) => void (card(p) && (card(p)!.text = `text ${t}`)),
  back: (p) => void (card(p) && (card(p)!.title = 'Karta')),
  move: (p, t) => void (card(p) && (card(p)!.start = 30 + t.length * 7 + (t.charCodeAt(0) % 7))),
  comment: (p, t) => void card(p)?.comments.push({ id: `c${t}`, author: 'Jana', text: `komentář ${t}`, created: '2027-01-01T00:00:00.000Z' }),
  place: (p, t) => void (card(p) && ((p.beatBoard.canvas.pos ??= {}).k1 = { x: 100 + t.charCodeAt(0), y: 5 })),
  del: dropCard,
  // The day and its strips.
  dtitle: (p, t) => void (day(p) && (day(p)!.title = `den ${t}`)),
  dnotes: (p, t) => void (day(p) && (day(p)!.notes = `poznámka ${t}`)),
  ddel: (p) => void (p.schedule.days = p.schedule.days.filter((d) => d.id !== 'd1')),
  d2del: (p) => void (p.schedule.days = p.schedule.days.filter((d) => d.id !== 'd2')),
  label: (p, t) => {
    const s = strips(p).find((x) => x.s.id === 'b1');
    if (s) s.s.label = `pruh ${t}`;
  },
  smove: (p) => {
    const to = day(p, 'd2');
    if (!to || (to.items as Strip[]).some((s) => s.id === 'b1')) return;
    const s = dropStrip(p, 'b1');
    if (s) to.items.push(s as never);
  },
  sdel: (p) => void dropStrip(p, 'b1'),
  snew: (p, t) => void day(p)?.items.push({ id: `n${t}`, isBanner: true, bannerKind: 'note', label: `nový ${t}` } as never),
  order: (p) => void day(p)?.items.reverse(),
};

/** What a device did in one exchange: the project it had at the end, and the last one with each thing it deleted. */
interface Did {
  end: Project;
  /** By `card`, `day`, `d2`, a strip's id: the project just before its deletion. */
  before: Map<string, Project>;
  /** Strips deleted themselves (not with their day). */
  cut: Set<string>;
  /** The project after each step. */
  steps: Project[];
  /** Deleted and brought back here. */
  undone: Set<string>;
}
const work = (d: Dev, ops: readonly string[], tag: string): Did => {
  const did: Did = { end: view(d), before: new Map(), cut: new Set(), undone: new Set(), steps: [] };
  let n = 0;
  let last: Project | null = null;
  for (const op of ops) {
    const p = view(d);
    if (op === 'undo') {
      // Back as it was before the last step.
      if (last) push(d, { ...clone(last), mergeConflicts: p.mergeConflicts });
      for (const k of did.before.keys()) did.undone.add(k);
      did.before.clear();
      did.cut.clear();
      continue;
    }
    last = clone(p);
    const was = clone(p);
    OPS[op](p, `${tag}${n++}`);
    if (op === 'del' && card(was)) did.before.set('card', was);
    if (op === 'ddel' && day(was)) did.before.set('d1', was);
    if (op === 'd2del' && day(was, 'd2')) did.before.set('d2', was);
    if (op === 'sdel' && strips(was).some((x) => x.s.id === 'b1')) did.cut.add('b1');
    for (const { s } of strips(was)) if (!strips(p).some((x) => x.s.id === s.id)) did.before.set(s.id, was);
    push(d, p);
    did.steps.push(p);
  }
  did.end = view(d);
  return did;
};

// ------------------------------------------------------------------ the rules

const recsOf = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
/** What is wrong with `end` after devices that all had `was` did `did`. */
const check = (was: Project, did: Did[], end: Project): string[] => {
  const bad: string[] = [];
  const old = new Set((was.mergeConflicts ?? []).map((c) => c.id));
  const recs = recsOf(end).filter((c) => !old.has(c.id));
  const about = new Set<string>();
  const thing = (name: string, col: string, id: string, get: (p: Project) => Record<string, unknown> | undefined, fields: string[], edits: (p: Project) => boolean = () => false) => {
    const s = get(was);
    const now = get(end);
    const sides = did.map((x) => {
      const there = get(x.end);
      const v = there ?? (x.before.has(name) ? get(x.before.get(name)!) : undefined);
      return { there: !!there, v, ch: fields.filter((f) => v && v[f] !== s?.[f]) };
    });
    /** Set back to what it was: an edit as any other (its device may be asked about it), or none. */
    const returned = (f: string) => did.some((x, i) => sides[i].v?.[f] === s?.[f] && x.steps.some((p) => get(p) && get(p)![f] !== s?.[f]));
    const between = (f: string) => new Set<unknown>([s?.[f], ...did.flatMap((x) => x.steps.map((p) => get(p)?.[f]))]);
    const said = (v: unknown) => recs.some((c) => c.place?.col === col && c.place.item === id && (c.kept === v || c.other === v));
    const gone = !!s && sides.some((x) => !x.there);
    const alive = sides.some((x, i) => x.there && (x.ch.length > 0 || edits(did[i].end)));
    const undone = did.some((x) => x.undone.has(name));
    return { s, now, sides, said, gone, alive, undone, returned, between };
  };
  const values = (name: string, col: string, id: string, t: ReturnType<typeof thing>, fields: string[], moved = false) => {
    for (const f of fields) {
      const wrote = t.sides.filter((x) => x.ch.includes(f));
      const all = new Set(wrote.map((x) => x.v![f]));
      const back = t.returned(f);
      // (What its own device discarded by the deletion: with two devices only, and not when a deletion was taken back.)
      for (const x of wrote) if ((x.there || (t.now && did.length < 3 && !t.undone)) && t.now?.[f] !== x.v![f] && !t.said(x.v![f])) bad.push(`${name}.${f} „${String(x.v![f])}“ lost`);
      if (t.now && all.size === 1 && t.now[f] !== [...all][0] && !(back && t.said([...all][0])) && !(wrote.every((x) => !x.there) && (did.length > 2 || t.undone))) bad.push(`${name}.${f} is „${String(t.now[f])}“, only „${String([...all][0])}“ was written`);
      if (t.now && t.s && !all.size && t.now[f] !== t.s[f]) bad.push(`${name}.${f} changed by nobody`);
      if (t.now && all.size && !all.has(t.now[f]) && t.now[f] !== t.s?.[f]) bad.push(`${name}.${f} is „${String(t.now[f])}“, written by nobody`);
      for (const c of recs.filter((r) => r.place?.col === col && r.place.item === id && r.place.field === f)) {
        about.add(c.id);
        if (c.kind === 'deleted') {
          if (!t.gone && !(!t.s && !t.now)) bad.push(`${name}.${f}: told as deleted, nobody deleted it`);
          else if (!t.sides.some((x) => x.there && (moved || x.ch.includes(f)) && x.v![f] === c.other) && !(back && t.between(f).has(c.other))) bad.push(`${name}.${f}: told „${c.other}“, no edit of a deleted item`);
        } else if (back && t.between(f).has(c.kept) && t.between(f).has(c.other)) continue;
        else if (all.size < 2) bad.push(`${name}.${f}: a conflict, one value written only (${c.kept} | ${c.other})`);
        else if (![c.kept, c.other].every((v) => all.has(v))) bad.push(`${name}.${f}: a conflict of values nobody left (${c.kept} | ${c.other})`);
      }
    }
  };

  const FC = ['title', 'text'];
  const comments = (p: Project) => (card(p)?.comments ?? []).filter((x) => !card(was)?.comments.some((y) => y.id === x.id));
  const c = thing('card', 'beats', 'k1', (p) => card(p) as never, FC, (p) => comments(p).length > 0);
  if (c.s) {
    values('card', 'beats', 'k1', c, FC);
    if (!c.now && (!c.gone || c.alive)) bad.push('the card is gone');
    for (const x of did) for (const m of comments(x.end)) if (!comments(end).some((y) => y.id === m.id && y.text === m.text)) bad.push(`a comment is gone (${m.text})`);
    for (const r of recs.filter((y) => y.place?.col === 'beats' && y.place.field.startsWith('comments['))) {
      about.add(r.id);
      if (r.kind !== 'deleted' || !c.gone || !did.some((x) => comments(x.end).some((m) => m.text === r.other))) bad.push(`a comment told for nothing (${r.kind} ${r.other})`);
    }
    if (c.now && c.gone && !c.alive && !c.undone && !c.returned('title')) bad.push('the card came back with no edit');
    // (Of three devices: the edit it is back for may be told as one of two values.)
    if (c.now && c.gone && c.alive && !c.undone && !recs.some((r) => (r.kind === 'deleted' || did.length > 2) && r.place?.col === 'beats')) bad.push('the card came back, not told');
    if (c.now) {
      const part = (p: Project) => {
        const x = p.beatBoard.canvas;
        return { pos: x.pos?.k1, type: x.type?.k1, tags: x.tags?.k1, work: x.work?.['c:k1'], link: x.links?.l1 } as Record<string, unknown>;
      };
      for (const [k, v] of Object.entries(part(was))) if (v !== undefined && part(end)[k] === undefined) bad.push(`the card's ${k} is gone`);
      const places = did.flatMap((x) => [x.end, ...x.before.values()]).map((p) => JSON.stringify(part(p).pos));
      if (!places.includes(JSON.stringify(part(end).pos))) bad.push('the card is at a place nobody gave it');
      // Moved by one device only, nobody deleted it: there.
      if (did.every((x) => card(x.end) && !x.undone.has('card'))) {
        const put = (get: (p: Project) => unknown, what: string) => {
          const s = JSON.stringify(get(was));
          const moved = did.map((x) => JSON.stringify(get(x.end))).filter((v) => v !== s);
          if (moved.length === 1 && JSON.stringify(get(end)) !== moved[0]) bad.push(`the card's ${what} is not where its one mover put it`);
        };
        put((p) => part(p).pos, 'place');
        put((p) => card(p)!.start, 'start');
      }
    }
  }

  const FD = ['title', 'notes'];
  const d = thing('d1', 'sdays', 'd1', (p) => day(p) as never, FD);
  if (d.s) {
    values('d1', 'sdays', 'd1', d, FD);
    if (!d.now && (!d.gone || d.alive)) bad.push('the day is gone');
    if (d.now && d.gone && !d.alive && !d.undone) bad.push('the day came back with no edit');
    if (d.now && d.gone && d.alive && !d.undone && !recs.some((r) => r.kind === 'deleted' && r.place?.col === 'sdays')) bad.push('the day came back, not told');
  }
  const ids = new Set([was, ...did.map((x) => x.end)].flatMap((p) => strips(p).map((x) => x.s.id)));
  const where = (p: Project, id: string) => strips(p).find((x) => x.s.id === id)?.day;
  for (const id of ids) {
    const get = (p: Project) => strips(p).find((x) => x.s.id === id)?.s as never;
    const t = thing(id, 'strips', id, get, ['label']);
    const home = where(was, id);
    // (Its whole gone is a deletion of the strip too, as far as a record of its text goes.)
    const wholes = did.some((x) => !day(x.end) || !day(x.end, 'd2'));
    if (wholes) t.gone = true;
    // (Moved into a whole that is gone: its text is told too.)
    values(id, 'strips', id, t, ['label'], did.some((x) => where(x.end, id) && where(x.end, id) !== home));
    if (t.now) {
      const cut = did.some((x) => x.cut.has(id));
      const moved = did.some((x) => where(x.end, id) && where(x.end, id) !== home);
      if (cut && did.length < 3 && !moved && !t.sides.some((x) => x.there && x.ch.length) && !t.undone) bad.push(`${id} came back with no edit`);
      if (did.filter((x) => where(x.end, id) && where(x.end, id) !== home).length === 1 && home && !cut && day(end, 'd2') && where(end, id) === home && did.some((x) => where(x.end, id) === 'd2')) bad.push(`${id} is not in the day it was moved to`);
      continue;
    }
    // Gone: fine when only those who left it as it was have it still; one changed or put elsewhere is there or told.
    const movers = did.filter((x) => where(x.end, id) && (where(x.end, id) !== home || (get(x.end) as Strip).label !== (get(was) as Strip | undefined)?.label));
    if (!movers.length && t.sides.every((x) => x.there)) bad.push(`${id} is gone, nobody deleted it`);
    for (const x of movers) {
      // (Moved only, to a day another device deleted with the strip in it.)
      if (home && (get(x.end) as Strip).label === (get(was) as Strip).label && did.some((y) => y.before.has(id) && where(y.before.get(id)!, id) === where(x.end, id))) continue;
      if (day(end, where(x.end, id)!)) bad.push(`${id} changed or moved to a day that is there, gone`);
      else if (!t.said((get(x.end) as Strip).label)) bad.push(`${id} is gone, not told`);
    }
    if (!movers.length && home && day(end, home) && !did.some((x) => x.cut.has(id) || x.before.has(id))) bad.push(`${id} is gone from its day`);
    if (!movers.length && home && day(end, home) && !did.some((x) => x.cut.has(id) || (x.before.has(id) && where(x.before.get(id)!, id) !== home)) && did.some((x) => where(x.end, id) === home)) bad.push(`${id} did not come back with its day`);
  }
  const twice = new Set<string>();
  for (const r of recs) {
    const k = `${r.kind} ${r.place?.col}/${r.place?.item}/${r.place?.field}${did.length > 2 ? ` ${r.kept} | ${r.other}` : ''}`;
    if (twice.has(k)) bad.push(`${k} told twice`);
    twice.add(k);
  }
  for (const r of recs) if (!about.has(r.id)) bad.push(`a record of nothing done: ${r.kind} ${r.place?.col}/${r.place?.item}/${r.place?.field} (${r.kept} | ${r.other})`);
  return bad;
};

// ------------------------------------------------------------------ the exchange

const HOW = ['state', 'updates', 'late', 'restarted', 'restarted later', 'one first'] as const;
type How = (typeof HOW)[number];
let nextClient = 100;
const exchange = (list: Dev[], how: How, high: readonly boolean[]) => {
  // A new session's client id: above or below all the others.
  const again = (i: number) => restart(list[i], high[i] ? 100_000 + nextClient++ : 90_000 - nextClient++);
  const from = list.map((d) => d.out.splice(0));
  if (how === 'updates') {
    // One update at a time, read after each: the devices take turns.
    for (let n = 0; from.some((l) => n < l.length); n++) {
      from.forEach((l, i) => n < l.length && list.forEach((d, j) => {
        if (i === j) return;
        Y.applyUpdate(d.e.doc, l[n], REMOTE_ORIGIN);
        push(d, view(d));
      }));
    }
  } else if (how === 'late') {
    // The first device has everything, reads and answers before the others get anything.
    from.forEach((l, i) => i && l.forEach((u) => Y.applyUpdate(list[0].e.doc, u, REMOTE_ORIGIN)));
    push(list[0], view(list[0]));
    for (const u of [...from[0], ...list[0].out]) for (const d of list.slice(1)) Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN);
  } else if (how === 'restarted') list.forEach((_, i) => again(i));
  else if (how === 'one first') {
    // The last two first (of two devices: the second one's edits reach the first one only), then all.
    if (list.length > 2) converge(list.slice(1));
    else for (const u of from[1]) Y.applyUpdate(list[0].e.doc, u, REMOTE_ORIGIN);
    push(list[0], view(list[0]));
  }
  let n = converge(list);
  if (how === 'restarted later') {
    list.forEach((_, i) => again(i));
    n = Math.max(n, converge(list));
  }
  return n;
};

const failed = new Map<string, string[]>();
const traces = new Map<string, string>();
let count = 0;
const run = (name: string, clients: readonly number[], how: How, rounds: readonly (readonly (readonly string[])[])[]) => {
  count++;
  const list = clients.map((c) => dev(c));
  list[0].e.seed(first());
  list[0].e.pushData(first());
  for (const d of list.slice(1)) send(list[0], d);
  list.forEach(view);
  converge(list);
  list.forEach((d) => d.out.splice(0));
  const high = clients.map((c) => c === Math.max(...clients));
  let say = '';
  rounds.forEach((ops, r) => {
    const was = view(list[0]);
    const did = list.map((d, i) => work(d, ops[i], `${'ABC'[i]}${r}`));
    const n = exchange(list, how, high);
    const end = view(list[0]);
    say += `${r ? ' then ' : ''}${ops.map((o, i) => `${'ABC'[i]}:${o.join('+') || '–'}`).join(' ')}`;
    const why = check(was, did, end);
    if (n > 8) why.push('the exchange never ends');
    if (list.some((d) => content(d) !== content(list[0]))) why.push('the documents differ');
    if (converge(list) !== 0) why.push('merging the same again writes');
    for (const w of why) {
      const kind = w.replace(/„[^“]*“/g, '…').replace(/\(.*\)/, '');
      if (!failed.has(kind)) traces.set(kind, JSON.stringify([...['mv', 'conflicts', 'cgone', 'beats', 'sdays', 'strips'].map((m) => [m, list[0].e.doc.getMap(m).toJSON()])]).replace(/\\"/g, "'").slice(0, 4_000));
      failed.set(kind, [...(failed.get(kind) ?? []), `${name} [${clients}] ${how}: ${say} → ${w}`]);
    }
  });
};

const CARD = [[], ['title'], ['text'], ['title', 'title'], ['title', 'text'], ['title', 'back'], ['move'], ['move', 'move'], ['move', 'title'], ['place'], ['place', 'text'], ['del'], ['title', 'del'], ['move', 'del'], ['place', 'del'], ['del', 'undo'], ['del', 'undo', 'title'], ['del', 'undo', 'del'], ['title', 'del', 'undo'], ['comment'], ['comment', 'del'], ['move', 'comment']];
const DAY = [[], ['dtitle'], ['dnotes'], ['dtitle', 'dnotes'], ['ddel'], ['dtitle', 'ddel'], ['label', 'ddel'], ['ddel', 'undo'], ['ddel', 'undo', 'dnotes'], ['label'], ['label', 'label'], ['smove'], ['smove', 'label'], ['smove', 'ddel'], ['smove', 'd2del'], ['d2del'], ['sdel'], ['label', 'sdel'], ['sdel', 'undo'], ['sdel', 'ddel'], ['snew'], ['snew', 'ddel'], ['order'], ['order', 'order']];
const all = (...x: string[][][]): string[][][] => x.reduce<string[][][]>((l, ops) => l.flatMap((a) => ops.map((o) => [...a, o])), [[]]);

const CARD3 = [[], ['comment'], ['title'], ['text'], ['move'], ['place'], ['del'], ['title', 'del'], ['del', 'undo']];
const DAY3 = [[], ['dtitle'], ['dnotes'], ['ddel'], ['label'], ['smove'], ['sdel'], ['snew']];
const ORDER = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];

/** One part of the table (each its own suite, so they run at the same time): the item, the number of devices, the half. */
export function table(name: 'card' | 'day', devices: 2 | 3, half: 0 | 1) {
  const t0 = Date.now();
  if (devices === 2) {
    const ops = name === 'card' ? CARD : DAY;
    const pairs = all(ops, ops);
    pairs.forEach((pair, i) => {
      // The second round: another pair, each row of the table once.
      const next = pairs[(i * 7 + 11) % pairs.length];
      HOW.forEach((how, h) => h % 2 === half && run(name, (i + (h >> 1)) % 2 ? [1, 2] : [2, 1], how, [pair, next]));
      if (i % 2 === half) run(name, (i >> 1) % 2 ? [1, 2] : [2, 1], HOW[i % 3], [pair]);
    });
  } else {
    const ops = name === 'card' ? CARD3 : DAY3;
    const triples = all(ops, ops, ops);
    triples.forEach((t, i) => {
      if (!half) run(name, ORDER[i % 6], (['state', 'updates', 'one first'] as const)[i % 3], [t, triples[(i * 5 + 3) % triples.length]]);
      else run(name, ORDER[(i + 3) % 6], (['one first', 'late', 'restarted'] as const)[i % 3], [t]);
    });
  }
  for (const [kind, list] of [...failed].sort((x, y) => y[1].length - x[1].length)) {
    fails += list.length;
    console.log(`FAIL ${kind}: ${list.length}×`);
    console.log(`     got ${list[0]} ${traces.get(kind)}`);
    list.sort((x, y) => x.length - y.length).slice(0, 4).forEach((l) => console.log(`     got ${l}`));
  }
  console.log(`${fails ? 'FAIL' : 'OK  '} ${count} combinations, ${Date.now() - t0} ms`);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}
