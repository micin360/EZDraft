// Two windows of one device with the same shared project (#788, #833): sessions over one database and queue, a made-up
// server, a window cut off in one step, edits kept out of the queue.
import './offline-setup';
import * as Y from 'yjs';
import { FakeLockHub } from './fakes/locks';
import type { CollabSession as Session } from '../src/cloud/session';
import type { Role } from '../src/cloud/firestore';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import type { Block, Project } from '../src/types';

export let fails = 0;
export const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
export const { setTimeout: later } = globalThis;
export const wait = (ms: number) => new Promise((r) => later(r, ms));
export async function until(cond: () => boolean | Promise<boolean>, ms = 6_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(10);
  }
  return false;
}
/** The window's own events, sent by hand: a browser tells of localStorage only in the other windows. */
export const heard: [string, (e: unknown) => void][] = [];
(globalThis as unknown as { addEventListener: unknown }).addEventListener = (type: string, fn: (e: unknown) => void) => void heard.push([type, fn]);
export const fire = (type: string, e: unknown = {}) => heard.filter(([t]) => t === type).forEach(([, fn]) => fn(e));
export const hub = new FakeLockHub();
Object.defineProperty(globalThis.navigator, 'locks', { value: hub.client('okno'), configurable: true });
(globalThis as unknown as { isSecureContext: boolean }).isSecureContext = true;

export const { CollabSession } = await import('../src/cloud/session');
export const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
export const { putTail, readTails, tailKey } = await import('../src/cloud/tails');
export const { syncQueue } = await import('../src/local/syncqueue');
export const { connectivity } = await import('../src/local/connectivity');
export const { db, getDoc, putDoc, setCurrentAccount } = await import('../src/local/db');
export const { newProject } = await import('../src/types');

setCurrentAccount('u1');
export const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
export const p0 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Petr jde.' }] as Block[]);
p0.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '', notes: '', items: [] });
export const first = new SyncEngine();
first.seed(p0);
export const seed = Y.encodeStateAsUpdate(first.doc);

export class Server {
  doc = new Y.Doc();
  sent: Uint8Array[] = [];
  constructor() {
    Y.applyUpdate(this.doc, seed);
  }
  transport(): Transport {
    return {
      queued: true,
      start: async (h: TransportHandlers) => {
        h.update(Y.encodeStateAsUpdate(this.doc));
        h.status('online');
      },
      send() {},
      presence() {},
      async stop() {},
      sendBatch: async (items: { id: string; update: Uint8Array }[], sent?: (ids: string[]) => unknown) => {
        for (const i of items) (this.sent.push(i.update), Y.applyUpdate(this.doc, i.update));
        await sent?.(items.map((i) => i.id));
      },
    } as unknown as Transport;
  }
  /** What a collaborator sees. */
  get shows(): Project {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(this.doc));
    return e.read(p0);
  }
  edits(change: (p: Project) => void) {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(this.doc));
    const p = e.read(p0);
    change(p);
    e.pushBlocks(p.blocks);
    e.pushData(p);
    const update = Y.encodeStateAsUpdate(e.doc, Y.encodeStateVector(this.doc));
    Y.applyUpdate(this.doc, update);
    return update;
  }
}
export const queued = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).length;
/**
 * A project of one part of the test only (#803): what a session leaves on the device when it is stopped – beside the copy,
 * in the queue – depends on the moment, and the next one to open the project rightly takes it over.
 */
export const used = new Set<string>();
export const fresh = (pid: string) => {
  if (used.has(pid)) throw new Error(`The project ${pid} is used by another part of the test.`);
  used.add(pid);
  return pid;
};
export const copy = (pid: string) => putDoc({ key: `y:u1:${fresh(pid)}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
export const said = new Map<Session, number>();
export async function opened(pid: string, server: Server, role: Role = 'editor') {
  if (!used.has(pid)) throw new Error(`The project ${pid} is no part's own (\`copy\`, \`fresh\`).`);
  const s: Session = new CollabSession(server.transport(), role, me, { remote() {}, peers() {}, status() {}, waits: () => void said.set(s, (said.get(s) ?? 0) + 1) } as never, pid);
  await s.loadPersisted();
  s.markReady();
  s.read(p0);
  return s;
}
export function write(s: Session, change: (p: Project) => void) {
  const p = s.read(p0);
  change(p);
  s.pushBlocks(p.blocks);
  s.pushData(p);
}
export const more = (t: string) => (p: Project) => void (p.blocks[1].text += t);
export const text = (s: Session) => s.peek(p0).blocks.find((b) => b.id === 'a1')?.text;
export const notes = (s: Session) => s.peek(p0).schedule.days[0].notes;
export const told = (s: Session) => (s.peek(p0).mergeConflicts ?? []).map((c) => c.other);
/** What waits taken over by nobody, as the status counts it. */
export const waits = (s: Session) => (s as unknown as { tailsWaiting?(): Promise<number> }).tailsWaiting?.() ?? Promise.resolve(-1);
/** The window is gone in this very step. */
export function cut(s: Session) {
  const x = s as unknown as { stopped: boolean; persistTimer: number; lookTimer: number; hasState: boolean };
  clearTimeout(x.persistTimer);
  clearTimeout(x.lookTimer);
  x.stopped = true;
  x.hasState = false;
}
export const real = syncQueue.enqueueAll;
/** Edits that don't get into the queue before the window is gone. */
export const busy = (f: () => void) => {
  syncQueue.enqueueAll = () => new Promise(() => undefined);
  f();
  syncQueue.enqueueAll = real;
};
export const left = (pid: string, uid = 'u1') => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(`aidraft.ytail:${uid}:${pid}:`));
export const news = (pid: string) => left(pid).forEach((key) => fire('storage', { key }));
export const bus = new BroadcastChannel('aidraft-tails');
export const own = (s: Session) => (s as unknown as { tagBase: string }).tagBase;
connectivity.report(true);

/** Said at the end of a suite. */
export function finish(): never {
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}
