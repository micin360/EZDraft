/**
 * The breakdown sheet (#349, D-171): per scene its heading, length, shooting days and the items by category.
 *
 *  - pure (testable in Node): `breakdownSheets` (one sheet per scene, the whole script or one scene),
 *    `breakdownCsv` (one row per item, for Excel);
 *  - DOM: `breakdownDocs` – documents for `printPages` (fixed pages, „Strana X z Y“).
 */
import type { Project } from './types';
import { isOmittedScene, type SceneInfo } from './scenes';
import { findByName, titleCase } from './bible';
import { allCats, sceneItems } from './breakdowntags';
import { toCsv } from './csv';
import type { PageDoc, PageTable } from './printpages';

export interface SheetCat {
  id: string;
  label: string;
  /** Names of the items (with „(ve scénáři)“ never – the sheet lists what the scene needs). */
  names: string[];
}

export interface BreakdownSheet {
  sceneId: string;
  /** The scene's number. */
  label: string;
  heading: string;
  synopsis: string;
  /** Shooting days (1-based numbers) the scene is planned on. */
  days: number[];
  cats: SheetCat[];
  /** An omitted scene (#355, D-173): listed, nothing to prepare. */
  omitted?: true;
}

/** Sheets of all scenes in the script's order, or of one (`sceneId`). */
export function breakdownSheets(p: Pick<Project, 'blocks' | 'bible' | 'schedule'>, scenes: readonly SceneInfo[], sceneId: string | null = null): BreakdownSheet[] {
  const order = allCats(p.bible);
  return scenes
    .filter((s) => sceneId === null || s.id === sceneId)
    .map((s) => {
      const omitted = isOmittedScene(p.blocks, s);
      const items = omitted ? [] : sceneItems(p, s);
      // The cues' characters and the heading's place even when they are not in the Bible yet (as the schedule).
      const extra = new Map<string, string[]>();
      if (!omitted) {
        for (const c of s.characters) if (!findByName(p.bible, 'character', c)) (extra.get('cast') ?? extra.set('cast', []).get('cast')!).push(titleCase(c));
        if (s.location && !findByName(p.bible, 'location', s.location)) extra.set('location', [titleCase(s.location)]);
      }
      const cats: SheetCat[] = [];
      for (const c of order) {
        const names = [...items.filter((i) => i.cat === c.id).map((i) => i.entity.name || 'Bez jména')];
        for (const n of extra.get(c.id) ?? []) if (!names.includes(n)) names.push(n);
        if (names.length) cats.push({ id: c.id, label: c.label, names });
      }
      const days: number[] = [];
      p.schedule.days.forEach((d, i) => {
        if (d.items.some((it) => it.sceneId === s.id)) days.push(i + 1);
      });
      return { sceneId: s.id, label: s.label, heading: s.heading, synopsis: s.synopsis ?? '', days, cats, ...(omitted ? { omitted: true as const } : {}) };
    });
}

/** The sheets as CSV (Excel, D-124): one row per item – scene, heading, category, item. */
export function breakdownCsv(sheets: readonly BreakdownSheet[]): string {
  const rows: (string | number)[][] = [['Scéna', 'Záhlaví', 'Natáčecí dny', 'Kategorie', 'Položka']];
  for (const s of sheets) {
    const days = s.days.join(', ');
    if (!s.cats.length) rows.push([s.label, s.heading, days, '', s.omitted ? 'vypuštěná scéna' : '']);
    for (const c of s.cats) for (const n of c.names) rows.push([s.label, s.heading, days, c.label, n]);
  }
  return toCsv(rows);
}

// ------------------------------------------------------------------ DOM (print)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The sheets for print: one table per scene (category | items), the header row repeated on every page. */
export function breakdownDocs(projectTitle: string, sheets: readonly BreakdownSheet[]): PageDoc[] {
  const title = projectTitle || 'Bez názvu';
  const first = el('header', 'sr-head');
  const top = el('div', 'sr-head-top');
  const left = el('div');
  left.append(el('div', 'sr-project', title), el('div', 'sr-kind', 'Rozpis scén – breakdown sheet'));
  top.append(left);
  const facts = el('div', 'sr-facts');
  const fact = (k: string, v: string) => {
    const x = el('div', 'sr-fact');
    x.append(el('span', 'sr-fact-k', k), el('span', 'sr-fact-v', v));
    facts.append(x);
  };
  fact('Scén', String(sheets.length));
  fact('Položek', String(new Set(sheets.flatMap((s) => s.cats.flatMap((c) => c.names.map((n) => `${c.id}\n${n}`)))).size));
  first.append(top, facts);
  const cont = () => {
    const c = el('header', 'sr-head sr-head-cont');
    c.append(el('span', 'sr-project', title), el('span', '', 'Rozpis scén – pokračování'));
    return c;
  };
  const blocks: PageTable[] = sheets.map((s) => {
    const days = s.days.length ? ` · natáčecí ${s.days.length === 1 ? 'den' : 'dny'} ${s.days.join(', ')}` : '';
    const rows = s.cats.map((c) => {
      const tr = el('tr', 'sr-row');
      tr.append(el('td', 'c-bdcat', c.label), el('td', 'c-bditems', c.names.join(', ')));
      return tr;
    });
    if (!rows.length) {
      const tr = el('tr', 'sr-row');
      tr.append(el('td', 'c-bdcat', '—'), el('td', 'c-bditems', s.omitted ? 'Vypuštěná scéna – nic k přípravě.' : 'Nic rozepsáno.'));
      rows.push(tr);
    }
    if (s.synopsis) {
      const tr = el('tr', 'sr-row');
      tr.append(el('td', 'c-bdcat', 'Synopse'), el('td', 'c-bditems', s.synopsis));
      rows.unshift(tr);
    }
    return {
      title: `Scéna ${s.label} – ${s.heading || 'bez záhlaví'}${days}`,
      columns: [
        { label: 'Kategorie', cls: 'c-bdcat' },
        { label: 'Položky', cls: 'c-bditems' },
      ],
      rows,
    };
  });
  return [{ first, cont, blocks }];
}
