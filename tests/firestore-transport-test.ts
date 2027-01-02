// The real FirestoreTransport (src/cloud/firestore.ts) against an in-memory Firestore
// (tests/fakes/firebase.ts, swapped in by tests/run.mjs for firestore-* suites).
//  #62: only the documents this transport sent are skipped – a later session of the same page applies
//       what an earlier one sent, and compaction never deletes content its snapshot doesn't have.
//  #59: a viewer's transport never reports a batch as delivered.
//  #60: a denied read is "gone" only when the project is not in the account's lists any more.
import './offline-setup';
import * as Y from 'yjs';
import { afterGetFromServer, auth, bytes, commitHook, docListened, docListening, failList, firebase, reads, rules, store, unavailable } from './fakes/firebase';
import { FirestoreTransport, joinCloudProject } from '../src/cloud/firestore';
import { clientId, NO_ACCESS_INVITED, NO_ACCESS_LINK, NO_ACCESS_PEOPLE, NoAccessError, RoleChangedError, SharedGoneError, type TransportHandlers } from '../src/cloud/transport';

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

// #817: each change says which connection sent it; one written by something else says nothing.
{
  project('p817', base);
  store.set('projects/p817/updates/a', { u: bytes(x), by: 'u2', client: 'okno-2', at: 1 });
  store.set('projects/p817/updates/b', { u: bytes(y), by: 'u2', client: 5, at: 2 });
  const from: (string | undefined)[] = [];
  const t = new FirestoreTransport('p817', user, true);
  await t.start({ update: (_u, by) => void from.push(by), peers() {}, status() {} }, () => new Uint8Array());
  eq('#817 a change says whose it is', from, [undefined, 'okno-2', undefined]);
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


// #559: an accepted person's open session learns at once that the people changed – another role, removed,
// invited again, sharing ended – through one listener of the team (not only at the next opening).
{
  const b = 'b@example.com';
  const userB = { uid: 'u1', name: 'B', email: b, verified: true } as never;
  auth.email = b;
  rules.getMissing = true;
  const { db, F } = await firebase();
  const team = (pid: string) => F.doc(db, 'teams', pid);
  const shared = (pid: string, role = 'editor') => {
    store.set(`projects/${pid}`, { owner: 'uOwner', ownerName: 'A', link: 'off', visitors: [], title: 'Film', stateVersion: 'v0' });
    store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(base) });
    store.set(`teams/${pid}`, { people: [b], roles: { [b]: role }, joined: [b], declined: [] });
  };
  const what = (e: unknown) =>
    e instanceof RoleChangedError ? `role:${e.role}` : e instanceof SharedGoneError ? 'gone' : e instanceof NoAccessError ? `noAccess:${e.message}` : String(e);
  const watch = async (pid: string, canWrite = true) => {
    const got: string[] = [];
    const members: (string | null)[] = [];
    const titles: string[] = [];
    const t = new FirestoreTransport(pid, userB, canWrite, 'uOwner');
    await t.start({ update() {}, peers() {}, status() {}, access: (e) => void got.push(what(e)), member: (m) => void members.push(m), title: (s) => void titles.push(s) }, () => new Uint8Array());
    await wait(10);
    return { t, got, members, titles };
  };
  const listening = docListening();

  // a) Editor -> Čtenář: reported once as the new role.
  shared('p559a');
  {
    const { t, got, members, titles } = await watch('p559a');
    eq('#660: the title is told when connected', titles[0], 'Film');
    eq('#559 a: an accepted person listens to the team (one listener)', docListening() - listening, 1);
    await F.updateDoc(team('p559a'), { roles: { [b]: 'viewer' } });
    eq('#559 a: a role changed by the owner is reported at once', await until(() => got.length > 0), true);
    eq('#559 a: … as the new role, once', got, ['role:viewer']);
    // Another change of the people that keeps the role: nothing.
    await F.updateDoc(team('p559a'), { people: [b, 'c@example.com'], roles: { [b]: 'viewer', 'c@example.com': 'editor' } });
    await wait(20);
    eq('#559 a: a change that keeps the role (another person invited) is not reported again', got, ['role:viewer']);
    // Made a Správce (the same role to the rules as an editor): told as the place among the people, no read.
    await F.updateDoc(team('p559a'), { roles: { [b]: 'admin', 'c@example.com': 'editor' } });
    await wait(20);
    eq('#560 4: the place among the people is told as it changes (when connected, then Čtenář, then Správce)', members, ['editor', 'viewer', 'admin']);
    await t.stop();
    eq('#559 a: stopped – no listener left', docListening(), listening);
  }

  // #588: the link gave „Upravovat“ when connecting and was switched off since; then the person is made a Čtenář –
  // reported, never hidden by the link as it was.
  shared('p588a');
  store.set('projects/p588a', { ...store.get('projects/p588a')!, link: 'edit', visitors: ['u1'] });
  {
    const { t, got } = await watch('p588a');
    await F.updateDoc(F.doc(db, 'projects', 'p588a'), { link: 'off' });
    await F.updateDoc(team('p588a'), { roles: { [b]: 'viewer' } });
    eq('#588: a new role is not hidden by the link as it was when connecting', await until(() => got.length > 0, 1_000) && got, ['role:viewer']);
    await t.stop();
  }

  // b) Removed: no access now, said as the people (never „the link was switched off“, #560).
  shared('p559b');
  {
    const { t, got } = await watch('p559b');
    await F.updateDoc(team('p559b'), { people: [], roles: {}, joined: [] });
    // The team's listener is refused (no longer in it): checked a moment later (#566 3).
    eq('#559 b: a removal is reported within seconds', await until(() => got.length > 0, 8_000), true);
    eq('#559 b: … as no access because of the people', got, [`noAccess:${NO_ACCESS_PEOPLE}`]);
    await t.stop();
  }

  // c) Removed and invited again („Vrátit“): the waiting invitation is named.
  shared('p559c');
  {
    const { t, got } = await watch('p559c');
    store.set(`invites/p559c~${b}`, { pid: 'p559c', to: b, from: 'a@example.com', title: 'Film', createdAt: 1 });
    await F.updateDoc(team('p559c'), { joined: [] });
    eq('#559 c: removed and invited again – the new invitation is named', await until(() => got.length > 0, 8_000) && got, [`noAccess:${NO_ACCESS_INVITED}`]);
    await t.stop();
    // … and so is opening it from the Projects page (#560 point 5): never „the link was switched off“.
    const why = await joinCloudProject(userB, 'p559c').then(() => 'joined', (e: unknown) => what(e));
    eq('#560 5: opening a project one was removed from and invited to again names the invitation', why, `noAccess:${NO_ACCESS_INVITED}`);
    store.delete(`invites/p559c~${b}`);
    const why2 = await joinCloudProject(userB, 'p559c').then(() => 'joined', (e: unknown) => what(e));
    eq('#560 5: … and without an invitation, the removal (not the link)', why2, `noAccess:${NO_ACCESS_PEOPLE}`);
  }

  // d) Sharing ended – as deleteCloudProject does it: the link off, the team deleted, the project right after.
  //    Told as the end (a moment later, #566 3), never as a removal from the people first.
  shared('p559d');
  {
    const { t, got } = await watch('p559d');
    await F.deleteDoc(team('p559d'));
    await wait(50);
    store.delete('projects/p559d/state/v0_0');
    store.delete('projects/p559d');
    eq('#559 d: right after the team went – nothing told yet (the project goes right after)', got, []);
    eq('#559 d: the end of sharing is reported as gone', await until(() => got.length > 0, 8_000) && got, ['gone']);
    await t.stop();
  }

  // e) A write refused (the change of the people not seen yet): the access is checked and reported.
  shared('p559e');
  {
    const { t, got } = await watch('p559e');
    store.set('teams/p559e', { people: [b], roles: { [b]: 'viewer' }, joined: [b], declined: [] }); // no listener told
    commitHook.fn = () => 'denied';
    const err = await t.sendBatch([{ id: 'e-1', update: x }]).then(() => null, (e: unknown) => e);
    commitHook.fn = null;
    commitHook.n = 0;
    eq('#559 e: the refused write still fails (the queue keeps it)', (err as { code?: string } | null)?.code, 'permission-denied');
    eq('#559 e: … and the new role is reported (a moment later)', await until(() => got.length > 0, 8_000) && got, ['role:viewer']);
    await t.stop();
  }

  // f) The owner and a link visitor never listen to a team (the owner has none to lose; a visitor may not read it).
  {
    store.set('projects/p559f', { owner: 'u1', ownerName: 'B', link: 'off', visitors: [], title: 'Můj', stateVersion: 'v0' });
    store.set('projects/p559f/state/v0_0', { v: 'v0', i: 0, n: 1, data: bytes(base) });
    store.set('teams/p559f', { people: ['c@example.com'], roles: { 'c@example.com': 'editor' }, joined: [], declined: [] });
    const t = new FirestoreTransport('p559f', userB, true);
    await t.start({ update() {}, peers() {}, status() {} }, () => new Uint8Array());
    await wait(10);
    eq('#660: the owner listens to the team (renamed by a Správce)', docListening(), listening + 1);
    await t.stop();
    eq('#660: … stopped with it', docListening(), listening);
    store.set('projects/p559g', { owner: 'uOwner', ownerName: 'A', link: 'view', visitors: ['u1'], title: 'Film', stateVersion: 'v0' });
    store.set('projects/p559g/state/v0_0', { v: 'v0', i: 0, n: 1, data: bytes(base) });
    const v = new FirestoreTransport('p559g', userB, false);
    await v.start({ update() {}, peers() {}, status() {} }, () => new Uint8Array());
    await wait(10);
    eq('#559 f: a link visitor never starts a listener of the team', docListened.includes('teams/p559g'), false);
    await v.stop();
    eq('#559: the link message is unchanged for a visitor', new NoAccessError().message, NO_ACCESS_LINK);
  }

  // g) Removed while the link still lets the project be read: no access because of the people.
  shared('p559h');
  store.set('projects/p559h', { ...store.get('projects/p559h')!, link: 'view' });
  {
    const { t, got } = await watch('p559h');
    await F.updateDoc(team('p559h'), { people: [], roles: {}, joined: [] });
    eq('#559 g: removed, the link on (never confirmed) – no access because of the people', await until(() => got.length > 0, 8_000) && got, [`noAccess:${NO_ACCESS_PEOPLE}`]);
    await t.stop();
  }

  // h) Stopped while the access is being checked: nothing reported to a connection that ended.
  shared('p559i');
  {
    const { t, got } = await watch('p559i');
    afterGetFromServer.fn = () => void t.stop();
    await F.updateDoc(team('p559i'), { roles: { [b]: 'viewer' } });
    await wait(50);
    afterGetFromServer.fn = null;
    eq('#559 h: stopped during the check – nothing reported', got, []);
  }

  // i) A reason to check that comes while a check runs is not dropped: checked once more after it (the first
  //    check read the people before they changed).
  shared('p559j');
  {
    const { t, got } = await watch('p559j');
    const recheck = () => (t as unknown as { recheck(): Promise<void> }).recheck();
    // Check 1 reads the project (another reason comes meanwhile) and the people (unchanged); before check 2 reads
    // the project, the person is removed (silently – no listener told).
    afterGetFromServer.fn = () => {
      void recheck();
      afterGetFromServer.fn = () => {
        afterGetFromServer.fn = () => void store.set('teams/p559j', { people: [], roles: {}, joined: [], declined: [] });
      };
    };
    await recheck();
    afterGetFromServer.fn = null;
    eq('#559 i: a reason that came during a check – checked again after it, the removal reported', got, [`noAccess:${NO_ACCESS_PEOPLE}`]);
    await t.stop();
  }

  // j) A refused write that is not about the access checks at most once per 10 minutes (Spark).
  shared('p559k');
  {
    const { t, got } = await watch('p559k');
    commitHook.fn = () => 'denied';
    const n0 = reads.get + reads.list;
    let fromServer = 0;
    const count = () => void fromServer++;
    for (let i = 0; i < 3; i++) {
      afterGetFromServer.fn = count;
      await t.sendBatch([{ id: `k-${i}`, update: x }]).catch(() => undefined);
      await wait(20);
    }
    await until(() => fromServer > 0, 8_000); // checked a moment after the refusals (#566 3)
    await wait(50);
    afterGetFromServer.fn = count;
    await t.sendBatch([{ id: 'k-3', update: x }]).catch(() => undefined);
    await wait(5_300);
    afterGetFromServer.fn = null;
    commitHook.fn = null;
    commitHook.n = 0;
    eq('#559 j: four refused writes, the access unchanged – checked once, nothing reported', [fromServer, got, reads.get + reads.list - n0], [1, [], 0]);
    await t.stop();
  }

  // k) #566 3: a guest through the link only (no team to listen to) learns from the project document that the
  //    link changed, was switched off, or the sharing ended – the end told as the end, not as a switched-off link.
  {
    const visit = (pid: string, link = 'view') => {
      store.set(`projects/${pid}`, { owner: 'uOwner', ownerName: 'A', link, visitors: ['u1'], title: 'Film', stateVersion: 'v0' });
      store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(base) });
    };
    const project = (pid: string) => F.doc(db, 'projects', pid);
    visit('p566a');
    {
      const { t, got, titles } = await watch('p566a', false);
      eq('#660: the title the server has is told when connected', titles[0], 'Film');
      await F.updateDoc(project('p566a'), { title: 'Jiný film' });
      await wait(10);
      eq('#660: renamed – a link guest is told from the project document', titles.at(-1), 'Jiný film');
      eq('#566 3: a link guest listens to its project document (not to a team)', [docListened.includes('projects/p566a'), docListened.includes('teams/p566a')], [true, false]);
      await F.updateDoc(project('p566a'), { updatedAt: 2 }); // a colleague's edit touches it: nothing to tell
      await wait(20);
      eq('#566 3: a change of the project that keeps the role – nothing reported', got, []);
      await F.updateDoc(project('p566a'), { link: 'edit' });
      eq('#566 3: the link changed to „Upravovat“ – the new role reported at once', await until(() => got.length > 0) && got, ['role:editor']);
      await t.stop();
      eq('#566 3: stopped – no listener left', docListening(), listening);
    }
    // The sharing ended (the link switched off first, the project deleted right after) and only the link switched
    // off: both checked a moment later – the first told as gone, the second as the switched-off link.
    visit('p566b');
    visit('p566c');
    {
      const ended = await watch('p566b', false);
      const off = await watch('p566c', false);
      await F.updateDoc(project('p566b'), { link: 'off' });
      await F.updateDoc(project('p566c'), { link: 'off' });
      await wait(50);
      store.delete('projects/p566b/state/v0_0');
      store.delete('projects/p566b');
      eq('#566 3: right after the link went off – nothing told yet (the end may follow)', [ended.got, off.got], [[], []]);
      eq('#566 3: the sharing ended – told as gone', await until(() => ended.got.length > 0, 8_000) && ended.got, ['gone']);
      eq('#566 3: only the link switched off – told as the link', await until(() => off.got.length > 0, 3_000) && off.got, [`noAccess:${NO_ACCESS_LINK}`]);
      await ended.t.stop();
      await off.t.stop();
    }
    // A refused write of a link editor (the link switched off, no listener told yet) waits like a refused listener;
    // and a listener refused before a refused write within a quiet period is still checked fully (not skipped as a
    // mere refused write).
    visit('p566e', 'edit');
    visit('p566f', 'edit');
    {
      const w = await watch('p566e', true);
      const q = await watch('p566f', true);
      await (q.t as unknown as { recheck(): Promise<void> }).recheck(); // nothing changed: a quiet period starts
      store.set('projects/p566e', { ...store.get('projects/p566e')!, link: 'off' }); // nobody told
      await F.updateDoc(project('p566f'), { link: 'off' }); // its listeners refused
      commitHook.fn = () => 'denied';
      await w.t.sendBatch([{ id: 'e566-1', update: x }]).catch(() => undefined);
      await q.t.sendBatch([{ id: 'f566-1', update: x }]).catch(() => undefined);
      commitHook.fn = null;
      commitHook.n = 0;
      await wait(50);
      store.delete('projects/p566e/state/v0_0');
      store.delete('projects/p566e');
      eq('#566 3: right after a refused write – nothing told yet', w.got, []);
      eq('#566 3: a refused write, then the project deleted – told as gone', await until(() => w.got.length > 0, 8_000) && w.got, ['gone']);
      eq('#566 3: a refused listener, then a refused write in a quiet period – checked fully, told', await until(() => q.got.length > 0, 3_000) && q.got, [`noAccess:${NO_ACCESS_LINK}`]);
      await w.t.stop();
      await q.t.stop();
    }
    // #566 b: the link switched off and on again within the moment – the listeners ended, the access is unchanged:
    // the session is asked to connect again (here done as the session does: stop, start), so a later change is
    // heard at once again; asked at most 3 times per 10 minutes.
    visit('p566g');
    {
      const got: string[] = [];
      let asked = 0;
      const t = new FirestoreTransport('p566g', userB, false, 'uOwner');
      const handlers: TransportHandlers = {
        update() {},
        peers() {},
        status() {},
        access: (e) => void got.push(what(e)),
        reconnect: () => {
          asked++;
          void t.stop().then(() => t.start(handlers, () => new Uint8Array()));
        },
      };
      await t.start(handlers, () => new Uint8Array());
      await wait(10);
      await F.updateDoc(project('p566g'), { link: 'off' });
      await F.updateDoc(project('p566g'), { link: 'view' });
      await until(() => asked > 0 && docListening() - listening === 1, 8_000);
      await wait(50);
      eq('#566 b: off and on again – nothing told, a reconnection asked once, listening again', [got, asked, docListening() - listening], [[], 1, 1]);
      await F.updateDoc(project('p566g'), { link: 'edit' });
      eq('#566 b: … a later change is heard at once', await until(() => got.length > 0, 1_000) && got, ['role:editor']);
      await t.stop();
      eq('#566 b: stopped – no listener left', docListening(), listening);
      const r = t as unknown as { reconnects: number[]; dead: boolean; askReconnect(h: TransportHandlers): void };
      r.reconnects = [Date.now(), Date.now(), Date.now()];
      r.dead = true;
      r.askReconnect(handlers);
      eq('#566 b: the fourth within 10 minutes – not asked', asked, 1);
    }
    // The project deleted while the link still lets it be read: told at once.
    visit('p566d');
    {
      const { t, got } = await watch('p566d', false);
      await F.deleteDoc(project('p566d'));
      eq('#566 3: the project deleted – told as gone at once', await until(() => got.length > 0, 1_000) && got, ['gone']);
      await t.stop();
    }
  }
  auth.email = '';
  rules.getMissing = false;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
