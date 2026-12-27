/**
 * The dialog „Statistiky scénáře“ (#181, D-124): tabs Přehled · Postavy · Místa · Denní doba · Scény,
 * tables sorted by a click on a column header, the whole overview exported as CSV (Excel).
 */
import { openModal } from './focusreturn';
import { formatRuntime } from './paginate';
import { formatEighths } from './schedule';
import { percent, placeCount, statsCsv, type ScriptStats } from './scriptstats';
import { stripInvisible } from './shorttext';
import { reveal, type RevealTarget } from './navigate';
import type { WorkspaceId } from './workspaces';

export interface StatsHost {
  /** Fresh numbers of the open script. */
  data(): { stats: ScriptStats; title: string };
  /** Saves / downloads the CSV. */
  save(name: string, text: string): Promise<void>;
  /** The Bible entry of a character / place named in the script (null = not in the Bible). */
  entity?(kind: 'character' | 'location', name: string): string | null;
}

/** Rows drawn per table (the CSV has all). */
export const ROW_MAX = 500;

type TabId = 'overview' | 'characters' | 'locations' | 'times' | 'scenes';
const TABS: { id: TabId; label: string }[] = [
  { id: 'overview', label: 'Přehled' },
  { id: 'characters', label: 'Postavy' },
  { id: 'locations', label: 'Místa' },
  { id: 'times', label: 'Denní doba' },
  { id: 'scenes', label: 'Scény' },
];

interface Col<T> {
  label: string;
  /** Sort key. */
  key(r: T): string | number;
  text(r: T): string;
  /** Right-aligned number. */
  num?: boolean;
  /** A bar under the value (share of the largest). */
  bar?: boolean;
  /** The value as a link to where the row's thing is (#193); null = plain text for this row. */
  go?(r: T): Go | null;
}

/** Where a value of the table leads: the target and the window, with its accessible name. */
interface Go {
  target: RevealTarget;
  place: WorkspaceId;
  label: string;
}

interface Sort {
  col: number;
  desc: boolean;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const nf = (n: number) => n.toLocaleString('cs-CZ');
const len = (e: number) => formatEighths(e);

export class StatsDialog {
  private tab: TabId = 'overview';
  private sort: Partial<Record<TabId, Sort>> = {};
  private stats: ScriptStats | null = null;
  private title = '';
  private busy = false;
  private tabsEl: HTMLElement;
  private panelEl: HTMLElement;
  private csvBtn: HTMLButtonElement;

  constructor(
    private dlg: HTMLDialogElement,
    private host: StatsHost,
  ) {
    this.tabsEl = dlg.querySelector<HTMLElement>('#stats-tabs')!;
    this.panelEl = dlg.querySelector<HTMLElement>('#stats-panel')!;
    this.csvBtn = dlg.querySelector<HTMLButtonElement>('#stats-csv')!;
    this.csvBtn.addEventListener('click', () => void this.exportCsv());
    this.tabsEl.addEventListener('keydown', (e) => {
      const i = TABS.findIndex((t) => t.id === this.tab);
      const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      this.select(TABS[(to + TABS.length) % TABS.length].id, true);
    });
  }

  /** A value leading elsewhere (#193): the dialog closes and the window shows it. */
  private link(text: string, go: Go): HTMLButtonElement {
    const b = h('button', 'stats-link', text);
    b.type = 'button';
    b.title = `${go.label} (šipky ↑ ↓, Home, End = jiný řádek)`;
    b.addEventListener('click', () => {
      this.dlg.close();
      reveal(go.target, go.place);
    });
    return b;
  }

  open() {
    const d = this.host.data();
    this.stats = d.stats;
    this.title = d.title;
    this.render();
    if (!this.dlg.open) openModal(this.dlg);
  }

  select(id: TabId, focus = false) {
    this.tab = id;
    this.render();
    if (focus) this.tabsEl.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus();
  }

  private render() {
    this.tabsEl.replaceChildren(
      ...TABS.map((t) => {
        const b = h('button', 'stats-tab', t.label);
        b.type = 'button';
        b.id = `stats-tab-${t.id}`;
        b.dataset.tab = t.id;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(t.id === this.tab));
        b.setAttribute('aria-controls', 'stats-panel');
        b.tabIndex = t.id === this.tab ? 0 : -1;
        b.addEventListener('click', () => this.select(t.id, true)); // the redrawn tab keeps the focus
        return b;
      }),
    );
    this.panelEl.setAttribute('aria-labelledby', `stats-tab-${this.tab}`);
    const s = this.stats;
    if (!s) return;
    switch (this.tab) {
      case 'overview':
        return this.panelEl.replaceChildren(this.overview(s));
      case 'characters':
        return this.table(
          s.characters,
          [
            { label: 'Postava', key: (r) => r.name, text: (r) => r.name, go: (r) => this.bibleGo('character', r.name) },
            { label: 'Replik', key: (r) => r.cues, text: (r) => nf(r.cues), num: true, bar: true },
            { label: 'Slov', key: (r) => r.words, text: (r) => nf(r.words), num: true },
            { label: 'Scén', key: (r) => r.scenes, text: (r) => nf(r.scenes), num: true },
            { label: 'Délka', key: (r) => r.eighths, text: (r) => len(r.eighths), num: true },
            { label: 'První scéna', key: (r) => r.first, text: (r) => r.first, num: true },
            { label: 'Poslední scéna', key: (r) => r.last, text: (r) => r.last, num: true },
          ],
          { col: 1, desc: true },
          'Ve scénáři zatím nejsou žádné postavy.',
        );
      case 'locations':
        return this.table(
          s.locations,
          [
            { label: 'Místo', key: (r) => r.name, text: (r) => r.name, go: (r) => this.bibleGo('location', r.name) },
            { label: 'Scén', key: (r) => r.scenes, text: (r) => nf(r.scenes), num: true },
            { label: 'Délka', key: (r) => r.eighths, text: (r) => len(r.eighths), num: true, bar: true },
            { label: 'INT/EXT', key: (r) => r.settings.join(', '), text: (r) => r.settings.join(', ') },
            { label: 'Denní doby', key: (r) => r.times.join(', '), text: (r) => r.times.join(', ') },
          ],
          { col: 2, desc: true },
          'Ve scénáři zatím nejsou žádné scény.',
        );
      case 'times':
        return this.table(
          s.times,
          [
            { label: 'Denní doba', key: (r) => r.time, text: (r) => r.time },
            { label: 'Scén', key: (r) => r.scenes, text: (r) => nf(r.scenes), num: true },
            { label: 'Délka', key: (r) => r.eighths, text: (r) => len(r.eighths), num: true, bar: true },
          ],
          { col: 2, desc: true },
          'Ve scénáři zatím nejsou žádné scény.',
        );
      case 'scenes': {
        const order = new Map(s.sceneRows.map((r, i) => [r, i]));
        return this.table(
          s.sceneRows,
          [
            { label: 'Číslo', key: (r) => order.get(r) ?? 0, text: (r) => r.label },
            { label: 'Záhlaví', key: (r) => r.heading, text: (r) => r.heading, go: (r) => ({ target: { kind: 'scene', id: r.id }, place: 'editor', label: 'Otevřít ve scénáři' }) },
            { label: 'Délka', key: (r) => r.eighths, text: (r) => len(r.eighths), num: true, bar: true },
            { label: 'Slov', key: (r) => r.words, text: (r) => nf(r.words), num: true },
            { label: 'Dialog', key: (r) => r.dialogue, text: (r) => percent(r.dialogue), num: true },
            { label: 'Postavy', key: (r) => r.characters.join(', '), text: (r) => r.characters.join(', ') },
          ],
          { col: 2, desc: true },
          'Ve scénáři zatím nejsou žádné scény.',
        );
      }
    }
  }

  private bibleGo(kind: 'character' | 'location', name: string): Go | null {
    const id = this.host.entity?.(kind, name);
    return id ? { target: { kind: 'entity', id }, place: 'bible', label: 'Otevřít v Bibli' } : null;
  }

  private overview(s: ScriptStats): HTMLElement {
    const tiles: [string, string][] = [
      ['Stran', nf(s.pages)],
      ['Odhad stopáže', formatRuntime(s.minutes)],
      ['Scén', nf(s.scenes)],
      ['Slov', nf(s.words)],
      ['Postav', nf(s.characters.length)],
      ['Replik', nf(s.cues)],
      ['Slov v dialogu', nf(s.dialogueWords)],
      ['Slov v akci', nf(s.actionWords)],
      ['Podíl dialogu', percent(s.dialogueShare)],
      ['Míst', nf(placeCount(s))],
      ['Scén INT', nf(s.settings.INT)],
      ['Scén EXT', nf(s.settings.EXT)],
      ['Scén INT/EXT', nf(s.settings['INT/EXT'])],
    ];
    if (s.settings.jiné) tiles.push(['Scén jiných', nf(s.settings.jiné)]);
    // Shots and act breaks (#297) only when the script has them.
    if (s.shots) tiles.push(['Záběrů', nf(s.shots)]);
    if (s.acts) tiles.push(['Aktů', nf(s.acts)]);
    const box = h('div', 'stats-summary');
    for (const [k, v] of tiles) {
      const d = h('div', 'stat');
      d.append(h('strong', '', v), h('span', '', k));
      box.append(d);
    }
    return box;
  }

  private table<T>(rows: T[], cols: Col<T>[], def: Sort, empty: string) {
    if (!rows.length) {
      this.panelEl.replaceChildren(h('p', 'muted', empty));
      return;
    }
    const tab = this.tab;
    const sort = this.sort[tab] ?? def;
    const c = cols[sort.col];
    const sorted = [...rows].sort((a, b) => {
      const x = c.key(a);
      const y = c.key(b);
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'cs', { numeric: true });
      return sort.desc ? -r : r;
    });
    const shown = sorted.slice(0, ROW_MAX);
    const table = h('table', 'stats-table');
    const head = h('tr');
    cols.forEach((col, i) => {
      const th = h('th');
      th.scope = 'col';
      if (col.num) th.className = 'num';
      th.setAttribute('aria-sort', i === sort.col ? (sort.desc ? 'descending' : 'ascending') : 'none');
      const b = h('button', 'stats-sort', col.label);
      b.type = 'button';
      if (i === sort.col) b.append(h('span', 'stats-arrow', sort.desc ? ' ↓' : ' ↑'));
      b.addEventListener('click', () => {
        // The same column again: the other direction; another one: numbers from the largest, text A–Z.
        const numeric = typeof col.key(rows[0]) === 'number' && i !== 0;
        this.sort[tab] = i === sort.col ? { col: i, desc: !sort.desc } : { col: i, desc: numeric };
        this.render();
        this.panelEl.querySelectorAll<HTMLButtonElement>('.stats-sort')[i]?.focus();
      });
      th.append(b);
      head.append(th);
    });
    const thead = h('thead');
    thead.append(head);
    const barCol = cols.find((x) => x.bar);
    const max = rows.reduce((m, r) => Math.max(m, Number(barCol?.key(r) ?? 0)), 1);
    const body = h('tbody');
    for (const r of shown) {
      const tr = h('tr');
      for (const col of cols) {
        const td = h('td', col.num ? 'num' : '');
        if (col.bar) {
          const bar = h('span', 'stat-bar');
          bar.style.width = `${(Number(col.key(r)) / max) * 100}%`;
          td.append(bar);
        }
        const go = col.go?.(r);
        if (go) td.append(this.link(col.text(r), go));
        else td.append(document.createTextNode(col.text(r)));
        tr.append(td);
      }
      body.append(tr);
    }
    rovingLinks(body);
    table.append(thead, body);
    const wrap = h('div', 'table-wrap');
    wrap.append(table);
    const parts: HTMLElement[] = [wrap];
    if (sorted.length > shown.length) parts.push(h('p', 'muted small', `Zobrazeno prvních ${nf(ROW_MAX)} z ${nf(sorted.length)} řádků – všechny jsou v exportu CSV.`));
    this.panelEl.replaceChildren(...parts);
  }

  private async exportCsv() {
    if (this.busy || !this.stats) return;
    this.busy = true;
    this.csvBtn.disabled = true;
    try {
      const name = `${(stripInvisible(this.title) || 'Scénář').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim() || 'Scénář'} – statistiky.csv`;
      await this.host.save(name, statsCsv(this.stats, this.title));
    } finally {
      this.busy = false;
      this.csvBtn.disabled = false;
    }
  }
}

/**
 * The links of a table are one stop of Tab (#193): only one of them is tabbable, ↑ / ↓ move to the
 * link in the same column of the previous / next row, Home / End to the first / last row – Export
 * and Zavřít stay a few Tab presses away even with hundreds of rows.
 */
export function rovingLinks(body: HTMLElement): void {
  const links = Array.from(body.querySelectorAll<HTMLButtonElement>('.stats-link'));
  links.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
  body.addEventListener('keydown', (e) => {
    const from = (e.target as HTMLElement).closest<HTMLButtonElement>('.stats-link');
    if (!from || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const col = from.closest('td')?.cellIndex ?? 0;
    const column = links.filter((b) => b.closest('td')?.cellIndex === col);
    const i = column.indexOf(from);
    const to = e.key === 'ArrowDown' ? column[i + 1] : e.key === 'ArrowUp' ? column[i - 1] : e.key === 'Home' ? column[0] : e.key === 'End' ? column[column.length - 1] : undefined;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    if (!to) return;
    for (const b of links) b.tabIndex = b === to ? 0 : -1;
    to.focus();
  });
}
