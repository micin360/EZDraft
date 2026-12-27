// A text another device may still tell waits for about a minute (#703, D-249, D-258): then it is told though nobody
// writes anything any more – also in a project opened again. Whole sessions (`CollabSession`) with their local copies; the
// clock and the long timers are the test's own.
import './offline-setup';
import { cycleAlt } from '../src/alts';
import { CollabSession } from '../src/cloud/session';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { SyncEngine } from '../src/cloud/engine';
import { type Block, newProject, type Project } from '../src/types';
import * as Y from 'yjs';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- time
const [realNow, realSet, realClear] = [Date.now.bind(Date), globalThis.setTimeout, globalThis.clearTimeout];
let ahead = 0;
Date.now = () => realNow() + ahead;
/** Timers of a second and more: gone off only by `pass`. */
const long = new Map<number, { at: number; f: () => void }>();
let ids = 1_000_000_000;
globalThis.setTimeout = ((f: () => void, ms = 0, ...rest: unknown[]) => {
  if (ms < 1000) return realSet(f, ms, ...rest);
  long.set(++ids, { at: Date.now() + ms, f });
  return ids;
}) as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => (long.delete(id) ? undefined : realClear(id))) as typeof clearTimeout;
const wait = (ms: number) => new Promise<void>((r) => void realSet(r, ms));
/** What is on its way arrives and is read. */
let steps = 0;
const calm = async () => {
  for (let was = -1; was !== steps; ) {
    was = steps;
    await wait(100);
  }
};
/** How many of the long timers went off. */
const pass = async (ms: number): Promise<number> => {
  const end = Date.now() + ms;
  let n = 0;
  for (;;) {
    const next = [...long].sort((a, b) => a[1].at - b[1].at)[0];
    if (!next || next[1].at > end) break;
    ahead += Math.max(0, next[1].at - Date.now());
    long.delete(next[0]);
    next[1].f();
    n++;
    await calm();
  }
  ahead += Math.max(0, end - Date.now());
  await calm();
  return n;
};

// ---------------------------------------------------------------- devices
class Server {
  doc = new Y.Doc();
  /** Updates sent by the devices. */
  writes = 0;
  /** Connecting ends before the server has answered (its copy on the device read first). */
  slow = false;
  on = new Set<{ from: Net; h: TransportHandlers }>();
}
class Net implements Transport {
  private me: { from: Net; h: TransportHandlers } | null = null;
  constructor(private server: Server) {}
  async start(h: TransportHandlers, now: () => Uint8Array) {
    this.me = { from: this, h };
    this.server.on.add(this.me);
    if (this.server.slow) {
      realSet(() => {
        h.update(Y.encodeStateAsUpdate(this.server.doc));
        h.status('online');
      }, 80);
      return;
    }
    h.update(Y.encodeStateAsUpdate(this.server.doc));
    const missing = Y.diffUpdate(now(), Y.encodeStateVector(this.server.doc));
    if (missing.length > 2) this.send(missing);
    h.status('online');
  }
  send(u: Uint8Array) {
    if (!this.me) return;
    this.server.writes++;
    steps++;
    Y.applyUpdate(this.server.doc, u);
    for (const x of this.server.on) if (x !== this.me) x.h.update(u);
  }
  presence() {}
  status(s: 'online' | 'offline') {
    this.me!.h.status(s);
  }
  async stop() {
    if (this.me) this.server.on.delete(this.me);
    this.me = null;
  }
}
let made = 0;
class Dev {
  s!: CollabSession;
  p: Project = newProject([]);
  private opened = 0;
  /** How many times it read. */
  reads = 0;
  constructor(readonly client: number, readonly server: Server, readonly name: string, readonly run: number, readonly role: 'editor' | 'viewer' = 'editor') {}
  /** Opened from its local copy (if any); connected when `online`. */
  async open(online = true) {
    const ev = { remote: () => this.read(), peers() {}, status() {} };
    this.s = new CollabSession(new Net(this.server), this.role, { uid: `${this.name}${this.run}`, name: this.name, photo: null, color: '#000' }, ev, `late${this.run}`);
    this.s.engine.doc.clientID = this.client + 10 * ++this.opened;
    if (await this.s.loadPersisted()) {
      this.s.markReady();
      this.read();
    }
    if (online) await this.connect();
  }
  async connect() {
    await this.s.start();
    this.read();
    await calm();
  }
  async close() {
    await this.s.stop();
  }
  read() {
    this.reads++;
    steps++;
    this.p = clone(this.s.read(this.p));
  }
  step(f: (p: Project) => void) {
    f(this.p);
    this.s.pushBlocks(this.p.blocks, new Map(), () => this.p.alts);
    this.s.pushData(this.p);
  }
  text(text: string) {
    this.step((p) => void (p.blocks.find((b) => b.id === 'p')!.text = text));
  }
  alt() {
    this.step((p) => {
      const b = p.blocks.find((x) => x.id === 'p')!;
      const v = cycleAlt(p, b, 1, 1000, 'x1')!;
      Object.assign(b, { type: v.type, text: v.text });
    });
  }
  records() {
    return (this.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  }
  /** Whether the sentence is in an open record. */
  told(t = 'Eva ne.') {
    return this.records().some((c) => String(c.other ?? '').includes(t));
  }
}
const WHOLE = 'Petr jde ven. Eva ne.';
const three = async (order: readonly number[] = [1, 2, 3]): Promise<[Server, Dev, Dev, Dev]> => {
  const server = new Server();
  const seed = new SyncEngine();
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: WHOLE }, { id: 'z', type: 'action', text: 'Konec.' }] as Block[]);
  p.alts = [{ id: 'ap', b: 'p', type: 'action', text: 'Jiná verze.', at: 1, o: 0 }];
  seed.seed(p);
  seed.pushData(p);
  Y.applyUpdate(server.doc, Y.encodeStateAsUpdate(seed.doc));
  const devs = ['a', 'b', 'c'].map((n, i) => new Dev(order[i], server, n, made));
  made++;
  for (const d of devs) await d.open();
  return [server, ...(devs as [Dev, Dev, Dev])];
};
/** Offline: closed and opened from the local copy, not connected. */
const offline = async (d: Dev) => {
  await d.close();
  await d.open(false);
};
/** A deletes the sentence, C reads that; A takes it back and B switches to the alternate, both offline; then they connect. */
const eight = async (order?: readonly number[]): Promise<[Server, Dev, Dev, Dev]> => {
  const [server, a, b, c] = await three(order);
  await offline(b);
  a.text('Petr jde ven.');
  await calm();
  await offline(a);
  a.text(WHOLE);
  b.alt();
  await calm();
  await b.connect();
  await a.connect();
  await calm();
  return [server, a, b, c];
};
const missing = (d: Dev) => ![...d.p.blocks.map((x) => x.text), ...(d.p.alts ?? []).map((x) => x.text)].some((t) => t.includes('Eva ne.'));

let soon = 0;
for (const order of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
  console.log(`NOTE ${order.join('')}`);
  const [server, a, b, c] = await eight(order);
  const all = [a, b, c];
  eq('all connected: the sentence is in no text', all.map(missing), [true, true, true]);
  if (all.some((d) => d.told())) soon++;
  await pass(65_000);
  eq('after a minute nobody writes in: told at all three', all.map((d) => d.told()), [true, true, true]);
  eq('… by one record', [new Set(all.flatMap((d) => d.records().filter((r) => String(r.other).includes('Eva ne.')).map((r) => r.id))).size, all.map((d) => d.records().length)], [1, [1, 1, 1]]);
  // Rest: nothing is written, nothing read, no timer goes off.
  const [writes, reads] = [server.writes, all.map((d) => d.reads)];
  const n = await pass(3 * 86_400_000);
  eq('… then rest: no timer, no write, no read for three days', [n, server.writes - writes, all.map((d, i) => d.reads - reads[i])], [0, 0, [0, 0, 0]]);
  for (const d of all) await d.close();
}
eq('… none of them was told while they connected: only time passed', soon, 0);
for (const [what, before] of [['before the time is over', 2_000], ['after it', 100_000]] as const) {
  const [server, a, b, c] = await eight();
  const all = [a, b, c];
  await pass(5_000);
  eq(`to be closed ${what}: not told yet`, all.map((d) => d.told()), [false, false, false]);
  for (const d of all) await d.close();
  eq(`closed ${what}: no timer is left`, long.size, 0);
  ahead += before;
  for (const d of all) await d.open();
  if (before > 60_000) eq('opened after the time is over: told at once', all.map((d) => d.told()), [true, true, true]);
  else {
    await pass(65_000);
    eq('opened again before the time is over: told when it is, nobody writing', all.map((d) => d.told()), [true, true, true]);
  }
  const writes = server.writes;
  eq(`… and rest (closed ${what})`, [await pass(3 * 86_400_000), server.writes - writes], [0, 0]);
  for (const d of all) await d.close();
}
// Nothing waits: no timer at all – neither after somebody's text nor for one who may not write.
{
  const [server, a, b, c] = await three();
  a.text('Petr stojí.');
  await calm();
  eq('somebody writes, the others read it', [b, c].map((d) => d.p.blocks[1].text), ['Petr stojí.', 'Petr stojí.']);
  eq('… no timer', long.size, 0);
  const v = new Dev(4, server, 'v', made++, 'viewer');
  await v.open();
  await offline(b);
  a.text('Petr.');
  await calm();
  await offline(a);
  a.text('Petr stojí.');
  b.alt();
  await b.connect();
  await a.connect();
  await calm();
  const reads = v.reads;
  await c.close();
  await b.close();
  await a.close();
  eq('one who only reads waits for nothing', [await pass(120_000), v.reads - reads], [0, 0]);
  await v.close();
}
// Its time comes while not connected: nothing is decided for one who cannot be heard; connected again, it is.
{
  const [server, a, b, c] = await eight();
  const all = [a, b, c];
  for (const d of all) (d.s as unknown as { transport: Net }).transport.status('offline');
  const writes = server.writes;
  await pass(200_000);
  eq('offline when the time is over: nothing is written', [server.writes - writes, all.map((d) => d.told())], [0, [false, false, false]]);
  for (const d of all) (d.s as unknown as { transport: Net }).transport.status('online');
  await calm();
  eq('… back online: told, nobody writing', all.map((d) => d.told()), [true, true, true]);
  for (const d of all) await d.close();
}
// Opened offline, its time comes, then connected: decided only once the server has answered.
{
  const [server, a, b, c] = await eight();
  const all = [a, b, c];
  await pass(5_000);
  for (const d of all) await offline(d);
  await pass(90_000);
  eq('opened offline, its time comes: nothing decided', all.map((d) => d.told()), [false, false, false]);
  server.slow = true;
  const early: boolean[] = [];
  for (const d of all) {
    await d.s.start();
    await wait(40);
    early.push(d.told());
    await calm();
  }
  await calm();
  eq('… connected: only after the answer, then at all three', [early[0], all.map((d) => d.told())], [false, [true, true, true]]);
  for (const d of all) await d.close();
}
// The computer slept over its time: the connection has a moment to come round first.
{
  const [, a, b, c] = await eight();
  const all = [a, b, c];
  ahead += 3_600_000;
  await pass(1_000);
  const first = all.map((d) => d.told());
  await pass(20_000);
  eq('woken long after its time: not at once, but soon', [first, all.map((d) => d.told())], [[false, false, false], [true, true, true]]);
  for (const d of all) await d.close();
}
// Whatever goes wrong at the look: it is not tried round and round.
{
  const [, a, b, c] = await eight();
  const all = [a, b, c];
  for (const d of all) d.s.engine.concurrent!.settle = () => {
    throw new Error('test');
  };
  const reads = all.map((d) => d.reads);
  const error = console.error;
  console.error = () => undefined;
  await pass(3_600_000);
  await wait(300);
  console.error = error;
  eq('a look that fails is one look', all.map((d, i) => d.reads - reads[i] <= 1), [true, true, true]);
  for (const d of all) await d.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
