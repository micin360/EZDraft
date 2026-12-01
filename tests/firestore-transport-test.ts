// The real FirestoreTransport (src/cloud/firestore.ts) against an in-memory Firestore
// (tests/fakes/firebase.ts, swapped in by tests/run.mjs for firestore-* suites).
//  #62: only the documents this transport sent are skipped – a later session of the same page applies
//       what an earlier one sent, and compaction never deletes content its snapshot doesn't have.
//  #59: a viewer's transport never reports a batch as delivered.
//  #60: a denied read is "gone" only when the project is not in the account's lists any more.
import './offline-setup';
import * as Y from 'yjs';
import { afterGetFromServer, bytes, failList, reads, rules, store, unavailable } from './fakes/firebase';
import { FirestoreTransport, joinCloudProject } from '../src/cloud/firestore';
import { clientId, NoAccessError, SharedGoneError, type TransportHandlers } from '../src/cloud/transport';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean, ms = 2_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (c()) return true;
    await wait(5);
  }
  return false;
}

const user = { uid: 'u1', name: 'Eva', email: '', photo: null } as never;
const text = (d: Y.Doc) => d.getText('t').toString();
function project(pid: string, base: Uint8Array) {
  store.set(`projects/${pid}`, { owner: 'u1', link: 'edit', visitors: [], stateVersion: 'v0' });
  store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(base) });
}
async function connect(t: FirestoreTransport, doc: Y.Doc) {
  let n = 0;
  const h: TransportHandlers = {
    update: (u) => {
      n++;
      Y.applyUpdate(doc, u);
    },
    peers() {},
    status() {},
  };
  await t.start(h, () => Y.encodeStateAsUpdate(doc));
  return () => n;
}

// Base "základ ", X = "X" appended by this page in an earlier session, Y = "Y " prepended by someone else.
const author = new Y.Doc();
author.getText('t').insert(0, 'základ ');
const base = Y.encodeStateAsUpdate(author);
const sv = Y.encodeStateVector(author);
author.getText('t').insert(7, 'X');
const x = Y.encodeStateAsUpdate(author, sv);
const other = new Y.Doc();
Y.applyUpdate(other, base);
const sv2 = Y.encodeStateVector(other);
other.getText('t').insert(0, 'Y ');
const y = Y.encodeStateAsUpdate(other, sv2);

// a) A document this page wrote in an earlier session (client = clientId, not sent by this transport).
{
  project('p62a', base);
  store.set('projects/p62a/updates/dev-W1-7-abcd', { u: bytes(x), by: 'u1', client: clientId, at: 1 });
  const doc = new Y.Doc();
  const t = new FirestoreTransport('p62a', user, true);
  await connect(t, doc);
  eq("#62 a: a later session of this page applies the earlier session's document", text(doc), 'základ X');
  await t.stop();
}

// b) Compaction (>150 documents) never deletes what its snapshot does not contain.
{
  project('p62b', base);
  const empty = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 151; i++) store.set(`projects/p62b/updates/o${String(i).padStart(3, '0')}`, { u: bytes(empty), by: 'u2', client: 'jine', at: i });
  store.set('projects/p62b/updates/dev-W1-7-abcd', { u: bytes(x), by: 'u1', client: clientId, at: 200 });
  const doc = new Y.Doc();
  const t = new FirestoreTransport('p62b', user, true);
  await connect(t, doc);
  await until(() => store.get('projects/p62b')!.stateVersion !== 'v0' && ![...store.keys()].some((k) => k.startsWith('projects/p62b/updates/')));
  const v = store.get('projects/p62b')!.stateVersion;
  const chunks = [...store.entries()].filter(([k, d]) => k.startsWith('projects/p62b/state/') && d.v === v).map(([, d]) => d);
  eq('#62 b: precondition – compacted into one new chunk, update documents deleted', [v !== 'v0', chunks.length], [true, 1]);
  const snapDoc = new Y.Doc();
  if (chunks[0]) Y.applyUpdate(snapDoc, (chunks[0].data as { toUint8Array(): Uint8Array }).toUint8Array());
  eq('#62 b: the snapshot keeps the content of the documents it deleted', text(snapDoc), 'základ X');
  await t.stop();
}

// d) A snapshot being replaced while read (chunks missing, the version changed): read again later.
// Still incomplete with the same version (damaged): connected without it, never compacted (G4 C3).
{
  project('p62d', base);
  store.set('projects/p62d/state/v0_0', { v: 'v0', i: 0, n: 2, data: bytes(base) }); // chunk 2 of 2 missing
  const t = new FirestoreTransport('p62d', user, true);
  afterGetFromServer.fn = () => {
    // answered for the first read; the re-read after the incomplete snapshot sees another version
    afterGetFromServer.fn = () => store.set('projects/p62d', { ...store.get('projects/p62d')!, stateVersion: 'v1' });
  };
  const err = await t.start({ update() {}, peers() {}, status() {} }, () => new Uint8Array()).then(() => null, (e: unknown) => e);
  afterGetFromServer.fn = null;
  eq('#62 d: replaced while read – an error (tried again), not gone', [err instanceof Error, err instanceof SharedGoneError], [true, false]);

  project('p62d2', base);
  store.set('projects/p62d2/state/v0_0', { v: 'v0', i: 0, n: 2, data: bytes(base) });
  const empty = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 151; i++) store.set(`projects/p62d2/updates/o${String(i).padStart(3, '0')}`, { u: bytes(empty), by: 'u2', client: 'jine', at: i });
  const doc = new Y.Doc();
  const t2 = new FirestoreTransport('p62d2', user, true);
  const ok = await connect(t2, doc).then(() => true, () => false);
  await wait(100);
  eq('#62 d: damaged for good – connected without the base, no compaction (nothing deleted)', [ok, store.get('projects/p62d2')!.stateVersion, [...store.keys()].filter((k) => k.startsWith('projects/p62d2/updates/')).length], [true, 'v0', 151]);
  await t2.stop();
}

// e) Another writer replaced the snapshot during this compaction: it gives up – its own chunks
// deleted, the update documents and the other writer's (newer) snapshot untouched.
{
  project('p62e', base);
  const empty = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 151; i++) store.set(`projects/p62e/updates/o${String(i).padStart(3, '0')}`, { u: bytes(empty), by: 'u2', client: 'jine', at: i });
  const doc = new Y.Doc();
  const t = new FirestoreTransport('p62e', user, true);
  await connect(t, doc);
  // The other writer, right after this session read the project (before its compaction's transaction).
  store.set('projects/p62e/state/vzzzzzzzz_0', { v: 'vzzzzzzzz', i: 0, n: 1, data: bytes(base) });
  store.set('projects/p62e', { ...store.get('projects/p62e')!, stateVersion: 'vzzzzzzzz' });
  await wait(100);
  const chunks = [...store.entries()].filter(([k]) => k.startsWith('projects/p62e/state/')).map(([, d]) => d.v);
  const updates = [...store.keys()].filter((k) => k.startsWith('projects/p62e/updates/')).length;
  eq('#62 e: lost the race – own chunks deleted, the other snapshot and the updates kept', [store.get('projects/p62e')!.stateVersion, chunks.sort(), updates], ['vzzzzzzzz', ['v0', 'vzzzzzzzz'], 151]);
  await t.stop();
}

// f) A compaction that wins deletes only older snapshots – never a newer one being written.
{
  project('p62f', base);
  const empty = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 151; i++) store.set(`projects/p62f/updates/o${String(i).padStart(3, '0')}`, { u: bytes(empty), by: 'u2', client: 'jine', at: i });
  store.set('projects/p62f/state/vzzzzzzzz_0', { v: 'vzzzzzzzz', i: 0, n: 1, data: bytes(base) }); // another writer's, not set yet
  const doc = new Y.Doc();
  const t = new FirestoreTransport('p62f', user, true);
  await connect(t, doc);
  await until(() => store.get('projects/p62f')!.stateVersion !== 'v0' && !store.has('projects/p62f/state/v0_0'));
  eq("#62 f: the newer snapshot being written by another writer is kept", store.has('projects/p62f/state/vzzzzzzzz_0'), true);
  await t.stop();
}

// g) A session whose cached role still says "editor", but the server says "viewer": never compacts.
{
  store.set('projects/p62g', { owner: 'uOwner', link: 'view', visitors: ['u1'], stateVersion: 'v0' });
  store.set('projects/p62g/state/v0_0', { v: 'v0', i: 0, n: 1, data: bytes(base) });
  const empty = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 151; i++) store.set(`projects/p62g/updates/o${String(i).padStart(3, '0')}`, { u: bytes(empty), by: 'u2', client: 'jine', at: i });
  const t = new FirestoreTransport('p62g', user, true);
  await connect(t, new Y.Doc());
  await wait(100);
  eq('#62 g: viewer on the server – no compaction under the old role', [store.get('projects/p62g')!.stateVersion, [...store.keys()].filter((k) => k.startsWith('projects/p62g/updates/')).length], ['v0', 151]);
  await t.stop();
}

// G4 Z1: the project id deleted and created again by another account – sharing ended, nothing sent.
{
  store.set('projects/pRecreated', { owner: 'uIntruder', link: 'edit', visitors: [], stateVersion: '' });
  const t = new FirestoreTransport('pRecreated', user, true, 'uOwner');
  const err = await t.start({ update() {}, peers() {}, status() {} }, () => new Uint8Array()).then(() => null, (e: unknown) => e);
  eq('Z1: another owner than the project was opened with – gone', err instanceof SharedGoneError, true);
}

// #63 follow-up: the role is reported as the server has it now.
{
  store.set('projects/pRole', { owner: 'uOwner', link: 'view', visitors: ['u1'], stateVersion: '' });
  let role = '';
  const t = new FirestoreTransport('pRole', user, true);
  await t.start({ update() {}, peers() {}, status() {}, role: (r) => (role = r) }, () => new Uint8Array());
  eq('role: reported from the project document (link view -> viewer)', role, 'viewer');
  await t.stop();
}
{
  store.set('projects/pRoleO', { owner: 'u1', link: 'off', visitors: [], stateVersion: '' });
  store.set('projects/pRoleE', { owner: 'uX', link: 'edit', visitors: ['u1'], stateVersion: '' });
  const got: string[] = [];
  for (const pid of ['pRoleO', 'pRoleE']) {
    const t = new FirestoreTransport(pid, user, true);
    await t.start({ update() {}, peers() {}, status() {}, role: (r) => got.push(r) }, () => new Uint8Array());
    await t.stop();
  }
  eq('role: owner and editor reported as the server has them', got, ['owner', 'editor']);
}

// c) Own batches stay skipped; another transport (session) of this page is applied live.
{
  project('p62c', base);
  const doc = new Y.Doc();
  const t = new FirestoreTransport('p62c', user, true);
  const calls = await connect(t, doc);
  const before = calls();
  await t.sendBatch([{ id: 'mine-1', update: x }]);
  await wait(10);
  eq('#62 c: own batch written', store.has('projects/p62c/updates/mine-1'), true);
  eq('#62 c: own batch not delivered back to the transport that sent it', calls() - before, 0);
  await new FirestoreTransport('p62c', user, true).sendBatch([{ id: 'other-session-1', update: y }]);
  await wait(10);
  eq("#62 c: another session's document of this page is applied", text(doc), 'Y základ ');
  await t.stop();
}

// #59: a viewer's transport fails instead of resolving (the queue would remove the items).
{
  project('p59', base);
  const t = new FirestoreTransport('p59', user, false);
  const err = await t.sendBatch([{ id: 'v-1', update: x }]).then(
    () => null,
    (e: unknown) => e,
  );
  eq('#59: a viewer never reports a batch as delivered', err instanceof Error, true);
  eq('#59: nothing written by a viewer', store.has('projects/p59/updates/v-1'), false);
}

// #60: what a failed read of the project document means (the rules deny a deleted project and a
// switched-off link alike – the fake denies both, as firestore.rules do).
{
  const kind = (e: unknown) => (e instanceof SharedGoneError ? 'gone' : e instanceof NoAccessError ? 'noAccess' : e instanceof Error ? 'other' : 'none');
  const join = (pid: string) => joinCloudProject(user, pid).then(() => 'joined', kind);
  const start = (pid: string) => new FirestoreTransport(pid, user, true).start({ update() {}, peers() {}, status() {} }, () => new Uint8Array()).then(() => 'started', kind);
  // A colleague's project the user visited; the owner switched the link off.
  store.set('projects/p60off', { owner: 'uOwner', ownerName: 'Jan', link: 'off', visitors: ['u1'], title: 'Film', stateVersion: 'v0' });
  const r0 = reads.list;
  eq('#60 link off: no access, not gone (join)', await join('p60off'), 'noAccess');
  eq('#60 link off: the check costs one query (the visited projects) only', reads.list - r0, 1);
  eq('#60 link off: no access, not gone (session start)', await start('p60off'), 'noAccess');
  // Deleted (sharing ended): not in the lists any more.
  eq('#60 deleted: gone (join)', await join('p60deleted'), 'gone');
  eq('#60 deleted: gone (session start)', await start('p60deleted'), 'gone');
  // Own project with the link off: the owner may read it – joined.
  store.set('projects/p60own', { owner: 'u1', ownerName: 'Eva', link: 'off', visitors: [], title: 'Můj', stateVersion: 'v0' });
  eq('#60 own project, link off: opened', await join('p60own'), 'joined');
  // Connection lost: neither gone nor no access (the cached copy is used, nothing forgotten).
  unavailable.add('projects/p60off');
  eq('#60 connection lost: another error', await join('p60off'), 'other');
  unavailable.delete('projects/p60off');
  // Denied, and the check itself fails (connection lost meanwhile): neither gone nor no access.
  failList.on = true;
  eq('#60 denied + check unreachable: not gone (join)', await join('p60deleted'), 'other');
  eq('#60 denied + check unreachable: not gone (session start)', await start('p60deleted'), 'other');
  failList.on = false;
  // A visitor not in `visitors` (adding failed once), link switched off – earlier rules: taken for
  // gone (as before); rules allowing a missing project to be read: no access, deleted = gone.
  store.set('projects/p60novisit', { owner: 'uOwner', ownerName: 'Jan', link: 'off', visitors: [], title: 'Film', stateVersion: 'v0' });
  eq('#60 not a visitor, link off, earlier rules: gone (as before)', await join('p60novisit'), 'gone');
  rules.getMissing = true;
  eq('#60 not a visitor, link off, rules published: no access (join)', await join('p60novisit'), 'noAccess');
  eq('#60 not a visitor, link off, rules published: no access (session start)', await start('p60novisit'), 'noAccess');
  eq('#60 deleted, rules published: gone (join)', await join('p60deleted'), 'gone');
  eq('#60 deleted, rules published: gone (session start)', await start('p60deleted'), 'gone');
  rules.getMissing = false;
  // Link on again: opened.
  store.set('projects/p60off', { ...store.get('projects/p60off')!, link: 'edit' });
  eq('#60 link on again: opened', await join('p60off'), 'joined');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
