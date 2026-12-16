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
  /** An older app saved the project (#127): the bar offers how to update. */
  update?: boolean;
}

/** Stays until closed: conflicts to look at, a file to download, or an app to update. */
export const sticky = (n: Notice) => n.conflicts > 0 || !!n.download || !!n.update;

/** Where the app's versions are published ("Jak aktualizovat", #127). */
export const UPDATE_URL = 'https://github.com/micin360/EZDraft/releases';

/** The message: an older app saved the project at `loc` (`drive:<id>` / `local:<path>`, D-098). */
export function olderNoticeText(loc: string): string {
  const where = loc.startsWith('drive:')
    ? 'Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu. Aktualizujte EZDraft i tam'
    : 'Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení). Aktualizujte ho';
  return `${where} – jinak se u konfliktů mohou druhé verze zobrazit prohozeně nebo se značkou navíc. Text se neztratí.`;
}

/**
 * Projects an older app saved, told before they were shown (#127): the message waits for its project –
 * shown when that project is the one shown (now, or once it is loaded), never for another one.
 */
export class OlderPending {
  private locs = new Set<string>();
  /** The project shown now (its location), null = none / not saved anywhere. */
  shownLoc: string | null = null;

  /** Told for `loc`: true = show it now (its project is shown), else it waits. */
  told(loc: string): boolean {
    if (loc === this.shownLoc) return true;
    this.locs.add(loc);
    return false;
  }

  /** A project shown: true = its message waited – show it now (once). */
  shown(loc: string | null): boolean {
    this.shownLoc = loc;
    return !!loc && this.locs.delete(loc);
  }
}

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
