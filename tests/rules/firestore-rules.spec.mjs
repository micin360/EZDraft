// firestore.rules against the Firestore emulator (needs Java): `npm run test:rules`. Not part of
// `npm test` – the in-memory fake there does not run the rules language. D-083 (parts of large updates),
// the update log and the snapshot chunks; what the app writes must pass, what a hostile editor writes not.
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Bytes, deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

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
const ed = env.authenticatedContext('ed').firestore();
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
const own = env.authenticatedContext('owner').firestore();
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

await env.cleanup();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
