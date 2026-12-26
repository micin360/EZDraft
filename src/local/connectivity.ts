/**
 * Connection state: browser online/offline events + what the servers report (Firestore snapshot metadata, failed
 * requests) – each service by itself (#682): Google Drive not answering says nothing about Firebase and the other way
 * round. Listeners run when their service's state changes.
 *
 * A server reported down belongs to whoever reported it (`by`, #675, D-239): that one keeps asking by itself until
 * the server answers (`report(true)`), or takes its report back when it stops asking (`release`: the project is closed,
 * nothing is left to send). Otherwise nobody would find out that the server is back: the browser's `online` event
 * never comes while the device keeps its network.
 */
export type Service = 'drive' | 'firebase';
export const SERVICES: readonly Service[] = ['drive', 'firebase'];

/** `sure`: a server answered or the device got its network; false = only nobody says any more that it is down. */
type Listener = (up: boolean, sure: boolean) => void;

/** A report without an owner: the connection of the whole device – nobody asks until it is taken back. */
const DEVICE = {};

interface Line {
  /** Who says that the service doesn't answer (empty = nobody). */
  down: Set<object>;
  /** Up only because the last report was taken back: the first answer is told too. */
  guess: boolean;
  last: boolean;
  listeners: Set<Listener>;
}

class Connectivity {
  private browserOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  private lines: Record<Service, Line> = { drive: this.line(), firebase: this.line() };

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => {
      this.browserOnline = true;
      for (const s of SERVICES) this.lines[s].down.clear(); // give servers another chance
      for (const s of SERVICES) this.emit(s, true);
    });
    window.addEventListener('offline', () => {
      this.browserOnline = false;
      for (const s of SERVICES) this.emit(s, true);
    });
  }

  private line(): Line {
    return { down: new Set(), guess: false, last: this.browserOnline, listeners: new Set() };
  }

  /** Nobody says that `service` doesn't answer, and the device has a network. */
  up(service: Service): boolean {
    return this.browserOnline && !this.lines[service].down.size;
  }

  /** Every service is up. */
  get online(): boolean {
    return SERVICES.every((s) => this.up(s));
  }

  /** The device has a network (only servers reported down, if offline). */
  get browser(): boolean {
    return this.browserOnline;
  }

  /** Who asks the server by itself may do so now: others' reports don't stop it. */
  get mayAsk(): boolean {
    return this.browserOnline && !SERVICES.some((s) => this.lines[s].down.has(DEVICE));
  }

  /** A request to `service` succeeded / failed because of the network (none = of them all). `by` = who failed and goes on asking (see above). */
  report(ok: boolean, by: object = DEVICE, service?: Service) {
    const of = service ? [service] : SERVICES;
    const changed = new Set(of);
    for (const s of SERVICES) {
      const { down } = this.lines[s];
      if (!ok) {
        if (changed.has(s)) down.add(by);
      } else if (changed.has(s)) down.clear();
      else if (down.delete(DEVICE)) changed.add(s); // the device has its network
    }
    for (const s of changed) this.emit(s, true);
  }

  /** `by` asks no more (`service`; none = any): what it reported down is unknown now. */
  release(by: object, service?: Service) {
    for (const s of service ? [service] : SERVICES) if (this.lines[s].down.delete(by)) this.emit(s, false);
  }

  onChange(service: Service, fn: Listener): () => void {
    const { listeners } = this.lines[service];
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  private emit(service: Service, sure: boolean) {
    const l = this.lines[service];
    const now = this.up(service);
    if (now === l.last && !(now && sure && l.guess)) return;
    l.last = now;
    l.guess = now && !sure;
    for (const fn of l.listeners) fn(now, sure);
  }
}

export const connectivity = new Connectivity();

/** Errors that mean "no connection" (retry later) rather than "rejected". */
export function isNetworkError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code; // Firestore's (its text varies: with the document in its cache it says no „offline“)
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return (
    !navigator.onLine ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    /network|failed to fetch|offline|unavailable|timeout|timed out|econn|enotfound|dns|connection|error sending request/.test(m)
  );
}
