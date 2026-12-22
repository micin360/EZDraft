/**
 * The spelling worker (#303): loads the checker and the dictionary off the main thread (once, when the
 * script is first checked) and answers check / suggest requests in order. Reads only the app's own files
 * it is given (same origin); nothing is ever sent anywhere.
 */
import { SpellCore, answer, ownUrl } from './core';
import type { SpellRequest, SpellResponse } from './protocol';

let core: Promise<SpellCore> | null = null;

const post = (r: SpellResponse) => (self as unknown as { postMessage(m: SpellResponse): void }).postMessage(r);

async function load(url: string, what: 'text' | 'bytes'): Promise<string | ArrayBuffer> {
  const res = await fetch(ownUrl(url, self.location.href), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return what === 'text' ? res.text() : res.arrayBuffer();
}

self.addEventListener('message', (e: MessageEvent<SpellRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    const started = performance.now();
    core = Promise.all([load(m.wasm, 'bytes'), load(m.aff, 'text'), load(m.dic, 'text')]).then(([w, a, d]) => SpellCore.create(w as ArrayBuffer, a as string, d as string));
    core.then(
      () => post({ type: 'ready', ms: Math.round(performance.now() - started) }),
      (err: unknown) => post({ type: 'failed', message: err instanceof Error ? err.message : String(err) }),
    );
    return;
  }
  if (!core) return;
  void core.then(
    (c) => {
      const r = answer(c, m);
      // A broken checker is never used again (its memory may be inconsistent after a trap).
      if (r.type === 'failed') core = Promise.reject(new Error(r.message));
      post(r);
    },
    () => undefined,
  );
});
