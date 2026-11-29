/**
 * The panel „Konflikty sloučení“ (D-064): the project's conflict list, filterable, each record with
 * its place in words, my version and the other one; a click goes to the place; „Ponechat moji“ /
 * „Použít druhou“ resolve it (the host applies the change as one undoable step).
 */
import { markerRange, placeLabel, viewConflict } from './conflicts';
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
  showPanel(open: boolean): void;
  /** Number of open records changed (status bar). */
  count(open: number): void;
  readOnly(): boolean;
}

type Filter = 'open' | 'resolved' | 'all';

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
    const close = h('button', 'btn icon cf-close', '×');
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
    this.list = h('ul', 'cf-list');
    p.append(head, filters, this.live, this.list);
    p.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.open(false);
      }
    });
  }

  /** After an action: the focus stays in the panel (the list was rebuilt). */
  private keepFocus() {
    if (!this.isOpen) return;
    const first = this.list.querySelector<HTMLElement>('button') ?? this.host.panel.querySelector<HTMLElement>('.cf-close');
    first?.focus();
  }

  toggle() {
    this.open(!this.isOpen);
  }

  open(open: boolean, filter?: Filter) {
    if (open && !this.isOpen) this.opener = document.activeElement as HTMLElement | null;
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
    const all = (p.mergeConflicts ?? []).filter((c) => c.state !== 'gone');
    const open = all.filter((c) => c.state === 'open').length;
    const done = all.length - open;
    const form = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
    this.countEl.textContent = `${open} ${form(open, 'otevřený', 'otevřené', 'otevřených')} · ${done} ${form(done, 'vyřešený', 'vyřešené', 'vyřešených')}`;
    for (const [f, b] of this.chips) b.setAttribute('aria-pressed', String(f === this.filter));
    const items = visibleConflicts(p, this.filter);
    this.list.replaceChildren();
    if (!items.length) {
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
    const go = h('button', 'cf-go');
    go.type = 'button';
    const kind = c.kind === 'text' ? 'Text' : c.kind === 'image' ? 'Obrázek' : c.kind === 'copy' ? 'Kopie' : c.kind === 'summary' ? 'Souhrn' : 'Hodnota';
    go.append(h('span', 'cf-kind', kind), h('span', 'cf-place', placeLabel(p, c)));
    const meta = [whenText(c.at), c.by].filter(Boolean).join(' · ');
    if (meta) go.append(h('span', 'cf-meta', meta));
    go.addEventListener('click', () => this.host.goTo(c));
    li.append(go);

    if (c.kind === 'copy') {
      li.append(h('p', 'cf-note', c.copy?.src === 'shared' ? 'Kopie je uložená v zařízení, kde sloučení proběhlo (Dokumenty › AIDraft).' : 'Kopie je uložená na Google Disku vedle projektu.'));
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
          const why = this.host.resolve(c.id, how);
          this.live.textContent = why ?? (how === 'other' ? 'Použita druhá verze.' : 'Konflikt vyřešen.');
          this.refresh();
          this.keepFocus();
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
      // Undo brought the marker back: offer to remove it (the record stays resolved, D-062).
      if (!ro && c.kind === 'text' && markerRange(p, c)) {
        li.append(h('p', 'cf-note', 'Značka je zase v textu (např. po Zpět).'));
        const b = h('button', 'btn', 'Odstranit značku');
        b.type = 'button';
        b.addEventListener('click', () => {
          const why = this.host.removeMarker(c.id);
          this.live.textContent = why ?? 'Značka odstraněna.';
          this.refresh();
          this.keepFocus();
        });
        const acts = h('div', 'cf-actions');
        acts.append(b);
        li.append(acts);
      }
    }
    return li;
  }
}
