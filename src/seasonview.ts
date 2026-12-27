/**
 * TV season outline (#361, D-180) – the app's part: the status bar's „Série“, the dialog of episodes,
 * „Vytvořit scénáře epizod“, opening linked cards and files, and the exchange of changes on opening and on
 * returning to the window. The logic is in season.ts; main.ts only wires the host.
 *
 * Where the files are is known to this device only (IndexedDB, as a branch's – D-179): paths of a computer are
 * never shared; on another device a file is picked once („Najít…“) and checked by its ids. Every window writes
 * only its own file; the other file is only read.
 */
import { announce } from './announce';
import { holdsHere, NOW_READONLY, OTHER_PROJECT } from './askdelete';
import { openModal } from './focusreturn';
import { errText, FS_MISSING } from './local/access';
import { damagedFileText } from './neterror';
import { getDoc, putDoc } from './local/db';
import type { SeasonHooks } from './beatboard';
import { cardLink, columnsToMake, episodeColumns, exchange, makeEpisode, markMade, seasonShows, type ExchangeResult } from './season';
import { normalizeProject, Project } from './types';

export interface SeasonHost {
  /** The open project, with what was typed (updates it first – never from inside the app's refresh). */
  project(): Project;
  /** The open project as shown, without updating it (the Beat Board's drawing, the status bar). */
  shown(): Project;
  /** The open project's location key (`local:…`, `drive:…`); null = unsaved or a colleague's (a guest). */
  locKey(): string | null;
  /** Read-only now (another window, a viewer, a newer app): nothing is changed. */
  refused(): boolean;
  /** A project file's content at a location key, without opening it. */
  /** `auto`: an automatic exchange – a file access the user declined in this run is not asked for again. */
  readKey(key: string, auto?: boolean): Promise<string>;
  /** Opens the project at a location key in this window; false = not opened. */
  openKey(key: string): Promise<boolean>;
  /** A project file picked by the user (its location key when known); null = cancelled. */
  pickFile(): Promise<{ content: string; key?: string } | null>;
  /** Saves `p` as a new project next to the location `near` without opening it: its location key, or why not. */
  createNear(p: Project, title: string, near: string): Promise<{ key: string } | { error: string }>;
  /** Runs the making of them all: closing the window waits for it (#765). */
  during?(run: () => Promise<void>): Promise<void>;
  /** Shows a changed copy of the open project as a colleague's change (never a step of Zpět), saved. */
  apply(next: Project): void;
  /** The Beat Board with a card selected (after opening the other file). */
  showBeat(id: string | null): void;
  author(): string;
  say(text: string): void;
  confirm(message: string, ok: string): Promise<boolean>;
}

/** Device keys: where a season's file is, where its episode's file is (location keys). */
const SEASON_LOC = 'ssloc:';
const EPISODE_LOC = 'seloc:';
const okKey = (v: unknown): string | null => (typeof v === 'string' && /^(local|drive):./.test(v) && v.length <= 4096 ? v : null);

export async function seasonPlace(sid: string): Promise<string | null> {
  return okKey((await getDoc(SEASON_LOC + sid))?.content);
}
export async function episodePlace(sid: string, eid: string): Promise<string | null> {
  return okKey((await getDoc(`${EPISODE_LOC}${sid}:${eid}`))?.content);
}
async function remember(key: string, loc: string): Promise<void> {
  if ((await getDoc(key))?.content !== loc) await putDoc({ key, content: loc });
}
export const rememberSeason = (sid: string, loc: string) => remember(SEASON_LOC + sid, loc);
export const rememberEpisode = (sid: string, eid: string, loc: string) => remember(`${EPISODE_LOC}${sid}:${eid}`, loc);

/** Which projects of this device are seasons / episodes (location key → 's' / 'e'), for the start page's cards. */
const KINDS_KEY = 'aidraft.seasonKinds';
const KINDS_MAX = 500;
function readKinds(): Record<string, 's' | 'e'> {
  try {
    const v = JSON.parse(localStorage.getItem(KINDS_KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, 's' | 'e'> = Object.create(null) as Record<string, 's' | 'e'>;
    for (const [k, x] of Object.entries(v)) if (okKey(k) && (x === 's' || x === 'e')) out[k] = x;
    return out;
  } catch {
    return {};
  }
}
/** A project's kind on the start page: 'season', 'episode', or null (an ordinary project / not known here). */
export function seasonKindOf(key: string): 'season' | 'episode' | null {
  const k = readKinds()[key];
  return k === 's' ? 'season' : k === 'e' ? 'episode' : null;
}
export function noteSeasonKind(key: string, kind: 'season' | 'episode' | null): void {
  const all = readKinds();
  const v = kind === 'season' ? 's' : kind === 'episode' ? 'e' : undefined;
  if (all[key] === v) return;
  if (v) all[key] = v;
  else delete all[key];
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - KINDS_MAX))) delete all[k];
  try {
    localStorage.setItem(KINDS_KEY, JSON.stringify(all));
  } catch {
    /* a full storage only loses the badge */
  }
}

/** The exchange on returning to the window: at most this often (ms). */
const FOCUS_GAP = 15_000;

/** A file of the other side as read: its project, or why it could not be. */
type Read = { p: Project } | { error: string; missing?: boolean };

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const button = (text: string, cls = 'btn', title?: string) => {
  const b = h('button', cls, text);
  b.type = 'button';
  if (title) b.title = title;
  return b;
};
// A raw file system error in Czech, never its English text with the path (#500).
const errMsg = errText;

/** Why an episode's / the season's file can't be read, as the dialog says it (a file not there: use Najít…, #500). */
export const unreadable = (why: string) => (why === FS_MISSING ? 'soubor nebyl nalezen – použijte Najít…' : why);
const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);

/** What one exchange did, in words (empty = nothing). */
export function exchangeSentence(r: Pick<ExchangeResult, 'taken' | 'conflicts' | 'added' | 'entities'>, from: string, there: string): string {
  const parts: string[] = [];
  if (r.taken) parts.push(`${r.taken} ${plural(r.taken, 'úprava kartičky', 'úpravy kartiček', 'úprav kartiček')}`);
  if (r.added) parts.push(`${r.added} ${plural(r.added, 'nová kartička', 'nové kartičky', 'nových kartiček')}`);
  if (r.entities) parts.push(`${r.entities} ${plural(r.entities, 'položka Bible', 'položky Bible', 'položek Bible')}`);
  let s = parts.length ? `Převzato ${from}: ${parts.join(', ')}.` : '';
  if (r.conflicts) s += `${s ? ' ' : ''}${r.conflicts} ${plural(r.conflicts, 'kartička se změnila', 'kartičky se změnily', 'kartiček se změnilo')} tady i ${there} – zůstala verze tohoto souboru, druhá je v seznamu Konflikty sloučení.`;
  return s;
}

export class SeasonView {
  readonly el: HTMLDialogElement;
  private body: HTMLElement;
  private status: HTMLElement;
  private chip: HTMLButtonElement | null = null;
  /** Episodes' files as last read (season) / the season's (key '' – episode): their state for the dialog. */
  private states = new Map<string, string>();
  private busy = false;
  private lastRun = 0;
  private seen = '';

  /** The Beat Board's hooks (beatboard.ts SeasonHooks): always set, inactive for an ordinary project. */
  readonly hooks: SeasonHooks = {
    word: () => (this.host.shown().season ? 'Epizoda' : null),
    colNote: (actId) => {
      const s = this.host.shown().season;
      if (!s) return null;
      return actId in s.eps ? (this.states.get(actId) === 'missing' ? 'Scénář: soubor nenalezen' : 'Scénář vytvořen') : 'Bez scénáře';
    },
    linkOf: (beatId) => {
      const l = cardLink(this.host.shown(), beatId);
      if (!l) return null;
      return l.kind === 'episode' ? 'Propojeno s kartičkou ve scénáři epizody (Alt+Enter: otevřít)' : 'Propojeno s kartičkou série (Alt+Enter: otevřít)';
    },
    inspector: (beatId) => {
      const l = cardLink(this.host.shown(), beatId);
      if (!l) return null;
      const box = h('div', 'season-insp');
      const open = button(l.kind === 'episode' ? 'Otevřít v epizodě' : 'Otevřít v sérii', 'btn', 'Otevře propojenou kartičku v druhém souboru (Alt+Enter)');
      open.setAttribute('aria-keyshortcuts', 'Alt+Enter');
      open.addEventListener('click', () => void this.openLink(beatId));
      box.append(h('p', 'muted small', l.kind === 'episode' ? 'Kartička je propojená se scénářem epizody – úpravy se přenesou při otevření.' : 'Kartička je ze série – úpravy se přenesou při otevření.'), open);
      return box;
    },
    openLink: (beatId) => void this.openLink(beatId),
  };

  constructor(private host: SeasonHost) {
    const d = h('dialog', 'season-dialog');
    d.setAttribute('aria-labelledby', 'ssn-title');
    const head = h('div', 'ssn-head');
    const title = h('h2', '', 'Série');
    title.id = 'ssn-title';
    const close = button('Zavřít');
    close.addEventListener('click', () => d.close());
    head.append(title, close);
    this.status = h('p', 'ssn-status');
    this.body = h('div', 'ssn-body');
    d.append(head, this.status, this.body);
    this.el = d;
  }

  private sayHere(text: string) {
    this.status.textContent = text;
    announce(text);
  }

  /** The project shown changed (opened, saved elsewhere, edited): the status bar, the places, the dialog. */
  refresh() {
    const p = this.host.shown();
    const key = this.host.locKey();
    const id = p.season?.id ?? (p.episode ? `${p.episode.sid}:${p.episode.eid}` : '');
    const seen = `${key}|${id}`;
    document.body.dataset.season = p.season ? 'season' : p.episode ? 'episode' : '';
    if (seen !== this.seen) {
      this.seen = seen;
      this.states.clear();
      // A season's file shows its board (it has no script).
      if (p.season && !seasonShows(p, document.body.dataset.view ?? '')) this.host.showBeat(null);
      // Its own place remembered on this device: the other side finds it there.
      if (key && p.season) void rememberSeason(p.season.id, key);
      if (key && p.episode) void rememberEpisode(p.episode.sid, p.episode.eid, key);
      if (key) noteSeasonKind(key, p.season ? 'season' : p.episode ? 'episode' : null);
      // A season / an episode just opened: the exchange runs once.
      // After the app's refresh (never inside it): reading the open project updates it first.
      if (id) setTimeout(() => void this.exchangeNow(false), 0);
    }
    this.updateChip();
    if (this.el.open) this.render();
  }

  /** The Beat Board changed the open project (an episode added or removed, Zpět): the status bar's count and the dialog (#489). */
  boardChanged() {
    this.updateChip();
    if (this.el.open) this.render();
  }

  /** The window got the focus back: the exchange again (not too often). */
  focused() {
    const p = this.host.shown();
    if ((p.season || p.episode) && Date.now() - this.lastRun > FOCUS_GAP) void this.exchangeNow(false);
  }

  private updateChip() {
    const p = this.host.shown();
    if (!this.chip) {
      const anchor = document.getElementById('st-branch');
      if (!anchor) return;
      this.chip = button('', 'st st-season');
      this.chip.addEventListener('click', () => void this.open());
      anchor.after(this.chip);
    }
    const c = this.chip;
    c.hidden = !p.season && !p.episode;
    if (p.season) {
      const cols = episodeColumns(p);
      const made = cols.filter((x) => x.made !== undefined).length;
      c.textContent = `Série · ${made}/${cols.length} ${plural(cols.length, 'scénář', 'scénáře', 'scénářů')}`;
      c.title = 'Série – epizody a jejich scénáře, Vytvořit scénáře epizod (Ctrl+K: Série)';
    } else if (p.episode) {
      c.textContent = `Epizoda série${p.episode.name ? ` „${p.episode.name}“` : ''}`;
      c.title = 'Otevřít sérii, převzít změny ze série (Ctrl+K: Série)';
    }
  }

  /** The dialog Série (the status bar, the palette). */
  async open(): Promise<void> {
    const p = this.host.shown();
    if (!p.season && !p.episode) return this.host.say('Otevřený projekt není série ani epizoda série. Novou sérii založíte na úvodní stránce (Nový projekt › Série).');
    if (!this.el.isConnected) document.body.append(this.el);
    this.sayHere('');
    this.render();
    if (!this.el.open) openModal(this.el);
  }

  private render() {
    const p = this.host.shown();
    this.body.replaceChildren();
    if (p.season) {
      const cols = episodeColumns(p);
      const todo = columnsToMake(p).length;
      const tools = h('div', 'ssn-acts');
      const make = button(todo ? `Vytvořit scénáře epizod (${todo})` : 'Vytvořit scénáře epizod', 'btn primary', 'Pro každou epizodu bez scénáře založí vedle souboru série nový projekt s jejími kartičkami');
      make.disabled = !todo || this.host.refused();
      make.addEventListener('click', () => void this.createEpisodes());
      const sync = button('Převzít změny teď', 'btn', 'Načte scénáře epizod a převezme změny propojených kartiček');
      sync.addEventListener('click', () => void this.exchangeNow(true));
      tools.append(make, sync);
      const list = h('ul', 'ssn-list');
      for (const c of cols) {
        const li = h('li', 'ssn-ep');
        li.append(h('strong', '', c.act.name || `Epizoda ${c.index + 1}`), h('span', 'muted small', `${c.beats.length} ${plural(c.beats.length, 'kartička', 'kartičky', 'kartiček')}`));
        const st = this.states.get(c.act.id);
        if (c.made === undefined) li.append(h('span', 'ssn-state', 'Bez scénáře'));
        else {
          li.append(h('span', 'ssn-state' + (st && st !== 'ok' ? ' warn' : ''), st === 'missing' ? 'Soubor nenalezen' : st && st !== 'ok' ? `Nejde přečíst: ${unreadable(st)}` : 'Scénář vytvořen'));
          const open = button('Otevřít');
          open.addEventListener('click', () => void this.openEpisode(c.act.id, null));
          const find = button('Najít…', 'btn', 'Vybrat soubor scénáře epizody (přesunutý, přejmenovaný, nebo na jiném zařízení)');
          find.addEventListener('click', () => void this.findEpisode(c.act.id));
          li.append(open, find);
        }
        list.append(li);
      }
      this.body.append(tools, list, h('p', 'muted small', 'Každá epizoda je samostatný projekt. Kartičky propojené se scénářem epizody se při otevření a návratu do okna přenesou oběma směry; smazání se nepřenáší. Postavy a místa z Bible série jsou v Bibli každé epizody.'));
    } else if (p.episode) {
      const st = this.states.get('');
      const box = h('section', 'ssn-this');
      box.append(h('h3', '', `Epizoda série${p.episode.name ? ` „${p.episode.name}“` : ''}`));
      if (st && st !== 'ok') box.append(h('p', 'ssn-state warn', st === 'missing' ? 'Soubor série v tomto zařízení není známý – najděte ho.' : `Soubor série nejde přečíst: ${unreadable(st)}`));
      const acts = h('div', 'ssn-acts');
      const open = button('Otevřít sérii', 'btn primary');
      open.addEventListener('click', () => void this.openSeason(null));
      const sync = button('Převzít změny teď');
      sync.addEventListener('click', () => void this.exchangeNow(true));
      const find = button('Najít soubor série…', 'btn', 'Vybrat soubor série (přesunutý, přejmenovaný, nebo na jiném zařízení)');
      find.addEventListener('click', () => void this.findSeason());
      acts.append(open, sync, find);
      box.append(acts, h('p', 'muted small', 'Kartičky z řádku „Ze série“ a postavy a místa ze série se s ní drží v souladu – při otevření a při návratu do okna.'));
      this.body.append(box);
    }
  }

  // ------------------------------------------------------------------ reading the other side

  private async read(key: string | null, auto = false): Promise<Read> {
    if (!key) return { error: 'soubor není v tomto zařízení známý', missing: true };
    try {
      return { p: normalizeProject(JSON.parse(await this.host.readKey(key, auto))) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }

  /**
   * Reads the other side and takes over what changed there. `told`: by the user (says the result even when
   * nothing changed). The open project is copied only after every file was read: what was typed meanwhile stays.
   */
  async exchangeNow(told: boolean): Promise<void> {
    const p0 = this.host.project();
    if (!p0.season && !p0.episode) return;
    if (this.busy) return;
    const key0 = this.host.locKey();
    if (!key0) {
      if (told) this.report('Projekt je neuložený nebo sdílený od kolegy – změny přenese jen vlastník souboru.');
      return;
    }
    if (this.host.refused()) {
      if (told) this.report('Projekt je teď jen pro čtení – změny se nepřenesou.');
      return;
    }
    this.busy = true;
    this.lastRun = Date.now();
    try {
      const reads: { id: string; name: string; r: Read }[] = [];
      if (p0.season) {
        const sid = p0.season.id;
        // Every made episode – also one whose column was deleted since (its cards still come back here).
        const cols = new Map(episodeColumns(p0).map((c) => [c.act.id, c]));
        for (const eid of Object.keys(p0.season.eps)) {
          const c = cols.get(eid);
          reads.push({ id: eid, name: c ? c.act.name || `Epizoda ${c.index + 1}` : 'odstraněná epizoda', r: await this.read(await episodePlace(sid, eid), !told) });
        }
      } else if (p0.episode) {
        reads.push({ id: '', name: p0.episode.name || 'série', r: await this.read(await seasonPlace(p0.episode.sid), !told) });
      }
      // Still the same project in this window, still writable.
      if (this.host.locKey() !== key0 || this.host.refused()) return;
      const next = JSON.parse(JSON.stringify(this.host.project())) as Project;
      const who = { now: Date.now(), by: this.host.author() };
      const sum: ExchangeResult = { changed: false, taken: 0, conflicts: 0, added: 0, entities: 0 };
      const notes: string[] = [];
      for (const { id, name, r } of reads) {
        if ('error' in r) {
          this.states.set(id, r.missing ? 'missing' : r.error);
          continue;
        }
        const ok = next.season ? r.p.episode?.sid === next.season.id && r.p.episode.eid === id : next.episode ? r.p.season?.id === next.episode.sid : false;
        if (!ok) {
          this.states.set(id, 'na místě je jiný soubor');
          continue;
        }
        this.states.set(id, 'ok');
        const res = exchange(next, r.p, who);
        for (const k of ['taken', 'conflicts', 'added', 'entities'] as const) sum[k] += res[k];
        sum.changed ||= res.changed;
        const s = next.season ? exchangeSentence(res, `z epizody „${name}“`, `v epizodě „${name}“`) : exchangeSentence(res, 'ze série', 'v sérii');
        if (s) notes.push(s);
      }
      if (sum.changed) this.host.apply(next);
      const bad = [...this.states.values()].filter((v) => v !== 'ok').length;
      if (notes.length) this.report(notes.join(' '));
      else if (told) this.report(bad ? `Nic nového. ${bad} ${plural(bad, 'soubor nešel', 'soubory nešly', 'souborů nešlo')} přečíst – najdete je v dialogu Série.` : 'Nic nového – série a epizody jsou v souladu.');
    } finally {
      this.busy = false;
      this.updateChip();
      if (this.el.open) this.render();
    }
  }

  private report(text: string) {
    if (this.el.open) this.sayHere(text);
    else this.host.say(text);
  }

  // ------------------------------------------------------------------ making episodes

  /** „Vytvořit scénáře epizod“: one new project per column without a script, next to the season's file. */
  async createEpisodes(): Promise<void> {
    const p0 = this.host.project();
    if (!p0.season) return this.host.say('„Vytvořit scénáře epizod“ je v souboru série.');
    const near = this.host.locKey();
    if (!near) return this.report('Nejdřív sérii uložte jako soubor (Soubor → Uložit jako) – scénáře epizod vzniknou vedle ní.');
    if (this.host.refused()) return this.report('Série je teď jen pro čtení.');
    const todo = columnsToMake(p0);
    if (!todo.length) return this.report('Všechny epizody už scénář mají.');
    if (this.busy) return;
    const names = todo.map((c) => c.act.name || `Epizoda ${c.index + 1}`);
    if (!(await this.host.confirm(`Vytvořit ${todo.length} ${plural(todo.length, 'scénář epizody', 'scénáře epizod', 'scénářů epizod')} vedle souboru série?\n\n${names.join(', ')}\n\nKaždý bude samostatný projekt s kartičkami své epizody v řádku „Ze série“ a s postavami a místy ze série. Nic existujícího se nepřepíše; Zpět vytvořené soubory nemaže.`, 'Vytvořit'))) return;
    // Another project or read-only meanwhile (#575).
    if (this.host.locKey() !== near || !this.host.project().season) return this.report(OTHER_PROJECT);
    if (this.host.refused()) return this.report(NOW_READONLY);
    if (this.busy) return;
    this.busy = true;
    const run = () => this.makeAll(todo, near);
    await (this.host.during?.(run) ?? run());
  }
  private async makeAll(todo: ReturnType<typeof columnsToMake>, near: string) {
    const made: Project[] = [];
    const failed: string[] = [];
    /** The window went to another project before all were made. */
    let left = false;
    try {
      const snapshot = JSON.parse(JSON.stringify(this.host.project())) as Project;
      const sid = snapshot.season!.id;
      for (const c of todo) {
        // Made here before, but its record did not reach the season (the window went elsewhere, a crash): that file.
        const known = await this.read(await episodePlace(sid, c.act.id));
        if ('p' in known && known.p.episode?.sid === sid && known.p.episode.eid === c.act.id) {
          made.push(known.p);
          continue;
        }
        // Known here but not readable now (offline, no access): a new file only when the user says so.
        if ('error' in known && !known.missing && !(await this.host.confirm(`Scénář epizody „${c.act.name || `Epizoda ${c.index + 1}`}“ už byl vytvořen, ale teď nejde přečíst:\n${known.error}\n\nVytvořit nový soubor? Starý soubor se pak se sérií přestane propojovat.`, 'Vytvořit nový'))) {
          failed.push(`„${c.act.name || `Epizoda ${c.index + 1}`}“: ${known.error}`);
          continue;
        }
        // Another project, or read-only, while it was read or asked about (#775): no file.
        if (this.host.locKey() !== near) {
          left = true;
          break;
        }
        if (this.host.refused()) {
          failed.push(NOW_READONLY);
          break;
        }
        const ep = makeEpisode(snapshot, c.act.id);
        if (!ep) continue;
        this.sayHere(`Vytvářím „${ep.meta.title}“…`);
        const res = await this.host.createNear(ep, ep.meta.title, near).catch((e: unknown) => ({ error: errMsg(e) }));
        if ('key' in res) {
          await rememberEpisode(sid, c.act.id, res.key);
          await rememberSeason(sid, near);
          noteSeasonKind(res.key, 'episode');
          made.push(ep);
        } else failed.push(`„${ep.meta.title}“: ${res.error}`);
        // The window went elsewhere meanwhile: no more files (those made stay, found again from their season).
        if (this.host.locKey() !== near) {
          left = c !== todo[todo.length - 1];
          break;
        }
      }
    } finally {
      this.busy = false;
    }
    if (made.length && this.host.locKey() === near && !this.host.refused()) {
      const next = JSON.parse(JSON.stringify(this.host.project())) as Project;
      const now = Date.now();
      for (const ep of made) markMade(next, ep, now);
      for (const ep of made) this.states.set(ep.episode!.eid, 'ok');
      this.host.apply(next);
    }
    const msg = [
      made.length ? `${plural(made.length, 'Vytvořen', 'Vytvořeny', 'Vytvořeno')} ${made.length} ${plural(made.length, 'scénář epizody', 'scénáře epizod', 'scénářů epizod')} vedle souboru série – otevřete je ${this.host.locKey() === near ? 'tady nebo ' : ''}z úvodní stránky.` : '',
      left ? (made.length ? 'Další se nevytvořily: mezitím se otevřel jiný projekt.' : OTHER_PROJECT) : '',
      failed.length ? `Nepodařilo se: ${failed.join('; ')}` : '',
    ].filter(Boolean).join(' ');
    this.updateChip();
    if (this.el.open) this.render();
    this.report(msg || 'Nic se nevytvořilo.');
  }

  // ------------------------------------------------------------------ opening the other side

  async openEpisode(eid: string, beat: string | null): Promise<void> {
    const s = this.host.project().season;
    if (!s) return;
    const key = await episodePlace(s.id, eid);
    if (!key) {
      const here = this.holds();
      if ((await this.host.confirm('Kde je scénář této epizody, toto zařízení neví (vznikl jinde, nebo se přesunul). Vybrat jeho soubor?', 'Vybrat…')) && here()) await this.findEpisode(eid, { beat });
      return;
    }
    await this.openAt(key, beat);
  }

  async openSeason(beat: string | null): Promise<void> {
    const e = this.host.project().episode;
    if (!e) return;
    const key = await seasonPlace(e.sid);
    if (!key) {
      const here = this.holds();
      if ((await this.host.confirm('Kde je soubor série, toto zařízení neví. Vybrat ho?', 'Vybrat…')) && here()) await this.findSeason({ beat });
      return;
    }
    await this.openAt(key, beat);
  }

  /** Taken when the user begins: whether the answer or the file still holds for the open project (#775). */
  private holds = () => holdsHere((t) => this.report(t));

  private async openAt(key: string, beat: string | null) {
    if (this.el.open) this.el.close();
    if (await this.host.openKey(key)) this.host.showBeat(beat);
  }

  /** A season card → its episode's card; an episode card → the season's (Alt+Enter, the inspector). */
  async openLink(beatId: string): Promise<void> {
    const p = this.host.project();
    const l = cardLink(p, beatId);
    if (!l) return;
    if (l.kind === 'episode') await this.openEpisode(l.eid, l.beat);
    else await this.openSeason(l.beat);
  }

  async findEpisode(eid: string, then?: { beat: string | null }): Promise<void> {
    const s = this.host.project().season;
    if (!s) return;
    const here = this.holds();
    const f = await this.host.pickFile();
    if (!f || !here()) return;
    let p: Project;
    try {
      p = normalizeProject(JSON.parse(f.content));
    } catch (err) {
      return this.report(damagedFileText(err) ?? 'Vybraný soubor není projekt EZDraftu.');
    }
    if (p.episode?.sid !== s.id || p.episode.eid !== eid) return this.report('Vybraný soubor není scénář této epizody série – nic se nezměnilo.');
    if (!f.key) return this.report('Umístění vybraného souboru aplikace nezná (v prohlížeči) – otevřete ho z úvodní stránky.');
    await rememberEpisode(s.id, eid, f.key);
    this.states.delete(eid);
    if (then) return this.openAt(f.key, then.beat);
    this.report('Scénář epizody nalezen.');
    void this.exchangeNow(false);
  }

  async findSeason(then?: { beat: string | null }): Promise<void> {
    const e = this.host.project().episode;
    if (!e) return;
    const here = this.holds();
    const f = await this.host.pickFile();
    if (!f || !here()) return;
    let p: Project;
    try {
      p = normalizeProject(JSON.parse(f.content));
    } catch (err) {
      return this.report(damagedFileText(err) ?? 'Vybraný soubor není projekt EZDraftu.');
    }
    if (p.season?.id !== e.sid) return this.report('Vybraný soubor není série této epizody – nic se nezměnilo.');
    if (!f.key) return this.report('Umístění vybraného souboru aplikace nezná (v prohlížeči) – otevřete ho z úvodní stránky.');
    await rememberSeason(e.sid, f.key);
    this.states.delete('');
    if (then) return this.openAt(f.key, then.beat);
    this.report('Soubor série nalezen.');
    void this.exchangeNow(false);
  }
}
