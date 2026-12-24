/**
 * Connection state: browser online/offline events + what the servers report
 * (Firestore snapshot metadata, failed requests). Listeners run when it changes.
 *
 * A server reported down belongs to whoever reported it (`by`, #675, D-239): that one keeps asking by itself until
 * the server answers (`report(true)`), or takes its report back when it stops asking (`release`: the project is closed,
 * nothing is left to send). Otherwise nobody would find out that the server is back: the browser's `online` event
 * never comes while the device keeps its network.
 */
/** `sure`: a server answered or the device got its network; false = only nobody says any more that it is down. */
type Listener = (online: boolean, sure: boolean) => void;

/** A report without an owner: the connection of the whole device – nobody asks until it is taken back. */
const DEVICE = {};

class Connectivity {
  private browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  /** Who says that a server doesn't answer (empty = nobody). */
  private down = new Set<object>();
  /** Online only because the last report was taken back: the first answer is told too. */
  private guess = false;
  private listeners = new Set<Listener>();
  private last = this.online;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => {
      this.browserOnline = true;
      this.down.clear(); // give servers another chance
      this.emit(true);
    });
    window.addEventListener('offline', () => {
      this.browserOnline = false;
      this.emit(true);
    });
  }

  get online(): boolean {
    return this.browserOnline && !this.down.size;
  }

  /** The device has a network (only a server reported the connection down, if offline). */
  get browser(): boolean {
    return this.browserOnline;
  }

  /** Who asks the server by itself may do so now: others' reports don't stop it (they may be about another server). */
  get mayAsk(): boolean {
    return this.browserOnline && !this.down.has(DEVICE);
  }

  /** A server request succeeded / failed because of the network. `by` = who failed and goes on asking (see above). */
  report(ok: boolean, by: object = DEVICE) {
    if (ok) this.down.clear();
    else this.down.add(by);
    this.emit(true);
  }

  /** `by` asks no more: what it reported down is unknown now. */
  release(by: object) {
    if (this.down.delete(by)) this.emit(false);
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(sure: boolean) {
    const now = this.online;
    if (now === this.last && !(now && sure && this.guess)) return;
    this.last = now;
    this.guess = now && !sure;
    for (const fn of this.listeners) fn(now, sure);
  }
}

export const connectivity = new Connectivity();

/** Errors that mean "no connection" (retry later) rather than "rejected". */
export function isNetworkError(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return (
    !navigator.onLine ||
    /network|failed to fetch|offline|unavailable|timeout|timed out|econn|enotfound|dns|connection|error sending request/.test(m)
  );
}
