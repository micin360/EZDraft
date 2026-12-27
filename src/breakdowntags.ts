/**
 * Scene breakdown with categories (#349, D-171) – pure logic, testable in Node.
 *
 *  - Categories: a fixed industry set (cast, extras, stunts, locations, props, wardrobe …) plus a project's
 *    own ones (`bible.cats`). An item of the breakdown is a Bible entity; its category is `bd`, or – missing –
 *    worked out from its kind and its free `category` text (projects from before D-171 read as they are,
 *    nothing is rewritten).
 *  - Marks: tagged text in the script, anchored like a citation (element id, offsets, the text; the script's
 *    text never changes). The scene of a mark is where its element is now – never stored.
 *  - The items of a scene: assigned by hand (`bible.links`), marked in its text, characters from its cues and
 *    the location from its heading – one function used by the panel, the sheet, the schedule and the budget.
 *  - Suggestions (never applied without a confirmation): Bible items and a small dictionary of common
 *    production words found in the scene's text, Czech word forms by a simple stem.
 *  - Merging duplicates: one item takes the other's names (as aliases), scenes, marks, images and the
 *    references of cards and research notes.
 *  - History: the breakdown flattened into entries; a step remembers the entries it changed and is undone
 *    only where they still have its values (all or nothing, D-140) – the host records it as a step of the
 *    script's Zpět / Znovu.
 */
import {
  BD_CATS_MAX,
  BD_CAT_NAME_MAX,
  BD_MARKS_MAX,
  cleanBreakdownCat,
  cleanBreakdownMark,
  uid,
  type BibleEntity,
  type BibleKind,
  type BreakdownCat,
  type BreakdownMark,
  type BudgetCategoryId,
  type ElementType,
  type Project,
  type ProjectBible,
  type ResearchLink,
} from './types';
import { entityKeys, findByName, matchKey, newEntity, titleCase } from './bible';
import { anchorCite, backInText, stepOverMove } from './research';
import { rebaseOrder } from './shots';
import { stableStringify } from './cloud/engine';
import { cleanShortText, stripInvisible } from './shorttext';
import { getScenes, type SceneInfo } from './scenes';
import { BD_DICTIONARY } from './breakdowndict';

// ------------------------------------------------------------------ categories

export interface BdCategory {
  id: string;
  /** Plural, as a heading („Rekvizity“). */
  label: string;
  kind: BibleKind;
  color: string;
  /** Key of the category in the breakdown mode (`KeyboardEvent.code`) and how it is shown. */
  code?: string;
  key?: string;
  /** Where an item with a day rate goes in the budget. */
  budget: BudgetCategoryId;
  /** A project's own category. */
  custom?: boolean;
}

/** The built-in categories (Q1 b – the industry set), in the order of the panel and the sheet. */
export const BD_CATEGORIES: readonly BdCategory[] = [
  { id: 'cast', label: 'Postavy', kind: 'character', color: '#e53935', code: 'Digit1', key: '1', budget: 'cast' },
  { id: 'extras', label: 'Komparz', kind: 'character', color: '#43a047', code: 'Digit2', key: '2', budget: 'cast' },
  { id: 'stunts', label: 'Kaskadéři', kind: 'character', color: '#fb8c00', code: 'KeyK', key: 'K', budget: 'cast' },
  { id: 'location', label: 'Lokace', kind: 'location', color: '#8d6e63', code: 'Digit0', key: '0', budget: 'locations' },
  { id: 'props', label: 'Rekvizity', kind: 'prop', color: '#8e24aa', code: 'Digit3', key: '3', budget: 'equipment' },
  { id: 'wardrobe', label: 'Kostýmy', kind: 'prop', color: '#1e88e5', code: 'Digit4', key: '4', budget: 'wardrobe' },
  { id: 'makeup', label: 'Masky a účesy', kind: 'prop', color: '#d81b60', code: 'Digit5', key: '5', budget: 'wardrobe' },
  { id: 'setdressing', label: 'Dekorace', kind: 'prop', color: '#6d4c41', code: 'Digit6', key: '6', budget: 'equipment' },
  { id: 'vehicles', label: 'Vozidla', kind: 'prop', color: '#00acc1', code: 'Digit7', key: '7', budget: 'equipment' },
  { id: 'animals', label: 'Zvířata', kind: 'prop', color: '#c0ca33', code: 'Digit8', key: '8', budget: 'equipment' },
  { id: 'weapons', label: 'Zbraně', kind: 'prop', color: '#b71c1c', code: 'KeyZ', key: 'Z', budget: 'equipment' },
  { id: 'sfx', label: 'Speciální efekty', kind: 'prop', color: '#3949ab', code: 'Digit9', key: '9', budget: 'equipment' },
  { id: 'mechfx', label: 'Mechanické efekty', kind: 'prop', color: '#5e35b1', code: 'KeyM', key: 'M', budget: 'equipment' },
  { id: 'vfx', label: 'Vizuální efekty', kind: 'prop', color: '#26a69a', code: 'KeyV', key: 'V', budget: 'post' },
  { id: 'equipment', label: 'Speciální technika', kind: 'prop', color: '#78909c', code: 'KeyT', key: 'T', budget: 'equipment' },
  { id: 'sound', label: 'Zvuk', kind: 'prop', color: '#fbc02d', code: 'KeyS', key: 'S', budget: 'post' },
  { id: 'music', label: 'Hudba', kind: 'prop', color: '#ffb300', code: 'KeyH', key: 'H', budget: 'post' },
];
const BUILT_IN = new Map(BD_CATEGORIES.map((c) => [c.id, c] as const));
export const CUSTOM_COLOR = '#9e9e9e';

/** Lowercase without diacritics. */
export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs');

/** The category an entity's free `category` text and kind stand for (items from before D-171). */
function derivedCat(e: Pick<BibleEntity, 'kind' | 'category'>): string {
  const c = fold(e.category);
  if (e.kind === 'location') return 'location';
  if (e.kind === 'character') return c.includes('komparz') ? 'extras' : c.includes('kaskad') ? 'stunts' : 'cast';
  const rules: [string, string][] = [
    ['kostym', 'wardrobe'],
    ['mask', 'makeup'],
    ['uces', 'makeup'],
    ['dekorac', 'setdressing'],
    ['vozid', 'vehicles'],
    ['zvir', 'animals'],
    ['zbran', 'weapons'],
    ['mechanick', 'mechfx'],
    ['vizualn', 'vfx'],
    ['specialni efekt', 'sfx'],
    ['technik', 'equipment'],
    ['zvuk', 'sound'],
    ['hudb', 'music'],
  ];
  for (const [k, id] of rules) if (c.includes(k)) return id;
  return 'props';
}

/** Category id of an entity: its own (a built-in one, or an own category that exists), else derived. */
export function catOf(e: Pick<BibleEntity, 'kind' | 'category' | 'bd'>, bible?: Pick<ProjectBible, 'cats'>): string {
  if (e.bd) {
    const b = BUILT_IN.get(e.bd);
    if (b && b.kind === e.kind) return e.bd;
    if (!b && bible?.cats?.some((c) => c.id === e.bd)) return e.bd;
  }
  return derivedCat(e);
}

/** A category by id (an own one, or a built-in); unknown = null. */
export function catInfo(id: string, bible?: Pick<ProjectBible, 'cats'>): BdCategory | null {
  const b = BUILT_IN.get(id);
  if (b) return b;
  const c = bible?.cats?.find((x) => x.id === id);
  return c ? { id: c.id, label: c.name, kind: 'prop', color: CUSTOM_COLOR, budget: 'equipment', custom: true } : null;
}

/** Every category of a project: the built-in ones, then its own. */
export function allCats(bible?: Pick<ProjectBible, 'cats'>): BdCategory[] {
  return [...BD_CATEGORIES, ...(bible?.cats ?? []).map((c) => catInfo(c.id, bible)!)];
}

/** Sets an entity's category (its kind follows: a character can become a prop …). False = nothing changed. */
export function setCategory(bible: ProjectBible, entityId: string, catId: string, now = Date.now()): boolean {
  const e = bible.entities.find((x) => x.id === entityId);
  const c = catInfo(catId, bible);
  if (!e || !c) return false;
  if (catOf(e, bible) === catId && e.kind === c.kind) return false;
  e.kind = c.kind;
  e.bd = catId;
  e.updatedAt = now;
  return true;
}

/** Adds an own category (or finds one of that name, own or built-in). Null = no name, or the list is full. */
export function addCustomCat(bible: ProjectBible, name: string): BreakdownCat | BdCategory | null {
  const n = cleanShortText(stripInvisible(name), BD_CAT_NAME_MAX);
  if (!n) return null;
  const same = allCats(bible).find((c) => fold(c.label) === fold(n));
  if (same) return same;
  if ((bible.cats?.length ?? 0) >= BD_CATS_MAX) return null;
  const c: BreakdownCat = { id: 'k' + uid(), name: n };
  (bible.cats ??= []).push(c);
  return c;
}

/** Removes an own category; its items go back to the category derived from their kind. */
export function removeCustomCat(bible: ProjectBible, id: string, now = Date.now()): boolean {
  if (!bible.cats?.some((c) => c.id === id)) return false;
  bible.cats = bible.cats.filter((c) => c.id !== id);
  if (!bible.cats.length) delete bible.cats;
  for (const e of bible.entities)
    if (e.bd === id) {
      delete e.bd;
      e.updatedAt = now;
    }
  return true;
}

// ------------------------------------------------------------------ scenes of elements, marks

/** Element id -> id of its scene (the heading's id); elements before the first heading have none. */
export function blockScenes(p: Pick<Project, 'blocks'>, scenes: readonly SceneInfo[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of scenes) for (let i = s.start; i < s.end && i < p.blocks.length; i++) out.set(p.blocks[i].id, s.id);
  return out;
}

export interface AnchoredMark {
  m: BreakdownMark;
  start: number;
  end: number;
}

/** Marks still anchored in the script, where they are now (the text moved / was edited around them). */
export function anchoredMarks(p: Pick<Project, 'blocks' | 'bible'>): AnchoredMark[] {
  const marks = p.bible.marks ?? [];
  if (!marks.length) return [];
  const text = new Map(p.blocks.map((b) => [b.id, b.text] as const));
  const out: AnchoredMark[] = [];
  for (const m of marks) {
    const t = text.get(m.blockId);
    if (t === undefined) continue;
    const at = anchorCite(t, m);
    if (at && at.end > at.start) out.push({ m, ...at });
  }
  return out;
}

/** Entity id -> the scenes its marks are in now. */
export function markedScenes(p: Pick<Project, 'blocks' | 'bible'>, scenes: readonly SceneInfo[]): Map<string, Set<string>> {
  const where = blockScenes(p, scenes);
  const out = new Map<string, Set<string>>();
  for (const a of anchoredMarks(p)) {
    const s = where.get(a.m.blockId);
    if (!s) continue;
    const set = out.get(a.m.entityId) ?? new Set<string>();
    set.add(s);
    out.set(a.m.entityId, set);
  }
  return out;
}

export const marksFull = (bible: ProjectBible): boolean => (bible.marks?.length ?? 0) >= BD_MARKS_MAX;

export interface Anchor {
  blockId: string;
  start: number;
  end: number;
  quote: string;
}

/** Trims spaces and punctuation around a selection (a double-click takes the space after a word). */
export function trimAnchor(a: Anchor): Anchor | null {
  let { start, end } = a;
  const q = a.quote;
  let i = 0;
  let j = q.length;
  while (i < j && /[\s.,;:!?„“"'()–—-]/u.test(q[i])) i++;
  while (j > i && /[\s.,;:!?„“"'()–—-]/u.test(q[j - 1])) j--;
  if (i >= j) return null;
  start += i;
  end = start + (j - i);
  return { blockId: a.blockId, start, end, quote: q.slice(i, j) };
}

/** Marks a span for an entity. Null = nothing to mark, the list is full, or the same span is marked for it already. */
export function addMark(bible: ProjectBible, a: Anchor, entityId: string): BreakdownMark | null {
  if (!a.quote || a.end <= a.start || marksFull(bible)) return null;
  if (bible.marks?.some((m) => m.blockId === a.blockId && m.entityId === entityId && m.start === a.start && m.end === a.end)) return null;
  const m = cleanBreakdownMark({ id: 'm' + uid(), blockId: a.blockId, start: a.start, end: a.end, quote: a.quote, entityId });
  if (!m) return null;
  (bible.marks ??= []).push(m);
  return m;
}

export function removeMark(bible: ProjectBible, id: string): boolean {
  if (!bible.marks?.some((m) => m.id === id)) return false;
  bible.marks = bible.marks.filter((m) => m.id !== id);
  if (!bible.marks.length) delete bible.marks;
  return true;
}

/** A name for a new item from tagged text: as written, a cue in capitals becomes „Petr“. */
export function nameFromQuote(q: string): string {
  const t = stripInvisible(q).replace(/\s+/g, ' ').trim();
  if (t !== t.toLocaleUpperCase('cs') || t === t.toLocaleLowerCase('cs')) return t.charAt(0).toLocaleUpperCase('cs') + t.slice(1);
  return titleCase(t);
}

/**
 * Tags a span with a category (the breakdown mode): the item of that kind with this name / alias is found,
 * else created in the Bible with the category; an item found in another category keeps its own (the user
 * re-categorises it in the panel). Null = nothing to tag (empty, full).
 */
export function tagSpan(bible: ProjectBible, anchor: Anchor, catId: string, now = Date.now()): { entity: BibleEntity; created: boolean; mark: BreakdownMark } | null {
  const a = trimAnchor(anchor);
  const cat = catInfo(catId, bible);
  if (!a || !cat || marksFull(bible)) return null;
  let e = findByName(bible, cat.kind, a.quote) ?? findByStem(bible, cat.kind, a.quote);
  let created = false;
  if (!e) {
    e = newEntity(cat.kind, nameFromQuote(a.quote), { bd: catId, updatedAt: now });
    const raw = a.quote.trim();
    if (matchKey(raw) !== matchKey(e.name)) e.aliases = [raw];
    bible.entities.push(e);
    created = true;
  }
  const mark = addMark(bible, a, e.id);
  if (!mark) {
    if (created) bible.entities.pop();
    return null;
  }
  return { entity: e, created, mark };
}

/** An entity whose name / alias is a form of the text („pistolí“ – Pistole). */
function findByStem(bible: ProjectBible, kind: BibleKind, text: string): BibleEntity | undefined {
  if (kind !== 'prop') return undefined; // Jan / Jana, Petr / Petra are two people – names match exactly
  const k = phraseStem(text);
  if (!k) return undefined;
  return bible.entities.find((e) => e.kind === kind && [e.name, ...e.aliases].some((n) => phraseStem(n) === k));
}

// ------------------------------------------------------------------ items of a scene

export interface SceneItem {
  entity: BibleEntity;
  cat: string;
  /** Assigned by hand (Rozpis scény, Bible). */
  linked: boolean;
  /** Marks in the scene's text. */
  marks: number;
  /** A character of the scene's cues, the location of its heading. */
  detected: boolean;
}

/** The items of a scene, in the order of the categories, then by name. */
export function sceneItems(p: Pick<Project, 'blocks' | 'bible'>, scene: SceneInfo): SceneItem[] {
  const bible = p.bible;
  const byId = new Map<string, SceneItem>();
  const get = (e: BibleEntity): SceneItem => {
    let x = byId.get(e.id);
    if (!x) byId.set(e.id, (x = { entity: e, cat: catOf(e, bible), linked: false, marks: 0, detected: false }));
    return x;
  };
  const ents = new Map(bible.entities.map((e) => [e.id, e] as const));
  for (const l of bible.links) if (l.sceneId === scene.id && ents.has(l.entityId)) get(ents.get(l.entityId)!).linked = true;
  const where = blockScenes(p, [scene]);
  for (const a of anchoredMarks(p)) if (where.has(a.m.blockId) && ents.has(a.m.entityId)) get(ents.get(a.m.entityId)!).marks++;
  for (const c of scene.characters) {
    const e = findByName(bible, 'character', c);
    if (e) get(e).detected = true;
  }
  if (scene.location) {
    const e = findByName(bible, 'location', scene.location);
    if (e) get(e).detected = true;
  }
  const order = new Map(allCats(bible).map((c, i) => [c.id, i] as const));
  return [...byId.values()].sort((a, b) => (order.get(a.cat) ?? 99) - (order.get(b.cat) ?? 99) || a.entity.name.localeCompare(b.entity.name, 'cs'));
}

/** Scenes an entity is in: assigned, marked, or detected (cues / heading). */
export function entityScenes(p: Pick<Project, 'blocks' | 'bible'>, e: BibleEntity, scenes: readonly SceneInfo[], marked = markedScenes(p, scenes)): Set<string> {
  const out = new Set<string>(p.bible.links.filter((l) => l.entityId === e.id).map((l) => l.sceneId));
  for (const s of marked.get(e.id) ?? []) out.add(s);
  const keys = entityKeys(e);
  for (const s of scenes) {
    if (e.kind === 'character' && s.characters.some((c) => keys.has(matchKey(c)))) out.add(s.id);
    if (e.kind === 'location' && s.location && keys.has(matchKey(s.location))) out.add(s.id);
  }
  return out;
}

/** Removes an entity from a scene: its link and its marks in the scene (one step for the host). */
export function removeFromScene(p: Pick<Project, 'blocks' | 'bible'>, scene: Pick<SceneInfo, 'id'>, entityId: string): boolean {
  const bible = p.bible;
  // The scene as the script has it now (#575): a panel or a menu drawn before a collaborator's paragraphs knows its old place.
  const now = getScenes(p.blocks).find((s) => s.id === scene.id);
  const where = blockScenes(p, now ? [now] : []);
  const before = bible.links.length + (bible.marks?.length ?? 0);
  bible.links = bible.links.filter((l) => !(l.sceneId === scene.id && l.entityId === entityId));
  if (bible.marks) {
    bible.marks = bible.marks.filter((m) => !(m.entityId === entityId && where.has(m.blockId)));
    if (!bible.marks.length) delete bible.marks;
  }
  return bible.links.length + (bible.marks?.length ?? 0) !== before;
}

// ------------------------------------------------------------------ suggestions (automatic tagging)

/** Endings of Czech word forms taken off for the comparison (longest first). */
const ENDINGS = ['ama', 'ami', 'emi', 'ech', 'ich', 'ych', 'ach', 'ovi', 'ove', 'ou', 'em', 'um', 'am', 'im', 'ym', 'mi', 'a', 'e', 'i', 'o', 'u', 'y'];

/** A word's stem: folded, one ending off when at least 3 letters stay („pistolí“, „pistole“ → „pistol“). */
export function stem(word: string): string {
  const w = fold(word);
  for (const end of ENDINGS) if (w.endsWith(end) && w.length - end.length >= 3) return w.slice(0, -end.length);
  return w;
}

const WORD_RE = /[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu;

/** Stems of a phrase's words joined („starého golfu“ → „star golf“); none = ''. */
export function phraseStem(s: string): string {
  return (s.match(WORD_RE) ?? []).map(stem).join(' ');
}

/** Elements whose text is searched for suggestions (headings, cues and dialogue have their own detection). */
const SUGGEST_TYPES = new Set<ElementType>(['action', 'general', 'shot']);

export interface Suggestion {
  blockId: string;
  start: number;
  end: number;
  quote: string;
  sceneId: string;
  /** An existing item; otherwise a new one named `name` in `cat`. */
  entityId?: string;
  name: string;
  cat: string;
}

interface Pattern {
  stems: string[];
  entityId?: string;
  name: string;
  cat: string;
}

/**
 * Suggested marks in a scene (or the whole script: `sceneId` null): the props-kind items of the Bible by
 * their names and aliases, and (with `dict`) words of the built-in dictionary – never text that is marked
 * already, at most `limit`. Characters and locations come from the cues and headings (the panel).
 */
export function suggestMarks(p: Pick<Project, 'blocks' | 'bible'>, scenes: readonly SceneInfo[], sceneId: string | null, dict = true, limit = 300): Suggestion[] {
  const bible = p.bible;
  const patterns: Pattern[] = [];
  const known = new Set<string>();
  for (const e of bible.entities) {
    if (e.kind !== 'prop') continue;
    for (const n of [e.name, ...e.aliases]) {
      const st = (n.match(WORD_RE) ?? []).map(stem);
      if (!st.length || st.join('').length < 3) continue;
      patterns.push({ stems: st, entityId: e.id, name: e.name, cat: catOf(e, bible) });
      known.add(st.join(' '));
    }
  }
  if (dict)
    for (const [word, cat] of BD_DICTIONARY) {
      const st = (word.match(WORD_RE) ?? []).map(stem);
      if (!st.length || known.has(st.join(' '))) continue;
      // An item of that name in another kind (e.g. a character „Pes“) takes the word.
      patterns.push({ stems: st, name: word.charAt(0).toLocaleUpperCase('cs') + word.slice(1), cat });
    }
  if (!patterns.length) return [];
  patterns.sort((a, b) => b.stems.length - a.stems.length);
  const where = blockScenes(p, scenes);
  const taken = new Map<string, [number, number][]>();
  for (const a of anchoredMarks(p)) {
    const l = taken.get(a.m.blockId) ?? [];
    l.push([a.start, a.end]);
    taken.set(a.m.blockId, l);
  }
  const out: Suggestion[] = [];
  for (const b of p.blocks) {
    if (!SUGGEST_TYPES.has(b.type)) continue;
    const sid = where.get(b.id);
    if (!sid || (sceneId && sid !== sceneId)) continue;
    const words = [...b.text.matchAll(WORD_RE)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, st: stem(m[0]) }));
    const used = [...(taken.get(b.id) ?? [])];
    for (let i = 0; i < words.length; i++) {
      for (const pt of patterns) {
        const n = pt.stems.length;
        if (i + n > words.length) continue;
        let ok = true;
        for (let k = 0; k < n && ok; k++) ok = words[i + k].st === pt.stems[k];
        if (!ok) continue;
        const s = words[i].s;
        const e = words[i + n - 1].e;
        if (used.some(([x, y]) => s < y && e > x)) continue;
        used.push([s, e]);
        out.push({ blockId: b.id, start: s, end: e, quote: b.text.slice(s, e), sceneId: sid, entityId: pt.entityId, name: pt.name, cat: pt.cat });
        if (out.length >= limit) return out;
        i += n - 1;
        break;
      }
    }
  }
  return out;
}

/**
 * Whether a suggestion starts checked: only a match of an item already in the project's Bible. A word of the
 * built-in dictionary is a guess (general words hit worse, and a confirmed mistake would reach the sheet and
 * the budget) – the user checks it themselves (owner's decision after G4 of #349).
 */
export const suggestionChecked = (s: Pick<Suggestion, 'entityId'>): boolean => !!s.entityId;

/** Marks confirmed suggestions (new items created once per name and category). Returns how many marks. */
export function acceptSuggestions(bible: ProjectBible, list: readonly Suggestion[], now = Date.now()): number {
  let n = 0;
  const made = new Map<string, string>();
  for (const s of list) {
    let id = s.entityId && bible.entities.some((e) => e.id === s.entityId) ? s.entityId : undefined;
    if (!id) {
      const cat = catInfo(s.cat, bible);
      if (!cat) continue;
      const key = `${s.cat}\n${fold(s.name)}`;
      id = made.get(key) ?? findByName(bible, cat.kind, s.name)?.id ?? findByStem(bible, cat.kind, s.name)?.id;
      let fresh = false;
      if (!id) {
        const e = newEntity(cat.kind, s.name, { bd: s.cat, updatedAt: now });
        bible.entities.push(e);
        id = e.id;
        fresh = true;
      }
      if (!addMark(bible, s, id)) {
        if (fresh) bible.entities.pop(); // never an item without its mark
        if (marksFull(bible)) break;
        continue;
      }
      made.set(key, id);
      n++;
      continue;
    }
    if (addMark(bible, s, id)) n++;
    else if (marksFull(bible)) break;
  }
  return n;
}

// ------------------------------------------------------------------ duplicates and merging

/** Groups of items of one kind that look like the same thing (same name / alias up to case, diacritics and word forms). */
export function duplicateGroups(bible: ProjectBible): BibleEntity[][] {
  // Things by word forms („pistole“ / „pistolí“); characters and locations by the name only (Jan ≠ Jana).
  const keysOf = (e: BibleEntity) => new Set([e.name, ...e.aliases].map((n) => (e.kind === 'prop' ? phraseStem(n) : fold(n).replace(/\s+/g, ' ').trim())).filter(Boolean));
  const keys = new Map(bible.entities.map((e) => [e.id, keysOf(e)] as const)); // once – not per pair
  const byKey = new Map<string, BibleEntity[]>();
  for (const e of bible.entities)
    for (const k of keys.get(e.id)!) {
      const l = byKey.get(`${e.kind}\n${k}`) ?? [];
      l.push(e);
      byKey.set(`${e.kind}\n${k}`, l);
    }
  const groups: BibleEntity[][] = [];
  const seen = new Set<string>();
  for (const e of bible.entities) {
    if (seen.has(e.id)) continue;
    const g = new Set<BibleEntity>();
    for (const k of keys.get(e.id)!) for (const x of byKey.get(`${e.kind}\n${k}`)!) if (x !== e && !seen.has(x.id)) g.add(x);
    if (!g.size) continue;
    seen.add(e.id);
    for (const x of g) seen.add(x.id);
    groups.push([e, ...[...g].sort((a, b) => bible.entities.indexOf(a) - bible.entities.indexOf(b))]);
  }
  return groups;
}

/**
 * Merges `dropId` into `keepId`: names as aliases, the description, images, day rate and category where the
 * kept one has none, scenes, marks, and the references of cards (D-143) and research notes (D-149). The kept
 * item keeps its kind. False = not two different items.
 */
/** Whether merging `drop` into a season's item would lose its names, description or images (they can't be added there). */
export function seasonItemLoses(keep: BibleEntity, drop: BibleEntity): boolean {
  const keys = entityKeys(keep);
  if ([drop.name, ...drop.aliases].some((n) => {
    const k = matchKey(n);
    return !!k && !keys.has(k);
  })) return true;
  const d = drop.description.trim();
  return (!!d && !keep.description.includes(d)) || drop.images.some((i) => !keep.images.includes(i));
}

export function mergeEntities(p: Project, keepId: string, dropId: string, now = Date.now()): boolean {
  const bible = p.bible;
  const keep = bible.entities.find((e) => e.id === keepId);
  const drop = bible.entities.find((e) => e.id === dropId);
  if (!keep || !drop || keep === drop) return false;
  // A season's item in an episode (#361, D-180): its texts and images are the season's – it is the one kept,
  // never changed here; merged only when the other one has nothing of its own that would be lost.
  if (drop.src && !keep.src) return mergeEntities(p, dropId, keepId, now);
  if (keep.src && (drop.src || seasonItemLoses(keep, drop))) return false;
  const keys = entityKeys(keep);
  for (const n of [drop.name, ...drop.aliases]) {
    const k = matchKey(n);
    if (k && !keys.has(k)) {
      keep.aliases.push(n);
      keys.add(k);
    }
  }
  const d = drop.description.trim();
  if (d && !keep.description.includes(d)) keep.description = keep.description.trim() ? `${keep.description.trim()}\n\n${d}` : d;
  for (const img of drop.images) if (!keep.images.includes(img)) keep.images.push(img); // all of them – nothing lost
  if (!keep.dayRate && drop.dayRate) keep.dayRate = drop.dayRate;
  if (!keep.category && drop.category && !keep.src) keep.category = drop.category;
  if (!keep.bd && drop.bd && drop.kind === keep.kind) keep.bd = drop.bd;
  if (!keep.src) keep.updatedAt = now;
  const linked = new Map(bible.links.filter((l) => l.entityId === keepId).map((l) => [l.sceneId, l] as const));
  bible.links = bible.links.filter((l) => {
    if (l.entityId !== dropId) return true;
    const k = linked.get(l.sceneId);
    if (k) {
      // Both in the scene: the dropped link's note joins the kept one's.
      const n = l.note.trim();
      if (n && !k.note.includes(n)) k.note = k.note.trim() ? `${k.note.trim()}\n${n}` : n;
      return false;
    }
    linked.set(l.sceneId, l);
    l.entityId = keepId;
    return true;
  });
  if (bible.marks) {
    // A span marked for both becomes one mark.
    const spans = new Set(bible.marks.filter((m) => m.entityId === keepId).map((m) => `${m.blockId}:${m.start}:${m.end}`));
    bible.marks = bible.marks.filter((m) => {
      if (m.entityId !== dropId) return true;
      const k = `${m.blockId}:${m.start}:${m.end}`;
      if (spans.has(k)) return false;
      spans.add(k);
      m.entityId = keepId;
      return true;
    });
  }
  const tags = p.beatBoard.canvas?.tags;
  if (tags)
    for (const t of Object.values(tags))
      if (t.e?.includes(dropId)) t.e = [...new Set(t.e.map((x) => (x === dropId ? keepId : x)))];
  for (const n of p.research?.notes ?? []) {
    if (!n.links.some((l) => l.k === 'ent' && l.id === dropId)) continue;
    const out: typeof n.links = [];
    for (const l of n.links) {
      const x = l.k === 'ent' && l.id === dropId ? { k: l.k, id: keepId } : l;
      if (!out.some((y) => y.k === x.k && y.id === x.id)) out.push(x);
    }
    n.links = out;
  }
  bible.entities = bible.entities.filter((e) => e.id !== dropId);
  return true;
}

// ------------------------------------------------------------------ history (a step of the script's Zpět / Znovu)

export type BdEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface BdStep {
  before: Change;
  after: Change;
}

/**
 * The breakdown flattened: an entry per entity (its images apart), link, mark and own category, the order of
 * entities and of categories, and – for a merge – the tags of cards and the links of research notes.
 */
export function bdEntries(p: Project): BdEntries {
  const e: BdEntries = new Map();
  const b = p.bible;
  for (const x of b.entities) {
    const { images, ...rest } = x;
    e.set(`ent:${x.id}`, stableStringify(rest));
    if (images.length) e.set(`img:${x.id}`, images.join('\n'));
  }
  e.set('eorder', JSON.stringify(b.entities.map((x) => x.id)));
  for (const l of b.links) e.set(`lnk:${l.id}`, stableStringify(l));
  for (const m of b.marks ?? []) e.set(`mk:${m.id}`, stableStringify(m));
  for (const c of b.cats ?? []) e.set(`cat:${c.id}`, stableStringify(c));
  if (b.cats?.length) e.set('corder', JSON.stringify(b.cats.map((c) => c.id)));
  for (const [id, t] of Object.entries(p.beatBoard.canvas?.tags ?? {})) if (t.e?.length) e.set(`tag:${id}`, JSON.stringify(t.e));
  for (const n of p.research?.notes ?? []) if (n.links.some((l) => l.k === 'ent')) e.set(`rn:${n.id}`, stableStringify(n.links));
  return e;
}

export function diffBd(a: BdEntries, b: BdEntries): BdStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

const parseIds = (v: string | undefined): string[] => {
  if (v === undefined) return [];
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : [];
  } catch {
    return [];
  }
};

const parse = <T>(v: string): T | null => {
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

function writeBd(p: Project, set: Change) {
  const b = p.bible;
  const val = (k: string) => set.get(k);
  // Entities (with their images)
  const ents = new Map(b.entities.map((x) => [x.id, x] as const));
  const touched = new Set<string>();
  for (const k of set.keys()) if (k.startsWith('ent:') || k.startsWith('img:')) touched.add(k.slice(4));
  for (const id of touched) {
    const raw = set.has(`ent:${id}`) ? val(`ent:${id}`) : ents.has(id) ? stableStringify((({ images: _i, ...r }) => r)(ents.get(id)!)) : undefined;
    if (raw === undefined) {
      ents.delete(id);
      continue;
    }
    const x = parse<BibleEntity>(raw);
    if (!x) continue;
    const imgs = set.has(`img:${id}`) ? val(`img:${id}`) : ents.get(id)?.images.join('\n');
    ents.set(id, { ...x, images: imgs ? imgs.split('\n') : [] });
  }
  const order = set.has('eorder') ? parseIds(val('eorder')) : b.entities.map((x) => x.id);
  const list: BibleEntity[] = [];
  for (const id of order) if (ents.has(id) && !list.some((x) => x.id === id)) list.push(ents.get(id)!);
  for (const x of ents.values()) if (!list.includes(x)) list.push(x);
  b.entities = list;
  const rebuild = <T extends { id: string }>(prefix: string, cur: T[], clean: (v: unknown) => T | null): T[] => {
    const byId = new Map(cur.map((x) => [x.id, x] as const));
    for (const [k, v] of set) {
      if (!k.startsWith(prefix)) continue;
      const id = k.slice(prefix.length);
      if (v === undefined) byId.delete(id);
      else {
        const x = clean(parse(v));
        if (x) byId.set(id, x);
      }
    }
    return [...byId.values()];
  };
  b.links = rebuild('lnk:', b.links, (v) => (v && typeof v === 'object' ? (v as (typeof b.links)[number]) : null));
  const marks = rebuild('mk:', b.marks ?? [], cleanBreakdownMark);
  if (marks.length) b.marks = marks;
  else delete b.marks;
  let cats = rebuild('cat:', b.cats ?? [], cleanBreakdownCat);
  if (set.has('corder')) {
    const o = parseIds(val('corder'));
    cats = [...cats].sort((x, y) => (o.indexOf(x.id) + 1 || 1e9) - (o.indexOf(y.id) + 1 || 1e9));
  }
  if (cats.length) b.cats = cats;
  else delete b.cats;
  // Tags of cards and links of research notes (a merge)
  for (const [k, v] of set) {
    if (k.startsWith('tag:')) {
      const id = k.slice(4);
      const tags = p.beatBoard.canvas?.tags;
      if (!tags) continue;
      const t = tags[id];
      const ids = parseIds(v);
      if (t) {
        if (ids.length) t.e = ids;
        else delete t.e;
      } else if (ids.length && p.beatBoard.beats.some((x) => x.id === id)) tags[id] = { e: ids };
    } else if (k.startsWith('rn:')) {
      // The entry is the note's whole list of links (only notes linking an entity have one).
      const n = p.research?.notes.find((x) => x.id === k.slice(3));
      if (!n) continue;
      const links = v === undefined ? n.links.filter((l) => l.k !== 'ent') : parse<ResearchLink[]>(v);
      if (Array.isArray(links)) n.links = links;
    }
  }
  // Links / marks of entities that are gone (a collaborator) are dropped, as a load does.
  const ids = new Set(b.entities.map((x) => x.id));
  b.links = b.links.filter((l) => ids.has(l.entityId));
  if (b.marks) {
    b.marks = b.marks.filter((m) => ids.has(m.entityId));
    if (!b.marks.length) delete b.marks;
  }
}

/** Undoes / redoes a step on the project as it is now; false (nothing changed) when an entry was changed meanwhile. */
export function applyBdStep(p: Project, step: BdStep, dir: 'undo' | 'redo'): boolean {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = bdEntries(p);
  const set: Change = new Map();
  for (const [k, want] of to) {
    if (k === 'eorder' || k === 'corder') {
      const o = rebaseOrder(parseIds(from.get(k)), parseIds(want), parseIds(cur.get(k)));
      if (!o) return false;
      set.set(k, JSON.stringify(o));
      continue;
    }
    // A mark whose text was moved to another element meanwhile (#790) is still the one of the step.
    const moved = cur.get(k) !== from.get(k) && k.startsWith('mk:') ? stepOverMove(from.get(k), want, cur.get(k)) : null;
    if (cur.get(k) !== from.get(k) && !moved) return false;
    set.set(k, moved ? moved.value : want !== undefined && !cur.has(k) && k.startsWith('mk:') ? backInText(p, want) : want);
  }
  // Tried on a copy first: an entry the step does not own (a collaborator's mark or link of an item the step
  // removes, an item put in a category the step removes) must stay as it is – else nothing changes (D-140).
  const trial = JSON.parse(JSON.stringify({ bible: p.bible, beatBoard: { beats: p.beatBoard.beats, canvas: p.beatBoard.canvas }, research: p.research })) as Project;
  writeBd(trial, set);
  const after = bdEntries(trial);
  for (const [k, v] of cur) if (!set.has(k) && after.get(k) !== v) return false;
  const cats = new Set(trial.bible.cats?.map((c) => c.id));
  if (trial.bible.entities.some((e) => e.bd && !BUILT_IN.has(e.bd) && !cats.has(e.bd) && p.bible.cats?.some((c) => c.id === e.bd))) return false;
  writeBd(p, set);
  return true;
}
