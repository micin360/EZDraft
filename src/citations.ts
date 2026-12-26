/**
 * Citation styles (#284, D-149): ČSN ISO 690, APA 7, Chicago (author–date) and MLA 9 – written here, no
 * citation library (citeproc-js would be a large dependency under CPAL / AGPL). Pure logic, testable in Node.
 *
 * The language of a style's words goes with the style (D-149): ČSN ISO 690 in Czech („a“, „a kol.“, „s.“,
 * „Dostupné z“), the others in English („and“ / „&“, „et al.“, „p.“).
 *
 * A formatted entry is a list of runs (`{ t, i }` – `i` = italics), so the UI and the PDF can set titles in
 * italics; `plain` joins them for a text export.
 */
import type { CiteStyle, RefName, Reference } from './types';
import { clipText } from './shorttext';

export interface Run {
  t: string;
  i?: boolean;
}

export const plain = (runs: readonly Run[]): string => runs.map((r) => r.t).join('');

const CZ = (s: CiteStyle) => s === 'iso690';

/** Initials of given names: „Jan Petr“ → „J. P.“, „Jean-Luc“ → „J.-L.“. */
export function initials(given: string): string {
  return given
    .replace(/\.(?=\p{L})/gu, '. ') // „J.P.“ → „J. P.“
    .split(/\s+/)
    .filter(Boolean)
    .map((w) =>
      w
        .split('-')
        .map((part) => {
          const c = Array.from(part)[0];
          return c ? (part.endsWith('.') && part.length <= 3 ? part : `${c.toLocaleUpperCase()}.`) : '';
        })
        .join('-'),
    )
    .join(' ');
}

/** The surname a source is sorted and cited by (the first author, else an editor, else the title). */
function family(n: RefName): string {
  return n.literal ?? n.family ?? n.given ?? '';
}

/** A suffix of a name (Jr., III, ml.) at the end of the given names, where the sources keep it (#615). */
const SUFFIX = /^(.*?),?\s+((?:[jJ][rR]|[sS][rR]|[jJ]unior|[sS]enior|jun|sen|ml|st)\.?|(?:Jun|Sen)\.|I{2,3}|IV|VI{1,3})$/;

/** A name in the bibliography; `first` = the first author (inverted: „Novák, Jan“). */
function bibName(n: RefName, style: CiteStyle, first: boolean): string {
  if (n.literal) return style === 'iso690' ? n.literal.toLocaleUpperCase('cs') : n.literal;
  const f = n.family ?? '';
  const g = n.given ?? '';
  if (!f) return g;
  if (style === 'iso690') return first ? `${f.toLocaleUpperCase('cs')}${g ? `, ${g}` : ''}` : `${g ? `${g} ` : ''}${f.toLocaleUpperCase('cs')}`;
  // Behind the given names it has a comma of its own (APA, MLA, Chicago, #690).
  const m = g.length <= 200 ? SUFFIX.exec(g) : null;
  if (style === 'apa') return m ? `${f}, ${initials(m[1])}, ${m[2]}` : `${f}${g ? `, ${initials(g)}` : ''}`;
  return first ? `${f}${m ? `, ${m[1]}, ${m[2]}` : g ? `, ${g}` : ''}` : m ? `${m[1]} ${f}${/^[IV]/.test(m[2]) ? '' : ','} ${m[2]}` : `${g ? `${g} ` : ''}${f}`;
}

/** The authors (or editors) of the bibliography entry, without the final full stop. */
export function bibNames(names: readonly RefName[], style: CiteStyle): string {
  if (!names.length) return '';
  const list = names.map((n, i) => bibName(n, style, i === 0));
  switch (style) {
    case 'iso690':
      if (list.length > 3) return `${list[0]} a kol.`;
      return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} a ${list[list.length - 1]}`;
    case 'apa':
      if (list.length > 20) return `${list.slice(0, 19).join(', ')}, … ${list[list.length - 1]}`;
      return list.length === 1 ? list[0] : list.length === 2 ? `${list[0]}, & ${list[1]}` : `${list.slice(0, -1).join(', ')}, & ${list[list.length - 1]}`;
    case 'mla':
      if (list.length > 2) return `${list[0]}, et al.`;
      return list.length === 1 ? list[0] : `${list[0]}, and ${list[1]}`;
    default:
      if (list.length > 10) return `${list.slice(0, 7).join(', ')}, et al.`;
      return list.length === 1 ? list[0] : list.length === 2 ? `${list[0]}, and ${list[1]}` : `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
  }
}

/** Adds a full stop unless the text ends with one (or another closing mark). */
const dot = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

const doiUrl = (doi: string) => (/^https?:\/\//i.test(doi) ? doi : `https://doi.org/${doi.replace(/^doi:\s*/i, '')}`);

/** An edition as written: a bare number gets the style's words („2“ → „2. vyd.“ / „2nd ed.“), text stays. */
export function editionText(ed: string | undefined, style: CiteStyle): string {
  const e = (ed ?? '').trim();
  if (!/^\d+$/.test(e)) return e;
  if (CZ(style)) return `${e}. vyd.`;
  const n = Number(e);
  const th = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${e}${th} ed.`;
}

/** Is the source a part of something (an article, a chapter, a web page)? Its title then is not in italics. */
const isPart = (r: Reference) => r.type === 'article-journal' || r.type === 'article-newspaper' || r.type === 'chapter' || (r.type === 'webpage' && !!r.container);

/** One entry of the bibliography (a list of sources) in the style. */
export function formatBibliography(r: Reference, style: CiteStyle, letter = ''): Run[] {
  const out: Run[] = [];
  const add = (t: string, i = false) => {
    if (t) out.push(i ? { t, i } : { t });
  };
  const names = r.authors.length ? r.authors : r.editors ?? [];
  const byEditors = !r.authors.length && !!r.editors?.length;
  const who = bibNames(names, style);
  const title = r.title || (CZ(style) ? 'Bez názvu' : 'Untitled');
  // „2020a“ / „2020b“ – two works of one author in one year (the same letter as in the text).
  const year = r.year ? `${r.year}${letter}` : '';
  const edition = editionText(r.edition, style);
  const web = r.type === 'webpage';
  const part = isPart(r);
  const pages = r.pages ?? '';

  if (style === 'iso690') {
    if (who) add(`${dot(who + (byEditors ? ', ed' : ''))} `);
    if (part) {
      add(`${dot(title)} `);
      if (r.type === 'chapter' && r.container) add('In: ');
      if (r.container) add(r.container, true);
    } else add(title, true);
    if (web || r.url) add(' [online]');
    add('. ');
    if (edition) add(`${dot(edition)} `);
    if (part && r.type !== 'chapter') {
      const vol = [year, r.volume ? `${r.volume}${r.issue ? `(${r.issue})` : ''}` : r.issue ? `č. ${r.issue}` : '', pages ? `s. ${pages}` : ''].filter(Boolean);
      if (vol.length) add(`${vol.join(', ')}. `);
    } else {
      const pub = [r.place, r.publisher].filter(Boolean).join(': ');
      const tail = [pub, year || (letter ? `[b. r.]${letter}` : '[b. r.]')].filter(Boolean).join(', ');
      add(`${tail}. `);
      if (r.type === 'chapter' && pages) add(`s. ${pages}. `);
    }
    if (r.accessed) add(`[cit. ${r.accessed}]. `);
    if (r.isbn) add(`ISBN ${r.isbn}. `);
    if (r.doi) add(`Dostupné z: ${doiUrl(r.doi)}`);
    else if (r.url) add(`Dostupné z: ${r.url}`);
  } else if (style === 'apa') {
    const date = `(${year || `n.d.${letter ? `-${letter}` : ''}`}). `;
    // Without an author the title takes its place (APA 7, 9.12): „Title. (2020).“
    if (who) {
      add(`${dot(who + (byEditors ? (names.length > 1 ? ' (Eds.)' : ' (Ed.)') : ''))} `);
      add(date);
    }
    if (web) {
      add(title, true);
      add(who ? '. ' : `. ${date}`);
      if (r.container) add(`${dot(r.container)} `);
    } else if (part) {
      add(`${dot(title)} `);
      if (!who) add(date);
      if (r.type === 'chapter') {
        add('In ');
        if (r.container) add(r.container, true);
        if (pages) add(` (pp. ${pages})`);
        add('. ');
        if (r.publisher) add(`${dot(r.publisher)} `);
      } else {
        if (r.container) add(r.container, true);
        if (r.volume) {
          add(', ');
          add(r.volume, true);
        }
        if (r.issue) add(`(${r.issue})`);
        if (pages) add(`, ${pages}`);
        add('. ');
      }
    } else {
      add(title, true);
      if (edition) add(` (${edition})`);
      add(who ? '. ' : `. ${date}`);
      if (r.publisher) add(`${dot(r.publisher)} `);
    }
    if (r.doi) add(doiUrl(r.doi));
    else if (r.url) add(r.url);
  } else if (style === 'chicago') {
    const date = `${year || `n.d.${letter ? `-${letter}` : ''}`}. `;
    if (who) {
      add(`${dot(who + (byEditors ? (names.length > 1 ? ', eds' : ', ed') : ''))} `);
      add(date);
    }
    if (part) {
      add(`“${dot(title)}” `);
      // Without an author the title leads (Chicago 15.32): „“Title.” 2020.“
      if (!who) add(date);
      if (r.type === 'chapter') add('In ');
      // A web site's name is not in italics.
      if (r.container) add(r.container, !web);
      if (r.type === 'chapter') {
        if (pages) add(`, ${pages}`);
        add('. ');
        const pub = [r.place, r.publisher].filter(Boolean).join(': ');
        if (pub) add(`${pub}. `);
      } else {
        if (r.volume) add(` ${r.volume}`);
        if (r.issue) add(` (${r.issue})`);
        if (pages) add(`: ${pages}`);
        add('. ');
      }
    } else {
      add(title, true);
      add('. ');
      if (!who) add(date);
      if (edition) add(`${dot(edition)} `);
      const pub = [r.place, r.publisher].filter(Boolean).join(': ');
      if (pub) add(`${pub}. `);
    }
    if (r.doi) add(`${doiUrl(r.doi)}.`);
    else if (r.url) add(`${r.url}.`);
  } else {
    // MLA 9
    if (who) add(`${dot(who + (byEditors ? (names.length > 1 ? ', editors' : ', editor') : ''))} `);
    if (part) {
      add(`“${dot(title)}” `);
      if (r.container) {
        add(r.container, true);
        add(', ');
      }
      const bits = [r.volume ? `vol. ${r.volume}` : '', r.issue ? `no. ${r.issue}` : '', r.type === 'chapter' ? r.publisher ?? '' : '', year, pages ? (/[-–]/.test(pages) ? `pp. ${pages}` : `p. ${pages}`) : ''].filter(Boolean);
      add(`${bits.join(', ')}. `);
    } else {
      add(title, true);
      add('. ');
      if (edition) add(`${edition}, `);
      const bits = [r.publisher ?? '', year].filter(Boolean);
      if (bits.length) add(`${bits.join(', ')}. `);
    }
    if (r.doi) add(`${doiUrl(r.doi)}.`);
    else if (r.url) add(`${r.url.replace(/^https?:\/\//i, '')}.`);
  }
  // Tidy: no doubled spaces or full stops (also across runs: „Title?“ + „. “), no space at the end.
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    // Exactly two full stops → one; an ellipsis („Co dál...“) stays.
    x.t = x.t.replace(/(?<!\.)\.\.(?!\.)/g, '.').replace(/ {2,}/g, ' ');
    const prev = out[i - 1]?.t ?? '';
    if (/\s$/.test(prev)) x.t = x.t.replace(/^\s+/, '');
    if (/[.!?…]$/.test(prev) && x.t.startsWith('.')) x.t = x.t.slice(1);
    if (/[.!?…]\s$/.test(prev) && x.t.startsWith('. ')) x.t = x.t.slice(2);
  }
  const last = out[out.length - 1];
  if (last) last.t = last.t.replace(/\s+$/, '');
  return out.filter((x) => x.t);
}

/** The surname(s) in a citation in the text: „Novák“, „Novák a Svoboda“, „Novák a kol.“ / „Novák et al.“ */
function textNames(r: Reference, style: CiteStyle): string {
  const names = r.authors.length ? r.authors : r.editors ?? [];
  if (!names.length) return r.title ? (r.title.length > 40 ? `${clipText(r.title, 40)}…` : r.title) : CZ(style) ? 'Bez autora' : 'Anon.';
  const f = names.map(family);
  if (style === 'iso690') return f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} a ${f[1]}` : `${f[0]} a kol.`;
  if (style === 'apa') return f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} & ${f[1]}` : `${f[0]} et al.`;
  if (style === 'mla') return f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} and ${f[1]}` : `${f[0]} et al.`;
  return f.length === 1 ? f[0] : f.length === 2 ? `${f[0]} and ${f[1]}` : f.length === 3 ? `${f[0]}, ${f[1]}, and ${f[2]}` : `${f[0]} et al.`;
}

/** A locator as written: a bare page („12“, „12–15“) gets the style's word, anything else stays. */
export function locatorText(loc: string | undefined, style: CiteStyle): string {
  const l = (loc ?? '').trim();
  if (!l) return '';
  if (!/^\d+([-–]\d+)?$/.test(l)) return l;
  if (style === 'iso690') return `s. ${l}`;
  if (style === 'apa') return /[-–]/.test(l) ? `pp. ${l}` : `p. ${l}`;
  return l;
}

/** A citation in the text: „(Novák, 2020, s. 12)“, „(Novák, 2020, p. 12)“, „(Novák 2020, 12)“, „(Novák 12)“. */
export function formatInText(r: Reference, style: CiteStyle, locator?: string, letter = ''): string {
  const who = textNames(r, style);
  const year = r.year ? `${r.year}${letter}` : CZ(style) ? `b. r.${letter}` : `n.d.${letter ? `-${letter}` : ''}`;
  const loc = locatorText(locator, style);
  switch (style) {
    case 'iso690':
    case 'apa':
      return `(${[who, year, loc].filter(Boolean).join(', ')})`;
    case 'chicago':
      return `(${who} ${year}${loc ? `, ${loc}` : ''})`;
    default:
      return `(${who}${loc ? ` ${loc}` : ''})`;
  }
}

/** The key a bibliography is sorted by: the first author's surname (else the title), the year, the title. */
function sortKey(r: Reference): string {
  const names = r.authors.length ? r.authors : r.editors ?? [];
  const f = names.length ? family(names[0]) : r.title;
  return `${f}\u0000${r.year ?? ''}\u0000${r.title}`;
}

const byKey = (style: CiteStyle) => {
  const locale = CZ(style) ? 'cs' : 'en';
  return (a: Reference, b: Reference) => sortKey(a).localeCompare(sortKey(b), locale, { sensitivity: 'base' });
};

/**
 * The letters telling apart works of the same author(s) and year („Novák 2020a“, „2020b“ – by title), for
 * the citations in the text and the bibliography alike. Sources without such a twin get none.
 */
export function yearLetters(refs: readonly Reference[], style: CiteStyle): Map<string, string> {
  const groups = new Map<string, Reference[]>();
  for (const r of refs) {
    const k = `${textNames(r, style)}\u0000${r.year ?? ''}`;
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const out = new Map<string, string>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    [...g].sort(byKey(style)).forEach((r, i) => out.set(r.id, i < 26 ? String.fromCharCode(97 + i) : `${String.fromCharCode(97 + Math.floor(i / 26) - 1)}${String.fromCharCode(97 + (i % 26))}`));
  }
  return out;
}

/**
 * The bibliography of the sources in the style's order (alphabetical by the first author, then year);
 * `letters` – of all the project's sources (yearLetters), so they match the citations in the text.
 */
export function bibliography(refs: readonly Reference[], style: CiteStyle, letters = yearLetters(refs, style)): Run[][] {
  return [...refs].sort(byKey(style)).map((r) => formatBibliography(r, style, letters.get(r.id) ?? ''));
}

/** The heading of the list of sources in the style's language. */
export const bibliographyTitle = (style: CiteStyle): string => (style === 'iso690' ? 'Seznam zdrojů' : style === 'apa' ? 'References' : style === 'mla' ? 'Works Cited' : 'Bibliography');
