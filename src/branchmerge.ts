/**
 * Merging a branch into its main version (#358, D-179): the existing three-way merge (`merge3`, D-035–D-063)
 * against the branch's base, then the script split into changes by paragraph that can each be accepted or
 * rejected. A paragraph both versions changed differently is a conflict: keep the main version's, take the
 * branch's, or keep both – the main version's stays in the script and the branch's becomes an alternate of the
 * paragraph (#346, D-172), never a marker in the text. Everything else of the project (Bible, Beat Board, plan,
 * budget …) is merged by merge3 as it is, its conflicts go to the list of merge conflicts.
 *
 * Paragraphs are matched by id: a branch is a copy of the main version, so a paragraph keeps its id in both.
 * Pure logic, no DOM.
 */
import type { StaleBase } from './branches';
import { findMarkers } from './conflicts';
import { lis } from './lis';
import { merge3, type MergeReport } from './local/merge';
import { restructurePlan } from './local/mergesplit';
import { imageKey } from './scriptimages';
import { groupMarks, sameSpans, spansRecord } from './textmarks';
import type { Alt, Block, BlockRevision, Project } from './types';
import { stashRevKey } from './stash';
import { uid } from './types';

/** add / del / chg / move: a change of the branch; conflict: both versions changed the paragraph. */
export type ItemKind = 'add' | 'del' | 'chg' | 'move' | 'conflict';
/** both: changed differently in both; branchDeleted: the branch deleted what the main version changed; mainDeleted: the reverse. */
export type ConflictKind = 'both' | 'branchDeleted' | 'mainDeleted';
export type Choice = 'accept' | 'reject' | 'main' | 'branch' | 'both';

export interface MergeItem {
  /** `<kind>:<paragraph id>` – one paragraph can be changed and moved (two items). */
  key: string;
  id: string;
  kind: ItemKind;
  conflict?: ConflictKind;
  /** The paragraph in the main version now (none: added by the branch / deleted in the main version). */
  main?: Block;
  /** The paragraph after the merge ('add', 'chg', 'move') or in the branch ('conflict'); none: deleted. */
  branch?: Block;
  /** The scene it is in (heading text; '' = before the first scene) and the heading's id. */
  scene: string;
  sceneId?: string;
  /**
   * Changes of one split / joined paragraph (its parts, #32): decided together – one rejected rejects them all,
   * else part of the text would be twice or lost.
   */
  group?: string;
  /** A conflict's paragraph stands elsewhere in the branch: „Z větve“ takes the place too (#580). */
  moved?: true;
  /**
   * A conflict of a paragraph one version split or joined (#580): decided whole – all its paragraphs in the main
   * version and in the branch (`main` / `branch` = their texts together), and those the branch changed (`alts`: what
   * „Obojí“ keeps as alternates).
   */
  parts?: { main: Block[]; branch: Block[]; alts: Block[]; away?: boolean };
}

export interface MergePlan {
  /** The merge with the script's conflicts resolved to the main version (every item at its default = `apply`). */
  result: Project;
  items: MergeItem[];
  /** Parts of the project besides the script the branch changed (merged as they are – Czech labels). */
  other: string[];
  /** Conflicts of this merge outside the script (recorded in the list of merge conflicts). */
  otherConflicts: number;
  report: MergeReport;
  main: Project;
  branch: Project;
  name: string;
}

export interface PlanOptions {
  now?: string;
  by?: string;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Records of one merge: every conflict of the script must be found to be decided in the preview. */
export const MERGE_RECORD_LIMIT = 1_000_000;

/** A text with its markers of the other version removed (`other`: replaced by the other version instead). */
function stripMarkers(text: string, other: boolean): string {
  let out = '';
  let at = 0;
  for (const m of findMarkers(text)) {
    out += text.slice(at, m.start) + (other ? m.other : '');
    at = m.end;
  }
  return out + text.slice(at);
}

/**
 * The formatting of the text (#353, D-175) of the paragraphs given taken from `from` (the version their text
 * now comes from), the rest kept; marks of paragraphs not in the script dropped.
 */
function marksFrom(p: Project, ids: ReadonlySet<string>, from: Project): void {
  if (!ids.size && !p.textMarks) return;
  const inScript = new Set(p.blocks.map((x) => x.id));
  const out = (p.textMarks ?? []).filter((m) => !ids.has(m.blockId) && inScript.has(m.blockId));
  for (const m of from.textMarks ?? []) if (ids.has(m.blockId) && inScript.has(m.blockId)) out.push(clone(m));
  if (out.length) p.textMarks = out;
  else delete p.textMarks;
}
const sameBlock = (a: Block, b: Block) => a.type === b.type && a.text === b.text && (a.synopsis ?? '') === (b.synopsis ?? '') && (a.color ?? '') === (b.color ?? '') && (a.dual ?? 0) === (b.dual ?? 0) && (a.img ? imageKey(a.img) : '') === (b.img ? imageKey(b.img) : '');

/** The parts of a project besides the script, as the merge preview names them. */
const PARTS: [string, (p: Project) => unknown][] = [
  ['Titulní strana a údaje projektu', (p) => p.meta],
  ['Beat Board', (p) => ({ ...p.beatBoard, view: undefined })],
  ['Bible', (p) => p.bible],
  ['Poznámky ve scénáři', (p) => [p.notes, p.noteTags]],
  ['Natáčecí plán', (p) => p.schedule],
  ['Rozpočet', (p) => p.budget],
  ['Záběry', (p) => [p.shots ?? [], p.shotOpts ?? null]],
  ['Rešerše', (p) => p.research ?? null],
  ['Úkoly a stavy', (p) => p.work ?? null],
  ['Odkladiště', (p) => p.stash ?? null],
  ['Překlady', (p) => p.translations ?? null],
  ['Barvy scénáře', (p) => p.scriptColors ?? null],
  ['Rozvržení a zamčené strany', (p) => [p.pageSize, p.pageLayout ?? null, p.pageLock ?? null]],
  ['Revize a čísla scén', (p) => [{ ...p.revisions, marks: undefined }, p.sceneLock]],
  ['Série', (p) => [p.season ?? null, p.episode ?? null]],
];

/** The formatting and footnotes of the paragraphs the branch left as they were (a changed one's are in the preview). */
function keptMarks(p: Project, same: ReadonlySet<string>): string {
  const by = groupMarks(p.textMarks);
  return JSON.stringify([...same].map((id) => spansRecord(by.get(id), Infinity) ?? null));
}

/** The ids of the paragraphs the branch did not change. */
function sameParagraphs(base: Project, branch: Project): Set<string> {
  const own = new Map(branch.blocks.map((b) => [b.id, b]));
  return new Set(base.blocks.filter((b) => own.has(b.id) && sameBlock(b, own.get(b.id)!)).map((b) => b.id));
}

const MARKS_PART = 'Formátování a poznámky pod čarou';
const ALTS_PART = 'Alternativy odstavců';

/** The parts the branch changed since its base (the text of the script is the preview's own). */
export function otherChanges(base: Project, branch: Project, decided: ReadonlySet<string> = new Set()): string[] {
  const out = PARTS.filter(([, f]) => JSON.stringify(f(base)) !== JSON.stringify(f(branch))).map(([label]) => label);
  // Merged without a line in the preview: said too, never „nothing new“ (#580).
  const same = sameParagraphs(base, branch);
  for (const id of decided) same.delete(id);
  if (keptMarks(base, same) !== keptMarks(branch, same)) out.push(MARKS_PART);
  if (JSON.stringify(base.alts ?? []) !== JSON.stringify(branch.alts ?? [])) out.push(ALTS_PART);
  return out;
}

/**
 * The base of the next merge after one that left some of the branch's script out (#580): the branch as merged with
 * the script of the earlier base – the script's changes are offered again, the other parts (merged already) not:
 * what the main version deleted or changed in them since then never comes back unseen.
 * `items`: a paragraph decided whole in the preview is offered again with its footnotes, its text unchanged or not.
 */
export function partBase(base: Project, branch: Project, items: readonly MergeItem[] = []): Project {
  const p = clone(branch);
  const same = sameParagraphs(base, branch);
  for (const it of items) for (const b of it.parts?.branch ?? []) same.delete(b.id);
  p.blocks = clone(base.blocks);
  const marks = [...(base.textMarks ?? []).filter((m) => !same.has(m.blockId)), ...(branch.textMarks ?? []).filter((m) => same.has(m.blockId))];
  if (marks.length) p.textMarks = clone(marks);
  else delete p.textMarks;
  // (The stash is the branch's, so are the marks of what is in it, #835.)
  const stashed = (x: Project, its: boolean) => Object.entries(x.revisions.marks).filter(([id]) => id.startsWith(stashRevKey('')) === its);
  p.revisions.marks = clone(Object.fromEntries([...stashed(base, false), ...stashed(branch, true)]));
  for (const id of same) {
    // A revision mark cleared in the main version since does not come back.
    if (branch.revisions.marks[id]) p.revisions.marks[id] = clone(branch.revisions.marks[id]);
    else delete p.revisions.marks[id];
  }
  if (base.scriptImages) p.scriptImages = { ...p.scriptImages, ...base.scriptImages };
  return p;
}

/** Inserts `b` after the nearest paragraph before it in `order` (ids) that `out` has in that order; none = at the start. */
function insertAfterPrev(out: Block[], order: readonly string[], b: Block): void {
  const at = new Map(out.map((x, i) => [x.id, i]));
  // Never after one that moved away: the text would go with it – unless its whole scene moved.
  const common = order.flatMap((id) => (id !== b.id && at.has(id) ? [at.get(id)!] : []));
  const kept = lis(common);
  const before = order.slice(0, order.indexOf(b.id)).filter((id) => at.has(id)).length;
  let head = before - 1;
  while (head >= 0 && out[common[head]].type !== 'scene') head--;
  const sceneOf = (i: number) => {
    while (i >= 0 && out[i].type !== 'scene') i--;
    return i;
  };
  // (a heading itself starts its own scene.)
  const along = b.type !== 'scene' && head >= 0 && !kept.has(head);
  for (let k = before - 1; k >= 0; k--)
    if (along ? sceneOf(common[k]) === common[head] : kept.has(k)) {
      out.splice(common[k] + 1, 0, b);
      return;
    }
  out.unshift(b);
}

/** `text` (both with single spaces) has `part`; a short one only as whole words („Ne“ is not in „Nevím“). */
function hasText(text: string, part: string): boolean {
  if (part.length >= 8) return text.includes(part);
  const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = part ? text.indexOf(part) : -1; i >= 0; i = text.indexOf(part, i + 1)) {
    const end = i + part.length;
    if (!(letter(part[0]) && letter(text[i - 1])) && !(letter(part[part.length - 1]) && letter(text[end]))) return true;
  }
  return false;
}

/** The nearest paragraph before `id` in `own` (in its order) that `other` has too. */
function prevIn(own: ReadonlyMap<string, Block>, id: string, other: ReadonlyMap<string, Block>): string | undefined {
  let prev: string | undefined;
  for (const x of own.keys()) {
    if (x === id) return prev;
    if (other.has(x)) prev = x;
  }
  return undefined;
}

/**
 * The merge of a branch into the main version, ready for the preview. `base`: the branch's base (the main
 * version when the branch was made), `main`: the main version now, `branch`: the branch now. Throws merge3's
 * NewerVersion for a project of a newer app.
 */
export function planMerge(base: Project, main: Project, branch: Project, name: string, opts: PlanOptions = {}): MergePlan {
  // The plan keeps its own copies: the open project may change while the preview is shown (a collaborator).
  main = clone(main);
  branch = clone(branch);
  // Only the content: the main version's branch records stay as they are, the branch's link never comes along.
  const local = clone(main);
  const remote = clone(branch);
  const b0 = clone(base);
  delete remote.branch;
  delete remote.share;
  delete b0.share;
  delete b0.branch;
  for (const p of [remote, b0]) {
    if (local.branches) p.branches = clone(local.branches);
    else delete p.branches;
  }
  // The chat belongs to the project it was written in: a branch's stays in the branch (#580).
  for (const p of [local, remote, b0]) {
    delete p.chat;
    delete p.chatOpts;
  }
  const { project: merged, report } = merge3(b0, local, remote, { now: opts.now, by: opts.by, limit: MERGE_RECORD_LIMIT });
  if (main.chat) merged.chat = clone(main.chat);
  if (main.chatOpts) merged.chatOpts = clone(main.chatOpts);

  const M = new Map(main.blocks.map((x) => [x.id, x]));
  const Br = new Map(branch.blocks.map((x) => [x.id, x]));
  const mainOrder = main.blocks.map((x) => x.id);
  // Paragraphs with a conflict of their text or type: decided whole in the preview, never a marker.
  const conflicts = new Map<string, ConflictKind>();
  for (const c of report.found) {
    const pl = c.place;
    if (!pl || pl.col !== 'blocks' || (pl.field !== 'text' && pl.field !== 'type')) continue;
    const m = M.get(pl.item);
    const b = Br.get(pl.item);
    const inMerged = merged.blocks.some((x) => x.id === pl.item);
    if (m && b && inMerged) conflicts.set(pl.item, 'both');
    else if (m && !b && !inMerged) conflicts.set(pl.item, 'branchDeleted');
    else if (!m && b && !inMerged) conflicts.set(pl.item, 'mainDeleted');
  }
  // Deleted in the branch, moved in the main version: merge3 keeps it without a word – decided in the preview (#580).
  const inBase = new Map(b0.blocks.map((x) => [x.id, x]));
  for (const r of merged.blocks) if (!conflicts.has(r.id) && inBase.has(r.id) && M.has(r.id) && !Br.has(r.id)) conflicts.set(r.id, 'branchDeleted');
  // Deleted in the main version, put back by a move in the branch (of it or of a paragraph beside it): stays
  // deleted; changed in the branch = decided in the preview.
  for (const r of [...merged.blocks]) {
    const b = Br.get(r.id);
    if (conflicts.has(r.id) || !b || M.has(r.id) || !inBase.has(r.id)) continue;
    merged.blocks.splice(merged.blocks.indexOf(r), 1);
    delete merged.revisions.marks[r.id];
    if (!sameBlock(inBase.get(r.id)!, b)) conflicts.set(r.id, 'mainDeleted');
  }
  // A safety net: a paragraph merge3 left with a marker of the other version (e.g. a part of a split
  // paragraph) is a conflict too – the marked text never stays in the script.
  const synth = new Map<string, { main: Block; branch: Block }>();
  const synthOther = new Set<string>();
  for (const r of merged.blocks) {
    if (conflicts.has(r.id) || !findMarkers(r.text).length) continue;
    const m = M.get(r.id);
    const b = Br.get(r.id);
    if (findMarkers(m?.text ?? '').length || findMarkers(b?.text ?? '').length) continue; // a marker of its own
    conflicts.set(r.id, 'both');
    for (const k of findMarkers(r.text)) synthOther.add(k.other);
    if (m && b) continue;
    const kept = stripMarkers(r.text, false);
    synth.set(r.id, { main: { ...r, text: kept }, branch: { ...r, text: stripMarkers(r.text, true) } });
  }
  // A paragraph one version split or joined, with a conflict in it: its parts can't be decided one by one (text twice
  // or lost) – one conflict of the whole, the main version's paragraphs in the script (#580).
  const rp = restructurePlan(b0, local, remote);
  const wholes: { ids: string[]; item: Omit<MergeItem, 'key' | 'scene' | 'sceneId'> }[] = [];
  const inWhole = new Set<string>();
  const joined = (l: readonly Block[]): Block | undefined => (l.length ? { ...l[0], text: l.map((x) => x.text).join('\n') } : undefined);
  // Text one version moved over a paragraph's edge: joined into the nearest paragraph before that it kept, cut out or
  // pasted into a new one. The merge has no region for it when the types differ or a part moved, the same thing (text
  // twice or lost).
  const flat0 = (t: string | undefined) => (t ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const joins: string[][] = [];
  // What each version (the branch, the main one) carried: the text, from which paragraph to which.
  const carried: { from: string; to: string; part: string }[][] = [[], []];
  const baseText = b0.blocks.map((x) => flat0(x.text));
  [Br, M].forEach((own, side) => {
    const text = new Map([...own].map(([id, x]) => [id, flat0(x.text)]));
    // Names and scene headings repeat: another one of the same text is not a part of this.
    const repeats = (x: Block) => x.type === 'character' || x.type === 'parenthetical' || x.type === 'scene';
    const added = [...own.values()].filter((x) => !inBase.has(x.id) && text.get(x.id) && !repeats(x));
    const beside = new Map(added.map((n) => [n.id, prevIn(own, n.id, inBase)]));
    // Anywhere in the script only a text long enough to be the same one, a shorter one only right beside its place.
    const isPart = (n: Block, hay: string, part: string, prev: string | undefined) =>
      /\p{L}/u.test(part) && hasText(hay, part) && ((part.length >= 8 && part.includes(' ')) || beside.get(n.id) === prev);
    const carry = (from: string, to: string, part: string) => {
      joins.push([to, from]);
      carried[side].push({ from, to, part });
    };
    /** The nearest paragraph of the base this version kept, from the i-th backwards / on (none = -1). */
    const near = (i: number, step: number) => {
      let k = i + step;
      while (k >= 0 && k < b0.blocks.length && !own.has(b0.blocks[k].id)) k += step;
      return k < b0.blocks.length ? k : -1;
    };
    b0.blocks.forEach((x, i) => {
      const was = baseText[i];
      if (!was) return;
      const cur = text.get(x.id);
      if (cur !== undefined) {
        // Cut out: a new paragraph with what this one lost.
        if (cur === was || repeats(x)) return;
        const rest = was.startsWith(cur) ? was.slice(cur.length).trim() : was.endsWith(cur) ? was.slice(0, was.length - cur.length).trim() : '';
        for (const n of added) {
          const t = text.get(n.id)!;
          // A few words of it („Po chvíli“) elsewhere are not the same text: a sentence or more.
          const same = beside.get(n.id) === x.id || /[.!?…]["“”]?$/.test(rest) || rest.split(' ').length > 3;
          if (isPart(n, was, t, x.id) && !hasText(cur, t)) carry(x.id, n.id, t);
          else if (same && isPart(n, t, rest, x.id)) carry(x.id, n.id, rest);
        }
        // Moved over the edge into the paragraph beside.
        for (const step of [-1, 1]) {
          const z = near(i, step);
          if (z < 0 || repeats(b0.blocks[z])) continue;
          const zt = text.get(b0.blocks[z].id)!;
          // What it gained: also when the rest of this paragraph was edited.
          const gain = zt === baseText[z] || !baseText[z] ? '' : zt.startsWith(baseText[z]) ? zt.slice(baseText[z].length).trim() : zt.endsWith(baseText[z]) ? zt.slice(0, zt.length - baseText[z].length).trim() : '';
          if (/\p{L}/u.test(gain) && hasText(was, gain) && !hasText(cur, gain)) carry(x.id, b0.blocks[z].id, gain);
          else if (/\p{L}/u.test(rest) && hasText(zt, rest) && !hasText(baseText[z], rest)) carry(x.id, b0.blocks[z].id, rest);
        }
        return;
      }
      // A name deleted with its line is not joined into a paragraph that mentions it.
      const next = b0.blocks[i + 1];
      const cue = x.type === 'character' || x.type === 'parenthetical';
      const k = near(i, -1);
      const on = near(i, 1);
      const into = k >= 0 ? text.get(b0.blocks[k].id)! : '';
      if (hasText(into, was) && !hasText(baseText[k], was) && !(cue && next && !own.has(next.id) && !hasText(into, baseText[i + 1]))) carry(x.id, b0.blocks[k].id, was);
      else if (!repeats(x) && on >= 0 && !repeats(b0.blocks[on]) && hasText(text.get(b0.blocks[on].id)!, was) && !hasText(baseText[on], was)) carry(x.id, b0.blocks[on].id, was);
      else if (!repeats(x)) {
        // Cut and pasted as a new one.
        const n = added.find((y) => isPart(y, text.get(y.id)!, was, b0.blocks[k]?.id));
        if (n) carry(x.id, n.id, was);
      }
    });
  });
  // Those with a paragraph in common are one.
  const sets: Set<string>[] = [];
  for (const own of [...rp.regions.map((r) => [r.k, ...r.absorbed, ...r.segs.flatMap((x) => [x.id, ...(x.drop ? [x.drop] : [])])]), ...rp.deleted.map((d) => [d.k, ...d.ids]), ...joins]) {
    const all = new Set(own);
    for (const s of sets.filter((x) => own.some((id) => x.has(id)))) {
      for (const id of s) all.add(id);
      sets.splice(sets.indexOf(s), 1);
    }
    sets.push(all);
  }
  const spansB = groupMarks(b0.textMarks);
  const spansV = groupMarks(branch.textMarks);
  // Merged without a conflict, yet twice in the script: a text the versions carried to different places, or one carried
  // and the other rewrote where it was.
  const mergedText = new Map(merged.blocks.map((x) => [x.id, flat0(x.text)]));
  const there = (id: string, part: string) => hasText(mergedText.get(id) ?? '', part);
  const twice = new Set<string>();
  carried.forEach((list, side) => {
    const [own, other] = side ? [M, Br] : [Br, M];
    for (const c of list) {
      const also = carried[1 - side].filter((d) => d.from === c.from && (hasText(d.part, c.part) || hasText(c.part, d.part)));
      if (also.some((d) => d.to !== c.to && [c, d].every((x) => there(x.to, d.part.length < c.part.length ? d.part : c.part)))) twice.add(c.from);
      // The other version edited right beside it: the merge kept it in both places.
      if (!hasText(flat0(own.get(c.from)?.text), c.part) && there(c.from, c.part) && there(c.to, c.part)) twice.add(c.from);
      // Both carried it to the same paragraph, each to another end of it.
      const times = (t: string | undefined) => flat0(t).split(c.part).length;
      if (times(mergedText.get(c.to)) > Math.max(times(own.get(c.to)?.text), times(other.get(c.to)?.text))) twice.add(c.from);
      const was = flat0(inBase.get(c.from)!.text);
      const now = other.has(c.from) ? flat0(other.get(c.from)!.text) : was;
      if (!also.length && own.has(c.from) && now !== was && now !== flat0(own.get(c.from)!.text) && !hasText(now, c.part) && there(c.to, c.part) && !hasText(flat0(other.get(c.to)?.text), c.part)) twice.add(c.from);
    }
  });
  for (const ids of sets) {
    if (![...ids].some((id) => twice.has(id)) && ![...ids].some((id) => conflicts.has(id))) continue;
    const mains = main.blocks.filter((x) => ids.has(x.id)).map(clone);
    const merged0 = new Map(merged.blocks.map((x) => [x.id, x]));
    // The branch's paragraphs: their text and type, the rest (synopsis, colour …) as merged.
    const theirs = branch.blocks.filter((x) => ids.has(x.id)).map((x) => ({ ...clone(M.has(x.id) ? (merged0.get(x.id) ?? x) : x), id: x.id, text: x.text, type: x.type }));
    if (!mains.length && !theirs.length) continue;
    // What the branch changed: a text, a type, or only the formatting and footnotes.
    const sameAs = (x: Block, o: Block | undefined) => !!o && o.text === x.text && o.type === x.type;
    const alts = theirs.filter((x) => x.text.trim() && (!sameSpans(spansV.get(x.id), spansB.get(x.id)) || !(mains.some((m) => sameAs(x, m)) || sameAs(x, inBase.get(x.id)))));
    // In the places the merge gave the parts (never behind the paragraph before, which may have moved).
    const own0 = new Map(mains.map((x) => [x.id, x]));
    merged.blocks = merged.blocks.filter((x) => !ids.has(x.id) || own0.has(x.id)).map((x) => (own0.has(x.id) ? clone(own0.get(x.id)!) : x));
    for (const m of mains) if (!merged.blocks.some((x) => x.id === m.id)) insertAfterPrev(merged.blocks, mainOrder, clone(m));
    for (const id of ids) {
      inWhole.add(id);
      conflicts.delete(id);
      synth.delete(id);
      if (main.revisions.marks[id]) merged.revisions.marks[id] = clone(main.revisions.marks[id]);
      else delete merged.revisions.marks[id];
    }
    // The branch's text is elsewhere than the paragraph was: „Z větve“ puts it there, not in the main version's place.
    const first = b0.blocks.find((x) => ids.has(x.id));
    const out = (own: ReadonlyMap<string, Block>) => new Map([...own].filter(([id]) => !ids.has(id)));
    const away = !!first && !!theirs.length && prevIn(Br, theirs[0].id, out(inBase)) !== prevIn(inBase, first.id, out(Br));
    const conflict: ConflictKind = !mains.length ? 'mainDeleted' : !theirs.length ? 'branchDeleted' : 'both';
    wholes.push({ ids: [...ids], item: { id: (mains[0] ?? theirs[0]).id, kind: 'conflict', conflict, main: joined(mains), branch: joined(theirs), parts: { main: mains, branch: theirs, alts, ...(away ? { away } : {}) } } });
  }
  const handled = new Set<string>();
  for (const c of report.found) {
    const pl = c.place;
    if (pl?.col === 'blocks' && (pl.field === 'text' || pl.field === 'type') && (conflicts.has(pl.item) || inWhole.has(pl.item))) handled.add(c.id);
    // A marker's record of a paragraph the safety net took (its place may name the original paragraph).
    else if (c.kind === 'text' && pl?.col === 'blocks' && synthOther.has(c.other ?? '')) handled.add(c.id);
  }
  if (merged.mergeConflicts) merged.mergeConflicts = merged.mergeConflicts.filter((c) => !handled.has(c.id));
  const found = report.found.filter((c) => !handled.has(c.id));
  // The default: the main version's paragraph (a conflict's branch version comes with the choice).
  const marks = merged.revisions.marks;
  for (const [id, kind] of conflicts) {
    const m = synth.get(id)?.main ?? M.get(id);
    if (!m || kind === 'mainDeleted') continue;
    const at = merged.blocks.findIndex((x) => x.id === id);
    // The text and type of the main version, the rest (synopsis, colour, dual) as merged.
    if (kind === 'both') merged.blocks[at] = { ...merged.blocks[at], text: m.text, type: m.type };
    else if (at < 0) insertAfterPrev(merged.blocks, mainOrder, clone(m));
    else merged.blocks[at] = clone(m);
    if (main.revisions.marks[id]) marks[id] = clone(main.revisions.marks[id]);
    else delete marks[id];
  }
  // Their formatting too: the main version's.
  marksFrom(merged, new Set([...conflicts.keys(), ...inWhole]), main);

  // Changes from the main version to the merge, by paragraph.
  const R = merged.blocks;
  const RI = new Map(R.map((x, i) => [x.id, i]));
  const items: (MergeItem & { pos: number; ord: number })[] = [];
  const sceneAt = (i: number): { scene: string; sceneId?: string } => {
    for (let j = Math.min(i, R.length - 1); j >= 0; j--) if (R[j].type === 'scene') return { scene: R[j].text, sceneId: R[j].id };
    return { scene: '' };
  };
  const posAfter = (order: readonly string[], id: string): number => {
    for (let i = order.indexOf(id) - 1; i >= 0; i--) {
      const j = RI.get(order[i]);
      if (j !== undefined) return j + 0.5;
    }
    return -0.5;
  };
  const push = (it: Omit<MergeItem, 'key' | 'scene' | 'sceneId'>, pos: number, own?: Block, ord = 0) => {
    const where = own?.type === 'scene' && !RI.has(own.id) ? { scene: own.text } : sceneAt(Math.floor(pos));
    items.push({ ...it, key: `${it.kind}:${it.id}`, ...where, pos, ord });
  };
  for (const [i, r] of R.entries()) {
    if (inWhole.has(r.id)) continue;
    const m = M.get(r.id);
    if (conflicts.get(r.id) === 'both' || conflicts.get(r.id) === 'branchDeleted') {
      const s = synth.get(r.id);
      const own = Br.get(r.id);
      // The branch's version: its text and type, the rest (synopsis, colour, dual, picture) as merged.
      const branchs = s?.branch ?? (own && conflicts.get(r.id) === 'both' ? { ...r, text: own.text, type: own.type } : own);
      push({ id: r.id, kind: 'conflict', conflict: conflicts.get(r.id), main: s?.main ?? m, branch: branchs }, i);
      continue;
    }
    if (!m) push({ id: r.id, kind: 'add', branch: r }, i);
    else if (!sameBlock(m, r)) push({ id: r.id, kind: 'chg', main: m, branch: r }, i);
  }
  // Several at the same place: in the order of their version (the main version's / the branch's).
  for (const [k, m] of main.blocks.entries()) if (!RI.has(m.id)) push({ id: m.id, kind: 'del', main: m }, posAfter(mainOrder, m.id), m, k);
  const branchOrder = branch.blocks.map((x) => x.id);
  for (const [id, kind] of conflicts) if (kind === 'mainDeleted') push({ id, kind: 'conflict', conflict: kind, branch: Br.get(id) }, posAfter(branchOrder, id), Br.get(id), branchOrder.indexOf(id));
  for (const w of wholes) {
    const at = RI.get(w.item.id);
    push(w.item, at ?? posAfter(branchOrder, w.item.id), at === undefined ? w.item.branch : undefined, at === undefined ? branchOrder.indexOf(w.item.id) : 0);
  }
  // Moves: paragraphs both have, out of the main version's order (the longest common order stays).
  const common = main.blocks.filter((m) => RI.has(m.id) && conflicts.get(m.id) !== 'branchDeleted' && !(inWhole.has(m.id) && !Br.has(m.id)));
  const isCon = (id: string) => conflicts.has(id) || inWhole.has(id);
  // A paragraph in conflict last: of two that changed places it is the moved one – decided with its own choice (#580).
  const free = common.map((m, k) => ({ k, at: RI.get(m.id)!, con: isCon(m.id) }));
  const plain0 = free.filter((x) => !x.con);
  const long = lis(plain0.map((x) => x.at));
  const keep = new Set(plain0.filter((_, i) => long.has(i)).map((x) => x.k));
  for (const x of free) if (x.con && free.every((y) => !keep.has(y.k) || y.k < x.k === y.at < x.at)) keep.add(x.k);
  common.forEach((m, k) => {
    if (keep.has(k)) return;
    const con = isCon(m.id) && items.find((x) => x.kind === 'conflict' && (x.id === m.id || !!x.parts?.main.some((y) => y.id === m.id)));
    if (con) con.moved = true;
    else push({ id: m.id, kind: 'move', main: m, branch: R[RI.get(m.id)!] }, RI.get(m.id)!);
  });
  items.sort((a, b) => a.pos - b.pos || a.ord - b.ord || a.key.localeCompare(b.key));
  // Split / joined paragraphs: their changes as one group (the regions merge3 merged as one text).
  const groupOf = new Map<string, string>();
  for (const r of rp.regions) {
    const own = [r.k, ...r.absorbed, ...r.segs.flatMap((x) => [x.id, ...(x.drop ? [x.drop] : [])]), ...Object.values(r.after ?? {}).flat()];
    for (const id of own) groupOf.set(id, `g:${r.k}`);
  }
  for (const d of rp.deleted) for (const id of [d.k, ...d.ids]) groupOf.set(id, `g:${d.k}`);
  // … and the joined ones wherever the other version moved them.
  for (const s of sets) {
    const g = [...s].map((id) => groupOf.get(id)).find((x) => x) ?? `g:${[...s][0]}`;
    const old = new Set([...s].map((id) => groupOf.get(id)));
    for (const [id, x] of groupOf) if (old.has(x)) groupOf.set(id, g);
    for (const id of s) groupOf.set(id, g);
  }
  const members = new Map<string, number>();
  for (const it of items) {
    const g = it.kind === 'conflict' ? undefined : groupOf.get(it.id);
    if (g) members.set(g, (members.get(g) ?? 0) + 1);
  }
  for (const it of items) {
    const g = it.kind === 'conflict' ? undefined : groupOf.get(it.id);
    if (g && (members.get(g) ?? 0) > 1) it.group = g;
  }
  // A paragraph joined into the one before it in the branch only (merge3 needs no plan for it): the
  // deletion and the change of the paragraph it went into.
  const flat = (t: string) => t.normalize('NFC').replace(/\s+/g, ' ').trim();
  const byKey = new Map(items.map((it) => [it.key, it]));
  for (const it of items) {
    if (it.kind !== 'del' || !it.main || !flat(it.main.text)) continue;
    const gone = flat(it.main.text);
    for (let k = mainOrder.indexOf(it.id) - 1; k >= 0; k--) {
      const pid = mainOrder[k];
      if (!RI.has(pid)) continue;
      const chg = byKey.get(`chg:${pid}`);
      if (chg?.main && chg.branch && flat(chg.branch.text).includes(gone) && !flat(chg.main.text).includes(gone)) {
        const g = chg.group ?? it.group ?? `g:${pid}`;
        for (const x of items) if (x.group && (x.group === chg.group || x.group === it.group)) x.group = g;
        chg.group = g;
        it.group = g;
      }
      break;
    }
  }

  return {
    result: merged,
    items: items.map(({ pos: _pos, ord: _ord, ...it }) => it),
    other: otherChanges(base, branch, inWhole),
    otherConflicts: found.length,
    report,
    main,
    branch,
    name,
  };
}

export interface AgainPlan {
  plan: MergePlan;
  /** The other parts an earlier merge may have brought already (empty = no question); in `plan` only with `again`. */
  ask: string[];
}

/**
 * The merge from a base older than the branch's last merge (`stale`: its file could not be written, that merge was
 * undone – staleBase, #580): the other parts merge without a preview of their own, so what the main version deleted since would
 * come back unseen. When they would change it, they are left out unless the user says so (`again`). Formatting and
 * alternates went back with the script by Zpět: after it they merge with the script, nothing is asked about them.
 */
export function planAgain(base: Project, main: Project, branch: Project, name: string, stale: StaleBase | null, again: boolean, opts: PlanOptions = {}): AgainPlan {
  const plan = planMerge(base, main, branch, name, opts);
  const back = stale === 'undone';
  const ask = stale && plan.other.length ? otherChanges(plan.main, plan.result).filter((x) => !back || (x !== MARKS_PART && x !== ALTS_PART)) : [];
  if (!ask.length || again) return { plan, ask };
  const from = partBase(base, branch, plan.items);
  if (back) {
    if (base.alts) from.alts = clone(base.alts);
    else delete from.alts;
    if (base.textMarks) from.textMarks = clone(base.textMarks);
    else delete from.textMarks;
  }
  return { plan: planMerge(from, main, branch, name, opts), ask };
}

/** What an item does when the user chooses nothing: changes accepted, a conflict keeps both versions. */
export const defaultChoice = (it: MergeItem): Choice => (it.kind === 'conflict' ? 'both' : 'accept');

/** The choices an item offers. */
export const choicesOf = (it: MergeItem): Choice[] => (it.kind === 'conflict' ? ['both', 'main', 'branch'] : ['accept', 'reject']);

/**
 * The choice of every item as the merge uses it (absent = the default): a group – the parts of one split / joined
 * paragraph – is rejected as a whole when any of its changes is.
 */
export function usedChoices(plan: Pick<MergePlan, 'items'>, choices: ReadonlyMap<string, Choice>): Map<string, Choice> {
  const own = (it: MergeItem): Choice => choices.get(it.key) ?? defaultChoice(it);
  const rejected = new Set(plan.items.filter((it) => it.group && own(it) === 'reject').map((it) => it.group!));
  return new Map(plan.items.map((it) => [it.key, it.group && rejected.has(it.group) ? 'reject' : own(it)]));
}

/** The choices taken to a plan made again: the same decision also when a change became a conflict or back (#580). */
export function keptChoices(plan: Pick<MergePlan, 'items'>, choices: ReadonlyMap<string, Choice>): Map<string, Choice> {
  const out = new Map<string, Choice>();
  for (const it of plan.items) {
    const own = choices.get(it.key);
    const was = it.kind === 'conflict' ? undefined : choices.get(`conflict:${it.id}`);
    if (own) out.set(it.key, own);
    // „Přijmout“ of a change is no choice of a conflict: the main version's text was not known then.
    else if (it.kind === 'conflict' && ['chg', 'add', 'del'].some((k) => choices.get(`${k}:${it.id}`) === 'reject')) out.set(it.key, 'main');
    // „Obojí“ keeps the main version's text in the script as „Hlavní verze“ does.
    else if (was === 'main' || was === 'both') out.set(it.key, 'reject');
  }
  // The parts of one paragraph always with one choice – the one shown is the one used.
  for (const [k, c] of usedChoices(plan, out)) if (c === 'reject') out.set(k, c);
  return out;
}

/** What becomes of an item's change (#580): it is in the script, its text is only an alternate, or the main version stays. */
export type Outcome = 'script' | 'alt' | 'main';
export function outcomeOf(it: MergeItem, c: Choice): Outcome {
  if (c === 'accept' || c === 'branch') return 'script';
  // „Obojí“ of a paragraph the branch deleted has no text of the branch: the main version's stays.
  return c === 'both' && it.conflict !== 'branchDeleted' && !(it.parts && !it.parts.alts.length) ? 'alt' : 'main';
}

/** The paragraph an alternate of a part goes to: its own when the main version has it, else the first of the whole. */
const altPlace = (it: MergeItem, b: Block): string => (it.parts?.main.length && !it.parts.main.some((x) => x.id === b.id) ? it.parts.main[0].id : b.id);

/** The texts „Obojí“ keeps as alternates. */
export const altBlocks = (it: MergeItem): Block[] => (it.parts ? it.parts.alts : it.branch ? [it.branch] : []);

const plain = (t: string) => t.normalize('NFC').replace(/[\s\u200b\ufeff]+/g, ' ').trim();

/**
 * The items whose paragraph (or the alternate of „Obojí“) is not in `now` as the merge `merged` made it (#580):
 * a merge is said to be done, and its branch archived, only when there are none.
 */
export function notMerged(plan: Pick<MergePlan, 'items'>, choices: ReadonlyMap<string, Choice>, merged: Project, now: Project): MergeItem[] {
  const used = usedChoices(plan, choices);
  const want = new Map(merged.blocks.map((b) => [b.id, b]));
  const have = new Map(now.blocks.map((b) => [b.id, b]));
  // The paragraph before each: a move is there only at its place.
  const before = (p: Project) => new Map(p.blocks.map((b, i) => [b.id, p.blocks[i - 1]?.id]));
  const wantAt = before(merged);
  const haveAt = before(now);
  return plan.items.filter((it) => {
    const differs = (id: string) => {
      const w = want.get(id);
      const x = have.get(id);
      return !w !== !x || (!!w && !!x && (w.type !== x.type || plain(w.text) !== plain(x.text)));
    };
    if ((it.parts ? [...it.parts.main, ...it.parts.branch].map((x) => x.id) : [it.id]).some(differs)) return true;
    if ((it.kind === 'move' || it.moved) && wantAt.get(it.id) !== haveAt.get(it.id)) return true;
    return outcomeOf(it, used.get(it.key)!) === 'alt' && altBlocks(it).some((b) => !now.alts?.some((a) => a.b === altPlace(it, b) && plain(a.text) === plain(b.text)));
  });
}

/**
 * The main version after the merge with the user's choices (absent = the default). Rejected changes keep the
 * main version's paragraph (at its place); a conflict kept „both“ leaves the main version's paragraph and adds
 * the branch's as its alternate (a paragraph the main version deleted: an alternate without a paragraph, to be
 * returned from the Alternativy panel). Nothing of the plan changes.
 */
export function applyMerge(plan: MergePlan, choices: ReadonlyMap<string, Choice>, now = Date.now(), newId: () => string = uid): Project {
  const p = clone(plan.result);
  const out = p.blocks;
  const marks: Record<string, BlockRevision> = p.revisions.marks;
  const mainOrder = plan.main.blocks.map((x) => x.id);
  const branchOrder = plan.branch.blocks.map((x) => x.id);
  const alts: Alt[] = p.alts ? p.alts : [];
  const used = usedChoices(plan, choices);
  // Paragraphs whose text now comes from the main version / the branch: their formatting follows (#353).
  const fromMain = new Set<string>();
  const fromBranch = new Set<string>();
  const setMarks = (id: string, from: Project) => {
    if (from.revisions.marks[id]) marks[id] = clone(from.revisions.marks[id]);
    else delete marks[id];
    (from === plan.branch ? fromBranch : fromMain).add(id);
    (from === plan.branch ? fromMain : fromBranch).delete(id);
  };
  const replace = (b: Block) => {
    const i = out.findIndex((x) => x.id === b.id);
    if (i >= 0) out[i] = clone(b);
  };
  // A conflict's version: its text and type, the rest (synopsis, colour, dual) as merged.
  const take = (b: Block) => {
    const i = out.findIndex((x) => x.id === b.id);
    if (i >= 0) out[i] = { ...out[i], text: b.text, type: b.type };
  };
  const remove = (id: string) => {
    const i = out.findIndex((x) => x.id === id);
    if (i >= 0) out.splice(i, 1);
    delete marks[id];
  };
  // With its formatting and footnotes (#359): as an alternate saved by hand has them.
  const branchMarks = groupMarks(plan.branch.textMarks);
  const alt = (b: Block, to = b.id) => {
    // The same version already among the paragraph's alternates (a branch merged again): not twice.
    const fm = spansRecord(branchMarks.get(b.id), b.text.length);
    if (alts.some((a) => a.b === to && a.text === b.text && a.type === b.type && sameSpans(a.fm, fm))) return;
    const o = alts.filter((a) => a.b === to).reduce((x, a) => Math.max(x, a.o + 1), 0);
    alts.push({ id: newId(), b: to, type: b.type, text: b.text, at: now, o, src: { k: 'merge', l: plan.name }, ...(fm ? { fm } : {}) });
  };
  // Removals and replacements first, then insertions in the main version's / branch's order.
  const insertMain: Block[] = [];
  const insertBranch: Block[] = [];
  for (const it of plan.items) {
    const c = used.get(it.key)!;
    // The main version's text stays: its alternates too – the one the branch took into its script would be nowhere (#580).
    // Also of a paragraph the main version deleted (its alternates are „Bez odstavce“).
    if (it.kind !== 'move' && outcomeOf(it, c) !== 'script') {
      const own = new Set(it.parts ? [...it.parts.main, ...it.parts.branch].map((x) => x.id) : [it.id]);
      for (const a of plan.main.alts ?? []) if (own.has(a.b) && !alts.some((x) => x.id === a.id)) alts.push(clone(a));
    }
    if (it.kind === 'add' && c === 'reject') remove(it.id);
    else if (it.kind === 'chg' && c === 'reject' && it.main) {
      replace(it.main);
      setMarks(it.id, plan.main);
    } else if (it.kind === 'del' && c === 'reject' && it.main) insertMain.push(it.main);
    else if (it.kind === 'move' && c === 'reject' && it.main) {
      const cur = out.find((x) => x.id === it.id);
      if (cur) {
        out.splice(out.indexOf(cur), 1);
        insertMain.push(cur);
      }
    } else if (it.kind === 'conflict') {
      if (it.parts) {
        // Whole: the main version's paragraphs are in the script (the default), or the branch's in their place.
        const { main: mains, branch: theirs } = it.parts;
        if (c === 'branch') {
          const at = mains.length ? out.findIndex((x) => x.id === mains[0].id) : -1;
          theirs.forEach((b, i) => {
            if (out.some((x) => x.id === b.id)) replace(b);
            else if (i === 0 && at >= 0 && !it.parts!.away) out.splice(at, 0, clone(b));
            else {
              // Right after the part before it in the branch: never torn apart where the main version moved that one.
              const before = i > 0 && branchOrder[branchOrder.indexOf(b.id) - 1] === theirs[i - 1].id ? out.findIndex((x) => x.id === theirs[i - 1].id) : -1;
              if (before >= 0) out.splice(before + 1, 0, clone(b));
              else insertAfterPrev(out, branchOrder, clone(b));
            }
            setMarks(b.id, plan.branch);
          });
          for (const m of mains) if (!theirs.some((b) => b.id === m.id)) remove(m.id);
          continue;
        }
        if (c === 'both') for (const b of it.parts.alts) alt(b, altPlace(it, b));
        // The branch moved it: the main version's place.
        if (it.moved)
          for (const m of mains) {
            remove(m.id);
            insertMain.push(m);
          }
        continue;
      }
      // The branch deleted it: „branch“ deletes it here too („both“ / „main“ keep the main version's).
      if (it.conflict === 'branchDeleted') {
        if (c === 'branch') remove(it.id);
      } else if (it.branch && it.conflict === 'both') {
        if (c === 'branch') {
          take(it.branch);
          setMarks(it.id, plan.branch);
        } else {
          if (c === 'both') alt(it.branch);
          // „Hlavní verze“: the paragraph as it is there – also its synopsis, colour … and its place (#580).
          // „Obojí“: the rest (synopsis, colour …) as merged, the place the main version's.
          if (it.main && c !== 'both') replace(it.main);
          const cur = it.moved && out.find((x) => x.id === it.id);
          if (cur) {
            out.splice(out.indexOf(cur), 1);
            insertMain.push(cur);
          }
        }
      } else if (it.branch && it.conflict === 'mainDeleted') {
        if (c === 'branch') insertBranch.push(it.branch);
        else if (c === 'both') alt(it.branch);
      }
    }
  }
  const byOrder = (order: readonly string[]) => (a: Block, b: Block) => order.indexOf(a.id) - order.indexOf(b.id);
  for (const b of insertMain.sort(byOrder(mainOrder))) {
    insertAfterPrev(out, mainOrder, clone(b));
    setMarks(b.id, plan.main);
  }
  for (const b of insertBranch.sort(byOrder(branchOrder))) {
    insertAfterPrev(out, branchOrder, clone(b));
    setMarks(b.id, plan.branch);
  }
  // Marks only of paragraphs in the script and the stash (#835); of the others the main version's as they were (for Zpět,
  // also of this merge).
  const ids = new Set(out.map((x) => x.id));
  for (const x of [...(p.stash?.items ?? []), ...(p.stash?.paras ?? [])]) ids.add(stashRevKey(x.id));
  for (const id of Object.keys(marks)) if (!ids.has(id)) delete marks[id];
  for (const [id, br] of Object.entries(plan.main.revisions.marks)) if (!ids.has(id) && !id.startsWith(stashRevKey(''))) marks[id] = clone(br);
  marksFrom(p, fromMain, plan.main);
  marksFrom(p, fromBranch, plan.branch);
  // „Z větve“: the alternate an earlier merge of this branch made of the same text („Obojí“) says nothing any more (#618).
  // Only an exact copy of what is in the script now; an edited one, another branch's or one in doubt stays.
  // (An alternate knows only the branch's name: with another branch of that name it may be that one's.)
  if (!plan.main.branches?.some((x) => x.name === plan.name && x.id !== plan.branch.branch?.id)) {
    const inScript = new Map(out.map((x) => [x.id, x]));
    const spans = groupMarks(p.textMarks);
    for (const it of plan.items) {
      if (it.kind !== 'conflict' || used.get(it.key) !== 'branch') continue;
      for (const { id, to } of altBlocks(it).map((b) => ({ id: b.id, to: altPlace(it, b) }))) {
        const b = inScript.get(id);
        if (!b) continue;
        const fm = spansRecord(spans.get(id), b.text.length);
        for (let i = alts.length - 1; i >= 0; i--) {
          const a = alts[i];
          if (a.src?.k === 'merge' && a.src.l === plan.name && (a.b === to || a.b === id) && a.type === b.type && a.text === b.text && sameSpans(a.fm, fm)) alts.splice(i, 1);
        }
      }
    }
  }
  if (alts.length || p.alts) p.alts = alts;
  return p;
}

/** „změněno 3, přidáno 2, … · konflikty 1“ – the preview's summary. */
export function itemsSummary(items: readonly MergeItem[]): string {
  const n = (k: ItemKind) => items.filter((x) => x.kind === k).length;
  const parts = [
    n('chg') && `změněno ${n('chg')}`,
    n('add') && `přidáno ${n('add')}`,
    n('del') && `smazáno ${n('del')}`,
    n('move') && `přesunuto ${n('move')}`,
    n('conflict') && `konflikty ${n('conflict')}`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'scénář beze změny';
}
