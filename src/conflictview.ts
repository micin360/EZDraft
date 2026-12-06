/**
 * The panel „Konflikty sloučení“ (D-064, D-065): the project's conflict list, filterable, each record
 * with its place in words, my version and the other one; a click goes to the place; „Ponechat moji“ /
 * „Použít druhou“ resolve it (the host applies the change as one undoable step); resolved records can
 * be deleted (confirmed, then 6 s to take it back); bulk actions in the menu „Hromadně“.
 */
import { bulkTargets, canDeleteConflict, markerRange, placeLabel, viewConflict, type BulkAction } from './conflicts';
import { showContextMenu, type MenuItem } from './contextmenu';
import type { MergeConflict, Project } from './types';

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
  readOnly(): boolean;
}

type Filter = 'open' | 'resolved' | 'all';

/** How long a deletion can be taken back (D-065). */
export const UNDO_DELETE_MS = 6000;

/** Czech plural form for a count. */
export function plural(n: number, one: string, few: string, many: string): string {
  return n === 1 ? one : n >= 2 && n <= 4 ? few : many;
}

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
  private opener: HTMLElement | null = null;
  private bulkBtn!: HTMLButtonElement;
  /** Deletions confirmed but not yet done (can be taken back), with their timer. */
  private pending: { ids: string[]; timer: number; index: number } | null = null;
  /** Changes with every other project opened: a dialog answered after a switch does nothing. */
  private generation = 0;
  isOpen = false;

  constructor(private host: ConflictPanelHost) {
    this.build();
  }

  private build() {
    const p = this.host.panel;
    p.classList.add('cf-panel');
    p.replaceChildren();
    const head = h('div', 'sn-head');
    head.append(h('h2', 'cf-title', 'Konflikty sloučení'));
    this.countEl = h('span', 'sn-count');
    this.live = h('span', 'cf-live');
    this.live.setAttribute('aria-live', 'polite');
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
    this.bulkBtn.setAttribute('aria-haspopup', 'menu');
    this.bulkBtn.addEventListener('click', () => {
      const r = this.bulkBtn.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 2, this.bulkItems(), { returnFocus: this.bulkBtn });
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
    if (gen !== this.generation) return;
    const r = this.host.bulk(ids, action);
    this.live.textContent = r.why ?? `${r.done} ${plural(r.done, 'konflikt vyřešen', 'konflikty vyřešeny', 'konfliktů vyřešeno')}${r.failed ? `, ${r.failed} se nepodařilo` : ''}.`;
    this.refresh();
    this.keepFocus();
  }

  /** Deletion (D-065): confirmed, then 6 s to take it back, then done. */
  private async askDelete(ids: string[]) {
    const n = ids.length;
    const msg = `Smazat ${n === 1 ? 'tento vyřešený záznam' : `${n} ${plural(n, 'vyřešený záznam', 'vyřešené záznamy', 'vyřešených záznamů')}`} ze seznamu konfliktů?\n\nSmaže se na všech zařízeních i u spolupracovníků, včetně druhých verzí uložených v seznamu. Text projektu se nezmění.`;
    const gen = this.generation;
    if (!(await this.host.confirm(msg, n === 1 ? 'Smazat' : `Smazat (${n})`))) return;
    if (gen !== this.generation) return;
    this.commitPending();
    const index = ids.length === 1 ? this.indexOf(ids[0]) : 0;
    this.pending = { ids, timer: 0, index };
    this.startTimer();
    this.render();
    this.live.textContent = `${n === 1 ? 'Záznam smazán' : `Smazáno ${n} ${plural(n, 'záznam', 'záznamy', 'záznamů')}`}. Vrátit to jde tlačítkem Vrátit nahoře v seznamu.`;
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
    if (r.failed && r.done) this.live.textContent = `${r.failed} ${plural(r.failed, 'záznam nešlo smazat', 'záznamy nešlo smazat', 'záznamů nešlo smazat')} (např. značka je zase v textu).`;
    else if (!r.done) this.live.textContent = r.why === 'Projekt je jen pro čtení.' ? 'Projekt je jen pro čtení – nic se nesmazalo.' : 'Záznam už je smazaný nebo ho smazat nejde.';
    else if (timeUp) this.live.textContent = r.done === 1 ? 'Záznam smazán.' : `Smazáno ${r.done} ${plural(r.done, 'záznam', 'záznamy', 'záznamů')}.`;
    this.refresh();
    if (hadFocus) this.keepFocus(Math.max(0, at));
  }

  /** Another project opened: a deletion not yet done is dropped (it belonged to the previous one). */
  discardPending() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = null;
    this.generation++;
  }

  private undoDelete() {
    const pd = this.pending;
    if (!pd) return;
    clearTimeout(pd.timer);
    this.pending = null;
    this.live.textContent = 'Smazání vráceno.';
    this.render();
    this.keepFocus(pd.index);
  }

  toggle() {
    this.open(!this.isOpen);
  }

  open(open: boolean, filter?: Filter) {
    if (open && !this.isOpen) this.opener = document.activeElement as HTMLElement | null;
    if (!open) this.commitPending();
    this.isOpen = open;
    if (filter) this.filter = filter;
    this.host.showPanel(open);
    if (open) {
      this.render();
      (this.list.querySelector('button') ?? this.host.panel.querySelector<HTMLElement>('.cf-close'))?.focus();
    } else this.opener?.focus?.();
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
    for (const c of items) this.list.append(this.item(p, c, ro));
  }

  private item(p: Project, c: MergeConflict, ro: boolean): HTMLElement {
    const v = viewConflict(p, c);
    const li = h('li', `cf-item${c.state === 'open' ? '' : ' resolved'}`);
    li.dataset.id = c.id;
    const go = h('button', 'cf-go');
    go.type = 'button';
    const kind = c.kind === 'text' ? 'Text' : c.kind === 'image' ? 'Obrázek' : c.kind === 'copy' ? 'Kopie' : c.kind === 'summary' ? 'Souhrn' : 'Hodnota';
    go.append(h('span', 'cf-kind', kind), h('span', 'cf-place', placeLabel(p, c)));
    const meta = [whenText(c.at), c.by].filter(Boolean).join(' · ');
    if (meta) go.append(h('span', 'cf-meta', meta));
    go.addEventListener('click', () => this.host.goTo(c));
    li.append(go);

    if (c.kind === 'copy') {
      li.append(h('p', 'cf-note', c.copy?.src === 'shared' || c.copy?.src === 'file' ? 'Kopie je uložená v zařízení, kde sloučení proběhlo (Dokumenty › AIDraft).' : 'Kopie je uložená na Google Disku vedle projektu.'));
    } else if (c.kind === 'summary') {
      let n = 0;
      try {
        n = (JSON.parse(c.other ?? '{}') as { n?: number }).n ?? 0;
      } catch {
        /* unreadable */
      }
      li.append(h('p', 'cf-note', `Dalších ${n} míst se do seznamu nevešlo. Druhá verze projektu je uložená celá jako konfliktní kopie.`));
    } else {
      const dl = h('dl', 'cf-versions');
      // A version that is missing here (on the device only / too long) is never shown as deleted.
      const show = (s: string, missing: boolean) =>
        missing ? (c.onDevice ? '(jen v zařízení, kde konflikt vznikl)' : '(příliš dlouhé pro seznam)') : c.kind === 'image' ? '(obrázek)' : s === '' ? '(smazáno)' : s;
      const otherMissing = c.other === undefined && (!!c.onDevice || !!c.cut);
      const mineMissing = c.kept === undefined && (!!c.onDevice || !!c.cut);
      dl.append(h('dt', 'cf-mine-k', 'Moje verze'), h('dd', 'cf-mine', show(v.mine, mineMissing)), h('dt', 'cf-other-k', 'Druhá verze'), h('dd', 'cf-other', show(v.other, otherMissing)));
      li.append(dl);
      if (v.why) li.append(h('p', 'cf-note', v.why));
    }

    if (c.state === 'open' && !ro) {
      const acts = h('div', 'cf-actions');
      const act = (label: string, how: 'kept' | 'other' | 'done', primary = false) => {
        const b = h('button', `btn${primary ? ' primary' : ''}`, label);
        b.type = 'button';
        b.addEventListener('click', () => {
          const index = this.indexOf(c.id);
          const why = this.host.resolve(c.id, how);
          this.live.textContent = why ?? (how === 'other' ? 'Použita druhá verze.' : how === 'kept' ? 'Ponechána moje verze.' : 'Konflikt označen jako vyřešený.');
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
          this.live.textContent = why ?? 'Značka odstraněna.';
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
      if (c.kind === 'copy') li.append(h('p', 'cf-note', 'Smazáním záznamu se soubor kopie nesmaže.'));
    }
    return li;
  }
}
