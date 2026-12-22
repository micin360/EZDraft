// firestore.rules against the Firestore emulator (needs Java): `npm run test:rules`. Not part of
// `npm test` – the in-memory fake there does not run the rules language. D-083 (parts of large updates),
// the update log and the snapshot chunks; what the app writes must pass, what a hostile editor writes not.
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Bytes, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore';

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
  await setDoc(doc(db, 'projects/p1'), { owner: 'owner', link: 'edit', visitors: [], stateVersion: 'v1', title: 'T' });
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
await check('owner: creates a project being created', setDoc(doc(own, 'projects/p3'), { owner: 'owner', link: 'off', visitors: [], stateVersion: '', creating: true, title: 'N' }), true);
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
  await setDoc(doc(db, 'teams/q1'), { people: ['adm@example.com', 'edi@example.com', 'rea@example.com'], roles: { 'adm@example.com': 'admin', 'edi@example.com': 'editor', 'rea@example.com': 'viewer' } });
  await setDoc(doc(db, 'projects/q3'), { owner: 'owner', link: 'view', visitors: [], stateVersion: 'v1', title: 'L' });
  await setDoc(doc(db, 'teams/q3'), { people: ['rea@example.com'], roles: { 'rea@example.com': 'viewer' } });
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
await check('team: listed by e-mail (Sdíleno se mnou)', getDocs(query(collection(rea, 'teams'), where('people', 'array-contains', 'rea@example.com'))), true);
await check('team: not by someone else’s e-mail', getDocs(query(collection(rea, 'teams'), where('people', 'array-contains', 'edi@example.com'))), false);
await check('team: not in other letter case', getDocs(query(collection(rea, 'teams'), where('people', 'array-contains', 'REA@example.com'))), false);
await check('team: unverified may not list', getDocs(query(collection(fake, 'teams'), where('people', 'array-contains', 'edi@example.com'))), false);
await check('project: the people query on projects is gone', getDocs(query(collection(rea, 'projects'), where('people', 'array-contains', 'rea@example.com'))), false);
await check('people: unverified may not add itself to visitors (link off)', updateDoc(doc(fake, 'projects/q1'), { visitors: ['old', 'fake'] }), false);
await check('people: an editor writes an update', setDoc(doc(edi, 'projects/q1/updates/e1'), { u: b(2), by: 'edi' }), true);
await check('people: a viewer writes no update', setDoc(doc(rea, 'projects/q1/updates/r1'), { u: b(2), by: 'rea' }), false);
await check('people: unverified writes no update', setDoc(doc(fake, 'projects/q1/updates/f1'), { u: b(2), by: 'fake' }), false);
await check('people: an editor keeps the bookkeeping', updateDoc(doc(edi, 'projects/q1'), { updatedAt: serverTimestamp() }), true);
await check('people: a viewer adds itself to visitors', updateDoc(doc(rea, 'projects/q1'), { visitors: ['old', 'rea'] }), true);
await check('people: a viewer writes no version', updateDoc(doc(rea, 'projects/q1'), { stateVersion: 'v9' }), false);
await check('people: a viewer writes no snapshot', setDoc(doc(rea, 'projects/q1/state/v9_0'), { v: 'v9', i: 0, n: 1, data: b(1) }), false);
const team = (list, extra = {}) => ({ people: list.map((x) => x[0]), roles: Object.fromEntries(list), ...extra });
await check('people: an editor may not change people', updateDoc(doc(edi, 'teams/q1'), team([['adm@example.com', 'admin'], ['edi@example.com', 'admin'], ['rea@example.com', 'viewer']])), false);
await check('people: an editor may not switch the link', updateDoc(doc(edi, 'projects/q1'), { link: 'edit' }), false);
await check('people: a Správce adds a person', setDoc(doc(adm, 'teams/q1'), team([['adm@example.com', 'admin'], ['edi@example.com', 'editor'], ['rea@example.com', 'viewer'], ['new@example.com', 'viewer']], { updatedAt: serverTimestamp() })), true);
await check('people: a Správce switches the link', updateDoc(doc(adm, 'projects/q1'), { link: 'view' }), true);
await check('people: a Správce renames like an editor (D-120, plan #347)', updateDoc(doc(adm, 'projects/q1'), { title: 'X' }), true);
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
await check('project: a new one (no team behind its id) is created', setDoc(doc(stranger, 'projects/q1x'), { owner: 'str', link: 'off', visitors: [], stateVersion: 'v1', title: 'N' }), true);
// A team left without its project (an older app, a half-done deletion): nobody takes it over with a new project.
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(), 'teams/orphan'), team([['rea@example.com', 'admin']]));
});
await check('team: a new project over a team left behind is refused', setDoc(doc(stranger, 'projects/orphan'), { owner: 'str', link: 'off', visitors: [], stateVersion: 'v1', title: 'N' }), false);
await check('team: …so its people stay hidden', getDoc(doc(stranger, 'teams/orphan')), false);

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
