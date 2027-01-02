// What a window closed right after the last letter wrote last is looked at once the project is open again (#809) – with the
// app's real sessions and database: told once, never of a window still open, nothing where nobody closed so.
import './offline-setup';
import * as Y from 'yjs';
import { cpuMs } from './cputime';
import { FakeLockHub } from './fakes/locks';
import type { CollabSession as Session } from '../src/cloud/session';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import type { Block, ConflictPlace, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const { setTimeout: later } = globalThis;
const wait = (ms: number) => new Promise((r) => later(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 6_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(10);
  }
  return false;
}
const hub = new FakeLockHub();
Object.defineProperty(globalThis.navigator, 'locks', { value: hub.client('okno'), configurable: true });
(globalThis as unknown as { isSecureContext: boolean }).isSecureContext = true;

const { CollabSession } = await import('../src/cloud/session');
const { SyncEngine } = await import('../src/cloud/engine');
const { SamePlace } = await import('../src/sameplace');
const { connectivity } = await import('../src/local/connectivity');
const { db, putDoc, setCurrentAccount } = await import('../src/local/db');
const { newProject } = await import('../src/types');

setCurrentAccount('u1');
connectivity.report(true);
const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
const BASE = 'U cesty stojí dům.';
const p0 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: BASE }] as Block[]);
const place: ConflictPlace = { col: 'blocks', item: 's1', field: 'synopsis' };
const first = new SyncEngine();
first.seed(p0);
const seed = Y.encodeStateAsUpdate(first.doc);

/** As the real one: all the updates one by one – what was written over is there, too. */
class Server {
  log = [seed];
  get state() {
    return Y.mergeUpdates(this.log);
  }
  transport(): Transport {
    return {
      queued: true,
      start: async (h: TransportHandlers) => {
        h.update(this.state);
        h.status('online');
      },
      send() {},
      presence() {},
      async stop() {},
      sendBatch: async (items: { id: string; update: Uint8Array }[], sent?: (ids: string[]) => unknown) => {
        this.log.push(...items.map((i) => i.update));
        await sent?.(items.map((i) => i.id));
      },
    } as unknown as Transport;
  }
}
const left = new Map<Session, number>();
async function opened(pid: string, server: Server) {
  const s: Session = new CollabSession(server.transport(), 'editor', me, { remote() {}, peers() {}, status() {}, leftOver: () => void left.set(s, (left.get(s) ?? 0) + 1) } as never, pid);
  await s.loadPersisted();
  s.markReady();
  s.read(p0);
  return s;
}
const synopsis = (p: Project, v?: string) => (v === undefined ? (p.blocks[0].synopsis ?? '') : (p.blocks[0].synopsis = v));
function write(s: Session, v: string) {
  const p = s.read(p0);
  synopsis(p, v);
  s.pushBlocks(p.blocks);
  s.pushData(p);
}
/** The window is gone in this very step; `running` = it only looks so to the test (its lock is held). */
function cut(s: Session, running = false) {
  const x = s as unknown as { stopped: boolean; persistTimer: number; lookTimer: number; hasState: boolean; freeClient(): void };
  clearTimeout(x.persistTimer);
  clearTimeout(x.lookTimer);
  if (!running) x.freeClient();
  x.stopped = true;
  x.hasState = false;
}
const rows = async (pid: string) => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).toArray()).map((r) => (r.info as { id: string; v?: number })).filter((r) => r.id !== 'c0');
const queued = (pid: string) => db.sync_queue.where('key').equals(pid).count();

/** The app's part (main.ts) with a clock of its own. */
function windowOf(s: Session) {
  let p = s.read(p0);
  let now = Date.now();
  let list: { at: number; f: () => void }[] = [];
  const told: string[] = [];
  const together = new SamePlace({
    project: () => p,
    changed: () => (s.pushBlocks(p.blocks), s.pushData(p)),
    say: (t) => void told.push(t),
    left: () => s.leftWritings(),
    looked: (c) => s.leftSeen(c),
    ordinary: (at, v, has) => s.takenOut(at, v, has),
    decided: (at) => s.decidedAt(at),
    now: () => now,
    later: (f, ms) => {
      const x = { at: now + ms, f };
      list.push(x);
      return () => void (list = list.filter((y) => y !== x));
    },
  });
  together.reset();
  return {
    told,
    together,
    settle() {
      together.opened();
      for (let i = 0; list.length && i < 50; i++) {
        const x = list.sort((a, b) => a.at - b.at).shift()!;
        now = Math.max(now, x.at);
        x.f();
      }
      p = s.read(p0);
    },
    get texts() {
      return [synopsis(p), ...(p.mergeConflicts ?? []).filter((c) => c.state === 'open').flatMap((c) => [c.kept ?? '', c.other ?? ''])];
    },
    get records() {
      return (p.mergeConflicts ?? []).filter((c) => c.state === 'open').length;
    },
  };
}

for (const [how, theirs] of [['conflict', 1], ['conflict', 4_000_000_000], ['alone', 1], ['decided', 1], ['decided', 4_000_000_000], ['running', 1]] as const) {
  const pid = `p809${how}${theirs}`;
  await putDoc({ key: `y:u1:${pid}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
  const server = new Server();
  const a = await opened(pid, server);
  await a.start();
  // A collaborator writes at the same place meanwhile.
  if (how !== 'alone') {
    const e = new SyncEngine();
    e.doc.clientID = theirs; // (whose version is the later one in the document)
    Y.applyUpdate(e.doc, server.state);
    e.doc.on('update', (u: Uint8Array) => void server.log.push(u));
    const p = e.read(p0);
    for (const t of ['ma', 'malý']) {
      synopsis(p, `U cesty stojí ${t} dům.`);
      e.pushBlocks(p.blocks);
    }
  }
  for (const t of ['s', 'st', 'starý']) write(a, `U cesty stojí ${t} dům.`);
  eq(`${how}: the queue gets it`, await until(async () => a.stored && (await until(async () => (await queued(pid)) === 0))), true);
  await a.persistNow();
  const kept = await rows(pid);
  eq(`${how}: one row says who wrote, not looked at yet`, kept.map((r) => r.v), [0]);
  cut(a, how === 'running');
  const b = await opened(pid, server);
  await b.start();
  if (how === 'running') {
    await wait(50);
    eq('the window is still open: it looks after its own text itself', [left.get(b) ?? 0, (await rows(pid)).map((r) => r.v)], [0, [0]]);
    await b.stop();
    continue;
  }
  eq(`${how}: opened again, it is said that there is something to look at`, await until(() => left.get(b) === 1), true);
  const last = b.leftWritings().at;
  if (how === 'alone') eq('alone: all of it is there, nothing to look at', last, []);
  else eq(`${how}: what the closed window wrote last`, last.map((x) => [x.place, x.base, x.edits[x.edits.length - 1].now.includes('starý')]), [[place, BASE, true]]);
  const w = windowOf(b);
  if (how === 'decided') {
    w.together.decided(place);
    eq('the user decided about it: nothing to look at any more', b.leftWritings().at, []);
  }
  w.settle();
  const all = w.texts.join(' ');
  eq(`${how}: every word is there or in a record`, [all.includes('starý'), how === 'alone' || all.includes('malý')], [true, true]);
  if (how === 'alone') eq('alone: no record, nothing said', [w.texts, w.told], [['U cesty stojí starý dům.'], []]);
  eq(`${how}: looked at`, await until(async () => (await rows(pid)).filter((r) => r.id === kept[0].id).every((r) => r.v === 1)), true);
  const [records, texts] = [w.records, w.texts];
  await until(async () => (await queued(pid)) === 0);
  await b.stop();
  // (What was put right was written by this window: the next one looks at that – and finds nothing to do.)
  const c = await opened(pid, server);
  await c.start();
  await wait(50);
  const again = windowOf(c);
  again.settle();
  eq(`${how}: opened once more: the same, nothing said again`, [again.records, again.texts, again.told], [records, texts, []]);
  await c.stop();
}
{
  // A long script put in at once, then closed: every paragraph is a place of its own.
  const pid = 'p809long';
  await putDoc({ key: `y:u1:${pid}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
  const server = new Server();
  const a = await opened(pid, server);
  await a.start();
  const p = a.read(p0);
  p.blocks.push(...(Array.from({ length: 4_000 }, (_, i) => ({ id: `long${i}`, type: 'action', text: `Odstavec ${i}.` })) as Block[]));
  a.pushBlocks(p.blocks);
  a.pushData(p);
  await until(async () => a.stored && (await queued(pid)) === 0);
  await a.persistNow();
  cut(a);
  const b = await opened(pid, server);
  await b.start();
  await until(() => left.get(b) === 1);
  const t0 = cpuMs();
  const { clients, at } = b.leftWritings();
  const ms = cpuMs() - t0;
  console.log(`TIME 4000 paragraphs put in, looked at: ${Math.round(ms)} ms`);
  eq('4000 paragraphs put in: looked at in a moment, all there', [clients.length, at.length, ms < 1_000 || ms], [1, 0, true]);
  await b.stop();
}
{
  // The app does it: main.ts can't be run here, so only that it is connected.
  const { readFileSync } = await import('node:fs');
  const main = readFileSync('src/main.ts', 'utf8');
  eq('main.ts: looked at when the project is open again, all of it asked of the session', [/leftOver: \(\) => sameplace\.opened\(\)/, /left: \(\) => cloud\.session\?\.leftWritings\(\)/, /looked: \(\w+\) => cloud\.session\?\.leftSeen\(/, /ordinary: .* => cloud\.session\?\.takenOut\(/, /decided: \(\w+\) => cloud\.session\?\.decidedAt\(/, /behind: \(\) => cloud\.unread/].map((x) => x.test(main)), [true, true, true, true, true, true]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
