// Browser-like globals for running the offline-first modules in Node.
import 'fake-indexeddb/auto';
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
(globalThis as unknown as { addEventListener: () => void }).addEventListener = () => undefined;
(globalThis as unknown as { removeEventListener: () => void }).removeEventListener = () => undefined;
const mem = new Map<string, string>();
g.localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
};
try {
  Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
} catch {
  /* ignore */
}
