/**
 * The panel „Konflikty sloučení“ (D-064, D-065): the project's conflict list, filterable, each record
 * with its place in words, my version and the other one; a click goes to the place; „Ponechat moji“ /
 * „Použít druhou“ resolve it (the host applies the change as one undoable step); resolved records can
 * be deleted (confirmed, then 6 s to take it back); bulk actions in the menu „Hromadně“.
 */
import { OTHER_PROJECT } from './askdelete';
import { announce } from './announce';
import { bulkTargets, canDeleteConflict, currentImage, deviceCopyWhere, imageCopyOf, isLineChange, isOverwritten, markerRange, OVERWRITTEN_WHERE, placeLabel, viewConflict, type BulkAction, type DeviceOther } from './conflicts';
import { shownVersion } from './conflictwords';
import { menuButton, showContextMenu, type MenuItem } from './contextmenu';
import { armDownload, sizeLabel } from './fileio';
import { captureFocus, returnFocus, type FocusReturn } from './focusreturn';
import { imageBlob, showableImage } from './imagedata';
import { DELETE_MSG, type DeleteResult, type DeviceCopy } from './local/devicecopies';
import type { MergeConflict, Project } from './types';

/** Copies and image versions kept on this device (#115, #35), as the panel uses them. */
export interface DevicePanelHost {
  /** The rows this account sees for these records. */
  copies(recs: string[]): Promise<Map<string, DeviceCopy[]>>;
  /** A row's content (null = gone / not this account's). */
  read(key: string): Promise<string | null>;
  /** Deletes a row – only the version shown (`at`). */
  remove(key: string, at: number): Promise<DeleteResult>;
  /** Opens a kept project copy as an unsaved project; why not, or null. */
  openCopy(key: string): Promise<string | null>;
  /** "Use the other" with the version kept on this device; why not, or null. */
  useOther(id: string, dev: DeviceOther): Promise<string | null>;
}


export interface ConflictPanelHost {
  panel: HTMLElement;
  project(): Project;
  /** Shows the place of a record (switches the view, scrolls, highlights). */
  goTo(c: MergeConflict): void;
  /** Resolves a record; returns a reason when it couldn't. */
  resolve(id: string, how: 'kept' | 'other' | 'done'): string | null;
  /** A resolved record's marker that is back in the text (after undo): removed. */
  removeMarker(id: string): string | null;
  /** A bulk action / deletion (D-065) as one step; how many were done. */
  bulk(ids: string[], action: BulkAction): { done: number; failed: number; why?: string };
  /** A confirmation dialog. */
  confirm(message: string, ok: string): Promise<boolean>;
  showPanel(open: boolean): void;
  /** Number of open records changed (status bar). */
  count(open: number): void;
  /** A message the user sees (the panel's own words are for screen readers). */
  notice?(text: string): void;
  readOnly(): boolean;
  /** Copies and image versions kept on this device (#115, #35); none = not available. */
  device?: DevicePanelHost;
}

type Filter = 'open' | 'resolved' | 'all';

/** How long a deletion can be taken back (D-065). */
export const UNDO_DELETE_MS = 6000;

/** Czech plural form for a count. */
export function plural(n: number, one: string, few: string, many: string): string {
  return n === 1 ? one : n >= 2 && n <= 4 ? few : many;
}

/** The note of a record for the conflicts the list couldn't hold (D-063), declined by the count. */
export const summaryNote = (n: number): string =>
  `${plural(n, 'Další', 'Další', 'Dalších')} ${n} ${plural(n, 'místo', 'místa', 'míst')} se do seznamu ${plural(n, 'nevešlo', 'nevešla', 'nevešlo')}. Druhá verze projektu je uložená celá jako konfliktní kopie.`;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** „před 5 min“, „včera“, a date – when a record was found. */
export function whenText(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.round((now - t) / 60_000);
  if (min < 1) return 'právě teď';
  if (min < 60) return `před ${min} min`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `před ${hr} h`;
  return new Date(t).toLocaleDateString('cs-CZ');
}

/** The records shown for a filter, in the order of the script (other places after it). */
export function visibleConflicts(p: Project, filter: Filter): MergeConflict[] {
  const order = new Map(p.blocks.map((b, i) => [b.id, i]));
  const list = (p.mergeConflicts ?? []).filter((c) => c.state !== 'gone' && (filter === 'all' || c.state === filter));
  const pos = (c: MergeConflict) => (c.place?.col === 'blocks' ? order.get(c.place.item) ?? 1e9 : 2e9);
  return list.sort((a, b) => pos(a) - pos(b) || (a.at ?? '').localeCompare(b.at ?? '') || (a.id < b.id ? -1 : 1));
}

export class ConflictPanel {
  private filter: Filter = 'open';
  private list!: HTMLElement;
  private countEl!: HTMLElement;
  private live!: HTMLElement;
  private chips = new Map<Filter, HTMLButtonElement>();
  private opener: FocusReturn | null = null;
  private bulkBtn!: HTMLButtonElement;
  /** Deletions confirmed but not yet done (can be taken back), with their timer. */
  private pending: { ids: string[]; timer: number; index: number } | null = null;
  /** Changes with every other project opened: a dialog answered after a switch does nothing. */
  private generation = 0;
  /** Rows kept on this device per record, and image contents read for them (#115, #35). */
  private dev = new Map<string, DeviceCopy[]>();
  private devFor: string | null = null;
  private values = new Map<string, string>();
  isOpen = false;

  constructor(private host: ConflictPanelHost) {
    this.build();
  }

  /** Another project was opened while a question was open (#775). */
  private left() {
    if (this.host.notice) this.host.notice(OTHER_PROJECT);
    else this.say(OTHER_PROJECT);
  }

  /** The panel's result for screen readers (#598). */
  private say(text: string) {
    this.live.textContent = text;
    announce(text);
  }

  private build() {
    const p = this.host.panel;
    p.classList.add('cf-panel');
    p.replaceChildren();
    const head = h('div', 'sn-head');
    head.append(h('h2', 'cf-title', 'Konflikty sloučení'));
    this.countEl = h('span', 'sn-count');
    this.live = h('span', 'cf-live');
    this.live.setAttribute('aria-hidden', 'true');
    const close = h('button', 'btn icon cf-close panel-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Zavřít panel konfliktů');
    close.addEventListener('click', () => this.open(false));
    head.append(this.countEl, close);
    const filters = h('div', 'cf-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Zobrazit');
    for (const [f, label] of [['open', 'Otevřené'], ['resolved', 'Vyřešené'], ['all', 'Vše']] as const) {
      const b = h('button', 'sn-chip cf-chip', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        this.filter = f;
        this.render();
      });
      this.chips.set(f, b);
      filters.append(b);
    }
    this.bulkBtn = h('button', 'btn cf-bulk', 'Hromadně ▾');
    this.bulkBtn.type = 'button';
    menuButton(this.bulkBtn);
    this.bulkBtn.addEventListener('click', () => {
      const r = this.bulkBtn.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 2, this.bulkItems(), { opener: this.bulkBtn });
    });
    filters.append(this.bulkBtn);
    this.list = h('ul', 'cf-list');
    p.append(head, filters, this.live, this.list);
    p.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.open(false);
      }
    });
  }

  /**
   * After an action: the focus stays where the user was in the rebuilt list – the item at the same
   * position (the next one when the acted-on item left the list), else the panel's close button.
   */
  private keepFocus(index = 0) {
    if (!this.isOpen) return;
    // The records only (not the „Vrátit“ row on top).
    const items = [...this.list.querySelectorAll<HTMLElement>(':scope > li:not(.cf-undo)')];
    const li = items[Math.min(index, items.length - 1)];
    const target = li?.querySelector<HTMLElement>('.cf-actions button') ?? li?.querySelector<HTMLElement>('button') ?? this.host.panel.querySelector<HTMLElement>('.cf-close');
    target?.focus();
  }

  private indexOf(id: string): number {
    return Math.max(0, [...this.list.querySelectorAll<HTMLElement>(':scope > li:not(.cf-undo)')].findIndex((li) => li.dataset.id === id));
  }

  /** The bulk menu for the records the filter shows (D-065). */
  private bulkItems(): MenuItem[] {
    const p = this.host.project();
    const shown = visibleConflicts(p, this.filter).filter((c) => !this.pending?.ids.includes(c.id));
    const keep = bulkTargets(p, shown, 'keep');
    const stale = bulkTargets(p, shown, 'stale');
    const del = bulkTargets(p, shown, 'delete');
    const items: MenuItem[] = [];
    if (this.filter !== 'resolved') {
      items.push({ label: `Ponechat moje u všech otevřených (${keep.length})`, disabled: !keep.length, action: () => void this.bulkResolve(keep.map((c) => c.id), 'keep') });
      items.push({ label: `Vyřídit zastaralé (${stale.length})`, disabled: !stale.length, action: () => void this.bulkResolve(stale.map((c) => c.id), 'stale') });
    }
    if (this.filter !== 'open') items.push({ label: `Smazat vyřešené (${del.length})`, danger: true, disabled: !del.length, action: () => void this.askDelete(del.map((c) => c.id)) });
    return items;
  }

  private async bulkResolve(ids: string[], action: 'keep' | 'stale') {
    const n = ids.length;
    const msg =
      action === 'keep'
        ? `Ponechat moje verze u ${n} ${plural(n, 'otevřeného konfliktu', 'otevřených konfliktů', 'otevřených konfliktů')}?\n\nMoje = verze v tomto zařízení. Druhé verze zmizí z textu, ale zůstanou uložené v seznamu konfliktů. Změnu textu scénáře lze vrátit krokem Zpět, změny v Bibli, rozpočtu, plánu a na Beat Boardu ne.`
        : `Označit ${n} ${plural(n, 'konflikt', 'konflikty', 'konfliktů')} jako ${plural(n, 'vyřešený', 'vyřešené', 'vyřešené')}?\n\nJde o konflikty, jejichž značka už v textu není, místo v projektu chybí nebo jde o záznam o kopii. Text se nezmění.`;
    const gen = this.generation;
    if (!(await this.host.confirm(msg, action === 'keep' ? `Ponechat moje (${n})` : `Označit (${n})`))) return;
    if (gen !== this.generation) return this.left();
    const r = this.host.bulk(ids, action);
    this.say(r.why ?? `${r.done} ${plural(r.done, 'konflikt vyřešen', 'konflikty vyřešeny', 'konfliktů vyřešeno')}${r.failed ? `, ${r.failed} se nepodařilo` : ''}.`);
    this.refresh();
    this.keepFocus();
  }

  /** Deletion (D-065): confirmed, then 6 s to take it back, then done. */
  private async askDelete(ids: string[]) {
    const n = ids.length;
    const msg = `Smazat ${n === 1 ? 'tento vyřešený záznam' : `${n} ${plural(n, 'vyřešený záznam', 'vyřešené záznamy', 'vyřešených záznamů')}`} ze seznamu konfliktů?\n\nSmaže se na všech zařízeních i u spolupracovníků, včetně druhých verzí uložených v seznamu. Text projektu se nezmění. Kopie a obrázky uložené v tomto zařízení zůstanou – smazat je můžete zvlášť.`;
    const gen = this.generation;
    if (!(await this.host.confirm(msg, n === 1 ? 'Smazat' : `Smazat (${n})`))) return;
    if (gen !== this.generation) return this.left();
    this.commitPending();
    const index = ids.length === 1 ? this.indexOf(ids[0]) : 0;
    this.pending = { ids, timer: 0, index };
    this.startTimer();
    this.render();
    this.say(`${n === 1 ? 'Záznam smazán' : `Smazáno ${n} ${plural(n, 'záznam', 'záznamy', 'záznamů')}`}. Vrátit to jde tlačítkem Vrátit nahoře v seznamu.`);
    this.keepFocus(index);
  }

  /** The 6 s to take a deletion back; paused while the „Vrátit“ row has the focus or the pointer. */
  private startTimer() {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending.timer = window.setTimeout(() => this.commitPending(true), UNDO_DELETE_MS);
  }

  private pauseTimer() {
    if (this.pending) clearTimeout(this.pending.timer);
  }

  /** The pending deletion done now (time is up, the panel closed, another deletion). */
  private commitPending(timeUp = false) {
    const pd = this.pending;
    if (!pd) return;
    clearTimeout(pd.timer);
    this.pending = null;
    // The focus was in the list: kept at its place in the rebuilt list.
    const hadFocus = this.isOpen && this.list.contains(document.activeElement);
    const at = hadFocus ? [...this.list.querySelectorAll<HTMLElement>(':scope > li:not(.cf-undo)')].findIndex((li) => li.contains(document.activeElement)) : -1;
    const r = this.host.bulk(pd.ids, 'delete');
    if (r.failed && r.done) this.say(`${r.failed} ${plural(r.failed, 'záznam nešlo smazat', 'záznamy nešlo smazat', 'záznamů nešlo smazat')} (např. značka je zase v textu).`);
    else if (!r.done) this.say(r.why === 'Projekt je jen pro čtení.' ? 'Projekt je jen pro čtení – nic se nesmazalo.' : 'Záznam už je smazaný nebo ho smazat nejde.');
    else if (timeUp) this.say(r.done === 1 ? 'Záznam smazán.' : `Smazáno ${r.done} ${plural(r.done, 'záznam', 'záznamy', 'záznamů')}.`);
    this.refresh();
    if (hadFocus) this.keepFocus(Math.max(0, at));
  }

  /** Another project opened: a deletion not yet done is dropped (it belonged to the previous one). The `same` one loaded again: a question open goes on (#767). */
  discardPending(same = false) {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    if (!same) this.generation++;
    this.forgetDevice();
  }

  /** The rows kept on this device are read again (another project, an action that changed them). */
  private forgetDevice() {
    this.dev = new Map();
    this.devFor = null;
    this.values.clear();
  }

  /** Reads the rows kept on this device for the records shown (copies, images), then shows them. */
  private loadDevice(p: Project) {
    const host = this.host.device;
    if (!host) return;
    const ids = (p.mergeConflicts ?? []).filter((c) => c.kind === 'copy' || (c.kind === 'image' && c.onDevice)).map((c) => c.id).sort();
    const key = ids.join(',');
    if (key === this.devFor) return;
    this.devFor = key;
    if (!ids.length) {
      this.dev = new Map();
      return;
    }
    const gen = this.generation;
    void (async () => {
      const m = await host.copies(ids).catch(() => new Map<string, DeviceCopy[]>());
      // Image versions: their content (previews, "use the other"); project copies are read only when used.
      for (const rows of m.values())
        for (const d of rows) if (d.kind === 'image' && !this.values.has(d.key)) {
          const v = await host.read(d.key).catch(() => null);
          if (v !== null) this.values.set(d.key, v);
        }
      if (gen !== this.generation || this.devFor !== key) return;
      this.dev = m;
      if (!this.isOpen) return;
      // Drawn again when the rows arrive: the focus stays where it was in the list (G4 UI 2.5).
      const items = () => [...this.list.querySelectorAll<HTMLElement>(':scope > li:not(.cf-undo)')];
      const at = this.list.contains(document.activeElement) ? items().findIndex((li) => li.contains(document.activeElement)) : -1;
      this.render();
      if (at >= 0) this.keepFocus(at);
    })();
  }

  private undoDelete() {
    const pd = this.pending;
    if (!pd) return;
    clearTimeout(pd.timer);
    this.pending = null;
    this.say('Smazání vráceno.');
    this.render();
    this.keepFocus(pd.index);
  }

  toggle() {
    this.open(!this.isOpen);
  }

  open(open: boolean, filter?: Filter) {
    if (open && !this.isOpen) this.opener = captureFocus(document, false);
    // Read again on opening: another window may have kept or removed versions meanwhile.
    if (open && !this.isOpen) this.forgetDevice();
    if (!open) this.commitPending();
    this.isOpen = open;
    if (filter) this.filter = filter;
    this.host.showPanel(open);
    if (open) {
      this.render();
      (this.list.querySelector('button') ?? this.host.panel.querySelector<HTMLElement>('.cf-close'))?.focus();
    } else returnFocus(this.opener);
  }

  /** The list changed (merge, collaborator, edit): the count always, the panel when open. */
  refresh() {
    const p = this.host.project();
    const open = (p.mergeConflicts ?? []).filter((c) => c.state === 'open').length;
    this.host.count(open);
    if (this.isOpen) this.render();
  }

  private render() {
    const p = this.host.project();
    const pend = new Set(this.pending?.ids ?? []);
    const all = (p.mergeConflicts ?? []).filter((c) => c.state !== 'gone' && !pend.has(c.id));
    const open = all.filter((c) => c.state === 'open').length;
    const done = all.length - open;
    const form = plural;
    this.countEl.textContent = `${open} ${form(open, 'otevřený', 'otevřené', 'otevřených')} · ${done} ${form(done, 'vyřešený', 'vyřešené', 'vyřešených')}`;
    for (const [f, b] of this.chips) b.setAttribute('aria-pressed', String(f === this.filter));
    const items = visibleConflicts(p, this.filter).filter((c) => !pend.has(c.id));
    this.bulkBtn.hidden = this.host.readOnly() || !all.length;
    // Nothing the menu could do: the button disabled (a menu of disabled items can't take the focus).
    this.bulkBtn.disabled = this.bulkItems().every((i) => i.disabled);
    this.list.replaceChildren();
    if (pend.size) {
      const li = h('li', 'cf-undo');
      li.append(h('span', '', pend.size === 1 ? 'Záznam smazán.' : `Smazáno ${pend.size} ${plural(pend.size, 'záznam', 'záznamy', 'záznamů')}.`));
      const b = h('button', 'btn', 'Vrátit');
      b.type = 'button';
      b.addEventListener('click', () => this.undoDelete());
      // Time to take it back while the row is being reached (keyboard, screen reader, pointer).
      li.addEventListener('focusin', () => this.pauseTimer());
      li.addEventListener('focusout', () => this.startTimer());
      li.addEventListener('mouseenter', () => this.pauseTimer());
      li.addEventListener('mouseleave', () => {
        if (!li.contains(document.activeElement)) this.startTimer();
      });
      li.append(b);
      this.list.append(li);
    }
    if (!items.length && !pend.size) {
      const empty = h('li', 'sn-empty');
      empty.textContent = all.length
        ? 'Žádný konflikt neodpovídá filtru.'
        : 'Žádné konflikty sloučení. Když se při sloučení dvou verzí projektu liší stejné místo, objeví se tady.';
      this.list.append(empty);
      return;
    }
    const ro = this.host.readOnly();
    this.loadDevice(p);
    for (const c of items) this.list.append(this.item(p, c, ro));
  }

  private item(p: Project, c: MergeConflict, ro: boolean): HTMLElement {
    const rows = this.dev.get(c.id) ?? [];
    const otherRow = c.kind === 'image' ? rows.find((d) => d.kind === 'image' && d.role !== 'mine' && this.values.has(d.key)) : undefined;
    const devOther: DeviceOther | undefined = otherRow ? { value: this.values.get(otherRow.key)!, ...(otherRow.keptHash ? { keptHash: otherRow.keptHash } : {}) } : undefined;
    const v = viewConflict(p, c, c.onDevice ? devOther : undefined);
    const li = h('li', `cf-item${c.state === 'open' ? '' : ' resolved'}`);
    li.dataset.id = c.id;
    const go = h('button', 'cf-go');
    go.type = 'button';
    const kind = c.kind === 'text' ? 'Text' : c.kind === 'image' ? 'Obrázek' : isOverwritten(c) ? 'Uložení' : c.kind === 'copy' ? 'Kopie' : c.kind === 'summary' ? 'Souhrn' : isLineChange(c) ? 'Hodnota' : c.kind === 'deleted' ? 'Smazaná položka' : 'Hodnota';
    go.append(h('span', 'cf-kind', kind), h('span', 'cf-place', placeLabel(p, c)));
    const meta = [whenText(c.at), c.by].filter(Boolean).join(' · ');
    if (meta) go.append(h('span', 'cf-meta', meta));
    go.addEventListener('click', () => this.host.goTo(c));
    li.append(go);

    const copyRow = c.kind === 'copy' ? rows.find((d) => d.kind === 'project') : undefined;
    if (isOverwritten(c)) {
      if (c.state === 'open') li.append(h('p', 'cf-note', OVERWRITTEN_WHERE));
    } else if (c.kind === 'copy') {
      li.append(
        h(
          'p',
          'cf-note',
          copyRow
            ? 'Kopie je uložená v tomto prohlížeči (ne jako soubor). Stáhněte si ji, nebo ji otevřete.'
            : c.copy?.src === 'shared' || c.copy?.src === 'file'
              ? `Kopie je uložená ${deviceCopyWhere(c.copy.src)}.`
              : 'Kopie je uložená na Google Disku vedle projektu.',
        ),
      );
    } else if (c.kind === 'image') {
      li.append(this.images(p, c, v, devOther));
      if (v.why) li.append(h('p', 'cf-note', v.why));
    } else if (c.kind === 'summary') {
      let n = 0;
      try {
        n = (JSON.parse(c.other ?? '{}') as { n?: number }).n ?? 0;
      } catch {
        /* unreadable */
      }
      li.append(h('p', 'cf-note', summaryNote(n)));
    } else if (c.kind === 'deleted') {
      // An edit of an item a collaborator deleted (#571, D-199): its text, and what happened to the item.
      const dl = h('dl', 'cf-versions');
      dl.append(h('dt', 'cf-other-k', isLineChange(c) ? 'Nepřenesená změna' : 'Text úpravy'), h('dd', 'cf-other', c.cut && !v.other ? '(příliš dlouhé pro seznam)' : shownVersion(p, c, v.other) || '(prázdné)'));
      li.append(dl);
      if (v.why) li.append(h('p', 'cf-note', v.why));
    } else {
      const dl = h('dl', 'cf-versions');
      // A version that is missing here (on the device only / too long) is never shown as deleted.
      const show = (s: string, missing: boolean) =>
        missing ? (c.onDevice ? '(jen v zařízení, kde konflikt vznikl)' : '(příliš dlouhé pro seznam)') : c.kind === 'image' ? '(obrázek)' : shownVersion(p, c, s) || '(smazáno)';
      const otherMissing = c.other === undefined && (!!c.onDevice || !!c.cut);
      const mineMissing = c.kept === undefined && (!!c.onDevice || !!c.cut);
      dl.append(h('dt', 'cf-mine-k', 'Moje verze'), h('dd', 'cf-mine', show(v.mine, mineMissing)), h('dt', 'cf-other-k', 'Druhá verze'), h('dd', 'cf-other', show(v.other, otherMissing)));
      if (v.was) dl.append(h('dt', 'cf-was-k', 'Dřív tu bylo'), h('dd', 'cf-was', show(v.was, false)));
      li.append(dl);
      if (v.why) li.append(h('p', 'cf-note', v.why));
    }

    if (c.state === 'open' && !ro) {
      const acts = h('div', 'cf-actions');
      const act = (label: string, how: 'kept' | 'other' | 'done', primary = false) => {
        const b = h('button', `btn${primary ? ' primary' : ''}`, label);
        b.type = 'button';
        b.addEventListener('click', async () => {
          const index = this.indexOf(c.id);
          // The other image kept on this device (#35): the host checks and keeps the current one first.
          if (how === 'other' && c.onDevice && devOther && this.host.device) {
            b.disabled = true;
            const gen = this.generation;
            const why = await this.host.device.useOther(c.id, devOther);
            if (gen !== this.generation) return this.left();
            this.say(why ?? 'Použita druhá verze obrázku. Původní obrázek zůstal uložený v tomto zařízení.');
            this.devFor = null;
            this.refresh();
            this.keepFocus(index);
            return;
          }
          const why = this.host.resolve(c.id, how);
          this.say(why ?? (how === 'other' ? 'Použita druhá verze.' : how === 'kept' ? 'Ponechána moje verze.' : 'Konflikt označen jako vyřešený.'));
          this.refresh();
          this.keepFocus(index);
        });
        acts.append(b);
      };
      if (v.status === 'stale' || v.status === 'gone' || v.status === 'info') act('Označit jako vyřešené', 'done', true);
      else {
        act('Ponechat moji', 'kept');
        if (v.canUseOther) act('Použít druhou', 'other', true);
      }
      li.append(acts);
    } else if (c.state === 'resolved') {
      const how = c.res?.how === 'other' ? 'použita druhá verze' : c.res?.how === 'kept' ? 'ponechána moje verze' : 'vyřešeno ručně';
      li.append(h('p', 'cf-note', `Vyřešeno – ${how}${c.res?.by ? ` (${c.res.by})` : ''}.`));
      const acts = h('div', 'cf-actions');
      // Undo brought the marker back: offer to remove it (the record stays resolved, D-062).
      if (!ro && c.kind === 'text' && markerRange(p, c)) {
        li.append(h('p', 'cf-note', 'Značka je zase v textu (např. po Zpět). Záznam půjde smazat, až ji odstraníte.'));
        const b = h('button', 'btn', 'Odstranit značku');
        b.type = 'button';
        b.addEventListener('click', () => {
          const index = this.indexOf(c.id);
          const why = this.host.removeMarker(c.id);
          this.say(why ?? 'Značka odstraněna.');
          this.refresh();
          this.keepFocus(index);
        });
        acts.append(b);
      }
      if (!ro && canDeleteConflict(p, c)) {
        const b = h('button', 'btn', 'Smazat záznam');
        b.type = 'button';
        b.addEventListener('click', () => void this.askDelete([c.id]));
        acts.append(b);
      }
      if (acts.childElementCount) li.append(acts);
      if (c.kind === 'copy' && !isOverwritten(c)) li.append(h('p', 'cf-note', copyRow ? 'Smazáním záznamu se kopie nesmaže – zahodit ji můžete na úvodní stránce.' : 'Smazáním záznamu se soubor kopie nesmaže.'));
    }
    // What is kept on this device: always downloadable (also resolved, also read-only); removable once resolved.
    const devActs = this.deviceActions(c, rows, copyRow, ro);
    if (devActs) li.append(devActs);
    return li;
  }

  /** My version and the other one of an image side by side (#35); a missing one is said, never shown empty. */
  private images(p: Project, c: MergeConflict, v: ReturnType<typeof viewConflict>, dev: DeviceOther | undefined): HTMLElement {
    const box = h('div', 'cf-images');
    const place = placeLabel(p, c);
    const fig = (cls: string, label: string, value: string | undefined, missing: string) => {
      const f = h('figure', `cf-img ${cls}`);
      f.append(h('figcaption', 'cf-img-k', label));
      if (showableImage(value)) {
        const img = h('img', 'cf-thumb');
        img.alt = `${label} obrázku – ${place}`;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = value;
        // Enlarged to the panel's width on a click / tap, back on the next (U3).
        const zoom = h('button', 'cf-zoom');
        zoom.type = 'button';
        zoom.setAttribute('aria-pressed', 'false');
        zoom.title = 'Zvětšit / zmenšit';
        // The action said too (a title is not read on touch devices); pressed = enlarged.
        zoom.setAttribute('aria-label', `Zvětšit: ${img.alt}`);
        zoom.append(img);
        zoom.addEventListener('click', () => {
          const big = !f.classList.contains('cf-img-big');
          f.classList.toggle('cf-img-big', big);
          zoom.setAttribute('aria-pressed', String(big));
        });
        f.append(zoom);
      } else f.append(h('div', 'cf-img-missing', missing));
      return f;
    };
    const mine = currentImage(p, c) ?? c.kept;
    const other = c.other ?? dev?.value;
    const copy = c.onDevice && !dev ? imageCopyOf(p, c) : undefined;
    const notHere = copy ? `(jen v zařízení, kde konflikt vznikl, nebo v konfliktní kopii „${copy.copy?.file}“)` : '(jen v zařízení, kde konflikt vznikl)';
    box.append(
      fig('cf-mine', 'Moje verze', v.status === 'gone' ? undefined : mine, v.status === 'gone' ? '(kartička už v projektu není)' : mine === undefined || mine === '' ? '(smazáno)' : '(obrázek nejde zobrazit)'),
      fig('cf-other', 'Druhá verze', other, c.onDevice && !dev ? notHere : other === '' ? '(smazáno)' : '(obrázek nejde zobrazit)'),
    );
    return box;
  }

  /** Download / open / remove what is kept on this device for a record (#115, #35). */
  private deviceActions(c: MergeConflict, rows: DeviceCopy[], copyRow: DeviceCopy | undefined, ro: boolean): HTMLElement | null {
    const host = this.host.device;
    if (!host || !rows.length) return null;
    const acts = h('div', 'cf-actions cf-device');
    // Seen too (not only announced): a download that can't be prepared, a copy that is gone (G4 UI 2.1).
    const msg = h('p', 'cf-note cf-dev-msg');
    msg.setAttribute('role', 'status');
    const say = (m: string) => (msg.textContent = m);
    const place = this.placeOf(c);
    if (copyRow) {
      const b = h('button', 'btn', 'Stáhnout kopii');
      b.type = 'button';
      b.setAttribute('aria-label', `Stáhnout kopii – ${place}`);
      armDownload(b, async () => {
        const content = await host.read(copyRow.key);
        return content === null ? 'Kopie už v tomto prohlížeči není.' : { name: `${copyRow.title}.aidraft.json`, content, filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
      }, say);
      const o = h('button', 'btn', 'Otevřít kopii');
      o.type = 'button';
      o.setAttribute('aria-label', `Otevřít kopii – ${place}`);
      o.addEventListener('click', async () => {
        const why = await host.openCopy(copyRow.key);
        if (why) say(why);
      });
      acts.append(b, o);
    }
    for (const d of rows) {
      if (d.kind !== 'image') continue;
      const what = d.role === 'mine' ? 'původní obrázek' : 'druhou verzi';
      const b = h('button', 'btn', d.role === 'mine' ? 'Stáhnout původní obrázek' : 'Stáhnout druhou verzi');
      b.type = 'button';
      b.setAttribute('aria-label', `${b.textContent} – ${place}`);
      armDownload(b, async () => {
        const img = imageBlob(this.values.get(d.key) ?? (await host.read(d.key)));
        return img ? { name: `${d.title || 'obrázek'} – ${what}.${img.ext}`, content: img.blob, filter: { name: 'Obrázek', extensions: [img.ext] } } : 'Uložený obrázek nejde stáhnout (není to podporovaný obrázek).';
      }, say);
      acts.append(b);
      // Removing only after the conflict is decided – while it is open, the stored version may be the only one.
      if (!ro && c.state === 'resolved') {
        const x = h('button', 'btn cf-discard', `Zahodit uložen${d.role === 'mine' ? 'ý původní obrázek' : 'ou druhou verzi'} (${sizeLabel(d.size)})`);
        x.type = 'button';
        x.setAttribute('aria-label', `${x.textContent} – ${place}`);
        x.addEventListener('click', async () => {
          const gen = this.generation;
          const index = this.indexOf(c.id);
          const ok = await this.host.confirm(`Zahodit uložen${d.role === 'mine' ? 'ý původní obrázek' : 'ou druhou verzi obrázku'} z tohoto zařízení? Uvolní se ${sizeLabel(d.size)}. Obrázek v projektu se nezmění. Pokud jste si ${d.role === 'mine' ? 'ho' : 'ji'} nestáhli, nepůjde vrátit.`, 'Zahodit');
          if (!ok) return;
          if (gen !== this.generation) return this.left();
          const r = await host.remove(d.key, d.updatedAt);
          // The list is rebuilt (this row goes away): told through the panel's live region, the focus kept in place.
          this.say(r === 'deleted' ? `Uložený obrázek zahozen, uvolněno ${sizeLabel(d.size)}.` : DELETE_MSG[r]);
          this.forgetDevice();
          this.refresh();
          this.keepFocus(index);
        });
        acts.append(x);
      }
    }
    if (!acts.childElementCount) return null;
    acts.append(msg);
    return acts;
  }

  private placeOf(c: MergeConflict): string {
    return placeLabel(this.host.project(), c);
  }
}
