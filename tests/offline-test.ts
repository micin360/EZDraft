import './offline-setup';
import * as Y from 'yjs';
import { CollabSession } from '../src/cloud/session';
import { SyncEngine } from '../src/cloud/engine';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { syncQueue } from '../src/local/syncqueue';
import { connectivity } from '../src/local/connectivity';
import { db } from '../src/local/db';
import { newProject, Block, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const texts = (p: Project) => p.blocks.map((b) => b.text);

// ------------------------------------------------------------------ simulated Firestore
class FakeServer {
  updates: { id: string; u: Uint8Array }[] = [];
  listeners = new Set<(u: Uint8Array) => void>();
  online = true;
  add(id: string, u: Uint8Array) {
    // firestore.rules: /updates/{u} allows create only – a set on an existing id is denied (#49)
    if (this.updates.some((x) => x.id === id)) throw new Error('Missing or insufficient permissions.');
    this.updates.push({ id, u });
    for (const l of this.listeners) l(u);
  }
  project(): Project {
    const e = new SyncEngine();
    for (const x of this.updates) Y.applyUpdate(e.doc, x.u);
    return e.read(newProject());
  }
}

class FakeTransport implements Transport {
  readonly queued = true;
  private l: ((u: Uint8Array) => void) | null = null;
  constructor(private srv: FakeServer) {}
  async start(h: TransportHandlers) {
    if (!this.srv.online) throw new Error('network offline');
    for (const x of this.srv.updates) h.update(x.u);
    this.l = (u) => h.update(u);
    this.srv.listeners.add(this.l);
    h.status('online');
  }
  send() {}
  presence() {}
  async stop() {
    if (this.l) this.srv.listeners.delete(this.l);
  }
  async sendBatch(items: { id: string; update: Uint8Array }[]) {
    if (!this.srv.online) throw new Error('network offline');
    for (const it of items) this.srv.add(it.id, it.update);
  }
}

const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
const ev = { remote() {}, peers() {}, status() {} };
const queueCount = () => db.sync_queue.count();

const base = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí u okna.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.')]);

const srv = new FakeServer();
{
  const seed = new SyncEngine();
  seed.seed(base);
  srv.add('seed', Y.encodeStateAsUpdate(seed.doc));
}

// 1. Online: open, edit, the outbox delivers and empties
const s1 = new CollabSession(new FakeTransport(srv), 'owner', me, ev, 'p1');
eq('no local copy yet', await s1.loadPersisted(), false);
await s1.start();
let p = s1.read(base);
eq('opened from server', texts(p), texts(base));
let dom = p.blocks.map((b) => ({ ...b }));
dom[1].text = 'Petr sedí u okna a čeká.';
s1.pushBlocks(dom);
await wait(100);
await syncQueue.flush();
eq('online edit reached server', srv.project().blocks[1].text, 'Petr sedí u okna a čeká.');
eq('queue empty after delivery', await queueCount(), 0);

// 2. Offline: edits go to the local outbox
srv.online = false;
connectivity.report(false);
dom = s1.read(base).blocks.map((b) => ({ ...b }));
dom[3].text = 'Ahoj, Jano. (offline)';
s1.pushBlocks(dom);
await wait(100);
await syncQueue.flush(); // must not deliver while offline
eq('offline edit queued', (await queueCount()) > 0, true);
eq('server does not have it yet', srv.project().blocks[3].text, 'Ahoj.');
await s1.stop(); // "app closed"

// 3. Meanwhile a colleague changes the same project on the server
{
  const other = new SyncEngine();
  for (const x of srv.updates) Y.applyUpdate(other.doc, x.u);
  const op = other.read(newProject());
  const odom = op.blocks.map((b) => ({ ...b }));
  odom[0].text = 'INT. KAVÁRNA U MOSTU - DEN';
  const before = Y.encodeStateVector(other.doc);
  other.pushBlocks(odom);
  srv.online = true; // the colleague is online
  srv.add('colleague-1', Y.encodeStateAsUpdate(other.doc, before));
  srv.online = false;
}

// 4. Reopen offline: instant from the local copy, offline edit still there
const s2 = new CollabSession(new FakeTransport(srv), 'owner', me, ev, 'p1');
eq('local copy exists', await s2.loadPersisted(), true);
s2.markReady();
eq('offline edit visible after restart', s2.read(base).blocks[3].text, 'Ahoj, Jano. (offline)');
dom = s2.read(base).blocks.map((b) => ({ ...b }));
dom[2].text = 'PETR (V.O.)';
s2.pushBlocks(dom); // one more offline edit
await wait(100);

// 5. Back online: connect, merge, deliver the outbox
srv.online = true;
connectivity.report(true);
await s2.connectInBackground();
await wait(100);
await syncQueue.flush();
const server = srv.project();
eq('server has everything', texts(server), ['INT. KAVÁRNA U MOSTU - DEN', 'Petr sedí u okna a čeká.', 'PETR (V.O.)', 'Ahoj, Jano. (offline)']);
eq('local has everything', texts(s2.read(base)), texts(server));
eq('queue empty after reconnect', await queueCount(), 0);

// 6. A lost queue entry is recovered from state vectors on the next connection
srv.online = false;
connectivity.report(false);
dom = s2.read(base).blocks.map((b) => ({ ...b }));
dom[1].text = 'Petr sedí u okna a čeká. Dlouho.';
s2.pushBlocks(dom);
await wait(100);
await db.sync_queue.clear(); // simulate a lost outbox entry
await s2.stop();
srv.online = true;
connectivity.report(true);
const s3 = new CollabSession(new FakeTransport(srv), 'owner', me, ev, 'p1');
await s3.loadPersisted();
s3.markReady();
await s3.connectInBackground();
await wait(100);
await syncQueue.flush();
eq('lost entry recovered', srv.project().blocks[1].text, 'Petr sedí u okna a čeká. Dlouho.');
await s3.stop();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
