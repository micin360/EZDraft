/**
 * Revision colours (#345, D-169): the project's ordered colour list (default: the industry order White →
 * Blue → Pink → Yellow → Green → Goldenrod → Buff → Salmon → Cherry), the colour and name of each revision
 * and the next revision. Pure logic (no DOM, testable in Node).
 *
 * A revision started by this app carries its own colour (`Revision.color`). One of an app before D-169 has
 * none: its colour and name come from its place in the project's colour list when it is read (D-169 Q1 c –
 * the industry order for every project); written into it only with the first real change of the revisions
 * (`settleColors`), never when a project is just opened (D-020). One whose name the user (or an FDX
 * import, #301) chose keeps the colour it had before D-169.
 */
import { LEGACY_REVISION_COLORS, REV_COLOR_NAME_MAX, REV_PALETTE_MAX, REVISION_COLORS, uid, type RevColor, type Revision, type RevisionState } from './types';
import { cleanShortText } from './shorttext';

/** The project's colour list (the first = the original draft). */
export const paletteOf = (rs: Pick<RevisionState, 'palette'>): RevColor[] => (rs.palette && rs.palette.length >= 2 ? rs.palette : REVISION_COLORS);

/** The name of the `colorIndex`-th colour of a list, „Modrá 2“ on its second round. */
export function colorName(list: RevColor[], colorIndex: number): string {
  const i = Math.max(0, Math.floor(colorIndex));
  const round = Math.floor(i / list.length);
  const base = list[i % list.length].name;
  return round ? `${base} ${round + 1}` : base;
}

/** The colour and name of a revision as shown (its own colour, else by its place – see the module's comment). */
export function revisionLook(rs: Pick<RevisionState, 'palette'>, r: Revision | undefined): { name: string; color: RevColor } {
  if (!r) return { name: '', color: paletteOf(rs)[0] };
  if (r.color) return { name: r.name, color: r.color };
  const ci = Math.max(0, Math.floor(r.colorIndex));
  // Named as an app before D-169 named it by its place: the industry order now, its name with it.
  if (r.name === colorName(LEGACY_REVISION_COLORS, ci)) {
    const list = paletteOf(rs);
    return { name: colorName(list, ci), color: list[ci % list.length] };
  }
  // Named by the user or an FDX import: the colour it had.
  return { name: r.name, color: LEGACY_REVISION_COLORS[ci % LEGACY_REVISION_COLORS.length] };
}

/** The colour of a revision (by id) – the mark and paper; none = the original draft. */
export const revisionColorOf = (rs: Pick<RevisionState, 'palette' | 'list'>, id: string | null | undefined): RevColor =>
  revisionLook(rs, id ? rs.list.find((r) => r.id === id) : undefined).color;

/**
 * A page's revision for its header (#345; the header templates' {{rev}}, D-168): the revision's name, its
 * colour's name and colours, its date and the header's text „Růžová revize · 22. 12. 2026“ (`day` formats
 * the date). An unknown id = the original draft (no text).
 */
export function revisionHeader(
  rs: Pick<RevisionState, 'palette' | 'list'>,
  id: string | null | undefined,
  day: (iso: string) => string = (iso) => iso.slice(0, 10),
): { name: string; colorName: string; paper: string; mark: string; date: string; text: string } {
  const r = id ? rs.list.find((x) => x.id === id) : undefined;
  const look = revisionLook(rs, r);
  if (!r) return { name: '', colorName: look.color.name, paper: look.color.paper, mark: look.color.mark, date: '', text: '' };
  const date = r.date ? day(r.date) : '';
  return { name: look.name, colorName: look.color.name, paper: look.color.paper, mark: look.color.mark, date, text: [`${look.name} revize`, date].filter(Boolean).join(' · ') };
}

/**
 * Writes the shown colour and name into every revision that has none (before the revisions or the colour
 * list change – then a later change of the list never recolours them). Returns whether anything changed.
 */
export function settleColors(rs: RevisionState): boolean {
  let changed = false;
  for (const r of rs.list) {
    if (r.color) continue;
    const look = revisionLook(rs, r);
    r.color = { ...look.color };
    r.name = look.name;
    changed = true;
  }
  return changed;
}

/** The next revision: the next colour of the project's list (White is the original draft – the first is Blue). */
export function nextRevision(rs: Pick<RevisionState, 'palette' | 'list'>, now = new Date().toISOString()): Revision {
  const list = paletteOf(rs);
  const colorIndex = rs.list.length + 1;
  return { id: 'r' + uid(), colorIndex, name: colorName(list, colorIndex), date: now, locked: false, color: { ...list[colorIndex % list.length] } };
}

// ------------------------------------------------------------------ the colour list

/** The mark colour (asterisks, underline) for a paper colour: the same hue, dark enough to read on white. */
export function markFor(paper: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(paper);
  if (!m) return '#8b8d98';
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  const l0 = (max + min) / 2;
  const s0 = d ? d / (1 - Math.abs(2 * l0 - 1)) : 0;
  // A grey stays grey; a colour gets saturated and dark – a light hue (yellow, green) darker still, until it reads
  // on white (luma under 0.42).
  const s = d ? Math.max(0.55, s0) : 0;
  const rgb = (l: number) => {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const k = l - c / 2;
    const v = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return v.map((y) => Math.min(1, Math.max(0, y + k)));
  };
  let l = d ? 0.42 : 0.55;
  for (let v = rgb(l); d && l > 0.12 && 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] >= 0.42; v = rgb(l)) l -= 0.02;
  return '#' + rgb(l).map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

/** A colour of the list from the user's name and paper colour (name cleaned, empty = „Barva“). */
export function makeColor(name: string, paper: string): RevColor {
  const p = /^#[0-9a-f]{6}$/i.test(paper) ? paper.toLowerCase() : '#ffffff';
  return { name: cleanShortText(name, REV_COLOR_NAME_MAX) || 'Barva', paper: p, mark: markFor(p) };
}

/** Whether a list is the default (industry) order – then the project keeps none of its own. */
export const isDefaultPalette = (list: RevColor[]): boolean => JSON.stringify(list) === JSON.stringify(REVISION_COLORS);

/**
 * Sets the project's colour list (the revisions keep their colours – settled first). The default order is
 * stored as none. Fewer than 2 colours are refused (false), more than REV_PALETTE_MAX cut.
 */
export function setPalette(rs: RevisionState, list: RevColor[]): boolean {
  if (list.length < 2) return false;
  settleColors(rs);
  const next = list.slice(0, REV_PALETTE_MAX).map((c) => ({ name: c.name, paper: c.paper, mark: c.mark }));
  if (isDefaultPalette(next)) delete rs.palette;
  else rs.palette = next;
  return true;
}

/** Edits of the colour list (a copy is returned; the dialog applies it with setPalette). */
export const paletteEdits = {
  add(list: RevColor[], c: RevColor): RevColor[] {
    return list.length >= REV_PALETTE_MAX ? list : [...list, c];
  },
  remove(list: RevColor[], i: number): RevColor[] {
    return list.length <= 2 || i < 0 || i >= list.length ? list : list.filter((_, k) => k !== i);
  },
  move(list: RevColor[], i: number, by: -1 | 1): RevColor[] {
    const j = i + by;
    if (i < 0 || i >= list.length || j < 0 || j >= list.length) return list;
    const out = [...list];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  },
  update(list: RevColor[], i: number, c: RevColor): RevColor[] {
    return i < 0 || i >= list.length ? list : list.map((x, k) => (k === i ? c : x));
  },
};
