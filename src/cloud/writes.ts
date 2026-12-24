/**
 * This page's Firestore writes on their way (#649, D-233). The SDK sends all of them in one line, each waiting for
 * the one before it, and repeats a write refused for an exhausted daily limit in silence. So a write that is not
 * confirmed in time says nothing by itself: the limit is exhausted only when the server settles none at all.
 * Every window of the device shares that line: the others are asked before the limit is told.
 */
import { commitTimeoutMs, STALL_PROBE_BYTES } from './updatelog';

const line = new Map<object, { bytes: number; at: number }>(); // the writes on their way
let account: string | null = null;
let settled = 0;
let settledAt = -Infinity;
let resumedAt = -Infinity;
const listeners = new Set<() => void>();
const now = () => performance.now();

/** Not an answer to the write: the limit itself, no connection, the account changed. */
const NO_ANSWER = new Set(['resource-exhausted', 'unavailable', 'deadline-exceeded', 'cancelled', 'unauthenticated']);

/** A large write may be going for as long as its size takes, since it was sent, the one before it
 *  settled or the connection came back. */
const large = () => [...line.values()].some((w) => w.bytes > STALL_PROBE_BYTES && now() - Math.max(w.at, settledAt, resumedAt) < commitTimeoutMs(w.bytes));

// ---- the other windows: asked only when the limit is about to be told

interface Ask {
  ask: string;
  uid: string | null;
  ms: number;
}
interface Reply {
  reply: string;
}
let channel: BroadcastChannel | null = null;
const answers = new Map<string, () => void>();
function others(): BroadcastChannel | null {
  if (channel || typeof BroadcastChannel !== 'function') return channel;
  channel = new BroadcastChannel('aidraft:writes');
  (channel as { unref?: () => void }).unref?.(); // (in Node, the tests: never keeps the process running)
  channel.onmessage = (e: MessageEvent) => {
    const m = e.data as Partial<Ask & Reply> | null;
    if (m?.ask && m.uid === account && typeof m.ms === 'number' && (large() || now() - settledAt < m.ms)) channel?.postMessage({ reply: m.ask } satisfies Reply);
    if (m?.reply) answers.get(m.reply)?.();
  };
  return channel;
}

export const writes = {
  /** Sent, neither confirmed nor refused yet. */
  get pending() {
    return line.size;
  },
  /** A large one is among them and its own time has not passed yet (minutes). */
  get large() {
    return large();
  },
  /** How many the server has settled so far (confirmed or refused by the rules): the line moves. */
  get settled() {
    return settled;
  },
  /** Nothing could go until now (no connection, the device slept). */
  resumed() {
    resumedAt = now();
  },
  get resumedAt() {
    return resumedAt;
  },
  /** The account whose writes these are: another one's are never settled any more. True = it changed. */
  of(uid: string): boolean {
    if (uid === account) return false;
    account = uid;
    line.clear();
    return true;
  },
  /** Counts a write in; returns it unchanged. */
  follow<T>(write: Promise<T>, bytes = 0): Promise<T> {
    others();
    const me = {};
    line.set(me, { bytes, at: now() });
    const answered = () => {
      settled++;
      settledAt = now();
      for (const fn of listeners) fn();
    };
    write.then(
      () => {
        line.delete(me);
        answered();
      },
      (e: unknown) => {
        line.delete(me);
        if (!NO_ANSWER.has(String((e as { code?: unknown } | null)?.code))) answered();
      },
    );
    return write;
  },
  /** Writes left by the last run (or another window): in the line before the new ones, their end tells nothing. */
  before(rest: Promise<unknown>) {
    const me = {};
    line.set(me, { bytes: 0, at: now() });
    const end = () => void line.delete(me);
    rest.then(end, end);
  },
  /** Another window of this account has a large write on its way, or had one settled within the last `ms`. */
  movingElsewhere(ms: number): Promise<boolean> {
    const ch = others();
    if (!ch) return Promise.resolve(false);
    const ask = Math.random().toString(36).slice(2);
    return new Promise((res) => {
      const end = (moving: boolean) => {
        clearTimeout(timer);
        answers.delete(ask);
        res(moving);
      };
      const timer = setTimeout(() => end(false), 500);
      answers.set(ask, () => end(true));
      ch.postMessage({ ask, uid: account, ms } satisfies Ask);
    });
  },
  /** Runs after every settled write. */
  onSettled(fn: () => void): () => void {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
};
