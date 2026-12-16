// A browser DOM for the UI suites (#125, D-108): a happy-dom window whose globals (document,
// HTMLElement, CSS, requestAnimationFrame, …) are installed on globalThis before the app's modules
// load. Import it first in a *-dom-test.ts suite. Only for the tests – src/ never imports happy-dom
// (checked by tests/hub-dom-test.ts). Not a suite (no -test suffix).
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Window as HappyWindow } from 'happy-dom';

// Loaded from node_modules when the suite runs, not bundled: esbuild's ESM bundle can't hold happy-dom's
// CommonJS dependencies (ws requires Node built-ins). npm test runs in the project root.
const { Window } = (await import(pathToFileURL(join(process.cwd(), 'node_modules', 'happy-dom', 'lib', 'index.js')).href)) as typeof import('happy-dom');
export const win: HappyWindow = new Window({ url: 'http://localhost/', width: 1280, height: 800 });
const g = globalThis as unknown as Record<string, unknown>;
// The window's own names first (document, HTMLElement, …), then the ones Node also has where the
// app expects the browser's (the window's timers, so a test can stand in for them; its CSS, Event).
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
 * prepared download link expires (ANCHOR_MS), or the 6 s to take a deletion back.
 */
export function holdLongTimers(min: number) {
  const held: { f: () => void; ms: number }[] = [];
  const orig = win.setTimeout.bind(win);
  (win as unknown as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0, ...a: unknown[]) => {
    if (ms < min) return orig(f, ms, ...a);
    held.push({ f, ms });
    return 0;
  };
  return {
    held: () => held.map((x) => x.ms),
    runHeld: () => held.splice(0).forEach((x) => x.f()),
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
