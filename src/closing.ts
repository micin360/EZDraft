/**
 * What is being written and is no part of the project yet – one rule for the web and the desktop app (#758, D-256) – and
 * the closing of a desktop window, which asks about it (the browser asks by itself: lastwords.ts), and the opening of
 * another project (#761).
 */
import { waitingModal } from './cloud/waiting';
import { giveBack, noteFocus } from './focusreturn';
import { chooseAction } from './promptdialog';

/** Dialogs whose text counts only once confirmed (a note, a question for a text, a citation); the others save what is written when a field is left. */
const FORMS = ['dialog.prompt-dialog[open]', 'dialog.sn-dialog[open]:not([aria-labelledby="sn-tags-title"])'];
const FIELDS = ['textarea', 'input:not([type])', 'input[type="text"]'];
const FORM_TEXT = FORMS.flatMap((d) => FIELDS.map((f) => `${d} ${f}`)).join(', ');

type Field = HTMLInputElement | HTMLTextAreaElement;

/** The dialog's name as its title says it. */
function dialogName(d: Element): string {
  const by = d.getAttribute('aria-labelledby');
  return (d.getAttribute('aria-label') ?? (by && d.ownerDocument.getElementById(by)?.textContent) ?? '').trim();
}

/** The dialogs whose text would be lost: the open ones the user wrote in (not yet confirmed). */
export interface WrittenForms {
  (): string[];
  /** Given up with their project. */
  close(): void;
}

export function watchForms(doc: Document): WrittenForms {
  /** Fields the user wrote in, and what was in a field before (never what they wrote, coming back to it). */
  const written = new WeakSet<EventTarget>();
  const before = new WeakMap<EventTarget, string>();
  doc.addEventListener(
    'focusin',
    (e) => {
      const f = e.target as Field | null;
      if (f?.matches?.('input, textarea') && !written.has(f) && !before.has(f)) before.set(f, f.value);
    },
    true,
  );
  doc.addEventListener('input', (e) => e.target && written.add(e.target), true);
  // Confirmed or given up: the same dialog opened again starts anew.
  doc.addEventListener(
    'close',
    (e) =>
      (e.target as Element | null)?.querySelectorAll?.('input, textarea').forEach((f) => {
        written.delete(f);
        before.delete(f);
      }),
    true,
  );
  const open = () => {
    const dialogs = new Set<HTMLDialogElement>();
    for (const f of doc.querySelectorAll<Field>(FORM_TEXT)) if (written.has(f) && f.value.trim() && f.value !== before.get(f)) dialogs.add(f.closest('dialog')!);
    return [...dialogs];
  };
  return Object.assign(() => open().map(dialogName), { close: () => open().forEach((d) => d.close()) });
}

/** What is written and not sent, added or confirmed, as the user knows it. */
export function unsentNames(is: { comment: boolean; message: boolean; item: boolean; task: boolean; forms: string[] }): string[] {
  return [
    ...is.forms.map((n) => (n ? `okno „${n}“` : 'okno s rozepsaným textem')),
    ...(is.comment ? ['neodeslaný komentář'] : []),
    ...(is.message ? ['neodeslaná zpráva v chatu'] : []),
    ...(is.item ? ['nepřidaná položka v rozpisu scény'] : []),
    ...(is.task ? ['nepřidaný úkol v okně Úkoly a stavy'] : []),
  ];
}

/** What will be lost and by what. */
export const lossText = (names: string[], intro = 'Zavřením okna se ztratí rozepsaný text'): string => `${intro}:\n${names.map((n) => `• ${n}`).join('\n')}`;
/** The one question about all of it. */
export const lossQuestion = (names: string[]): string => `${lossText(names)}\n\nOpravdu chcete okno zavřít?`;

export const switchQuestion = (names: string[]): string => `${lossText(names, 'Otevřením jiného projektu se ztratí rozepsaný text')}\n\nOpravdu chcete jiný projekt otevřít?`;

type Ask = (message: string, labels?: { ok: string; cancel: string }) => Promise<boolean>;

export interface SwitchHost {
  /** What is written and would be lost (`unsentNames`). */
  unsent(): string[];
  ask: Ask;
}

/** Another project is to be opened: may what is written in this one be lost? Asked once, before anything else. */
export async function mayLose(h: SwitchHost): Promise<boolean> {
  const names = h.unsent();
  if (!names.length) return true;
  const at = noteFocus();
  if (await h.ask(switchQuestion(names), { ok: 'Otevřít a zahodit', cancel: 'Zrušit' })) return true;
  giveBack(at, false);
  return false;
}

/**
 * Before the open project is replaced (#761): `steps` in order (the Bible, a project saved nowhere, the save and the
 * leaving), each may refuse. `same` = the same project is only loaded again: what is written stays, nothing is asked.
 */
export async function maySwitch(h: SwitchHost, same: boolean, steps: (() => Promise<boolean>)[]): Promise<boolean> {
  const at = noteFocus(); // refused: the user goes on where they were writing (left on the way)
  if (!same && !(await mayLose(h))) return false;
  for (const step of steps) {
    if (await step()) continue;
    giveBack(at, false);
    return false;
  }
  return true;
}

const WRITTEN_IN = '.thread-form, .chat-form, .bd-add, .wk-add, dialog.prompt-dialog, dialog.sn-dialog';

/** What the user agreed to lose by opening another project: only as long as nothing more is written (the opening may wait for a server). */
export class Agreed {
  private writes = 0;
  private opening = 0;
  private to: { writes: number } | null = null;

  constructor(
    doc: Document,
    private h: SwitchHost,
  ) {
    doc.addEventListener('input', (e) => void ((e.target as Element | null)?.closest?.(WRITTEN_IN) && this.writes++), true);
  }

  /** The question with the answer remembered. */
  readonly host: SwitchHost = {
    unsent: () => this.h.unsent(),
    ask: async (m, l) => {
      const ok = await this.h.ask(m, l);
      if (ok) this.to = { writes: this.writes };
      return ok;
    },
  };

  /** Another opening begins: nothing is agreed to yet. */
  start() {
    this.opening++;
    this.to = null;
  }

  /** Runs the opening agreed to; after it every answer given for it is over (a newer opening's stays). */
  async during(open: () => Promise<unknown>): Promise<void> {
    const { opening } = this;
    try {
      await open();
    } finally {
      if (this.opening === opening) this.to = null;
    }
  }

  /** The other project is here: asked again only if more was written since. */
  async mayReplace(): Promise<boolean> {
    return this.to?.writes === this.writes || mayLose(this.host);
  }
}

/** A project was loaded: what is written stays when it is the same one again, and goes with another one. */
export function projectReplaced(same: boolean, w: { clearDrafts(): void; forms: WrittenForms; views: ({ projectChanged(same: boolean): void } | null | undefined)[] }): void {
  if (!same) {
    w.clearDrafts();
    w.forms.close();
  }
  for (const v of w.views) v?.projectChanged(same);
}

/** Waiting for a save (#765): the window is covered after a moment, after long the user is asked. */
export interface WaitTimes {
  cover: number;
  ask: number;
}
const WAIT: WaitTimes = { cover: 300, ask: 10_000 };
const SAVING = 'Ukládám projekt…';
/** Said to the user when a new place of the project could not be made, or a file (an export) saved. */
const NOT_PLACED = 'Uložení souboru nebo přejmenování projektu se nezdařilo.';

/** Nothing is done in the window meanwhile. `on`: it is covered already. */
function coverSoon(ms: number): { readonly on: boolean; start(): void; end(): void } {
  let uncover: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => void (timer = setTimeout(() => (uncover = waitingModal(SAVING)), ms));
  start();
  return {
    get on() {
      return !!uncover;
    },
    start,
    end() {
      clearTimeout(timer);
      uncover?.();
      uncover = null;
    },
  };
}

/**
 * Waits for `work`, never without a way out: after `after` ms (or once `hurry` is called) the user is asked, and again
 * after they chose to wait on. The question goes away by itself when the work ends; `signal` = nobody waits any more ('stay').
 */
async function waitFor<T>(work: Promise<T>, q: { title: string; text: string; go: string; stay: string }, after: number, o: { hurry?: (now: () => void) => void; signal?: AbortSignal } = {}): Promise<{ done: T } | 'go' | 'stay'> {
  const gone = new Promise<'stay'>((r) => o.signal?.addEventListener('abort', () => r('stay')));
  const over = Promise.race([work.then((done) => ({ done })), gone]);
  over.catch(() => undefined); // (failed after the user stopped waiting)
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), after);
      o.hurry?.(() => r(null));
    });
    const r = await Promise.race([over, late]).finally(() => clearTimeout(timer));
    if (r) return r;
    const ended = new AbortController();
    const choices = [
      { value: 'wait', label: 'Čekat dál' },
      { value: 'go', label: q.go },
    ];
    try {
      const a = await Promise.race([over.then((r) => ({ r })), chooseAction(q.title, q.text, choices, q.stay, ended.signal)]);
      if (a && typeof a === 'object') return a.r;
      if (a !== 'wait') return a === 'go' ? 'go' : 'stay';
    } finally {
      ended.abort();
    }
  }
}

/** Before signing out (#765): a project being saved to a new place gets there first. False = the user stays signed in (`signal`: the account has ended). */
export async function placedBefore(store: { readonly placing: boolean; placed(): Promise<boolean> }, signal?: AbortSignal, times = WAIT): Promise<boolean> {
  if (!store.placing) return true;
  const cover = coverSoon(times.cover);
  const text = 'Projekt se ještě ukládá na nové místo. Když se odhlásíte hned, uložení se nemusí dokončit.';
  const r = await waitFor(store.placed(), { title: 'Projekt se ještě ukládá', text, go: 'Odhlásit bez čekání', stay: 'Neodhlašovat' }, times.ask, { signal }).finally(() => cover.end());
  if (r === 'go' || r === 'stay') return r === 'go';
  return r.done || (await chooseAction('Odhlásit se?', NOT_PLACED, [{ value: 'out', label: 'Odhlásit se' }], 'Zrušit', signal)) === 'out';
}

/** Where the changes made in a colleague's project shown are when the window closes (controller.ts `guestAtClose`). */
export type SharedAtClose = 'stored' | 'unstored' | 'apart';

const NOT_SAVED = 'Projekt není uložený. Opravdu chcete okno zavřít?';
const SHARED_KEPT = 'Poslední změny ve sdíleném projektu se nepodařilo připravit k odeslání. Zůstanou jen v záloze v tomto zařízení a kolegové je nedostanou. Po spuštění vám je aplikace ukáže, nebo je najdete na stránce Projekty.\n\nPřesto okno zavřít?';
const SHARED_LOST = 'Poslední změny ve sdíleném projektu se nepodařilo uložit do tohoto zařízení. Úložiště je možná plné nebo nedostupné. Co kolegové ještě nemají, se zavřením okna ztratí. Projekt si můžete uložit přes Soubor → Uložit jako.\n\nPřesto okno zavřít?';

/**
 * What to ask before the window closes, by where the work is (#787): a colleague's project has no file, its changes
 * are in the device's queue. Null = nothing would be lost.
 */
export async function unsavedQuestion(h: { dirty(): boolean; shared(): Promise<SharedAtClose | null>; backup(): Promise<boolean> }): Promise<string | null> {
  const at = await h.shared().catch(() => 'unstored' as const); // (waited for also when nothing is „unsaved“)
  if (!h.dirty() || at === 'stored') return null;
  if (at === null) return NOT_SAVED;
  const kept = await h.backup().catch(() => false);
  return !kept ? SHARED_LOST : at === 'apart' ? null : SHARED_KEPT;
}

export interface ClosingHost {
  /** „Odhlašuji…“ for a moment: closed now, the account would stay signed in (D-225). */
  signingOut(): boolean;
  /** What is written and would be lost (`unsentNames`). */
  unsent(): string[];
  ask: Ask;
  /** Unsaved edits of a Bible entry: saved or discarded; false = the window stays. */
  leaveBible(): Promise<boolean>;
  /** What is written in fields, the title page's dialog and a footnote's bubble goes into the project. */
  finish(): void;
  /** What is being saved to a new place got there (#765: „Uložit jako“, a first save, a rename, a new project); false = it failed. */
  placed(): Promise<boolean>;
  /** The current content is saved, not only a save already running (#114); false = it could not be. */
  save(): Promise<boolean>;
  /** What would be lost with the window, as a question (`unsavedQuestion`); null = nothing. */
  unsaved(): Promise<string | null>;
  /** Something is on its way to a new place, or changed since it was saved. */
  busy(): boolean;
  /** The window's backup knows how it ended: nothing to offer after a start when everything is saved (#765). Ends by itself. */
  backup(): Promise<unknown>;
  /** The window closes now. */
  closing(): Promise<void>;
  /** The window stays open. */
  refused(): void;
}

/** The closing of a desktop window: its cross, Alt+F4 and an update being installed all come here. */
export class WindowClosing {
  private asking = false;
  /** The user has agreed: the page going away asks nothing more. */
  going = false;
  /** The cross again while it is waited for a save: the user is asked at once. */
  private hurry: (() => void) | null = null;

  constructor(
    private h: ClosingHost,
    private times = WAIT,
  ) {}

  async request(e: { preventDefault(): void }): Promise<void> {
    // Asked already (the cross again): the first question decides.
    if (this.asking) {
      this.hurry?.();
      return e.preventDefault();
    }
    this.asking = true;
    const at = noteFocus();
    try {
      this.going = await this.may();
      if (this.going) return;
      e.preventDefault();
      this.h.refused();
      giveBack(at, false);
    } finally {
      this.asking = false;
    }
  }

  private async may(): Promise<boolean> {
    const h = this.h;
    if (h.signingOut()) return false;
    // Before anything is left, finished or closed: refused, the user goes on where they were writing.
    const names = h.unsent();
    if (names.length && !(await h.ask(lossQuestion(names), { ok: 'Zavřít a zahodit', cancel: 'Zrušit' }))) return false;
    if (!(await h.leaveBible())) return false;
    h.finish();
    const cover = coverSoon(this.times.cover);
    try {
      if (!(await this.saved(cover))) return false;
      await h.closing();
      return true;
    } finally {
      cover.end();
    }
  }

  /** Everything is saved and the backup knows it, or the user closes the window without that (asked at most once). */
  private async saved(cover: ReturnType<typeof coverSoon>): Promise<boolean> {
    const h = this.h;
    let agreed = false;
    const mayGo = async (question: string) => {
      if (agreed) return true;
      cover.end();
      agreed = await h.ask(question);
      cover.start();
      return agreed;
    };
    // Again when something was changed or begun meanwhile.
    for (let i = 0; i < 3; i++) {
      const work = (async () => ({ placed: await h.placed(), saved: await h.save(), question: await h.unsaved() }))();
      const text = 'Projekt se ještě ukládá. Když okno zavřete hned, uložení se nemusí dokončit.';
      const r = await waitFor(work, { title: 'Projekt se ještě ukládá', text, go: 'Zavřít bez čekání', stay: 'Nechat okno otevřené' }, this.times.ask, { hurry: (now) => (this.hurry = () => cover.on && now()) }).finally(() => (this.hurry = null));
      if (r === 'stay') return false;
      if (r === 'go') agreed = true;
      else {
        if (!r.done.placed && !(await mayGo(`${NOT_PLACED} Přesto okno zavřít?`))) return false;
        if (!r.done.saved && !(await mayGo('Poslední změny se nepodařilo uložit. Přesto zavřít?'))) return false;
        // One of more windows (D-161): only this window closes (the app with its last one).
        if (r.done.question && !(await mayGo(r.done.question))) return false;
      }
      await h.backup().catch(() => undefined); // (never a reason the window can't be closed)
      await new Promise((r) => setTimeout(r)); // (what follows a save goes on)
      if (agreed || !h.busy()) return true;
    }
    return mayGo('V projektu pořád přibývají změny a poslední z nich nemusí být uložené. Přesto okno zavřít?');
  }
}

/** The page of a desktop window loaded again (F5): the web view asks, as a browser does. `atRisk`: something would be lost. */
export function guardReload(win: Window, closing: { going: boolean }, atRisk: () => boolean): void {
  win.addEventListener('beforeunload', (e) => {
    if (!closing.going && atRisk()) e.preventDefault();
  });
}
