/**
 * Production Budget view: KPI tiles (total, shooting days, average per day), a bar chart of costs
 * by category, and an editable table per category. Characters / locations with a day rate in the
 * Project Bible appear automatically (rate × shooting days from the Shooting Schedule).
 * Edits update the totals and the chart live; export to CSV (Excel) and PDF.
 */
import { BUDGET_CATEGORIES, BUDGET_UNITS, BudgetCategoryId, BudgetItem, BudgetUnit, CURRENCIES, Currency, Project } from './types';
import type { SceneInfo } from './scenes';
import { budgetCsv, budgetLines, BudgetLine, BudgetSummary, entityDays, formatMoney, formatNumber, newItem, parseAmount, shootingDayCount, summarize } from './budget';
import { PageDoc, PageTable, printPages } from './printpages';
import { notify, saveTextFile } from './fileio';
import { askDelete, goesOn } from './askdelete';
import { errText } from './local/access';
import { withoutMarkers } from './conflicts';
import { aroundField, typingTarget } from './focusreturn';
import { fieldPlace, followProject } from './livefield';
import { holdScroll, redrawBar, redrawKeeping } from './redraw';
import { drawnFrom } from './sameparts';
import { afterClick, focusView, LeftBehind, onceLeft } from './leftbehind';
import type { LostEdit } from './goneedit';
import { iso, stripInvisible } from './shorttext';
import { reveal } from './navigate';

export interface BudgetViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  change(): void;
  readOnly(): boolean;
  openInBible(entityId: string): void;
  openSchedule(): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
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

const pct = (part: number, total: number) => (total ? Math.round((part / total) * 1000) / 10 : 0).toLocaleString('cs-CZ');
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

/** What only holds other things: of a budget changed elsewhere just the lines and numbers that changed are new (#725). */
const PARTS = '.budget-scroll, .budget-grid, .budget-kpis, .budget-chart, .budget-bars, .budget-tables, .budget-cat, .budget-cat-head, .budget-table, tbody';

export class BudgetView {
  private visible = false;
  private pending = false;
  private tip!: HTMLElement;
  /** The bar the bubble was shown for. */
  private tipRow: HTMLElement | null = null;
  /** A row deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;

  constructor(
    private root: HTMLElement,
    private host: BudgetViewHost,
    /** Where the view's own bar goes (a slot of the app's context bar – D-088); none = above the view. */
    private bar?: HTMLElement,
  ) {
    root.classList.add('budget');
    this.left = new LeftBehind({
      root,
      items: () => root.querySelectorAll<HTMLElement>('[data-row]'),
      key: (x) => `row:${x.dataset.entity ?? x.dataset.row}`,
      // A line from the Bible without its rate only goes with the next drawing: its entry is there.
      there: (_kind, id) => this.budget.items.some((x) => x.id === id) || this.host.project().bible.entities.some((x) => x.id === id),
      project: () => this.host.project(),
      draw: () => this.render(),
      home: () => focusView(root, 'Rozpočet'),
    });
    // What waited for a field of a deleted row.
    root.addEventListener('focusout', () => setTimeout(() => this.pending && this.refresh(), 0));
  }

  private get budget() {
    return this.host.project().budget;
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.render();
  }

  /** Data changed elsewhere (schedule, Bible, sync): shown at once, what has the focus stays as it is (#696, D-246). */
  refresh() {
    if (!this.visible) return;
    this.pending = true;
    // A field just left (its `change` saves it): once the focus is where it goes (#636).
    if (onceLeft(this.root, () => this.refresh())) return;
    if (this.left.mark()) return;
    // Never under the button being pressed.
    // (Marked once more: a field gets the focus back only when a menu is closed, #763.)
    afterClick(() => this.pending && this.visible && !this.left.mark() && this.render(true));
  }

  /** „× natáčecí dny“ as the items have it now (#572): the box, and the quantity it counts – locked, or free again. */
  private syncPerDay() {
    const ro = this.host.readOnly();
    for (const it of this.budget.items) {
      const row = this.root.querySelector<HTMLElement>(`[data-row="${CSS.escape(it.id)}"]`);
      const box = row?.querySelector<HTMLInputElement>('.budget-perday input');
      const qty = row?.querySelector<HTMLInputElement>('.budget-num');
      if (!box || !qty || box.checked === !!it.perShootDay) continue;
      box.checked = !!it.perShootDay;
      if (qty === typingTarget()) continue; // being written in
      qty.disabled = ro || box.checked;
      qty.value = formatNumber(box.checked ? shootingDayCount(this.host.project()) : it.quantity);
    }
  }

  /** `print`: as exported – notes without conflict markers (D-063). */
  private compute(print = false): { lines: BudgetLine[]; sum: BudgetSummary } {
    const p = print ? withoutMarkers(this.host.project()) : this.host.project();
    const lines = budgetLines(p, this.host.scenes());
    return { lines, sum: summarize(lines, shootingDayCount(p)) };
  }

  private money(n: number) {
    return formatMoney(n, this.budget.currency);
  }

  private changed() {
    this.host.change();
    this.update();
  }

  // ------------------------------------------------------------------ render

  /** `around` = a change from elsewhere: what has the focus stays, all around it is drawn again (when it can't be, later). */
  private render(around = false) {
    this.pending = false;
    const ro = this.host.readOnly();
    const { lines, sum } = this.compute();
    const tip = this.tip;
    const scroll = holdScroll(this.root, '.budget-scroll', '[data-row], [data-cat]');

    // Top bar
    const top = h('div', 'budget-top');
    // In the context bar the workspace name is in the switcher (D-088).
    if (!this.bar) top.append(h('strong', 'sched-title', 'Rozpočet produkce'), h('span', 'spacer'));
    const curLabel = h('label', 'budget-cur');
    curLabel.append('Měna ');
    const cur = h('select', 'bible-input');
    for (const c of CURRENCIES) cur.append(new Option(c, c, false, c === this.budget.currency));
    cur.disabled = ro;
    cur.addEventListener('change', () => {
      this.budget.currency = cur.value as Currency;
      this.host.change();
      this.render();
    });
    curLabel.append(cur);
    const csv = btn('btn', 'Export CSV / Excel', 'Uložit rozpočet jako CSV (otevře se v Excelu)');
    csv.addEventListener('click', () => void this.exportCsv());
    const pdf = btn('btn', 'Export PDF', 'Rozpočet do PDF – systémový tisk → Uložit jako PDF (Ctrl+P)');
    pdf.addEventListener('click', () => void this.exportPdf());
    top.append(curLabel, csv, pdf);

    // KPI tiles
    const kpis = h('div', 'budget-kpis');
    const tile = (label: string, key: string, hero = false) => {
      const t = h('div', 'budget-kpi' + (hero ? ' hero' : ''));
      t.append(h('span', 'budget-kpi-k', label), h('span', 'budget-kpi-v'));
      t.querySelector('.budget-kpi-v')!.setAttribute('data-kpi', key);
      kpis.append(t);
    };
    tile('Celkový rozpočet', 'total', true);
    tile('Natáčecí dny', 'days');
    tile('Průměr na natáčecí den', 'perDay');
    tile('Položky', 'count');

    // Chart
    const chart = h('section', 'budget-card budget-chart');
    chart.append(h('h3', 'budget-card-title', 'Náklady podle kategorií'));
    const bars = h('div', 'budget-bars');
    bars.setAttribute('role', 'img');
    chart.append(bars);
    this.tip = h('div', 'budget-tip');
    this.tip.hidden = true;
    chart.append(this.tip);

    // Tables
    const tables = h('div', 'budget-tables');
    for (const c of BUDGET_CATEGORIES) tables.append(this.categoryEl(c.id, c.name, c.hint, lines.filter((l) => l.category === c.id), ro));

    const note = h('p', 'muted small budget-note');
    note.textContent =
      'Postavy a lokace s denní sazbou v Bibli se do rozpočtu přidají samy: sazba × počet natáčecích dnů, ve kterých se objeví. Položky s volbou „× dny“ berou počet všech natáčecích dnů. Vše se přepočítá při každé změně natáčecího plánu.';

    const scrollEl = h('div', 'budget-scroll');
    const grid = h('div', 'budget-grid');
    grid.append(kpis, chart);
    scrollEl.append(grid, tables, note);
    const fresh = h('div');
    fresh.append(...(this.bar ? [scrollEl] : [top, scrollEl]));
    const home = () => focusView(this.root, 'Rozpočet');
    if (around) {
      if (this.bar) redrawBar(this.bar, top, home);
      this.paintNumbers(lines, sum, fresh); // (first: a line of the same total is the same line)
      this.pending = !redrawKeeping(this.root, fresh, home, PARTS);
      this.tip = this.root.querySelector<HTMLElement>('.budget-tip')!;
      // Shown for a bar that stayed: the pointer is still on it.
      if (tip !== this.tip && !tip.hidden && this.tipRow?.isConnected) {
        this.tip.replaceWith(tip);
        this.tip = tip;
      }
      if (this.pending) {
        this.syncPerDay();
        this.paintNumbers(lines, sum);
      }
    } else {
      this.bar?.replaceChildren(...Array.from(top.childNodes));
      this.root.replaceChildren(...fresh.childNodes);
      this.paintNumbers(lines, sum); // (before the place: the chart has its height)
    }
    this.root.classList.toggle('read-only', ro);
    scroll();
  }

  /** Recomputes and patches totals, KPIs and the chart without touching the inputs. */
  private update() {
    const { lines, sum } = this.compute();
    this.paintNumbers(lines, sum);
  }

  private paintNumbers(lines: BudgetLine[], sum: BudgetSummary, root: Element = this.root) {
    const set = (sel: string, text: string) => root.querySelectorAll(sel).forEach((e) => (e.textContent = text));
    set('[data-kpi="total"]', this.money(sum.total));
    set('[data-kpi="days"]', String(sum.shootingDays));
    set('[data-kpi="perDay"]', sum.shootingDays ? this.money(sum.perDay) : '—');
    set('[data-kpi="count"]', String(lines.length));
    const totals = new Map(lines.map((l) => [l.id, l.total]));
    for (const e of root.querySelectorAll<HTMLElement>('[data-total]')) {
      const n = totals.get(e.dataset.total!);
      if (n !== undefined) e.textContent = this.money(n);
    }
    for (const c of BUDGET_CATEGORIES) set(`[data-subtotal="${c.id}"]`, this.money(sum.byCategory[c.id]));
    this.paintChart(lines, sum, root);
  }

  private paintChart(lines: BudgetLine[], sum: BudgetSummary, root: Element) {
    const bars = root.querySelector<HTMLElement>('.budget-bars');
    if (!bars) return;
    const max = Math.max(...BUDGET_CATEGORIES.map((c) => sum.byCategory[c.id]), 0);
    bars.setAttribute('aria-label', 'Náklady podle kategorií: ' + BUDGET_CATEGORIES.map((c) => `${c.name} ${this.money(sum.byCategory[c.id])}`).join(', '));
    bars.replaceChildren(
      ...BUDGET_CATEGORIES.map((c) => {
        const v = sum.byCategory[c.id];
        const row = h('div', 'budget-bar-row');
        const track = h('div', 'budget-bar-track');
        const bar = h('div', 'budget-bar');
        bar.style.width = max ? `${(v / max) * 100}%` : '0';
        if (!v) bar.classList.add('zero');
        track.append(bar);
        row.append(h('span', 'budget-bar-label', c.name), track, h('span', 'budget-bar-value', v ? `${this.money(v)} · ${pct(v, sum.total)} %` : '—'));
        const n = lines.filter((l) => l.category === c.id).length;
        drawnFrom(row, [c.id, v, sum.total, n, this.budget.currency]);
        row.addEventListener('pointerenter', () => this.showTip(row, `${c.name}`, `${this.money(v)} · ${pct(v, sum.total)} % rozpočtu · ${plural(n, 'položka', 'položky', 'položek')}`));
        row.addEventListener('pointerleave', () => (this.tip.hidden = true));
        row.addEventListener('click', () => this.root.querySelector(`[data-cat="${c.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        return row;
      }),
    );
    if (!sum.total) bars.append(h('p', 'muted small', 'Zatím žádné náklady. Přidejte položky níže nebo denní sazby postavám a lokacím v Bibli.'));
  }

  private showTip(row: HTMLElement, title: string, text: string) {
    this.tipRow = row;
    const card = row.closest('.budget-card') as HTMLElement;
    const r = row.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    this.tip.replaceChildren(h('strong', '', title), h('div', '', text));
    this.tip.hidden = false;
    this.tip.style.top = `${r.top - cr.top - 6}px`;
    this.tip.style.left = `${Math.min(r.left - cr.left + 160, cr.width - 260)}px`;
  }

  // ------------------------------------------------------------------ tables

  /**
   * Edits an item as the project has it now (#572, as the Natáčení in #564): a collaborator's edit replaces the
   * budget while the table is still being written (the re-render waits) – never the object of the last render,
   * which nothing saves any more. False = deleted meanwhile, nothing written.
   */
  private editItem(id: string, f: (it: BudgetItem) => void): boolean {
    const it = this.budget.items.find((x) => x.id === id);
    if (!it) return false; // what was typed is kept when the field is left (`lost`, #571)
    f(it);
    return true;
  }

  private categoryEl(cat: BudgetCategoryId, name: string, hint: string, lines: BudgetLine[], ro: boolean): HTMLElement {
    const sec = h('section', 'budget-card budget-cat');
    sec.dataset.cat = cat;
    const head = h('div', 'budget-cat-head');
    const titles = h('div');
    titles.append(h('h3', 'budget-card-title', name), h('span', 'muted small', hint));
    head.append(titles, h('span', 'spacer'));
    const subtotal = h('strong', 'budget-subtotal');
    subtotal.dataset.subtotal = cat;
    head.append(subtotal);
    if (!ro) {
      const add = btn('btn small-btn', '+ Položka', `Přidat položku do kategorie ${name}`);
      add.addEventListener('click', () => {
        const it = newItem(cat, cat === 'crew' || cat === 'wardrobe' || cat === 'equipment' ? { unit: 'day', perShootDay: true } : {});
        this.budget.items.push(it);
        this.host.change();
        this.render();
        requestAnimationFrame(() => this.root.querySelector<HTMLInputElement>(`[data-row="${it.id}"] .budget-desc`)?.focus());
      });
      head.append(add);
    }
    sec.append(head);

    if (!lines.length) {
      sec.append(h('p', 'muted small budget-empty', cat === 'cast' ? 'Zatím nic. Herce sem dostanete i denní sazbou postavy v Bibli.' : cat === 'locations' ? 'Zatím nic. Lokace sem dostanete i denní sazbou lokace v Bibli.' : 'Zatím žádné položky.'));
      return sec;
    }
    const table = h('table', 'budget-table');
    const hr = h('tr');
    for (const [t, cls] of [
      ['Položka', 'c-item'],
      ['Jednotka', 'c-unit'],
      ['Množství', 'c-qty'],
      ['Sazba', 'c-rate'],
      ['Celkem', 'c-sum'],
      ['', 'c-act'],
    ])
      hr.append(h('th', cls, t));
    table.createTHead().append(hr);
    const tb = table.createTBody();
    for (const l of lines) tb.append(l.auto ? this.autoRow(l, ro) : this.itemRow(l, ro));
    sec.append(table);
    return sec;
  }

  private numInput(value: number, label: string, ro: boolean, onValue: (n: number) => void, now: () => number | undefined, was: [col: string, item: { id: string }, field: string]): HTMLInputElement {
    const inp = h('input', 'bible-input budget-num');
    // Its item deleted meanwhile: what was typed is not lost (#571) – once, when the field is left.
    inp.addEventListener('change', () => this.host.lost?.(...was, inp.value));
    inp.inputMode = 'decimal';
    inp.value = formatNumber(value);
    inp.disabled = ro;
    inp.setAttribute('aria-label', label);
    inp.addEventListener('input', () => {
      const n = parseAmount(inp.value);
      inp.classList.toggle('invalid', n === null);
      if (n !== null) onValue(n);
    });
    inp.addEventListener('blur', () => {
      const n = parseAmount(inp.value);
      if (n !== null) inp.value = formatNumber(n);
    });
    followProject(
      fieldPlace(inp, was[0], was[1].id, was[2]),
      () => {
        const n = now();
        return n === undefined ? undefined : formatNumber(n);
      },
      () => inp.classList.remove('invalid'),
    );
    return drawnFrom(inp, was[1]); // (`lost` compares with it)
  }

  /** Line from the Bible: name and days are read-only, the rate edits the Bible's day rate. */
  private autoRow(l: BudgetLine, ro: boolean): HTMLTableRowElement {
    const a = l.auto!;
    const tr = h('tr', 'budget-auto');
    tr.dataset.row = l.id;
    tr.dataset.entity = a.entityId;
    const item = h('td', 'c-item');
    const open = btn('budget-link', l.description, 'Otevřít v Bibli');
    open.dataset.key = 'open';
    open.addEventListener('click', () => this.host.openInBible(a.entityId));
    item.append(h('span', 'budget-badge', 'Bible'), open);
    item.append(h('div', 'muted small', a.days.length ? `${a.kind === 'character' ? 'Natáčí' : 'Natáčí se'} ve dnech ${a.days.join(', ')}` : 'Zatím v žádném natáčecím dni'));
    const qty = h('td', 'c-qty');
    const days = btn('budget-link', `${a.days.length} ${a.days.length === 1 ? 'den' : a.days.length >= 2 && a.days.length <= 4 ? 'dny' : 'dnů'}`);
    days.dataset.key = 'days';
    days.title = 'Počet natáčecích dnů – z natáčecího plánu; ukáže je v Natáčení';
    // The days themselves in the Natáčení (#193), not just the window – as the plan is now (the row
    // may have been drawn before a change of the plan).
    days.addEventListener('click', () => {
      const p = this.host.project();
      const e = p.bible.entities.find((x) => x.id === a.entityId);
      const ids = e ? entityDays(e, p, this.host.scenes()).map((n) => p.schedule.days[n - 1]?.id).filter((x): x is string => !!x) : [];
      if (ids.length) reveal({ kind: 'day', id: ids[0], more: ids.slice(1) }, 'schedule');
      else this.host.openSchedule();
    });
    qty.append(days);
    const rate = h('td', 'c-rate');
    rate.append(
      this.numInput(l.rate, `Denní sazba – ${l.description}`, ro, (n) => {
        const e = this.host.project().bible.entities.find((x) => x.id === a.entityId);
        if (!e) return;
        if (n > 0) e.dayRate = n;
        else delete e.dayRate;
        e.updatedAt = Date.now();
        this.changed();
      }, () => {
        const e = this.host.project().bible.entities.find((x) => x.id === a.entityId);
        return e && (e.dayRate ?? 0);
      }, ['bible', { id: a.entityId, name: l.description } as { id: string }, 'dayRate']),
    );
    const total = h('td', 'c-sum');
    total.dataset.total = l.id;
    const act = h('td', 'c-act');
    if (!ro) {
      const x = btn('banner-del', '×', `Odebrat denní sazbu – ${l.description}`);
      x.addEventListener('click', async () => {
        const answer = await askDelete({
          now: () => this.host.project().bible.entities.find((y) => y.id === a.entityId)?.dayRate,
          text: () => `Odebrat denní sazbu „${iso(this.host.project().bible.entities.find((y) => y.id === a.entityId)?.name || l.description)}“? Položka zmizí z rozpočtu (v Bibli zůstane).`,
          readOnly: () => this.host.readOnly(),
        });
        if (!goesOn(answer, notify)) return;
        const e = this.host.project().bible.entities.find((y) => y.id === a.entityId);
        if (e) delete e.dayRate;
        this.host.change();
        aroundField(() => this.render());
      });
      act.append(x);
    }
    tr.append(item, h('td', 'c-unit', BUDGET_UNITS.day), qty, rate, total, act);
    drawnFrom(tr, a.entityId);
    return tr;
  }

  private itemRow(l: BudgetLine, ro: boolean): HTMLTableRowElement {
    const it = this.budget.items.find((x) => x.id === l.id) as BudgetItem;
    const tr = h('tr');
    tr.dataset.row = l.id;

    const item = h('td', 'c-item');
    const desc = h('input', 'bible-input budget-desc');
    desc.value = it.description;
    desc.placeholder = 'Popis položky';
    desc.disabled = ro;
    desc.setAttribute('aria-label', 'Popis položky');
    desc.addEventListener('input', () => {
      // D-120
      if (this.editItem(l.id, (x) => (x.description = stripInvisible(desc.value)))) this.host.change();
    });
    // Entered after a collaborator's change: the item as it is now (#572).
    const now = () => this.budget.items.find((x) => x.id === l.id);
    followProject(fieldPlace(desc, 'budget', l.id, 'description'), () => now()?.description);
    desc.addEventListener('change', () => this.host.lost?.('budget', it, 'description', desc.value));
    drawnFrom(desc, it);
    item.append(desc);

    const unitTd = h('td', 'c-unit');
    const unit = h('select', 'bible-input');
    for (const [k, v] of Object.entries(BUDGET_UNITS)) unit.append(new Option(v, k, false, k === it.unit));
    unit.value = it.unit;
    unit.disabled = ro;
    unit.setAttribute('aria-label', 'Jednotka');
    unit.addEventListener('change', () => {
      let perDayOff = false;
      const ok = this.editItem(l.id, (x) => {
        x.unit = unit.value as BudgetUnit;
        perDayOff = x.unit !== 'day' && !!x.perShootDay;
        if (perDayOff) delete x.perShootDay;
      });
      if (!ok) return;
      if (perDayOff) {
        this.host.change();
        this.render();
        return;
      }
      this.changed();
    });
    followProject(fieldPlace(unit, 'budget', l.id, 'unit'), () => now()?.unit);
    unitTd.append(unit);

    const qtyTd = h('td', 'c-qty');
    const qty = this.numInput(l.quantity, 'Množství', ro || !!it.perShootDay, (n) => {
      if (this.editItem(l.id, (x) => (x.quantity = n))) this.changed();
    }, () => {
      const x = now();
      return x?.perShootDay ? shootingDayCount(this.host.project()) : x?.quantity;
    }, ['budget', it, 'quantity']);
    qtyTd.append(qty);
    if (it.unit === 'day') {
      const lab = h('label', 'budget-perday');
      const cb = h('input');
      cb.type = 'checkbox';
      cb.checked = !!it.perShootDay;
      cb.disabled = ro;
      cb.addEventListener('change', () => {
        const ok = this.editItem(l.id, (x) => {
          if (cb.checked) x.perShootDay = true;
          else {
            delete x.perShootDay;
            x.quantity = shootingDayCount(this.host.project());
          }
        });
        if (ok) this.host.change();
        this.render();
      });
      lab.append(cb, ' × natáčecí dny');
      lab.title = 'Množství = počet natáčecích dnů v plánu (přepočítá se samo)';
      qtyTd.append(lab);
    }

    const rateTd = h('td', 'c-rate');
    rateTd.append(
      this.numInput(it.rate, 'Sazba', ro, (n) => {
        if (this.editItem(l.id, (x) => (x.rate = n))) this.changed();
      }, () => now()?.rate, ['budget', it, 'rate']),
    );
    const total = h('td', 'c-sum');
    total.dataset.total = l.id;
    const act = h('td', 'c-act');
    if (!ro) {
      const x = btn('banner-del', '×', 'Smazat položku');
      x.addEventListener('click', () => {
        this.budget.items = this.budget.items.filter((y) => y.id !== l.id);
        this.host.change();
        this.render();
      });
      act.append(x);
    }
    tr.append(item, unitTd, qtyTd, rateTd, total, act);
    return tr;
  }

  // ------------------------------------------------------------------ export

  private async exportCsv() {
    const p = this.host.project();
    const { lines, sum } = this.compute(true);
    const name = `${(p.meta.title || 'Rozpočet').replace(/[\\/:*?"<>|]/g, '')} – rozpočet.csv`;
    try {
      await saveTextFile(name, budgetCsv(lines, sum, this.budget.currency, p.meta.title), { name: 'CSV (Excel)', extensions: ['csv'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${errText(e)}`);
    }
  }

  /** Report documents (also used by tests in the browser). */
  pdfDocs(): PageDoc[] {
    const p = this.host.project();
    const { lines, sum } = this.compute(true);
    const money = (n: number) => this.money(n);
    const title = p.meta.title || 'Bez názvu';

    const first = h('header', 'sr-head');
    const topRow = h('div', 'sr-head-top');
    const left = h('div');
    left.append(h('div', 'sr-project', title), h('div', 'sr-kind', 'Rozpočet produkce (Production Budget)'));
    const right = h('div', 'sr-head-right');
    const sub = h('div', 'sr-subheading', 'celkový rozpočet');
    sub.style.textTransform = 'none';
    right.append(h('div', 'sr-heading', money(sum.total)), sub);
    topRow.append(left, right);
    const facts = h('div', 'sr-facts');
    for (const [k, v] of [
      ['Celkem', money(sum.total)],
      ['Natáčecí dny', String(sum.shootingDays)],
      ['Průměr na den', sum.shootingDays ? money(sum.perDay) : '—'],
      ['Položky', String(lines.length)],
      ['Měna', this.budget.currency],
    ]) {
      const f = h('div', 'sr-fact');
      f.append(h('span', 'sr-fact-k', k), h('span', 'sr-fact-v', v));
      facts.append(f);
    }
    first.append(topRow, facts);
    const cont = () => {
      const c = h('header', 'sr-head sr-head-cont');
      c.append(h('span', 'sr-project', title), h('span', '', 'Rozpočet produkce – pokračování'));
      return c;
    };

    const row = (cells: [string, string][], cls = '') => {
      const tr = h('tr', `sr-row ${cls}`);
      for (const [t, c] of cells) tr.append(h('td', c, t));
      return tr;
    };
    const summary: PageTable = {
      title: 'Souhrn podle kategorií',
      columns: [
        { label: 'Kategorie', cls: 'c-bcat' },
        { label: 'Položek', cls: 'c-bn' },
        { label: 'Částka', cls: 'c-bsum' },
        { label: 'Podíl', cls: 'c-bshare' },
      ],
      rows: [
        ...BUDGET_CATEGORIES.map((c) =>
          row([
            [c.name, 'c-bcat'],
            [String(lines.filter((l) => l.category === c.id).length), 'c-bn'],
            [money(sum.byCategory[c.id]), 'c-bsum'],
            [`${pct(sum.byCategory[c.id], sum.total)} %`, 'c-bshare'],
          ]),
        ),
        row(
          [
            ['Celkový rozpočet', 'c-bcat'],
            [String(lines.length), 'c-bn'],
            [money(sum.total), 'c-bsum'],
            ['100 %', 'c-bshare'],
          ],
          'sr-btotal',
        ),
      ],
    };
    const blocks: (PageTable | HTMLElement)[] = [summary];
    for (const c of BUDGET_CATEGORIES) {
      const ls = lines.filter((l) => l.category === c.id);
      if (!ls.length) continue;
      blocks.push({
        title: `${c.name} – ${money(sum.byCategory[c.id])}`,
        columns: [
          { label: 'Položka', cls: 'c-bitem' },
          { label: 'Jednotka', cls: 'c-bunit' },
          { label: 'Množství', cls: 'c-bqty' },
          { label: 'Sazba', cls: 'c-brate' },
          { label: 'Celkem', cls: 'c-bsum' },
        ],
        rows: [
          ...ls.map((l) => {
            const src = l.auto ? ` (Bible, dny ${l.auto.days.join(', ') || '—'})` : l.perShootDay ? ' (× natáčecí dny)' : '';
            return row([
              [(l.description || 'Bez popisu') + src, 'c-bitem'],
              [BUDGET_UNITS[l.unit], 'c-bunit'],
              [formatNumber(l.quantity), 'c-bqty'],
              [money(l.rate), 'c-brate'],
              [money(l.total), 'c-bsum'],
            ]);
          }),
          row(
            [
              ['Mezisoučet', 'c-bitem'],
              ['', 'c-bunit'],
              ['', 'c-bqty'],
              ['', 'c-brate'],
              [money(sum.byCategory[c.id]), 'c-bsum'],
            ],
            'sr-btotal',
          ),
        ],
      });
    }
    return [{ first, cont, blocks }];
  }

  async exportPdf() {
    const p = withoutMarkers(this.host.project()); // printed without conflict markers (D-063)
    await printPages(this.pdfDocs(), {
      paper: p.pageSize === 'letter' ? 'letter' : 'a4',
      orientation: 'portrait',
      footer: `${p.meta.title || 'Bez názvu'} · Rozpočet produkce`,
      created: new Date(),
    });
  }
}
