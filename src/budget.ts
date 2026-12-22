/**
 * Production budget – pure logic (testable without a browser).
 *
 * Budget lines = manual items + automatic lines from the Project Bible: every character / location
 * with a day rate is multiplied by the number of shooting days it appears in (Shooting Schedule).
 * Items marked "× natáčecí dny" take the number of shooting days as their quantity. Everything is
 * derived on the fly, so the budget follows every change of the schedule or the Bible.
 */
import { BibleEntity, BibleKind, BUDGET_CATEGORIES, BUDGET_UNITS, BudgetCategoryId, BudgetItem, BudgetUnit, Currency, Project, uid } from './types';
import { toCsv } from './csv';
import type { SceneInfo } from './scenes';
import { entityKeys, matchKey } from './bible';
import { catInfo, catOf, markedScenes } from './breakdowntags';

export interface BudgetLine {
  /** Item id, or "auto:<entityId>" for a line from the Bible. */
  id: string;
  category: BudgetCategoryId;
  description: string;
  unit: BudgetUnit;
  quantity: number;
  rate: number;
  total: number;
  note: string;
  perShootDay: boolean;
  /** Automatic line: the Bible entity and the shooting days (1-based numbers) it appears in. */
  auto?: { entityId: string; kind: BibleKind; days: number[] };
}

/** Number of shooting days in the plan. */
export const shootingDayCount = (p: Project) => p.schedule.days.length;

/**
 * Shooting days (1-based) in which an item appears: script cues, scene headings, Scene Breakdown links and its
 * marks in the script (D-171). `marked` – markedScenes, worked out once for many items.
 */
export function entityDays(e: BibleEntity, p: Project, scenes: SceneInfo[], marked = markedScenes(p, scenes)): number[] {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const keys = entityKeys(e);
  const linked = new Set(p.bible.links.filter((l) => l.entityId === e.id).map((l) => l.sceneId));
  for (const s of marked.get(e.id) ?? []) linked.add(s);
  const inScene = (s: SceneInfo) =>
    linked.has(s.id) ||
    (e.kind === 'character' ? s.characters.some((c) => keys.has(matchKey(c))) : e.kind === 'location' ? !!s.location && keys.has(matchKey(s.location)) : false);
  const days: number[] = [];
  p.schedule.days.forEach((d, i) => {
    if (d.items.some((it) => it.sceneId && byId.has(it.sceneId) && inScene(byId.get(it.sceneId)!))) days.push(i + 1);
  });
  return days;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** All budget lines in category order: automatic lines from the Bible first, then manual items. */
export function budgetLines(p: Project, scenes: SceneInfo[]): BudgetLine[] {
  const days = shootingDayCount(p);
  const auto: BudgetLine[] = [];
  const marked = markedScenes(p, scenes);
  // Every item with a day rate (D-171): its category of the breakdown says where it goes.
  for (const e of p.bible.entities) {
    if (!e.dayRate) continue;
    const d = entityDays(e, p, scenes, marked);
    auto.push({
      id: 'auto:' + e.id,
      category: catInfo(catOf(e, p.bible), p.bible)?.budget ?? 'equipment',
      description: e.name || 'Bez jména',
      unit: 'day',
      quantity: d.length,
      rate: e.dayRate,
      total: round2(d.length * e.dayRate),
      note: '',
      perShootDay: false,
      auto: { entityId: e.id, kind: e.kind, days: d },
    });
  }
  const manual: BudgetLine[] = p.budget.items.map((it) => {
    const quantity = it.perShootDay ? days : it.quantity;
    return {
      id: it.id,
      category: it.category,
      description: it.description,
      unit: it.unit,
      quantity,
      rate: it.rate,
      total: round2(quantity * it.rate),
      note: it.note,
      perShootDay: !!it.perShootDay,
    };
  });
  const order = BUDGET_CATEGORIES.map((c) => c.id);
  const all = [...auto, ...manual];
  return order.flatMap((c) => all.filter((l) => l.category === c));
}

export interface BudgetSummary {
  total: number;
  byCategory: Record<BudgetCategoryId, number>;
  shootingDays: number;
  /** Total / shooting days (0 when there are no days). */
  perDay: number;
}

export function summarize(lines: BudgetLine[], shootingDays: number): BudgetSummary {
  const byCategory = Object.fromEntries(BUDGET_CATEGORIES.map((c) => [c.id, 0])) as Record<BudgetCategoryId, number>;
  let total = 0;
  for (const l of lines) {
    byCategory[l.category] = round2(byCategory[l.category] + l.total);
    total += l.total;
  }
  total = round2(total);
  return { total, byCategory, shootingDays, perDay: shootingDays ? round2(total / shootingDays) : 0 };
}

export function newItem(category: BudgetCategoryId, extra: Partial<BudgetItem> = {}): BudgetItem {
  return { id: 'b' + uid(), category, description: '', unit: 'flat', quantity: 1, rate: 0, note: '', ...extra };
}

/** "125000" / "125 000,50" / "1 250,5 Kč" -> number (null when it isn't one). */
export function parseAmount(s: string): number | null {
  const t = s.replace(/[\s ]/g, '').replace(/(Kč|CZK|EUR|USD|€|\$)/gi, '').replace(',', '.');
  if (!t) return 0;
  if (!/^\d*\.?\d+$|^\d+\.$/.test(t)) return null;
  return Math.max(0, parseFloat(t));
}

export function formatMoney(n: number, currency: Currency, decimals = false): string {
  return new Intl.NumberFormat('cs-CZ', {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  }).format(n);
}

/** Plain number for inputs: 125000 -> "125 000", 12.5 -> "12,5". */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 2 }).format(n);
}

// ------------------------------------------------------------------ CSV (Excel)

/**
 * CSV for Excel (Czech locale, csv.ts: formulas never run – D-124).
 * Lines, category subtotals, total and average per shooting day.
 */
export function budgetCsv(lines: BudgetLine[], sum: BudgetSummary, currency: Currency, title: string): string {
  const rows: (string | number)[][] = [];
  rows.push([`Rozpočet: ${title || 'Bez názvu'}`]);
  rows.push([`Měna: ${currency}`, `Natáčecí dny: ${sum.shootingDays}`]);
  rows.push([]);
  rows.push(['Kategorie', 'Položka', 'Jednotka', 'Množství', 'Sazba', 'Celkem', 'Zdroj', 'Poznámka']);
  for (const c of BUDGET_CATEGORIES) {
    const ls = lines.filter((l) => l.category === c.id);
    if (!ls.length) continue;
    for (const l of ls) {
      const source = l.auto ? `Bible – denní sazba × dny (${l.auto.days.join(', ') || 'žádný'})` : l.perShootDay ? '× natáčecí dny' : 'ručně';
      rows.push([c.name, l.description, BUDGET_UNITS[l.unit], l.quantity, l.rate, l.total, source, l.note]);
    }
    rows.push([c.name, 'Mezisoučet', '', '', '', sum.byCategory[c.id], '', '']);
  }
  rows.push([]);
  rows.push(['', 'CELKOVÝ ROZPOČET', '', '', '', sum.total, '', '']);
  rows.push(['', 'Průměr na natáčecí den', '', sum.shootingDays, '', sum.perDay, '', '']);
  return toCsv(rows);
}
