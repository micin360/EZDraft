/**
 * Export of the shot list (#271, D-144): a table (PDF, CSV) and a storyboard (PDF, 2 × 3 frames a page).
 *
 *  - pure (testable in Node): `shotRows` (the rows of the table, by scene), `shotCsv`, `storyboardPages`
 *    (frames in pages of SB_PER_PAGE, each page with the scenes it shows);
 *  - DOM: `shotTableDocs` / `storyboardDocs` – documents for `printPages` (fixed pages, „Strana X z Y“).
 */
import type { Project, Shot } from './types';
import type { SceneInfo } from './scenes';
import { angleLabel, shotGroups, shotNumbers, shotsOf, sizeLabel } from './shots';
import { toCsv } from './csv';
import { showableImage } from './imagedata';
import type { PageDoc, PageTable } from './printpages';

/** What is exported: all scenes, or one (its id). */
export type ShotScope = { sceneId: string | null };

export interface ShotRow {
  id: string;
  /** Automatic number (12A). */
  num: string;
  name: string;
  size: string;
  angle: string;
  move: string;
  description: string;
  image?: string;
}
export interface ShotSection {
  /** „Scéna 12 – INT. KUCHYNĚ – DEN“; „Záběry bez scény“. */
  title: string;
  sceneId: string | null;
  rows: ShotRow[];
}

/** The table by scene, in the script's order (shots without a scene last); `scope` = one scene only. */
export function shotRows(p: Pick<Project, 'shots'>, scenes: readonly SceneInfo[], scope: ShotScope = { sceneId: null }): ShotSection[] {
  const shots = shotsOf(p);
  const nums = shotNumbers(shots, scenes);
  const row = (s: Shot): ShotRow => ({
    id: s.id,
    num: nums.get(s.id) ?? '',
    name: s.name,
    size: sizeLabel(s.size),
    angle: angleLabel(s.angle, true),
    move: s.move,
    description: s.description,
    ...(s.image ? { image: s.image } : {}),
  });
  return shotGroups(shots, scenes)
    .filter((g) => scope.sceneId === null || g.scene?.id === scope.sceneId)
    .map((g) => ({
      title: g.scene ? `Scéna ${g.scene.label} – ${g.scene.heading || 'bez záhlaví'}` : 'Záběry bez scény',
      sceneId: g.scene?.id ?? null,
      rows: g.shots.map(row),
    }));
}

/** The table as CSV (Excel, D-124): one row per shot with its scene. */
export function shotCsv(sections: readonly ShotSection[]): string {
  const rows: (string | number)[][] = [['Scéna', 'Záběr', 'Název', 'Velikost', 'Úhel', 'Pohyb', 'Popis', 'Obrázek']];
  for (const s of sections) for (const r of s.rows) rows.push([s.title, r.num, r.name, r.size, r.angle, r.move, r.description, r.image ? 'ano' : '']);
  return toCsv(rows);
}

/** Frames a storyboard page has (2 columns × 3 rows). */
export const SB_PER_PAGE = 6;

export interface StoryboardPage {
  /** Titles of the scenes whose frames are on the page (in order). */
  scenes: string[];
  frames: ShotRow[];
}

/** Frames in pages: they run on (a scene doesn't start a page); every page names its scenes. */
export function storyboardPages(sections: readonly ShotSection[], perPage = SB_PER_PAGE): StoryboardPage[] {
  const pages: StoryboardPage[] = [];
  for (const s of sections) {
    for (const r of s.rows) {
      let pg = pages[pages.length - 1];
      if (!pg || pg.frames.length >= perPage) pages.push((pg = { scenes: [], frames: [] }));
      pg.frames.push(r);
      if (pg.scenes[pg.scenes.length - 1] !== s.title) pg.scenes.push(s.title);
    }
  }
  return pages;
}

/** The line of facts of a shot: „MS · Úroveň očí · švenk“. */
export const shotFacts = (r: Pick<ShotRow, 'size' | 'angle' | 'move'>) => [r.size, r.angle, r.move].filter(Boolean).join(' · ');

// ------------------------------------------------------------------ DOM (print)

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function header(title: string, kind: string, facts: [string, string][]): HTMLElement {
  const first = el('header', 'sr-head');
  const top = el('div', 'sr-head-top');
  const left = el('div');
  left.append(el('div', 'sr-project', title), el('div', 'sr-kind', kind));
  top.append(left);
  const f = el('div', 'sr-facts');
  for (const [k, v] of facts) {
    const x = el('div', 'sr-fact');
    x.append(el('span', 'sr-fact-k', k), el('span', 'sr-fact-v', v));
    f.append(x);
  }
  first.append(top, f);
  return first;
}

function thumb(src: string | undefined, cls: string): HTMLElement {
  const box = el('div', cls);
  if (showableImage(src)) {
    const img = el('img');
    img.src = src;
    img.alt = '';
    box.append(img);
  } else box.classList.add('empty');
  return box;
}

const count = (n: number) => `${n} ${n === 1 ? 'záběr' : n >= 2 && n <= 4 ? 'záběry' : 'záběrů'}`;

/** The table of shots: one table per scene, the header row repeated on every page. */
export function shotTableDocs(projectTitle: string, sections: readonly ShotSection[]): PageDoc[] {
  const title = projectTitle || 'Bez názvu';
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const first = header(title, 'Shot list – seznam záběrů', [
    ['Scén', String(sections.filter((s) => s.sceneId).length)],
    ['Záběrů', String(total)],
  ]);
  const cont = () => {
    const c = el('header', 'sr-head sr-head-cont');
    c.append(el('span', 'sr-project', title), el('span', '', 'Shot list – pokračování'));
    return c;
  };
  const withImages = sections.some((s) => s.rows.some((r) => r.image));
  const blocks: PageTable[] = sections.map((s) => ({
    title: `${s.title} (${count(s.rows.length)})`,
    columns: [
      { label: 'Záběr', cls: 'c-snum' },
      ...(withImages ? [{ label: 'Náhled', cls: 'c-sthumb' }] : []),
      { label: 'Název a popis', cls: 'c-sdesc' },
      { label: 'Velikost', cls: 'c-ssize' },
      { label: 'Úhel', cls: 'c-sangle' },
      { label: 'Pohyb', cls: 'c-smove' },
    ],
    rows: s.rows.map((r) => {
      const tr = el('tr', 'sr-row');
      tr.append(el('td', 'c-snum', r.num));
      if (withImages) {
        const td = el('td', 'c-sthumb');
        if (r.image) td.append(thumb(r.image, 'sb-thumb'));
        tr.append(td);
      }
      const d = el('td', 'c-sdesc');
      if (r.name) d.append(el('strong', '', r.name));
      if (r.description) d.append(el('div', 'sb-desc', r.description));
      tr.append(d, el('td', 'c-ssize', r.size), el('td', 'c-sangle', r.angle), el('td', 'c-smove', r.move));
      return tr;
    }),
  }));
  return [{ first, cont, blocks }];
}

/** The storyboard: a grid of 2 × 3 frames on every page (image, number and name, facts, description). */
export function storyboardDocs(projectTitle: string, sections: readonly ShotSection[]): PageDoc[] {
  const title = projectTitle || 'Bez názvu';
  const pages = storyboardPages(sections);
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const first = header(title, 'Storyboard', [
    ['Scén', String(sections.filter((s) => s.sceneId).length)],
    ['Záběrů', String(total)],
  ]);
  const cont = () => {
    const c = el('header', 'sr-head sr-head-cont');
    c.append(el('span', 'sr-project', title), el('span', '', 'Storyboard – pokračování'));
    return c;
  };
  const blocks = pages.map((pg) => {
    const page = el('div', 'sb-page');
    page.append(el('div', 'sb-scenes', pg.scenes.join(' · ')));
    const grid = el('div', 'sb-grid');
    for (const r of pg.frames) {
      const f = el('figure', 'sb-frame');
      f.append(thumb(r.image, 'sb-img'));
      const cap = el('figcaption', 'sb-cap');
      const head = el('div', 'sb-head');
      head.append(el('strong', 'sb-num', r.num));
      if (r.name) head.append(el('span', 'sb-name', r.name));
      cap.append(head);
      const facts = shotFacts(r);
      if (facts) cap.append(el('div', 'sb-facts', facts));
      if (r.description) cap.append(el('div', 'sb-desc', r.description));
      f.append(cap);
      grid.append(f);
    }
    page.append(grid);
    return page;
  });
  return [{ first, cont, blocks }];
}
