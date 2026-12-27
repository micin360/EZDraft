/**
 * The message bar over modal dialogs (#320): a modal dialog is in the top layer and makes the rest of the
 * page inert – the bar under it is neither seen nor closable (a popover over the dialog stays inert too; what
 * screen readers hear: announce.ts). While a modal dialog is open, the bar is moved into the topmost one (drawn at
 * the bottom of the window as before) and back to its place when the last one closes. Its height is told to the
 * styles (`--notice-h`, `under-notice`): a tall dialog ends above it (#645).
 */

import { writeStyle } from './domwrite';

export interface NoticeHostOpts {
  /** A modal dialog opened (`true`, the first one) or the last one closed (`false`). */
  modal?(open: boolean): void;
  /** The bar moved (into a dialog or back). */
  moved?(inDialog: boolean): void;
}

/** `:modal` matches (false when the engine doesn't know it). */
function matchesModal(d: HTMLDialogElement): boolean {
  try {
    return d.matches(':modal');
  } catch {
    return false;
  }
}

/**
 * The open modal dialogs. An engine without `:modal` (an older one, a test DOM) matches none: then every open
 * dialog counts – the app opens its dialogs only with showModal().
 */
function openModals(): HTMLDialogElement[] {
  const open = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].filter((d) => d.isConnected);
  const modal = open.filter(matchesModal);
  return modal.length ? modal : open;
}

/** The open modal dialogs in the order they opened, kept by `update()` – the last one is on top. */
export class ModalStack {
  private stack: HTMLDialogElement[] = [];

  get top(): HTMLDialogElement | null {
    return this.stack[this.stack.length - 1] ?? null;
  }

  /** As it is now: closed or removed ones leave; newly opened ones go on top (in document order when several at once). */
  update(): HTMLDialogElement | null {
    const open = openModals();
    this.stack = this.stack.filter((d) => open.includes(d));
    for (const d of open) if (!this.stack.includes(d)) this.stack.push(d);
    return this.top;
  }
}

/**
 * A part of the bar (#491), found in the bar itself: a dialog holding it that is re-rendered or taken out of
 * the page takes the bar out with it until `update()` brings it back – a lookup in the page misses it then.
 */
export function barPart<T extends HTMLElement = HTMLElement>(bar: HTMLElement, sel: string): T {
  const el = bar.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
}

export class NoticeHost {
  private home: Node;
  private next: Node | null;
  private modals = new ModalStack();
  /** The dialog marked `under-notice`. */
  private under: HTMLDialogElement | null = null;
  private obs: MutationObserver;

  constructor(
    private bar: HTMLElement,
    private opts: NoticeHostOpts = {},
    root: Node = document.body,
  ) {
    this.home = bar.parentNode!;
    this.next = bar.nextSibling;
    this.obs = new MutationObserver(() => this.update());
    // `open` of any dialog, and dialogs (or the one holding the bar) added or removed.
    this.obs.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    if (typeof ResizeObserver !== 'undefined')
      new ResizeObserver(() => this.fit()).observe(bar, { box: 'border-box' });
    this.update();
  }

  /** A modal dialog is open now (the bar's countdown waits for it). */
  get modalOpen(): boolean {
    return !!this.modals.top;
  }

  /** The dialog holding the bar now, or null (at its place). */
  get dialog(): HTMLDialogElement | null {
    return this.modals.top;
  }

  /**
   * Brings the bar to where it belongs now – called by the observer, and before the bar is shown (#491: the
   * observer runs only after the task that re-rendered or removed the dialog holding it).
   */
  update() {
    const was = this.modalOpen;
    const target = this.modals.update();
    const now: Node = target ?? this.home;
    if (this.bar.parentNode !== now) {
      if (target) target.append(this.bar);
      // Back to its place – also when the dialog holding it was taken out of the page (never lost with it).
      else this.home.insertBefore(this.bar, this.next && this.next.parentNode === this.home ? this.next : null);
      this.bar.classList.toggle('in-dialog', !!target);
      this.fit();
      this.opts.moved?.(!!target);
    }
    if (was !== this.modalOpen) this.opts.modal?.(!was);
  }

  /** The bar's height for the styles, and the dialog it is shown over marked (#645). */
  private fit() {
    const h = this.bar.offsetHeight; // 0 = hidden
    const under = h ? this.modals.top : null;
    // On that dialog, not on the page: a variable of the page makes the browser work out the style of all of it (#773).
    if (under) writeStyle(under, '--notice-h', `${h}px`);
    if (under === this.under) return;
    if (this.under) {
      this.under.classList.remove('under-notice');
      writeStyle(this.under, '--notice-h', null);
    }
    under?.classList.add('under-notice');
    this.under = under;
  }

  disconnect() {
    this.obs.disconnect();
  }
}
