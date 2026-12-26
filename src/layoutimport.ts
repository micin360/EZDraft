/**
 * Screenplay elements recognised from page layout (#301): plain text with indentation, PDF text lines
 * and Word paragraphs. The industry layout puts each element at its own distance from the action margin
 * (Courier 12 pt, 10 characters per inch): action and scene headings at 0, dialogue ≈ 10, parentheticals
 * ≈ 15, character cues ≈ 22, transitions ≈ 40+ characters. Capitals tell cues, headings and transitions
 * from the rest. Pure functions – no DOM, no file access.
 *
 * By layout mapped to the six classic element types and the act break (by its name, #623); shot and general text
 * (#297, D-153) only from a paragraph style that names them (Word).
 */
import { lockFromNumbers, SCENE_NO, titleMeta } from './fdx';
import { CONTD_RE } from './paginate';
import { pluralForm } from './plural';
import { SCENE_RE } from './scenes';
import { clipText } from './shorttext';
import { uid, type Block, type ElementType, type SceneLock, type TitleMeta } from './types';

export interface LayoutLine {
  /** The line's text without its leading indentation. */
  text: string;
  /** Distance from the page's left edge (or the line's start) in characters (any origin – the margin is found here). */
  indent: number;
  /** An empty line (or a larger vertical gap) right before this one. */
  blank?: boolean;
  /** The line is a whole paragraph (Word): never joined with the next one. */
  para?: boolean;
  /** The element type a paragraph style names (Word: "Character", "Dialogue" …). */
  hint?: ElementType | 'general';
  /** Centered / right-aligned (title page). */
  align?: 'center' | 'right';
  /** Shown in capitals by its formatting (Word "All caps"). */
  caps?: boolean;
  /** A scene number printed next to the heading (PDF, Word). */
  sceneNo?: string;
  /** Page (PDF): page 1 without a scene heading is the title page. */
  page?: number;
  /** The height of its letters in points, and how many times higher the way from the line above is (the title page of a PDF). */
  size?: number;
  space?: number;
  /** Second column of dual dialogue (PDF): kept after the first column. */
  dual?: 'left' | 'right';
  /** The names of a new pair of a dual dialogue (PDF): the one before it ends. */
  pairStart?: boolean;
  /** A page header, footer or number (PDF, `pageFurniture`): left out. */
  drop?: boolean;
  /** `sceneNo` stood at both edges of a line that is no INT. / EXT. (PDF): a heading in a numbered script. */
  pair?: boolean;
  /** A numbered heading without INT. / EXT. (#604). */
  scene?: boolean;
}

export interface LayoutScript {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  sceneLock: SceneLock | null;
  /** Page numbers, (MORE), CONTINUED … left out. */
  dropped: number;
  /** What to say about the scene numbers (some missing or repeated), else null. */
  numbersNote: string | null;
  /** Page headers and footers among `dropped` (without lone page numbers) and what to say about them, else null. */
  headers: number;
  headersNote: string | null;
}

const hasLetter = (s: string) => /\p{L}/u.test(s);
export const isAllCaps = (s: string) => hasLetter(s) && s === s.toUpperCase();
/** Longer lines are never matched by the patterns below (a hostile file must not make them slow, G4). */
const SHORT = 200;
/** "PETR (V.O.)" / "PETR [CONT'D]" → "PETR" (short lines only). */
export const cueName = (t: string) => {
  if (t.length > SHORT) return t.trim();
  const round = (x: string) => x.replace(/(?:\s*\([^()]*\))+\s*$/, '').trim();
  const s = round(t.replace(/\s*\^$/, ''));
  // Square brackets (#690) – a line of nothing else is no name.
  const k = s.endsWith(']') ? s.lastIndexOf('[') : -1;
  return k > 0 ? round(s.slice(0, k)) : s;
};
/** "VICTOR [CONT'D]" → "VICTOR (CONT'D)": the rest of the app knows an extension by its round brackets. */
const roundExtension = (t: string) => {
  if (t.length > SHORT || !t.includes(']')) return t;
  let head = t.trimEnd();
  let tail = '';
  // The brackets at the end, one after another; „DR. [JAN] NOVÁK“ and brackets within brackets stay.
  for (;;) {
    const s = head.trimEnd();
    const k = s.endsWith(']') ? s.lastIndexOf('[') : s.endsWith(')') ? s.lastIndexOf('(') : -1;
    const inner = s.slice(k + 1, -1);
    if (k < 1 || !inner || /[()[\]]/.test(inner)) return head + tail;
    tail = `(${inner})${head.slice(s.length)}${tail}`;
    head = s.slice(0, k);
  }
};
/** „(CONT'D)“ alone: the name before it did not fit into its line. */
export const isContd = (t: string) => t.length <= SHORT && CONTD_RE.test(t) && !t.replace(CONTD_RE, '').trim();
const ACT_NUMBER = '(?:\\d{1,2}|[IVX]{1,4}|ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|JEDNA|DVA|TŘI|ČTYŘI|PĚT)';
const ACT_ORDER = '(?:\\d{1,2}\\.|FIRST|SECOND|THIRD|FOURTH|FIFTH|(?:PRVNÍ|TŘETÍ)(?:HO)?|(?:DRUH|ČTVRT|PÁT|ŠEST|SEDM|OSM)(?:Ý|É|ÉHO))';
/** The name of an act or its end, alone on a line in capitals (#623): "ACT ONE", "END OF ACT 2", "PRVNÍ AKT", "1. DĚJSTVÍ: NÁVRAT". */
const ACT_LINE = new RegExp(`^(?:(?:END|START|BEGINNING) OF )?ACT ${ACT_NUMBER}(?:\\s?[:–—-]\\s?.{1,40})?$|^(?:END OF|KONEC|ZAČÁTEK) (?:THE )?(?:ACT|AKTU|DĚJSTVÍ|JEDNÁNÍ|TEASERU?|COLD OPEN|TAG|PROLOGUE?|PROLOGU|EPILOGUE?|EPILOGU)$|^(?:(?:KONEC|ZAČÁTEK|END OF) )?(?:${ACT_ORDER} (?:ACT|AKTU?|DĚJSTVÍ|JEDNÁNÍ)|(?:AKTU?|DĚJSTVÍ|JEDNÁNÍ) (?:${ACT_NUMBER}\\.?|${ACT_ORDER}))(?:\\s?[:–—-]\\s?.{1,40})?$`, 'u');
/** Parts of an episode named by one word; with a line under them they may be somebody's name. */
const ACT_WORD = /^(?:TEASER|COLD OPEN(?:ING)?|TAG|PROLOG(?:UE)?|EPILOG(?:UE)?)$/u;
export const TRANSITION = /^(?:FADE (?:IN|OUT|TO BLACK)|CUT TO BLACK|SMASH CUT|MATCH CUT|JUMP CUT|DISSOLVE|ROZTMÍVAČKA|ZATMÍVAČKA|STŘIH)\b|(?:TO|NA)[:.]$|:$/u;
/** Lines a page adds around the script (Final Draft, Fade In, WriterDuet …), never part of it. */
const PAGE_NOISE = /^(?:\(MORE\)|\(VÍCE\)|\(?CONTINUED\)?:?(?:\s*\(\d+\))?|\(?POKRAČOVÁNÍ\)?:?|\(?POKR\.\)?|CONT(?:'|’)D:?)$/iu;
/** A label of a title page, no transition although it ends with a colon. */
const TITLE_LABEL = /(?:^|\s)(?:BY|SCÉNÁŘ|SCREENPLAY|NAPSAL[AI]?|AUTOR\p{L}*|REŽIE|KONTAKT|CONTACT|DRAFT|VERZE)\s?:$/u;
/** Script openers before the first heading – the title page (text without pages) ends there. */
const OPENER = /^(?:FADE[ -]IN|ACT\b|TEASER|COLD OPEN|PROLOG|PROLOGUE|ROZTMÍVAČKA|DĚJSTVÍ|\d+\. DĚJSTVÍ)/u;
/** A revision header at a page's edge ("Blue Rev. (12/20/26)", "PINK REVISIONS 2.", "Modrá revize 20. 12."). */
const REV_HEADER = /\b(?:rev\.?|revised|revisions?|revize|revidováno|(?:blue|pink|yellow|green|goldenrod|gold|buff|salmon|cherry)\s+pages)(?=[^\p{L}]|$)/iu;
const PAGE_NUMBER = /^(?:(?:page|strana|str\.)\s*)?\d{1,4}\.?(?:\s*(?:\/|of|z)\s*\d{1,4})?$/iu;
/** A page number of a production script ("7", "7A.", "11-12."). */
const PAGE_LETTER = /^(?:\d{1,4}[A-Z]{0,2}(?:-\d{1,4}[A-Z]{0,2})?\.?|[A-Z]\d{1,4}\.)$/u;

/** A scene number: 12, 12A, A12, 12.1, 12-15 (omitted scenes). */
const NO = String.raw`[A-Z]{0,2}[0-9]{1,4}[A-Z]{0,2}(?:\.[0-9]{1,2}|-[A-Z]{0,2}[0-9]{1,4}[A-Z]{0,2})?`;
const NO_ONLY = new RegExp(`^(${NO})\\.?$`, 'u');
/** The number of a text that is only a scene number („A23“, „12.“), else undefined. */
export const sceneNumber = (t: string): string | undefined => (t.length <= 12 ? NO_ONLY.exec(t)?.[1] : undefined);

/** A line without the revision marks at its end („GAINES SIMON **“, „A82*“); *emphasis* and „f***“ stay. */
export function withoutMarks(t: string): string {
  let k = t.length;
  while (k > 0 && t[k - 1] === '*') k--;
  if (k === t.length || t.length - k > 4) return t;
  const rest = t.slice(0, k).trimEnd();
  if (rest.includes('*') || !/[\p{L}\p{N}]/u.test(rest)) return t;
  return rest.length < k || sceneNumber(rest.slice(rest.lastIndexOf(' ') + 1)) !== undefined ? rest : t;
}

/** A heading behind its number: "12 INT. DŮM 12", "A23 INT. DŮM A23", "48INT. DŮM 48". The number after it only when the same. */
function numberedHeading(t: string): { text: string; no: string } | null {
  if (t.length > SHORT) return null;
  const s = withoutMarks(t);
  const m = /^([A-Z]{0,2}[0-9]{1,4})(.*)$/u.exec(s);
  if (!m) return null;
  // The letters after the number may be the heading's own („48INT.“).
  for (let k = 0; k <= 2 && /^[A-Z]*$/.test(m[2].slice(0, k)) && k <= m[2].length; k++) {
    const r = /^(\.[0-9]{1,2})?\.?\s*(.*)$/u.exec(m[2].slice(k))!;
    if (!SCENE_RE.test(r[2])) continue;
    const no = m[1] + m[2].slice(0, k) + (r[1] ?? '');
    const text = r[2].replace(/\.$/, '');
    return text.endsWith(no) && /\s$/.test(text.slice(0, -no.length)) ? { text: text.slice(0, -no.length).trimEnd(), no } : { text: r[2], no };
  }
  return null;
}
/** A heading with a number only after it: "INT. DŮM - DEN 7". */
function headingNumber(t: string): { text: string; no: string } | null {
  const s = t.length <= SHORT ? withoutMarks(t) : '';
  const at = s.lastIndexOf(' ');
  const no = at > 0 ? sceneNumber(s.slice(at + 1)) : undefined;
  return no !== undefined && SCENE_RE.test(s) ? { text: s.slice(0, at).trimEnd(), no } : null;
}
const PAIR = new RegExp(`^(${NO})\\.?\\s+(\\S.*)$`, 'u');
/** The same number at both ends of a line that is no INT. / EXT.: "3 WIDER 3". */
export function numberPair(t: string): { text: string; no: string } | null {
  if (t.length > SHORT) return null;
  const s = withoutMarks(t).replace(/\.$/, '');
  const m = PAIR.exec(s);
  if (!m || !m[2].endsWith(m[1])) return null;
  const text = m[2].slice(0, -m[1].length);
  return /\s$/.test(text) && hasLetter(text) ? { text: text.trimEnd(), no: m[1] } : null;
}
/** A scene number around a heading: "12 INT. KAVÁRNA - DEN 12" → number and heading. */
export function splitSceneNumber(t: string): { text: string; no?: string } {
  return numberedHeading(t) ?? headingNumber(t) ?? { text: t };
}
/** A line's text without the scene numbers around it ("12  CONTINUED: (2)  12"). */
const NO_BEFORE = new RegExp(`^${NO}\\.?\\s+`, 'u');
const NO_AFTER = new RegExp(`\\s${NO}\\.?$`, 'u');
/** (MORE), CONTINUED … – a line a page adds. */
export const isPageNoise = (t: string): boolean => PAGE_NOISE.test(pageCore(t.trim()));
const pageCore = (t: string) => (t.length <= SHORT ? withoutMarks(t).replace(NO_BEFORE, '').replace(NO_AFTER, '').trim() : t);

// ------------------------------------------------------------------ page headers and footers (#604)

/** Capitals but for a few letters, extensions aside: "OLGA (mimo obraz)", "MacDONALD", "VOJÁK č. 1", "OLGA a PETR". */
export const mostlyCaps = (t: string): boolean => {
  const letters = t.replace(/\([^()]*\)/g, '').match(/\p{L}/gu) ?? [];
  return letters.filter((c) => c === c.toUpperCase()).length > letters.length * 0.6;
};
/** Lines at the top and at the bottom of a page looked at. */
const EDGE = 4;
/** „5  CONTINUED: (2)  5“ in front of a header on the same line. */
const CONTINUED_LEAD = new RegExp(`^(?:${NO}\\.?\\s+)?\\(?CONTINUED\\)?:?(?:\\s*\\(\\d+\\))?(?:\\s+${NO}(?=\\s+\\S))?\\s+`, 'u');
const COLOURS = /(?:^|[^\p{L}])(?:white|blue|pink|yellow|green|golden(?:rod)?|gold|buff|salmon|cherry|tan|ivory|bíl\p{L}|modr\p{L}|růžov\p{L}|žlut\p{L}|zelen\p{L}|zlat\p{L})(?=[^\p{L}]|$)/giu;
const MONTH = '(?:ledna|února|března|dubna|května|června|července|srpna|září|října|listopadu|prosince|january|february|march|april|may|june|july|august|september|october|november|december)';
/** A whole date (three numbers, or a month's name and a year): a header's date changes with its revision. */
const FULL_DATE = new RegExp(`\\d{1,4}\\s?[./-]\\s?\\d{1,2}\\s?[./-]\\s?\\d{1,4}|\\d{1,2}\\.?\\s${MONTH},?\\s\\d{4}|${MONTH}\\s\\d{1,2},?\\s\\d{4}`, 'giu');
const TIME_UNIT = 'den|day|noc|night|týden|week|měsíc|month|rok|year|hodina|hour';
/** A numbered day of the story, never a header: "DEN 1", "3. TÝDEN", "1. září". */
const DAY = new RegExp(`^(?:(?:${TIME_UNIT})\\s\\d+|\\d+\\.?\\s(?:${TIME_UNIT}|${MONTH})|${MONTH}\\s\\d{1,2})[.:]?$`, 'iu');
const PART_NAME = 'scéna|scene|obraz|záběr|shot|sekvence|sequence|act|akt|dějství|jednání|část|part|kapitola|chapter|epizoda|episode|díl|level|úroveň|mise|mission|výstup|skeč|sketch|blok|panel|kolo|round|pokus|take|sc\\.|obr\\.';
/** A numbered part of the script, never a header: "SCÉNA 5", "12. OBRAZ", "ACT 2". */
const PART = new RegExp(`^(?:\\d+[A-Z]?\\.?\\s*)?(?:${PART_NAME})(?:\\s*(?:č\\.\\s*)?\\d+[A-Z]?)?[.:]?$`, 'iu');
/** Numbers of the story within a line, never a page: "DEN 5 – RÁNO", "Praha, 1. září", "1. 9.", "7:00". */
const STORY_NUMBER = new RegExp(`(?<!\\p{L})(?:${TIME_UNIT}|${PART_NAME})\\s*(?:č\\.\\s*)?\\d+|(?<!\\d)\\d+\\.\\s(?:${TIME_UNIT}|${PART_NAME}|${MONTH})(?!\\p{L})|(?<!\\d)\\d+\\s(?:${TIME_UNIT}|${PART_NAME}|${MONTH})(?!\\p{L}|\\s*\\d)|(?<!\\p{L})${MONTH}\\s\\d{1,2}(?!\\d)|\\d{1,2}[:.]\\d{2}(?!\\d)|(?<!\\d)\\d{1,2}\\.\\s?\\d{1,2}\\.`, 'giu');
/** A short sentence ("Tma.", "Je ticho.") or a place with its time ("KUCHYŇ - DEN"): the script's, however often it repeats. */
const SCRIPT_LINE = /^\p{L}+(?:\s\p{L}+){0,5}[.!?…]$|(?:\s[-–—]\s|\s?[,/]\s?)(?:den|noc|ráno|večer|odpoledne|soumrak|úsvit|day|night|morning|evening|afternoon|dusk|dawn|later|continuous)\.?$/iu;
/** One word and a number („LEVEL 3“): a header only when the word is the script's title or a page's. */
const WORD_NUMBER = /^(\p{L}[\p{L}'’-]*)\s\d+[A-Z]{0,2}$/u;
const HEADER_DATE = /\d{1,4}\s?[./-]\s?\d{1,2}(?:\s?[./-]\s?\d{1,4})?/u;

/**
 * The headers, footers and page numbers of printed pages, by their lines from the top (`gap` = a larger space
 * before the line). A header is a text that repeats at the edge of most pages – numbers and colours of revisions
 * aside – or names a revision; it may stand under „(CONTINUED)“ or beside it. Taken from the edge inwards only as
 * far as the page's own lines go, so a line of the script behind the first other one is never touched.
 * In doubt a line stays: a header left in the script is easily deleted, a lost text is not found by anyone.
 * `y` = the line's height on the page in lines, up (PDF): a line where the script's text stands on as many
 * pages as a header is never one. `strict` (a text file, no heights): only what is on most pages, never a revision named once.
 */
export function pageFurniture(pages: readonly (readonly { text: string; gap: boolean; y?: number }[])[], strict = false): Set<number>[] {
  const own = (t: string) => {
    const s = withoutMarks(t.trim());
    return s.length > SHORT || PAGE_NOISE.test(pageCore(s)) ? s : s.replace(CONTINUED_LEAD, '');
  };
  const used = pages.filter((p) => p.length).length;
  // A year on a line of its own is a caption, not a page.
  const isNumber = (t: string) => (PAGE_NUMBER.test(t) || PAGE_LETTER.test(t)) && (used >= 1000 || !/\d{4}/.test(t));
  const heading = (t: string) => SCENE_RE.test(splitSceneNumber(t).text) || !!numberPair(t);
  const noise = (t: string) => PAGE_NOISE.test(pageCore(t));
  const plainOf = (t: string) => t.toUpperCase().replace(COLOURS, ' ').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  const dated = (t: string) => t.search(FULL_DATE) >= 0;
  /** What repeats: the text without its numbers, dates and colours; '' = never a header. */
  const keyOf = (t: string) => (t.length > 120 || !(hasLetter(t) || dated(t)) || heading(t) || noise(t) || CONTD_RE.test(t) || PART.test(t) || DAY.test(t) || SCRIPT_LINE.test(t) || (isAllCaps(t) && TRANSITION.test(t)) ? '' : t.toUpperCase().replace(COLOURS, ' ').replace(FULL_DATE, ' ').replace(/[()]/g, ' ').replace(/\d+[A-Z]{0,2}(?![\p{L}\d])/gu, '#').replace(/\s+/g, ' ').trim() || (dated(t) ? 'DATE' : ''));
  const count = new Map<string, number>();
  const zone = pages.map((p) => p.map((l, i) => (i < EDGE || i >= p.length - EDGE ? own(l.text) : '')));
  for (const z of zone) for (const k of new Set(z.map((t) => t && keyOf(t)))) if (k) count.set(k, (count.get(k) ?? 0) + 1);
  /** The same with its numbers and dates: „24. 12. 1942“ is not the header „8/26/98“, „VOJÁK 1“ is not „VOJÁK 2“. */
  const exactOf = (t: string) => (t && keyOf(t) ? plainOf(t) : '');
  const exact = new Map<string, number>();
  for (const z of zone) for (const k of new Set(z.map(exactOf))) if (k) exact.set(k, (exact.get(k) ?? 0) + 1);
  // Names of characters: mostly with their line right under them – one alone at the end of a page is no footer.
  const cues = new Map<string, { all: number; said: number }>();
  for (const p of pages) {
    p.forEach((l, i) => {
      const t = l.text.length > SHORT ? '' : withoutMarks(l.text.trim());
      if (!t || !mostlyCaps(t) || !exact.has(plainOf(t))) return;
      const c = cues.get(plainOf(t)) ?? { all: 0, said: 0 };
      c.all++;
      // Right under it a line of its own – not another header, a number of the page or a heading; a parenthetical always is.
      const next = p[i + 1] && !p[i + 1].gap ? withoutMarks(p[i + 1].text.trim()) : '';
      if (next.startsWith('(') ? !noise(next) : next && !isNumber(next) && !noise(next) && !heading(next) && !((count.get(keyOf(next)) ?? 0) >= used * 0.5)) c.said++;
      cues.set(plainOf(t), c);
    });
  }
  const isCue = (t: string) => {
    const c = cues.get(plainOf(t));
    return !!c && c.said >= 2 && c.said * 2 >= c.all;
  };
  // … and on how many pages a lone number stands right behind it (inwards from the edge).
  const beforeNumber = new Map<string, number>();
  for (const z of zone) {
    for (const step of [1, -1]) for (const k of new Set(z.map((t, i) => (isNumber(z[i + step] ?? '') ? exactOf(t) : '')))) if (k) beforeNumber.set(`${step} ${k}`, (beforeNumber.get(`${step} ${k}`) ?? 0) + 1);
  }
  /** The page number a header line carries (its last word, else its first) – never a day of a date. */
  const pageOf = (line: string): number | null => {
    const t = line.replace(FULL_DATE, ' ').trim();
    const w = [t.slice(t.lastIndexOf(' ') + 1), t.split(' ', 1)[0]].find(isNumber);
    const n = w === undefined ? null : /\d+/.exec(w);
    return n ? Number(n[0]) : null;
  };
  // The title when it is one word alone on a line of the title page.
  const titled = new Set((pages[0] ?? []).some((l) => heading(withoutMarks(l.text.trim()))) ? [] : (pages[0] ?? []).flatMap((l) => (l.text.length > SHORT ? [] : [/^[^\p{L}\d]*(\p{L}[\p{L}'’-]*)[^\p{L}\d]*$/u.exec(l.text)?.[1].toUpperCase() ?? ''])));
  const numberedWord = (t: string) => {
    const word = WORD_NUMBER.exec(t)?.[1].toUpperCase();
    return word !== undefined && !titled.has(word) && !/^(?:PAGE|PG|STRANA|STR|LIST)$/.test(word);
  };
  /** Every number of a header line, a date's aside – also „Page 7 of 120“, „- 7 -“. „1. KUCHYŇ“ is a numbered text, not a page. */
  const numbersOf = (line: string): number[] => {
    if (numberedWord(line)) return [];
    const t = line.replace(FULL_DATE, ' ').replace(STORY_NUMBER, ' ').trim().replace(/^\d+\.\s+(?=.*\p{L})/u, '. ');
    return [...t.matchAll(/(?<!\d|\p{L}\p{L})\d+(?=[A-Z]{0,2}(?![\p{L}\d]))/gu)].map((m) => Number(m[0])).filter((n) => used >= 1000 || n < 1000);
  };
  // Texts with a number that goes on with the pages („Mlýn 7.“, 8., 8A.) – not „VOJÁK 1“, „VOJÁK 2“, „VOJÁK 1“.
  const seen = new Map<string, { page: number; nos: number[] }[]>();
  zone.forEach((z, page) => {
    for (const t of z) {
      const key = t && keyOf(t);
      const nos = key ? numbersOf(t) : [];
      if (!key || !nos.length) continue;
      const at = seen.get(key);
      if (!at) seen.set(key, [{ page, nos }]);
      else if (at[at.length - 1].page !== page) at.push({ page, nos });
    }
  });
  const goesOn = (at: { page: number; no: number }[]) => {
    let on = 0;
    for (let i = 1; i < at.length; i++) {
      const d = at[i].no - at[i - 1].no;
      if (d >= 0 && d <= (at[i].page - at[i - 1].page) * 2) on++;
    }
    const [a, z] = [at[0], at[at.length - 1]];
    return at.length >= 3 && on >= (at.length - 1) * 0.8 && z.no - a.no >= (z.page - a.page) * 0.7;
  };
  /** The texts and which of their numbers is the page's. */
  const running = new Map<string, number>();
  // The number stands at the same place of the text on every page (a header has a few numbers at most).
  for (const [key, at] of seen) for (let k = 0; k < Math.min(4, at[0].nos.length); k++) if (goesOn(at.filter((x) => k < x.nos.length).map((x) => ({ page: x.page, no: x.nos[k] })))) if (!running.has(key)) running.set(key, k);
  const most = (n: number | undefined) => n !== undefined && n >= 4 && n >= used * 0.5;
  /** A text that is the same on most pages; a revised page may have another date with its colour. */
  const revisedDate = (t: string) => dated(t) && t.replace(COLOURS, '') !== t;
  const common = (t: string) => !isCue(t) && (most(exact.get(exactOf(t))) || (revisedDate(t) && most(count.get(keyOf(t)))));
  /** Whether a line behind a header is one too (by itself, wherever it stands). */
  const repeats = (t: string): boolean => {
    const key = t && keyOf(t);
    return !!key && (common(t) || (running.has(key) && most(count.get(key))) || isRevision(t, count.get(key)!));
  };
  /** Whether a line stands apart from the script: a gap between them, at most one other repeated line or its page number before it. */
  const apart = (p: number, i: number, step: 1 | -1): boolean => {
    const ls = pages[p];
    for (let j = i; ; j += step) {
      const next = j + step;
      if (next < 0 || next >= ls.length || (step === 1 ? ls[next] : ls[j]).gap) return true;
      // A number behind it on most pages is the page's – „OLGA“ and her line „12.“ are not.
      const number = isNumber(zone[p][next]) && most(beforeNumber.get(`${step} ${exactOf(zone[p][i])}`));
      if (Math.abs(next - i) > 1 || !(number || repeats(zone[p][next]))) return false;
    }
  };
  /** The page number of a line: alone, in a header, or beside „5 CONTINUED:“. */
  const numberIn = (t: string): number | null => {
    if (isNumber(t)) return Number(/\d+/.exec(t)![0]);
    if (noise(t)) {
      const [a, z] = [t.split(' ', 1)[0], t.slice(t.lastIndexOf(' ') + 1)].map((w) => (isNumber(w) ? Number(/\d+/.exec(w)![0]) : null));
      return a !== null && z !== a ? z : null;
    }
    const slot = t ? running.get(keyOf(t)) : undefined;
    return slot === undefined ? null : (numbersOf(t)[slot] ?? null);
  };
  // Pages numbered at both edges (the printed number and the file's own).
  const doubled = pages.filter((p, i) => p.length > 1 && numberIn(zone[i][0]) !== null && numberIn(zone[i][p.length - 1]) !== null).length;
  // The edge that carries the page numbers is read first: a lone number at the other one is the script's.
  const numbers = (at: (z: string[]) => string | undefined) => zone.filter((z) => isNumber(at(z) ?? '')).length;
  const below = numbers((z) => z[z.length - 1]) > numbers((z) => z[0]);
  const twoNumbers = doubled >= 3 && doubled >= used * 0.5;
  /** Said once is enough for a revision: a date, or a colour with a page number and no other words. */
  const isRevision = (t: string, n: number): boolean => {
    if (!REV_HEADER.test(t) || !/\d/.test(t)) return false;
    const words = t.split(' ').filter((w) => /^\p{Ll}{2,}[.,!?]?$/u.test(w)).length;
    return n >= 2 || (!/^\p{L}+:/u.test(t) && ((words <= 1 && HEADER_DATE.test(t)) || (!words && pageOf(t) !== null && t.replace(COLOURS, '') !== t)));
  };
  // A lone number is a page's where at least half of the pages have their number at that edge, alone or in a header
  // (page 1 often has none), and it goes between the numbers of the pages around – close to them, or with a gap to the
  // script. In a script of up to three pages: the page's own order (a title page aside), at the bottom with a gap (a line that is a number
  // follows its cue without one); a single page of a PDF may have any number with a dot and a gap („300“ is a title).
  type PageNo = { no: number; letter: boolean } | null;
  const series = (step: 1 | -1): PageNo[] =>
    zone.map((z) => {
      const t = (step === 1 ? z.slice(0, EDGE) : z.slice(-EDGE).reverse()).find((x) => numberIn(x) !== null);
      return t === undefined ? null : { no: numberIn(t)!, letter: /\d[A-Z]/.test(t) };
    });
  const edges = { 1: series(1), [-1]: series(-1) } as Record<1 | -1, PageNo[]>;
  const numbered = (s: PageNo[]) => { const n = s.filter((x) => x).length; return n >= 2 && n >= (used - 1) * 0.5; };
  const atEdge = { 1: numbered(edges[1]), [-1]: numbered(edges[-1]) } as Record<1 | -1, boolean>;
  const isPage = (t: string, p: number, i: number, step: 1 | -1): boolean => {
    const no = numberIn(t)!;
    const gap = !!pages[p][step === 1 ? i + 1 : i]?.gap;
    if (!atEdge[step]) return used <= 3 && (step === 1 ? no === p + 1 || (p > 0 && no === p) || (used === 1 && !strict && gap && t.endsWith('.')) : (no === p + 1 || (p > 0 && no === p)) && gap);
    // The same distance from the page's order as on most pages around (up to 3 at each side).
    const around = [-1, 1].flatMap((dir) => {
      const xs: number[] = [];
      for (let q = p + dir; q >= 0 && q < pages.length && xs.length < 3; q += dir) if (edges[step][q]) xs.push(edges[step][q]!.no - q);
      return xs;
    });
    if (around.filter((x) => x === no - p).length * 2 > around.length) return true;
    let close = gap;
    for (const dir of [-1, 1]) {
      let q = p + dir;
      while (q >= 0 && q < pages.length && !edges[step][q]) q += dir;
      const x = edges[step][q];
      if (!x) continue;
      const d = (x.no - no) * dir;
      if (d < 0 || (d === 0 && !x.letter && !/\d[A-Z]/.test(t))) return false;
      if (d <= Math.abs(q - p) * 2) close = true;
    }
    return close;
  };
  /** `numbered`: the edge had its page number already – a text with another number is no header. */
  const isHeader = (p: number, i: number, step: 1 | -1, numbered: boolean): boolean => {
    const t = zone[p][i];
    const key = keyOf(t);
    if (!key) return false;
    const n = count.get(key)!;
    if (!strict && isRevision(t, n)) return true;
    if (running.has(key)) return !numbered && (most(n) || (!strict && revisedDate(t) && n >= used * 0.3));
    // Without a page number: on at least half of the pages and apart from the script.
    return common(t) && apart(p, i, step);
  };
  const found = pages.map((p, pi) => {
    const out = new Set<number>();
    // A title page keeps its lines: its date of a revision, the title a header repeats.
    const title = pi === 0 && !p.some((l) => heading(withoutMarks(l.text.trim())));
    const first = zone[pi][0] ?? '';
    // Its first line may be a revision header all the same (an extract starting within a scene).
    const revised = !strict && title && isRevision(first, count.get(keyOf(first)) ?? 1);
    let number: number | null = null;
    const peel = (from: number, step: 1 | -1) => {
      let here = false;
      for (let k = 0, i = from; k < EDGE && i >= 0 && i < p.length && !out.has(i); k++, i += step) {
        const t = zone[pi][i];
        const no = numberIn(t);
        if (isNumber(t)) {
          // One page number, alone or in a header: another one is the script's, unless the page says the same at both edges.
          if (here || (number !== null && number !== no && !twoNumbers) || !((number === no && (twoNumbers || atEdge[step])) || isPage(t, pi, i, step))) return;
          out.add(i);
        } else if (title ? revised && isRevision(t, 1) : isHeader(pi, i, step, here)) out.add(i);
        else if (!noise(t)) return;
        if (no !== null) {
          number ??= no;
          here = true;
        }
      }
    };
    if (below) peel(p.length - 1, -1);
    if (!title || revised) peel(0, 1); // a title may be a number („300“)
    if (!below) peel(p.length - 1, -1);
    return out;
  });
  outsideText(pages, found, (t) => noise(withoutMarks(t.trim())));
  return found;
}

/**
 * Takes back what stands in the text area of the pages (by `y`): at a height where the script's own first (last) line
 * stands – or it goes even further – on at least as many pages as have a header there. So a cue on top of a page or a line „12.“
 * at its end stays, whatever it says. Lines behind the first one taken back stay too.
 */
function outsideText(pages: readonly (readonly { text: string; y?: number }[])[], found: Set<number>[], noise: (t: string) => boolean): void {
  const NEAR = 0.4;
  // How far the script goes on each page: its first and last line that is not left out.
  const area = pages.map((p, i) => {
    const own = p.filter((l, k) => l.y !== undefined && !found[i].has(k) && !noise(l.text)).map((l) => l.y!);
    return own.length ? { top: own[0], bottom: own[own.length - 1] } : null;
  });
  const heights = pages.map((p, i) => [...found[i]].flatMap((k) => p[k].y ?? []));
  const inText = (y: number, side: 1 | -1) => {
    let text = 0;
    let furniture = 0;
    for (const a of area) if (a && (side === 1 ? a.top >= y - NEAR : a.bottom <= y + NEAR)) text++;
    for (const hs of heights) if (hs.some((h) => Math.abs(h - y) <= NEAR)) furniture++;
    return text >= 2 && text >= furniture;
  };
  const back = pages.map((p, i) => {
    const a = area[i];
    const out: number[] = [];
    // Nothing else on the page: what stands within the text area both ways.
    if (!a) return [...found[i]].filter((k) => p[k].y !== undefined && inText(p[k].y!, 1) && inText(p[k].y!, -1));
    for (const side of [1, -1] as const) {
      const mine = [...found[i]].filter((k) => p[k].y !== undefined && (side === 1 ? p[k].y! > a.top : p[k].y! < a.bottom)).sort((x, y) => (x - y) * side);
      const first = mine.findIndex((k) => inText(p[k].y!, side));
      if (first >= 0) out.push(...mine.slice(first));
    }
    return out;
  });
  back.forEach((ks, i) => ks.forEach((k) => found[i].delete(k)));
}

/**
 * The action margin (#635): where most lines around the scene headings start. Without headings the smallest
 * indentation used by more than a few lines. Numbered shots, notes or a page further left never move it.
 */
export function marginOf(lines: readonly { indent: number; text: string }[]): number {
  const counts = new Map<number, number>();
  const heads = new Map<number, number>();
  let headings = 0;
  for (const l of lines) {
    const i = Math.round(l.indent);
    counts.set(i, (counts.get(i) ?? 0) + 1);
    if (!SCENE_RE.test(l.text.trim())) continue;
    headings++;
    heads.set(i, (heads.get(i) ?? 0) + 1);
  }
  const most = (of: Map<number, number>, from = -Infinity, to = Infinity) => {
    let at = Infinity;
    for (const [i, n] of of) if (i >= from && i <= to && (at === Infinity || n > of.get(at)! || (n === of.get(at)! && i < at))) at = i;
    return at;
  };
  const head = most(heads);
  if (headings && heads.get(head)! * 2 >= headings) {
    let left = 0;
    for (const [i, n] of counts) if (i < head - 3) left += n;
    // Headings in the middle of the page are no margin.
    if (left <= lines.length * 0.2) return most(counts, head - 2, head + 3);
  }
  let used = Infinity;
  let all = Infinity;
  for (const [i, n] of counts) {
    all = Math.min(all, i);
    if (n > Math.max(1, Math.min(5, lines.length * 0.02))) used = Math.min(used, i);
  }
  return Number.isFinite(used) ? used : all;
}

/** Moves a page printed a few characters aside back to the columns of the others (#635): only when its lines then fit them. */
function alignPages(lines: LayoutLine[]): void {
  const pages = new Map<number, LayoutLine[]>();
  const counts = new Map<number, number>();
  let all = 0;
  for (const l of lines) {
    if (!l.page || l.para) continue;
    const ls = pages.get(l.page);
    if (ls) ls.push(l);
    else pages.set(l.page, [l]);
    if (l.dual) continue;
    all++;
    counts.set(Math.round(l.indent), (counts.get(Math.round(l.indent)) ?? 0) + 1);
  }
  if (pages.size < 3) return;
  for (const [page, ls] of pages) {
    if (page === 1 && !ls.some((l) => SCENE_RE.test(l.text))) continue; // a title page has columns of its own
    const at = ls.filter((l) => !l.dual).map((l) => Math.round(l.indent));
    if (at.length < 10) continue;
    // The columns of the other pages.
    const own = new Map<number, number>();
    for (const i of at) own.set(i, (own.get(i) ?? 0) + 1);
    const usual = (i: number) => (counts.get(i) ?? 0) - (own.get(i) ?? 0) >= Math.max(1, (all - at.length) * 0.05);
    const fit = (by: number) => at.filter((i) => usual(i + by));
    if (fit(0).length > at.length * 0.4) continue;
    let best = 0;
    for (let by = -8; by <= 8; by++) if (fit(by).length > fit(best).length) best = by;
    // Action, dialogue and names: a letter or a song in one column is no moved page.
    if (fit(best).length >= at.length * 0.8 && new Set(fit(best)).size >= 3) for (const l of ls) l.indent += best;
  }
}

/**
 * Whether plain text is laid out like a printed screenplay (cues and dialogue indented) – else it is read
 * as Fountain. At least 3 lines and a tenth of the text indented by 8 or more characters past the margin.
 */
export function looksLaidOut(lines: LayoutLine[]): boolean {
  const ls = lines.filter((l) => l.text.trim());
  if (ls.length < 3) return false;
  const m = marginOf(ls);
  const deep = ls.filter((l) => l.indent - m >= 8).length;
  return deep >= 3 && deep >= ls.length / 10;
}

/** Plain text → lines with their indentation (tabs = 4 spaces, form feed = a new page). */
export function textLines(src: string): LayoutLine[] {
  const out: LayoutLine[] = [];
  let blank = true;
  let page = 1;
  const paged = src.includes('\f');
  for (let raw of src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    if (raw.includes('\f')) {
      page += raw.split('\f').length - 1;
      raw = raw.replace(/\f/g, '');
    }
    const line = raw.replace(/\t/g, '    ').trimEnd();
    const text = line.trimStart();
    if (!text) {
      blank = true;
      continue;
    }
    out.push({ text, indent: line.length - text.length, blank, page: paged ? page : undefined });
    blank = false;
  }
  return out;
}

interface DualLine {
  line: LayoutLine;
  text: string;
}

/** One line's element type from its distance past the margin, its capitals and what came before. */
function classify(l: LayoutLine, r: number, prev: ElementType | null, joined: boolean, openParen: boolean): ElementType {
  const t = l.text.trim();
  const caps = l.caps || isAllCaps(t);
  // A style naming an element (Word) wins – also shot, general text and act break (#297, D-153).
  if (l.hint) return l.hint;
  if (l.scene) return 'scene';
  const inDialogue = joined && (prev === 'character' || prev === 'parenthetical' || prev === 'dialogue');
  if (r < 12 && SCENE_RE.test(splitSceneNumber(t).text)) return 'scene';
  if (caps && t.length <= 60 && (TRANSITION.test(t) ? r >= 25 || /(?:TO|NA):$/u.test(t) || /^FADE /.test(t) : r >= 40)) return 'transition';
  if (openParen && prev === 'parenthetical' && joined) return 'parenthetical';
  if (t.startsWith('(') && r >= 8 && r < 30 && (inDialogue || r >= 12)) return 'parenthetical';
  // A cue: the name in capitals, its extension may not be ("PETR (mimo obraz)").
  if (r >= 15 && r < 45 && t.length <= 50 && !t.endsWith('.') && (l.caps || isAllCaps(cueName(t)))) return 'character';
  if (r >= 4 && r < 25 && inDialogue) return 'dialogue';
  return 'action';
}

/** What a sentence in capitals begins with, never a name with a full stop. */
const NO_CUE = /^(?:FADE|CUT|SMASH|MATCH|JUMP|DISSOLVE|STŘIH|ROZTMÍVAČKA|ZATMÍVAČKA|THE END|KONEC)(?=[^\p{L}]|$)/u;

/**
 * Names that end with a full stop („VIC JR.“, „S.“, #690): only in the column of the names, apart from what is
 * above, with a line right under them that stands where the others say theirs, and an abbreviation or a name that
 * comes again. In doubt none – „PRÁSK.“ and „MILÁ JANO.“ stay action.
 */
function dottedCues(lines: readonly LayoutLine[], start: number, m: number): Set<number> {
  /** Where the line said under a name starts (an aside skipped); null = nothing is said. */
  const under = (i: number): number | null => {
    for (let k = i + 1, open = false; k < i + 6; k++) {
      const l = lines[k];
      if (!l || l.dual || l.hint || l.page !== lines[i].page || (l.blank && !l.para)) return null;
      const t = l.text.trim();
      if (!open && !t.startsWith('(')) return l.indent - m >= 4 && l.indent <= lines[i].indent - 2 && !SCENE_RE.test(t) ? l.indent : null;
      open = !/\)\s*$/.test(t);
    }
    return null;
  };
  let names = 0;
  /** Where they start, in tenths of a character: few places also in a hostile file. */
  const places = new Set<number>();
  const said = new Map<number, number>();
  const dotted: { i: number; at: number; name: string }[] = [];
  const times = new Map<string, number>();
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    const t = l.text.trim();
    const r = l.indent - m;
    if (l.dual || l.hint || l.scene || r < 15 || r >= 45 || t.length > 50 || !(l.caps || isAllCaps(cueName(t)))) continue;
    const dot = t.endsWith('.');
    if (dot && (t.endsWith('..') || t.split(/\s+/).length > 4 || NO_CUE.test(t) || !(l.blank || l.para || i === start || lines[i - 1].page !== l.page))) continue;
    const at = under(i);
    if (at === null) continue;
    said.set(Math.round(at), (said.get(Math.round(at)) ?? 0) + 1);
    const name = cueName(t).replace(/\.$/, '').toUpperCase();
    times.set(name, (times.get(name) ?? 0) + 1);
    if (dot) dotted.push({ i, at, name });
    else {
      names++;
      places.add(Math.round(l.indent * 10));
    }
  }
  let column = NaN;
  let most = 0;
  for (const [at, n] of said) if (n > most) [column, most] = [at, n];
  const nameColumn = (x: number) => names < 3 || [...places].some((n) => Math.abs(n - x * 10) <= 30);
  /** The only one in the script: at the distances every screenplay has. */
  const usual = (d: { i: number; at: number }) => lines[d.i].indent - m >= 18 && d.at - m >= 8 && d.at - m <= 13;
  /** „VIC JR.“, „MRS. K.“, or a whole word that is there more than once. */
  const isName = (d: { name: string }) => /(?:^|[^\p{L}])\p{L}{1,3}$/u.test(d.name) || (times.get(d.name) ?? 0) > 1;
  return new Set(dotted.filter((d) => isName(d) && nameColumn(lines[d.i].indent) && (most >= 2 ? Math.abs(d.at - column) <= 1.5 : usual(d))).map((d) => d.i));
}

/**
 * Whether the title ends before line `i` of a PDF's title page and its subtitle begins (#690): smaller letters, or a
 * space between them that says so. A title of two lines printed apart has the same letters and capitals: one title, as before.
 */
function subtitleAt(head: readonly LayoutLine[], i: number, centred: (l: LayoutLine) => boolean): boolean {
  const [a, b] = [head[i - 1], head[i]];
  if (!a?.size || !b.size || !centred(a) || !centred(b)) return false;
  // Larger letters: the title itself („Studio uvádí / MŮJ FILM“), also when only the line after it has them.
  const after = head[i + 1];
  if (b.size > a.size * 1.1 || (after?.size && centred(after) && after.size > b.size * 1.1 && after.size > a.size * 0.9)) return false;
  if (b.size <= a.size * 0.8) return true;
  const spaced = (l: LayoutLine) => (l.space ?? 0) >= 1.6;
  const caps = (l: LayoutLine) => isAllCaps(l.text);
  if (!spaced(b) || /^\p{Ll}/u.test(b.text) || (caps(b) && !caps(a))) return false;
  const tight = (from: number, to: number) => head.slice(from, to).some((l, k) => from + k > 0 && !spaced(l) && centred(l) && centred(head[from + k - 1]));
  // Lines of the title right under each other, then a space; else other letters, or a page not spaced throughout.
  return tight(0, i) || (caps(a) ? !caps(b) : tight(0, head.length));
}

/** What the import says about the page headers it left out. */
function headersText(n: number, sample: string): string {
  const text = sample.length > 80 ? `${clipText(sample, 80).trimEnd()}…` : sample;
  return `${pluralForm(n, 'Vynechán', 'Vynechány', 'Vynecháno')} ${n} ${pluralForm(n, 'řádek hlavičky nebo patičky', 'řádky hlaviček a patiček', 'řádků hlaviček a patiček')} stran${n > 1 ? ', nejčastěji' : ':'} „${text}“.`;
}

/**
 * Laid-out lines → script elements. Wrapped lines of one element are joined (a space between, as the page
 * wrapped them); a Word paragraph is always one element. Page numbers and headers, (MORE) and CONTINUED are left out;
 * page 1 (or the text before the first heading) without a heading and a cue is the title page.
 */
export function layoutToScript(input: LayoutLine[]): LayoutScript {
  let dropped = 0;
  // Headers left out by their wording (numbers aside): the preview shows the most frequent one.
  const headers = new Map<string, { n: number; text: string }>();
  const pages = new Map<number, LayoutLine[]>();
  for (const l of input) {
    const p = l.page ?? 0;
    if (!pages.has(p)) pages.set(p, []);
    pages.get(p)!.push(l);
  }
  const lines: LayoutLine[] = [];
  /** The first line after a dropped (MORE): a "NAME (CONT'D)" there continues the dialogue. */
  const afterMore = new Set<LayoutLine>();
  let more = false;
  // Page headers of printed pages: found by the PDF reader, else (text with form feeds) here.
  const printed = [...pages].filter(([p, ls]) => p > 0 && !ls.some((l) => l.para || l.drop !== undefined)).map(([, ls]) => ls);
  const furniture = new Map(pageFurniture(printed.map((ls) => ls.map((l) => ({ text: l.text, gap: !!l.blank }))), true).map((s, i) => [printed[i], s]));
  for (const ls of pages.values()) {
    ls.forEach((l, i) => {
      const t = l.text.trim();
      const core = pageCore(t);
      if (PAGE_NOISE.test(core) || l.drop || furniture.get(ls)?.has(i) || (!l.para && /^\*+$/.test(t))) {
        dropped++;
        const bare = withoutMarks(t);
        if (!PAGE_NOISE.test(core) && !PAGE_NUMBER.test(bare) && !PAGE_LETTER.test(bare) && !/^\*+$/.test(t)) {
          const key = t.replace(/\d+/g, '#');
          const h = headers.get(key);
          if (h) h.n++;
          else headers.set(key, { n: 1, text: t });
        }
        if (/^\((?:MORE|VÍCE)\)$/iu.test(core)) more = true;
        // The gap the dropped line left stays a gap.
        if (l.blank && ls[i + 1]) ls[i + 1] = { ...ls[i + 1], blank: true };
        return;
      }
      if (!l.para) l = { ...l, text: withoutMarks(t) };
      if (more) afterMore.add(l);
      more = false;
      lines.push(l);
    });
  }
  // ---- scene numbers (#604): a line with the same number at both ends is a heading in a script that numbers its
  // headings so; a number only after the heading counts when at least half of the headings have one („INT. POKOJ 12“ is a room).
  let both = 0;
  let heads = 0;
  const after: string[] = [];
  for (const l of lines) {
    const t = l.text.trim();
    const pair = l.pair ? null : numberPair(t);
    if (SCENE_RE.test(l.pair ? '' : l.sceneNo ? t : splitSceneNumber(t).text)) {
      heads++;
      if (l.sceneNo || (pair && SCENE_RE.test(pair.text))) both++;
      else if (!numberedHeading(t)) {
        const h = headingNumber(t);
        if (h) after.push(h.no);
      }
    }
  }
  // Scene numbers go up and none is there twice – „DEN 1“, „DEN 1“, „NOC 2“ are days.
  const inOrder = after.every((n, i) => !i || Number(/\d+/.exec(n)![0]) >= Number(/\d+/.exec(after[i - 1])![0]));
  const numberAfter = after.length >= 3 && after.length * 2 >= heads && inOrder && new Set(after).size === after.length;
  lines.forEach((l, i) => {
    const t = l.text.trim();
    const pair = l.pair ? { text: t, no: l.sceneNo! } : l.para || l.hint || l.dual || l.sceneNo ? null : numberPair(t);
    if (!pair || SCENE_RE.test(pair.text)) return;
    const next: LayoutLine | null = both >= 2 && (l.pair || isAllCaps(pair.text)) ? { ...l, text: pair.text, sceneNo: pair.no, scene: true, pair: undefined } : l.pair ? { ...l, text: `${pair.no} ${t} ${pair.no}`, sceneNo: undefined, pair: undefined } : null;
    if (!next) return;
    if (afterMore.has(l)) afterMore.add(next);
    lines[i] = next;
  });
  alignPages(lines);
  const margin = lines.length ? marginOf(lines.filter((l) => !l.align && !l.dual)) : 0;
  const m = Number.isFinite(margin) ? margin : 0;

  // ---- title page: page 1 without a heading and a cue, or (no pages) what comes before the first heading
  const firstScene = lines.findIndex((l) => l.scene || (SCENE_RE.test(splitSceneNumber(l.text.trim()).text) && l.indent - m < 12));
  let start = 0;
  let meta: Partial<TitleMeta> = {};
  const paged = lines.some((l) => (l.page ?? 0) > 0);
  // Without pages the script starts at the first heading – or at FADE IN:, ACT ONE … before it.
  const opener = lines.findIndex((l) => {
    const t = l.text.trim();
    return t.length <= 60 && isAllCaps(t) && (OPENER.test(t) || (TRANSITION.test(t) && !TITLE_LABEL.test(t)));
  });
  const scriptStart = opener >= 0 && (firstScene < 0 || opener < firstScene) ? opener : firstScene;
  const titleEnd = paged ? lines.findIndex((l) => (l.page ?? 0) > 1) : scriptStart;
  if (titleEnd > 0 && (scriptStart < 0 || scriptStart >= titleEnd)) {
    const head = lines.slice(0, titleEnd);
    // A title page has no dialogue: a cue followed by an indented line means the script starts here.
    const script = head.some((l, i) => !!l.dual || (!l.align && l.indent - m >= 15 && l.text.length <= 50 && isAllCaps(cueName(l.text.trim())) && head[i + 1] && !head[i + 1].blank && head[i + 1].indent - m >= 4 && head[i + 1].indent - m < 15));
    if (!script && head.length <= 40) {
      const alignOf = (l: LayoutLine) => (l.align === 'right' ? 'Right' : l.align === 'center' || (!l.align && l.indent - m >= 10) ? 'Center' : 'Left');
      const centred = (l: LayoutLine) => alignOf(l) === 'Center';
      // An empty line tells the subtitle from the title (as in an FDX, #627).
      meta = titleMeta(head.flatMap((l, i) => [...(subtitleAt(head, i, centred) ? [{ align: 'Center', text: '' }] : []), { align: alignOf(l), text: l.text.trim() }]));
      start = titleEnd;
    }
  }

  // ---- elements
  const blocks: Block[] = [];
  const numbers: Record<string, string> = {};
  let prev: ElementType | null = null;
  let last: Block | null = null;
  let openParen = false;
  let lastCue = '';
  const flushDual: DualLine[] = [];
  const emit = (type: ElementType, text: string, l: LayoutLine, join: boolean) => {
    if (join && last && last.type === type && (type === 'action' || type === 'dialogue' || type === 'parenthetical')) {
      last.text += ' ' + text;
    } else {
      last = { id: uid(), type, text };
      blocks.push(last);
      if (type === 'scene' && l.sceneNo && SCENE_NO.test(l.sceneNo.toUpperCase())) numbers[last.id] = l.sceneNo.toUpperCase();
    }
  };
  const dualOut = () => {
    // Dual dialogue: the left column, then the right one – marked as its second speech (#350, D-170).
    for (const side of ['left', 'right'] as const) {
      let p: ElementType | null = null;
      let open = false;
      let name = '';
      const column = flushDual.filter((d) => d.line.dual === side);
      for (let k = 0; k < column.length; k++) {
        const c = column[k];
        // "PETR (CONT'D)" on top of the next page: the column split there goes on – no new line (#350, D-170).
        const wrapped = !!column[k + 1] && isContd(column[k + 1].text);
        if (p !== null && c.text.length <= SHORT && (wrapped || CONTD_RE.test(c.text)) && cueName(c.text).toUpperCase() === name) {
          open = false;
          if (wrapped) k++;
          continue;
        }
        if (p === null && wrapped) c.text += ` ${column[++k].text}`;
        const type: ElementType = p === null ? 'character' : open || c.text.startsWith('(') ? 'parenthetical' : 'dialogue';
        emit(type, type === 'character' ? roundExtension(c.text.replace(/\s+/g, ' ')) : c.text, c.line, type === p && !c.line.blank && (type === 'dialogue' || open));
        // The right column's cue: side by side again (#350, D-170).
        const cue = last as Block | null;
        if (type === 'character' && side === 'right' && cue) cue.dual = 1;
        if (type === 'character') name = cueName(c.text).toUpperCase();
        open = type === 'parenthetical' && !/\)\s*$/.test(c.text);
        p = type;
      }
    }
    flushDual.length = 0;
    prev = 'dialogue';
  };
  /** Whether line `i` in the place of a name has something said under it (also on the next page, also after another name). */
  const speaks = (i: number): boolean => {
    for (let k = i; k < i + 6; k++) {
      const next = lines[k + 1];
      if (!next || next.dual) return false;
      const r = next.indent - m;
      const t = next.text.trim();
      if (next.hint) return next.hint === 'dialogue' || next.hint === 'parenthetical';
      if (r < 4 || r >= 45 || next.scene || SCENE_RE.test(t)) return false;
      if (t.startsWith('(')) return r < 30;
      if (classify(next, r, null, false, false) !== 'character') return r < 25;
      // Two names right under each other share what is said.
      if (CONTD_RE.test(t) && cueName(t).toUpperCase() === cueName(lines[k].text.trim()).toUpperCase()) return true;
      if (next.blank || next.page !== lines[k].page) return false;
    }
    return false; // a column of names is a list
  };
  const dotted = dottedCues(lines, start, m);
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (l.dual) {
      if (l.pairStart && flushDual.length && !flushDual[flushDual.length - 1].line.pairStart) dualOut();
      flushDual.push({ line: l, text: l.text.trim() });
      continue;
    }
    if (flushDual.length) dualOut();
    const joined = !l.blank || !!l.para;
    let text = l.text.trim();
    const r = l.indent - m;
    let type: ElementType = dotted.has(i) ? 'character' : classify(l, r, prev, joined, openParen);
    // Capitals in the place of a name (#623): an act, or a caption („THE END“) when nobody speaks under them.
    let alone = false;
    if (!l.hint && text.length <= 60 && (l.caps || isAllCaps(text)) && (type === 'character' || (type === 'action' && !!l.blank && (!lines[i + 1] || !!lines[i + 1].blank || lines[i + 1].page !== l.page)))) {
      const name = text.toUpperCase();
      if (ACT_LINE.test(name) || (ACT_WORD.test(name) && !speaks(i))) type = 'act';
    }
    if (type === 'character' && !l.hint && !afterMore.has(l) && !CONTD_RE.test(text) && !speaks(i)) {
      type = 'action';
      alone = true;
    }
    // "PETR (CONT'D)" after a page's (MORE): the same dialogue goes on – no new cue.
    if (type === 'character' && afterMore.has(l) && lastCue && cueName(text).toUpperCase() === lastCue) {
      prev = 'dialogue';
      openParen = false;
      continue;
    }
    if (type === 'character') lastCue = cueName(text).toUpperCase();
    if (type === 'scene' && !l.sceneNo) {
      const s = numberedHeading(text) ?? (numberAfter ? headingNumber(text) : null);
      if (s) {
        text = s.text;
        l.sceneNo = s.no;
      }
    }
    // A wrapped line of the same element: joined (Word paragraphs never).
    const join = !alone && !l.para && !l.blank && prev === type && (type === 'action' || type === 'dialogue' || (type === 'parenthetical' && openParen));
    if (type === 'character') text = l.hint ? text.replace(/\s+/g, ' ') : roundExtension(text.replace(/\s+/g, ' '));
    emit(type, text, l, join);
    openParen = type === 'parenthetical' && !/\)\s*$/.test(text);
    prev = alone ? null : type;
  }
  if (flushDual.length) dualOut();
  const { sceneLock, note } = lockFromNumbers(blocks, numbers);
  const left = [...headers.values()];
  const count = left.reduce((n, h) => n + h.n, 0);
  return { meta, blocks, sceneLock, dropped, numbersNote: note, headers: count, headersNote: count ? headersText(count, left.reduce((a, b) => (b.n > a.n ? b : a)).text) : null };
}
