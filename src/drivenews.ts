/**
 * A newer version of the open project on Google Drive (#828, D-272): looked for after coming back to the window, said in a
 * bar under the toolbar, loaded only when the user asks for it. What is newer and how it is loaded decides the store.
 */
import { announce } from './announce';
import { formatDate } from './identity';
import type { DriveNews } from './store';

/** Drive is asked at most once in this time. */
export const ASK_GAP_MS = 60_000;

export interface BackCheckHost {
  /** One small question; `skipped` = nothing to ask about, `offline` = asked once the connection is back. */
  ask(): Promise<'asked' | 'skipped' | 'offline'>;
  /** Drive didn't answer because of the network (asked once more). */
  lost(e: unknown): boolean;
  /** Calls `fn` once Drive is reachable again; returns how to stop waiting. */
  whenOnline(fn: () => void): () => void;
  /** The window is the one being used. */
  inFront(): boolean;
}

/** Only a return to the window asks, nothing is repeated in the background: one sooner than the gap is asked about when the gap is over. */
export class BackCheck {
  private last = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopWaiting: (() => void) | null = null;
  private running = false;

  constructor(
    private host: BackCheckHost,
    private gapMs = ASK_GAP_MS,
    private now: () => number = () => performance.now(),
  ) {}

  back(): void {
    this.go(true);
  }

  private go(again: boolean): void {
    if (this.running || !this.host.inFront()) return;
    const wait = this.last + this.gapMs - this.now();
    if (wait > 0) return this.later(wait, again);
    void this.run(again);
  }

  private later(ms: number, again: boolean): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.go(again);
    }, ms);
  }

  private async run(again: boolean): Promise<void> {
    this.running = true;
    this.stopWaiting?.();
    this.stopWaiting = null;
    clearTimeout(this.timer);
    this.timer = undefined;
    const before = this.last;
    this.last = this.now();
    try {
      const r = await this.host.ask();
      if (r !== 'asked') this.last = before;
      if (r === 'offline') {
        this.stopWaiting = this.host.whenOnline(() => {
          this.stopWaiting?.();
          this.stopWaiting = null;
          this.go(again);
        });
      }
    } catch (e) {
      // Just woken up the computer may have no network yet: once more, not again and again.
      if (again && this.host.lost(e)) this.later(this.gapMs, false);
    } finally {
      this.running = false;
    }
  }
}

export function newsText(n: DriveNews): string {
  const when = n.at ? formatDate(new Date(n.at).toISOString()) : '';
  return `Na Google Disku je novější verze projektu${when ? ` (${when})` : ''}.${n.unsent ? ' Vaše neodeslané změny se s ní po načtení sloučí.' : ''}`;
}
export const LOADED_MSG = 'Novější verze projektu je načtená.';

export interface NewsBarHost {
  /** What is newer about the open project; null = nothing (or nothing to be said about it). */
  news(): DriveNews | null;
  /** True = it is shown (false: opened anew, another project meanwhile, another bar says why not). */
  load(): Promise<boolean>;
  errText(e: unknown): string;
  /** The bar went away while it had the focus. */
  left(): void;
}

export class NewsBar {
  private bar = document.getElementById('news-banner')!;
  private text = document.getElementById('news-text')!;
  private loadBtn = document.getElementById('news-load') as HTMLButtonElement;
  /** Closed by the user: this version isn't offered again, a newer one is. */
  private closed = '';
  private busy = false;
  private why: { place: string; text: string } | null = null;

  constructor(private host: NewsBarHost) {
    const close = document.getElementById('news-close')!;
    this.loadBtn.addEventListener('click', () => void this.load());
    close.addEventListener('click', () => {
      this.closed = this.host.news()?.place ?? '';
      this.render();
    });
    // The caret stays in the script while the mouse is used here.
    for (const b of [this.loadBtn, close]) b.addEventListener('mousedown', (e) => e.preventDefault());
  }

  render(): void {
    const n = this.host.news();
    if (!n || (n.place === this.closed && !this.busy)) {
      const had = !this.bar.hidden && this.bar.contains(document.activeElement);
      this.bar.hidden = true;
      this.why = null;
      if (had) this.host.left();
      return;
    }
    const why = this.why?.place === n.place ? this.why.text : '';
    const text = why ? `${why} ${newsText(n)}` : newsText(n);
    const fresh = this.bar.hidden;
    this.bar.hidden = false;
    if (this.text.textContent !== text) this.text.textContent = text;
    // Not `disabled`: the focus would be lost.
    this.loadBtn.setAttribute('aria-disabled', String(this.busy));
    const label = this.busy ? 'Načítám…' : 'Načíst';
    if (this.loadBtn.textContent !== label) this.loadBtn.textContent = label;
    // Read once, when it comes; not again with another time or with what is typed meanwhile.
    if (fresh) announce(text);
  }

  private async load(): Promise<void> {
    const n = this.host.news();
    if (!n || this.busy) return;
    this.busy = true;
    this.why = null;
    this.render();
    announce('Načítám…');
    let why = '';
    let done = false;
    try {
      done = await this.host.load();
    } catch (e) {
      why = `Načíst se nepodařilo: ${this.host.errText(e)}`.replace(/([^.!?])$/, '$1.');
    }
    this.busy = false;
    const now = this.host.news();
    // (Loaded, or another project opened: there is nothing to say it about.)
    if (why && now) {
      this.why = { place: now.place, text: why };
      announce(why, { urgent: true });
    } else if (done) announce(LOADED_MSG);
    this.render();
  }
}
