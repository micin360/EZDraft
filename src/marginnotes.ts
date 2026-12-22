/**
 * Working notes in the margin of a printed script (#341, D-165, Q3 b): never in the text, so the pages are
 * the same as without them (and as in the editor). Each note is a small numbered box in the left margin of
 * its page, at the line of the text after it; boxes never overlap each other nor the scene numbers in that
 * margin. When a page's notes don't fit, a smaller type is tried; a note that still doesn't fit gets only its
 * number with „→ příloha“ (or, when not even that fits, a line „+ n dalších → příloha“ at the bottom) and is
 * printed in full on a page after the script – nothing is cut off without saying so.
 *
 * The layout is plain arithmetic (pure, tested): the margin type is the script's monospaced face, so its
 * lines are counted as the pagination counts the script's (`textLines`); positions are in script lines.
 */
import { textLines } from './paginate';

/** A size of the margin type: points, line height in script lines, characters per line of the box. */
export interface MarginFont {
  size: number;
  lh: number;
  chars: number;
}

/** The type tried first, then the smaller one (a page with many or long notes). */
export const MARGIN_FONTS: readonly MarginFont[] = [
  { size: 6.5, lh: 0.6, chars: 20 },
  { size: 5.5, lh: 0.5, chars: 24 },
];

/** The width of a margin box: `chars` characters of a monospaced face (0.6 em each). */
export const boxWidthPt = (f: MarginFont): number => Math.ceil(f.chars * 0.6 * f.size * 100) / 100 + 0.5;

/** Space between two boxes (script lines). */
const GAP = 0.25;

export interface MarginNote {
  /** Number of the note in the printed script (1, 2, …). */
  n: number;
  /** The script line of its page the note belongs at (the line of the text after it). */
  anchor: number;
  text: string;
}

export type MarginMode = 'full' | 'short' | 'none';

export interface MarginPlace {
  n: number;
  /** Top of the box (script lines from the top of the text area). */
  y: number;
  mode: MarginMode;
  /** Lines of the box in its type. */
  lines: number;
}

export interface MarginPage {
  font: MarginFont;
  places: MarginPlace[];
  /** „+ n dalších → příloha“ at this line, when some notes got no box at all. */
  more: { y: number; n: number } | null;
}

/** The text of a box: the number and the note, or the number pointing to the full text after the script. */
export const fullText = (m: Pick<MarginNote, 'n' | 'text'>): string => `${m.n}: ${m.text}`;
export const shortText = (m: Pick<MarginNote, 'n'>): string => `${m.n}: → příloha`;
export const moreText = (n: number): string => `+ ${n} → příloha`;

/** The lines of a box's text in a type. */
export const boxLines = (text: string, f: MarginFont): number => Math.max(1, textLines(text, f.chars));

/**
 * Places a page's notes (in the order of the script) into its margin between line 0 and `limit` (script
 * lines), around the `blocked` spans (scene numbers: [from, to) in script lines). Tries each type in turn
 * and takes the first in which every note is in full (else the last one).
 */
export function layoutMargin(notes: readonly MarginNote[], limit: number, blocked: readonly [number, number][] = [], fonts: readonly MarginFont[] = MARGIN_FONTS): MarginPage {
  let best: MarginPage | null = null;
  for (const f of fonts) {
    let page = place(notes, limit, blocked, f, 0);
    // Some notes got no box: one line kept at the bottom for „+ n dalších“ – above any scene number there.
    if (page.places.some((p) => p.mode === 'none')) {
      const my = moreLine(limit, blocked, f.lh);
      page = place(notes, limit, blocked, f, limit - my + GAP);
      const n = page.places.filter((p) => p.mode === 'none').length;
      if (n) page.more = { y: my, n };
    }
    best = page;
    if (page.places.every((p) => p.mode === 'full')) break;
  }
  return best ?? { font: fonts[0], places: [], more: null };
}

/** The top of the „+ n“ line: the lowest one of `h` lines that touches no blocked span. */
function moreLine(limit: number, blocked: readonly [number, number][], h: number): number {
  let y = limit - h;
  for (let moved = true; moved && y > 0; ) {
    moved = false;
    for (const [a, b] of blocked) {
      if (y < b && y + h > a) {
        y = a - h;
        moved = true;
      }
    }
  }
  return Math.max(0, y);
}

function place(notes: readonly MarginNote[], limit: number, blocked: readonly [number, number][], f: MarginFont, reserve: number): MarginPage {
  const end = limit - reserve;
  const spans = [...blocked].sort((a, b) => a[0] - b[0]);
  /** The first top at or below `y` where a box of `h` lines touches no scene number. */
  const free = (y: number, h: number): number => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const [a, b] of spans) {
        if (y < b && y + h > a) {
          y = b;
          moved = true;
        }
      }
    }
    return y;
  };
  /** A top for a box of `h` lines: at its line or below, else as low as it still fits; null = no room. */
  const fit = (cursor: number, anchor: number, h: number): number | null => {
    const y = free(Math.max(cursor, anchor), h);
    if (y + h <= end) return y;
    // Below its line there is no room: as close above the bottom as the boxes before it allow.
    const up = free(Math.max(cursor, end - h), h);
    return up + h <= end ? up : null;
  };
  const places: MarginPlace[] = [];
  let cursor = 0;
  for (const m of notes) {
    const lf = boxLines(fullText(m), f);
    const yf = fit(cursor, m.anchor, lf * f.lh);
    if (yf !== null) {
      places.push({ n: m.n, y: yf, mode: 'full', lines: lf });
      cursor = yf + lf * f.lh + GAP;
      continue;
    }
    const ls = boxLines(shortText(m), f);
    const ys = fit(cursor, m.anchor, ls * f.lh);
    if (ys !== null) {
      places.push({ n: m.n, y: ys, mode: 'short', lines: ls });
      cursor = ys + ls * f.lh + GAP;
    } else places.push({ n: m.n, y: 0, mode: 'none', lines: 0 });
  }
  return { font: f, places, more: null };
}
