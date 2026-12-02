/**
 * In-memory stand-in for src/cloud/firebase.ts (Firestore only), bundled instead of it for the
 * `firestore-*` suites (tests/run.mjs). It implements just the calls src/cloud/firestore.ts makes, with
 * the access rules of firestore.rules that matter for the tests: a read the rules would deny fails with
 * `permission-denied` (also for a document that does not exist – rules read `resource.data`).
 */
type Data = Record<string, unknown>;
type Ref = { path: string; id: string };
type Where = { f: string; op: string; v: unknown };
type Col = { col: string; where?: Where };
type Op = { op: 'set' | 'update' | 'delete'; ref: Ref; d?: Data };

/** All documents by path ("projects/p1/updates/x"). */
export const store = new Map<string, Data>();
/** Paths whose `get` is denied besides the rule below. */
export const denyRead = new Set<string>();
/** The signed-in account (request.auth.uid). */
export const auth = { uid: 'u1' };
/**
 * firestore.rules `allow get` of projects/{pid}: owner, or a link 'view' / 'edit'. It reads
 * `resource.data`, so a project that does not exist is denied too (not "not found").
 */
/** The published rules: `getMissing` = a project that does not exist may be read (firestore.rules now). */
export const rules = { getMissing: false };
const denied = (path: string) => {
  if (denyRead.has(path)) return true;
  const d = store.get(path);
  if (/^projects\/[^/]+$/.test(path)) return !d ? !rules.getMissing : !(d.owner === auth.uid || d.link === 'view' || d.link === 'edit');
  return false;
};
/** Paths whose `get` fails like a lost connection (code `unavailable`). */
export const unavailable = new Set<string>();
/** Runs once before the next getDocFromServer is answered (another writer acting in between). */
export const afterGetFromServer: { fn: (() => void) | null } = { fn: null };
/** deleteDoc waits for this promise (a write held up by the network). */
export const gates: { deleteDoc: Promise<void> | null } = { deleteDoc: null };
/** Queries (getDocs) fail like a lost connection while on. */
export const failList = { on: false };
/** Number of reads per kind (tests check the extra reads). */
export const reads = { get: 0, list: 0 };

const listeners = new Set<{ col: string; fn: (s: unknown) => void }>();
let auto = 0;
const parent = (p: string) => p.slice(0, p.lastIndexOf('/'));
const ref = (path: string): Ref => ({ path, id: path.slice(path.lastIndexOf('/') + 1) });
const snap = (path: string) => ({ id: ref(path).id, ref: ref(path), data: () => store.get(path) ?? {}, exists: () => store.has(path) });
const children = (col: string) => [...store.keys()].filter((k) => parent(k) === col).sort().map(snap);
const qsnap = (col: string, added: string[]) => {
  const docs = children(col);
  return { docs, size: docs.length, metadata: { fromCache: false }, docChanges: () => added.map((p) => ({ type: 'added', doc: snap(p) })) };
};
const fail = (code: string, message: string) => Object.assign(new Error(message), { code, name: 'FirebaseError' });

function apply(ops: Op[]) {
  const added: string[] = [];
  for (const { op, ref: r, d } of ops) {
    if (op === 'delete') store.delete(r.path);
    else if (op === 'update') {
      if (!store.has(r.path)) throw fail('not-found', 'No document to update');
      store.set(r.path, { ...store.get(r.path), ...d });
    } else {
      if (!store.has(r.path)) added.push(r.path);
      store.set(r.path, { ...d });
    }
  }
  for (const l of [...listeners]) {
    const mine = added.filter((p) => parent(p) === l.col);
    if (mine.length) l.fn(qsnap(l.col, mine));
  }
}

const matches = (d: Data, w?: Where) => {
  if (!w) return true;
  const x = d[w.f];
  if (w.op === 'array-contains') return Array.isArray(x) && x.includes(w.v);
  if (w.op === '!=') return x !== w.v;
  return x === w.v;
};

const F = {
  collection: (_db: unknown, ...p: string[]): Col => ({ col: p.join('/') }),
  doc: (a: unknown, ...p: string[]): Ref => ref(p.length ? p.join('/') : `${(a as Col).col}/auto${++auto}`),
  documentId: () => '__name__',
  where: (f: string, op: string, v: unknown): Where => ({ f, op, v }),
  query: (c: Col, w: Where): Col => ({ col: c.col, where: w }),
  getDoc: async (r: Ref) => {
    reads.get++;
    if (unavailable.has(r.path)) throw fail('unavailable', 'Failed to get document because the client is offline.');
    if (denied(r.path)) throw fail('permission-denied', 'Missing or insufficient permissions.');
    return snap(r.path);
  },
  getDocFromServer: async (r: Ref) => {
    const hook = afterGetFromServer.fn;
    afterGetFromServer.fn = null;
    hook?.();
    if (denied(r.path)) throw fail('permission-denied', 'Missing or insufficient permissions.');
    return snap(r.path);
  },
  getDocsFromServer: async (q: Col) => F.getDocs(q),
  getDocs: async (q: Col) => {
    reads.list++;
    if (failList.on) throw fail('unavailable', 'Failed to get documents because the client is offline.');
    const docs = children(q.col).filter((d) => (q.where?.f === '__name__' ? d.id === q.where.v : matches(d.data(), q.where)));
    return { docs, size: docs.length, empty: !docs.length };
  },
  onSnapshot: (c: Col, a: unknown, b?: unknown, _err?: unknown) => {
    const l = { col: c.col, fn: (typeof a === 'function' ? a : b) as (s: unknown) => void };
    listeners.add(l);
    setTimeout(() => listeners.has(l) && l.fn(qsnap(c.col, children(c.col).map((d) => d.ref.path))), 0);
    return () => void listeners.delete(l);
  },
  writeBatch: () => {
    const ops: Op[] = [];
    return {
      set: (r: Ref, d: Data) => void ops.push({ op: 'set', ref: r, d }),
      update: (r: Ref, d: Data) => void ops.push({ op: 'update', ref: r, d }),
      delete: (r: Ref) => void ops.push({ op: 'delete', ref: r }),
      commit: async () => apply(ops),
    };
  },
  /** Reads see the store; writes are applied together when the function returned (as committed). */
  runTransaction: async <T>(_db: unknown, fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const ops: Op[] = [];
    const r = await fn({
      get: async (x: Ref) => snap(x.path),
      update: (x: Ref, d: Data) => void ops.push({ op: 'update', ref: x, d }),
      set: (x: Ref, d: Data) => void ops.push({ op: 'set', ref: x, d }),
      delete: (x: Ref) => void ops.push({ op: 'delete', ref: x }),
    });
    apply(ops);
    return r;
  },
  setDoc: async (r: Ref, d: Data) => apply([{ op: 'set', ref: r, d }]),
  updateDoc: async (r: Ref, d: Data) => apply([{ op: 'update', ref: r, d }]),
  deleteDoc: async (r: Ref) => {
    await gates.deleteDoc;
    apply([{ op: 'delete', ref: r }]);
  },
  serverTimestamp: () => Date.now(),
  arrayUnion: (...v: unknown[]) => v,
  Bytes: { fromUint8Array: (u: Uint8Array) => ({ toUint8Array: () => u }) },
};

export const bytes = (u: Uint8Array) => F.Bytes.fromUint8Array(u);
export const firebase = async () => ({ db: {}, auth: {}, A: {}, F });
