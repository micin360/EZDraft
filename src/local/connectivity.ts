/**
 * Connection state: browser online/offline events + what the servers report
 * (Firestore snapshot metadata, failed requests). Listeners run when it changes.
 */
type Listener = (online: boolean) => void;

class Connectivity {
  private browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  /** Last result from a server (null = unknown). */
  private serverOnline: boolean | null = null;
  private listeners = new Set<Listener>();
  private last = this.online;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => {
      this.browserOnline = true;
      this.serverOnline = null; // give servers another chance
      this.emit();
    });
    window.addEventListener('offline', () => {
      this.browserOnline = false;
      this.emit();
    });
  }

  get online(): boolean {
    return this.browserOnline && this.serverOnline !== false;
  }

  /** The device has a network (only a server reported the connection down, if offline). */
  get browser(): boolean {
    return this.browserOnline;
  }

  /** A server request succeeded / failed because of the network. */
  report(ok: boolean) {
    this.serverOnline = ok;
    this.emit();
  }

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const now = this.online;
    if (now === this.last) return;
    this.last = now;
    for (const fn of this.listeners) fn(now);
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
