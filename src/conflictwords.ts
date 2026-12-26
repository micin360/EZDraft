/**
 * A version of a conflict record in words (#618): what the project keeps as a mark or a number (a plot line's id, a
 * status, a type, a colour, a lock …) as the user knows it. Only for showing – the record keeps the value itself
 * (what „use the other“ writes). Apart from conflicts.ts, which the modules with these names import.
 */
import { BIBLE_LABELS } from './bible';
import { catInfo } from './breakdowntags';
import { itemThere } from './conflicts';
import { BANNER_LABELS, formatEighths } from './schedule';
import { formatSpec } from './scriptformats';
import { isScriptLang, scriptLangLabel } from './scriptlang';
import {
  BUDGET_CATEGORIES,
  BUDGET_UNITS,
  CARD_TYPE_LABELS,
  CITE_STYLES,
  ELEMENT_LABELS,
  laneOf,
  NOTE_KINDS,
  REF_TYPES,
  SHOT_ANGLES,
  SHOT_SIZES,
  STORED_FORMATS,
  type MergeConflict,
  type Project,
  type StoredFormat,
} from './types';

/** Fields written by the user: shown exactly as they are (a name „true“ is a name). */
const TEXTS = new Set(['text', 'title', 'name', 'description', 'note', 'notes', 'synopsis', 'label', 'quote', 'heading', 'move', 'n']);
/** Yes / no fields left out of the project when „no“. */
const SWITCHES = new Set(['done', 'resolved', 'dual', 'tpl', 'readme', 'std', 'breakAnywhere', 'splitDual', 'perShootDay', 'hfFirst']);

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const labelOf = (list: readonly { id: string; label: string }[], id: string) => list.find((x) => x.id === id)?.label;
const nameOr = (x: { name?: string } | undefined, gone: string) => (x ? x.name?.trim() || 'Bez názvu' : gone);

/** A colour „#e5484d“ in words with its code (two shades of one colour stay apart), e.g. „červená (#e5484d)“; else null. */
export function colorWords(v: string): string | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  if (!m) return null;
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16));
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const name = () => {
    if (d < 24) return max > 235 ? 'bílá' : max < 32 ? 'černá' : 'šedá';
    const h = ((max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
    if (h < 12 || h >= 345) return 'červená';
    if (h < 40) return max < 170 ? 'hnědá' : 'oranžová';
    if (h < 70) return 'žlutá';
    if (h < 160) return 'zelená';
    if (h < 195) return 'tyrkysová';
    if (h < 250) return 'modrá';
    return h < 300 ? 'fialová' : 'růžová';
  };
  return `${name()} (${v.toLowerCase()})`;
}

/** A person of an assignment, an author or a revision colour by name, a list of them (or of texts) with commas; null = something else. */
function namesOf(x: unknown): string | null {
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) {
    const all = x.map(namesOf);
    return all.length && all.every((n): n is string => !!n) ? all.join(', ') : null;
  }
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string).trim() : '');
  // (Only of these: an object with anything else is not told by a part of it.)
  if (Object.keys(o).some((k) => !['n', 'u', 'family', 'given', 'literal', 'name', 'paper', 'mark'].includes(k))) return null;
  // (Two palettes may differ in a colour alone.)
  if (s('name')) return [s('paper'), s('mark')].some(Boolean) ? `${s('name')} (${[s('paper'), s('mark')].filter(Boolean).join(' / ')})` : s('name');
  return s('n') || s('literal') || [s('given'), s('family')].filter(Boolean).join(' ') || null;
}

/** A value of a known field in words; undefined = the field has none (the general rules decide). */
function fieldWords(p: Project, col: string, field: string, v: string): string | undefined {
  const lineOfScript = col === 'blocks' || col === 'sblk';
  if (lineOfScript && field === 'color') return `Dějová linka: ${v ? nameOr(laneOf(p.beatBoard.lanes, v), 'smazaná linka') : 'žádná'}`;
  if (lineOfScript && field === 'dual') return `Dvojitý dialog: ${v === '' || v === '0' ? 'ne' : 'ano'}`;
  if ((lineOfScript || col === 'alt') && field === 'type') return own(ELEMENT_LABELS as Record<string, string>, v);
  if (col === 'wmark' && field === 's' && v) return nameOr(p.work?.statuses.find((x) => x.id === v), 'smazaný stav');
  if (col === 'btype') {
    const t = /^\{"t":"([a-z]+)"\}$/.exec(v)?.[1] ?? v;
    return t ? own(CARD_TYPE_LABELS as Record<string, string>, t) : CARD_TYPE_LABELS.scene;
  }
  if (field === 'sceneId' && v) {
    const b = p.blocks.find((x) => x.id === v);
    return b ? b.text.trim() || 'Scéna bez názvu' : 'smazaná scéna';
  }
  switch (`${col}.${field}`) {
    case 'f.lock':
      return v === 'true' ? 'zamčeno' : v === 'false' ? 'odemčeno' : undefined;
    case 'f.pageSize':
      return v === 'letter' ? 'US Letter' : v === 'a4' ? 'A4' : undefined;
    case 'f.rstyle':
      return labelOf(CITE_STYLES, v || 'iso690');
    case 'f.orphans':
      return v === 'delete' ? 'záběry smazat se scénou' : v ? undefined : 'záběry ponechat bez scény';
    case 'f.current':
      return v && v !== 'null' ? nameOr(p.revisions.list.find((x) => x.id === v), 'smazaná revize') : 'žádná';
    case 'f.format':
      return v ? (STORED_FORMATS.includes(v as StoredFormat) ? formatSpec(v as StoredFormat).name : undefined) : 'Film';
    case 'f.width':
      return v === '61' ? '61 znaků (Modern)' : v ? undefined : '60 znaků (Standard)';
    case 'f.lang':
      return isScriptLang(v) ? scriptLangLabel(v) : undefined;
    case 'strips.pageCountEighths':
      return v ? (Number(v) > 0 ? formatEighths(Number(v)) : undefined) : 'podle scénáře';
    case 'beats.laneId':
      return v ? nameOr(p.beatBoard.lanes.find((x) => x.id === v), 'smazaná linka') : undefined;
    case 'beats.color':
      return v ? undefined : 'barva linky';
    case 'notes.tag':
      return v ? nameOr(p.noteTags.find((x) => x.id === v), 'smazaný štítek') : undefined;
    case 'shots.size': {
      const x = SHOT_SIZES.find((y) => y.id === v);
      return x ? `${x.label} – ${x.hint}` : undefined;
    }
    case 'shots.angle':
      return labelOf(SHOT_ANGLES, v);
    case 'bible.kind':
      return own(BIBLE_LABELS as Record<string, { one: string }>, v)?.one;
    case 'bible.bd':
      return v ? catInfo(v, p.bible)?.label ?? 'smazaná kategorie' : undefined;
    case 'bmark.entityId':
      return v ? nameOr(p.bible.entities.find((x) => x.id === v), 'smazaná položka') : undefined;
    case 'rnote.kind':
      return labelOf(NOTE_KINDS, v || 'research');
    case 'rnote.ref':
    case 'rcite.ref': {
      const x = v ? p.research?.refs.find((y) => y.id === v) : undefined;
      return v ? (x ? x.title.trim() || 'Bez názvu' : 'smazaný zdroj') : undefined;
    }
    case 'rref.type':
      return labelOf(REF_TYPES, v);
    case 'budget.category':
      return BUDGET_CATEGORIES.find((x) => x.id === v)?.name;
    case 'budget.unit':
      return own(BUDGET_UNITS as Record<string, string>, v);
    case 'strips.bannerKind':
      return own(BANNER_LABELS as Record<string, string>, v);
  }
  return undefined;
}

/**
 * A version of a record as shown in the list and the team report. '' = nothing there (the caller says so in its
 * words) – unless „nothing“ means something: no plot line, a switch turned off.
 */
export function shownVersion(p: Project, c: MergeConflict, v: string): string {
  const pl = c.place;
  if (!pl || c.kind === 'text' || c.kind === 'image' || c.kind === 'copy' || c.kind === 'summary') return v;
  // The version of an item that is gone (a record of an app before #618): nothing is there.
  if (v === '' && pl.col !== 'f' && !itemThere(p, pl)) return '';
  // (The place of a whole value is its item: „lock“, „pageSize“ …)
  const field = pl.field.replace(/^.*\./, '').replace(/\[.*$/, '') || pl.item;
  if (TEXTS.has(field) || (pl.col === 'f' && pl.item === 'meta' && field !== 'hfFirst' && field !== 'lang')) return v;
  // (A revision against none is recorded as JSON, with its quotes. Never a text the user wrote.)
  if (field === 'current' && /^".*"$/.test(v)) {
    try {
      v = JSON.parse(v) as string;
    } catch {
      // kept as it is
    }
  }
  const known = fieldWords(p, pl.col, field, v);
  if (known !== undefined) return known;
  if (SWITCHES.has(field)) return v === '' || v === 'false' || v === '0' ? 'ne' : v === 'true' || v === '1' ? 'ano' : v;
  if (field === 'color' || field === 'paper' || field === 'mark') return colorWords(v) ?? v;
  if (v === 'true') return 'ano';
  if (v === 'false') return 'ne';
  if (v[0] !== '[' && v[0] !== '{') return v;
  try {
    return namesOf(JSON.parse(v)) ?? v;
  } catch {
    return v;
  }
}
