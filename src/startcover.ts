/**
 * The start of a window (#602, D-214): until it is decided what is opened, the page shows only a plain cover in the
 * theme's colour (`#start-cover`, index.html) – never the empty editor before the Projects page. On the desktop the
 * window itself is hidden until there is something to show (src-tauri/src/reveal.rs; shown after 2 s anyway).
 *
 * The cover only lies over the page: focus, screen readers and the layout below it work as without it; dialogs
 * (the top layer) are above it.
 */
import type { Invoke } from './windows';

/** The longest the page stays covered: then the Projects page is shown while the start goes on (a hung sign-in …). */
export const START_LIMIT_MS = 12_000;

let running = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The desktop window not asked to be shown yet; null = shown, or nothing to show (the browser). */
let reveal: (() => Promise<void>) | null = null;
let shown: Promise<void> = Promise.resolve();

/** Whether the start still covers the page. */
export const starting = (): boolean => running;

/** The start begins; `late` runs when it takes longer than `limit` – before the cover goes. */
export function beginStart(o: { desktop: boolean; late: () => void; limit?: number; invoke?: Invoke }): void {
  running = true;
  document.getElementById('start-cover')?.setAttribute('data-live', '');
  reveal = o.desktop
    ? async () => {
        try {
          const invoke = o.invoke ?? (await import('@tauri-apps/api/core')).invoke;
          await invoke('window_ready');
        } catch {
          /* the app shows the window itself */
        }
      }
    : null;
  timer = setTimeout(() => {
    try {
      o.late();
    } finally {
      endStart();
    }
  }, o.limit ?? START_LIMIT_MS);
}

/** The desktop window shown now (once) – also with the page still covered, for a question asked during the start. */
export function showWindow(): Promise<void> {
  const f = reveal;
  reveal = null;
  if (f) shown = f();
  return shown;
}

/** What is opened is on the page: uncovered and its window shown. Later calls do nothing. */
export function endStart(): void {
  if (!running) return;
  running = false;
  clearTimeout(timer);
  document.getElementById('start-cover')?.remove();
  void showWindow();
}
