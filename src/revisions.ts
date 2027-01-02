/**
 * Revisions Mode (colored pages).
 *
 * While a revision is open and the mode is on, every edit is diffed against the previous text of
 * the element and the inserted characters are attributed to the current revision ([start, end, rev]
 * ranges per element). Deletions mark the whole line. Marks shift with later edits, so text keeps
 * the colour of the revision that wrote it. Revisions are locked in order of the project's colour list
 * (D-169, `revpalette.ts`: White → Blue → Pink → Yellow → Green → Goldenrod → Buff → Salmon → Cherry) and
 * the print module uses the marks for asterisks in the margin and coloured pages. Text can be marked as
 * revised by hand (#345) and every change of the revisions is a step of Zpět / Znovu (`revStep`).
 */
import { Block, BlockRevision, PageLock, Project, Revision } from './types';
import type { ScriptEditor, StepScripts } from './editor';
import { sameAfter } from './cutpaste';
import type { TextMove } from './anchormove';
import type { StashMarks } from './stash';
import { ask } from './fileio';
import { nextRevision, revisionColorOf, revisionLook, settleColors } from './revpalette';
import { carryAnchors, shiftAnchors } from './pagelock';
import { textDiff } from './textdiff';
import { changedPlaces } from './textmarks';
import { showText } from './domwrite';
import { canHighlight, dropHighlight, HL_IN, setHighlight } from './highlights';

// ------------------------------------------------------------------ pure logic

// textDiff lives in textdiff.ts (pure – the locked pages use it without this module); re-exported here.
export { textDiff };

/** Removes [s, e) from all ranges (splitting where needed). */
export function subtract(marks: [number, number, string][], s: number, e: number): [number, number, string][] {
  const out: [number, number, string][] = [];
  for (const [a, b, r] of marks) {
    if (b <= s || a >= e) out.push([a, b, r]);
    else {
      if (a < s) out.push([a, s, r]);
      if (b > e) out.push([e, b, r]);
    }
  }
  return out;
}

function tidy(marks: [number, number, string][]): [number, number, string][] {
  const sorted = marks.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number, string][] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && last[2] === m[2] && last[1] >= m[0]) last[1] = Math.max(last[1], m[1]);
    else out.push([m[0], m[1], m[2]]);
  }
  return out;
}

/** Of the elements with these texts, those that read so before the step (without it: all). */
function sameBefore(texts: ReadonlyMap<string, string>, on?: StepScripts): Map<string, string> {
  if (!on) return new Map(texts);
  const now = new Map(on.now.map((b) => [b.id, b.text]));
  return new Map([...texts].filter(([id, text]) => now.get(id) === text));
}

/**
 * Updates the revision marks of one element after its text changed from `oldText` to `newText`.
 * `rev` = current revision id while Revisions Mode is on, otherwise null (edit is not attributed).
 */
export function applyEdit(br: BlockRevision | undefined, oldText: string, newText: string, rev: string | null): BlockRevision | undefined {
  if (oldText === newText) return br;
  const { p, oldEnd, newEnd } = textDiff(oldText, newText);
  const delta = newText.length - oldText.length;
  const map = (x: number) => (x <= p ? x : x >= oldEnd ? x + delta : p);
  let marks: [number, number, string][] = (br?.m ?? []).map(([a, b, r]) => [map(a), map(b), r] as [number, number, string]);
  let line = br?.l;
  // The inserted text is new: it never inherits an older revision's colour.
  if (newEnd > p) marks = subtract(marks, p, newEnd);
  if (rev) {
    if (newEnd > p) marks.push([p, newEnd, rev]);
    else line = rev; // pure deletion: flag the line
  }
  marks = tidy(marks.filter(([a, b]) => b > a && a < newText.length)).map(([a, b, r]) => [a, Math.min(b, newText.length), r]);
  if (!marks.length && !line) return undefined;
  return line ? { m: marks, l: line } : { m: marks };
}

/** The marks of an element after a change that may touch more places of its text: those between two of them stay on their words (#846). */
export function carryEdit(br: BlockRevision | undefined, oldText: string, newText: string): BlockRevision | undefined {
  const places = oldText === newText ? null : changedPlaces(oldText, newText);
  if (!br || !places || places.length < 2) return applyEdit(br, oldText, newText, null);
  // From the last place to the first: the offsets before each one are still the old text's.
  let cur = oldText;
  let out: BlockRevision | undefined = br;
  for (const h of [...places].reverse()) {
    const next = cur.slice(0, h.a) + newText.slice(h.b, h.be) + cur.slice(h.ae);
    out = applyEdit(out, cur, next, null);
    cur = next;
  }
  return out;
}

/** An element in one version of the project: its text and the marks for it. */
export interface MarkedText {
  text: string;
  br: BlockRevision | undefined;
}
/**
 * The marks of an element both versions changed (#846), for the merged `text`: every letter has the colour of the version
 * it comes from; one that both have, the colour of the version that changed it. Both changed it differently = `wins`.
 */
export function mergeRevisions(base: MarkedText | undefined, local: MarkedText, remote: MarkedText, text: string, wins: 'local' | 'remote'): BlockRevision | undefined {
  /** The letters of `text` a version has (null = not coloured). */
  const letters = (x: MarkedText | undefined): (string | null | undefined)[] => {
    const out: (string | null | undefined)[] = new Array<undefined>(text.length).fill(undefined);
    if (!x) return out;
    for (const [a, b] of carryEdit({ m: [[0, x.text.length, '']] }, x.text, text)?.m ?? []) out.fill(null, a, b);
    for (const [a, b, r] of carryEdit(x.br, x.text, text)?.m ?? []) out.fill(r, a, b);
    return out;
  };
  const pick = <T>(b: T, l: T, r: T): T => (l === r || r === b ? l : l === b || wins === 'remote' ? r : l);
  const [B, L, R] = [letters(base), letters(local), letters(remote)];
  const m: [number, number, string][] = [];
  for (let i = 0; i < text.length; i++) {
    const c = L[i] === undefined ? R[i] : R[i] === undefined ? L[i] : pick(B[i], L[i], R[i]);
    if (!c) continue;
    const last = m[m.length - 1];
    if (last && last[1] === i && last[2] === c) last[1]++;
    else m.push([i, i + 1, c]);
  }
  const l = pick(base?.br?.l, local.br?.l, remote.br?.l);
  if (!m.length && !l) return undefined;
  return l ? { m, l } : { m };
}

/** The later of two revisions flagging a line, by the list's order. */
const laterLine = (a: string | undefined, b: string | undefined, order: ReadonlyMap<string, number>) => (a && b ? ((order.get(b) ?? -1) > (order.get(a) ?? -1) ? b : a) : (a ?? b));

/**
 * The marks of the element `id` after an edit that moved text between elements (#793): each piece of text brings its own,
 * what is new among the pieces belongs to `rev` (null = not attributed). Of the move itself only the line is flagged –
 * of the element that was split or joined, not of the one the split made.
 */
export function carryMarks(marks: Readonly<Record<string, BlockRevision>>, move: TextMove, id: string, rev: string | null, order: ReadonlyMap<string, number>): BlockRevision | undefined {
  const text = move.now.get(id) ?? '';
  const was = move.was.get(id);
  if (text === was) return marks[id];
  let line = was === undefined ? undefined : marks[id]?.l;
  let moved = false;
  let own = 0;
  let fresh: [number, number, string][] = rev ? [[0, text.length, rev]] : [];
  const m: [number, number, string][] = [];
  for (const x of move.pieces) {
    if (x.to !== id || x.end <= x.start) continue;
    const by = x.at - x.start;
    for (const [a, b, r] of marks[x.from]?.m ?? []) m.push([Math.max(a, x.start) + by, Math.min(b, x.end) + by, r]);
    fresh = subtract(fresh, x.start + by, x.end + by);
    if (x.from === id) own += x.end - x.start;
    else {
      moved = true;
      if (!move.now.has(x.from)) line = laterLine(line, marks[x.from]?.l, order);
    }
  }
  if (rev && was !== undefined && (moved || own < was.length)) line = rev;
  const all = tidy([...m, ...fresh]);
  if (!all.length && !line) return undefined;
  return line ? { m: all, l: line } : { m: all };
}

/** Latest (highest in list order) revision that touched an element, or null. */
export function blockRevision(br: BlockRevision | undefined, order: Map<string, number>): string | null {
  if (!br) return null;
  let best: string | null = null;
  let bestI = -1;
  for (const id of [...br.m.map((m) => m[2]), ...(br.l ? [br.l] : [])]) {
    const i = order.get(id) ?? -1;
    if (i > bestI) {
      bestI = i;
      best = id;
    }
  }
  return best;
}

/** Marks [s, e) of an element as revised by `rev` (#345); an empty span of an empty element flags its line. */
export function markRange(br: BlockRevision | undefined, s: number, e: number, rev: string): BlockRevision | undefined {
  if (e <= s) return { m: br?.m ?? [], l: rev };
  const marks = tidy([...subtract(br?.m ?? [], s, e), [s, e, rev]]);
  return br?.l ? { m: marks, l: br.l } : { m: marks };
}

/** Takes every revision's marks off [s, e) of an element (#345); `whole`: the line's flag too. */
export function unmarkRange(br: BlockRevision | undefined, s: number, e: number, whole: boolean): BlockRevision | undefined {
  if (!br) return undefined;
  const marks = tidy(subtract(br.m, s, e));
  const l = whole ? undefined : br.l;
  if (!marks.length && !l) return undefined;
  return l ? { m: marks, l } : { m: marks };
}

// ------------------------------------------------------------------ Zpět / Znovu (#345)

/** The revisions' data a step may change: the list and settings, the locked pages, the marks of some elements. */
export interface RevSnap {
  meta: string;
  lock: string;
  marks: Record<string, string>;
}
export interface RevStep {
  before: RevSnap;
  after: RevSnap;
}

export function revSnap(p: Project, ids: Iterable<string>): RevSnap {
  const { marks, ...meta } = p.revisions;
  const m: Record<string, string> = {};
  for (const id of ids) m[id] = JSON.stringify(marks[id] ?? null);
  return { meta: JSON.stringify(meta), lock: JSON.stringify(p.pageLock ?? null), marks: m };
}

/**
 * A change of the revisions as a step (`f` changes the project; `ids` = the elements whose marks it may change,
 * 'all' = any – „Vymazat revize“); nothing changed = null.
 */
export function revStep(p: Project, ids: string[] | 'all', f: () => void): RevStep | null {
  const keys = ids === 'all' ? Object.keys(p.revisions.marks) : ids;
  const before = revSnap(p, keys);
  f();
  const all = ids === 'all' ? [...new Set([...keys, ...Object.keys(p.revisions.marks)])] : keys;
  for (const id of all) before.marks[id] ??= 'null';
  const after = revSnap(p, all);
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  return { before, after };
}

/**
 * Undoes / redoes a step: only the parts it changed, and only when they are still as it left them (a
 * collaborator or a later edit changed them meanwhile = skipped, nothing changed – D-140).
 */
export function applyRevStep(p: Project, s: RevStep, dir: 'undo' | 'redo'): 'applied' | 'skipped' {
  const from = dir === 'undo' ? s.after : s.before;
  const to = dir === 'undo' ? s.before : s.after;
  const now = revSnap(p, Object.keys(from.marks));
  const ids = Object.keys(from.marks).filter((id) => from.marks[id] !== to.marks[id]);
  // The locked pages compared by their pages and elements: typing moves an anchor inside its element (shiftAnchors).
  const lockKey = (l: string) => JSON.stringify((JSON.parse(l) as PageLock | null)?.pages.map((a) => [a.b, a.p]) ?? null);
  if ((from.meta !== to.meta && now.meta !== from.meta) || (from.lock !== to.lock && lockKey(now.lock) !== lockKey(from.lock)) || ids.some((id) => now.marks[id] !== from.marks[id])) return 'skipped';
  // A revision the step would take away that other text is marked with meanwhile (a collaborator writing in
  // it): skipped – its marks would be dropped with it.
  if (from.meta !== to.meta) {
    const kept = new Set((JSON.parse(to.meta) as { list: Revision[] }).list.map((r) => r.id));
    const gone = new Set((JSON.parse(now.meta) as { list: Revision[] }).list.map((r) => r.id).filter((id) => !kept.has(id)));
    const uses = (br: BlockRevision) => (br.l !== undefined && gone.has(br.l)) || br.m.some((x) => gone.has(x[2]));
    if (gone.size && Object.entries(p.revisions.marks).some(([id, br]) => !(id in to.marks) && uses(br))) return 'skipped';
  }
  if (from.meta !== to.meta) p.revisions = { ...(JSON.parse(to.meta) as Omit<Project['revisions'], 'marks'>), marks: p.revisions.marks };
  if (from.lock !== to.lock) {
    const l = JSON.parse(to.lock) as PageLock | null;
    if (l) p.pageLock = l;
    else delete p.pageLock;
  }
  for (const id of ids) {
    const v = JSON.parse(to.marks[id]) as BlockRevision | null;
    if (v) p.revisions.marks[id] = v;
    else delete p.revisions.marks[id];
  }
  return 'applied';
}

/**
 * „Označit jako revidované“ / „Zrušit označení revize“ on spans (pure – `Revisions.markSpans`): marked by the
 * current revision (started when none is open), or every revision's marks taken off. `lengthOf` = an element's
 * text length (a span to its end = the whole element: its line flag goes too). Returns whether anything changed.
 */
export function markSpansIn(p: Project, spans: { blockId: string; start: number; end: number }[], on: boolean, lengthOf: (id: string) => number | undefined): boolean {
  const rs = p.revisions;
  // A working note is no part of the script (#341, D-165): never marked as revised.
  const notes = new Set(p.blocks.filter((b) => b.type === 'note').map((b) => b.id));
  if (on) spans = spans.filter((s) => !notes.has(s.blockId));
  if (on && !spans.length) return false;
  if (on && !rs.current) startRevision(p);
  let changed = false;
  for (const s of spans) {
    const len = lengthOf(s.blockId) ?? s.end;
    const whole = s.start === 0 && s.end >= len;
    const next = on ? markRange(rs.marks[s.blockId], s.start, s.end, rs.current!) : unmarkRange(rs.marks[s.blockId], s.start, s.end, whole);
    if (JSON.stringify(next) === JSON.stringify(rs.marks[s.blockId])) continue;
    if (next) rs.marks[s.blockId] = next;
    else delete rs.marks[s.blockId];
    changed = true;
  }
  return changed;
}

/** Starts the next revision (the revisions' colours settled first) and makes it the current one. */
export function startRevision(p: Project): Revision {
  const rs = p.revisions;
  settleColors(rs);
  const r = nextRevision(rs);
  rs.list.push(r);
  rs.current = r.id;
  return r;
}

// ------------------------------------------------------------------ UI / editor integration

export interface RevisionsHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  project(): Project;
  change(): void;
}

/** States of the history whose marks are remembered for an element (Zpět / Znovu). */
const STATES_MAX = 300;

const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Revisions {
  private last = new Map<string, string>();
  /**
   * An element's text and marks before its first edit marked by the current revision (#487): when its text is
   * again exactly that (Zpět, or typed back by hand), the marks it had come back – no asterisk for a paragraph
   * that is as it was. Kept for one project and one revision; a change not tracked here (a collaborator's) drops it.
   */
  private orig = new Map<string, { text: string; marks: string; now: string }>();
  private origOf: { project: Project; rev: string | null } | null = null;
  /**
   * Zpět / Znovu put the locked pages' anchors back as they were with the text it restores (#519, D-169): the
   * next tracking takes them as they are – it does not move them again. Set by a step's side, used up by `track`.
   */
  private lockReplayed: { project: Project; changed: boolean } | null = null;
  /**
   * The elements whose marks went with their text already (#793), with that text: the next tracking goes on from it. (`last`
   * stays the text before: the locked pages' anchors are carried by it.)
   */
  private carried = new Map<string, string>();
  /**
   * The elements no longer in the script, with their text then (#835): their marks wait in the project, and Zpět / Znovu that
   * brings one back goes on from that text – it is no new one.
   */
  private gone = new Map<string, string>();
  /**
   * The elements text was moved in (#793): their marks as the edits here left them, and how many times others were found
   * there – they came from elsewhere (a collaborator's) and Zpět / Znovu of a step made before do not take them away.
   */
  private left = new Map<string, { marks: string; others: number }>();
  /**
   * Element -> the state of the history -> its text and marks then (#846): Zpět / Znovu that changes a text gives it the marks it
   * had there. `others`: as in `left`.
   */
  private states = new Map<string, Map<number, { text: string; marks: string; others: number }>>();
  /** The state of the history at the last tracking, and the last one remembered. */
  private lastAt = 0;
  private topAt = 0;
  /** The editor's moves through the history at the last tracking (#519): a change from Zpět / Znovu is no new step. */
  private seenMoves: number;
  private layer: HTMLElement;
  private styleEl: HTMLStyleElement;
  private names = new Set<string>();

  constructor(private host: RevisionsHost) {
    this.seenMoves = host.editor.historyMoves;
    this.lastAt = host.editor.historyAt;
    this.layer = h('div', 'rev-layer');
    host.paperWrap.append(this.layer);
    this.styleEl = h('style');
    document.head.append(this.styleEl);
  }

  /** Accepts the current text as the baseline (after load or remote changes) without marking anything. */
  accept(blocks: Block[]) {
    // A change not tracked here (a collaborator's, a project loaded): its element's earlier text is no way back.
    for (const b of blocks) if (this.last.has(b.id) && this.last.get(b.id) !== b.text) this.orig.delete(b.id);
    this.remember(blocks);
    this.carried.clear();
    this.lockReplayed = null;
    this.seenMoves = this.host.editor.historyMoves;
    this.lastAt = this.host.editor.historyAt;
  }

  /** The script as it is now is what the next change is compared with. */
  private remember(blocks: Block[]) {
    const now = new Map(blocks.map((b) => [b.id, b.text]));
    for (const texts of [this.last, this.carried]) for (const [id, text] of texts) if (!now.has(id)) this.gone.set(id, text);
    for (const id of this.gone.keys()) if (now.has(id)) this.gone.delete(id);
    this.last = now;
  }

  /**
   * Attributes local edits since the last call. Returns true when marks changed. `attribute` false:
   * the marks only move with the text (a change that isn't a revision, e.g. a conflict marker removed).
   */
  track(blocks: Block[], attribute = true): boolean {
    const rs = this.host.project().revisions;
    const rev = this.attributed(attribute);
    const p = this.host.project();
    // Locked pages (#345): anchors carried across Enter / Backspace splitting or joining elements. Text put back
    // by Zpět / Znovu came with its anchors (#519): none moved again.
    const replayed = this.lockReplayed?.project === p ? this.lockReplayed : null;
    this.lockReplayed = null;
    // Text changed by Zpět / Znovu (its own anchors put back or not – a collaborator's lock): no step to add to.
    const fromHistory = this.host.editor.historyMoves !== this.seenMoves;
    this.seenMoves = this.host.editor.historyMoves;
    // (One step at most since the last tracking: each new one has the edits before it tracked first.)
    const { historyAt: at, historyFrom } = this.host.editor;
    const wasAt = at === this.lastAt ? at : historyFrom;
    const lastAt = this.lastAt;
    this.lastAt = at;
    // (A new step after Zpět: there is no Znovu of the states after it.)
    if (!fromHistory && at !== lastAt && this.topAt > wasAt) for (const of of this.states.values()) for (const k of [...of.keys()]) if (k > wasAt) of.delete(k);
    if (!fromHistory) this.topAt = at;
    const lock = replayed ? undefined : p.pageLock;
    const lockBefore = lock ? JSON.stringify(lock) : null;
    let changed = carryAnchors(lock, this.last, blocks, 'split');
    for (const b of blocks) {
      const old = this.last.get(b.id) ?? '';
      // (Back by Zpět / Znovu: it had this text when it went.)
      const back = fromHistory && !this.last.has(b.id) ? this.gone.get(b.id) : undefined;
      const from = this.carried.get(b.id) ?? back ?? old;
      if (old === b.text && from === b.text) continue;
      // An anchor inside the element moves with the text (a change to send); a new element has none to move.
      if (this.last.has(b.id) && shiftAnchors(lock, b.id, old, b.text)) changed = true;
      if (from === b.text) {
        this.keepState(b.id, at, b.text); // its marks went with the text (#793)
        continue;
      }
      // A working note is no part of the script (#341, D-165): never a revision – its marks only move.
      let next = applyEdit(rs.marks[b.id], from, b.text, b.type === 'note' ? null : rev);
      if (!fromHistory && this.last.has(b.id)) this.keepState(b.id, wasAt, from);
      else if (this.left.has(b.id)) this.others(b.id);
      const then = fromHistory ? this.stateAt(b.id, at, from, b.text, lastAt) : null;
      if (then) next = then.br;
      const before = this.orig.get(b.id);
      // Only while its marks are as the tracking here left them (not changed meanwhile – a collaborator, a step).
      if (before && before.text === b.text && before.now === JSON.stringify(rs.marks[b.id] ?? null)) {
        // Back to the text it had before this revision's edits: its marks as they were then.
        if (!then) next = (JSON.parse(before.marks) as BlockRevision | null) ?? undefined;
        this.orig.delete(b.id);
      } else if (!before && rev && b.type !== 'note' && (this.last.has(b.id) || back !== undefined)) {
        this.orig.set(b.id, { text: from, marks: JSON.stringify(rs.marks[b.id] ?? null), now: '' });
      }
      if (JSON.stringify(next) !== JSON.stringify(rs.marks[b.id])) {
        if (next) rs.marks[b.id] = next;
        else delete rs.marks[b.id];
        changed = true;
      }
      const kept = this.orig.get(b.id);
      if (kept) kept.now = JSON.stringify(rs.marks[b.id] ?? null);
      this.wrote(b.id);
      this.keepState(b.id, at, b.text);
    }
    if (carryAnchors(lock, this.last, blocks, 'join')) changed = true;
    if (replayed?.changed) changed = true;
    if (lock && lockBefore !== null && !fromHistory && JSON.stringify(lock) !== lockBefore) this.lockStep(p, lockBefore, JSON.stringify(lock));
    this.remember(blocks);
    this.carried.clear();
    return changed;
  }

  /** The revision edits belong to now (null = the mode is off, or `attribute` false); of another project or revision nothing is kept. */
  private attributed(attribute: boolean): string | null {
    const project = this.host.project();
    const rs = project.revisions;
    if (this.origOf?.project !== project) {
      this.left.clear();
      this.gone.clear();
      this.states.clear();
    }
    if (this.origOf?.project !== project || this.origOf.rev !== (rs.current ?? null)) {
      this.orig.clear();
      this.origOf = { project, rev: rs.current ?? null };
    }
    return attribute && rs.active && rs.current ? rs.current : null;
  }
  /** The marks an element has now are those of its `text` in the state `at` of the history. */
  private keepState(id: string, at: number, text: string) {
    let of = this.states.get(id);
    if (!of) this.states.set(id, (of = new Map()));
    const others = this.others(id);
    of.delete(at); // (the last ones used stay)
    of.set(at, { text, marks: JSON.stringify(this.host.project().revisions.marks[id] ?? null), others });
    if (of.size > STATES_MAX) of.delete(of.keys().next().value!);
  }
  /** What an element was in the state `at`: kept with each change of it, so else as before the next one, or as after the last one. */
  private stateOf(id: string, at: number) {
    const of = this.states.get(id);
    if (!of || of.has(at)) return of?.get(at);
    const keys = [...of.keys()];
    const next = keys.filter((k) => k > at);
    return of.get(next.length ? Math.min(...next) : Math.max(...keys));
  }
  /**
   * The marks of an element whose text Zpět / Znovu changed from `from` to `text`, in the state `at` of the history (`was` = the one
   * before): exactly those it had there. What a collaborator wrote or marked since stays, and only what came back has its old
   * ones. null = not known.
   */
  private stateAt(id: string, at: number, from: string, text: string, was: number): { br: BlockRevision | undefined } | null {
    const then = this.stateOf(id, at);
    if (!then) return null;
    const old = this.reader()(then.marks);
    if (then.text === text && this.others(id) === then.others) return { br: old };
    const cur = this.host.project().revisions.marks[id];
    const mine = applyEdit(cur, from, text, null);
    const { p, newEnd } = textDiff(from, text);
    const back = (carryEdit(old, then.text, text)?.m ?? []).map(([s, e, r]) => [Math.max(s, p), Math.min(e, newEnd), r] as [number, number, string]);
    const left = this.stateOf(id, was);
    const l = left && (JSON.parse(left.marks) as BlockRevision | null)?.l === cur?.l ? old?.l : (cur?.l ?? old?.l);
    const m = tidy([...(mine?.m ?? []), ...back]);
    return { br: m.length || l ? { m, ...(l ? { l } : {}) } : undefined };
  }
  /** How many times the marks of an element were changed from elsewhere – asked before they are changed here. */
  private others(id: string): number {
    const marks = JSON.stringify(this.host.project().revisions.marks[id] ?? null);
    const x = this.left.get(id);
    if (!x) this.left.set(id, { marks, others: 0 });
    else if (x.marks !== marks) Object.assign(x, { marks, others: x.others + 1 });
    return x?.others ?? 0;
  }
  /** The marks of an element were changed here. */
  private wrote(id: string) {
    const x = this.left.get(id);
    if (x) x.marks = JSON.stringify(this.host.project().revisions.marks[id] ?? null);
  }
  /** `f` changes the marks here another way than by typing (marked by hand, its Zpět / Znovu): they are no collaborator's. */
  here<T>(f: () => T): T {
    for (const id of this.left.keys()) this.others(id);
    const done = f();
    this.changedHere();
    return done;
  }
  /** The marks were changed here just now (after `here` had seen to a collaborator's). */
  changedHere() {
    for (const id of this.left.keys()) this.wrote(id);
  }
  /** The marks of an element put; true = they are others than they were. */
  private put(id: string, br: BlockRevision | undefined): boolean {
    const { marks } = this.host.project().revisions;
    if (JSON.stringify(br) === JSON.stringify(marks[id])) return false;
    if (br) marks[id] = br;
    else delete marks[id];
    return true;
  }
  /** What was written in an element since the last tracking, before its text is moved (back). */
  private catchUp(id: string, text: string, rev: string | null) {
    const from = this.carried.get(id) ?? this.last.get(id);
    if (from === undefined || from === text) return;
    const { marks } = this.host.project().revisions;
    if (this.left.has(id)) this.others(id);
    const kept = this.orig.get(id);
    const was = JSON.stringify(marks[id] ?? null);
    // (Back to the text before this revision's edits: its marks as they were then, as `track`.)
    const back = kept?.now === was && kept.text === text;
    // (A step of Zpět / Znovu not tracked yet gave it back the text of that state: its marks too.)
    const { historyFrom, historyMoves } = this.host.editor;
    const then = historyMoves !== this.seenMoves ? this.stateOf(id, historyFrom) : undefined;
    const known = then?.text === text && then.others === this.others(id);
    this.put(id, known ? this.reader()(then.marks) : back ? ((JSON.parse(kept.marks) as BlockRevision | null) ?? undefined) : applyEdit(marks[id], from, text, this.isNote(id) ? null : rev));
    const now = JSON.stringify(marks[id] ?? null);
    if (back) this.orig.delete(id);
    else if (kept?.now === was) kept.now = now;
    else if (!kept && rev && !this.isNote(id)) this.orig.set(id, { text: from, marks: was, now });
    this.wrote(id);
    this.carried.set(id, text);
  }
  /** The marks of these elements are to be read: what was written in them (or put back by Zpět) and not tracked yet is, as `blocks` read. */
  caughtUp(ids: ReadonlySet<string>, blocks: readonly Block[]) {
    const rev = this.attributed(true);
    for (const b of blocks) if (ids.has(b.id)) this.catchUp(b.id, b.text, rev);
  }
  private isNote(id: string): boolean {
    return this.host.editor.blockEl(id)?.dataset.type === 'note';
  }

  /**
   * An edit moved text to other elements (#793): its marks go with it now, by exactly the characters it moved. `undo` / `redo`
   * put them back as they were (for the edit's step of Zpět / Znovu); all say whether a mark changed.
   */
  moveText(move: TextMove, attribute = true): { changed: boolean; undo(on?: StepScripts): boolean; redo(on?: StepScripts): boolean } {
    const rev = this.attributed(attribute);
    const { marks } = this.host.project().revisions;
    const ids = [...new Set([...move.was.keys(), ...move.now.keys()])];
    const snap = () => new Map(ids.map((id) => [id, JSON.stringify(marks[id] ?? null)]));
    for (const [id, text] of move.was) this.catchUp(id, text, rev);
    const before = snap();
    const others = new Map(ids.map((id) => [id, this.others(id)]));
    const order = this.order();
    const next = [...move.now].map(([id, text]) => ({ id, text, br: carryMarks(marks, move, id, this.isNote(id) ? null : rev, order) }));
    let changed = false;
    for (const { id, text, br } of next) {
      const was = move.was.get(id);
      this.carried.set(id, text);
      if (text === was) continue;
      let to = br;
      const kept = this.orig.get(id);
      const old = kept && kept.now === before.get(id) && kept.text === text ? (JSON.parse(kept.marks) as BlockRevision | null) : undefined;
      // The text it had before this revision's edits, with the same colours: no flag either (as `track`).
      if (old !== undefined && JSON.stringify(old?.m ?? []) === JSON.stringify(br?.m ?? [])) {
        to = old ?? undefined;
        this.orig.delete(id);
      } else if (!kept && rev && was !== undefined && !this.isNote(id)) this.orig.set(id, { text: was, marks: before.get(id)!, now: '' });
      if (this.put(id, to)) changed = true;
      const now = this.orig.get(id);
      if (now && (now === kept ? now.now === before.get(id) : true)) now.now = JSON.stringify(to ?? null);
    }
    const after = snap();
    for (const id of ids) this.wrote(id);
    const back = move.pieces.map((x) => ({ from: x.to, start: x.at, end: x.at + x.end - x.start, to: x.from, at: x.start }));
    return {
      changed,
      undo: (on) => this.replay({ was: move.now, now: move.was, pieces: back }, after, before, others, on),
      redo: (on) => this.replay(move, before, after, others, on),
    };
  }

  /** Marks kept as JSON – without those of revisions deleted meanwhile. */
  private reader(): (v: string | undefined) => BlockRevision | undefined {
    const known = new Set(this.host.project().revisions.list.map((r) => r.id));
    return (v) => {
      const br = JSON.parse(v ?? 'null') as BlockRevision | null;
      if (!br) return undefined;
      const m = br.m.filter((x) => known.has(x[2]));
      const l = br.l && known.has(br.l) ? br.l : undefined;
      return m.length || l ? { m, ...(l ? { l } : {}) } : undefined;
    };
  }

  private snap(ids: Iterable<string>): Map<string, string> {
    return new Map([...ids].map((id) => [id, JSON.stringify(this.host.project().revisions.marks[id] ?? null)]));
  }
  /**
   * Whole paragraphs that read `now` get the marks `to`; those a collaborator changed meanwhile (`others`) keep theirs.
   * `orig`: what was known of them then (`orig` of the class), for the steps before this one.
   */
  private putWhole(to: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>, others: ReadonlyMap<string, number>, orig?: () => Revisions['orig']): boolean {
    return this.here(() => {
      const parse = this.reader();
      let changed = false;
      for (const [id, text] of now) {
        if (this.others(id) === others.get(id) && this.put(id, parse(to.get(id)))) changed = true;
        const was = orig?.().get(id);
        if (was?.now === JSON.stringify(this.host.project().revisions.marks[id] ?? null)) this.orig.set(id, { ...was });
        else this.orig.delete(id);
        this.carried.set(id, text);
      }
      return changed;
    });
  }

  /**
   * Text moved into the stash or back (#835, its step recorded): the marks of a paragraph put aside whole go with it (the
   * stash has them), what stayed of the others keeps its own, and what came back has those it was put aside with.
   */
  stashed({ move, away, back }: StashMarks): { changed: boolean; undo(on?: StepScripts): boolean; redo(on?: StepScripts): boolean } {
    const parts = [...(move ? [move.pieces.length ? this.moveText(move) : this.replaceText(move)] : []), ...(away?.size ? [this.putAway(away)] : []), ...(back?.length ? [this.putBack(back)] : [])];
    return {
      changed: parts.some((x) => x.changed),
      undo: (on) => [...parts].reverse().map((x) => x.undo(on)).includes(true),
      redo: (on) => parts.map((x) => x.redo(on)).includes(true),
    };
  }
  /** The heading of a scene left out: nothing of its text stays; Zpět gives it the marks it had just before, also a collaborator's. */
  private replaceText(move: TextMove) {
    let had = this.cutOut(move.was);
    const { changed, undo, redo } = this.moveText(move);
    had.now();
    return {
      changed,
      undo: (on?: StepScripts) => [undo(on), had.undo(on)].includes(true),
      redo: (on?: StepScripts) => {
        had = this.cutOut(sameBefore(move.was, on));
        const done = redo(on);
        had.now();
        return done;
      },
    };
  }
  private putAway(texts: ReadonlyMap<string, string>) {
    let cut = this.cutOut(texts);
    const redo = (on?: StepScripts) => {
      // Znovu: put aside with the marks they have now (a collaborator's among them) – Zpět brings those.
      if (on) cut = this.cutOut(sameBefore(texts, on));
      const stay = new Set(on?.next.map((b) => b.id));
      const done = this.here(() => [...texts.keys()].map((id) => !stay.has(id) && this.put(id, undefined)).includes(true));
      cut.now();
      return done;
    };
    return { changed: redo(), undo: (on?: StepScripts) => cut.undo(on), redo };
  }
  private putBack(paras: NonNullable<StashMarks['back']>) {
    this.attributed(true); // (of this project)
    const texts = new Map(paras.map((x) => [x.id, x.text]));
    const to = new Map(paras.map((x) => [x.id, JSON.stringify(x.rev ?? null)]));
    const others = () => new Map([...texts.keys()].map((id) => [id, this.others(id)]));
    /** What was there before: the heading reading OMITTED, else nothing (a paragraph gone had this text). */
    let was = new Map<string, string>();
    let marks = new Map<string, string>();
    const redo = (on?: StepScripts) => {
      was = new Map([...texts.keys()].map((id) => [id, this.carried.get(id) ?? this.last.get(id) ?? this.gone.get(id) ?? '']));
      marks = this.snap(texts.keys());
      return this.putWhole(to, sameAfter(texts, on), others());
    };
    const undo = (on?: StepScripts) => {
      const next = new Map(on?.next.map((b) => [b.id, b.text]));
      // (They go back into the stash with the marks they have now, a collaborator's among them: Znovu brings those.)
      for (const [id, v] of this.snap(sameBefore(texts, on).keys())) to.set(id, v);
      return this.putWhole(marks, new Map([...was].filter(([id, text]) => (next.get(id) ?? text) === text)), others());
    };
    return { changed: redo(), undo, redo };
  }

  /**
   * Paragraphs about to be cut whole (#804): `undo` of the cut and `back` (they are pasted back: moved, so nothing in them is
   * new) give them the marks they have now. All say whether a mark changed. `now`: what others changed till now is no reason
   * to leave a paragraph out.
   */
  cutOut(texts: ReadonlyMap<string, string>): { undo(on?: StepScripts): boolean; now(): void; back(ids: ReadonlySet<string>): { undo(on?: StepScripts): boolean; redo(on?: StepScripts): boolean } } {
    this.attributed(true); // (of this project)
    const others = new Map([...texts.keys()].map((id) => [id, this.others(id)]));
    const put = (to: ReadonlyMap<string, string>, now: ReadonlyMap<string, string>, before?: () => Revisions['orig']) => this.putWhole(to, now, others, before);
    const was = this.snap(texts.keys());
    // (Of the same revision only.)
    const [since, kept] = [this.origOf, new Map([...this.orig].filter(([id]) => texts.has(id)).map(([id, x]) => [id, { ...x }]))];
    const orig = () => (this.attributed(true), this.origOf === since ? kept : (new Map() as Revisions['orig']));
    return {
      undo: (on) => put(was, sameAfter(texts, on), orig),
      // (The marks as they are now are the step's own.)
      now: () => {
        for (const id of texts.keys()) others.set(id, this.others(id));
      },
      back: (ids) => {
        const back = new Map([...texts].filter(([id]) => ids.has(id)));
        let empty = new Map<string, string>();
        return {
          // (Only the empty rest of the cut is there before the paste.)
          undo: (on) => put(empty, on ? sameAfter(new Map([...back.keys()].map((id) => [id, ''])), on) : new Map()),
          redo: (on) => {
            empty = this.snap(back.keys());
            return put(was, sameAfter(back, on), orig);
          },
        };
      },
    };
  }

  /**
   * The locked page (#345) that begins with the paragraph `from` begins with `to` in its place (#804), in the same step of Zpět.
   * A page that begins there already keeps it – with `over` (it came from elsewhere) not. `at`: where in `to` it begins.
   * True = done.
   */
  handAnchor(from: string, to: string, over = false, at = 0): boolean {
    const p = this.host.project();
    const page = p.pageLock?.pages.find((x) => x.b === from);
    const its = p.pageLock?.pages.find((x) => x.b === to && x.o === at);
    if (!page || (its && !over)) return false;
    const before = JSON.stringify(p.pageLock);
    if (its) its.b = from;
    Object.assign(page, { b: to, o: at });
    this.lockStep(p, before, JSON.stringify(p.pageLock));
    return true;
  }

  /**
   * A step's marks back: the texts `a` with the marks `from` become the texts `b` with `to`. A text as the step left it, with
   * marks only the edits here changed since (a word deleted and back), gets exactly those of the step. What a collaborator
   * wrote or marked since (`others` = as many times as the step found) stays, and goes with the text that moves.
   */
  private replay({ was: a, now: b, pieces }: TextMove, from: ReadonlyMap<string, string>, to: ReadonlyMap<string, string>, others: ReadonlyMap<string, number>, on?: StepScripts): boolean {
    const rev = this.attributed(true);
    const rs = this.host.project().revisions;
    const parse = this.reader();
    const text = (blocks: readonly Block[] | undefined, id: string, or: string | undefined) => (blocks ? blocks.find((x) => x.id === id)?.text : or);
    const nows = new Map([...from.keys()].map((id) => [id, text(on?.now, id, a.get(id))]));
    for (const [id, now] of nows) if (now !== undefined) this.catchUp(id, now, rev);
    // What a collaborator marked in the text that moves now (its place is known while the text is as the step left it).
    const theirs = pieces.flatMap((x) => {
      if (x.from === x.to || nows.get(x.from) !== a.get(x.from) || this.others(x.from) === others.get(x.from)) return [];
      const old = parse(from.get(x.from))?.m ?? [];
      const added = (rs.marks[x.from]?.m ?? []).flatMap((c) => old.reduce((left, [s, e, r]) => (r === c[2] ? subtract(left, s, e) : left), [c]));
      const by = x.at - x.start;
      return added.map(([s, e, r]) => ({ to: x.to, s: Math.max(s, x.start) + by, e: Math.min(e, x.end) + by, r })).filter((c) => c.e > c.s);
    });
    let changed = false;
    for (const [id, now] of nows) {
      const then = text(on?.next, id, b.get(id));
      if (then === undefined) continue;
      const cur = rs.marks[id];
      let br = applyEdit(parse(to.get(id)), b.get(id) ?? '', then, null);
      const was = JSON.stringify(cur ?? null);
      const own = this.others(id) === others.get(id);
      if (now !== undefined && was !== from.get(id) && !(own && now === a.get(id))) {
        const mine = applyEdit(cur, now, then, null);
        const { p, newEnd } = textDiff(now, then);
        const back = (br?.m ?? []).map(([s, e, r]) => [Math.max(s, p), Math.min(e, newEnd), r] as [number, number, string]);
        const l = mine?.l === parse(from.get(id))?.l ? br?.l : mine?.l;
        const m = tidy([...(mine?.m ?? []), ...back]);
        br = m.length || l ? { m, ...(l ? { l } : {}) } : undefined;
      }
      const came = then === b.get(id) ? theirs.filter((c) => c.to === id) : [];
      for (const c of came) br = markRange(br, c.s, c.e, c.r);
      if (this.put(id, br)) changed = true;
      this.wrote(id);
      if (came.length) this.left.get(id)!.others++; // a collaborator's here now: the steps before and after leave them too
      const kept = this.orig.get(id);
      if (kept?.text === then) this.orig.delete(id);
      else if (kept) kept.now = JSON.stringify(br ?? null);
      else if (rev && now !== undefined && now !== then && !this.isNote(id)) this.orig.set(id, { text: now, marks: was, now: JSON.stringify(br ?? null) });
      this.carried.set(id, then);
    }
    return changed;
  }

  /**
   * Anchors of locked pages moved by a local edit (#519): part of the edit's step of Zpět / Znovu (D-169, D-140) –
   * undone and redone with its text, so the pages get their numbers back. Only the anchors the step moved, and
   * only while each is as the step left it: an anchor of them a collaborator moved meanwhile (or pages locked anew
   * or unlocked) = this part skipped whole, the text is then tracked as any other edit; their other anchors stay.
   */
  private lockStep(p: Project, before: string, after: string) {
    const put = (from: string, to: string) => {
      const cur = this.host.project() === p ? p.pageLock : undefined;
      if (!cur) return;
      const f = JSON.parse(from) as PageLock;
      const t = JSON.parse(to) as PageLock;
      const pages = (l: PageLock) => l.pages.map((a) => a.p).join(' ');
      if (pages(cur) !== pages(f) || pages(t) !== pages(f)) return;
      const same = (a: PageLock['pages'][number], b: PageLock['pages'][number]) => a.b === b.b && a.o === b.o;
      const moved = f.pages.flatMap((a, i) => (same(a, t.pages[i]) ? [] : [i]));
      if (!moved.length || moved.some((i) => !same(cur.pages[i], f.pages[i]))) return;
      for (const i of moved) cur.pages[i] = { ...t.pages[i] };
      this.lockReplayed = { project: p, changed: true };
    };
    this.host.editor.addSide({ undo: () => put(after, before), redo: () => put(before, after) });
  }

  currentRevision(): Revision | undefined {
    const rs = this.host.project().revisions;
    return rs.list.find((r) => r.id === rs.current);
  }

  order(): Map<string, number> {
    return new Map(this.host.project().revisions.list.map((r, i) => [r.id, i]));
  }

  /** Highlights revised text and draws asterisks in the right margin. */
  paint() {
    const p = this.host.project();
    const rs = p.revisions;
    showText(
      this.styleEl,
      rs.list
        .map((r) => {
          const c = revisionColorOf(rs, r.id);
          return `${HL_IN}::highlight(rev-${safe(r.id)}) { background-color: ${c.paper}; text-decoration: underline 1px ${c.mark}; }`;
        })
        .join('\n'),
    );

    if (canHighlight()) {
      const per = new Map<string, Range[]>();
      for (const [blockId, br] of Object.entries(rs.marks)) {
        if (this.host.editor.blockEl(blockId)?.dataset.type === 'note') continue; // a working note (D-165)
        for (const [a, b, r] of br.m) {
          const range = this.host.editor.rangeFor(blockId, a, b);
          if (!range || range.collapsed) continue;
          const name = `rev-${safe(r)}`;
          if (!per.has(name)) per.set(name, []);
          per.get(name)!.push(range);
        }
      }
      for (const n of this.names) if (!per.has(n)) dropHighlight(n);
      const order = this.order();
      // Later revisions win where ranges touch.
      for (const [n, ranges] of per) setHighlight(n, ranges, order.get(rs.list.find((r) => `rev-${safe(r.id)}` === n)?.id ?? '') ?? 0);
      this.names = new Set(per.keys());
    }
    this.paintAsterisks();
  }

  paintAsterisks() {
    const p = this.host.project();
    const rs = p.revisions;
    const stars: HTMLElement[] = [];
    // All measured first, written at once (#708), as the flags of the notes.
    const done = () => (stars.length || this.layer.firstChild) && this.layer.replaceChildren(...stars);
    const wrap = this.host.paperWrap;
    const script = this.host.editor.root;
    if (!rs.list.length || !wrap.offsetParent) return void done();
    const zoom = parseFloat(getComputedStyle(wrap).getPropertyValue('--zoom')) || 1;
    const wr = wrap.getBoundingClientRect();
    const left = script.offsetLeft + script.offsetWidth - 52;
    const order = this.order();
    for (const [blockId, br] of Object.entries(rs.marks)) {
      const el = this.host.editor.blockEl(blockId);
      if (!el || el.dataset.type === 'note') continue; // a working note: no asterisk (D-165)
      const revId = blockRevision(br, order);
      const r = rs.list.find((x) => x.id === revId);
      if (!r) continue;
      const rects = this.host.editor.rangeFor(blockId, 0, el.textContent?.length ?? 0)?.getClientRects();
      const first = rects && rects.length ? rects[0] : el.getBoundingClientRect();
      const star = h('span', 'rev-star', '*');
      star.style.top = `${(first.top - wr.top) / zoom}px`;
      star.style.left = `${left}px`;
      star.style.color = revisionColorOf(rs, r.id).mark;
      star.title = `${revisionLook(rs, r).name} revize`;
      stars.push(star);
    }
    done();
  }

  // ------------------------------------------------------------------ commands (the caller records them as steps)

  /** Revisions Mode on / off (on without an open revision starts the next one). */
  setActive(on: boolean) {
    const p = this.host.project();
    if (on && !p.revisions.current) startRevision(p);
    p.revisions.active = on && !!p.revisions.current;
  }

  /** Locks the current revision and starts the next one (Revisions Mode on). */
  lockAndNext() {
    const p = this.host.project();
    settleColors(p.revisions);
    const cur = this.currentRevision();
    if (cur) cur.locked = true;
    startRevision(p);
    p.revisions.active = true;
  }

  /**
   * Marks the spans as revised by the current revision (started when none is open – the mode stays as it
   * is), or takes every revision's marks off them (`on` false). Returns whether anything changed.
   */
  markSpans(spans: { blockId: string; start: number; end: number }[], on: boolean): boolean {
    // Marked or unmarked by hand: the element's text coming back no longer gives the older marks back.
    for (const sp of spans) this.orig.delete(sp.blockId);
    return markSpansIn(this.host.project(), spans, on, (id) => this.last.get(id)?.length);
  }

  /** Asks, then empties the revisions (the script's text stays). */
  async confirmClear(): Promise<boolean> {
    return ask('Vymazat všechny revize a jejich barevné značky? Text scénáře zůstane beze změny.');
  }

  clearAll() {
    const p = this.host.project();
    p.revisions = { active: false, current: null, list: [], marks: {}, ...(p.revisions.palette ? { palette: p.revisions.palette } : {}) };
  }
}
