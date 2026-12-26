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
/** The signed-in account (request.auth.uid; `email` = its verified e-mail, '' = none – D-183). */
export const auth = { uid: 'u1', email: '' };
/**
 * firestore.rules `allow get` of projects/{pid}: owner, or a link 'view' / 'edit'. It reads
 * `resource.data`, so a project that does not exist is denied too (not "not found").
 */
/** The published rules: `getMissing` = a project that does not exist may be read (firestore.rules now). */
export const rules = { getMissing: false };
const denied = (path: string) => {
  if (denyRead.has(path)) return true;
  const d = store.get(path);
  // The role by e-mail (D-183): the project's team lists the account's e-mail – and it accepted (D-191).
  const member = (pid: string) => {
    const t = store.get(`teams/${pid}`);
    return !!auth.email && !!(t?.roles as Record<string, unknown> | undefined)?.[auth.email] && Array.isArray(t?.joined) && (t.joined as unknown[]).includes(auth.email);
  };
  if (/^projects\/[^/]+$/.test(path)) return !d ? !rules.getMissing : !(d.owner === auth.uid || d.link === 'view' || d.link === 'edit' || member(path.slice(9)));
  // A team: the owner of its project and the people in it.
  if (/^teams\/[^/]+$/.test(path)) return !(store.get(`projects/${path.slice(6)}`)?.owner === auth.uid || member(path.slice(6)));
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
/** Rules older than D-191: a query by `joined` and of the invitations is refused (permission-denied). */
export const oldRules = { on: false };
/** Number of reads per kind (tests check the extra reads). */
export const reads = { get: 0, list: 0 };

/**
 * Firestore's size limits (#61): off by default (the other suites are unchanged). On: a document over
 * 1 MiB (storage-size formula), a commit over 10 MiB (Bytes counted as base64) or over `commitWrites`
 * fails with `invalid-argument` before anything is written; a second `set` of an `updates` document fails
 * with `permission-denied` (rules: create only).
 */
export const limits = { on: false, docBytes: 1_048_576, commitBytes: 10 * 1_048_576, commitWrites: 500 };
/** Every commit that went through (writes, request bytes, paths) – checked against the limits by tests. */
export const commits: { writes: number; bytes: number; paths: string[] }[] = [];
/**
 * Decides commit #n (from 1, counted while set): 'ok', 'network' (nothing written, connection error),
 * 'after' (written, then reported as a timeout), 'invalid', 'quota', 'denied' (the rules refuse it), 'hang' (neither confirmed nor
 * failed until `held.release()` – then written and confirmed: the SDK kept sending it), 'again' (a transaction: not
 * written, the connection lost at `held.release()` – the SDK runs it again).
 */
export const commitHook: { fn: ((n: number, paths: string[]) => string) | null; n: number } = { fn: null, n: 0 };
export const held: { release: () => void } = { release: () => undefined };
/** Snapshots say they come from the local cache (the device is offline). */
export const cache = { on: false };
/** A new listener of a project's content first gets what the device remembers, the server's answer after this many ms (0 = at once, as the server's). */
export const cachedFirst = { ms: 0 };
/** Ends the listeners of a project's content with this error. */
export const failListeners = (code: string) => [...listeners].forEach((l) => (listeners.delete(l), l.err?.(fail(code, 'The listener ended.'))));

const isBytes = (v: unknown) => !!v && typeof (v as { toUint8Array?: unknown }).toUint8Array === 'function';
const strSize = (x: string) => new TextEncoder().encode(x).length + 1;
const valSize = (v: unknown): number =>
  isBytes(v)
    ? (v as { toUint8Array(): Uint8Array }).toUint8Array().length
    : typeof v === 'string'
      ? strSize(v)
      : typeof v === 'number'
        ? 8
        : v == null || typeof v === 'boolean'
          ? 1
          : Array.isArray(v)
            ? v.reduce((n: number, x) => n + valSize(x), 0)
            : Object.entries(v as Data).reduce((n, [k, x]) => n + strSize(k) + valSize(x), 0);
const nameSize = (path: string) => path.split('/').reduce((n, x) => n + strSize(x), 0) + 16;
/** Firestore's document size (name + fields + 32). */
export const docSize = (path: string, d: Data) => nameSize(path) + valSize(d) + 32;
const wireSize = (d: Data) =>
  Object.entries(d).reduce((n, [k, x]) => n + strSize(k) + (isBytes(x) ? Math.ceil(valSize(x) / 3) * 4 : valSize(x)), 0);

/** Checks a commit before it is applied; returns what happens after applying it. */
function check(ops: Op[]): 'ok' | 'after' | 'hang' | 'again' {
  let how = 'ok';
  if (commitHook.fn) how = commitHook.fn(++commitHook.n, ops.map((o) => o.ref.path));
  if (how === 'network') throw fail('unavailable', 'Failed to get document because the client is offline.');
  if (how === 'invalid') throw fail('invalid-argument', 'Request payload size exceeds the limit: 10485760 bytes.');
  if (how === 'quota') throw fail('resource-exhausted', 'Quota exceeded.');
  if (how === 'denied') throw fail('permission-denied', 'Missing or insufficient permissions.');
  if (limits.on) {
    let bytes = 0;
    for (const o of ops) {
      if (o.op !== 'delete') {
        const after = o.op === 'update' ? { ...store.get(o.ref.path), ...o.d } : (o.d ?? {});
        const size = docSize(o.ref.path, after);
        if (size > limits.docBytes) throw fail('invalid-argument', `Document '${o.ref.path}' cannot be written because its size (${size} bytes) exceeds the maximum allowed size of 1,048,576 bytes.`);
        if (o.op === 'set' && /\/updates\//.test(o.ref.path) && store.has(o.ref.path)) throw fail('permission-denied', 'Missing or insufficient permissions.');
      }
      bytes += nameSize(o.ref.path) + (o.d ? wireSize(o.d) : 0);
    }
    if (ops.length > limits.commitWrites) throw fail('invalid-argument', `maximum ${limits.commitWrites} writes allowed per request`);
    if (bytes > limits.commitBytes) throw fail('invalid-argument', 'Request payload size exceeds the limit: 10485760 bytes.');
    commits.push({ writes: ops.length, bytes, paths: ops.map((o) => o.ref.path) });
  }
  return how === 'after' || how === 'hang' || how === 'again' ? how : 'ok';
}

const listeners = new Set<{ col: string; where?: Where; fn: (s: unknown) => void; err?: (e: unknown) => void }>();
/**
 * firestore.rules `canRead` of a project's content (updates, state, presence) for an account that is not its
 * owner: the link on, or accepted among its people. A project that does not exist: denied.
 */
const contentDenied = (pid: string) => {
  const d = store.get(`projects/${pid}`);
  const t = store.get(`teams/${pid}`);
  const member = !!auth.email && !!(t?.roles as Record<string, unknown> | undefined)?.[auth.email] && Array.isArray(t?.joined) && (t.joined as unknown[]).includes(auth.email);
  return !d || !(d.owner === auth.uid || d.link === 'view' || d.link === 'edit' || member);
};
/**
 * Listeners of one document (onSnapshot of a document reference): told after every write of it; one the
 * rules deny then gets `permission-denied` and ends (as Firestore ends a listener it may no longer serve).
 */
const docListeners = new Set<{ path: string; fn: (s: unknown) => void; err?: (e: unknown) => void }>();
/** Number of live document listeners (tests check that a stopped transport leaves none). */
export const docListening = () => docListeners.size;
/** Every document a listener was started on (in order). */
export const docListened: string[] = [];
const tellDoc = (l: { path: string; fn: (s: unknown) => void; err?: (e: unknown) => void }) => {
  if (!denied(l.path)) return l.fn({ ...snap(l.path), metadata: { fromCache: cache.on } });
  docListeners.delete(l);
  l.err?.(fail('permission-denied', 'Missing or insufficient permissions.'));
};
/** Tells every document listener again (after `cache`, `denyRead` or the store was changed by hand). */
export const tellDocs = () => [...docListeners].forEach(tellDoc);
/** Transactions fail with this code (offline: `unavailable`) – never queued, as in the SDK. */
export const txFail: { code: string | null } = { code: null };
/** A transaction's next attempt waits for this (a slow network); then its function runs. */
export const txGate: { p: Promise<void> | null } = { p: null };
/** Runs once between a transaction's reads and its commit (another writer). */
export const txBetween: { fn: (() => void) | null } = { fn: null };
/**
 * How the server behaves (#597): 'refuse' = the daily limit (429), 'silent' = no answer until `answer()` – a
 * commit already sent is then written, whether or not anybody still waits for it. As in the SDK, a read that gets no
 * answer gives `memory` (what the device remembers) or `unavailable`; it never says `resource-exhausted`.
 */
export const net: { how: 'ok' | 'refuse' | 'silent' | 'down' } = { how: 'ok' };
/** How many times a document was asked for from the server; `vain` = any reading refused during an outage. */
export const serverAsks = { n: 0, vain: 0 };
/**
 * The server can't be reached though the device has its network (#675): reads fail, a commit waits in the SDK until the
 * server is back, and the listeners say their documents come from the device – as the SDK does by itself.
 */
export const outage = (on: boolean) => {
  cache.on = on;
  if (on) net.how = 'down';
  else answer();
  for (const l of [...listeners]) l.fn(qsnap(l.col, [], l.where));
  tellDocs();
};
export const memory = new Map<string, Data>();
let unanswered: (() => void)[] = [];
export const answer = () => {
  net.how = 'ok';
  for (const go of unanswered.splice(0)) go();
};
const server = async (code = 'unavailable') => {
  if (net.how === 'refuse') throw fail(code, 'Quota exceeded.');
  if (net.how === 'down') serverAsks.vain++;
  if (net.how === 'down') throw fail('unavailable', 'Failed to get document because the client is offline.');
  while (net.how === 'silent') await new Promise<void>((r) => unanswered.push(r));
};
const remembered = (path: string) => ({ id: ref(path).id, ref: ref(path), data: () => memory.get(path) ?? {}, exists: () => memory.has(path), metadata: { fromCache: true } });
/** Single documents (getDoc) are answered only after this. */
export const docGate: { p: Promise<void> | null } = { p: null };
/** Queries followed until the server answers them (the account's lists). */
export const asking = new Set<object>();
/** How many times such a list was asked for (answered or not). */
export const asked = { n: 0 };
/** Runs after each document a transaction reads. */
export const afterTxGet: { fn: ((path: string) => void) | null } = { fn: null };
let auto = 0;
/**
 * The SDK's one line of writes (setDoc, updateDoc, deleteDoc, batches), used while `ms` or `gate` is set: each is
 * confirmed `ms` after the one before it, none while `gate` waits (the daily limit). `log` = every write sent.
 */
export const pipe: { ms: number; gate: Promise<void> | null; log: { paths: string[]; at: number; done: number }[] } = { ms: 0, gate: null, log: [] };
let lineEnd: Promise<void> = Promise.resolve();
const slow = () => !!(pipe.ms || pipe.gate); // (otherwise written at once, without a turn of the loop)
const line = async (paths: string[]) => {
  const entry = { paths, at: performance.now(), done: 0 };
  pipe.log.push(entry);
  if (slow()) {
    lineEnd = lineEnd.then(async () => {
      if (pipe.ms) await new Promise((r) => setTimeout(r, pipe.ms));
      await pipe.gate;
    });
    await lineEnd;
  }
  entry.done = performance.now();
};
/** On: listeners of a project's presence are told of changed and deleted documents too (as the real ones are). */
export const livePresence = { on: false };
/** Another device's write. */
export const put = (path: string, d: Data | null) => apply([d ? { op: 'set', ref: ref(path), d } : { op: 'delete', ref: ref(path) }]);
const parent = (p: string) => p.slice(0, p.lastIndexOf('/'));
const ref = (path: string): Ref => ({ path, id: path.slice(path.lastIndexOf('/') + 1) });
const snap = (path: string) => ({ id: ref(path).id, ref: ref(path), data: () => store.get(path) ?? {}, exists: () => store.has(path) });
const children = (col: string) => [...store.keys()].filter((k) => parent(k) === col).sort().map(snap);
const qsnap = (col: string, added: string[], w?: Where) => {
  const docs = children(col).filter((d) => matches(d.data(), w));
  return { docs, size: docs.length, metadata: { fromCache: cache.on }, docChanges: () => added.map((p) => ({ type: 'added', doc: snap(p) })) };
};
const fail = (code: string, message: string) => Object.assign(new Error(message), { code, name: 'FirebaseError' });

/** arrayUnion / arrayRemove: applied to the field as stored (as the server does). */
type ArrayOp = { __array: 'union' | 'remove'; v: unknown[] };
const isArrayOp = (x: unknown): x is ArrayOp => !!x && typeof x === 'object' && '__array' in (x as object);
const resolve = (before: Data | undefined, d: Data): Data => {
  const out: Data = {};
  for (const [k, x] of Object.entries(d)) {
    if (!isArrayOp(x)) out[k] = x;
    else {
      const was = Array.isArray(before?.[k]) ? (before![k] as unknown[]) : [];
      out[k] = x.__array === 'union' ? [...was, ...x.v.filter((y) => !was.includes(y))] : was.filter((y) => !x.v.includes(y));
    }
  }
  return out;
};

function apply(ops: Op[]) {
  const added: string[] = [];
  // The projects whose access a write may change (their document or team) – and who owned them before it.
  const access = new Map<string, unknown>();
  for (const { ref: r } of ops) {
    const pid = /^(?:projects|teams)\/([^/]+)$/.exec(r.path)?.[1];
    if (pid) access.set(pid, store.get(`projects/${pid}`)?.owner);
  }
  // A commit is all or nothing: an update of a missing document fails it before anything is written.
  for (const { op, ref: r } of ops) if (op === 'update' && !store.has(r.path) && !ops.some((o) => o.op === 'set' && o.ref.path === r.path)) throw fail('not-found', 'No document to update');
  for (const { op, ref: r, d } of ops) {
    if (op === 'delete') store.delete(r.path);
    else if (op === 'update') {
      if (!store.has(r.path)) throw fail('not-found', 'No document to update');
      store.set(r.path, { ...store.get(r.path), ...resolve(store.get(r.path), d ?? {}) });
    } else {
      if (!store.has(r.path)) added.push(r.path);
      store.set(r.path, resolve(undefined, d ?? {}));
    }
  }
  for (const l of [...listeners]) {
    const mine = added.filter((p) => parent(p) === l.col && matches(store.get(p) ?? {}, l.where));
    const changed = livePresence.on && l.col.endsWith('/presence') && ops.some((o) => parent(o.ref.path) === l.col);
    if (mine.length || changed) l.fn(qsnap(l.col, mine, l.where));
  }
  const written = new Set(ops.map((o) => o.ref.path));
  for (const l of [...docListeners]) if (written.has(l.path)) tellDoc(l);
  // A listener of a project's content the rules no longer serve (the link switched off, removed, the project
  // deleted) gets `permission-denied` and ends, as Firestore evaluates the rules again when a document they
  // read changes (#566 3). Never the owner's (its project deleted by itself).
  for (const l of [...listeners]) {
    const pid = /^projects\/([^/]+)\//.exec(l.col)?.[1];
    if (!pid || !access.has(pid) || access.get(pid) === auth.uid || !contentDenied(pid)) continue;
    listeners.delete(l);
    l.err?.(fail('permission-denied', 'Missing or insufficient permissions.'));
  }
}

function matches(d: Data, w?: Where) {
  if (!w) return true;
  const x = d[w.f];
  if (w.op === 'array-contains') return Array.isArray(x) && x.includes(w.v);
  if (w.op === '!=') return x !== w.v;
  return x === w.v;
}

const F = {
  collection: (_db: unknown, ...p: string[]): Col => ({ col: p.join('/') }),
  doc: (a: unknown, ...p: string[]): Ref => ref(p.length ? p.join('/') : `${(a as Col).col}/auto${++auto}`),
  waitForPendingWrites: async () => undefined,
  documentId: () => '__name__',
  where: (f: string, op: string, v: unknown): Where => ({ f, op, v }),
  query: (c: Col, w: Where, _limit?: unknown): Col => ({ col: c.col, where: w }),
  limit: (n: number) => ({ limit: n }),
  getDocFromCache: async (r: Ref) => {
    if (!memory.has(r.path)) throw fail('unavailable', 'Failed to get document from cache.');
    return remembered(r.path);
  },
  getDoc: async (r: Ref) => {
    if (net.how === 'refuse' && memory.has(r.path)) return remembered(r.path);
    await server();
    await docGate.p;
    reads.get++;
    if (unavailable.has(r.path)) throw fail('unavailable', 'Failed to get document because the client is offline.');
    if (denied(r.path)) throw fail('permission-denied', 'Missing or insufficient permissions.');
    return snap(r.path);
  },
  getDocFromServer: async (r: Ref) => {
    serverAsks.n++;
    const hook = afterGetFromServer.fn;
    afterGetFromServer.fn = null;
    hook?.();
    // (The SDK's own words when the document is in its cache.)
    if (net.how === 'down' && store.has(r.path)) {
      serverAsks.vain++;
      throw fail('unavailable', 'Failed to get document from server. (However, this document does exist in the local cache. Run again without setting source to "server" to retrieve the cached document.)');
    }
    await server();
    if (unavailable.has(r.path)) throw fail('unavailable', 'Failed to get document because the client is offline.');
    if (denied(r.path)) throw fail('permission-denied', 'Missing or insufficient permissions.');
    return snap(r.path);
  },
  getDocsFromServer: async (q: Col) => F.getDocs(q),
  getDocs: async (q: Col) => {
    await server();
    reads.list++;
    if (failList.on) throw fail('unavailable', 'Failed to get documents because the client is offline.');
    if (oldRules.on && (q.where?.f === 'joined' || q.col === 'invites')) throw fail('permission-denied', 'Missing or insufficient permissions.');
    // firestore.rules (D-191): the teams are listed only by the account's accepted e-mail.
    if (q.col === 'teams' && !(q.where?.f === 'joined' && q.where.op === 'array-contains' && q.where.v === auth.email)) throw fail('permission-denied', 'Missing or insufficient permissions.');
    const docs = children(q.col).filter((d) => (q.where?.f === '__name__' ? d.id === q.where.v : matches(d.data(), q.where)));
    return { docs, size: docs.length, empty: !docs.length };
  },
  onSnapshot: (c: Col | Ref, a: unknown, b?: unknown, e?: unknown) => {
    if ('path' in c) {
      const d = { path: c.path, fn: (typeof a === 'function' ? a : b) as (s: unknown) => void, err: (typeof a === 'function' ? b : e) as ((e: unknown) => void) | undefined };
      docListeners.add(d);
      docListened.push(c.path);
      setTimeout(() => docListeners.has(d) && tellDoc(d), 0);
      return () => void docListeners.delete(d);
    }
    if (c.where && !c.col.includes('/')) {
      // A list of the account: the device's memory at once, then the server's answer.
      const me = {};
      asked.n++;
      asking.add(me);
      const on = b as (s: unknown) => void;
      const ask = async () => {
        const mine = [...memory.keys()].filter((k) => parent(k) === c.col && matches(memory.get(k)!, c.where)).map(remembered);
        if (mine.length && asking.has(me)) on({ docs: mine, metadata: { fromCache: true } });
        await server('resource-exhausted');
        if (!asking.has(me)) return;
        const s = await F.getDocs(c);
        if (asking.has(me)) on({ ...s, metadata: { fromCache: false } });
      };
      setTimeout(() => void ask().catch((x) => asking.delete(me) && (e as (e: unknown) => void)?.(x)), 0);
      return () => void asking.delete(me);
    }
    const l = { col: c.col, where: c.where, fn: (typeof a === 'function' ? a : b) as (s: unknown) => void, err: (typeof a === 'function' ? b : e) as ((e: unknown) => void) | undefined };
    listeners.add(l);
    setTimeout(() => {
      if (!listeners.has(l)) return;
      const s = qsnap(c.col, [], c.where);
      const first = qsnap(c.col, s.docs.map((d) => d.ref.path), c.where);
      if (!cachedFirst.ms) return l.fn(first);
      l.fn({ ...first, metadata: { fromCache: true } });
      setTimeout(() => listeners.has(l) && l.fn(qsnap(c.col, [], c.where)), cachedFirst.ms);
    }, 0);
    return () => void listeners.delete(l);
  },
  writeBatch: () => {
    const ops: Op[] = [];
    return {
      set: (r: Ref, d: Data) => void ops.push({ op: 'set', ref: r, d }),
      update: (r: Ref, d: Data) => void ops.push({ op: 'update', ref: r, d }),
      delete: (r: Ref) => void ops.push({ op: 'delete', ref: r }),
      commit: async () => {
        const how = check(ops);
        if (how === 'hang') await new Promise<void>((r) => (held.release = r));
        while (net.how === 'down') await new Promise<void>((r) => unanswered.push(r));
        if (slow()) await line(ops.map((o) => o.ref.path));
        else line(ops.map((o) => o.ref.path));
        apply(ops);
        if (how === 'after') throw new Error('network timeout – server did not confirm the write');
      },
    };
  },
  /** Reads see the store; writes are applied together when the function returned (as committed). */
  runTransaction: async <T>(_db: unknown, fn: (tx: unknown) => Promise<T>, attempt = 1): Promise<T> => {
    if (txFail.code) throw fail(txFail.code, 'Failed to get document because the client is offline.');
    await txGate.p;
    const ops: Op[] = [];
    // A document read here and changed before the commit: refused, the function runs again (at most 5 times).
    const seen = new Map<string, Data | undefined>();
    const r = await fn({
      get: async (x: Ref) => {
        await server('resource-exhausted');
        seen.set(x.path, store.get(x.path));
        const s = snap(x.path);
        afterTxGet.fn?.(x.path);
        return s;
      },
      update: (x: Ref, d: Data) => void ops.push({ op: 'update', ref: x, d }),
      set: (x: Ref, d: Data) => void ops.push({ op: 'set', ref: x, d }),
      delete: (x: Ref) => void ops.push({ op: 'delete', ref: x }),
    });
    await server('resource-exhausted');
    const between = txBetween.fn;
    txBetween.fn = null;
    between?.();
    if ([...seen].some(([k, d]) => store.get(k) !== d)) {
      if (attempt >= 5) throw fail('aborted', 'The transaction was aborted.');
      return F.runTransaction(_db, fn, attempt + 1);
    }
    // Written without reading (#597): decided by `commitHook` like a batch.
    if ([...seen.values()].every((d) => d === undefined) && ops.length) {
      if (ops.some((o) => o.op === 'delete' && /^(projects|teams)\/[^/]+$/.test(o.ref.path))) await gates.deleteDoc;
      const how = check(ops);
      if (how === 'hang' || how === 'again') await new Promise<void>((r) => (held.release = r));
      if (how === 'again') return F.runTransaction(_db, fn, attempt + 1);
      apply(ops);
      if (how === 'after') throw new Error('network timeout – server did not confirm the write');
      return r;
    }
    apply(ops);
    return r;
  },
  setDoc: async (r: Ref, d: Data) => {
    if (net.how !== 'ok') await server('resource-exhausted');
    if (slow()) await line([r.path]);
    else line([r.path]);
    apply([{ op: 'set', ref: r, d }]);
  },
  updateDoc: async (r: Ref, d: Data) => {
    if (net.how !== 'ok') await server('resource-exhausted');
    if (slow()) await line([r.path]);
    else line([r.path]);
    apply([{ op: 'update', ref: r, d }]);
  },
  deleteDoc: async (r: Ref) => {
    await server('resource-exhausted');
    await gates.deleteDoc;
    if (slow()) await line([r.path]);
    else line([r.path]);
    apply([{ op: 'delete', ref: r }]);
  },
  serverTimestamp: () => Date.now(),
  arrayUnion: (...v: unknown[]): ArrayOp => ({ __array: 'union', v }),
  arrayRemove: (...v: unknown[]): ArrayOp => ({ __array: 'remove', v }),
  Bytes: { fromUint8Array: (u: Uint8Array) => ({ toUint8Array: () => u }) },
};

export const bytes = (u: Uint8Array) => F.Bytes.fromUint8Array(u);
/** Firebase Auth's calls (`firebase/auth`), set by the suite that needs them (tests/firestore-account-test.ts). */
export const authApi: Record<string, unknown> = {
  beforeAuthStateChanged: (_a: unknown, cb: (u: unknown) => unknown) => {
    before.push(cb);
    return () => void before.splice(before.indexOf(cb), 1);
  },
};
const before: ((u: unknown) => unknown)[] = [];
/** As in Firebase, right before `u` becomes the signed-in account (the suite then sets it): it may be refused. */
export async function becomes(u: unknown): Promise<void> {
  for (const cb of [...before]) {
    try {
      await cb(u);
    } catch {
      throw Object.assign(new Error('Login blocked by user-provided method'), { code: 'auth/login-blocked' });
    }
  }
}
/** How many are asked now (none may stay behind). */
export const askedBefore = () => before.length;
/** The Auth instance the calls get (its languageCode and currentUser). */
export const authInstance: Record<string, unknown> = {
  authStateReady: async () => undefined,
  get currentUser() {
    return auth.uid ? { uid: auth.uid } : null;
  },
};
export const firebase = async () => ({ db: {}, auth: authInstance, A: authApi, F });
/** auth.ts asks for the cache to be cleared on sign-out: nothing to clear here. */
export const cacheClears = { n: 0 };
export const requestCacheClear = () => void cacheClears.n++;
