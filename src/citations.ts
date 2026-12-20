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

export interface Run {
  t: string;
  i?: boolean;
}

export const plain = (runs: readonly Run[]): string => runs.map((r) => r.t).join('');

const CZ = (s: CiteStyle) => s === 'iso690';

/** Initials of given names: „Jan Petr“ → „J. P.“, „Jean-Luc“ → „J.-L.“. */
export function initials(given: string): string {
  return given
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

/** A name in the bibliography; `first` = the first author (inverted: „Novák, Jan“). */
function bibName(n: RefName, style: CiteStyle, first: boolean): string {
  if (n.literal) return style === 'iso690' ? n.literal.toLocaleUpperCase('cs') : n.literal;
  const f = n.family ?? '';
  const g = n.given ?? '';
  if (!f) return g;
  if (style === 'iso690') return first ? `${f.toLocaleUpperCase('cs')}${g ? `, ${g}` : ''}` : `${g ? `${g} ` : ''}${f.toLocaleUpperCase('cs')}`;
  if (style === 'apa') return `${f}${g ? `, ${initials(g)}` : ''}`;
  return first ? `${f}${g ? `, ${g}` : ''}` : `${g ? `${g} ` : ''}${f}`;
}

/** The authors (or editors) of the bibliography entry, without the final full stop. */
export function bibNames(names: readonly RefName[], style: CiteStyle): string {
  if (!names.length) return '';
  const list = names.map((n, i) => bibName(n, style, i === 0));
  switch (style) {
    case 'iso690':
      if (list.length > 3) return `${list[0]} a kol`;
      return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} a ${list[list.length - 1]}`;
    case 'apa':
      if (list.length > 20) return `${list.slice(0, 19).join(', ')}, … ${list[list.length - 1]}`;
      return list.length === 1 ? list[0] : list.length === 2 ? `${list[0]}, & ${list[1]}` : `${list.slice(0, -1).join(', ')}, & ${list[list.length - 1]}`;
    case 'mla':
      if (list.length > 2) return `${list[0]}, et al`;
      return list.length === 1 ? list[0] : `${list[0]}, and ${list[1]}`;
    default:
      if (list.length > 10) return `${list.slice(0, 7).join(', ')}, et al`;
      return list.length === 1 ? list[0] : list.length === 2 ? `${list[0]}, and ${list[1]}` : `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
  }
}

/** Adds a full stop unless the text ends with one (or another closing mark). */
const dot = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);

const doiUrl = (doi: string) => (/^https?:\/\//i.test(doi) ? doi : `https://doi.org/${doi.replace(/^doi:\s*/i, '')}`);

/** Is the source a part of something (an article, a chapter, a web page)? Its title then is not in italics. */
const isPart = (r: Reference) => r.type === 'article-journal' || r.type === 'article-newspaper' || r.type === 'chapter' || (r.type === 'webpage' && !!r.container);

/** One entry of the bibliography (a list of sources) in the style. */
export function formatBibliography(r: Reference, style: CiteStyle): Run[] {
  const out: Run[] = [];
  const add = (t: string, i = false) => {
    if (t) out.push(i ? { t, i } : { t });
  };
  const names = r.authors.length ? r.authors : r.editors ?? [];
  const byEditors = !r.authors.length && !!r.editors?.length;
  const who = bibNames(names, style);
  const title = r.title || (CZ(style) ? 'Bez názvu' : 'Untitled');
  const year = r.year ?? '';
  const part = isPart(r);
  const pages = r.pages ?? '';

  if (style === 'iso690') {
    if (who) add(`${dot(who + (byEditors ? ', ed' : ''))} `);
    if (part) {
      add(`${dot(title)} `);
      if (r.type === 'chapter' && r.container) add('In: ');
      if (r.container) add(r.container, true);
    } else add(title, true);
    if (r.type === 'webpage' || r.url) add(' [online]');
    add('. ');
    if (r.edition) add(`${dot(r.edition)} `);
    if (part && r.type !== 'chapter') {
      const vol = [year, r.volume ? `${r.volume}${r.issue ? `(${r.issue})` : ''}` : r.issue ? `č. ${r.issue}` : '', pages ? `s. ${pages}` : ''].filter(Boolean);
      if (vol.length) add(`${vol.join(', ')}. `);
    } else {
      const pub = [r.place, r.publisher].filter(Boolean).join(': ');
      const tail = [pub, year].filter(Boolean).join(', ');
      if (tail) add(`${tail}. `);
      if (r.type === 'chapter' && pages) add(`s. ${pages}. `);
    }
    if (r.accessed) add(`[cit. ${r.accessed}]. `);
    if (r.isbn) add(`ISBN ${r.isbn}. `);
    if (r.doi) add(`Dostupné z: ${doiUrl(r.doi)}`);
    else if (r.url) add(`Dostupné z: ${r.url}`);
  } else if (style === 'apa') {
    if (who) add(`${who}${byEditors ? (names.length > 1 ? ' (Eds.)' : ' (Ed.)') : ''}. `);
    add(`(${year || 'n.d.'}). `);
    if (part) {
      add(`${dot(title)} `);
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
      if (r.edition) add(` (${r.edition} ed.)`);
      add('. ');
      if (r.publisher) add(`${dot(r.publisher)} `);
    }
    if (r.doi) add(doiUrl(r.doi));
    else if (r.url) add(r.url);
  } else if (style === 'chicago') {
    if (who) add(`${dot(who + (byEditors ? (names.length > 1 ? ', eds' : ', ed') : ''))} `);
    add(`${year || 'n.d.'}. `);
    if (part) {
      add(`“${dot(title)}” `);
      if (r.type === 'chapter') add('In ');
      if (r.container) add(r.container, true);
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
      if (r.edition) add(`${dot(r.edition)} `);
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
      if (r.edition) add(`${r.edition} ed., `);
      const bits = [r.publisher ?? '', year].filter(Boolean);
      if (bits.length) add(`${bits.join(', ')}. `);
    }
    if (r.doi) add(`${doiUrl(r.doi)}.`);
    else if (r.url) add(`${r.url.replace(/^https?:\/\//i, '')}.`);
  }
  // Tidy the end: no space, no doubled full stops.
  const last = out[out.length - 1];
  if (last) last.t = last.t.replace(/\s+$/, '');
  for (const x of out) x.t = x.t.replace(/\.\.(?!\.)/g, '.');
  return out.filter((x) => x.t);
}

/** The surname(s) in a citation in the text: „Novák“, „Novák a Svoboda“, „Novák a kol.“ / „Novák et al.“ */
function textNames(r: Reference, style: CiteStyle): string {
  const names = r.authors.length ? r.authors : r.editors ?? [];
  if (!names.length) return r.title ? (r.title.length > 40 ? `${r.title.slice(0, 40)}…` : r.title) : CZ(style) ? 'Bez autora' : 'Anon.';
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
export function formatInText(r: Reference, style: CiteStyle, locator?: string): string {
  const who = textNames(r, style);
  const year = r.year || (CZ(style) ? 'b. r.' : 'n.d.');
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

/** The bibliography of the sources in the style's order (alphabetical by the first author, then year). */
export function bibliography(refs: readonly Reference[], style: CiteStyle): Run[][] {
  const locale = CZ(style) ? 'cs' : 'en';
  return [...refs].sort((a, b) => sortKey(a).localeCompare(sortKey(b), locale, { sensitivity: 'base' })).map((r) => formatBibliography(r, style));
}

/** The heading of the list of sources in the style's language. */
export const bibliographyTitle = (style: CiteStyle): string => (style === 'iso690' ? 'Seznam zdrojů' : style === 'apa' ? 'References' : style === 'mla' ? 'Works Cited' : 'Bibliography');
