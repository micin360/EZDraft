/**
 * The message bar's order (D-064, D-085, #115) without DOM: a message that stays (conflicts, or a file to
 * download) is never replaced unread – the next ones wait and are shown one by one after it is closed.
 * Another project drops them all (they belong to the previous one).
 */
import { CANVAS_PARTS, levelOf, writeLevelOf, type CanvasPart } from './caps';
import { LINES_LEVEL, lineMap, type Project } from './types';

export interface Notice {
  text: string;
  conflicts: number;
  copies: number;
  /** A conflict copy kept in this browser: downloaded straight from the click (#115). */
  download?: { name: string; content: string };
  /** A backup with changes that aren't in its file (#66): opened, downloaded or left for the start page from the bar. */
  backup?: { id: string; at: number };
  /** A text whose card, note or scene is gone (#827): copied, made a new note (`note`), or thrown away from the bar. */
  gone?: { field: string; text: string; note: boolean };
  /** Advice the user must not miss (a backup opened unsaved: save it elsewhere – #66): stays until closed. */
  stay?: boolean;
  /** An older app saved the project (#127): the bar offers how to update. */
  update?: boolean;
  /** Work not saved or data lost: read out at once by screen readers (#598). */
  urgent?: boolean;
  /** Messages of one kind (a writing sprint's, #491): a newer one replaces the older one, shown or waiting. */
  kind?: string;
}

/** The kind of the messages about the name of the shared project `pid` (#678): only the last one is true. */
export const titleKind = (pid: string) => `title:${pid}`;
/** Its words are said to screen readers in the place of the older ones of the kind, too. */
export const isTitleKind = (kind?: string) => !!kind?.startsWith('title:');

/** Stays until closed: conflicts to look at, a file to download, a backup to decide about, or an app to update. */
export const sticky = (n: Notice) => n.conflicts > 0 || !!n.download || !!n.backup || !!n.gone || !!n.stay || !!n.update;

/** An older app's project whose story lines were joined into one list (D-132), until it is saved. */
export const LINES_JOINED_MSG =
  'Dějové linky scénáře a Beat Boardu jsou teď jeden seznam (linky se stejným názvem se spojily, barvu mají z Beat Boardu). Starší verze EZDraftu projekt po uložení otevřou jen ke čtení – aktualizujte EZDraft i na ostatních zařízeních.';

/**
 * Scenes whose story line no line of the project knows (#195, D-132), in a project an older app saved last:
 * that app drops a line's further aliases when it saves (e.g. „Uložit kopii“ of a project of one list), so
 * the scenes of a line another one was moved into show without a line. Counted, never fixed (no data are
 * changed). Only a version stamped by an older app (level < 5) with no write level of one list (`rw` < 5) –
 * never a project without a stamp (new, imported, a shared one read as a guest), a merge with this app's
 * work (`rw` 5) or this app's own save, where a line deleted without a target leaves its key on purpose.
 */
export function strayLineScenes(p: Pick<Project, 'rev' | 'blocks' | 'beatBoard'>): number {
  if (!p.rev || levelOf(p) >= LINES_LEVEL || writeLevelOf(p) >= LINES_LEVEL) return 0;
  const lines = lineMap(p.beatBoard.lanes);
  return p.blocks.filter((b) => b.type === 'scene' && b.color && !lines.has(b.color)).length;
}

/** The message of `strayLineScenes` (Czech plural). */
export function strayLineText(n: number): string {
  const one = n === 1;
  const scenes = one ? '1 scéna má' : n >= 2 && n <= 4 ? `${n} scény mají` : `${n} scén má`;
  return `${scenes} dějovou linku, kterou projekt nezná – nejspíš ji při uložení zahodila starší verze EZDraftu. ${one ? 'Scéna se teď ukazuje' : 'Scény se teď ukazují'} bez linky; linku ${one ? 'jí' : 'jim'} dáte na Nástěnce nebo v panelu scén. Aktualizujte EZDraft i na ostatních zařízeních.`;
}

/** Where the app's versions are published ("Jak aktualizovat", #127). */
export const UPDATE_URL = 'https://github.com/micin360/EZDraft/releases';

/** What the canvas parts are called in the message (#149). */
const PART_NAMES: Record<CanvasPart, string> = {
  pos: 'rozmístění kartiček na plátně',
  type: 'typy kartiček',
  links: 'vazby mezi kartičkami',
  scenes: 'další scény kartiček',
  chrono: 'chronologii příběhu',
  seq: 'sekvence aktů',
  tags: 'linky, postavy a hodnoty kartiček',
  shots: 'záběry scén',
  colors: 'barvy záhlaví scén a postav',
  layout: 'cílový počet stran a přizpůsobené rozvržení stránek',
  rules: 'šířku řádku a pravidlo dělení přes stranu',
  research: 'poznámky rešerše, zdroje a citace',
  elements: 'záběry, obecný text a nové akty ve scénáři',
};

/**
 * The message: an older app saved the project at `loc` (`drive:<id>` / `local:<path>`, D-098). `lost`: the
 * canvas parts this device knew and that version doesn't have (#149, D-114) – named, as they may be missing now.
 */
export function olderNoticeText(loc: string, lost: readonly CanvasPart[] = []): string {
  const drive = loc.startsWith('drive:');
  const update = drive ? 'Aktualizujte EZDraft i tam' : 'Aktualizujte EZDraft';
  if (lost.length) {
    const names = lost.map((p) => PART_NAMES[p]);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} a ${names[names.length - 1]}` : names[0];
    const who = drive
      ? 'Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu'
      : 'Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení)';
    // A single part named in the singular („rozmístění“, „chronologii“): „může“.
    const may = lost.length === 1 && (lost[0] === 'pos' || lost[0] === 'chrono') ? 'může' : 'mohou';
    return `${who}, která nezná ${list} – v projektu teď ${may} chybět. ${update}. Text scénáře se neztratí.`;
  }
  const where = drive
    ? `Projekt na Google Disku mezitím uložilo zařízení se starší verzí EZDraftu. ${update}`
    : `Soubor projektu mezitím uložil EZDraft ve starší verzi (na tomto nebo jiném zařízení). ${update}`;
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
  /** Told and not closed yet, with the canvas parts any of its told saves may have left out (#149). */
  private locs = new Map<string, Set<CanvasPart>>();
  /** The project whose message is in the bar (shown or waiting in the queue), null = none. */
  private up: string | null = null;
  constructor(private current: () => string | null) {}

  /** Told for `loc`: true = show it now (its project is shown and its message isn't up already). */
  told(loc: string, lost: readonly CanvasPart[] = []): boolean {
    const had = this.locs.get(loc) ?? new Set<CanvasPart>();
    for (const p of lost) had.add(p);
    this.locs.set(loc, had);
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

  /** Whether `loc`'s message is in the bar now (shown or waiting in the queue). */
  isUp(loc: string): boolean {
    return this.up === loc;
  }

  /** The canvas parts to name in `loc`'s message (#149), in a fixed order; none = []. */
  lost(loc: string): CanvasPart[] {
    const had = this.locs.get(loc);
    return had ? CANVAS_PARTS.filter((p) => had.has(p)) : [];
  }

  /** Its message closed by the user: said again only when told again (with that save's parts only). */
  closed(): void {
    if (this.up) this.locs.delete(this.up);
    this.up = null;
  }
}

export class NoticeQueue {
  shown: Notice | null = null;
  private waiting: Notice[] = [];
  /** Kinds no longer true while the bar was covered (`unsay`). */
  private later = new Set<string>();

  /**
   * 'show' = show it now (replacing a message that doesn't stay, or one of its kind); 'wait' = after the one
   * shown. One of a kind drops the waiting ones of that kind (#491: out of date, never shown later).
   */
  offer(n: Notice): 'show' | 'wait' {
    if (n.kind) this.later.delete(n.kind);
    if (n.kind) this.waiting = this.waiting.filter((w) => w.kind !== n.kind);
    if (this.shown && sticky(this.shown) && !(n.kind && this.shown.kind === n.kind)) {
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

  /**
   * The text of the message `pick` finds (shown or waiting) replaced – a later save told more (#149).
   * 'shown' = the bar shows it now (its text is to be set there too), 'waiting', or null = none such.
   */
  retext(pick: (n: Notice) => boolean, text: string): 'shown' | 'waiting' | null {
    if (this.shown && pick(this.shown)) {
      this.shown = { ...this.shown, text };
      return 'shown';
    }
    const i = this.waiting.findIndex(pick);
    if (i < 0) return null;
    this.waiting[i] = { ...this.waiting[i], text };
    return 'waiting';
  }

  /**
   * Messages of `kind` no longer true (#555: a sprint taken by another window): the waiting ones dropped; true =
   * the shown one is such (to be closed – the next one shown).
   */
  forget(kind: string): boolean {
    this.waiting = this.waiting.filter((w) => w.kind !== kind);
    return this.shown?.kind === kind;
  }

  /**
   * As `forget`; `covered` = the bar is under the Projects page (#678): the shown one goes when it is seen again
   * (`uncover`) – the next one would be shown, and gone, unseen.
   */
  unsay(kind: string, covered: boolean): boolean {
    if (!this.forget(kind)) return false;
    if (covered) this.later.add(kind);
    return !covered;
  }

  /** The bar is seen again: true = the shown message is no longer true (to be closed). */
  uncover(): boolean {
    const gone = !!this.shown?.kind && this.later.has(this.shown.kind);
    this.later.clear();
    return gone;
  }

  /** Whether a message of `kind` is shown or waits: true still, and not closed by the user yet. */
  has(kind: string): boolean {
    return !this.later.has(kind) && (this.shown?.kind === kind || this.waiting.some((w) => w.kind === kind));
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
