/**
 * This page's Firestore writes on their way (#649, D-233). The SDK sends all of them in one line, each waiting for
 * the one before it, and repeats a write refused for an exhausted daily limit in silence. So a write that is not
 * confirmed in time says nothing by itself: the limit is exhausted only when the server confirms none at all.
 */
let pending = 0;
let confirmed = 0;
const listeners = new Set<() => void>();

export const writes = {
  /** Sent, neither confirmed nor refused yet. */
  get pending() {
    return pending;
  },
  /** How many the server has confirmed so far. */
  get confirmed() {
    return confirmed;
  },
  /** Counts a write in; returns it unchanged. */
  follow<T>(write: Promise<T>): Promise<T> {
    pending++;
    write.then(
      () => {
        pending--;
        confirmed++;
        for (const fn of listeners) fn();
      },
      () => void pending--,
    );
    return write;
  },
  /** Runs after every confirmed write. */
  onConfirmed(fn: () => void): () => void {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
};
