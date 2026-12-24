/**
 * The start of a window (#602, D-214): until it is decided what is opened, the page shows only a plain cover in the
 * theme's colour (`#start-cover`, index.html) – never the empty editor before the Projects page. On the desktop the
 * window itself is hidden until there is something to show (src-tauri/src/reveal.rs; shown after 2 s anyway).
 *
 * The cover only lies over the page: focus, screen readers and the layout below it work as without it; dialogs
 * (the top layer) are above it.
 */
import type { LockApi } from './local/projectlock';
import type { Invoke } from './windows';

/** The longest the page stays covered: then the Projects page is shown while the start goes on (a hung sign-in …). */
export const START_LIMIT_MS = 12_000;
/** The app shows the window by itself after this long at the latest (`SAFETY` in reveal.rs). */
export const SAFETY_MS = 2000;

let running = false;
/** What a start that ends undecided does (its limit, a failure); null = decided. */
let undecided: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The desktop window not asked to be shown yet; null = shown, or nothing to show (the browser). */
let reveal: (() => Promise<void>) | null = null;
let shown: Promise<void> = Promise.resolve();
/** The desktop window is not on the screen yet: a screen reader reads nothing from it. */
let hidden = false;
let safety: ReturnType<typeof setTimeout> | undefined;
let waiters: (() => void)[] = [];
let limit = START_LIMIT_MS;
let call: ((args?: Record<string, unknown>) => Promise<void>) | null = null;
/** The locks of the windows starting together (`inTurn`); null = questions are asked at once. */
let locks: Pick<LockApi, 'request'> | null = null;
/** This window doesn't wait for the others, they wait for it (`askFirst`). */
let first = false;
/** The questions of this window asked now (one, those in it, one that came beside it). */
let open = 0;
let quiet: (() => void)[] = [];
/** This window had the focus before it asked. */
let had = false;
/** What the cover said before „Čeká se…“. */
let said: string | null = null;
/** Ends the waiting for other windows (`startOver`). */
let leave: AbortController | null = null;

/** The lock of a question asked while a window starts. */
export const START_QUESTION = 'aidraft:startQuestion';

function onScreen(): void {
  hidden = false;
  clearTimeout(safety);
  const now = waiters;
  waiters = [];
  for (const f of now) f();
}

/** While the window is hidden: `f` runs once it is on the screen, true. Otherwise false (the browser, a running app). */
export function heldUntilShown(f: () => void): boolean {
  if (hidden) waiters.push(f);
  return hidden;
}

/** Whether the start still covers the page. */
export const starting = (): boolean => running;

/** The start begins; `late` runs when it takes longer than `limit`, or fails before it is `decided` – before the cover goes. */
export function beginStart(o: { desktop: boolean; late: () => void; limit?: number; safety?: number; invoke?: Invoke; locks?: Pick<LockApi, 'request'> | null }): void {
  running = true;
  undecided = o.late;
  document.getElementById('start-cover')?.setAttribute('data-live', '');
  locks = o.locks ?? null;
  leave = new AbortController();
  said = null;
  first = false;
  limit = o.limit ?? START_LIMIT_MS;
  call = o.desktop
    ? async (args) => {
        try {
          const invoke = o.invoke ?? (await import('@tauri-apps/api/core')).invoke;
          await invoke('window_ready', args);
        } catch {
          /* the app shows the window itself */
        }
      }
    : null;
  reveal = call && (() => call!());
  hidden = o.desktop;
  clearTimeout(safety);
  if (hidden) safety = setTimeout(onScreen, o.safety ?? SAFETY_MS);
  timer = setTimeout(endStart, limit);
}

/**
 * A question of the start (#629): the windows of the last run start together and each may ask – one waits for the
 * answer of another, so none covers the one the user is reading. Meanwhile its page says so, and its start isn't
 * taken for a hung one. After the answer the window in front before gets the focus back – unless the user was in
 * this one already. After the start, in the browser, without Web Locks and beside another question of this window:
 * at once. The turn ends with the last of this window's questions.
 */
export async function inTurn<T>(ask: () => Promise<T>): Promise<T> {
  const l = locks;
  if (!l) return ask();
  if (open) return counted(ask);
  let asked: Promise<T> | null = null;
  const waits = running;
  const text = document.querySelector('#start-cover span');
  if (waits) clearTimeout(timer);
  if (text && !first) {
    said ??= text.textContent ?? '';
    text.textContent = 'Čeká se na odpověď v jiném okně…';
  }
  const run = () => {
    if (asked) return asked;
    if (text && said !== null) text.textContent = said;
    if (waits && running) {
      clearTimeout(timer);
      timer = setTimeout(endStart, limit);
    }
    return (asked = counted(ask));
  };
  return new Promise<T>((done, failed) => {
    const turn = async () => {
      const mine = run();
      mine.then(done, failed);
      await mine.catch(() => undefined);
      if (open) await new Promise<void>((r) => quiet.push(r));
    };
    // (A lock refused never keeps the question from the user.)
    const lock = async () => l.request(START_QUESTION, first ? { ifAvailable: true } : leave ? { signal: leave.signal } : {}, turn);
    lock().catch(() => void run().then(done, failed));
  });
}

async function counted<T>(ask: () => Promise<T>): Promise<T> {
  if (!open++) had = !hidden && document.hasFocus();
  try {
    return await ask();
  } finally {
    if (!--open) {
      if (!had) await call?.({ answered: true });
      const now = quiet;
      quiet = [];
      for (const f of now) f();
    }
  }
}

/** A window the user opened comes in front: it asks at once, never waiting for a question it covers – the others wait for it. */
export function askFirst(): void {
  first = true;
}

/**
 * The start is over, its files opened: questions are asked at once from now on. `left`: the user opened another
 * project meanwhile – what still waits for another window goes on now (and finds out it isn't wanted any more).
 */
export function startOver(left = false): void {
  locks = null;
  if (left) leave?.abort();
}

/** The desktop window shown now (once) – also with the page still covered, for a question asked during the start. */
export function showWindow(): Promise<void> {
  const f = reveal;
  reveal = null;
  if (f) shown = f().then(onScreen);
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
