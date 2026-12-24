/**
 * Links between research notes written in their text (#352, D-176): `[[Název]]` names another note (or a
 * Bible entry). The link is plain text – readable in exports and merged as text; what it points to is worked
 * out when shown (a note by its title first, the first one in the list when two share it, then a Bible
 * entry by its name or alias). Pure logic (no DOM), testable in Node.
 *
 * Also: what the `[[` suggestion offers, the link under the caret (Ctrl/⌘+Enter, Ctrl/⌘+click), rewriting
 * links when a note is renamed, and the history of visited notes (Alt+← / Alt+→).
 */
import { RNOTE_AKA_MAX, RNOTE_TEXT_MAX, type Project, type ResearchLink, type ResearchNote } from './types';
import { shiftMany } from './textmarks';
import { clipText } from './shorttext';

/** Lower case without diacritics – for comparing names and searching. */
export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs');

/** A link's name is at most this long (a note's title is 200). */
export const LINK_NAME_MAX = 200;
const LINK_RE = /\[\[([^[\]\n]{1,200})\]\]/g;

export interface TextLink {
  /** Offsets of the whole `[[…]]` in the text. */
  start: number;
  end: number;
  /** The name between the brackets, as written. */
  name: string;
}

/** The `[[…]]` links of a text, in order (an empty name `[[ ]]` is not a link). */
export function textLinks(text: string): TextLink[] {
  const out: TextLink[] = [];
  for (const m of text.matchAll(LINK_RE)) if (m[1].trim()) out.push({ start: m.index!, end: m.index! + m[0].length, name: m[1] });
  return out;
}

/** The link the caret is in or touches (`|[[X]]` and `[[X]]|` count). */
export function linkAt(text: string, caret: number): TextLink | null {
  return textLinks(text).find((l) => caret >= l.start && caret <= l.end) ?? null;
}

/** A text without the brackets of its links (exports: `[[Petr]]` → `Petr`). */
export const plainLinks = (text: string): string => text.replace(LINK_RE, (all, name: string) => (name.trim() ? name : all));

/**
 * An unfinished `[[` before the caret on its line (the suggestion is open): where it starts and what is typed
 * after it; null when there is none, it is closed already or the typed name is too long.
 */
export function openLink(text: string, caret: number): { start: number; query: string } | null {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
  const before = text.slice(lineStart, caret);
  const i = before.lastIndexOf('[[');
  if (i < 0) return null;
  const query = before.slice(i + 2);
  if (query.includes(']') || query.includes('[') || query.length > LINK_NAME_MAX) return null;
  // Inside a link written already (`[[Pe|tr]]`): nothing to suggest – Enter stays a new line.
  if (/^[^[\]\n]*\]\]/.test(text.slice(caret))) return null;
  return { start: lineStart + i, query };
}

/**
 * The text after choosing `name` in the suggestion: `[[query` (and a `]]` right after the caret, if typed)
 * becomes `[[name]]`; the caret goes after it.
 */
export function insertLink(text: string, open: { start: number }, caret: number, name: string): { text: string; caret: number } {
  const clean = clipText(name.replace(/[[\]\n]/g, ' ').trim(), LINK_NAME_MAX);
  const end = text.startsWith(']]', caret) ? caret + 2 : caret;
  const link = `[[${clean}]]`;
  return { text: text.slice(0, open.start) + link + text.slice(end), caret: open.start + link.length };
}

type Names = Pick<Project, 'research' | 'bible'>;
const notesOf = (p: Names): ResearchNote[] => p.research?.notes ?? [];

/** A note that is not a template (templates are only listed under „Šablony“ and link nowhere). */
export const isLive = (n: ResearchNote): boolean => !n.tpl;

/**
 * Resolves names to what they point to – one map for many links: notes by their title (the first in the
 * list when two share one), then by a former title (a shared project's rename, D-176 – a title always wins
 * over a former one; two notes with one former title: the first in the list), then Bible entries.
 */
export function linkResolver(p: Names): (name: string) => ResearchLink | null {
  const byName = new Map<string, ResearchLink>();
  for (const n of notesOf(p)) {
    const k = fold(n.title.trim());
    if (k && isLive(n) && !byName.has(k)) byName.set(k, { k: 'note', id: n.id });
  }
  for (const n of notesOf(p)) {
    if (!isLive(n)) continue;
    for (const a of n.aka ?? []) {
      const k = fold(a.trim());
      if (k && !byName.has(k)) byName.set(k, { k: 'note', id: n.id });
    }
  }
  for (const e of p.bible.entities) {
    for (const name of [e.name, ...(e.aliases ?? [])]) {
      const k = fold((name ?? '').trim());
      if (k && !byName.has(k)) byName.set(k, { k: 'ent', id: e.id });
    }
  }
  return (name) => byName.get(fold(name.trim())) ?? null;
}

/** What a link names (a note, a Bible entry) or null when nothing of that name exists. */
export const resolveLink = (p: Names, name: string): ResearchLink | null => linkResolver(p)(name);

/** Notes whose text links to the item (`[[…]]`), in the list's order; templates never. */
export function textBacklinks(p: Names, k: ResearchLink['k'], id: string): ResearchNote[] {
  if (k === 'scene') return [];
  const resolve = linkResolver(p);
  return notesOf(p).filter((n) => isLive(n) && n.id !== id && textLinks(n.text).some((l) => {
    const t = resolve(l.name);
    return !!t && t.k === k && t.id === id;
  }));
}

export interface Suggestion {
  k: 'note' | 'ent';
  id: string;
  name: string;
  /** Kind shown next to the name („Postava“, „Bible · místo“). */
  sub: string;
}

/**
 * What the `[[` suggestion offers for the typed text: notes (not templates, not the note itself), then Bible
 * entries; names starting with the text first, then containing it; empty text = the first ones.
 */
export function suggest(p: Names, query: string, self: string | null, kindLabel: (n: ResearchNote) => string, entLabel: (kind: string) => string, limit = 8): Suggestion[] {
  const q = fold(query.trim());
  const all: (Suggestion & { rank: number })[] = [];
  const rank = (name: string) => {
    const f = fold(name);
    return !q ? 1 : f.startsWith(q) ? 0 : f.includes(q) ? 1 : -1;
  };
  const seen = new Set<string>();
  for (const n of notesOf(p)) {
    const name = n.title.trim();
    if (!name || !isLive(n) || n.id === self || seen.has(fold(name))) continue;
    const r = rank(name);
    if (r < 0) continue;
    seen.add(fold(name));
    all.push({ k: 'note', id: n.id, name, sub: kindLabel(n), rank: r });
  }
  for (const e of p.bible.entities) {
    const name = (e.name ?? '').trim();
    if (!name || seen.has(fold(name))) continue;
    const r = Math.min(...[name, ...(e.aliases ?? [])].map((a) => rank(a ?? '')).map((x) => (x < 0 ? 9 : x)));
    if (r > 1) continue;
    seen.add(fold(name));
    all.push({ k: 'ent', id: e.id, name, sub: entLabel(e.kind), rank: r + 0.5 });
  }
  // Stable: within a rank the list's order (notes before the Bible).
  return all
    .map((x, i) => ({ x, i }))
    .sort((a, b) => a.x.rank - b.x.rank || a.i - b.i)
    .slice(0, limit)
    .map(({ x: { rank: _r, ...s } }) => s);
}

/**
 * A note renamed from `from` to `to`: the texts of other notes with `[[from]]` (the same name, any case)
 * rewritten to `[[to]]` – only when `from` named this note (no other note before it had that title). Returns
 * the ids of the notes changed (replaced in the list; the caller records one step).
 */
export function renameLinks(p: Project, id: string, from: string, to: string, now = new Date().toISOString()): string[] {
  const old = fold(from.trim());
  const name = to.replace(/[[\]\n]/g, ' ').trim();
  if (!old || !name || fold(name) === old) return [];
  const notes = notesOf(p);
  const first = notes.find((n) => isLive(n) && n.id !== id && fold(n.title.trim()) === old);
  const self = notes.findIndex((n) => n.id === id);
  // A template is never a link's target; another note (earlier in the list, so the links meant it) with
  // the old name: links stay.
  if (self < 0 || notes[self].tpl || (first && notes.indexOf(first) < self)) return [];
  const changed: string[] = [];
  for (const [i, n] of notes.entries()) {
    if (n.id === id) continue;
    let hit = false;
    const text = n.text.replace(LINK_RE, (all, inner: string) => {
      if (fold(inner.trim()) !== old) return all;
      hit = true;
      return `[[${name}]]`;
    });
    // A text the longer name would push over the limit keeps its link (never cut).
    if (hit && text !== n.text && text.length <= RNOTE_TEXT_MAX) {
      // Its formatting follows each rewritten link (#352 part B): the words between them keep theirs.
      const fm = n.fm?.length ? shiftMany(n.fm, n.text, text) : undefined;
      notes[i] = { ...n, text, ...(fm?.length ? { fm } : {}), updated: now };
      if (!fm?.length) delete notes[i].fm;
      changed.push(n.id);
    }
  }
  return changed;
}

/**
 * A note renamed in a shared project (D-176): links in other notes are not rewritten (each note is one record
 * there – rewriting would win over a colleague's edits of it); the note keeps its former title instead, so
 * `[[old name]]` keeps leading to it. Only this note changes. False = nothing to keep.
 */
export function rememberName(p: Project, id: string, from: string, now = new Date().toISOString()): boolean {
  const notes = notesOf(p);
  const i = notes.findIndex((n) => n.id === id);
  const n = notes[i];
  const old = from.replace(/[[\]\n]/g, ' ').trim();
  if (!n || n.tpl || !fold(old) || fold(old) === fold(n.title.trim())) return false;
  const aka = [old, ...(n.aka ?? [])].filter((a, j, all) => fold(a) !== fold(n.title.trim()) && all.findIndex((b) => fold(b) === fold(a)) === j).slice(0, RNOTE_AKA_MAX);
  notes[i] = { ...n, aka, updated: now };
  return true;
}

// ------------------------------------------------------------------ history of visited notes

/** At most this many notes back (and forward). */
export const VISITS_MAX = 50;

/** Visited notes of one project: Zpět / Vpřed like a browser (Alt+← / Alt+→). */
export class VisitHistory {
  private back: string[] = [];
  private fwd: string[] = [];
  current: string | null = null;

  /** A note shown (not by Zpět / Vpřed): the forward list is dropped. */
  visit(id: string) {
    if (id === this.current) return;
    if (this.current) {
      this.back.push(this.current);
      if (this.back.length > VISITS_MAX) this.back.shift();
    }
    this.current = id;
    this.fwd = [];
  }

  /** One note back (skipping notes that are gone); null = nothing there. */
  goBack(exists: (id: string) => boolean): string | null {
    return this.move(this.back, this.fwd, exists);
  }
  goForward(exists: (id: string) => boolean): string | null {
    return this.move(this.fwd, this.back, exists);
  }
  canBack(exists: (id: string) => boolean) {
    return this.back.some(exists);
  }
  canForward(exists: (id: string) => boolean) {
    return this.fwd.some(exists);
  }

  private move(from: string[], to: string[], exists: (id: string) => boolean): string | null {
    while (from.length) {
      const id = from.pop()!;
      if (!exists(id) || id === this.current) continue;
      if (this.current) to.push(this.current);
      this.current = id;
      return id;
    }
    return null;
  }

  /**
   * After a restart: the last visited note that still exists (#501). The newest one may be gone – the device
   * kept the visit, the project file not the note (an app closed by force before it saved, a note deleted on
   * another device); the visit before it is shown then, the gone ones dropped. null = none left.
   */
  resume(exists: (id: string) => boolean): string | null {
    if (this.current && exists(this.current)) return this.current;
    this.current = null;
    while (this.back.length) {
      const id = this.back.pop()!;
      if (exists(id)) return (this.current = id);
    }
    return null;
  }

  clear() {
    this.back = [];
    this.fwd = [];
    this.current = null;
  }

  /** Kept on the device (restored after a restart). */
  save(): { b: string[]; f: string[]; c: string | null } {
    return { b: this.back.slice(-VISITS_MAX), f: this.fwd.slice(-VISITS_MAX), c: this.current };
  }
  static load(v: unknown): VisitHistory {
    const h = new VisitHistory();
    if (!v || typeof v !== 'object') return h;
    const o = v as Record<string, unknown>;
    const ids = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && y.length <= 64).slice(-VISITS_MAX) : []);
    h.back = ids(o.b);
    h.fwd = ids(o.f);
    h.current = typeof o.c === 'string' && o.c.length <= 64 ? o.c : null;
    return h;
  }
}
