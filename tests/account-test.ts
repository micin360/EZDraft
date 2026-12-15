// Issue #63: shared-project data on a device belongs to an account. Account B signed in after A on the
// same device never loads, sends or removes A's local copy and queued edits; A's edits are sent under A
// when A is back. Data of earlier versions (no account in the key / item) belongs to the account that
// claimed it (the first one signed in after the update).
import './offline-setup';
import * as Y from 'yjs';
import { CollabSession } from '../src/cloud/session';
import { SyncEngine } from '../src/cloud/engine';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { syncQueue } from '../src/local/syncqueue';
import { connectivity } from '../src/local/connectivity';
import { claimLegacy, copyKey, db, getDoc, goneKey, legacyCopyKey, legacyOwner, putDoc, resetPersistenceForTests, setCurrentAccount } from '../src/local/db';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

class Srv {
  updates: { id: string; u: Uint8Array; by: string }[] = [];
  project(): Project {
    const e = new SyncEngine();
    for (const x of this.updates) Y.applyUpdate(e.doc, x.u);
    return e.read(newProject());
  }
}
class T implements Transport {
  readonly queued = true;
  constructor(
    private srv: Srv,
    private uid: string,
  ) {}
  async start(h: TransportHandlers) {
    for (const x of this.srv.updates) h.update(x.u);
    h.status('online');
  }
  send() {}
  presence() {}
  async stop() {}
  async sendBatch(items: { id: string; update: Uint8Array }[]) {
    if (!connectivity.online) throw new Error('network offline');
    for (const it of items) this.srv.updates.push({ id: it.id, u: it.update, by: this.uid });
  }
}
const ev = { remote() {}, peers() {}, status() {} };
const base = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Původní text.')]);
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await wait(60);
    await syncQueue.flush();
  }
};
const mk = (srv: Srv, pid: string, uid: string) => new CollabSession(new T(srv, uid), 'editor', { uid, name: uid, photo: null, color: '#000' }, ev, pid);
const has = (s: CollabSession, text: string) => JSON.stringify(s.engine.doc.getArray('blocks').toJSON()).includes(text);
const queuedFor = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).map((i) => i.uid ?? null);
function server(): Srv {
  const srv = new Srv();
  const s = new SyncEngine();
  s.seed(base);
  srv.updates.push({ id: 'seed', u: Y.encodeStateAsUpdate(s.doc), by: 'uOwner' });
  return srv;
}

connectivity.report(true);
await wait(700);

// 1. A edits offline and signs out; B signs in on the same device and opens the same shared project.
{
  const srv = server();
  const a = mk(srv, 'pU1', 'uA');
  await a.loadPersisted();
  await a.start();
  connectivity.report(false);
  const blocks = a.read(base).blocks.map((b) => ({ ...b }));
  blocks[1].text = 'Úprava účtu A (offline).';
  a.pushBlocks(blocks);
  await wait(100);
  await a.stop();
  eq('1 precondition: queued under A, not on the server', [await queuedFor('pU1'), srv.project().blocks[1].text], [['uA'], 'Původní text.']);

  const b = mk(srv, 'pU1', 'uB');
  eq("1 B: no local copy of B's own (A's copy is not B's)", await b.loadPersisted(), false);
  eq("1 B: A's unsent edit is not in B's document", has(b, 'Úprava účtu A'), false);
  connectivity.report(true);
  await b.start();
  await settle();
  eq('1 B: nothing of A sent (under any account)', [srv.updates.some((x) => x.by === 'uB'), srv.project().blocks[1].text], [false, 'Původní text.']);
  eq("1 B: A's edit stays queued under A", await queuedFor('pU1'), ['uA']);
  eq("1 B: B's own copy written separately, A's untouched", [!!(await getDoc(copyKey('uB', 'pU1'))), !!(await getDoc(copyKey('uA', 'pU1')))], [true, true]);
  await b.stop();
  // B's sharing of this project ends: only B's data goes.
  await CollabSession.forget('pU1', 'uB');
  eq("1 forget under B: A's copy and queued edit kept", [!!(await getDoc(copyKey('uA', 'pU1'))), await queuedFor('pU1')], [true, ['uA']]);

  const a2 = mk(srv, 'pU1', 'uA');
  eq('1 A again: own copy has the edit', [await a2.loadPersisted(), has(a2, 'Úprava účtu A')], [true, true]);
  await a2.start();
  await settle();
  eq('1 A again: delivered under A', [srv.project().blocks[1].text, srv.updates.some((x) => x.by === 'uA'), srv.updates.some((x) => x.by === 'uB')], ['Úprava účtu A (offline).', true, false]);
  eq('1 A again: queue drained', await queuedFor('pU1'), []);
  await a2.stop();
}

// 2. Data of an earlier version (y:<pid>, queue items without an account): only its owner's.
{
  const srv = server();
  const old = new SyncEngine();
  Y.applyUpdate(old.doc, srv.updates[0].u);
  const sv = Y.encodeStateVector(old.doc);
  const ob = old.read(base).blocks.map((b) => ({ ...b }));
  ob[1].text = 'Stará neodeslaná úprava.';
  old.pushBlocks(ob);
  await putDoc({ key: legacyCopyKey('pU2'), state: Y.encodeStateAsUpdate(old.doc) });
  await db.sync_queue.add({ kind: 'yjs', key: 'pU2', payload: Y.encodeStateAsUpdate(old.doc, sv), timestamp: Date.now(), attempts: 0 });
  eq('2 precondition: nobody owns the earlier data yet', legacyOwner(), null);

  // Nobody claimed it: even the session of an account doesn't use it.
  const x = mk(srv, 'pU2', 'uA');
  eq('2 unclaimed: the earlier copy is not read', await x.loadPersisted(), false);
  await x.start();
  await settle();
  eq('2 unclaimed: the earlier item is not sent', [srv.project().blocks[1].text, await queuedFor('pU2')], ['Původní text.', [null]]);
  await x.stop();

  claimLegacy('uA'); // the account restored at the first start after the update
  claimLegacy('uB'); // later accounts never take it over
  claimLegacy(null);
  eq('2 the account restored at the first start owns it, decided once', legacyOwner(), 'uA');

  const b = mk(srv, 'pU2', 'uB');
  await b.loadPersisted();
  eq("2 B: the earlier copy is not B's", has(b, 'Stará neodeslaná'), false);
  await b.start();
  await settle();
  eq('2 B: the earlier item is not sent by B', [srv.project().blocks[1].text, await queuedFor('pU2')], ['Původní text.', [null]]);
  await b.stop();
  await CollabSession.forget('pU2', 'uB');
  eq('2 forget under B: the earlier copy and item kept', [!!(await getDoc(legacyCopyKey('pU2'))), await queuedFor('pU2')], [true, [null]]);

  // A's own copy from x (step above) has no edit; the earlier copy is read only when A has none.
  await db.docs.delete(copyKey('uA', 'pU2'));
  let asked = 0;
  Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: { persisted: async () => (asked++, false), persist: async () => true } });
  resetPersistenceForTests();
  const keptA = await CollabSession.rescue('pU2', 'uA', 'Film');
  eq('#115 rescue kept something: persistent storage asked for once', asked, 1);
  Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: undefined });
  const kd = new SyncEngine();
  if (keptA) Y.applyUpdate(kd.doc, keptA);
  eq("2 A: rescue includes the earlier copy (legacy owner, no own copy)", !!keptA && JSON.stringify(kd.doc.getArray('blocks').toJSON()).includes('Stará neodeslaná'), true);
  await db.docs.delete('gone:uA:pU2');
  const a = mk(srv, 'pU2', 'uA');
  eq('2 A: reads the earlier copy', [await a.loadPersisted(), has(a, 'Stará neodeslaná')], [true, true]);
  await a.start();
  await settle();
  eq('2 A: sends the earlier edit under A', [srv.project().blocks[1].text, srv.updates.filter((u) => u.by === 'uB').length, await queuedFor('pU2')], ['Stará neodeslaná úprava.', 0, []]);
  await a.stop();
  eq("2 A: the account's copy written", !!(await getDoc(copyKey('uA', 'pU2'))), true);
  await CollabSession.forget('pU2', 'uA');
  eq('2 forget under A: the earlier copy goes too (never brought back)', [!!(await getDoc(legacyCopyKey('pU2'))), !!(await getDoc(copyKey('uA', 'pU2')))], [false, false]);
}

// 3. Sharing ended (#60) under B: only B's data is kept and forgotten.
{
  const srv = server();
  const a = mk(srv, 'pU3', 'uA');
  await a.loadPersisted();
  await a.start();
  connectivity.report(false);
  const blocks = a.read(base).blocks.map((b) => ({ ...b }));
  blocks[1].text = 'A píše offline.';
  a.pushBlocks(blocks);
  await wait(100);
  await a.stop();
  connectivity.report(true);
  const kept = await CollabSession.rescue('pU3', 'uB', 'Film');
  eq("3 rescue under B: nothing of A's", kept, null);
  const keptA = await CollabSession.rescue('pU3', 'uA', 'Film');
  const d = new SyncEngine();
  if (keptA) Y.applyUpdate(d.doc, keptA);
  eq("3 rescue under A: A's edit", !!keptA && JSON.stringify(d.doc.getArray('blocks').toJSON()).includes('A píše offline.'), true);
}

// 4. Edits of two accounts queued for the same project: each account's session sends its own –
// another account's items never hold up the signed-in one's.
{
  const srv = server();
  const edit = (text: string) => {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, srv.updates[0].u);
    const sv = Y.encodeStateVector(e.doc);
    const bl = e.read(base).blocks.map((b) => ({ ...b }));
    bl.push(B(`x${text.length}`, 'action', text));
    e.pushBlocks(bl);
    return Y.encodeStateAsUpdate(e.doc, sv);
  };
  await db.sync_queue.add({ kind: 'yjs', key: 'pU4', payload: edit('Odstavec účtu A.'), timestamp: Date.now(), attempts: 0, uid: 'uA' });
  await db.sync_queue.add({ kind: 'yjs', key: 'pU4', payload: edit('Odstavec účtu B, delší.'), timestamp: Date.now(), attempts: 0, uid: 'uB' });
  const b = mk(srv, 'pU4', 'uB');
  await b.loadPersisted();
  await b.start();
  await settle();
  const texts = () => srv.project().blocks.map((x) => x.text);
  eq("4 B's session: B's edit sent, A's kept", [texts().includes('Odstavec účtu B, delší.'), texts().includes('Odstavec účtu A.'), await queuedFor('pU4')], [true, false, ['uA']]);
  eq('4 everything B sent is under B', srv.updates.filter((u) => u.id !== 'seed').every((u) => u.by === 'uB'), true);
  await b.stop();
}

// 5. No sign-in restored at the first start after the update: the earlier data belongs to nobody, for good.
{
  localStorage.removeItem('aidraft.cloud.legacyUid');
  claimLegacy(null);
  claimLegacy('uB'); // signed in interactively later
  eq('5 nobody restored: the earlier data stays unused (an interactive sign-in never takes it)', legacyOwner(), null);
  localStorage.removeItem('aidraft.cloud.legacyUid');
}

// 6. The owner switched the link to "view" while this editor's session was offline (cached role): on
// connecting nothing is queued or sent under the old role – the session reports the change.
{
  const srv = server();
  class RoleT extends T {
    async start(h: TransportHandlers) {
      h.role?.('viewer');
      await super.start(h);
    }
  }
  const changed: string[] = [];
  const s = new CollabSession(new RoleT(srv, 'uA'), 'editor', { uid: 'uA', name: 'uA', photo: null, color: '#000' }, { ...ev, roleChanged: (r: string) => changed.push(r) }, 'pU6');
  await s.loadPersisted();
  connectivity.report(false);
  s.markReady();
  const blocks = s.read(base).blocks.map((b) => ({ ...b }));
  blocks.push(B('r6', 'action', 'Offline úprava editora.'));
  s.pushBlocks(blocks);
  await wait(100);
  const before = srv.updates.length;
  connectivity.report(true);
  await s.connectInBackground();
  await settle();
  eq('6 role changed: reported, the session not connected, nothing sent', [changed, s.isConnected, srv.updates.length - before], [['viewer'], false, 0]);
  eq('6 role changed: the offline edit stays queued', (await queuedFor('pU6')).length > 0, true);
  await s.stop();
}

// 7. A kept version (gone:) taken back is removed only once queued – and only if it was not kept again.
{
  const kept = (srv: Srv, text: string) => {
    const k = new SyncEngine();
    Y.applyUpdate(k.doc, srv.updates[0].u);
    const kp = k.read(base);
    kp.blocks[1] = { ...kp.blocks[1], text };
    k.pushBlocks(kp.blocks);
    return Y.encodeStateAsUpdate(k.doc);
  };
  // a) kept again meanwhile: stays
  const srv = server();
  await putDoc({ key: goneKey('uA', 'pU7'), state: kept(srv, 'Zachráněná úprava 7.'), info: { title: 'X' } });
  const s = mk(srv, 'pU7', 'uA');
  eq('7 taken back into the session', [await s.loadPersisted(), has(s, 'Zachráněná úprava 7.'), s.adoptedRescue > 0], [true, true, true]);
  await wait(5);
  await putDoc({ key: goneKey('uA', 'pU7'), state: kept(srv, 'Zachráněná úprava 7.'), info: { title: 'X2' } });
  await s.start();
  await settle();
  eq('7 sent; the version kept again meanwhile stays', [srv.project().blocks[1].text, !!(await getDoc(goneKey('uA', 'pU7')))], ['Zachráněná úprava 7.', true]);
  await s.stop();
  // b) could not be queued: stays, taken back next time
  const srv2 = server();
  await putDoc({ key: goneKey('uA', 'pU8'), state: kept(srv2, 'Zachráněná úprava 8.'), info: { title: 'X' } });
  const q = db.sync_queue as unknown as { add: (...a: unknown[]) => unknown };
  const origAdd = q.add;
  q.add = () => Promise.reject(new Error('QuotaExceededError'));
  const s2 = mk(srv2, 'pU8', 'uA');
  await s2.loadPersisted();
  await s2.start();
  q.add = origAdd;
  eq('8 not queued: the kept version stays', !!(await getDoc(goneKey('uA', 'pU8'))), true);
  await s2.stop();
  const s3 = mk(srv2, 'pU8', 'uA');
  await s3.loadPersisted();
  await s3.start();
  await settle();
  eq('8 next time: sent, then removed', [srv2.project().blocks[1].text, !!(await getDoc(goneKey('uA', 'pU8')))], ['Zachráněná úprava 8.', false]);
  await s3.stop();
}

// 8. The status counts only the signed-in account's items – recounted right after the account changes.
{
  const { syncQueue: q } = await import('../src/local/syncqueue');
  connectivity.report(false);
  setCurrentAccount('uB');
  await q.enqueue('drive-save', 'dCnt', 'x', false, 'uA');
  let st = { pending: -1 };
  const off = q.subscribe((x) => (st = x));
  const otherNow = (await db.sync_queue.toArray()).filter((i) => i.uid === 'uB' || (!i.uid && i.kind === 'drive-save')).length;
  eq("count: another account's items not counted", st.pending, otherNow);
  setCurrentAccount('uA');
  q.accountChanged();
  await wait(30);
  const mineNow = (await db.sync_queue.toArray()).filter((i) => i.uid === 'uA' || (!i.uid && i.kind === 'drive-save')).length;
  eq('count: recounted right after the account change', [st.pending, mineNow > 0], [mineNow, true]);
  await q.enqueue('drive-save', 'dCnt2', 'y', false, 'uA');
  eq("count: the account's new item counted at once (without a recount)", st.pending, mineNow + 1);
  await db.sync_queue.where('key').equals('dCnt2').delete();
  off();
  await db.sync_queue.where('key').equals('dCnt').delete();
  setCurrentAccount(null);
  connectivity.report(true);
}

// 9. Not signed in: no Drive item counted (none can be delivered).
{
  const { syncQueue: q } = await import('../src/local/syncqueue');
  connectivity.report(false);
  await db.sync_queue.add({ kind: 'drive-save', key: 'dCntN', payload: 'x', timestamp: Date.now(), attempts: 0 });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dCntN', payload: 'y', timestamp: Date.now(), attempts: 0, uid: 'uA' });
  let st = { pending: -1 };
  const off = q.subscribe((x) => (st = x));
  setCurrentAccount(null);
  q.accountChanged();
  await wait(30);
  eq('count: not signed in – no Drive item counted', st.pending, 0);
  off();
  await db.sync_queue.where('key').equals('dCntN').delete();
  connectivity.report(true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
