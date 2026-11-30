// Project lock between windows (#48, D-070, D-071): a Google Drive project is edited by ONE window;
// another window with the same project is read-only and writes nothing (device copy, base, outbox),
// the outbox of a project is delivered only by the window that edits it (a leftover of a window that
// is gone by any window), taking over is negotiated (the holder saves first) and never forced.
//
// Several "windows" = ProjectStore + its own SyncQueue + its own lock client over ONE fake IndexedDB,
// in-memory Web Locks and BroadcastChannel (tests/fakes/locks.ts) and a fake Drive (no network).
// The outbox is driven by hand (`deliver`) – the queues stay offline so nothing runs on its own.
import './offline-setup';
import { newProject, normalizeProject, Project } from '../src/types';
import { FakeBusHub, FakeLockHub } from './fakes/locks';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const dialogs: string[] = [];
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: { message?: string }) {
    if (cmd === 'plugin:dialog|message') return void dialogs.push(String(args.message));
    throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
  },
};
let network = 0;
globalThis.fetch = (() => {
  network++;
  return Promise.reject(new Error('síť je v testu zakázaná'));
}) as typeof fetch;

const { connectivity } = await import('../src/local/connectivity');
const { db, getDoc, putDoc } = await import('../src/local/db');
const { NotReady, SyncQueue } = await import('../src/local/syncqueue');
const { lockApiFrom, lockName, NO_ANSWER, ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore, StaleOpen } = await import('../src/store');
type DriveIO = import('../src/store').DriveIO;
type QueueItem = import('../src/local/db').QueueItem;
connectivity.report(false); // no queue delivers on its own – `deliver` does it by hand

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fake Drive (per file)
type DFile = { content: string; version: number; uploads: { by: string; content: string }[] };
const drive = new Map<string, DFile>();
let driveOffline = false;
let uploadGate: Promise<void> | null = null;
const io = (by: string): DriveIO => ({
  version: async (id) => String(drive.get(id)!.version),
  read: async (id) => drive.get(id)!.content,
  upload: async (id, content) => {
    if (uploadGate) await uploadGate;
    const f = drive.get(id)!;
    f.content = content;
    f.version++;
    f.uploads.push({ by, content });
    return { version: String(f.version) };
  },
  open: async (id) => {
    if (driveOffline) throw new Error('offline');
    const f = drive.get(id)!;
    return { file: { name: 'Projekt.aidraft.json', modifiedTime: new Date().toISOString(), version: String(f.version) }, content: f.content, folderId: 'f' };
  },
});

const proj = (...texts: string[]): Project => {
  const p = newProject();
  p.blocks = texts.map((text, i) => ({ id: `b${i + 1}`, type: 'action', text }) as Project['blocks'][number]);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const onDrive = (id: string, p: Project) => drive.set(id, { content: JSON.stringify(p), version: 1, uploads: [] });
const texts = (c: string | undefined) => (c ? (JSON.parse(c) as Project).blocks.map((b) => b.text) : []);
const has = (c: string | undefined, t: string) => texts(c).includes(t);

// ------------------------------------------------------------------ windows
const hub = new FakeLockHub();
const bus = new FakeBusHub();
type Win = {
  id: string;
  shown: Project;
  merges: number;
  lockChanges: number;
  veto: string | null;
  queue: InstanceType<typeof SyncQueue>;
  locks: InstanceType<typeof ProjectLocks>;
  store: InstanceType<typeof ProjectStore>;
};
function win(id: string): Win {
  const w = { id, shown: newProject(), merges: 0, lockChanges: 0, veto: null } as Win;
  w.queue = new SyncQueue();
  w.locks = new ProjectLocks(hub.client(id), bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 });
  w.store = new ProjectStore(
    {
      project: () => w.shown,
      changed() {},
      setRev(rev) {
        w.shown.rev = rev;
      },
      applyMerged(_s, merged) {
        w.merges++;
        w.shown = merged;
      },
      lockChanged() {
        w.lockChanges++;
      },
      mergeNotice() {},
      prepareHandOver: () => w.veto,
    },
    io(id),
    { locks: w.locks, queue: w.queue },
  );
  return w;
}
/** main.ts: a project opened in a window (store first, then shown). */
async function openIn(w: Win, fileId: string, still?: () => boolean) {
  const c = await w.store.openDrive(fileId, '', still);
  w.shown = normalizeProject(JSON.parse(c));
  return c;
}
function typeIn(w: Win, text: string) {
  w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'action', text } as Project['blocks'][number]] };
  w.store.changed();
}
const queued = async (fileId: string) => (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => i.kind === 'drive-save').sort((a, b) => a.seq! - b.seq!);
/** What SyncQueue.run does for one group: the handler, then the items removed. Returns the error. */
async function deliver(w: Win, fileId: string): Promise<unknown> {
  const items: QueueItem[] = await queued(fileId);
  if (!items.length) return 'empty';
  try {
    await w.store.deliverQueued(items);
    await db.sync_queue.bulkDelete(items.map((i) => i.seq!));
    return null;
  } catch (e) {
    return e;
  }
}
async function rows(fileId: string) {
  const base = await getDoc(`base:drive:${fileId}`);
  return {
    cache: (await getDoc(`cache:drive:${fileId}`))?.content ?? null,
    base: base?.content ?? null,
    baseVersion: base?.version ?? null,
    queue: (await queued(fileId)).map((i) => [i.seq, i.payload, i.attempts]),
  };
}
const uploads = (id: string, by?: string) => drive.get(id)!.uploads.filter((u) => !by || u.by === by);

// ==================================================================== fakes and the lock module
{
  const h = new FakeLockHub();
  const a = h.client('a');
  const b = h.client('b');
  let release!: () => void;
  void a.request('L', { ifAvailable: true }, () => new Promise<void>((r) => (release = r)));
  await wait(0);
  const got = await b.request('L', { ifAvailable: true }, (l) => l);
  eq('FL1: ifAvailable while held -> the callback gets null', got, null);
  const order: string[] = [];
  const pb = b.request('L', {}, () => void order.push('b'));
  const pc = h.client('c').request('L', {}, () => void order.push('c'));
  release();
  await Promise.all([pb, pc]);
  eq('FL2: waiting requests are granted in order (FIFO)', order, ['b', 'c']);
  void a.request('M', {}, () => new Promise(() => undefined));
  await wait(0);
  const waited = b.request('M', {}, () => 'b got M');
  h.crash('a');
  eq('FL3: a crashed tab releases its locks – the next one gets them', [await waited, h.holder('M')], ['b got M', undefined]);
  const ctrl = new AbortController();
  void h.client('d').request('N', {}, () => new Promise(() => undefined));
  await wait(0);
  const aborted = b.request('N', { signal: ctrl.signal }, () => 'no').catch((e: Error) => e.name);
  ctrl.abort();
  eq('FL4: abort while waiting -> AbortError', await aborted, 'AbortError');
}
{
  const fake = { request: async () => undefined, query: async () => ({}) };
  eq('PL1: lockApiFrom – none / no secure context / secure context', [lockApiFrom({}), lockApiFrom({ isSecureContext: false, navigator: { locks: fake } }), lockApiFrom({ isSecureContext: true, navigator: { locks: fake } }) === fake], [null, null, true]);
  eq('PL2: lock names', [lockName.edit('drive:x'), lockName.io('drive:x')], ['aidraft:edit:drive:x', 'aidraft:io:drive:x']);
  const x = new ProjectLocks(hub.client('px'), bus.client('px'));
  const y = new ProjectLocks(hub.client('py'), bus.client('py'));
  const first = await x.acquire('k');
  const again = await x.acquire('k');
  eq('PL3: taken once, taken again by the same window', [first, again, await y.acquire('k')], [true, true, false]);
  eq('PL4: heldElsewhere – own / other / nobody', [await x.heldElsewhere('k'), await y.heldElsewhere('k'), await y.heldElsewhere('k2')], [false, true, false]);
  x.release('k');
  x.release('k');
  await wait(0);
  eq('PL5: released (twice is harmless) – nobody holds it', [hub.holder(lockName.edit('k')), await y.heldElsewhere('k')], [undefined, false]);
  await x.withIo('k', async () => {
    throw new Error('x');
  }).catch(() => undefined);
  eq('PL6: an error under the io lock releases it', await Promise.race([x.withIo('k', async () => 'ran'), wait(200).then(() => 'blocked')]), 'ran');
  const none = new ProjectLocks(null, null);
  eq('PL7: no Web Locks -> not supported, everything allowed', [none.supported, await none.acquire('k'), await none.heldElsewhere('k')], [false, true, false]);
}

// ==================================================================== DL: two windows, one Drive project
const A = win('A');
const B = win('B');
onDrive('dA', proj('Začátek.'));
{
  await openIn(A, 'dA');
  const before = await rows('dA');
  const shownB = await openIn(B, 'dA');
  eq('DL1: the first window edits, the second is read-only', [A.store.lockState, B.store.lockState, B.store.readOnly, hub.holder(lockName.edit('drive:dA'))], ['own', 'elsewhere', true, 'A']);
  eq('DL1: opening read-only writes nothing on the device (copy, base, outbox) and sends nothing', [JSON.stringify(await rows('dA')) === JSON.stringify(before), uploads('dA').length, has(shownB, 'Začátek.')], [true, 0, true]);
}
// Z3: B opening while Drive has a newer version never moves the base – A's delivery still merges it
{
  const remote = proj('Začátek.', 'Z jiného zařízení.');
  drive.get('dA')!.content = JSON.stringify(remote);
  drive.get('dA')!.version = 2;
  await openIn(B, 'dA');
  eq('DL2: read-only opening keeps the base (version 1)', (await rows('dA')).baseVersion, '1');
  typeIn(A, 'Okno A.');
  await A.store.save();
  eq('DL2: A delivers – the merge keeps the other device’s change and A’s', [await deliver(A, 'dA'), has(drive.get('dA')!.content, 'Z jiného zařízení.'), has(drive.get('dA')!.content, 'Okno A.'), A.merges > 0], [null, true, true, true]);
}
// Z1 / Z2: B never delivers or replaces A's snapshot
{
  typeIn(A, 'A druhá.');
  await A.store.save();
  drive.get('dA')!.content = JSON.stringify({ ...JSON.parse(drive.get('dA')!.content), meta: { ...JSON.parse(drive.get('dA')!.content).meta, title: 'Změna na Disku' } });
  drive.get('dA')!.version++;
  const before = await rows('dA');
  const nB = uploads('dA').length;
  const err = await deliver(B, 'dA');
  eq('DL3: the read-only window delivers nothing – the snapshot stays, Drive untouched', [err instanceof NotReady, uploads('dA').length - nB, B.merges, JSON.stringify(await rows('dA')) === JSON.stringify(before)], [true, 0, 0, true]);
  typeIn(B, 'B by psalo.');
  const saved = await B.store.save();
  eq('DL4: the read-only window saves nothing (no coalesce over A’s snapshot, copy unchanged)', [saved, B.store.pending, JSON.stringify(await rows('dA')) === JSON.stringify(before)], [false, false, true]);
  const renamed = await B.store.rename('Jinak').then(() => 'renamed', (e: Error) => e.message);
  eq('DL5: rename refused in the read-only window', [renamed.includes('jiném okně'), B.store.name], [true, 'Projekt']);
  eq('DL6: a change in the read-only window plans no save', B.store.statusText(), 'Jen pro čtení');
  const err2 = await deliver(A, 'dA');
  await wait(20); // A saves what it shows after the merge (K0) – queued for the next delivery
  const left = await queued('dA');
  eq('DL3: A (the holder) delivers it, merged with Drive; A’s merged state queued again', [err2, has(drive.get('dA')!.content, 'A druhá.'), JSON.parse(drive.get('dA')!.content).meta.title, left.length, has(left[0]?.payload as string, 'A druhá.')], [null, true, 'Změna na Disku', 1, true]);
  await deliver(A, 'dA');
}
// Z-C: a newer device copy never queued (another window's save in flight) – the read-only window doesn't queue it
{
  const holder = new ProjectLocks(hub.client('H7'), bus.client('H7'));
  await holder.acquire('drive:d7');
  onDrive('d7', proj('Na Disku.'));
  await putDoc({ key: 'base:drive:d7', content: JSON.stringify(proj('Na Disku.')), version: '1' });
  await wait(15);
  await putDoc({ key: 'cache:drive:d7', content: JSON.stringify(proj('Na Disku.', 'Novější kopie.')) });
  const C = win('C7');
  const before = await rows('d7');
  driveOffline = true;
  const off = await openIn(C, 'd7');
  driveOffline = false;
  const on = await openIn(C, 'd7');
  eq('DL7/8: read-only offline / online – shows the newest copy, queues nothing, writes nothing', [has(off, 'Novější kopie.'), has(on, 'Novější kopie.'), C.store.lockState, JSON.stringify(await rows('d7')) === JSON.stringify(before)], [true, true, 'elsewhere', true]);
  // No base and a copy that differs from Drive: still nothing queued or written in the read-only window
  onDrive('d9', proj('Disk.'));
  await holder.acquire('drive:d9');
  await putDoc({ key: 'cache:drive:d9', content: JSON.stringify(proj('Jiná kopie.')) });
  const b9 = await rows('d9');
  await openIn(C, 'd9');
  eq('DL9: read-only without a base – nothing queued, the base not written', JSON.stringify(await rows('d9')) === JSON.stringify(b9), true);
}

// ==================================================================== TO: taking over
{
  typeIn(A, 'E1 uloženo.');
  await A.store.save();
  typeIn(A, 'E2 rozepsáno.'); // the autosave timer is running
  const r = await B.store.takeOver();
  await wait(80); // A's watch settles: B took the lock – never offered „Pokračovat“
  eq('TO1: taken over – A read-only (handed over), B holds the lock', [r.ok, A.store.lockState, A.store.lockNote, B.store.lockState, hub.holder(lockName.edit('drive:dA'))], [true, 'elsewhere', 'handed', 'own', 'B']);
  const q = await queued('dA');
  eq('TO1: A saved what was typed before releasing (one snapshot with E1 and E2)', [q.length, has(q[0]?.payload as string, 'E1 uloženo.'), has(q[0]?.payload as string, 'E2 rozepsáno.')], [1, true, true]);
  const shown = await openIn(B, 'dA');
  eq('TO1: B loads what A saved', [has(shown, 'E1 uloženo.'), has(shown, 'E2 rozepsáno.')], [true, true]);
  const before = await rows('dA');
  typeIn(A, 'A po převzetí.');
  await A.store.save();
  eq('TO1: A writes nothing after handing over', JSON.stringify(await rows('dA')) === JSON.stringify(before), true);
  typeIn(B, 'E3 z B.');
  await B.store.save();
  const nA = uploads('dA', 'A').length;
  eq('TO1: B delivers E1–E3, A uploads nothing more', [await deliver(B, 'dA'), ['E1 uloženo.', 'E2 rozepsáno.', 'E3 z B.'].every((t) => has(drive.get('dA')!.content, t)), uploads('dA', 'A').length - nA, has(drive.get('dA')!.content, 'A po převzetí.')], [null, true, 0, false]);
}
{
  // A takes it back; B refuses while its last change can't be stored
  typeIn(B, 'B nejde uložit.');
  const add = db.sync_queue.add;
  (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('plné úložiště'));
  const r = await A.store.takeOver();
  (db.sync_queue as unknown as { add: unknown }).add = add;
  eq('TO3: the holder can’t save -> refused, it keeps editing (its change pending)', [r.ok, B.store.lockState, B.store.pending, A.store.lockState, has(JSON.stringify(B.shown), 'B nejde uložit.')], [false, 'own', true, 'elsewhere', true]);
  await B.store.save();
  B.veto = 'V druhém okně je rozepsaná položka Bible.';
  const changes = B.lockChanges;
  const r2 = await A.store.takeOver();
  eq('TO4: the holder refuses (Bible entry) – never read-only even for a moment', [r2.ok, !r2.ok && r2.why, B.store.lockState, B.lockChanges - changes], [false, 'V druhém okně je rozepsaná položka Bible.', 'own', 0]);
  B.veto = null;
}
{
  bus.mute('B');
  const r = await A.store.takeOver();
  eq('TO5: the holder doesn’t answer -> not taken (never forced)', [r.ok, !r.ok && r.why, hub.holder(lockName.edit('drive:dA')), B.store.lockState], [false, NO_ANSWER, 'B', 'own']);
}

// ==================================================================== OR: a leftover of a window that is gone
{
  typeIn(B, 'Poslední slovo B.');
  await B.store.save();
  const before = await rows('dA');
  hub.crash('B');
  bus.crash('B');
  await wait(80);
  eq('TO6: the holder is gone – A is offered to continue, still read-only, nothing written', [A.store.lockState, A.store.readOnly, JSON.stringify(await rows('dA')) === JSON.stringify(before)], ['free', true, true]);
  // OR1: a window with another project delivers the leftover without showing it
  const W = win('W');
  onDrive('dW', proj('Projekt W.'));
  await openIn(W, 'dW');
  const shownW = JSON.stringify(W.shown);
  eq('OR1: the leftover delivered by a window with another project (not shown there)', [await deliver(W, 'dA'), has(drive.get('dA')!.content, 'Poslední slovo B.'), uploads('dA', 'W').length, W.merges, JSON.stringify(W.shown) === shownW, (await queued('dA')).length], [null, true, 1, 0, true, 0]);
  const r = await A.store.takeOver();
  const shown = await openIn(A, 'dA');
  eq('TO6: „Pokračovat v úpravách“ – A edits again with B’s last snapshot', [r.ok, A.store.lockState, has(shown, 'Poslední slovo B.')], [true, 'own', true]);
}
{
  // OR2: a merge of a leftover is never applied in a read-only window of the same project
  onDrive('dO2', proj('Start O2.'));
  const P = win('P');
  const R = win('R');
  await openIn(P, 'dO2');
  await openIn(R, 'dO2');
  typeIn(P, 'P napsal.');
  await P.store.save();
  hub.crash('P');
  bus.crash('P');
  drive.get('dO2')!.content = JSON.stringify(proj('Start O2.', 'Vzdálená změna.'));
  drive.get('dO2')!.version = 2;
  await wait(80);
  eq('OR2: the read-only window delivers the leftover, merged, without showing it or saving', [await deliver(R, 'dO2'), has(drive.get('dO2')!.content, 'P napsal.'), has(drive.get('dO2')!.content, 'Vzdálená změna.'), R.merges, R.store.pending], [null, true, true, 0, false]);
}
{
  // OR3b: two items queued – the newest is delivered, both removed
  onDrive('dO3', proj('O3.'));
  await putDoc({ key: 'base:drive:dO3', content: JSON.stringify(proj('O3.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO3', payload: JSON.stringify(proj('O3.', 'starší')), timestamp: 1, attempts: 0 });
  const first = await queued('dO3');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO3', payload: JSON.stringify(proj('O3.', 'novější')), timestamp: 2, attempts: 0 });
  const X = win('X');
  await X.store.deliverQueued(first); // handed over only the older one
  eq('OR3b: the newest queued snapshot delivered, nothing left', [has(drive.get('dO3')!.content, 'novější'), uploads('dO3').length, (await queued('dO3')).length], [true, 1, 0]);
}
{
  // OR4: a leftover being delivered while another window opens the project – the opening waits
  onDrive('dO4', proj('O4.'));
  await putDoc({ key: 'base:drive:dO4', content: JSON.stringify(proj('O4.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO4', payload: JSON.stringify(proj('O4.', 'zbytek')), timestamp: 3, attempts: 0 });
  const Y = win('Y');
  const Z = win('Z');
  let open!: () => void;
  uploadGate = new Promise<void>((r) => (open = r));
  const delivering = deliver(Y, 'dO4');
  await wait(10);
  const opening = openIn(Z, 'dO4');
  await wait(10);
  open();
  uploadGate = null;
  const [err, shown] = await Promise.all([delivering, opening]);
  eq('OR4: the opening waited – it shows the delivered content, one upload, nothing queued', [err, has(shown, 'zbytek'), uploads('dO4').length, (await queued('dO4')).length, Z.store.lockState], [null, true, 1, 0, 'own']);
}

// ==================================================================== F8: overtaken / failed openings
{
  const E = win('E');
  onDrive('dF', proj('F.'));
  const err = await E.store.openDrive('dF', '', () => false).catch((e) => e);
  eq('F8a: an overtaken opening releases the lock', [err instanceof StaleOpen, hub.holder(lockName.edit('drive:dF'))], [true, undefined]);
  await openIn(E, 'dF');
  await openIn(E, 'dF');
  eq('F8b: the same project opened again in the same window – still editable', [E.store.lockState, hub.holder(lockName.edit('drive:dF'))], ['own', 'E']);
  const err2 = await E.store.openDrive('dF', '', () => false).catch((e) => e);
  eq('F8c: an overtaken re-opening keeps the lock of the open project', [err2 instanceof StaleOpen, hub.holder(lockName.edit('drive:dF')), E.store.lockState], [true, 'E', 'own']);
  onDrive('dG', proj('G.'));
  const snap = E.store.snapshot();
  await E.store.openDrive('dG');
  eq('F8f: another project bound – the previous one’s lock released', [hub.holder(lockName.edit('drive:dF')), hub.holder(lockName.edit('drive:dG'))], [undefined, 'E']);
  E.store.restoreAfterFailedOpen(snap, false);
  await wait(400);
  eq('F8d: loading it failed – back to the previous project, its lock taken again, the new one released', [E.store.lockState, hub.holder(lockName.edit('drive:dF')), hub.holder(lockName.edit('drive:dG'))], ['own', 'E', undefined]);
}

// ==================================================================== NL: no Web Locks (as before)
{
  onDrive('dN', proj('N.'));
  const mk = () =>
    new ProjectStore({ project: () => newProject(), changed() {}, setRev() {}, applyMerged() {} }, io('N'), { locks: new ProjectLocks(null, null), queue: new SyncQueue() });
  const n1 = mk();
  const n2 = mk();
  await n1.openDrive('dN');
  await n2.openDrive('dN');
  eq('NL1: without Web Locks both windows edit (today’s behaviour)', [n1.lockState, n2.lockState, n1.readOnly, n2.readOnly], ['none', 'none', false, false]);
}

eq('no network request was made', network, 0);
eq('no dialog was shown', dialogs, []);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
