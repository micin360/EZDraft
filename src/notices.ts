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
  /** An older app saved the project (#127): the bar offers how to update. */
  update?: boolean;
}

/** Stays until closed: conflicts to look at, a file to download, a backup to decide about, or an app to update. */
export const sticky = (n: Notice) => n.conflicts > 0 || !!n.download || !!n.backup || !!n.stay || !!n.update;

/** Where the app's versions are published ("Jak aktualizovat", #127). */
export const UPDATE_URL = 'https://github.com/micin360/EZDraft/releases';

/** The message: an older app saved the project at `loc` (`drive:<id>` / `local:<path>`, D-098). */
export function olderNoticeText(loc: string): string {
  const where = loc.startsWith('drive:')
    ? 'Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu. Aktualizujte EZDraft i tam'
    : 'Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení). Aktualizujte EZDraft';
  return `${where} – jinak se u konfliktů mohou druhé verze zobrazit prohozeně. Text se neztratí.`;
}

/**
 * The bar of a project a newer EZDraft wrote (#128, D-099): read-only until this one is updated.
 * 'opened' = its version is shown; 'found' = found where the project is saved, this window's own work shown.
 * `unsaved`: that work could not be kept (a file: the copy failed). `web`: updated by loading the page again.
 */
export function newerBannerText(newer: 'opened' | 'found', where: 'local' | 'drive' | 'memory', o: { unsaved?: boolean; web?: boolean } = {}): string {
  const update = o.web ? 'Obnovte stránku (načte se nejnovější EZDraft)' : 'Aktualizujte EZDraft';
  if (newer === 'opened')
    return `Tento projekt uložila novější verze EZDraftu, než máte tady. Můžete ho číst, tisknout a exportovat (bez částí, kterým tato verze nerozumí), ale ne upravovat. ${update}, nebo si projekt uložte jako kopii (Soubor → Uložit jako).`;
  if (where === 'drive')
    return `Projekt na Google Disku mezitím uložila novější verze EZDraftu, proto je tady jen ke čtení. Vaše změny čekají v tomto zařízení a po ${o.web ? 'obnovení stránky' : 'aktualizaci EZDraftu'} se odešlou a sloučí.`;
  return o.unsaved
    ? 'Soubor projektu mezitím uložila novější verze EZDraftu, proto je tady jen ke čtení. Vaše poslední změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako, jinak se ztratí.'
    : `Soubor projektu mezitím uložila novější verze EZDraftu, proto je tady jen ke čtení. Vaše poslední změny jsou uložené jako samostatný projekt s „(konflikt …)“ v názvu. ${update}.`;
}

/** „Sdílet“ a newer EZDraft's project (#144): not shared from an app that can't write it. */
export const NEWER_SHARE_MSG = 'Projekt uložila novější verze EZDraftu – sdílet ho půjde po aktualizaci EZDraftu.';

/** Before Save as of a newer EZDraft's project (#128): the copy can't have what this version can't read. */
export const newerCopyAsk = (name: string) =>
  `Projekt uložila novější verze EZDraftu. Kopii „${name}“ uloží tato starší verze – části, kterým nerozumí, v ní mohou chybět. Původní projekt zůstane beze změny. Uložit kopii?`;

/**
 * Projects an older app saved (#127): the message is said for the project shown now (its location read at
 * the moment – Save as, a rename or a new file change it without loading), else it waits until that project
 * is loaded. One message per project at a time; told again after it was closed = said again (a newer save).
 */
export class OlderPending {
  /** Told and not closed yet. */
  private locs = new Set<string>();
  /** The project whose message is in the bar (shown or waiting in the queue), null = none. */
  private up: string | null = null;
  constructor(private current: () => string | null) {}

  /** Told for `loc`: true = show it now (its project is shown and its message isn't up already). */
  told(loc: string): boolean {
    this.locs.add(loc);
    if (loc !== this.current() || this.up === loc) return false;
    this.up = loc;
    return true;
  }

  /** The bar's messages dropped (another project, or the same one loaded again). */
  dropped(): void {
    this.up = null;
  }

  /** A project loaded (`loc` = where it is now): true = its message waited – show it now. */
  loaded(loc: string | null): boolean {
    if (!loc || !this.locs.has(loc) || this.up === loc) return false;
    this.up = loc;
    return true;
  }

  /** Its message closed by the user: said again only when told again. */
  closed(): void {
    if (this.up) this.locs.delete(this.up);
    this.up = null;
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
