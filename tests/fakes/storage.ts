// In-memory localStorage / sessionStorage for tests: `key(i)` / `length` over the current order (indexes
// shift after removeItem, as in a browser), an optional size limit (characters of keys + values) that
// makes setItem throw QuotaExceededError and keep the previous value, and `broken` – every call throws
// (storage blocked by the browser).
import type { KV } from '../../src/local/backup';

export class FakeStorage implements KV {
  private m = new Map<string, string>();
  /** Characters of keys + values allowed (null = unlimited). */
  limit: number | null = null;
  broken = false;

  constructor(entries: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(entries)) this.m.set(k, v);
  }

  private check() {
    if (this.broken) throw Object.assign(new Error('blocked'), { name: 'SecurityError' });
  }

  get length() {
    this.check();
    return this.m.size;
  }

  key(i: number): string | null {
    this.check();
    return [...this.m.keys()][i] ?? null;
  }

  getItem(k: string): string | null {
    this.check();
    return this.m.get(k) ?? null;
  }

  setItem(k: string, v: string) {
    this.check();
    if (this.limit !== null) {
      let size = 0;
      for (const [x, y] of this.m) if (x !== k) size += x.length + y.length;
      if (size + k.length + v.length > this.limit) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    }
    this.m.set(k, String(v));
  }

  removeItem(k: string) {
    this.check();
    this.m.delete(k);
  }

  /** All entries (for byte-exact comparisons). */
  snapshot(): Record<string, string> {
    return Object.fromEntries([...this.m].sort(([a], [b]) => a.localeCompare(b)));
  }

  /** A duplicated tab's sessionStorage. */
  copy(): FakeStorage {
    return new FakeStorage(Object.fromEntries(this.m));
  }
}
