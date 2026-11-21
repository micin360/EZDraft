// Reading collaborators' changes in the cloud controller: a SyncReadError is caught, the last valid
// state is kept, the session keeps running and the next change is read successfully again.
import './offline-setup';
import * as Y from 'yjs';
import { CollabSession } from '../src/cloud/session';
import { REMOTE_ORIGIN, SyncEngine, SyncReadError } from '../src/cloud/engine';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { newProject, normalizeProject, Block, Project } from '../src/types';

// controller.ts reads the Vite environment (cloud config) when it is loaded; the tests run without Vite.
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { readRemoteChanges, REMOTE_READ_FAILED } = await import('../src/cloud/controller');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

class QuietTransport implements Transport {
  async start(h: TransportHandlers) {
    h.status('online');
  }
  send() {}
  presence() {}
  async stop() {}
}

const p = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.')]);
p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'první', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });

const session = new CollabSession(new QuietTransport(), 'editor', { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, { remote() {}, peers() {}, status() {} });
await session.start(p);

// A colleague's replica of the same document.
const colleague = new SyncEngine();
Y.applyUpdate(colleague.doc, Y.encodeStateAsUpdate(session.engine.doc));
colleague.read(p);
const fromColleague = (change: () => void) => {
  const before = Y.encodeStateVector(session.engine.doc);
  change();
  Y.applyUpdate(session.engine.doc, Y.encodeStateAsUpdate(colleague.doc, before), REMOTE_ORIGIN);
};

// 1. A normal read
const r1 = readRemoteChanges(session, p);
eq('valid changes are read', r1.ok && r1.project.notes.map((n) => n.text), ['první']);
const lastGood = (r1 as { ok: true; project: Project }).project;

// 2. The shared data can't be read: the error is caught and returned, nothing thrown
fromColleague(() => {
  // the colleague adds a note and removes all script elements (so the read falls back to the base)
  colleague.doc.getMap<string>('notes').set('n2', JSON.stringify({ blockId: 's1', text: 'od kolegy' }));
  colleague.blocks.delete(0, colleague.blocks.length);
});
let thrown: unknown = null;
let r2: ReturnType<typeof readRemoteChanges> | null = null;
try {
  // a base without blocks makes the validation itself fail – an unexpected error inside read()
  r2 = readRemoteChanges(session, { ...p, blocks: undefined as unknown as Block[] });
} catch (e) {
  thrown = e;
}
eq('SyncReadError caught (not thrown)', [thrown, r2?.ok], [null, false]);
eq('the error is reported, not swallowed', !!r2 && !r2.ok && r2.error instanceof SyncReadError && /nepodařilo načíst/.test(r2.error.message), true);
eq('user-facing status text explains it', [/kolegů/.test(REMOTE_READ_FAILED), /poslední platnou verzí/.test(REMOTE_READ_FAILED)], [true, true]);

// 3. The last valid synchronised state is kept: pushing the last good project changes nothing
//    (a corrupted shadow would now delete the colleague's new note or write stale data back)
{
  const notesBefore = JSON.stringify([...session.engine.doc.getMap('notes').entries()].sort());
  let updates = 0;
  const count = () => updates++;
  session.engine.doc.on('update', count);
  session.pushData(lastGood);
  session.engine.doc.off('update', count);
  eq('after the failed read nothing is written back', updates, 0);
  eq("colleague's note still in the shared document", JSON.stringify([...session.engine.doc.getMap('notes').entries()].sort()), notesBefore);
}

// 4. The session keeps running: the next read succeeds and includes everything
fromColleague(() => colleague.doc.getMap<string>('notes').set('n3', JSON.stringify({ blockId: 's1', text: 'další změna' })));
const r3 = readRemoteChanges(session, p);
eq('next read succeeds', r3.ok, true);
eq('...and contains all changes made meanwhile', r3.ok && r3.project.notes.map((n) => [n.id, n.text]), [
  ['n1', 'první'],
  ['n2', 'od kolegy'],
  ['n3', 'další změna'],
]);
eq('session still connected', session.isConnected, true);

// 5. Any other (unexpected) error is not swallowed
{
  let rethrown: unknown = null;
  try {
    readRemoteChanges(
      {
        read() {
          throw new TypeError('neočekávaná chyba');
        },
      },
      p,
    );
  } catch (e) {
    rethrown = e;
  }
  eq('non-sync errors are rethrown', [rethrown instanceof TypeError, rethrown instanceof Error && rethrown.message], [true, 'neočekávaná chyba']);
}

await session.stop();

// ==================================================================== the real CloudController
// A minimal stand-in for the page (only what the controller touches) – test-only, no production API.
type FakeEl = Record<string, unknown>;
function fakeEl(): FakeEl {
  const t: FakeEl = { dataset: {}, style: {}, hidden: false, textContent: '', title: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
  return new Proxy(t, {
    get: (o, k) => (k in o ? o[k as string] : typeof k === 'symbol' || k === 'then' ? undefined : () => fakeEl()),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
}
const els = new Map<string, FakeEl>();
const elById = (id: string) => {
  if (!els.has(id)) els.set(id, fakeEl());
  return els.get(id)!;
};
(globalThis as unknown as { document: unknown }).document = {
  getElementById: elById,
  createElement: () => fakeEl(),
  createTextNode: (t: string) => ({ textContent: t }),
  body: fakeEl(),
};
// Errors thrown on purpose inside the session's timer end up here (they must not be swallowed).
const uncaught: unknown[] = [];
process.on('uncaughtException', (e) => uncaught.push(e));

const { CloudController, REMOTE_APPLY_FAILED } = await import('../src/cloud/controller');
type Ctrl = InstanceType<typeof CloudController>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
// Every shared map of the document (not a fixed list – a new collection must not be invisible here).
const dump = (doc: Y.Doc) => {
  const out: Record<string, unknown> = {};
  for (const name of [...doc.share.keys()].sort()) {
    if (name === 'blocks') continue;
    for (const [k, v] of doc.getMap(name).entries()) out[`${name}/${k}`] = v;
  }
  out['#blocks'] = doc.getArray('blocks').toJSON();
  return JSON.stringify(Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
};

// The app around the controller: the open project, the editor's blocks, whether showing changes fails.
let local: Project = newProject();
let editorBlocks: Block[] = [];
let failApply = false;
let breakBase = false;
let failLoad = false;
let readOnly = false;
const conflictCopies: Project[] = [];
let duringConflictCopy: (() => Promise<void>) | null = null;
const host = {
  editor: { getBlocks: () => editorBlocks.map((b) => ({ ...b })), selectionInfo: () => null },
  paperWrap: fakeEl(),
  // breakBase: the local Beat Board view can't be read – only read() uses it (pushData never does),
  // so the read fails in validation (SyncReadError) while sending still works normally.
  project: () =>
    breakBase
      ? ({
          ...local,
          beatBoard: {
            ...local.beatBoard,
            get view(): never {
              throw new Error('poškozený lokální stav');
            },
          },
        } as Project)
      : local,
  loadShared: (pp: Project) => {
    if (failLoad) throw new Error('načtení selhalo');
    local = pp;
    editorBlocks = pp.blocks;
  },
  applyRemote: (pp: Project) => {
    if (failApply) throw new Error('vykreslení selhalo');
    local = pp;
    editorBlocks = pp.blocks;
  },
  setReadOnly: (ro: boolean) => {
    readOnly = ro;
  },
  stateChanged() {},
  setShare() {},
  openHub() {},
  async saveConflictCopy(pp: Project) {
    conflictCopies.push(clone(pp));
    await duringConflictCopy?.();
  },
};
const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
const priv = ctrl as unknown as {
  session: CollabSession | null;
  info: unknown;
  status: string;
  statusMsg: string;
  statusDetail: string;
  loaded: boolean;
  events(): { status(st: 'online' | 'offline' | 'error', m?: string): void };
  renderStatus(): void;
};
const statusEl = () => elById('cloud-status') as { textContent: string; title: string; hidden: boolean };

/**
 * Opens a live session of `proj` in the controller (as a local collaboration room) + a colleague's replica.
 * `loaded`: the open document already shows the session (what openCloud sets after a successful load).
 */
async function open(role: 'editor' | 'viewer', proj: Project, loaded = true) {
  await ctrl.leave();
  local = clone(proj);
  editorBlocks = clone(proj.blocks);
  const s = new CollabSession(new QuietTransport(), role, { uid: 'u1', name: 'Eva', photo: null, color: '#000' }, priv.events() as never);
  priv.session = s;
  await s.start(clone(proj));
  priv.loaded = loaded;
  priv.info = { pid: null, title: 'Test', role, link: 'edit', local: true, ownerName: '' };
  priv.renderStatus();
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(s.engine.doc));
  let colProject = col.read(clone(proj));
  /** The colleague changes their copy; the update arrives in our session like from the network. */
  const colleagueEdits = async (edit: (cp: Project) => void) => {
    edit(colProject);
    const before = Y.encodeStateVector(s.engine.doc);
    col.pushBlocks(colProject.blocks);
    col.pushData(colProject);
    Y.applyUpdate(s.engine.doc, Y.encodeStateAsUpdate(col.doc, before), REMOTE_ORIGIN);
    colProject = col.read(colProject);
    await wait(80); // the session reads remote changes on a short timer
  };
  let localWrites = 0;
  s.engine.doc.on('update', (_u: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE_ORIGIN) localWrites++;
  });
  return { s, colleagueEdits, localWrites: () => localWrites };
}
const project = () => {
  const pr = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.')]);
  pr.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'první', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  return pr;
};

// 6. Editor: normal changes, read error -> recovery (status "online" only after the changes are shown)
{
  const o = await open('editor', project());
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 1'));
  eq('controller: colleague change shown, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent)], ['od kolegy 1', true]);

  breakBase = true; // the next read fails inside the validation (SyncReadError)
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 2'));
  eq('controller: read error shown, nothing applied', [statusEl().textContent.includes(REMOTE_READ_FAILED), statusEl().title.includes('nepodařilo načíst'), local.notes[0].text], [true, true, 'od kolegy 1']);
  priv.events().status('offline');
  priv.events().status('online');
  eq('controller: read error shown again after reconnect', statusEl().textContent.includes(REMOTE_READ_FAILED), true);

  breakBase = false;
  failApply = true; // 1a: the next read succeeds, but showing it fails -> must not report "synchronised"
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'od kolegy 3'));
  eq('controller: failed showing never reports "synchronised"', [/synchronizováno/.test(statusEl().textContent), statusEl().textContent.includes(REMOTE_APPLY_FAILED)], [false, true]);
  eq('controller: the showing error is thrown on (not swallowed)', uncaught.some((e) => e instanceof Error && e.message === 'vykreslení selhalo'), true);
  failApply = false;
  await ctrl.leave();
}

// 7. Editor: after showing failed, no path sends the old local state into the shared document
{
  uncaught.length = 0;
  const o = await open('editor', project());
  failApply = true;
  // The colleague changes the script text and a note; showing it fails -> our open document stays old.
  await o.colleagueEdits((cp) => {
    cp.blocks[1].text = 'Petr sedí a čeká na Janu.';
    cp.notes[0].text = 'změna kolegy';
  });
  failApply = false;
  eq('safe mode: read-only, status explains it, error thrown on', [readOnly, statusEl().textContent.includes(REMOTE_APPLY_FAILED), uncaught.length > 0], [true, true, true]);
  eq('safe mode: our open document still has the old state', [editorBlocks[1].text, local.notes[0].text], ['Petr sedí.', 'první']);
  // A later colleague change arrives too (it must not be "answered" with our old state).
  await o.colleagueEdits((cp) => cp.notes.push({ ...cp.notes[0], id: 'n2', text: 'další od kolegy' }));
  const before = dump(o.s.engine.doc);
  const writesBefore = o.localWrites();
  ctrl.localEdit();
  ctrl.changed();
  await wait(250); // the changed() timer would fire after 150 ms
  priv.events().status('offline');
  priv.events().status('online'); // reconnect
  eq('safe mode survives a reconnect', [statusEl().textContent.includes(REMOTE_APPLY_FAILED), readOnly], [true, true]);
  ctrl.localEdit();
  eq('safe mode: no write by localEdit / changed / remote / reconnect', [o.localWrites() - writesBefore, dump(o.s.engine.doc) === before], [0, true]);
  const doc = o.s.engine.doc;
  eq("the colleague's changes are intact in the shared document", [
    JSON.parse(String(doc.getMap('notes').get('n1'))).text,
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
  ], ['změna kolegy', 'Petr sedí a čeká na Janu.']);
  const writesBeforeLeave = o.localWrites();
  await ctrl.leave();
  eq('safe mode: leave() sends nothing either', o.localWrites() - writesBeforeLeave, 0);
  eq('leave() clears the flags and the status', [priv.status, priv.statusMsg, priv.statusDetail, readOnly, statusEl().hidden, (ctrl as unknown as { remoteApplyFailed: boolean }).remoteApplyFailed, (ctrl as unknown as { remoteReadError: unknown }).remoteReadError], [
    'online',
    '',
    '',
    false,
    true,
    false,
    null,
  ]);
}

// 8. After leaving, a new project opens and works normally (changes shown, local edits sent)
{
  const pr = project();
  pr.blocks[1] = B('a1', 'action', 'Nový projekt.');
  const o = await open('editor', pr);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'nový projekt – kolega'));
  eq('new session: colleague change shown, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent), readOnly], ['nový projekt – kolega', true, false]);
  const w = o.localWrites();
  editorBlocks = editorBlocks.map((b) => (b.id === 'a1' ? { ...b, text: 'Nový projekt, upraveno.' } : b));
  ctrl.localEdit();
  eq('new session: local edits are sent again', [o.localWrites() > w, (o.s.engine.doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString()], [true, 'Nový projekt, upraveno.']);
  await ctrl.leave();
}

// 9. Viewer: changes shown, read error shown, failed showing -> read-only stays, nothing written
{
  uncaught.length = 0;
  const o = await open('viewer', project());
  readOnly = true; // the app opens a viewer read-only
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře'));
  eq('viewer: colleague change shown', [local.notes[0].text, /jen pro čtení · synchronizováno/.test(statusEl().textContent)], ['pro čtenáře', true]);
  breakBase = true;
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 2'));
  breakBase = false;
  eq('viewer: read error shown', statusEl().textContent.includes(REMOTE_READ_FAILED), true);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 3'));
  eq('viewer: next read succeeds, status synchronised', [local.notes[0].text, /synchronizováno/.test(statusEl().textContent)], ['pro čtenáře 3', true]);
  failApply = true;
  const w = o.localWrites();
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'pro čtenáře 4'));
  failApply = false;
  ctrl.localEdit();
  ctrl.changed();
  await wait(200);
  eq('viewer: failed showing -> read-only, error shown and thrown, nothing written', [readOnly, statusEl().textContent.includes(REMOTE_APPLY_FAILED), uncaught.length > 0, o.localWrites() - w], [true, true, true, 0]);
  await ctrl.leave();
}

// F. A session whose content isn't shown yet: incoming changes are read and shown, nothing is sent
{
  const o = await open('editor', project(), false);
  const w = o.localWrites();
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'během otevírání'));
  eq('F: before loading, a colleague change is still read and shown', local.notes[0].text, 'během otevírání');
  const before = dump(o.s.engine.doc);
  // The open document holds something else (as if another project were still open).
  editorBlocks = [B('zz', 'action', 'Cizí obsah.')];
  local = { ...local, notes: [] };
  ctrl.localEdit();
  ctrl.changed();
  await wait(250);
  await o.colleagueEdits((cp) => (cp.notes[0].text = 'během otevírání 2'));
  const afterEdits = dump(o.s.engine.doc);
  const w2 = o.localWrites();
  await ctrl.leave();
  eq('F: before loading, localEdit / changed / remote send nothing', [w2 - w, afterEdits.includes('Cizí obsah'), afterEdits.includes('během otevírání 2')], [0, false, true]);
  eq('F: …and leave() sends nothing either', [o.localWrites() - w2, before.includes('během otevírání')], [0, true]);
}

// K. Beat Board canvas in a live session: colleague's moves shown, safe mode writes no positions
const canvasProject = () => {
  const pr = project();
  for (let i = 0; i < 60; i++) pr.beatBoard.beats.push({ id: `k${i}`, title: `K${i}`, text: '', color: '', laneId: 'lane1', start: i, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k0: { x: 1, y: 1 } }, type: { k0: 'turn' } };
  return pr;
};
{
  const o = await open('editor', canvasProject());
  await o.colleagueEdits((cp) => {
    cp.beatBoard.canvas.pos!.k1 = { x: 200, y: 50 };
    cp.beatBoard.canvas.type!.k1 = 'note';
  });
  eq('K: colleague moves / types a card -> shown locally, status synchronised', [local.beatBoard.canvas.pos!.k1, local.beatBoard.canvas.type!.k1, /synchronizováno/.test(statusEl().textContent)], [{ x: 200, y: 50 }, 'note', true]);
  const w = o.localWrites();
  for (let i = 10; i < 60; i++) local.beatBoard.canvas.pos![`k${i}`] = { x: i, y: i };
  ctrl.changed();
  await wait(250);
  eq('K: moving 50 cards locally = 1 write with all 50 positions', [o.localWrites() - w, o.s.engine.doc.getMap('bpos').size], [1, 52]);
  failApply = true;
  uncaught.length = 0;
  await o.colleagueEdits((cp) => (cp.beatBoard.canvas.pos!.k2 = { x: 9, y: 9 }));
  failApply = false;
  const before = dump(o.s.engine.doc);
  const w2 = o.localWrites();
  local.beatBoard.canvas.pos!.k3 = { x: 333, y: 333 };
  ctrl.changed();
  await wait(250);
  eq('K: safe mode – a local move writes nothing, the colleague’s move stays', [o.localWrites() - w2, dump(o.s.engine.doc) === before, JSON.parse(String(o.s.engine.doc.getMap('bpos').get('k2')))], [0, true, { x: 9, y: 9 }]);
  await ctrl.leave();
}

// ==================================================================== opening a shared project (openCloud)
const { db, getDoc, putDoc } = await import('../src/local/db');
const { connectivity } = await import('../src/local/connectivity');
const { FirestoreTransport } = await import('../src/cloud/firestore');
const alerts: string[] = [];
(globalThis as unknown as { alert: (m: unknown) => void }).alert = (m) => alerts.push(String(m));
(ctrl as unknown as { user: unknown }).user = { uid: 'u1', name: 'Eva', email: '', photo: null };

// The server, test-only: the transport delivers `server[pid]` when it connects and records what it sends.
const server = new Map<string, Uint8Array>();
const sent = new Map<string, number>();
const FT = FirestoreTransport.prototype as unknown as Record<string, unknown>;
FT.start = async function (this: { pid: string }, h: TransportHandlers) {
  const st = server.get(this.pid);
  if (st) h.update(st);
  h.status('online');
};
FT.presence = () => {};
FT.stop = async () => {};
FT.sendBatch = async function (this: { pid: string }, items: unknown[]) {
  sent.set(this.pid, (sent.get(this.pid) ?? 0) + items.length);
};

const sharedProject = () => {
  const pr = newProject([B('x1', 'scene', 'EXT. NÁDRAŽÍ - NOC'), B('x2', 'action', 'Jana čeká na vlak.')]);
  pr.meta.title = 'Sdílený film';
  pr.notes.push({ id: 'k1', blockId: 'x2', start: 0, end: 4, quote: 'Jana', tag: 'tfix', text: 'poznámka kolegy', author: 'Jan', created: '', draft: '', resolved: false, replies: [] });
  return pr;
};
/** Another project of the user's – what is open in the app when a shared project is being opened. */
const showOtherProject = () => {
  local = newProject([B('m1', 'scene', 'INT. BYT - DEN'), B('m2', 'action', 'Úplně jiný projekt.')]);
  local.meta.title = 'Můj jiný projekt';
  local.notes.push({ id: 'm', blockId: 'm2', start: 0, end: 5, quote: 'Úplně', tag: 'tfix', text: 'moje poznámka', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  editorBlocks = clone(local.blocks);
};
const seeded = (pr: Project) => {
  const e = new SyncEngine();
  e.seed(pr);
  return e;
};
async function cacheShare(pid: string, role: 'owner' | 'editor' | 'viewer') {
  const info = { id: pid, title: 'Sdílený film', owner: role === 'owner' ? 'u1' : 'u2', ownerName: 'Jan', link: 'edit', updatedAt: 0 };
  await putDoc({ key: `share:${pid}`, info: { info, role } });
}
/** The shared document as stored on this device (y:<pid>) – its real content. */
async function stored(pid: string) {
  const row = await getDoc(`y:${pid}`);
  if (!row?.state) return null;
  const d = new Y.Doc();
  Y.applyUpdate(d, row.state as Uint8Array);
  const out = dump(d);
  d.destroy();
  return out;
}
/** Updates waiting in the outbox (sync_queue) for the shared project. */
const outbox = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs').length;
const leftSafely = () => [priv.session === null, priv.loaded, priv.status, priv.statusMsg, readOnly];
const LEFT = [true, false, 'online', '', false];
/** Counts every attempt to write into a session (even ones the session would ignore). */
let pushCalls = 0;
const { pushBlocks: origPushBlocks, pushData: origPushData } = CollabSession.prototype;
CollabSession.prototype.pushBlocks = function (this: CollabSession, b: Block[]) {
  pushCalls++;
  return origPushBlocks.call(this, b);
};
CollabSession.prototype.pushData = function (this: CollabSession, pr: Project) {
  pushCalls++;
  return origPushData.call(this, pr);
};

connectivity.report(false); // A–D: offline, opened from the local copy

// A. Editor: showing the shared project fails -> nothing of the other project gets into it
{
  const pid = 'pA';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  const before = await stored(pid);
  failLoad = true;
  alerts.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  const after = await stored(pid);
  eq('A: load fails – the stored shared document is unchanged', [after === before, before === dump(S.doc), after?.includes('Úplně jiný projekt'), after?.includes('moje poznámka')], [true, true, false, false]);
  eq('A: no write attempted, nothing queued in sync_queue', [pushCalls, await outbox(pid)], [0, 0]);
  eq('A: session left safely, the load error shown', [...leftSafely(), alerts.some((a) => a.includes('nepodařilo otevřít') && a.includes('načtení selhalo'))], [...LEFT, true]);
  eq('A: the other project stays open untouched', [local.meta.title, editorBlocks.map((b) => b.text)], ['Můj jiný projekt', ['INT. BYT - DEN', 'Úplně jiný projekt.']]);
}

// E. After the failure the same project opens normally and local edits are sent again
{
  const pid = 'pA';
  showOtherProject();
  await ctrl.openCloud(pid);
  eq('E: reopened – the shared project is shown', [priv.session !== null, priv.loaded, local.meta.title, editorBlocks.map((b) => b.text)], [true, true, 'Sdílený film', ['EXT. NÁDRAŽÍ - NOC', 'Jana čeká na vlak.']]);
  const queuedBefore = await outbox(pid);
  editorBlocks = editorBlocks.map((b) => (b.id === 'x2' ? { ...b, text: 'Jana čeká na vlak, který nepřijede.' } : b));
  ctrl.localEdit();
  await wait(100);
  const doc = priv.session!.engine.doc;
  eq('E: the edit is in the shared document and queued in sync_queue', [(doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(), (await outbox(pid)) > queuedBefore], ['Jana čeká na vlak, který nepřijede.', true]);
  await ctrl.leave();
  eq('E: leave() kept it in the stored copy and reset the state', [(await stored(pid))?.includes('který nepřijede'), ...leftSafely()], [true, ...LEFT]);
}

// K2. Canvas offline: opening writes nothing; moving 50 cards = exactly 1 queued update with those positions
{
  const pid = 'pK';
  const pr = sharedProject();
  for (let i = 0; i < 60; i++) pr.beatBoard.beats.push({ id: `k${i}`, title: `K${i}`, text: '', color: '', laneId: 'lane1', start: i, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k0: { x: 1, y: 1 } }, type: {} };
  const S = seeded(pr);
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  await ctrl.openCloud(pid);
  const q0 = await outbox(pid);
  const doc = priv.session!.engine.doc;
  const stateBefore = Y.encodeStateAsUpdate(doc);
  ctrl.changed(); // as after opening the Beat Board / the canvas: nothing changed by the user
  await wait(250);
  eq('K2: opening the shared project and the canvas queues nothing', [await outbox(pid), local.beatBoard.canvas.pos], [q0, { k0: { x: 1, y: 1 } }]);
  for (let i = 10; i < 60; i++) local.beatBoard.canvas.pos![`k${i}`] = { x: i * 2, y: -i };
  ctrl.changed();
  await wait(250);
  const items = (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs');
  const copy = new Y.Doc();
  Y.applyUpdate(copy, stateBefore);
  const d0 = JSON.parse(dump(copy)) as Record<string, unknown>;
  Y.applyUpdate(copy, items[items.length - 1].payload as Uint8Array);
  const d1 = JSON.parse(dump(copy)) as Record<string, unknown>;
  const changedKeys = Object.keys(d1).filter((k) => JSON.stringify(d1[k]) !== JSON.stringify(d0[k]));
  eq('K2: exactly 1 queued update; applied to the previous state it changes exactly the 50 positions', [
    items.length - q0,
    changedKeys.length,
    changedKeys.every((k) => k.startsWith('bpos/')),
    d1['bpos/k42'],
  ], [1, 50, true, '{"x":84,"y":-42}']);
  await ctrl.leave();
}

// K3. Owner replays a newer file saved by an OLD app version (no canvas): positions in the document survive
{
  const pid = 'pK3';
  const pr = sharedProject();
  pr.beatBoard.beats.push({ id: 'k', title: 'K', text: '', color: '', laneId: 'lane1', start: 2, length: 4, comments: [] });
  pr.beatBoard.canvas = { pos: { k: { x: 120, y: -40 } }, type: { k: 'turn' } };
  const S = seeded(pr);
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'owner');
  const f = clone(pr);
  delete (f.beatBoard as { canvas?: unknown }).canvas; // what an old version writes
  f.blocks[1].text = 'Ze souboru staré verze.';
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 };
  local = normalizeProject(f);
  editorBlocks = clone(local.blocks);
  const posBefore = JSON.stringify([...S.doc.getMap<string>('bpos').entries(), ...S.doc.getMap<string>('btype').entries()]);
  await ctrl.openCloud(pid, true);
  await wait(100);
  const doc = priv.session!.engine.doc;
  eq('K3: the old file is replayed (text) but positions / types in the document stay', [
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
    JSON.stringify([...doc.getMap<string>('bpos').entries(), ...doc.getMap<string>('btype').entries()]) === posBefore,
  ], ['Ze souboru staré verze.', true]);
  eq('K3: the shown project has the positions again', [local.beatBoard.canvas.pos, local.beatBoard.canvas.type], [{ k: { x: 120, y: -40 } }, { k: 'turn' }]);
  await ctrl.leave();
}

// B. Editor: reading the shared project fails -> nothing written either
{
  const pid = 'pB';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'editor');
  showOtherProject();
  const before = await stored(pid);
  const origRead = CollabSession.prototype.read;
  CollabSession.prototype.read = function () {
    CollabSession.prototype.read = origRead;
    throw new SyncReadError(new Error('poškozená sdílená data'));
  };
  alerts.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid);
  CollabSession.prototype.read = origRead;
  eq('B: read fails – stored shared document unchanged, nothing queued', [(await stored(pid)) === before, pushCalls, await outbox(pid)], [true, 0, 0]);
  eq('B: session left safely, error shown', [...leftSafely(), alerts.some((a) => a.includes('poškozená sdílená data'))], [...LEFT, true]);
}

// C. Owner: the read fails BEFORE the owner's intentional replay of a newer file -> nothing written
const ownerFile = (pid: string) => {
  const f = sharedProject();
  f.blocks[1].text = 'Verze ze souboru vlastníka.';
  f.notes[0].text = 'poznámka ze souboru';
  f.share = { pid, owner: 'u1' };
  f.rev = { updatedAt: Date.now() + 60_000, version: 2 }; // newer than the local shared copy -> replayed
  return f;
};
for (const failRead of [true, false]) {
  const pid = failRead ? 'pC' : 'pC2';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'owner');
  local = ownerFile(pid);
  editorBlocks = clone(local.blocks);
  const before = await stored(pid);
  breakBase = failRead;
  alerts.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid, true);
  breakBase = false;
  if (failRead) {
    const after = await stored(pid);
    eq('C: owner, read fails before the replay – no write attempted, nothing queued', [pushCalls, await outbox(pid)], [0, 0]);
    eq('C: stored shared document unchanged (the file did not get in)', [after === before, after?.includes('Verze ze souboru')], [true, false]);
    eq('C: session left safely, the read error shown', [...leftSafely(), alerts.some((a) => a.includes('poškozený lokální stav'))], [...LEFT, true]);
  } else {
    // Control: the same setup without the failure really replays the owner's file (read -> push -> show).
    const doc = priv.session!.engine.doc;
    await wait(100);
    eq('C (control): without the failure the owner replay writes the newer file', [
      pushCalls > 0,
      (await outbox(pid)) > 0,
      (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
      JSON.parse(String(doc.getMap('notes').get('k1'))).text,
      editorBlocks[1].text,
      priv.loaded,
    ], [true, true, 'Verze ze souboru vlastníka.', 'poznámka ze souboru', 'Verze ze souboru vlastníka.', true]);
    await ctrl.leave();
  }
}

// D. Viewer: showing fails -> nothing written (a viewer never writes anyway)
{
  const pid = 'pD';
  const S = seeded(sharedProject());
  await putDoc({ key: `y:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
  await cacheShare(pid, 'viewer');
  showOtherProject();
  const before = await stored(pid);
  failLoad = true;
  alerts.length = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  eq('D: the load error was the reason', alerts.some((a) => a.includes('načtení selhalo')), true);
  eq('D: viewer, load fails – stored shared document unchanged, nothing queued', [(await stored(pid)) === before, await outbox(pid)], [true, 0]);
  eq('D: session left safely', leftSafely(), LEFT);
}

connectivity.report(true); // G, H: online, loaded from the server

// G. Owner, online: a colleague's change arrives while the conflict copy is being saved (not loaded yet).
//    It must be shown, kept in the document and never overwritten by a later local write.
{
  const pid = 'pG';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'owner');
  // The owner's file differs and has no common history with the server -> a conflict copy is saved.
  const file = sharedProject();
  file.blocks[1].text = 'Verze ze souboru.';
  file.share = { pid, owner: 'u1' };
  local = clone(file);
  editorBlocks = clone(file.blocks);
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, server.get(pid)!);
  const cp = col.read(sharedProject());
  let shownDuring = '';
  let loadedDuring: boolean | null = null;
  duringConflictCopy = async () => {
    duringConflictCopy = null;
    const s = priv.session!;
    const sv = Y.encodeStateVector(s.engine.doc);
    cp.notes[0].text = 'změna kolegy během otevírání';
    col.pushData(cp);
    Y.applyUpdate(s.engine.doc, Y.encodeStateAsUpdate(col.doc, sv), REMOTE_ORIGIN);
    await wait(80); // the remote event runs now – before the load has finished
    shownDuring = local.notes[0]?.text ?? '';
    loadedDuring = priv.loaded;
  };
  conflictCopies.length = 0;
  pushCalls = 0;
  await ctrl.openCloud(pid, true);
  const doc = priv.session!.engine.doc;
  eq('G: the incoming change was read and shown during opening (not loaded yet)', [loadedDuring, shownDuring], [false, 'změna kolegy během otevírání']);
  eq("G: after opening the editor shows the latest state incl. the colleague's change", [priv.loaded, local.notes[0].text, editorBlocks[1].text], [true, 'změna kolegy během otevírání', 'Jana čeká na vlak.']);
  eq("G: the owner's version is kept as a conflict copy", conflictCopies.map((c) => c.blocks[1].text), ['Verze ze souboru.']);
  eq('G: no local write during opening – the document equals the colleague’s', [pushCalls, dump(doc) === dump(col.doc)], [0, true]);
  ctrl.localEdit();
  ctrl.changed();
  await wait(250);
  eq('G: later local writes do not overwrite the colleague’s change', [dump(doc) === dump(col.doc), JSON.parse(String(doc.getMap('notes').get('k1'))).text], [true, 'změna kolegy během otevírání']);
  editorBlocks = editorBlocks.map((b) => (b.id === 'x2' ? { ...b, text: 'Jana čeká na vlak. Přijíždí.' } : b));
  ctrl.localEdit();
  await wait(300);
  eq('G: a real owner edit is sent, the colleague’s change stays', [
    (doc.getArray('blocks').get(1) as Y.Map<unknown>).get('text')?.toString(),
    JSON.parse(String(doc.getMap('notes').get('k1'))).text,
    (sent.get(pid) ?? 0) + (await outbox(pid)) > 0,
  ], ['Jana čeká na vlak. Přijíždí.', 'změna kolegy během otevírání', true]);
  await ctrl.leave();
}

// H. Editor, online: showing the shared project fails -> nothing sent to the server, nothing queued
{
  const pid = 'pH';
  const S = seeded(sharedProject());
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await cacheShare(pid, 'editor');
  showOtherProject();
  failLoad = true;
  pushCalls = 0;
  alerts.length = 0;
  await ctrl.openCloud(pid);
  failLoad = false;
  await wait(250);
  eq('H: the load error was the reason (after connecting)', alerts.some((a) => a.includes('načtení selhalo')), true);
  eq('H: online, load fails – nothing sent or queued', [pushCalls, sent.get(pid) ?? 0, await outbox(pid)], [0, 0, 0]);
  eq('H: the stored copy has only the server state', (await stored(pid)) === dump(S.doc), true);
  eq('H: session left safely', leftSafely(), LEFT);
}

// I. Local room (startLocal): showing the room's document fails -> the session ends without sending
//    the open project into the room, and the error is thrown on
{
  const room = 'zkouska';
  const S = seeded(sharedProject());
  // Another window hosting the room (test-only): answers 'hello' with its document, records updates.
  const ch = new BroadcastChannel(`aidraft-collab-${room}`);
  const updates: string[] = [];
  ch.onmessage = (e: MessageEvent) => {
    const m = e.data as { t: string; from: string; u?: string };
    if (m.t === 'hello') ch.postMessage({ t: 'state', from: 'okno-hostitele', to: m.from, u: Buffer.from(Y.encodeStateAsUpdate(S.doc)).toString('base64') });
    if (m.t === 'update') updates.push(m.u!);
  };
  showOtherProject();
  failLoad = true;
  pushCalls = 0;
  let thrownLocal: unknown = null;
  try {
    await ctrl.startLocal(room, false);
  } catch (e) {
    thrownLocal = e;
  }
  failLoad = false;
  await wait(100);
  ch.close();
  eq('I: startLocal, load fails – error thrown on, nothing sent into the room', [thrownLocal instanceof Error && thrownLocal.message, pushCalls, updates.length], ['načtení selhalo', 0, 0]);
  eq('I: session left safely, the other project stays open', [...leftSafely(), local.meta.title], [...LEFT, 'Můj jiný projekt']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
