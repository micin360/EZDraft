/**
 * The title page as Final Draft keeps it (#622, D-221): it has no fields and no positions – only paragraphs, and
 * the empty ones among them put the title a third down the page and the contacts at its bottom. The places are
 * those of the printed title page (titlePageEl, titlepage.css); reading the file back skips the empty ones.
 */
import { linesPerPage, textLines } from './paginate';
import type { TitleMeta } from './types';

export interface TitleRow {
  align: 'Left' | 'Center' | 'Right';
  /** '' = an empty paragraph. */
  text: string;
}

/** The text column in characters (6", 10 per inch), as FDX_TITLE_SPEC sets it. */
const WIDTH = 60;
/** Lines above the title: 3.3" from the top of the paper = 2.3" under the margin. */
export const FDX_TITLE_TOP = 14;
/**
 * Lines the page is filled to. An FDX file does not say its paper, so the shorter one (Letter, 54 lines) counts for
 * an A4 project too; two lines stay free for a program that fits less – the contacts never go to a second page.
 */
export const FDX_TITLE_LINES = linesPerPage('letter') - 2;

/** One field: its lines after `space` empty ones (none before the first field of its block). */
type Field = [align: TitleRow['align'], text: string | undefined, space: number];

function block(fields: Field[], blanks: boolean, out: TitleRow[] = []): TitleRow[] {
  for (const [align, text, space] of fields) {
    const lines = (text ?? '').trim().split('\n').map((l) => l.trim());
    if (!lines[0]) continue;
    if (out.length && blanks) for (let i = 0; i < space; i++) out.push({ align, text: '' });
    for (const l of lines) if (l || blanks) out.push({ align, text: l });
  }
  return out;
}
const height = (rows: TitleRow[]) => rows.reduce((n, r) => n + textLines(r.text, WIDTH), 0);

/** The paragraphs of the title page from the top. What is too long for the page loses empty lines, never text. */
export function fdxTitleRows(m: TitleMeta): TitleRow[] {
  const empty = (n: number): TitleRow[] => Array.from({ length: Math.max(0, n) }, () => ({ align: 'Left', text: '' }));
  const rows = (blanks: boolean) => {
    // The spaces of titlepage.css (a missing title keeps its line – „Bez názvu“ when printed); the right
    // contact and the date above the left one (side by side they would be one paragraph with a tab and read back as
    // one text).
    const top = block([['Center', m.title, 0], ['Center', m.subtitle, 1], ['Center', m.credit, 4], ['Center', m.author, 1], ['Center', m.source, 1]], blanks, !m.title?.trim() && blanks ? empty(1) : []);
    const bottom = block([['Right', m.contactR, 0], ['Right', m.draftDate, 1], ['Left', m.contact, 1]], blanks);
    // Room above the title: at least one line stays between the two blocks.
    const gap = bottom.length ? 1 : 0;
    return { top, bottom, gap, free: FDX_TITLE_LINES - height(top) - height(bottom) - gap };
  };
  let r = rows(true);
  if (r.free < 0) r = rows(false);
  // The title goes up only when the rest would not fit.
  const above = Math.max(0, Math.min(FDX_TITLE_TOP, r.free));
  return [...empty(above), ...r.top, ...(r.bottom.length ? empty(r.gap + Math.max(0, r.free - above)) : []), ...r.bottom];
}
