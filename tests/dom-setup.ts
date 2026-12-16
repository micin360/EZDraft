// A browser DOM for the UI suites (#125, D-108): a happy-dom window whose globals (document,
// HTMLElement, CSS, requestAnimationFrame, …) are installed on globalThis before the app's modules
// load. Import it first in a *-dom-test.ts suite. Only for the tests – src/ never imports happy-dom
// (checked by tests/hub-dom-test.ts). Not a suite (no -test suffix).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Window as HappyWindow } from 'happy-dom';

// Loaded from node_modules when the suite runs, not bundled: esbuild's ESM bundle can't hold happy-dom's
// CommonJS dependencies (ws requires Node built-ins). Resolved from the project (npm test runs in its root).
const entry = createRequire(join(process.cwd(), 'package.json')).resolve('happy-dom');
const { Window } = (await import(pathToFileURL(entry).href)) as typeof import('happy-dom');
/** Requests happy-dom itself tried to send (XHR, preload, navigation, …) – refused, never sent. */
export const blockedRequests: string[] = [];
const refuse = (where: string) => ({ request }: { request: { url: string } }): never => {
  blockedRequests.push(`${where} ${request.url}`);
  throw new Error('Síť v DOM testech není.');
};
export const win: HappyWindow = new Window({
  url: 'http://localhost/',
  width: 1280,
  height: 800,
  // Every request happy-dom makes on its own goes through this interceptor: refused before it is sent.
  settings: { fetch: { interceptor: { beforeAsyncRequest: refuse('async'), beforeSyncRequest: refuse('sync') } }, navigation: { disableMainFrameNavigation: true } } as never,
});
const g = globalThis as unknown as Record<string, unknown>;
// The window's own names first (document, HTMLElement, …), then the ones Node also has where the
// app expects the browser's (its events, CSS, animation frames). The timers stay Node's – see holdLongTimers.
for (const k of Object.getOwnPropertyNames(win)) {
  if (k in g || k === 'undefined' || k === 'globalThis') continue;
  try {
    g[k] = (win as unknown as Record<string, unknown>)[k];
  } catch {
    /* a getter that needs the window as `this` */
  }
}
for (const k of ['Event', 'EventTarget', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'FocusEvent', 'CSS', 'requestAnimationFrame', 'cancelAnimationFrame']) g[k] = (win as unknown as Record<string, unknown>)[k];
g.window = win;
g.document = win.document;
const store = new Map<string, string>();
// Device data under test keys only, never the developer's (in-memory, gone with the process).
Object.defineProperty(win, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; } },
});
g.localStorage = win.localStorage;

// No request ever leaves a DOM test: the window's fetch (src/cloud/drive.ts calls window.fetch) goes to
// the global one, which refuses until a suite fakes it (globalThis.fetch = …); whatever happy-dom sends
// itself (XHR, preload, navigation) is refused by its interceptor above. XMLHttpRequest, WebSocket and
// EventSource are offered neither by the window nor globally (Node has its own WebSocket).
export const NO_NETWORK = 'Síť v DOM testech není – nahraďte globalThis.fetch.';
g.fetch = () => Promise.reject(new Error(NO_NETWORK));
Object.defineProperty(win, 'fetch', { configurable: true, value: (...a: Parameters<typeof fetch>) => (globalThis.fetch as typeof fetch)(...a) });
for (const k of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
  Object.defineProperty(win, k, { configurable: true, value: undefined });
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: undefined });
}

// happy-dom rejects an id selector with escaped characters (`#dc-ccopy\:\~\:…` from CSS.escape), which
// browsers accept (checked in Edge, #125): such a lone `#id` is looked up by its id instead.
{
  const one = /^#((?:\\.|[\w-])+)$/;
  const proto = (win as unknown as { Element: { prototype: Element } }).Element.prototype;
  const orig = proto.querySelector;
  proto.querySelector = function (this: Element, sel: string) {
    const m = one.exec(sel);
    if (!m || !m[1].includes('\\')) return orig.call(this, sel);
    const el = this.ownerDocument.getElementById(m[1].replace(/\\(.)/g, '$1'));
    return el && this.contains(el) && el !== this ? el : null;
  } as Element['querySelector'];
}

/**
 * Timers longer than `min` ms are held (not run) until `runHeld()` – e.g. the 10 min after which a
 * prepared download link expires (ANCHOR_MS), or the 6 s to take a deletion back. As in a browser,
 * `window.setTimeout` and the bare `setTimeout` are one timer list: shorter ones run as Node timers,
 * and `clearTimeout` (bare or the window's) cancels either kind – a held one is dropped, never run.
 */
export function holdLongTimers(min: number) {
  const held = new Map<number, { f: () => void; ms: number }>();
  let next = -1;
  const nodeSet = globalThis.setTimeout;
  const nodeClear = globalThis.clearTimeout;
  const set = (f: () => void, ms = 0, ...a: unknown[]): unknown => {
    if (ms < min) return nodeSet(f, ms, ...a);
    const id = next--;
    held.set(id, { f, ms });
    return id;
  };
  const clear = (id: unknown) => {
    if (typeof id === 'number' && id < 0) held.delete(id);
    else nodeClear(id as Parameters<typeof clearTimeout>[0]);
  };
  for (const t of [win as unknown as Record<string, unknown>, globalThis as unknown as Record<string, unknown>]) {
    t.setTimeout = set;
    t.clearTimeout = clear;
  }
  return {
    held: () => [...held.values()].map((x) => x.ms),
    runHeld: () => {
      const due = [...held.values()];
      held.clear();
      due.forEach((x) => x.f());
    },
  };
}

/** Lets pending promises and the window's short timers settle. */
export const settle = async (ms = 0) => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, ms));
};

/** The focused element as a short description (tag, class, text) – what a test compares. */
export function focused(): string {
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body) return '(body)';
  return `${a.tagName.toLowerCase()}${a.className ? '.' + String(a.className).trim().split(/\s+/).join('.') : ''} "${(a.textContent ?? '').trim()}"`;
}
