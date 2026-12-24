/**
 * Shooting schedule print / PDF export.
 *
 *  - `buildReport` (pure, testable): turns the schedule into documents – one Daily Call Sheet per
 *    shooting day, or one Stripboard Overview of the whole plan – with header facts and table rows.
 *  - `renderReport`: lays the documents out on fixed-size pages (A4 / US Letter, portrait /
 *    landscape). Pagination is done here, not by the browser, so every page repeats the table
 *    header and the footer can say "Strana X z Y" reliably in every WebView.
 *  - `printSchedule`: renders into #print-root and opens the system print dialog ("Uložit jako PDF").
 */
import { clipText } from './shorttext';
import { pageGeometry, Project, ShootingDay, StripItem } from './types';
import { pageRules } from './paginate';
import { parseHeading, SceneInfo } from './scenes';
import { BANNER_LABELS, bankScenes, daySummary, formatEighths, formatScreenTime, SceneFacts, sceneFacts, stripCodes, stripTone, StripTone } from './schedule';

export interface ScheduleReportOptions {
  /** 'days' = Daily Call Sheet per day, 'overview' = the whole plan in one table. */
  mode: 'days' | 'overview';
  /** Days to include (null = all). */
  dayIds: string[] | null;
  paper: 'a4' | 'letter';
  orientation: 'portrait' | 'landscape';
  /** Coloured stripe by INT/EXT & day/night at the start of each scene row. */
  colors: boolean;
  /** Overview: append scenes that are not scheduled yet. */
  unscheduled: boolean;
}

export const DEFAULT_REPORT_OPTIONS: ScheduleReportOptions = {
  mode: 'days',
  dayIds: null,
  paper: 'a4',
  orientation: 'portrait',
  colors: false,
  unscheduled: false,
};

// ------------------------------------------------------------------ report data (pure)

export type Column = 'num' | 'set' | 'desc' | 'cast' | 'pages' | 'dur' | 'idx' | 'name' | 'scenes' | 'memo';

export const COLUMN_LABELS: Record<Column, string> = {
  num: 'Sc.',
  set: 'INT/EXT a lokace',
  desc: 'Popis',
  cast: 'Postavy',
  pages: 'Str.',
  dur: 'Stopáž',
  idx: '#',
  name: 'Postava',
  scenes: 'Scény',
  memo: 'Poznámka',
};

export type ReportRow =
  | { kind: 'scene'; num: string; ie: string; location: string; time: string; desc: string; cast: string; pages: string; dur: string; tone: StripTone }
  | { kind: 'banner'; label: string; text: string }
  | { kind: 'missing' }
  | { kind: 'daysep'; text: string; sub: string }
  | { kind: 'total'; text: string }
  | { kind: 'cast'; idx: string; name: string; scenes: string };

export interface ReportSection {
  title: string;
  columns: Column[];
  rows: ReportRow[];
  /** Shown instead of the table when there are no rows. */
  empty?: string;
}

export interface ReportDoc {
  kind: 'day' | 'overview';
  /** "Natáčecí den 2 z 5" / "Natáčecí plán – přehled" */
  heading: string;
  /** Date line / period. */
  subheading: string;
  /** Short label for continuation pages. */
  short: string;
  facts: [string, string][];
  notes: string;
  lines: string[];
  sections: ReportSection[];
}

export interface ReportContext {
  project: Project;
  scenes: SceneInfo[];
}

const SCENE_COLUMNS: Column[] = ['num', 'set', 'desc', 'cast', 'pages', 'dur'];

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;

export function formatLongDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  if (isNaN(+d)) return iso;
  return `${d.toLocaleDateString('cs-CZ', { weekday: 'long' })} ${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`;
}

function shortText(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? clipText(t, max - 1).trimEnd() + '…' : t;
}

function factsFor(ctx: ReportContext) {
  const byId = new Map(ctx.scenes.map((s) => [s.id, s]));
  const p = ctx.project;
  const cache = new Map<string, SceneFacts>();
  const facts = (it: StripItem): SceneFacts | null => {
    const s = it.sceneId ? byId.get(it.sceneId) : undefined;
    if (!s) return null;
    let f = cache.get(s.id);
    if (!f) cache.set(s.id, (f = sceneFacts(s, p.blocks, p.pageSize, p.bible, undefined, pageGeometry(p), pageRules(p))));
    return it.pageCountEighths && !f.omitted ? { ...f, eighths: it.pageCountEighths, std: undefined } : f;
  };
  return { byId, facts };
}

function sceneRow(s: SceneInfo, f: SceneFacts): ReportRow {
  const { ie } = stripCodes(s.heading);
  const h = parseHeading(s.heading);
  return {
    kind: 'scene',
    num: s.label,
    ie,
    // An omitted scene (#355, D-173 Q2 a).
    location: f.omitted ? 'Vypuštěno' : f.location || h.location || s.heading,
    time: h.time,
    // The scene's items of the breakdown (D-171) after its description: what the day needs on set.
    desc: [shortText(s.synopsis || s.preview || '', 140), shortText((f.items ?? []).map((g) => `${g.label}: ${g.names.join(', ')}`).join(' · '), 220)].filter(Boolean).join(' — '),
    cast: f.cast.join(', '),
    pages: formatEighths(f.eighths),
    dur: formatScreenTime(f.std ?? f.eighths),
    tone: stripTone(s.heading),
  };
}

function dayRows(day: ShootingDay, ctx: ReturnType<typeof factsFor>): ReportRow[] {
  const rows: ReportRow[] = [];
  for (const it of day.items) {
    if (it.isBanner) {
      rows.push({ kind: 'banner', label: BANNER_LABELS[it.bannerKind ?? 'note'], text: it.label ?? '' });
      continue;
    }
    const s = it.sceneId ? ctx.byId.get(it.sceneId) : undefined;
    const f = s ? ctx.facts(it) : null;
    rows.push(s && f ? sceneRow(s, f) : { kind: 'missing' });
  }
  return rows;
}

/** Characters of the day with the scenes they appear in (order of first appearance). */
function castRows(day: ShootingDay, ctx: ReturnType<typeof factsFor>): ReportRow[] {
  const map = new Map<string, string[]>();
  for (const it of day.items) {
    const s = it.sceneId ? ctx.byId.get(it.sceneId) : undefined;
    const f = s ? ctx.facts(it) : null;
    if (!s || !f) continue;
    for (const c of f.cast) {
      const list = map.get(c) ?? [];
      if (!list.includes(s.label)) list.push(s.label);
      map.set(c, list);
    }
  }
  return [...map].map(([name, scenes], i) => ({ kind: 'cast', idx: String(i + 1), name, scenes: scenes.join(', ') }));
}

function totalText(sum: ReturnType<typeof daySummary>, prefix: string) {
  return `${prefix}: ${plural(sum.scenes, 'scéna', 'scény', 'scén')} · ${formatEighths(sum.eighths)} str. · stopáž ≈ ${sum.time}`;
}

export function buildReport(ctx: ReportContext, opts: ScheduleReportOptions): ReportDoc[] {
  const sched = ctx.project.schedule;
  const fx = factsFor(ctx);
  const chosen = sched.days.filter((d) => !opts.dayIds || opts.dayIds.includes(d.id));
  const nDays = sched.days.length;

  if (opts.mode === 'days') {
    return chosen.map((d) => {
      const n = sched.days.indexOf(d) + 1;
      const sum = daySummary(d, fx.facts);
      const rows = dayRows(d, fx);
      if (sum.scenes) rows.push({ kind: 'total', text: totalText(sum, `Konec dne ${n}`) });
      const lines: string[] = [];
      if (d.title) lines.push(d.title);
      if (sum.locations.length) lines.push(`Lokace: ${sum.locations.join(', ')}`);
      return {
        kind: 'day',
        heading: `Natáčecí den ${n} z ${nDays}`,
        subheading: formatLongDate(d.date) || 'Datum neurčeno',
        short: `Den ${n}${d.date ? ` · ${formatLongDate(d.date)}` : ''}`,
        facts: [
          ['Sraz štábu', d.callTime || '—'],
          ['Scény', String(sum.scenes)],
          ['Stránky', formatEighths(sum.eighths)],
          ['Stopáž', `≈ ${sum.time}`],
          ['Lokace', String(sum.locations.length)],
          ['Postavy', String(sum.cast.length)],
        ],
        notes: d.notes,
        lines,
        sections: [
          { title: 'Plán scén', columns: SCENE_COLUMNS, rows, empty: 'V tento den nejsou naplánované žádné scény.' },
          { title: 'Účinkující', columns: ['idx', 'name', 'scenes', 'memo'], rows: castRows(d, fx) },
        ],
      };
    });
  }

  // Overview
  const rows: ReportRow[] = [];
  let scenes = 0;
  let eighths = 0;
  let std = 0;
  for (const d of chosen) {
    const n = sched.days.indexOf(d) + 1;
    const sum = daySummary(d, fx.facts);
    scenes += sum.scenes;
    eighths += sum.eighths;
    std += sum.stdEighths;
    const sub = [d.callTime ? `sraz ${d.callTime}` : '', d.title].filter(Boolean).join(' · ');
    rows.push({ kind: 'daysep', text: `Den ${n}${d.date ? ` · ${formatLongDate(d.date)}` : ''}`, sub });
    rows.push(...dayRows(d, fx));
    rows.push({ kind: 'total', text: totalText(sum, `Konec dne ${n}`) });
  }
  const sections: ReportSection[] = [{ title: 'Natáčecí dny', columns: SCENE_COLUMNS, rows, empty: 'Plán zatím nemá žádné natáčecí dny.' }];
  const bank = bankScenes(ctx.scenes, sched);
  if (opts.unscheduled && bank.length) {
    sections.push({
      title: `Nenaplánované scény (${bank.length})`,
      columns: SCENE_COLUMNS,
      rows: bank.map((s) => sceneRow(s, fx.facts({ id: '', sceneId: s.id })!)),
    });
  }
  const dates = chosen.map((d) => d.date).filter(Boolean).sort();
  const period = dates.length ? (dates.length > 1 ? `${formatLongDate(dates[0])} – ${formatLongDate(dates[dates.length - 1])}` : formatLongDate(dates[0])) : '';
  return [
    {
      kind: 'overview',
      heading: 'Natáčecí plán – přehled',
      subheading: period,
      short: 'Natáčecí plán – přehled',
      facts: [
        ['Natáčecí dny', String(chosen.length)],
        ['Naplánováno', `${scenes} z ${ctx.scenes.length} ${ctx.scenes.length === 1 ? 'scény' : 'scén'}`],
        ['Stránky', formatEighths(eighths)],
        ['Stopáž', `≈ ${formatScreenTime(std)}`],
      ],
      notes: '',
      lines: [],
      sections,
    },
  ];
}

// ------------------------------------------------------------------ pages (DOM)

const PAPER = {
  a4: { w: '210mm', h: '297mm', css: 'A4' },
  letter: { w: '8.5in', h: '11in', css: 'letter' },
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function formatCreated(d: Date): string {
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function rowEl(r: ReportRow, columns: Column[], colors: boolean): HTMLTableRowElement {
  const tr = el('tr', `sr-row sr-${r.kind}`);
  const span = (content: (HTMLElement | string)[]) => {
    const td = el('td');
    td.colSpan = columns.length;
    td.append(...content);
    tr.append(td);
  };
  switch (r.kind) {
    case 'scene': {
      if (colors) tr.classList.add('sr-colored', `tone-${r.tone}`);
      const cell: Record<string, () => (HTMLElement | string)[]> = {
        num: () => [r.num],
        set: () => [el('b', '', `${r.ie} ${r.location}`.trim()), ...(r.time ? [el('div', 'sr-sub', r.time)] : [])],
        desc: () => [r.desc],
        cast: () => [r.cast],
        pages: () => [r.pages],
        dur: () => [r.dur],
      };
      for (const c of columns) {
        const td = el('td', `c-${c}`);
        td.append(...(cell[c]?.() ?? []));
        tr.append(td);
      }
      break;
    }
    case 'cast':
      for (const c of columns) tr.append(el('td', `c-${c}`, c === 'idx' ? r.idx : c === 'name' ? r.name : c === 'scenes' ? r.scenes : ''));
      break;
    case 'banner':
      span([el('b', '', r.label.toUpperCase()), r.text ? ` — ${r.text}` : '']);
      break;
    case 'missing':
      span(['Scéna byla ze scénáře smazána']);
      break;
    case 'daysep':
      tr.dataset.keep = '1'; // never alone at the bottom of a page
      span([el('b', '', r.text), r.sub ? el('span', 'sr-sub', `  ${r.sub}`) : '']);
      break;
    case 'total':
      span([r.text]);
      break;
  }
  return tr;
}

function firstHeader(doc: ReportDoc, projectTitle: string): HTMLElement {
  const head = el('header', 'sr-head');
  const top = el('div', 'sr-head-top');
  const left = el('div');
  left.append(el('div', 'sr-project', projectTitle || 'Bez názvu'), el('div', 'sr-kind', doc.kind === 'day' ? 'Denní plán natáčení (Call Sheet)' : 'Stripboard Overview'));
  const right = el('div', 'sr-head-right');
  right.append(el('div', 'sr-heading', doc.heading));
  if (doc.subheading) right.append(el('div', 'sr-subheading', doc.subheading));
  top.append(left, right);
  head.append(top);
  const facts = el('div', 'sr-facts');
  for (const [k, v] of doc.facts) {
    const f = el('div', 'sr-fact' + (k === 'Sraz štábu' ? ' call' : ''));
    f.append(el('span', 'sr-fact-k', k), el('span', 'sr-fact-v', v));
    facts.append(f);
  }
  head.append(facts);
  for (const l of doc.lines) head.append(el('div', 'sr-line', l));
  if (doc.notes) {
    const n = el('div', 'sr-notes');
    n.append(el('b', '', 'Poznámky / počasí: '), doc.notes);
    head.append(n);
  }
  return head;
}

function contHeader(doc: ReportDoc, projectTitle: string): HTMLElement {
  const head = el('header', 'sr-head sr-head-cont');
  head.append(el('span', 'sr-project', projectTitle || 'Bez názvu'), el('span', '', `${doc.short} – pokračování`));
  return head;
}

/** Lays the documents out on pages. Returns the pages (attached to `host`). */
export function renderReport(docs: ReportDoc[], opts: ScheduleReportOptions, projectTitle: string, created: Date, host: HTMLElement): HTMLElement[] {
  const paper = PAPER[opts.paper];
  const [w, h] = opts.orientation === 'landscape' ? [paper.h, paper.w] : [paper.w, paper.h];
  const pages: HTMLElement[] = [];
  let body!: HTMLElement;

  const newPage = (doc: ReportDoc, first: boolean) => {
    const page = el('section', `sr-page sr-${opts.orientation}`);
    page.style.width = w;
    page.style.height = h;
    page.append(first ? firstHeader(doc, projectTitle) : contHeader(doc, projectTitle));
    body = el('div', 'sr-body');
    const foot = el('footer', 'sr-foot');
    foot.append(el('span', '', `${projectTitle || 'Bez názvu'} · Natáčecí plán`), el('span', '', `Vytvořeno ${formatCreated(created)}`), el('span', 'sr-pageno'));
    page.append(body, foot);
    host.append(page);
    pages.push(page);
  };
  const fits = () => body.scrollHeight <= body.clientHeight + 1;

  const startTable = (sec: ReportSection, continued: boolean): HTMLTableSectionElement => {
    const wrap = el('div', 'sr-section');
    wrap.append(el('h3', 'sr-sec-title', continued ? `${sec.title} (pokračování)` : sec.title));
    const table = el('table', `sr-table cols-${sec.columns.length}`);
    const tr = el('tr');
    for (const c of sec.columns) tr.append(el('th', `c-${c}`, COLUMN_LABELS[c]));
    table.createTHead().append(tr);
    const tbody = table.createTBody();
    wrap.append(table);
    body.append(wrap);
    return tbody;
  };

  for (const doc of docs) {
    newPage(doc, true);
    for (const sec of doc.sections) {
      if (!sec.rows.length) {
        if (sec.empty) {
          const p = el('p', 'sr-empty', sec.empty);
          body.append(p);
        }
        continue;
      }
      let placed = 0;
      let tbody = startTable(sec, false);
      if (!fits() && body.childElementCount > 1) {
        tbody.closest('.sr-section')!.remove();
        newPage(doc, false);
        tbody = startTable(sec, false);
      }
      for (const r of sec.rows) {
        const tr = rowEl(r, sec.columns, opts.colors);
        tbody.append(tr);
        if (fits()) {
          placed++;
          continue;
        }
        // Doesn't fit: continue on a new page (a day separator never stays alone at the bottom).
        tr.remove();
        const carry: HTMLElement[] = [];
        let last = tbody.lastElementChild as HTMLElement | null;
        while (last && last.dataset.keep === '1') {
          last.remove();
          carry.unshift(last);
          last = tbody.lastElementChild as HTMLElement | null;
        }
        placed -= carry.length;
        if (!tbody.childElementCount) tbody.closest('.sr-section')!.remove();
        newPage(doc, false);
        tbody = startTable(sec, placed > 0);
        tbody.append(...carry, tr);
        placed += carry.length + 1;
        // A single row taller than a page is clipped (rows are kept short, so this doesn't happen in practice).
      }
    }
  }
  pages.forEach((p, i) => (p.querySelector('.sr-pageno')!.textContent = `Strana ${i + 1} z ${pages.length}`));
  return pages;
}

// ------------------------------------------------------------------ export dialog

const OPTS_KEY = 'aidraft.schedprint';

function loadOptions(): ScheduleReportOptions {
  try {
    const raw = JSON.parse(localStorage.getItem(OPTS_KEY) || '{}') as Partial<ScheduleReportOptions>;
    return {
      ...DEFAULT_REPORT_OPTIONS,
      mode: raw.mode === 'overview' ? 'overview' : 'days',
      paper: raw.paper === 'letter' ? 'letter' : 'a4',
      orientation: raw.orientation === 'landscape' ? 'landscape' : 'portrait',
      colors: !!raw.colors,
      unscheduled: !!raw.unscheduled,
    };
  } catch {
    return { ...DEFAULT_REPORT_OPTIONS };
  }
}

let dialogWired = false;

/**
 * Opens the export dialog (type, days, paper, orientation …). `ctx` is read when printing;
 * `preselectDay` ticks just that day (export from a day's header).
 */
export function openScheduleExport(ctx: () => ReportContext, notify: (msg: string) => void, preselectDay?: string) {
  const dlg = document.getElementById('dlg-sched-print') as HTMLDialogElement;
  const form = document.getElementById('form-sched-print') as HTMLFormElement;
  const list = document.getElementById('sched-print-days')!;
  const all = document.getElementById('sched-print-all') as HTMLInputElement;
  const f = (n: string) => form.elements.namedItem(n) as HTMLInputElement & RadioNodeList;
  const o = loadOptions();
  const { project } = ctx();
  const days = project.schedule.days;
  if (!days.length) {
    notify('Natáčecí plán zatím nemá žádné dny. Přidejte den tlačítkem „+ Natáčecí den“.');
    return;
  }

  f('mode').value = o.mode;
  (f('paper') as unknown as HTMLSelectElement).value = o.paper;
  (f('orientation') as unknown as HTMLSelectElement).value = o.orientation;
  f('colors').checked = o.colors;
  f('unscheduled').checked = o.unscheduled;

  list.replaceChildren(
    ...days.map((d, i) => {
      const l = el('label', 'check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = d.id;
      cb.checked = !preselectDay || preselectDay === d.id;
      const text = [`Den ${i + 1}`, formatLongDate(d.date), d.title].filter(Boolean).join(' · ');
      l.append(cb, ` ${text}`);
      return l;
    }),
  );
  const boxes = () => Array.from(list.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
  const syncAll = () => {
    const n = boxes().filter((b) => b.checked).length;
    all.checked = n === days.length;
    all.indeterminate = n > 0 && n < days.length;
  };
  syncAll();

  if (!dialogWired) {
    dialogWired = true;
    all.addEventListener('change', () => {
      for (const b of boxes()) b.checked = all.checked;
    });
    list.addEventListener('change', syncAll);
    const toggleUnscheduled = () => {
      f('unscheduled').disabled = f('mode').value !== 'overview';
    };
    form.addEventListener('change', toggleUnscheduled);
    form.addEventListener('submit', (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (submitter?.value !== 'print') return;
      const chosen = boxes()
        .filter((b) => b.checked)
        .map((b) => b.value);
      const opts: ScheduleReportOptions = {
        mode: f('mode').value === 'overview' ? 'overview' : 'days',
        dayIds: chosen.length === boxes().length ? null : chosen,
        paper: (f('paper') as unknown as HTMLSelectElement).value === 'letter' ? 'letter' : 'a4',
        orientation: (f('orientation') as unknown as HTMLSelectElement).value === 'landscape' ? 'landscape' : 'portrait',
        colors: f('colors').checked,
        unscheduled: f('unscheduled').checked,
      };
      if (!chosen.length) {
        e.preventDefault();
        notify('Vyberte alespoň jeden natáčecí den.');
        return;
      }
      try {
        const { dayIds: _d, ...keep } = opts;
        localStorage.setItem(OPTS_KEY, JSON.stringify(keep));
      } catch {
        /* ignore */
      }
      // Let the dialog close before the system print dialog takes over.
      setTimeout(() => void printSchedule(currentCtx(), opts), 50);
    });
  }
  currentCtx = ctx;
  f('unscheduled').disabled = o.mode !== 'overview';
  dlg.showModal();
}

let currentCtx: () => ReportContext = () => {
  throw new Error('no report context');
};

/** Renders the report into #print-root and opens the system print dialog. Returns the page count. */
export async function printSchedule(ctx: ReportContext, opts: ScheduleReportOptions, created = new Date()): Promise<number> {
  const docs = buildReport(ctx, opts);
  if (document.fonts?.ready) await document.fonts.ready;
  // Measure off-screen (the print root is hidden on screen).
  const host = el('div', 'sr-measure');
  document.body.append(host);
  const pages = renderReport(docs, opts, ctx.project.meta.title, created, host);
  const root = document.getElementById('print-root')!;
  root.replaceChildren(...pages);
  root.dataset.revisions = '';
  host.remove();

  let style = document.getElementById('page-style') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${PAPER[opts.paper].css} ${opts.orientation}; margin: 0; }`;
  window.print();
  return pages.length;
}
