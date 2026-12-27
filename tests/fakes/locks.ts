// In-memory Web Locks and BroadcastChannel for tests: several "windows" of one device in one Node
// process (Node has no navigator.locks). Exclusive locks only (as used by src/local/projectlock.ts):
// granted FIFO per name, held until the callback's promise settles, `ifAvailable` (callback gets null
// when held or queued), `signal` (abort while waiting -> AbortError), `steal` (granted at once; the
// holder's request ends with AbortError – held back for a frozen tab by `holdLosses`), `query()`, and `crash(id)` –
// a closed / crashed tab: its locks are released, its waiting requests dropped, its held callbacks
// never settle.
import type { LockApi, LockBus } from '../../src/local/projectlock';

type Req = {
  name: string;
  /** Only told by `query()`: shared ones are granted one after another too. */
  mode: 'exclusive' | 'shared';
  client: string;
  cb: (lock: unknown) => unknown;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
};

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

export class FakeLockHub {
  private held = new Map<string, { client: string; token: object; req: Req }>();
  /** Clients whose stolen locks' AbortErrors wait (a frozen tab), until `wakeLosses`. */
  private frozen = new Map<string, (() => void)[]>();
  /** Requests whose lock was stolen: they end with AbortError only (never settle as released). */
  private stolen = new Set<Req>();
  private queue = new Map<string, Req[]>();
  private dead = new Set<string>();
  /** grant / release / abort, in order. */
  log: string[] = [];

  /** Requests waiting for a lock of this name (tests wait for a window to be waiting, not for a time). */
  waiters(name: string): number {
    return this.queue.get(name)?.length ?? 0;
  }

  /** The clients whose requests wait for a lock of this name, in order (e.g. a window watching who edits). */
  waiting(name: string): string[] {
    return (this.queue.get(name) ?? []).map((r) => r.client);
  }

  /** The client holding a lock of this name (undefined = free). */
  holder(name: string): string | undefined {
    return this.held.get(name)?.client;
  }

  client(id: string): LockApi {
    return {
      request: (name, opts, cb) =>
        new Promise((resolve, reject) => {
          const r: Req = { name, mode: opts.mode ?? 'exclusive', client: id, cb, resolve, reject };
          if (this.dead.has(id)) return; // a crashed tab never gets anything
          if (opts.signal?.aborted) return reject(abortError());
          if (opts.steal) {
            const h = this.held.get(name);
            if (h) {
              this.held.delete(name);
              this.stolen.add(h.req);
              this.log.push(`steal ${id} ${name}`);
              const end = () => h.req.reject(abortError());
              const f = this.frozen.get(h.client);
              if (f) f.push(end);
              else end();
            }
            this.grant(r);
            return;
          }
          if (opts.ifAvailable) {
            if (this.held.has(name) || this.queue.get(name)?.length) {
              Promise.resolve()
                .then(() => cb(null))
                .then(resolve, reject);
              return;
            }
            this.grant(r);
            return;
          }
          if (!this.queue.has(name)) this.queue.set(name, []);
          this.queue.get(name)!.push(r);
          opts.signal?.addEventListener('abort', () => {
            const q = this.queue.get(name) ?? [];
            const i = q.indexOf(r);
            if (i < 0) return; // granted already: no effect
            q.splice(i, 1);
            this.log.push(`abort ${id} ${name}`);
            reject(abortError());
          });
          this.pump(name);
        }),
      query: async () => ({
        held: [...this.held].map(([name, h]) => ({ name, clientId: h.client, mode: h.req.mode })),
        pending: [...this.queue].flatMap(([name, q]) => q.map((r) => ({ name, clientId: r.client, mode: r.mode }))),
      }),
    };
  }

  /** The tab is frozen: the end of its stolen locks' requests waits until `wakeLosses`. */
  holdLosses(id: string) {
    if (!this.frozen.has(id)) this.frozen.set(id, []);
  }

  wakeLosses(id: string) {
    const f = this.frozen.get(id) ?? [];
    this.frozen.delete(id);
    for (const end of f) end();
  }

  /** The tab is gone: its locks released, its waiting requests dropped. */
  crash(id: string) {
    this.dead.add(id);
    for (const [name, q] of this.queue) this.queue.set(name, q.filter((r) => r.client !== id));
    for (const [name, h] of [...this.held]) {
      if (h.client !== id) continue;
      this.held.delete(name);
      this.log.push(`release ${id} ${name}`);
      this.pump(name);
    }
  }

  private grant(r: Req) {
    const token = {};
    this.held.set(r.name, { client: r.client, token, req: r });
    this.log.push(`grant ${r.client} ${r.name}`);
    Promise.resolve()
      .then(() => r.cb({ name: r.name, mode: 'exclusive' }))
      .then(
        (v) => {
          this.free(r.name, token);
          if (!this.stolen.has(r)) r.resolve(v);
        },
        (e) => {
          this.free(r.name, token);
          if (!this.stolen.has(r)) r.reject(e);
        },
      );
  }

  private free(name: string, token: object) {
    const h = this.held.get(name);
    if (h?.token !== token) return; // released by a crash already
    this.held.delete(name);
    this.log.push(`release ${h.client} ${name}`);
    this.pump(name);
  }

  private pump(name: string) {
    if (this.held.has(name)) return;
    const r = this.queue.get(name)?.shift();
    if (r) this.grant(r);
  }
}

/**
 * The locks as a busy window sees them (#706): they are granted at once, the answer reaches the window only after `ms()`
 * – or once the promise it returns is done – (granted meanwhile for the others); `query()` after `queryMs()`. Given up before it came: let go when it arrives, as browsers do.
 */
export function lateAnswers(api: LockApi, ms: () => number | Promise<void>, queryMs = ms): LockApi {
  const wait = async (m: number | Promise<void> = ms()) => void (await (typeof m === 'number' ? new Promise((r) => setTimeout(r, m)) : m));
  return {
    request: (name, { signal, ...opts }, cb) =>
      new Promise((resolve, reject) => {
        const queued = new AbortController();
        let came = false;
        signal?.addEventListener('abort', () => {
          if (came) return;
          queued.abort();
          reject(abortError());
        });
        api
          .request(name, { ...opts, ...(signal ? { signal: queued.signal } : {}) }, async (lock) => {
            await wait();
            if (signal?.aborted) return undefined;
            came = true;
            return cb(lock);
          })
          .then(resolve, reject);
      }),
    query: async () => {
      const q = await api.query();
      await wait(queryMs());
      return q;
    },
  };
}

/** BroadcastChannel between the windows: to every other window, asynchronously, in order, as a copy. */
export class FakeBusHub {
  private listeners = new Map<string, (m: unknown) => void>();
  private muted = new Set<string>();

  client(id: string): LockBus {
    return {
      post: (m) => {
        const copy = JSON.parse(JSON.stringify(m));
        for (const [cid, fn] of this.listeners) {
          if (cid === id || this.muted.has(cid)) continue;
          setTimeout(() => fn(copy), 0);
        }
      },
      listen: (fn) => {
        this.listeners.set(id, fn);
      },
    };
  }

  /** The window gets no messages (frozen / never answers). */
  mute(id: string) {
    this.muted.add(id);
  }

  /** The window gets messages again (woke up). */
  unmute(id: string) {
    this.muted.delete(id);
  }

  crash(id: string) {
    this.listeners.delete(id);
  }
}
