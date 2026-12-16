/**
 * The message bar's order (D-064, D-085, #115) without DOM: a message that stays (conflicts, or a file to
 * download) is never replaced unread – the next ones wait and are shown one by one after it is closed.
 * Another project drops them all (they belong to the previous one).
 */
export interface Notice {
  text: string;
  conflicts: number;
  copies: number;
  /** A conflict copy kept in this browser: downloaded straight from the click (#115). */
  download?: { name: string; content: string };
  /** A backup with changes that aren't in its file (#66): opened, downloaded or left for the start page from the bar. */
  backup?: { id: string; at: number };
  /** Advice the user must not miss (a backup opened unsaved: save it elsewhere – #66): stays until closed. */
  stay?: boolean;
}

/** Stays until closed: conflicts to look at, a file to download, or a backup to decide about. */
export const sticky = (n: Notice) => n.conflicts > 0 || !!n.download || !!n.backup || !!n.stay;

export class NoticeQueue {
  shown: Notice | null = null;
  private waiting: Notice[] = [];

  /** 'show' = show it now (replacing a message that doesn't stay); 'wait' = after the one shown. */
  offer(n: Notice): 'show' | 'wait' {
    if (this.shown && sticky(this.shown)) {
      this.waiting.push(n);
      return 'wait';
    }
    this.shown = n;
    return 'show';
  }

  /** The shown one closed: the next waiting one (now shown), or null. */
  close(): Notice | null {
    this.shown = this.waiting.shift() ?? null;
    return this.shown;
  }

  /** Another project: nothing shown, nothing waiting. */
  drop(): void {
    this.waiting = [];
    this.shown = null;
  }

  get pending(): number {
    return this.waiting.length;
  }
}
