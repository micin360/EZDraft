// Hub badge „Otevřeno v jiném okně“ (#55): which Drive projects another window of this device edits now,
// read from the edit locks of D-071 with one query (`ProjectLocks.editedElsewhere`). In-memory Web Locks
// and BroadcastChannel (tests/fakes/locks.ts) – several "windows" in one process.
import './offline-setup';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { lockName, ProjectLocks, type LockApi } from '../src/local/projectlock';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const sorted = (s: Set<string>) => [...s].sort();

const hub = new FakeLockHub();
const bus = new FakeBusHub();
const win = (id: string) => new ProjectLocks(hub.client(id), bus.client(id));
const a = win('a');
const b = win('b');

eq('nobody edits anything: no badge', sorted(await b.editedElsewhere()), []);

eq('window A takes the edit lock of a Drive project', await a.acquire('drive:f1'), true);
eq('window B: the project is edited elsewhere', sorted(await b.editedElsewhere()), ['drive:f1']);
eq('window A: its own project is not „elsewhere“', sorted(await a.editedElsewhere()), []);

// The short lock (snapshot delivery, opening) and the outbox / backup locks are not edit locks.
let inside: string[] = [];
await a.withIo('drive:f2', async () => {
  inside = sorted(await b.editedElsewhere());
});
eq('a short io lock is not an edit lock', inside, ['drive:f1']);

await b.acquire('drive:f3');
eq('window A sees the project B edits, not its own', sorted(await a.editedElsewhere()), ['drive:f3']);
eq('window B sees the project A edits, not its own', sorted(await b.editedElsewhere()), ['drive:f1']);

a.release('drive:f1');
await new Promise((r) => setTimeout(r, 0)); // the lock is let go a moment later (as in a browser)
eq('window A released it: no badge in B any more', sorted(await b.editedElsewhere()), []);

hub.crash('b');
eq('window B closed / crashed: its project is free', sorted(await a.editedElsewhere()), []);

// A third window keeps a project while two others look.
const c = win('c');
const d = win('d');
await c.acquire('drive:x y');
eq('a key with any characters comes back whole', sorted(await d.editedElsewhere()), ['drive:x y']);

// Without Web Locks / BroadcastChannel (D-071: every window edits): never a badge.
eq('no lock API: empty', sorted(await new ProjectLocks(null, bus.client('e')).editedElsewhere()), []);
eq('no bus: empty', sorted(await new ProjectLocks(hub.client('f'), null).editedElsewhere()), []);

// The query fails: no badge (only a hint – opening checks the lock again).
const broken: LockApi = {
  request: () => Promise.reject(new Error('x')),
  query: () => Promise.reject(new Error('query failed')),
};
eq('query fails: empty, no throw', sorted(await new ProjectLocks(broken, bus.client('g')).editedElsewhere()), []);

// Locks of other names (another app on the origin, a nameless entry) are ignored.
const odd: LockApi = {
  request: () => Promise.resolve(undefined),
  query: async () => ({ held: [{ name: 'other' }, {}, { name: lockName.edit('') }, { name: lockName.io('drive:q') }, { name: lockName.edit('drive:q') }] }),
};
eq('only named edit locks count', sorted(await new ProjectLocks(odd, bus.client('h')).editedElsewhere()), ['drive:q']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
