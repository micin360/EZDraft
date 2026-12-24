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
/** What a start that ends undecided does (its limit, a failure); null = decided. */
let undecided: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The desktop window not asked to be shown yet; null = shown, or nothing to show (the browser). */
let reveal: (() => Promise<void>) | null = null;
let shown: Promise<void> = Promise.resolve();

/** Whether the start still covers the page. */
export const starting = (): boolean => running;

/** The start begins; `late` runs when it takes longer than `limit`, or fails before it is `decided` – before the cover goes. */
export function beginStart(o: { desktop: boolean; late: () => void; limit?: number; invoke?: Invoke }): void {
  running = true;
  undecided = o.late;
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
  timer = setTimeout(endStart, o.limit ?? START_LIMIT_MS);
}

/** The desktop window shown now (once) – also with the page still covered, for a question asked during the start. */
export function showWindow(): Promise<void> {
  const f = reveal;
  reveal = null;
  if (f) shown = f();
  return shown;
}

/** What the page shows is decided (a file may still be opening): from now on the end only uncovers. */
export function decided(): void {
  undecided = null;
}

/** What is opened is on the page: uncovered and its window shown. Later calls do nothing. */
export function endStart(): void {
  if (!running) return;
  running = false;
  clearTimeout(timer);
  const late = undecided;
  undecided = null;
  try {
    late?.();
  } finally {
    document.getElementById('start-cover')?.remove();
    void showWindow();
  }
}
