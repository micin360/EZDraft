/**
 * Shooting Schedule view (stripboard): scene bank on the left, shooting days on the right.
 * Strips are dragged between the bank and the days and within a day; banners (lunch, company move,
 * note) can be inserted; every day shows its summary (pages in 1/8, screen time, locations, cast).
 */
import { BannerKind, pageGeometry, Project, ShootingDay, ShootingSchedule, StripItem, type PageGeometry } from './types';
import { pageRules, type PageRules } from './paginate';
import { scenePlotLine, type SceneInfo } from './scenes';
import {
  addBanner,
  addDay,
  BANK,
  BANNER_LABELS,
  bankScenes,
  daySummary,
  formatEighths,
  moveStrip,
  parseEighths,
  removeDay,
  SceneFacts,
  sceneFacts,
  stripCodes,
  stripEighths,
  stripTone,
} from './schedule';
import { enableMultiSort } from './multisort';
import { MenuItem, menuButton, showContextMenu } from './contextmenu';
import { aroundField } from './focusreturn';
import { notify } from './fileio';
import { askDelete, goesOn } from './askdelete';
import { fieldPlace, followProject, keepWith } from './livefield';
import { holdScroll, redrawBar, redrawKeeping } from './redraw';
import { drawnFrom } from './sameparts';
import { tellOver } from './formsave';
import { afterClick, focusView, LeftBehind, onceLeft } from './leftbehind';
import { stripInvisible } from './shorttext';
import { flash, revealMenu, showFound } from './navigate';
import { DELETED_EDIT_MSG, keepDeletedEdit } from './conflicts';
import { ScheduleHistory, scheduleEntries, stepText } from './schedulehistory';
import { keyContext, undoKey } from './workspaces';

export interface StripboardHost {
  project(): Project;
  scenes(): SceneInfo[];
  change(): void;
  openScene(sceneId: string): void;
  readOnly(): boolean;
  /** A message for the user (#571: what was typed into a day a collaborator deleted). */
  say?(text: string): void;
  /** What Zpět / Znovu did, or why it could not (#830). */
  stepped?(text: string): void;
  /** Opens the PDF export dialog (optionally with just this day ticked). */
  exportPdf(dayId?: string): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) {
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  return b;
}

/** Only for reading: Zpět / Znovu change nothing (the step stays). */
const READONLY_STEP = 'Projekt je teď jen pro čtení – v Natáčení se nic nevrátilo ani nezopakovalo.';

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

const TONE_LABELS: [string, string][] = [
  ['int-day', 'INT · den'],
  ['ext-day', 'EXT · den'],
  ['int-night', 'INT · noc'],
  ['ext-night', 'EXT · noc'],
  ['twilight', 'úsvit / soumrak'],
  ['game', 'GAMEPLAY'],
  ['cine', 'CINEMATIC'],
];

/** What only holds other things: of a day changed elsewhere just the control or the strip that changed is new (#725). */
const PARTS = '.sched-body, .sched-bank, .sched-bank-head, .strip-list, .sched-days, .sched-day, .sched-day-head';

export class Stripboard {
  /** Its own Zpět / Znovu (#830, D-273). */
  readonly history = new ScheduleHistory();
  private visible = false;
  private query = '';
  private pending = false;
  private dnd: { isDragging(): boolean };
  private bankEl!: HTMLElement;
  private daysEl!: HTMLElement;
  private facts = new Map<string, SceneFacts>();
  /** A day / strip deleted (a strip sent back to the bank) by a collaborator under the caret (#620). */
  private left: LeftBehind;
  /** The strip whose length is being written, and its field. */
  private editing: { id: string; input: HTMLInputElement } | null = null;
  /** The scene of the script's caret (see `follow`). */
  private current: string | null = null;

  constructor(
    private root: HTMLElement,
    private host: StripboardHost,
    /** Where the view's own bar goes (a slot of the app's context bar – D-088); none = above the view. */
    private bar?: HTMLElement,
  ) {
    root.classList.add('sched');
    this.dnd = enableMultiSort(root, {
      item: '.strip',
      list: '.strip-list',
      zone: '.sched-zone',
      ignore: 'input, button, textarea, select',
      scrollers: () => [this.daysEl, this.bankEl].filter(Boolean),
      accepts: (item, list) => !this.host.readOnly() && !(item.classList.contains('banner') && list.dataset.list === BANK),
      onDrop: (item, _from, to, index) => {
        this.place(item.dataset.id!, item.dataset.scene, to.dataset.list!, index);
        this.render();
      },
    });
    this.left = new LeftBehind({
      root,
      items: () => root.querySelectorAll<HTMLElement>('.sched-day, .strip'),
      key: (x) => (x.dataset.day ? `day:${x.dataset.day}` : `${x.dataset.id === x.dataset.scene ? 'bank' : 'strip'}:${x.dataset.id}`),
      there: (kind, id) => (kind === 'day' ? !!this.dayNow(id) : kind === 'strip' ? !!this.stripNow(id) : this.host.scenes().some((s) => s.id === id)),
      project: () => this.host.project(),
      draw: () => this.render(),
      home: () => focusView(root, 'Natáčení'),
    });
    root.addEventListener('focusout', () => {
      this.history.seal(); // (the field was saved by its `change` already)
      // What waited for a field of a deleted day.
      setTimeout(() => this.pending && this.refresh(), 0);
    });
    // A text field keeps its own Zpět; a date and a time have none: the workspace's.
    root.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || !(e.target as Element).matches?.('input[type="date"], input[type="time"]')) return;
      const dir = undoKey(e, keyContext(document, null), 'schedule');
      if (!dir) return;
      e.preventDefault();
      this.step(dir);
    });
  }

  private get schedule() {
    return this.host.project().schedule;
  }

  /** Another project: its own history. */
  load() {
    this.history.clear();
  }

  undo() {
    this.step('undo');
  }
  redo() {
    this.step('redo');
  }

  private step(dir: 'undo' | 'redo') {
    if (this.dnd.isDragging()) return;
    if (this.host.readOnly()) return this.host.stepped?.(READONLY_STEP);
    const back = this.focusBack();
    // What is being typed is saved first (↶ in the bar leaves the focus in the field): a step of its own.
    const a = document.activeElement;
    if (a instanceof HTMLInputElement && this.root.contains(a)) a.blur();
    this.history.seal();
    const res = this.history.step(dir, this.schedule, this.sceneIds());
    if (res.r === 'ok') this.host.change();
    if (res.r !== 'none') this.render();
    back();
    const text = stepText(dir, res, (id) => this.sceneName(id));
    if (text) this.host.stepped?.(text);
  }

  /** Puts the focus back to the same control of the same day / strip after the view is drawn; gone = the view. */
  private focusBack(): () => void {
    const a = document.activeElement;
    const over = !(a instanceof HTMLElement) ? undefined : [this.root, this.bar].find((x) => x?.contains(a));
    if (!(a instanceof HTMLElement) || !over) return () => {};
    const item = a.closest<HTMLElement>('.strip, .sched-day');
    const key = (x: HTMLElement) => x.dataset.id ?? x.dataset.day;
    const all = (x: Element) => [...x.querySelectorAll<HTMLElement>('input, button')];
    const nth = all(item ?? over).indexOf(a);
    return () => {
      if (a.isConnected && a !== this.root) return a.focus({ preventScroll: true });
      const now = item ? [...this.root.querySelectorAll<HTMLElement>('.strip, .sched-day')].find((x) => key(x) === key(item) && x.classList.contains('strip') === item.classList.contains('strip')) : over;
      const to = now && all(now)[nth];
      if (to && to.classList[0] === a.classList[0] && !(to as HTMLInputElement).disabled) to.focus({ preventScroll: true });
      else focusView(this.root, 'Natáčení');
    };
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.render();
  }

  /** Brings a scene's strip into view and highlights it (from another window, #193). */
  revealScene(sceneId: string) {
    const strip = Array.from(this.root.querySelectorAll<HTMLElement>('.strip')).find((x) => x.dataset.scene === sceneId);
    if (!strip) return;
    // A strip hidden by the search: the search is cleared so the shown strip is really there.
    if (strip.hidden) this.clearSearch();
    showFound(strip);
  }

  /** Brings shooting days into view (#193): the first one focused, all of them highlighted. */
  revealDays(ids: readonly string[]) {
    const els = ids.map((id) => Array.from(this.root.querySelectorAll<HTMLElement>('.sched-day')).find((x) => x.dataset.day === id)).filter((x): x is HTMLElement => !!x);
    if (!els.length) return;
    showFound(els[0]);
    for (const el of els.slice(1)) flash(el);
  }

  /** Script / data changed elsewhere: shown at once, what has the focus stays as it is (#696, D-246). */
  refresh() {
    if (!this.visible) return;
    this.pending = true;
    // A field just left (its `change` saves it): once the focus is where it goes (#636).
    if (onceLeft(this.root, () => this.refresh())) return;
    if (!this.dnd.isDragging() && this.left.mark()) return;
    // Never under the button being pressed, an open menu or a strip being dragged.
    afterClick(() => this.arrive());
  }

  private arrive() {
    if (!this.pending || !this.visible) return;
    if (this.dnd.isDragging()) setTimeout(() => this.arrive(), 200);
    // (An item deleted under a menu: the focus is back in its field only now, #763.)
    else if (!this.left.mark()) this.render(true);
  }

  // ------------------------------------------------------------------ data helpers

  private sceneById(): Map<string, SceneInfo> {
    return new Map(this.host.scenes().map((s) => [s.id, s]));
  }

  private factsOf(scene: SceneInfo, geometry: PageGeometry | undefined, rules: PageRules): SceneFacts {
    const p = this.host.project();
    return sceneFacts(scene, p.blocks, p.pageSize, p.bible, undefined, geometry, rules);
  }

  /**
   * The day / strip as the project has it now (#564): a collaborator's edit replaces the schedule while a field
   * here is still being written (the re-render waits), so what is written goes into the current day – never into
   * the object of the last render, which nothing saves any more. Gone (deleted meanwhile) = nothing to change.
   */
  private dayNow(id: string): ShootingDay | undefined {
    return this.schedule.days.find((x) => x.id === id);
  }

  /** A change of the plan made here: a step of Zpět (`label` = what it does, `o`: see `HistStep`), saved. */
  private edit(label: string, f: (s: ShootingSchedule) => unknown, o?: { group?: string; moved?: string }): boolean {
    const s = this.schedule;
    const before = scheduleEntries(s);
    f(s);
    const changed = this.history.record(before, s, label, this.sceneIds(), o);
    if (changed) this.host.change();
    return changed;
  }

  /** The scenes there are: in the script, and in the Odkladiště (they keep their strips, D-173). */
  private sceneIds(): Set<string> {
    const put = this.host.project().stash?.paras.filter((x) => x.type === 'scene') ?? [];
    return new Set([...this.host.scenes(), ...put].map((s) => s.id));
  }

  // --- what a step says („Zpět: přesun scény 12 na 2. den“)
  private sceneName(id: string | undefined): string {
    return this.host.scenes().find((s) => s.id === id)?.label ?? '';
  }

  private dayNum(id: string): number {
    return this.schedule.days.findIndex((d) => d.id === id) + 1;
  }

  /** The strip in the genitive: „scény 12“, „oddělovače Oběd“. */
  private stripName(it: StripItem | undefined, sceneId = it?.sceneId): string {
    if (it?.isBanner) return `oddělovače ${BANNER_LABELS[it.bannerKind ?? 'note']}`;
    const n = this.sceneName(sceneId);
    return n ? `scény ${n}` : 'smazané scény';
  }

  /**
   * Moves a strip. One a collaborator sent back to the bank meanwhile (#575) is its scene again; a banner they
   * deleted stays deleted – the id of a strip that is gone is never taken for a scene.
   */
  private place(id: string, sceneId: string | undefined, to: string, index: number): boolean {
    const it = this.stripNow(id);
    const what = it ? id : sceneId;
    if (!what) return false;
    const name = this.stripName(it, it ? it.sceneId : sceneId);
    const same = this.schedule.days.some((d) => d.id === to && d.items.some((x) => x.id === what || x.sceneId === what));
    return this.edit(to === BANK ? `vrácení ${name} do banky` : same ? `pořadí ${name} (den ${this.dayNum(to)})` : `přesun ${name} na ${this.dayNum(to)}. den`, (s) => moveStrip(s, what, to, index), { moved: (it ?? this.schedule.days.flatMap((d) => d.items).find((x) => x.sceneId === what))?.id });
  }

  private stripNow(id: string): StripItem | undefined {
    for (const d of this.schedule.days) {
      const it = d.items.find((x) => x.id === id);
      if (it) return it;
    }
    return undefined;
  }

  /**
   * Text written into a day / strip a collaborator deleted meanwhile (#571, D-199): the item stays deleted, the text
   * goes into „Konflikty sloučení“ and is said. `was` = the item as last shown.
   */
  private lost(col: 'sdays' | 'strips', was: { id: string }, field: string, text: string) {
    if (!keepDeletedEdit(this.host.project(), { col, item: was.id, field }, was, text)) return;
    this.host.change();
    this.host.say?.(DELETED_EDIT_MSG);
  }

  /** Removes a strip from the day it is in now (#564: a collaborator may have moved it meanwhile). */
  private dropStrip(id: string) {
    const day = this.schedule.days.find((d) => d.items.some((y) => y.id === id));
    if (day) this.edit(`odebrání ${this.stripName(this.stripNow(id))} (den ${this.dayNum(day.id)})`, () => (day.items = day.items.filter((y) => y.id !== id)));
    this.redraw();
  }

  private redraw() {
    aroundField(() => this.render());
  }

  // ------------------------------------------------------------------ render

  /** `around` = a change from elsewhere: what has the focus stays, all around it is drawn again (when it can't be, later). */
  private render(around = false) {
    this.pending = false;
    const ro = this.host.readOnly();
    const scenes = this.host.scenes();
    const byId = this.sceneById();
    const sched = this.schedule;
    this.facts.clear();
    const p = this.host.project();
    const [geometry, rules] = [pageGeometry(p), pageRules(p)];
    for (const s of scenes) this.facts.set(s.id, this.factsOf(s, geometry, rules));

    const scroll = [holdScroll(this.root, '.sched-bank-list', '.strip'), holdScroll(this.root, '.sched-days', '.sched-day, .strip')];

    // --- top bar
    const top = h('div', 'sched-top');
    const bank = bankScenes(scenes, sched);
    const planned = scenes.length - bank.length;
    let total = 0;
    for (const d of sched.days) for (const it of d.items) if (it.sceneId && byId.has(it.sceneId)) total += stripEighths(it, this.facts.get(it.sceneId)!);
    // In the context bar the workspace name is in the switcher and the summary in the status bar (D-088).
    if (!this.bar) {
      top.append(
        h('strong', 'sched-title', 'Natáčecí plán'),
        h('span', 'muted small', `${plural(sched.days.length, 'den', 'dny', 'dnů')} · naplánováno ${planned} z ${plural(scenes.length, 'scény', 'scén', 'scén')} · ${formatEighths(total)} str.`),
        h('span', 'spacer'),
      );
    }
    const legend = h('span', 'sched-legend');
    for (const [tone, label] of TONE_LABELS) {
      legend.append(h('span', `sched-legend-item tone-${tone}`, label));
    }
    top.append(legend);
    const pdf = btn('btn', 'Export PDF', 'Exportovat natáčecí plán do PDF – call sheety nebo přehled (Ctrl+P)');
    pdf.addEventListener('click', () => this.host.exportPdf());
    top.append(pdf);
    if (!ro) {
      const add = btn('btn primary', '+ Natáčecí den');
      add.addEventListener('click', () => {
        let id = '';
        this.edit(`přidání dne ${this.schedule.days.length + 1}`, (s) => (id = addDay(s).id));
        this.redraw();
        requestAnimationFrame(() => this.root.querySelector(`[data-day="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      });
      top.append(add);
    }

    // --- bank
    const bankZone = h('aside', 'sched-bank sched-zone');
    const bh = h('div', 'sched-bank-head');
    bh.append(h('strong', '', `Banka scén (${bank.length})`));
    const search = h('input', 'bible-input sched-search');
    search.type = 'search';
    search.placeholder = 'Hledat scénu, lokaci, postavu…';
    search.value = this.query;
    search.setAttribute('aria-label', 'Hledat v bance scén');
    search.addEventListener('input', () => {
      this.query = search.value;
      this.filterBank();
    });
    bh.append(search);
    this.bankEl = h('div', 'strip-list sched-bank-list');
    this.bankEl.dataset.list = BANK;
    this.bankEl.dataset.empty = scenes.length ? 'Všechny scény jsou naplánované. Sem je můžete vrátit.' : 'Scénář zatím nemá žádné scény.';
    for (const s of bank) this.bankEl.append(this.sceneStrip(s, null));
    bankZone.append(bh, this.bankEl);

    // --- days
    this.daysEl = h('div', 'sched-days');
    if (!sched.days.length) {
      this.daysEl.append(h('p', 'sched-empty', ro ? 'Natáčecí plán je prázdný.' : 'Zatím žádné natáčecí dny. Přidejte den tlačítkem „+ Natáčecí den“ a přetáhněte do něj scény z banky.'));
    }
    sched.days.forEach((d, i) => this.daysEl.append(this.dayEl(d, i, byId)));

    const body = h('div', 'sched-body');
    body.append(bankZone, this.daysEl);
    const fresh = h('div');
    fresh.append(...(this.bar ? [body] : [top, body]));
    const home = () => focusView(this.root, 'Natáčení');
    if (this.bar) {
      if (around) redrawBar(this.bar, top, home);
      else this.bar.replaceChildren(...Array.from(top.childNodes));
    }
    if (!around) this.root.replaceChildren(...fresh.childNodes);
    else {
      // The length being written has its place in the new drawing too.
      const e = this.editing;
      const cell = e?.input.isConnected && [...body.querySelectorAll<HTMLElement>('.sched-day .strip')].find((x) => x.dataset.id === e.id)?.querySelector('.strip-pages');
      if (cell && e) {
        const stand = h('input', 'strip-pages-input');
        for (const n of ['aria-label', 'title']) stand.setAttribute(n, e.input.getAttribute(n) ?? '');
        cell.replaceChildren(stand);
      }
      // (As it will be shown: a strip hidden by the search or marked is compared as such.)
      this.filterBank();
      this.markCurrent(fresh);
      this.pending = !redrawKeeping(this.root, fresh, home, PARTS);
      this.bankEl = this.root.querySelector<HTMLElement>('.sched-bank-list')!;
      this.daysEl = this.root.querySelector<HTMLElement>('.sched-days')!;
    }
    this.root.classList.toggle('read-only', ro);
    this.filterBank(); // (before the place: only what it shows has one)
    for (const back of scroll) back();
    this.markCurrent();
  }

  /**
   * The scene of the script's caret (#193): its strip is marked, and brought into view when it is
   * another scene than last time (a place found by hand stays).
   */
  follow(sceneId: string | undefined) {
    const changed = (sceneId ?? null) !== this.current;
    this.current = sceneId ?? null;
    const strip = this.markCurrent();
    if (changed && strip && !strip.hidden) strip.scrollIntoView({ block: 'nearest' });
  }

  private markCurrent(root: Element = this.root): HTMLElement | null {
    let found: HTMLElement | null = null;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('.strip'))) {
      const on = !!this.current && el.dataset.scene === this.current;
      el.classList.toggle('strip-current', on);
      if (on) {
        el.setAttribute('aria-current', 'true');
        found ??= el;
      } else el.removeAttribute('aria-current');
    }
    return found;
  }

  private clearSearch() {
    this.query = '';
    // The search sits in the bank (in the view), not in the context bar.
    const input = this.root.querySelector<HTMLInputElement>('.sched-search') ?? this.bar?.querySelector<HTMLInputElement>('.sched-search');
    if (input) input.value = '';
    this.filterBank();
  }

  private filterBank() {
    const q = this.query.trim().toLocaleLowerCase('cs');
    for (const el of Array.from(this.bankEl.children) as HTMLElement[]) {
      el.hidden = !!q && !(el.dataset.search ?? '').includes(q);
    }
  }

  private dayEl(d: ShootingDay, i: number, byId: Map<string, SceneInfo>): HTMLElement {
    const ro = this.host.readOnly();
    const sched = this.schedule;
    const sec = h('section', 'sched-day sched-zone');
    sec.dataset.day = d.id;

    // Header
    const head = h('div', 'sched-day-head');
    head.append(h('strong', 'sched-day-num', `Den ${i + 1}`));
    const date = h('input', 'bible-input sched-date');
    date.type = 'date';
    date.value = d.date;
    date.disabled = ro;
    date.setAttribute('aria-label', `Datum dne ${i + 1}`);
    const wd = h('span', 'muted small sched-weekday', weekday(d.date));
    // (Also the one beside it now: of the two only one may be new.)
    const sayWeekday = () => {
      for (const x of [wd, date.parentElement?.querySelector('.sched-weekday')]) if (x) x.textContent = weekday(date.value);
    };
    date.addEventListener('change', () => {
      const day = this.dayNow(d.id);
      if (!day) return this.lost('sdays', d, 'date', date.value);
      // (Saved with every digit written: one step until the field is left.)
      this.edit(`datum dne ${this.dayNum(d.id)}`, () => (day.date = date.value), { group: `date:${d.id}` });
      sayWeekday();
    });
    // Each field entered after a collaborator's change shows the day as it is now (#572).
    followProject(fieldPlace(date, 'sdays', d.id, 'date'), () => this.dayNow(d.id)?.date, sayWeekday);
    const title = h('input', 'bible-input sched-day-title');
    title.value = d.title;
    title.placeholder = 'Poznámka ke dni (hlavní lokace, štáb…)';
    title.disabled = ro;
    title.addEventListener('change', () => {
      const day = this.dayNow(d.id);
      if (!day) return this.lost('sdays', d, 'title', stripInvisible(title.value).trim());
      this.edit(`poznámka ke dni ${this.dayNum(d.id)}`, () => (day.title = stripInvisible(title.value).trim())); // D-120
    });
    followProject(fieldPlace(title, 'sdays', d.id, 'title'), () => this.dayNow(d.id)?.title);
    const call = h('input', 'bible-input sched-call');
    call.type = 'time';
    call.value = d.callTime;
    call.disabled = ro;
    call.title = 'Sraz štábu (Call Time)';
    call.setAttribute('aria-label', `Sraz štábu – den ${i + 1}`);
    call.addEventListener('change', () => {
      const day = this.dayNow(d.id);
      if (!day) return this.lost('sdays', d, 'callTime', call.value);
      this.edit(`sraz štábu dne ${this.dayNum(d.id)}`, () => (day.callTime = call.value), { group: `call:${d.id}` });
    });
    followProject(fieldPlace(call, 'sdays', d.id, 'callTime'), () => this.dayNow(d.id)?.callTime);
    const notes = h('input', 'bible-input sched-day-title');
    notes.value = d.notes;
    notes.placeholder = 'Poznámky / počasí (pro call sheet)';
    notes.disabled = ro;
    notes.addEventListener('change', () => {
      const day = this.dayNow(d.id);
      if (!day) return this.lost('sdays', d, 'notes', stripInvisible(notes.value).trim());
      this.edit(`poznámky pro call sheet dne ${this.dayNum(d.id)}`, () => (day.notes = stripInvisible(notes.value).trim()));
    });
    followProject(fieldPlace(notes, 'sdays', d.id, 'notes'), () => this.dayNow(d.id)?.notes);
    keepWith(date, wd);
    // (`d` as shown is what a text written into it once it is deleted is compared with and named by.)
    for (const x of [date, title, call, notes]) drawnFrom(x, [d.date, d.title, d.callTime, d.notes]);
    head.append(date, h('span', 'muted small', 'Sraz'), call, wd, title, notes);
    const pdf = btn('btn small-btn', 'PDF', `Call sheet dne ${i + 1} do PDF`);
    pdf.addEventListener('click', () => this.host.exportPdf(d.id));
    head.append(pdf);
    if (!ro) {
      const lunch = btn('btn small-btn', '+ Oběd', 'Přidat pauzu na oběd na konec dne');
      lunch.dataset.lunch = d.id;
      // It keeps the focus: Enter held down would add one lunch after another.
      lunch.addEventListener('keydown', (e) => e.repeat && e.key === 'Enter' && e.preventDefault());
      lunch.addEventListener('click', () => {
        const day = this.dayNow(d.id);
        if (!day) return;
        this.addBanner(day, 'lunch');
        this.redraw();
        // The view is drawn again: the focus stays on the button pressed (#680 – it ended nowhere).
        [...this.root.querySelectorAll<HTMLElement>('[data-lunch]')].find((b) => b.dataset.lunch === d.id)?.focus({ preventScroll: true });
      });
      const more = menuButton(btn('btn small-btn', '+ Banner ▾', 'Přidat oddělovač'));
      more.addEventListener('click', () => {
        const r = more.getBoundingClientRect();
        const add = (kind: BannerKind): MenuItem => ({
          label: BANNER_LABELS[kind],
          action: () => {
            const day = this.dayNow(d.id);
            if (!day || this.host.readOnly()) return; // (switched under the open menu)
            this.addBanner(day, kind);
            // The focus stays: in the field written in, or on this button (#763).
            this.render(true);
            const gone = this.pending;
            if (gone) {
              // That field is in a day a collaborator deleted meanwhile: the new strip shows all the same.
              this.left.mark();
              if (!this.left.go()) this.render();
            }
            // (The button drawn again under its menu, too: the focus is nowhere.)
            if (gone || !document.activeElement || document.activeElement === document.body) this.root.querySelector<HTMLElement>(`.sched-day[data-day="${CSS.escape(d.id)}"] [aria-haspopup="menu"]`)?.focus();
          },
        });
        showContextMenu(r.left, r.bottom + 4, [add('lunch'), add('move'), add('note'), add('end')], { opener: more });
      });
      const up = btn('btn small-btn', '▲', 'Posunout den dříve');
      up.disabled = i === 0;
      up.addEventListener('click', () => {
        const days = this.schedule.days;
        const j = days.findIndex((x) => x.id === d.id);
        if (j < 1) return;
        this.edit(`posunutí dne ${j + 1} dříve`, () => days.splice(j - 1, 0, ...days.splice(j, 1)), { moved: d.id });
        this.redraw();
      });
      const down = btn('btn small-btn', '▼', 'Posunout den později');
      down.disabled = i === sched.days.length - 1;
      down.addEventListener('click', () => {
        const days = this.schedule.days;
        const j = days.findIndex((x) => x.id === d.id);
        if (j < 0 || j >= days.length - 1) return;
        this.edit(`posunutí dne ${j + 1} později`, () => days.splice(j + 1, 0, ...days.splice(j, 1)), { moved: d.id });
        this.redraw();
      });
      const del = btn('btn small-btn danger', '×', `Smazat den ${i + 1}`);
      del.addEventListener('click', async () => {
        // Read again after the question (#575): what a collaborator wrote into the day meanwhile is never deleted unseen.
        // Asked about whenever something would go with it (D-201), also now that Zpět brings the day back (D-273).
        const goes = () => {
          const x = this.dayNow(d.id) ?? d;
          const n = x.items.filter((it) => it.sceneId).length;
          const banners = x.items.filter((it) => it.isBanner).length;
          const lost = [x.notes.trim() ? 'poznámky ke dni' : '', banners ? plural(banners, 'oddělovač', 'oddělovače', 'oddělovačů') : ''].filter(Boolean);
          return [n ? `${plural(n, 'scéna se vrátí', 'scény se vrátí', 'scén se vrátí')} do banky.` : '', lost.length ? `Smaže se i obsah dne: ${lost.join(' a ')}.` : ''].filter(Boolean).join(' ');
        };
        if (goes()) {
          const answer = await askDelete({
            now: () => {
              const x = this.dayNow(d.id);
              // Its scenes go back to the bank; the rest would be lost.
              return x && [x.date, x.title, x.callTime, x.notes, x.items.filter((it) => !it.sceneId || it.pageCountEighths)];
            },
            text: () => `Smazat den ${this.schedule.days.findIndex((x) => x.id === d.id) + 1}? ${goes()}`,
            readOnly: () => this.host.readOnly(),
          });
          if (!goesOn(answer, notify)) return;
        }
        this.edit(`smazání dne ${this.dayNum(d.id)}`, (s) => removeDay(s, d.id));
        this.redraw();
      });
      drawnFrom(del, d);
      head.append(lunch, more, up, down, del);
    }

    // Summary
    const sum = daySummary(d, (it) => {
      const s = it.sceneId ? byId.get(it.sceneId) : undefined;
      if (!s) return null;
      const f = this.facts.get(s.id)!;
      return it.pageCountEighths && !f.omitted ? { ...f, eighths: it.pageCountEighths, std: undefined } : f;
    });
    const stats = h('div', 'sched-day-stats');
    const stat = (k: string, v: string, title?: string) => {
      const s = h('span', 'sched-stat');
      s.append(h('b', '', v), document.createTextNode(` ${k}`));
      if (title) s.title = title;
      stats.append(s);
    };
    stat('str.', formatEighths(sum.eighths), 'Součet délek scén v osminách stránky');
    stat('stopáže', `≈ ${sum.time}`, 'Odhad: 1 strana = 1 minuta');
    stat(sum.scenes === 1 ? 'scéna' : sum.scenes >= 2 && sum.scenes <= 4 ? 'scény' : 'scén', String(sum.scenes));
    stat(sum.locations.length >= 1 && sum.locations.length <= 4 ? 'lokace' : 'lokací', String(sum.locations.length), sum.locations.join(', '));
    stat(sum.cast.length === 1 ? 'postava' : sum.cast.length >= 2 && sum.cast.length <= 4 ? 'postavy' : 'postav', String(sum.cast.length), sum.cast.join(', '));
    const details = h('div', 'sched-day-details');
    if (sum.locations.length) details.append(h('span', 'sched-detail', `Lokace: ${sum.locations.join(', ')}`));
    if (sum.cast.length) details.append(h('span', 'sched-detail', `Účinkují: ${sum.cast.join(', ')}`));

    // Strips
    const list = h('div', 'strip-list sched-day-list');
    list.dataset.list = d.id;
    list.dataset.empty = ro ? 'Prázdný den.' : 'Přetáhněte sem scény z banky.';
    for (const it of d.items) {
      if (it.isBanner) list.append(this.bannerStrip(it));
      else {
        const s = it.sceneId ? byId.get(it.sceneId) : undefined;
        list.append(s ? this.sceneStrip(s, it) : this.missingStrip(it));
      }
    }

    const end = h('div', 'sched-day-end');
    end.textContent = `Konec dne ${i + 1} · ${formatEighths(sum.eighths)} str. · ≈ ${sum.time}`;

    sec.append(head, stats);
    if (details.childElementCount) sec.append(details);
    sec.append(list, end);
    return sec;
  }

  /** Scene strip; `item` is null in the bank. */
  private sceneStrip(s: SceneInfo, item: StripItem | null): HTMLElement {
    const f = this.facts.get(s.id)!;
    const eighths = stripEighths(item, f);
    const el = h('div', `strip tone-${stripTone(s.heading)}`);
    el.dataset.id = item ? item.id : s.id;
    el.dataset.scene = s.id;
    // The scene's plot line (#195): a stripe on the strip's edge, in the tooltip and found by the search.
    const line = scenePlotLine(s, this.host.project().plotLines);
    const lineName = line ? line.name || 'Dějová linka' : '';
    el.dataset.search = [s.label, s.heading, f.location, ...f.cast, s.synopsis, lineName, ...(f.items ?? []).flatMap((g) => g.names)].join(' ').toLocaleLowerCase('cs');
    el.title = [s.heading, lineName && `Dějová linka: ${lineName}`, s.synopsis || s.preview, ...(f.items ?? []).map((g) => `${g.label}: ${g.names.join(', ')}`)].filter(Boolean).join('\n') + '\n\nDvojklik = otevřít ve scénáři, pravé tlačítko = další akce';
    const { ie, dn } = stripCodes(s.heading);
    const pages = h('span', 'strip-pages' + (item?.pageCountEighths ? ' manual' : ''), formatEighths(eighths));
    if (item?.pageCountEighths) pages.title = `Ručně nastavená délka (ze scénáře ${formatEighths(f.eighths)})`;
    const num = h('span', 'strip-num', s.label);
    if (line) {
      // A stripe on the strip's left edge (the number keeps its whole column); the words follow the
      // number for screen readers („12, dějová linka A-linka“).
      el.classList.add('has-line');
      el.style.setProperty('--line', line.color);
      num.append(h('span', 'strip-line-sr', `, dějová linka ${lineName}`));
    }
    el.append(
      num,
      h('span', 'strip-ie', ie),
      // An omitted scene (#355, D-173 Q2 a): „Vypuštěno“, 0 pages.
      h('span', 'strip-set', f.omitted ? 'Vypuštěno' : f.location || s.heading),
      h('span', 'strip-dn', dn),
      pages,
      h('span', 'strip-cast', f.cast.join(', ')),
    );
    el.addEventListener('dblclick', () => this.host.openScene(s.id));
    el.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      // (As it is now: the strip may stay when what is in it is drawn again.)
      this.stripMenu(ev.clientX, ev.clientY, s, item && (this.stripNow(item.id) ?? item), el.querySelector<HTMLElement>('.strip-pages') ?? pages, this.facts.get(s.id) ?? f);
    });
    return el;
  }

  private stripMenu(x: number, y: number, s: SceneInfo, item: StripItem | null, pages: HTMLElement, f: SceneFacts) {
    const ro = this.host.readOnly();
    const sched = this.schedule;
    const items: MenuItem[] = [{ label: 'Otevřít ve scénáři', action: () => this.host.openScene(s.id) }, ...revealMenu({ kind: 'scene', id: s.id }, ['schedule', 'editor'])];
    if (!ro) {
      const dayItems: MenuItem[] = sched.days.map((d, i) => ({
        label: `Den ${i + 1}${d.date ? ` – ${formatDate(d.date)}` : ''}${d.title ? ` (${d.title})` : ''}`,
        disabled: !!item && d.items.some((x) => x.id === item.id),
        action: () => {
          this.place(item ? item.id : s.id, s.id, d.id, d.items.length);
          this.redraw();
        },
      }));
      items.push({ separator: true, label: '' });
      items.push({ label: 'Přesunout do dne', submenu: dayItems.length ? dayItems : [{ label: 'Zatím žádné dny', disabled: true }] });
      if (item) {
        items.push({
          label: 'Vrátit do banky',
          action: () => {
            if (this.stripNow(item.id)) this.place(item.id, s.id, BANK, 0);
            this.redraw();
          },
        });
        items.push({ separator: true, label: '' });
        items.push({ label: 'Nastavit délku ručně…', hint: formatEighths(item.pageCountEighths ?? f.eighths), action: () => this.editPages(pages, item, f) });
        if (item.pageCountEighths)
          items.push({
            label: `Délka podle scénáře (${formatEighths(f.eighths)})`,
            action: () => {
              const now = this.stripNow(item.id);
              if (now) this.edit(`délka ${this.stripName(now)}`, () => delete now.pageCountEighths);
              this.redraw();
            },
          });
      }
    }
    showContextMenu(x, y, items);
  }

  private addBanner(day: ShootingDay, kind: BannerKind) {
    this.edit(`přidání oddělovače ${BANNER_LABELS[kind]} (den ${this.dayNum(day.id)})`, () => addBanner(day, kind));
  }

  /** Inline editing of a strip length ("1 3/8", "3/8", "2"). */
  private editPages(cell: HTMLElement, item: StripItem, f: SceneFacts) {
    const input = h('input', 'strip-pages-input');
    // The length as it is now (#572); left unchanged, nothing is written over a collaborator's.
    const own = (this.stripNow(item.id) ?? item).pageCountEighths;
    const shown = formatEighths(own ?? f.eighths);
    input.value = shown;
    input.setAttribute('aria-label', 'Délka scény ve stránkách (např. 1 3/8)');
    input.title = 'Délka v osminách stránky, např. 1 3/8, 5/8 nebo 2. Prázdné = podle scénáře.';
    cell.replaceChildren(input);
    this.editing = { id: item.id, input };
    input.focus();
    input.select();
    let done = false;
    const commit = (save: boolean) => {
      if (done) return;
      done = true;
      if (this.editing?.input === input) this.editing = null;
      if (save && input.value !== shown) {
        const t = input.value.trim();
        const v = t ? parseEighths(t) : null;
        const now = this.stripNow(item.id);
        const theirs = now?.pageCountEighths;
        if (!now) {
          // Deleted meanwhile (#564): a length really changed is kept in the conflict list (#571).
          if (t && t !== formatEighths(item.pageCountEighths ?? f.eighths)) this.lost('strips', item, 'pageCountEighths', t);
          this.host.change();
        } else
          this.edit(`délka ${this.stripName(now)}`, () => {
            if (!t || v === f.eighths) delete now.pageCountEighths;
            else if (v && v > 0) now.pageCountEighths = v;
          });
        // Written over a length a collaborator set meanwhile (#688).
        if (now && theirs !== own && theirs !== now.pageCountEighths) tellOver(this.host.project(), { col: 'strips', item: item.id, field: 'pageCountEighths' }, String(now.pageCountEighths ?? ''), String(theirs ?? ''));
      }
      // Left by a click or Tab: the focus is still on its way to another field (#636).
      const later = () => {
        // (The same length opened again from the menu meanwhile: its field stays.)
        if (input.isConnected) cell.textContent = formatEighths((this.stripNow(item.id) ?? item).pageCountEighths ?? f.eighths);
        // The totals of the day at once, not only when the focus leaves the board.
        this.refresh();
      };
      if (onceLeft(this.root, later)) {
        // (Done, only not taken away yet: a menu opened by the click never gives the focus back to it, #763.)
        input.disabled = true;
        return;
      }
      input.blur();
      this.render();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        commit(false);
      }
    });
    input.addEventListener('blur', () => commit(true));
  }

  private bannerStrip(it: StripItem): HTMLElement {
    const ro = this.host.readOnly();
    const kind = it.bannerKind ?? 'note';
    const el = h('div', `strip banner banner-${kind}`);
    el.dataset.id = it.id;
    el.append(h('span', 'banner-kind', BANNER_LABELS[kind]));
    const label = h('input', 'banner-label');
    label.value = it.label ?? '';
    label.placeholder = kind === 'lunch' ? 'čas, např. 12:30–13:15' : kind === 'move' ? 'kam / jak dlouho' : kind === 'end' ? 'např. konec natáčení, rezerva' : 'text poznámky';
    label.disabled = ro;
    label.setAttribute('aria-label', `Text oddělovače ${BANNER_LABELS[kind]}`);
    label.addEventListener('change', () => {
      const now = this.stripNow(it.id);
      if (!now) return this.lost('strips', it, 'label', stripInvisible(label.value).trim());
      this.edit(`text ${this.stripName(now)}`, () => (now.label = stripInvisible(label.value).trim()));
    });
    followProject(fieldPlace(label, 'strips', it.id, 'label'), () => {
      const x = this.stripNow(it.id);
      return x && (x.label ?? '');
    });
    el.append(label);
    if (!ro) {
      const x = btn('banner-del', '×', `Odebrat ${BANNER_LABELS[kind]}`);
      x.addEventListener('click', () => {
        this.dropStrip(it.id);
      });
      el.append(x);
    }
    drawnFrom(label, it);
    return el;
  }

  /** A strip whose scene was deleted from the script. */
  private missingStrip(it: StripItem): HTMLElement {
    const el = h('div', 'strip missing');
    el.dataset.id = it.id;
    el.append(h('span', 'strip-set', 'Scéna byla ze scénáře smazána'));
    if (!this.host.readOnly()) {
      const x = btn('banner-del', '×', 'Odebrat z plánu');
      x.addEventListener('click', () => {
        this.dropStrip(it.id);
      });
      el.append(x);
    }
    return el;
  }
}

function formatDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  return isNaN(+d) ? iso : d.toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric' });
}

/** (Made once: a new one for every day drawn costs more than the day.) */
const WEEKDAY = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long' });

function weekday(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  return isNaN(+d) ? '' : WEEKDAY.format(d);
}
