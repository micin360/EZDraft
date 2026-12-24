// A clock the suite moves itself (#597): the app's timers, animation frames and Date.now run on it, so nothing depends
// on how fast the machine is. Before it moves on, everything already under way (promises, the in-memory IndexedDB)
// finishes. Not run by it: work outside timers and the in-memory IndexedDB (crypto.subtle, compression) – it may move on
// before that ends – and `new Date()`, which stays the real one. Not a suite (no -test suffix).
interface Timer {
  id: number;
  at: number;
  every: number;
  f: () => void;
}
export interface Clock {
  /** Milliseconds since it was started. */
  now(): number;
  /** Moves by `ms`, running what is due on the way, one timer after another. */
  advance(ms: number): Promise<void>;
  /** Moves until `p` ends (its value or error); `look` after every step. An error when it doesn't end within `max` ms. */
  go<T>(p: PromiseLike<T>, look?: () => void, max?: number): Promise<T>;
}

/** Turns of Node's event loop without anything new = nothing is under way. */
const QUIET_TURNS = 10;

export function startClock(): Clock {
  const turn = globalThis.setImmediate;
  const nodeClear = globalThis.clearTimeout;
  const nodeClearImmediate = globalThis.clearImmediate;
  const start = Date.now();
  let t = 0;
  let last = 0;
  const timers = new Map<number, Timer>();
  const add = (f: (...a: unknown[]) => void, ms: unknown, a: unknown[], every: boolean) => {
    const wait = Math.max(0, Number(ms) || 0);
    const id = ++last;
    timers.set(id, { id, at: t + wait, every: every ? Math.max(1, wait) : 0, f: () => f(...a) });
    return id;
  };
  const clear = (id: unknown) => {
    if (typeof id === 'number') timers.delete(id);
    else nodeClear(id as Parameters<typeof clearTimeout>[0]); // set before the clock was started
  };
  // fake-indexeddb goes on by setImmediate: what still waits is under way.
  const under = new Set<unknown>();
  const immediate = (f: (...a: unknown[]) => void, ...a: unknown[]) => {
    const h = turn(() => {
      under.delete(h);
      f(...a);
    });
    under.add(h);
    return h;
  };
  const fakes: Record<string, unknown> = {
    setTimeout: (f: () => void, ms?: number, ...a: unknown[]) => add(f, ms, a, false),
    setInterval: (f: () => void, ms?: number, ...a: unknown[]) => add(f, ms, a, true),
    clearTimeout: clear,
    clearInterval: clear,
    requestAnimationFrame: (f: (at: number) => void) => add(() => f(t), 16, [], false),
    cancelAnimationFrame: clear,
  };
  for (const g of [globalThis, window] as unknown as Record<string, unknown>[]) Object.assign(g, fakes);
  Object.assign(globalThis, {
    setImmediate: immediate,
    clearImmediate: (h: unknown) => {
      under.delete(h);
      nodeClearImmediate(h as Parameters<typeof clearImmediate>[0]);
    },
  });
  Date.now = () => start + t;

  const settle = async () => {
    for (let quiet = 0; quiet < QUIET_TURNS; ) {
      await new Promise<void>((r) => void turn(() => r()));
      quiet = under.size ? 0 : quiet + 1;
    }
  };
  /** Runs the next timer due until `end`; false = none. */
  const step = async (end: number): Promise<boolean> => {
    let x: Timer | undefined;
    for (const y of timers.values()) if (y.at <= end && (!x || y.at < x.at || (y.at === x.at && y.id < x.id))) x = y;
    if (!x) return false;
    t = Math.max(t, x.at);
    if (x.every) x.at = t + x.every;
    else timers.delete(x.id);
    x.f();
    await settle();
    return true;
  };
  return {
    now: () => t,
    async advance(ms) {
      const end = t + ms;
      await settle();
      while (await step(end));
      t = end;
    },
    async go<T>(p: PromiseLike<T>, look?: () => void, max = 600_000): Promise<T> {
      let ended = false;
      const over = () => void (ended = true);
      p.then(over, over);
      const end = t + max;
      await settle();
      look?.();
      while (!ended) {
        if (!(await step(end))) throw new Error(`clock: not ended within ${max / 1000} s`);
        look?.();
      }
      return p;
    },
  };
}
