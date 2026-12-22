/**
 * Screenplay elements recognised from page layout (#301): plain text with indentation, PDF text lines
 * and Word paragraphs. The industry layout puts each element at its own distance from the action margin
 * (Courier 12 pt, 10 characters per inch): action and scene headings at 0, dialogue ≈ 10, parentheticals
 * ≈ 15, character cues ≈ 22, transitions ≈ 40+ characters. Capitals tell cues, headings and transitions
 * from the rest. Pure functions – no DOM, no file access.
 *
 * Mapped to the six element types EZDraft has today; a new type (#10, #297) gets its own branch in
 * `classify` (e.g. a Shot is now action).
 */
import { lockFromNumbers, SCENE_NO, titleMeta } from './fdx';
import { SCENE_RE } from './scenes';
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
  /** Second column of dual dialogue (PDF): kept after the first column. */
  dual?: 'left' | 'right';
}

export interface LayoutScript {
  meta: Partial<TitleMeta>;
  blocks: Block[];
  sceneLock: SceneLock | null;
  /** Page numbers, (MORE), CONTINUED … left out. */
  dropped: number;
}

const hasLetter = (s: string) => /\p{L}/u.test(s);
export const isAllCaps = (s: string) => hasLetter(s) && s === s.toUpperCase();
/** "PETR (V.O.)" / "PETR (CONT'D)" → "PETR". */
const cueName = (t: string) => t.replace(/\s*\^$/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
const TRANSITION = /^(?:FADE (?:IN|OUT|TO BLACK)|CUT TO BLACK|SMASH CUT|MATCH CUT|JUMP CUT|DISSOLVE|ROZTMÍVAČKA|ZATMÍVAČKA|STŘIH)\b|(?:TO|NA)[:.]$|:$/u;
/** Lines a page adds around the script (Final Draft, Fade In, WriterDuet …), never part of it. */
const PAGE_NOISE = /^(?:\(MORE\)|\(VÍCE\)|\(?CONTINUED\)?:?(?:\s*\(\d+\))?|\(?POKRAČOVÁNÍ\)?:?|\(?POKR\.\)?|CONT(?:'|’)D:?)$/iu;
const PAGE_NUMBER = /^(?:(?:page|strana|str\.)\s*)?\d{1,4}\.?(?:\s*(?:\/|of|z)\s*\d{1,4})?$/iu;

/** A scene number around a heading: "12 INT. KAVÁRNA - DEN 12" → number and heading. */
export function splitSceneNumber(t: string): { text: string; no?: string } {
  const m = /^([0-9]{1,4}[A-Z]{0,2}(?:\.[0-9]{1,2})?)\.?\s+(.*?)(?:\s+\1\.?)?\s*\*?$/u.exec(t);
  if (m && SCENE_RE.test(m[2])) return { text: m[2], no: m[1] };
  const r = /^(.*?)\s+([0-9]{1,4}[A-Z]{0,2})\.?$/u.exec(t);
  if (r && SCENE_RE.test(r[1])) return { text: r[1], no: r[2] };
  return { text: t };
}

/** The action margin: the smallest indentation used by more than one line (a stray line further left never moves it). */
function marginOf(lines: LayoutLine[]): number {
  const counts = new Map<number, number>();
  for (const l of lines) counts.set(Math.round(l.indent), (counts.get(Math.round(l.indent)) ?? 0) + 1);
  const used = [...counts.entries()].filter(([, n]) => n > 1).map(([i]) => i);
  const all = [...counts.keys()];
  return Math.min(...(used.length ? used : all));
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
    const line = raw.replace(/\t/g, '    ').replace(/\s+$/, '');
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
  if (l.hint && l.hint !== 'general') return l.hint;
  if (l.hint === 'general') return 'action';
  const inDialogue = joined && (prev === 'character' || prev === 'parenthetical' || prev === 'dialogue');
  if (r < 12 && SCENE_RE.test(splitSceneNumber(t).text)) return 'scene';
  if (caps && t.length <= 60 && (TRANSITION.test(t) ? r >= 25 || /(?:TO|NA):$/u.test(t) || /^FADE /.test(t) : r >= 40)) return 'transition';
  if (openParen && prev === 'parenthetical' && joined) return 'parenthetical';
  if (t.startsWith('(') && r >= 8 && r < 30 && (inDialogue || r >= 12)) return 'parenthetical';
  if (r >= 15 && r < 45 && caps && cueName(t) && t.length <= 50 && !t.endsWith('.')) return 'character';
  if (r >= 4 && r < 25 && inDialogue) return 'dialogue';
  return 'action';
}

/**
 * Laid-out lines → script elements. Wrapped lines of one element are joined (a space between, as the page
 * wrapped them); a Word paragraph is always one element. Page numbers, (MORE) and CONTINUED are left out;
 * page 1 (or the text before the first heading) without a heading and a cue is the title page.
 */
export function layoutToScript(input: LayoutLine[]): LayoutScript {
  let dropped = 0;
  const pages = new Map<number, LayoutLine[]>();
  for (const l of input) {
    const p = l.page ?? 0;
    if (!pages.has(p)) pages.set(p, []);
    pages.get(p)!.push(l);
  }
  const lines: LayoutLine[] = [];
  for (const [p, ls] of pages) {
    ls.forEach((l, i) => {
      const t = l.text.trim();
      // A page number only as the first or last line of a printed page (a "12." in the text stays).
      const edge = p > 0 && (i === 0 || i === ls.length - 1) && !l.para;
      if (PAGE_NOISE.test(t) || (edge && PAGE_NUMBER.test(t)) || (!l.para && /^\*+$/.test(t))) {
        dropped++;
        // The gap the dropped line left stays a gap.
        if (l.blank && ls[i + 1]) ls[i + 1] = { ...ls[i + 1], blank: true };
        return;
      }
      lines.push(l);
    });
  }
  const margin = lines.length ? marginOf(lines.filter((l) => !l.align && !l.dual)) : 0;
  const m = Number.isFinite(margin) ? margin : 0;

  // ---- title page: page 1 without a heading and a cue, or (no pages) what comes before the first heading
  const firstScene = lines.findIndex((l) => SCENE_RE.test(splitSceneNumber(l.text.trim()).text) && l.indent - m < 12);
  let start = 0;
  let meta: Partial<TitleMeta> = {};
  const paged = lines.some((l) => (l.page ?? 0) > 0);
  const titleEnd = paged ? lines.findIndex((l) => (l.page ?? 0) > 1) : firstScene;
  if (titleEnd > 0 && (firstScene < 0 || firstScene >= titleEnd)) {
    const head = lines.slice(0, titleEnd);
    // A title page has no dialogue: a cue followed by an indented line means the script starts here.
    const script = head.some((l, i) => !l.align && l.indent - m >= 15 && isAllCaps(l.text) && head[i + 1] && !head[i + 1].blank && head[i + 1].indent - m >= 4 && head[i + 1].indent - m < 15);
    if (!script && head.length <= 40) {
      meta = titleMeta(head.map((l) => ({ align: l.align === 'right' ? 'Right' : l.align === 'center' || (!l.align && l.indent - m >= 10) ? 'Center' : 'Left', text: l.text.trim() })));
      start = titleEnd;
    }
  }

  // ---- elements
  const blocks: Block[] = [];
  const numbers: Record<string, string> = {};
  let prev: ElementType | null = null;
  let last: Block | null = null;
  let openParen = false;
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
    // Dual dialogue: the left column, then the right one (EZDraft has them one after another, D-122).
    for (const side of ['left', 'right'] as const) {
      let p: ElementType | null = null;
      let open = false;
      for (const c of flushDual.filter((d) => d.line.dual === side)) {
        const type: ElementType = p === null ? 'character' : open || c.text.startsWith('(') ? 'parenthetical' : 'dialogue';
        emit(type, type === 'character' ? c.text.replace(/\s+/g, ' ') : c.text, c.line, type === p && !c.line.blank && (type === 'dialogue' || open));
        open = type === 'parenthetical' && !/\)\s*$/.test(c.text);
        p = type;
      }
    }
    flushDual.length = 0;
    prev = 'dialogue';
  };
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (l.dual) {
      flushDual.push({ line: l, text: l.text.trim() });
      continue;
    }
    if (flushDual.length) dualOut();
    const joined = !l.blank || !!l.para;
    let text = l.text.trim();
    const r = l.indent - m;
    let type = classify(l, r, prev, joined, openParen);
    if (type === 'scene') {
      const s = splitSceneNumber(text);
      text = s.text;
      if (s.no && !l.sceneNo) l.sceneNo = s.no;
    }
    // A wrapped line of the same element: joined (Word paragraphs never).
    const join = !l.para && !l.blank && prev === type && (type === 'action' || type === 'dialogue' || (type === 'parenthetical' && openParen));
    if (type === 'character') text = text.replace(/\s+/g, ' ');
    emit(type, text, l, join);
    openParen = type === 'parenthetical' && !/\)\s*$/.test(text);
    prev = type;
  }
  if (flushDual.length) dualOut();
  const { sceneLock } = lockFromNumbers(blocks, numbers);
  return { meta, blocks, sceneLock, dropped };
}
