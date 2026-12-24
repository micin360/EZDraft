// firestore.rules against the Firestore emulator (needs Java): `npm run test:rules`. Not part of
// `npm test` – the in-memory fake there does not run the rules language. D-083 (parts of large updates),
// the update log and the snapshot chunks; what the app writes must pass, what a hostile editor writes not.
// D-191: invitations accepted first, a link opened only after confirming (in `visitors`).
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { arrayRemove, arrayUnion, Bytes, collection, deleteDoc, deleteField, doc, getDoc, getDocs, limit, query, FieldPath, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore';

let fails = 0;
const check = async (name, p, ok) => {
  try {
    await (ok ? assertSucceeds(p) : assertFails(p));
    console.log(`OK   ${name}`);
  } catch (e) {
    fails++;
    console.log(`FAIL ${name}\n     ${e?.message ?? e}`);
  }
};

const env = await initializeTestEnvironment({
  projectId: 'demo-aidraft-rules',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
});
// context.firestore() connects to the emulator on every call, which fails once Firestore has started: once per context.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/p1'), { owner: 'owner', link: 'edit', visitors: ['ed'], stateVersion: 'v1', title: 'T' });
  await setDoc(doc(db, 'projects/p1/state/yp-old-0'), { y: 'part', group: 'old', part: 0, parts: 1, len: 1, data: Bytes.fromUint8Array(new Uint8Array(1)), by: 'ed' });
  await setDoc(doc(db, 'projects/p1/state/v1_0'), { v: 'v1', i: 0, n: 1, data: Bytes.fromUint8Array(new Uint8Array(1)) });
  await setDoc(doc(db, 'projects/p2'), { owner: 'owner', link: 'view', visitors: [], stateVersion: 'v1', title: 'T' });
});
// Signed in = a verified e-mail (D-183): Google accounts and e-mail + password accounts after the link.
const ctx = (uid, email = `${uid}@example.com`, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const ed = ctx('ed');
const b = (n) => Bytes.fromUint8Array(new Uint8Array(n));
const part = (over = {}) => ({ y: 'part', group: 'g1', part: 0, parts: 2, len: 10, data: b(5), by: 'ed', client: 'c', at: serverTimestamp(), ...over });

// The update log
await check('update: what the app writes', setDoc(doc(ed, 'projects/p1/updates/u1'), { u: b(10), by: 'ed', client: 'c', at: 1 }), true);
await check('update: u not bytes', setDoc(doc(ed, 'projects/p1/updates/u2'), { u: 'x', by: 'ed' }), false);
await check('update: another author', setDoc(doc(ed, 'projects/p1/updates/u3'), { u: b(1), by: 'someone' }), false);
await check('update: never changed (create only)', setDoc(doc(ed, 'projects/p1/updates/u1'), { u: b(1), by: 'ed' }), false);

// Parts (D-083)
await check('part: what the app writes', setDoc(doc(ed, 'projects/p1/state/yp-g1-0'), part()), true);
await check('part: last index', setDoc(doc(ed, 'projects/p1/state/yp-g1-1'), part({ part: 1 })), true);
await check('part: never changed', setDoc(doc(ed, 'projects/p1/state/yp-g1-0'), part({ data: b(6) })), false);
await check('part: never changed by update', updateDoc(doc(ed, 'projects/p1/state/yp-old-0'), { data: b(2) }), false);
await check('part: id not of its part', setDoc(doc(ed, 'projects/p1/state/yp-g2-1'), part({ group: 'g2' })), false);
await check('part: another group in the id', setDoc(doc(ed, 'projects/p1/state/yp-x-0'), part({ group: 'g3' })), false);
await check('part: another author', setDoc(doc(ed, 'projects/p1/state/yp-g4-0'), part({ group: 'g4', by: 'someone' })), false);
await check('part: data not bytes', setDoc(doc(ed, 'projects/p1/state/yp-g5-0'), part({ group: 'g5', data: 'x' })), false);
await check('part: index out of range', setDoc(doc(ed, 'projects/p1/state/yp-g6-2'), part({ group: 'g6', part: 2 })), false);
await check('part: too many parts', setDoc(doc(ed, 'projects/p1/state/yp-g7-0'), part({ group: 'g7', parts: 5000 })), false);
await check('part: not an integer', setDoc(doc(ed, 'projects/p1/state/yp-g8-0'), part({ group: 'g8', len: 'x' })), false);
await check('part: a chunk may not become a part', updateDoc(doc(ed, 'projects/p1/state/v1_0'), { y: 'part' }), false);
await check('part: a writer deletes (compaction)', deleteDoc(doc(ed, 'projects/p1/state/yp-old-0')), true);

await check('part: a time of its own choosing', setDoc(doc(ed, 'projects/p1/state/yp-g10-0'), part({ group: 'g10', at: 1 })), false);
await check('part: never with a snapshot version', setDoc(doc(ed, 'projects/p1/state/yp-g11-0'), part({ group: 'g11', v: 'v1' })), false);
await check('not a part (no y): allowed, never read as one', setDoc(doc(ed, 'projects/p1/state/yp-x-1'), { data: b(1) }), true);

// The project: an editor keeps the bookkeeping, never empties the snapshot version (an empty version
// with `creating` marks an unfinished copy the owner's app removes – security G4b)
await check('editor: compaction sets a new version', updateDoc(doc(ed, 'projects/p1'), { stateVersion: 'v1abc9', updatedAt: serverTimestamp() }), true);
await check('editor: updatedAt alone', updateDoc(doc(ed, 'projects/p1'), { updatedAt: serverTimestamp() }), true);
await check('editor: never an empty version', updateDoc(doc(ed, 'projects/p1'), { stateVersion: '' }), false);
await check('editor: never creating', updateDoc(doc(ed, 'projects/p1'), { creating: true }), false);
const own = ctx('owner');
await check('owner: creates a project being created', setDoc(doc(own, 'projects/p3'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: [], stateVersion: '', creating: true, title: 'N' }), true);
await check('owner: finishes it', updateDoc(doc(own, 'projects/p3'), { stateVersion: 'v1', creating: false }), true);
await check('owner: deletes its parts and the project', Promise.all([deleteDoc(doc(own, 'projects/p1/state/yp-g1-0')), deleteDoc(doc(own, 'projects/p3'))]), true);

// Snapshot chunks: as before
await check('chunk: written', setDoc(doc(ed, 'projects/p1/state/v2_0'), { v: 'v2', i: 0, n: 1, data: b(3) }), true);
await check('chunk: rewritten (earlier versions may)', setDoc(doc(ed, 'projects/p1/state/v2_0'), { v: 'v2', i: 0, n: 1, data: b(4) }), true);
await check('chunk: deleted', deleteDoc(doc(ed, 'projects/p1/state/v2_0')), true);

// Without the right to edit
await check('viewer link: no part', setDoc(doc(ed, 'projects/p2/state/yp-g9-0'), part({ group: 'g9' })), false);
await check('viewer link: no update', setDoc(doc(ed, 'projects/p2/updates/u9'), { u: b(1), by: 'ed' }), false);

// People by e-mail (D-183): their list is teams/{pid}, read only by the owner and the people in it; access
// only with a verified e-mail that is listed; a Správce manages the people and the link; an account whose
// e-mail is not verified is not signed in at all.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/q1'), { owner: 'owner', link: 'off', visitors: ['old'], stateVersion: 'v1', title: 'Q' });
  await setDoc(doc(db, 'projects/q1/state/v1_0'), { v: 'v1', i: 0, n: 1, data: b(1) });
  await setDoc(doc(db, 'teams/q1'), { people: ['adm@example.com', 'edi@example.com', 'rea@example.com'], roles: { 'adm@example.com': 'admin', 'edi@example.com': 'editor', 'rea@example.com': 'viewer' }, joined: ['adm@example.com', 'edi@example.com', 'rea@example.com'] });
  await setDoc(doc(db, 'projects/q3'), { owner: 'owner', link: 'view', visitors: [], stateVersion: 'v1', title: 'L' });
  await setDoc(doc(db, 'teams/q3'), { people: ['rea@example.com'], roles: { 'rea@example.com': 'viewer' }, joined: ['rea@example.com'] });
});
const adm = ctx('adm', 'adm@example.com');
const edi = ctx('edi', 'EDI@example.com'); // the token's case does not matter
const rea = ctx('rea', 'rea@example.com');
const fake = ctx('fake', 'edi@example.com', false); // registered someone else's address, never verified
const stranger = ctx('str', 'str@example.com');
const old = ctx('old', 'old@example.com'); // opened it earlier by the link (in visitors)
const unverifiedOwner = ctx('owner', 'owner@example.com', false);

await check('unverified: not signed in – not even the own project', getDoc(doc(unverifiedOwner, 'projects/q1')), false);
await check('unverified: creates nothing', setDoc(doc(unverifiedOwner, 'projects/q9'), { owner: 'owner', link: 'off', visitors: [], stateVersion: '', title: 'N' }), false);
await check('people: an editor reads the project', getDoc(doc(edi, 'projects/q1')), true);
await check('people: a viewer reads the snapshot', getDoc(doc(rea, 'projects/q1/state/v1_0')), true);
await check('people: unverified e-mail reads nothing', getDoc(doc(fake, 'projects/q1')), false);
await check('people: unverified e-mail no snapshot', getDoc(doc(fake, 'projects/q1/state/v1_0')), false);
await check('people: a stranger reads nothing', getDoc(doc(stranger, 'projects/q1')), false);
await check('team: the owner reads it', getDoc(doc(own, 'teams/q1')), true);
await check('team: a member reads it', getDoc(doc(rea, 'teams/q1')), true);
await check('team: a stranger may not', getDoc(doc(stranger, 'teams/q1')), false);
await check('team: unverified may not', getDoc(doc(fake, 'teams/q1')), false);
await check('team: a link holder may not (only the title of the project)', getDoc(doc(stranger, 'teams/q3')), false);
await check('team: …while the project itself is readable by the link', getDoc(doc(stranger, 'projects/q3')), true);
await check('team: an earlier visitor may not', getDoc(doc(old, 'teams/q1')), false);
await check('team: listed by the accepted e-mail (Sdíleno se mnou, D-191)', getDocs(query(collection(rea, 'teams'), where('joined', 'array-contains', 'rea@example.com'))), true);
await check('team: never listed by `people` (invited, not accepted – D-191)', getDocs(query(collection(rea, 'teams'), where('people', 'array-contains', 'rea@example.com'))), false);
await check('team: not by someone else’s e-mail', getDocs(query(collection(rea, 'teams'), where('joined', 'array-contains', 'edi@example.com'))), false);
await check('team: not in other letter case', getDocs(query(collection(rea, 'teams'), where('joined', 'array-contains', 'REA@example.com'))), false);
await check('team: unverified may not list', getDocs(query(collection(fake, 'teams'), where('joined', 'array-contains', 'edi@example.com'))), false);
await check('project: the people query on projects is gone', getDocs(query(collection(rea, 'projects'), where('people', 'array-contains', 'rea@example.com'))), false);
await check('people: unverified may not add itself to visitors (link off)', updateDoc(doc(fake, 'projects/q1'), { visitors: ['old', 'fake'] }), false);
await check('people: an editor writes an update', setDoc(doc(edi, 'projects/q1/updates/e1'), { u: b(2), by: 'edi' }), true);
await check('people: a viewer writes no update', setDoc(doc(rea, 'projects/q1/updates/r1'), { u: b(2), by: 'rea' }), false);
await check('people: unverified writes no update', setDoc(doc(fake, 'projects/q1/updates/f1'), { u: b(2), by: 'fake' }), false);
await check('people: an editor keeps the bookkeeping', updateDoc(doc(edi, 'projects/q1'), { updatedAt: serverTimestamp() }), true);
await check('people: a viewer adds itself to visitors', updateDoc(doc(rea, 'projects/q1'), { visitors: ['old', 'rea'] }), true);
await check('people: a viewer writes no version', updateDoc(doc(rea, 'projects/q1'), { stateVersion: 'v9' }), false);
await check('people: a viewer writes no snapshot', setDoc(doc(rea, 'projects/q1/state/v9_0'), { v: 'v9', i: 0, n: 1, data: b(1) }), false);
const q1joined = { joined: ['adm@example.com', 'edi@example.com', 'rea@example.com'] };
const team = (list, extra = {}) => ({ people: list.map((x) => x[0]), roles: Object.fromEntries(list), ...extra });
await check('people: an editor may not change people', updateDoc(doc(edi, 'teams/q1'), team([['adm@example.com', 'admin'], ['edi@example.com', 'admin'], ['rea@example.com', 'viewer']], q1joined)), false);
await check('people: an editor may not switch the link', updateDoc(doc(edi, 'projects/q1'), { link: 'edit' }), false);
await check('people: a Správce adds a person', setDoc(doc(adm, 'teams/q1'), team([['adm@example.com', 'admin'], ['edi@example.com', 'editor'], ['rea@example.com', 'viewer'], ['new@example.com', 'viewer']], { ...q1joined, updatedAt: serverTimestamp() })), true);
await check('people: a Správce switches the link', updateDoc(doc(adm, 'projects/q1'), { link: 'view' }), true);
await check('people: a Správce renames like an editor (D-120, plan #347)', updateDoc(doc(adm, 'projects/q1'), { title: 'X' }), true);
const renames = (who) => {
  const w = writeBatch(who);
  w.update(doc(who, 'projects/q1'), { title: 'Y', updatedAt: serverTimestamp() });
  w.update(doc(who, 'teams/q1'), { updatedAt: serverTimestamp() });
  return w.commit();
};
await check('#660: a Správce renames the project, the team told of it', renames(adm), true);
await check('#660: … the owner too', renames(own), true);
await check('#660: … an editor does not', renames(edi), false);
await check('#660: … a viewer neither', renames(rea), false);
await check('#660: the owner reads that a project has no team', getDoc(doc(own, 'teams/p1')), true);
await check('people: a Správce may not change the owner', updateDoc(doc(adm, 'projects/q1'), { owner: 'adm' }), false);
await check('people: a Správce may not change visitors', updateDoc(doc(adm, 'projects/q1'), { visitors: ['adm', 'x'] }), false);
await check('people: a Správce may not set an unknown link', updateDoc(doc(adm, 'projects/q1'), { link: 'public' }), false);
await check('people: a Správce may not empty the version', updateDoc(doc(adm, 'projects/q1'), { stateVersion: '' }), false);
await check('people: a Správce may not delete', deleteDoc(doc(adm, 'projects/q1')), false);
await check('team: a Správce may not delete it', deleteDoc(doc(adm, 'teams/q1')), false);
await check('team: nothing else in it', setDoc(doc(own, 'teams/q1'), team([['adm@example.com', 'admin']], { owner: 'adm' })), false);
await check('team: people and roles must agree', setDoc(doc(adm, 'teams/q1'), { people: ['adm@example.com'], roles: {} }), false);
await check('team: no unknown role', setDoc(doc(adm, 'teams/q1'), team([['adm@example.com', 'owner']])), false);
await check('team: no duplicates', setDoc(doc(adm, 'teams/q1'), { people: ['adm@example.com', 'adm@example.com'], roles: { 'adm@example.com': 'admin' } }), false);
const many = Array.from({ length: 51 }, (_, i) => [`p${i}@example.com`, 'viewer']);
await check('team: at most 50', setDoc(doc(own, 'teams/q1'), team(many)), false);
await check('team: a stranger may not create one for someone else’s project', setDoc(doc(stranger, 'teams/q2x'), team([['str@example.com', 'admin']])), false);
await check('team: nobody creates one for a project that is not theirs', setDoc(doc(adm, 'teams/p2'), team([['adm@example.com', 'admin']])), false);
await check('people: the owner may not give the project away', updateDoc(doc(own, 'projects/q1'), { owner: 'adm' }), false);
await check('people: the owner sets them', setDoc(doc(own, 'teams/q1'), team([['edi@example.com', 'editor']])), true);
await check('people: the owner switches the link off', updateDoc(doc(own, 'projects/q1'), { link: 'off' }), true);
await check('people: removed = no access to the content', getDoc(doc(rea, 'projects/q1/state/v1_0')), false);
await check('people: removed = no team', getDoc(doc(rea, 'teams/q1')), false);
await check('people: removed Správce manages nothing', setDoc(doc(adm, 'teams/q1'), team([['adm@example.com', 'admin']])), false);
await check('team: the owner removes it when sharing ends', deleteDoc(doc(own, 'teams/q1')), true);
await check('project: a new one (no team behind its id) is created', setDoc(doc(stranger, 'projects/q1x'), { owner: 'str', ownerEmail: 'str@example.com', link: 'off', visitors: [], stateVersion: 'v1', title: 'N' }), true);
// A team left without its project (an older app, a half-done deletion): nobody takes it over with a new project.
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(), 'teams/orphan'), team([['rea@example.com', 'admin']]));
});
await check('team: a new project over a team left behind is refused', setDoc(doc(stranger, 'projects/orphan'), { owner: 'str', ownerEmail: 'str@example.com', link: 'off', visitors: [], stateVersion: 'v1', title: 'N' }), false);
await check('team: …so its people stay hidden', getDoc(doc(stranger, 'teams/orphan')), false);

// ---------------------------------------------------------------- D-191: invitations accepted first
// An invited person (in `people`, not in `joined`) reads nothing of the project nor its people; only their
// invitation (the title and the inviter's VERIFIED e-mail). Only they answer – in one write with deleting
// it; the owner or a Správce never accept for anyone. An accepted person may leave.
const P = (list) => ({ people: list.map((x) => x[0]), roles: Object.fromEntries(list) });
const iTeam = [['inv@example.com', 'editor'], ['dec@example.com', 'viewer'], ['acc@example.com', 'editor'], ['adm2@example.com', 'admin'], ['padm@example.com', 'admin'], ['noinv@example.com', 'viewer'], ['twice@example.com', 'viewer']];
const invite = (pid, to, from = 'owner@example.com', over = {}) => ({ pid, to, from, title: 'Smlouva', createdAt: serverTimestamp(), ...over });
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/i1'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: ['acc', 'zz'], stateVersion: 'v1', title: 'Smlouva' });
  await setDoc(doc(db, 'projects/i1/state/v1_0'), { v: 'v1', i: 0, n: 1, data: b(1) });
  await setDoc(doc(db, 'projects/i1/updates/x1'), { u: b(1), by: 'owner' });
  await setDoc(doc(db, 'teams/i1'), { ...P(iTeam), joined: ['acc@example.com', 'adm2@example.com'], declined: [] });
  for (const to of ['inv@example.com', 'dec@example.com', 'padm@example.com', 'twice@example.com']) await setDoc(doc(db, `invites/i1~${to}`), { ...invite('i1', to), createdAt: Timestamp.now() });
  // Left over after the person was removed (a half-done revocation): theirs to clean up.
  await setDoc(doc(db, 'invites/i1~gone@example.com'), { ...invite('i1', 'gone@example.com'), createdAt: Timestamp.now() });
  // Sharing ended halfway: the team is gone, an invitation stayed.
  await setDoc(doc(db, 'projects/i2'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: [], stateVersion: 'v1', title: 'Konec' });
  await setDoc(doc(db, 'invites/i2~inv@example.com'), { ...invite('i2', 'inv@example.com'), createdAt: Timestamp.now() });
});
const inv = ctx('inv', 'inv@example.com');
const dec = ctx('dec', 'dec@example.com');
const acc = ctx('acc', 'acc@example.com');
const adm2 = ctx('adm2', 'adm2@example.com');
const padm = ctx('padm', 'padm@example.com');
const noinv = ctx('noinv', 'noinv@example.com');
const twice = ctx('twice', 'twice@example.com');
const gone = ctx('gone', 'gone@example.com');
const fakeInv = ctx('fakeinv', 'inv@example.com', false);
let lnkDb = null;
const lnkV = () => (lnkDb ??= ctx('lnk', 'lnk@example.com'));
const answer = (db, pid, email, field, more = (_b) => undefined) => {
  const bt = writeBatch(db);
  bt.update(doc(db, `teams/${pid}`), { [field]: arrayUnion(email) });
  bt.delete(doc(db, `invites/${pid}~${email}`));
  more(bt);
  return bt.commit();
};

// Before accepting: nothing of the project, nothing of its people.
await check('D-191 invited: reads no project document', getDoc(doc(inv, 'projects/i1')), false);
await check('D-191 invited: reads no snapshot', getDoc(doc(inv, 'projects/i1/state/v1_0')), false);
await check('D-191 invited: reads no updates', getDocs(collection(inv, 'projects/i1/updates')), false);
await check('D-191 invited: reads no team (the other e-mails)', getDoc(doc(inv, 'teams/i1')), false);
await check('D-191 invited: writes no update', setDoc(doc(inv, 'projects/i1/updates/i9'), { u: b(1), by: 'inv' }), false);
await check('D-191 invited: may not add itself to visitors', updateDoc(doc(inv, 'projects/i1'), { visitors: arrayUnion('inv') }), false);
await check('D-191 invited: no presence', setDoc(doc(inv, 'projects/i1/presence/c1'), { uid: 'inv' }), false);
await check('D-191 invited: not found by the people query', getDocs(query(collection(inv, 'teams'), where('people', 'array-contains', 'inv@example.com'))), false);
await check('D-191 invited: reads its invitation', getDoc(doc(inv, 'invites/i1~inv@example.com')), true);
await check('D-191 invited: lists its invitations (at most 50 at a time)', getDocs(query(collection(inv, 'invites'), where('to', '==', 'inv@example.com'), limit(50))), true);
await check('D-191 invited: never more than 50 at a time', getDocs(query(collection(inv, 'invites'), where('to', '==', 'inv@example.com'), limit(51))), false);
await check('D-191 invited: never without a limit', getDocs(query(collection(inv, 'invites'), where('to', '==', 'inv@example.com'))), false);
await check('D-191 invited: never another’s invitations', getDocs(query(collection(inv, 'invites'), where('to', '==', 'dec@example.com'), limit(50))), false);
await check('D-191 invited: never deletes another’s invitation', deleteDoc(doc(inv, 'invites/i1~dec@example.com')), false);
await check('D-191 invited: never all invitations', getDocs(collection(inv, 'invites')), false);
await check('D-191 unverified: never the invitation of its address', getDocs(query(collection(fakeInv, 'invites'), where('to', '==', 'inv@example.com'))), false);
await check('D-191 a stranger: reads no invitation', getDoc(doc(stranger, 'invites/i1~inv@example.com')), false);
await check('D-191 the owner: reads an invitation of the project', getDoc(doc(own, 'invites/i1~inv@example.com')), true);
await check('D-191 an accepted Správce: reads it', getDoc(doc(adm2, 'invites/i1~inv@example.com')), true);
await check('D-191 a Správce not accepted yet: reads nothing', getDoc(doc(padm, 'invites/i1~inv@example.com')), false);
await check('D-191 an accepted editor: no invitation', getDoc(doc(acc, 'invites/i1~inv@example.com')), false);

// Nobody accepts for anyone.
await check('D-191 the owner may not accept for someone', updateDoc(doc(own, 'teams/i1'), { joined: arrayUnion('inv@example.com') }), false);
await check('D-191 the owner may not accept for someone (with the invitation)', answer(own, 'i1', 'inv@example.com', 'joined'), false);
await check('D-191 an accepted Správce may not accept for someone', answer(adm2, 'i1', 'inv@example.com', 'joined'), false);
await check('D-191 the owner may not decline for someone', updateDoc(doc(own, 'teams/i1'), { declined: arrayUnion('inv@example.com') }), false);
await check('D-191 a stranger may not accept for someone', answer(stranger, 'i1', 'inv@example.com', 'joined'), false);
await check('D-191 the invited: not without deleting the invitation', updateDoc(doc(inv, 'teams/i1'), { joined: arrayUnion('inv@example.com') }), false);
await check('D-191 the invited: not for someone else too', (() => {
  const bt = writeBatch(inv);
  bt.update(doc(inv, 'teams/i1'), { joined: arrayUnion('inv@example.com', 'dec@example.com') });
  bt.delete(doc(inv, 'invites/i1~inv@example.com'));
  return bt.commit();
})(), false);
await check('D-191 the invited: not someone else instead', (() => {
  const bt = writeBatch(inv);
  bt.update(doc(inv, 'teams/i1'), { joined: arrayUnion('dec@example.com') });
  bt.delete(doc(inv, 'invites/i1~inv@example.com'));
  return bt.commit();
})(), false);
await check('D-191 the invited: not changing its role at the same time', answer(inv, 'i1', 'inv@example.com', 'joined', (bt) => bt.update(doc(inv, 'teams/i1'), new FieldPath('roles', 'inv@example.com'), 'admin')), false);
await check('D-191 the invited: not both accepted and declined', (() => {
  const bt = writeBatch(inv);
  bt.update(doc(inv, 'teams/i1'), { joined: arrayUnion('inv@example.com'), declined: arrayUnion('inv@example.com') });
  bt.delete(doc(inv, 'invites/i1~inv@example.com'));
  return bt.commit();
})(), false);
await check('D-191 the invited: may not delete the invitation alone (it still waits)', deleteDoc(doc(inv, 'invites/i1~inv@example.com')), false);
await check('D-191 unverified address: accepts nothing', answer(fakeInv, 'i1', 'inv@example.com', 'joined'), false);
await check('D-191 listed without an invitation: may not accept', answer(noinv, 'i1', 'noinv@example.com', 'joined'), false);
// … not even with the team alone (no invitation to delete, so only the existence check stops it)
await check('D-191 listed without an invitation: may not accept (team alone)', updateDoc(doc(noinv, 'teams/i1'), { joined: arrayUnion('noinv@example.com') }), false);
await check('D-191 listed without an invitation: may not decline (team alone)', updateDoc(doc(noinv, 'teams/i1'), { declined: arrayUnion('noinv@example.com') }), false);
await check('D-191 a Správce not accepted yet: manages nothing (the people)', updateDoc(doc(padm, 'teams/i1'), 'people', arrayUnion('x@example.com'), new FieldPath('roles', 'x@example.com'), 'viewer'), false);
await check('D-191 a Správce not accepted yet: manages nothing (the link)', updateDoc(doc(padm, 'projects/i1'), { link: 'view' }), false);
await check('D-191 a Správce not accepted yet: revokes nothing', deleteDoc(doc(padm, 'invites/i1~inv@example.com')), false);

// Inviting: the inviter's own verified e-mail, the invitation's id, nothing else in it; together with the team.
const addAndInvite = (db, email, inv0, id = `i1~${email}`) => {
  const bt = writeBatch(db);
  bt.update(doc(db, 'teams/i1'), 'people', arrayUnion(email), new FieldPath('roles', email), 'viewer');
  bt.set(doc(db, `invites/${id}`), inv0);
  return bt.commit();
};
await check('D-191 invite: a forged inviter e-mail is refused', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'owner@example.com')), false);
await check('D-191 invite: an id not of its person is refused', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'adm2@example.com'), 'i1~other@example.com'), false);
await check('D-191 invite: nothing else in it', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'adm2@example.com', { role: 'admin' })), false);
await check('D-191 invite: a time of its own choosing is refused', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'adm2@example.com', { createdAt: Timestamp.fromMillis(1) })), false);
await check('D-191 invite: a title over 200 characters is refused', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'adm2@example.com', { title: 'x'.repeat(201) })), false);
await check('D-191 invite: never for someone who accepted already', setDoc(doc(own, 'invites/i1~acc@example.com'), invite('i1', 'acc@example.com', 'owner@example.com')), false);
await check('D-191 invite: never for someone not listed', setDoc(doc(adm2, 'invites/i1~n2@example.com'), invite('i1', 'n2@example.com', 'adm2@example.com')), false);
await check('D-191 invite: a stranger invites to nobody’s project', setDoc(doc(stranger, 'invites/i1~inv2@example.com'), invite('i1', 'inv2@example.com', 'str@example.com')), false);
await check('D-191 invite: a Správce not accepted yet invites nobody', addAndInvite(padm, 'n3@example.com', invite('i1', 'n3@example.com', 'padm@example.com')), false);
await check('D-191 invite: an accepted Správce invites with its own e-mail', addAndInvite(adm2, 'n1@example.com', invite('i1', 'n1@example.com', 'adm2@example.com')), true);
await check('D-191 invite: never changed afterwards', updateDoc(doc(adm2, 'invites/i1~n1@example.com'), { from: 'owner@example.com' }), false);
await check('D-191 invite: never written over', setDoc(doc(own, 'invites/i1~n1@example.com'), invite('i1', 'n1@example.com', 'owner@example.com')), false);

// Answering.
await check('D-191 the invited: accepts (team + its invitation, one write)', answer(inv, 'i1', 'inv@example.com', 'joined'), true);
await check('D-191 accepted: reads the project', getDoc(doc(inv, 'projects/i1')), true);
await check('D-191 accepted: reads the snapshot', getDoc(doc(inv, 'projects/i1/state/v1_0')), true);
await check('D-191 accepted: reads the team', getDoc(doc(inv, 'teams/i1')), true);
await check('D-191 accepted: an editor writes an update', setDoc(doc(inv, 'projects/i1/updates/i2'), { u: b(1), by: 'inv' }), true);
await check('D-191 accepted: listed in Sdíleno se mnou', getDocs(query(collection(inv, 'teams'), where('joined', 'array-contains', 'inv@example.com'))), true);
await check('D-191 accepted: not twice', answer(inv, 'i1', 'inv@example.com', 'joined'), false);
await check('D-191 the invited: declines (one write)', answer(dec, 'i1', 'dec@example.com', 'declined'), true);
await check('D-191 declined: reads no project', getDoc(doc(dec, 'projects/i1')), false);
await check('D-191 declined: reads no team', getDoc(doc(dec, 'teams/i1')), false);
await check('D-191 declined: accepts nothing afterwards', answer(dec, 'i1', 'dec@example.com', 'joined'), false);
// The owner invites again a person who declined: only removing them from `declined`, with a new invitation.
await check('D-191 the owner may not move a declined person to joined', updateDoc(doc(own, 'teams/i1'), { declined: arrayRemove('dec@example.com'), joined: arrayUnion('dec@example.com') }), false);
await check('D-191 the owner invites again (declined -> invited)', (() => {
  const bt = writeBatch(own);
  bt.update(doc(own, 'teams/i1'), { declined: arrayRemove('dec@example.com') });
  bt.set(doc(own, 'invites/i1~dec@example.com'), invite('i1', 'dec@example.com', 'owner@example.com'));
  return bt.commit();
})(), true);
await check('D-191 a waiting invitation is never written over', setDoc(doc(own, 'invites/i1~twice@example.com'), invite('i1', 'twice@example.com', 'owner@example.com')), false);
await check('D-191 invited again: accepts', answer(dec, 'i1', 'dec@example.com', 'joined'), true);

// Revoking: the owner removes a waiting person with their invitation; then nothing to accept.
await check('D-191 the owner revokes (removed + its invitation)', (() => {
  const bt = writeBatch(own);
  const rest = iTeam.filter((x) => x[0] !== 'twice@example.com').map((x) => x[0]).concat(['n1@example.com']);
  bt.update(doc(own, 'teams/i1'), { people: rest, roles: Object.fromEntries([...iTeam.filter((x) => x[0] !== 'twice@example.com'), ['n1@example.com', 'viewer']]) });
  bt.delete(doc(own, 'invites/i1~twice@example.com'));
  return bt.commit();
})(), true);
await check('D-191 revoked: accepts nothing', answer(twice, 'i1', 'twice@example.com', 'joined'), false);
await check('D-191 a person removed: cleans up an invitation left over', deleteDoc(doc(gone, 'invites/i1~gone@example.com')), true);
// Sharing ended halfway (the team removed first, an invitation stayed): it can never be accepted.
// (written as creating the team – an update of a missing team fails as „not found“ before the rules)
await check('D-191 sharing ended: an invitation left over is never accepted', (() => {
  const bt = writeBatch(inv);
  bt.set(doc(inv, 'teams/i2'), { ...P([['inv@example.com', 'editor']]), joined: ['inv@example.com'] }, { merge: true });
  bt.delete(doc(inv, 'invites/i2~inv@example.com'));
  return bt.commit();
})(), false);
await check('D-191 sharing ended: …its project is not readable', getDoc(doc(inv, 'projects/i2')), false);
await check('D-191 sharing ended: …the person cleans it up', deleteDoc(doc(inv, 'invites/i2~inv@example.com')), true);

// Leaving: an accepted person removes only themselves (people, roles, joined) – and from visitors.
// The team now: everybody but `twice` (revoked), with n1 (invited by the Správce).
const cur = [...iTeam.filter((x) => x[0] !== 'twice@example.com'), ['n1@example.com', 'viewer']];
const curJoined = ['acc@example.com', 'adm2@example.com', 'inv@example.com', 'dec@example.com'];
const without = (list, e) => list.filter((x) => x[0] !== e);
const leaveWrite = (list, joined) => ({ people: list.map((x) => x[0]), roles: Object.fromEntries(list), joined, updatedAt: serverTimestamp() });
await check('D-191 leaving: never someone else too', updateDoc(doc(acc, 'teams/i1'), leaveWrite(without(without(cur, 'acc@example.com'), 'dec@example.com'), curJoined.filter((e) => e !== 'acc@example.com' && e !== 'dec@example.com'))), false);
await check('D-191 leaving: never a role changed', updateDoc(doc(acc, 'teams/i1'), leaveWrite(without(cur, 'acc@example.com').map((x) => (x[0] === 'inv@example.com' ? [x[0], 'admin'] : x)), curJoined.filter((e) => e !== 'acc@example.com'))), false);
await check('D-191 leaving: an invited person may not „leave“ into nothing', updateDoc(doc(noinv, 'teams/i1'), leaveWrite(without(cur, 'noinv@example.com'), curJoined)), false);
await check('D-191 leaving: an accepted person leaves', updateDoc(doc(acc, 'teams/i1'), leaveWrite(without(cur, 'acc@example.com'), curJoined.filter((e) => e !== 'acc@example.com'))), true);
await check('D-191 left: reads no project', getDoc(doc(acc, 'projects/i1/state/v1_0')), false);
await check('D-191 left: may not remove someone else from visitors', updateDoc(doc(acc, 'projects/i1'), { visitors: [] }), false);
await check('D-191 left: removes itself from visitors', updateDoc(doc(acc, 'projects/i1'), { visitors: arrayRemove('acc') }), true);

// A Správce invites again a person who declined (with the invitation), never moves them to joined.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/i4'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'view', visitors: [], stateVersion: 'v1', title: 'S' });
  await setDoc(doc(db, 'projects/i4/state/v1_0'), { v: 'v1', i: 0, n: 1, data: b(1) });
  await setDoc(doc(db, 'teams/i4'), { ...P([['adm2@example.com', 'admin'], ['dec@example.com', 'viewer'], ['inv@example.com', 'editor']]), joined: ['adm2@example.com'], declined: ['dec@example.com'] });
  await setDoc(doc(db, 'invites/i4~inv@example.com'), { ...invite('i4', 'inv@example.com'), createdAt: Timestamp.now() });
  await setDoc(doc(db, 'invites/i4~gh~x@example.com'), { ...invite('i4', 'gh~x@example.com'), createdAt: Timestamp.now() });
});
await check('D-191 a Správce may not move a declined person to joined', updateDoc(doc(adm2, 'teams/i4'), { declined: [], joined: ['adm2@example.com', 'dec@example.com'] }), false);
await check('D-191 a declined person is invited again only out of declined', setDoc(doc(adm2, 'invites/i4~dec@example.com'), invite('i4', 'dec@example.com', 'adm2@example.com')), false);
await check('D-191 a Správce invites a declined person again', (() => {
  const bt = writeBatch(adm2);
  bt.update(doc(adm2, 'teams/i4'), { declined: arrayRemove('dec@example.com') });
  bt.set(doc(adm2, 'invites/i4~dec@example.com'), invite('i4', 'dec@example.com', 'adm2@example.com'));
  return bt.commit();
})(), true);
// Invited, and the link is on: the document for the question, the content only after confirming.
await check('D-191 invited + link: the document (the question)', getDoc(doc(inv, 'projects/i4')), true);
await check('D-191 invited + link: no snapshot before confirming', getDoc(doc(inv, 'projects/i4/state/v1_0')), false);
await check('D-191 invited + link: the team stays hidden', getDoc(doc(inv, 'teams/i4')), false);
// A project id with the separator: an invitation's id must name exactly one project and one person.
await check('D-191 invite: never for a project id with „~“', setDoc(doc(own, 'invites/i4~gh~y@example.com'), invite('i4~gh', 'y@example.com', 'owner@example.com')), false);
// The owner never removes its verified e-mail.
await check('D-191 owner e-mail: never removed', updateDoc(doc(own, 'projects/i4'), { ownerEmail: deleteField() }), false);
await check('D-191 owner e-mail: never emptied', updateDoc(doc(own, 'projects/i4'), { ownerEmail: '' }), false);
// A Správce not accepted yet: not even an editor's rename.
await check('D-191 a Správce not accepted yet: no rename', updateDoc(doc(padm, 'projects/i1'), { title: 'X' }), false);

// visitors: only each account itself (D-191) – the owner never adds anyone, a link holder never removes others.
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(), 'projects/v1'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'edit', visitors: ['a', 'b'], stateVersion: 'v1', title: 'V' });
});
await check('D-191 visitors: a new project never with anyone in them', setDoc(doc(own, 'projects/v2'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: ['victim'], stateVersion: '', title: 'N' }), false);
await check('D-191 visitors: the owner never adds anyone', updateDoc(doc(own, 'projects/v1'), { visitors: arrayUnion('victim') }), false);
await check('D-191 visitors: …not with another change either', updateDoc(doc(own, 'projects/v1'), { visitors: ['a', 'b', 'victim'], title: 'Smlouva' }), false);
await check('D-191 visitors: the owner removes someone', updateDoc(doc(own, 'projects/v1'), { visitors: ['a', 'b'].filter((x) => x !== 'b') }), true);
await check('D-191 visitors: a link holder never removes the others while adding itself', updateDoc(doc(lnkV(), 'projects/v1'), { visitors: ['lnk'] }), false);
await check('D-191 visitors: a link holder adds itself, the others kept', updateDoc(doc(lnkV(), 'projects/v1'), { visitors: arrayUnion('lnk') }), true);

// The rules' document reads per request (10 per operation, 20 per batch – the same document counts once):
// 50 people invited in one write (Přidat lidi z jiného projektu), 50 waiting invitations deleted in one
// (ending sharing), 10 invited by an accepted Správce.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/m1'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: [], stateVersion: 'v1', title: 'M' });
  await setDoc(doc(db, 'projects/m2'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'off', visitors: [], stateVersion: 'v1', title: 'M2' });
  await setDoc(doc(db, 'teams/m2'), { ...P([['adm2@example.com', 'admin']]), joined: ['adm2@example.com'] });
});
const fifty = Array.from({ length: 50 }, (_, i) => [`m${i}@example.com`, 'viewer']);
await check('D-191 limits: 50 invited in one write', (() => {
  const bt = writeBatch(own);
  bt.set(doc(own, 'teams/m1'), { ...P(fifty), joined: [], declined: [], updatedAt: serverTimestamp() });
  for (const [e] of fifty) bt.set(doc(own, `invites/m1~${e}`), invite('m1', e, 'owner@example.com'));
  return bt.commit();
})(), true);
await check('D-191 limits: 50 waiting invitations deleted in one write', (() => {
  const bt = writeBatch(own);
  for (const [e] of fifty) bt.delete(doc(own, `invites/m1~${e}`));
  return bt.commit();
})(), true);
const ten = Array.from({ length: 10 }, (_, i) => [`s${i}@example.com`, 'editor']);
await check('D-191 limits: an accepted Správce invites 10 in one write', (() => {
  const bt = writeBatch(adm2);
  bt.set(doc(adm2, 'teams/m2'), { ...P([['adm2@example.com', 'admin'], ...ten]), joined: ['adm2@example.com'], declined: [], updatedAt: serverTimestamp() });
  for (const [e] of ten) bt.set(doc(adm2, `invites/m2~${e}`), invite('m2', e, 'adm2@example.com'));
  return bt.commit();
})(), true);

// ---------------------------------------------------------------- D-191: a link opened only after confirming
// The project document (title, the owner's verified e-mail) is read for the question; the content only
// once the account added itself to `visitors` (the confirmed opening).
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'projects/l1'), { owner: 'owner', ownerEmail: 'owner@example.com', link: 'edit', visitors: [], stateVersion: 'v1', title: 'Odkaz' });
  await setDoc(doc(db, 'projects/l1/state/v1_0'), { v: 'v1', i: 0, n: 1, data: b(1) });
});
const lnk = lnkV();
await check('D-191 the owner: a new team never with anyone accepted', setDoc(doc(own, 'teams/l1'), { ...P([['a@example.com', 'viewer']]), joined: ['a@example.com'] }), false);
await check('D-191 the owner: …nor declined', setDoc(doc(own, 'teams/l1'), { ...P([['a@example.com', 'viewer']]), declined: ['a@example.com'] }), false);
await check('D-191 link: the document is read for the question', getDoc(doc(lnk, 'projects/l1')), true);
await check('D-191 link: no snapshot before confirming', getDoc(doc(lnk, 'projects/l1/state/v1_0')), false);
await check('D-191 link: no updates before confirming', getDocs(collection(lnk, 'projects/l1/updates')), false);
await check('D-191 link: writes no update before confirming', setDoc(doc(lnk, 'projects/l1/updates/l1'), { u: b(1), by: 'lnk' }), false);
await check('D-191 link: no presence before confirming', setDoc(doc(lnk, 'projects/l1/presence/c1'), { uid: 'lnk' }), false);
await check('D-191 link: no bookkeeping before confirming', updateDoc(doc(lnk, 'projects/l1'), { updatedAt: serverTimestamp() }), false);
await check('D-191 link: may not add someone else to visitors', updateDoc(doc(lnk, 'projects/l1'), { visitors: arrayUnion('other') }), false);
await check('D-191 link: confirming = adding itself to visitors', updateDoc(doc(lnk, 'projects/l1'), { visitors: arrayUnion('lnk') }), true);
await check('D-191 link: after confirming reads the snapshot', getDoc(doc(lnk, 'projects/l1/state/v1_0')), true);
await check('D-191 link: after confirming writes an update', setDoc(doc(lnk, 'projects/l1/updates/l2'), { u: b(1), by: 'lnk' }), true);
await check('D-191 link: an editor never changes the owner’s e-mail', updateDoc(doc(lnk, 'projects/l1'), { ownerEmail: 'lnk@example.com' }), false);
await check('D-191 owner e-mail: the owner never sets another’s', updateDoc(doc(own, 'projects/l1'), { ownerEmail: 'boss@example.com' }), false);
await check('D-191 owner e-mail: the owner writes its own', updateDoc(doc(own, 'projects/l1'), { ownerEmail: 'owner@example.com', updatedAt: serverTimestamp() }), true);
await check('D-191 owner e-mail: a new project with another’s is refused', setDoc(doc(stranger, 'projects/l2'), { owner: 'str', ownerEmail: 'boss@example.com', link: 'off', visitors: [], stateVersion: '', title: 'N' }), false);
await check('D-191 owner e-mail: a new project without it is refused', setDoc(doc(stranger, 'projects/l3'), { owner: 'str', link: 'off', visitors: [], stateVersion: '', title: 'N' }), false);

// Notification marks of an account (#357, D-182): only the account itself.
{
  const me = ctx('nme');
  const other = ctx('noth');
  const marks = { p: { 'p:abc': { r: 5, m: 'all', t: 6 } } };
  await check('notify: the account writes its own marks', setDoc(doc(me, 'notifyState/nme'), marks), true);
  await check('notify: … and reads them', getDoc(doc(me, 'notifyState/nme')), true);
  await check('notify: another account may not read them', getDoc(doc(other, 'notifyState/nme')), false);
  await check('notify: … nor write them', setDoc(doc(other, 'notifyState/nme'), marks), false);
  await check('notify: an unverified account may not write', setDoc(doc(ctx('nme', 'nme@example.com', false), 'notifyState/nme'), marks), false);
  await check('notify: signed out = nothing', getDoc(doc(env.unauthenticatedContext().firestore(), 'notifyState/nme')), false);
  await check('notify: nothing but the marks', setDoc(doc(me, 'notifyState/nme'), { ...marks, extra: 1 }), false);
  await check('notify: the marks are a map', setDoc(doc(me, 'notifyState/nme'), { p: 'x' }), false);
  const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`p:${i}`, { r: 1, m: 'all', t: 1 }]));
  await check('notify: at most 500 projects', setDoc(doc(me, 'notifyState/nme'), { p: many }), false);
  await check('notify: an unverified account may not read', getDoc(doc(ctx('nme', 'nme@example.com', false), 'notifyState/nme')), false);
  await check('notify: another account may not delete them', deleteDoc(doc(other, 'notifyState/nme')), false);
  await check('notify: nobody lists the accounts’ marks', getDocs(collection(me, 'notifyState')), false);
  await check('notify: the account deletes its marks', deleteDoc(doc(me, 'notifyState/nme')), true);
}

await env.cleanup();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
