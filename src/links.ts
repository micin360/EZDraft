/**
 * Causal links of the Beat Board (stage 2, D-110 / D-111) – pure logic (no DOM, testable in Node).
 *
 * A link goes from a card `f` to a card `t`: "cause -> effect" (kind not stored) or "setup -> payoff"
 * (`k: 'setup'`). A setup may have no payoff yet (`t` missing) – an open setup, listed as a loose end.
 * Links live in `beatBoard.canvas.links` (synchronised as the `bedge` collection, apart from the
 * beats, D-052). A missing section is UNKNOWN (file saved by an older app version): nothing is
 * deleted on its behalf; the commands below create it only when the user adds a link.
 */
import type { Beat, BeatBoardData, CanvasLink } from './types';
import { hasOwn, safeKey, uid } from './types';
import { chronoRanks, hasChrono } from './chrono';

export type LinkKind = 'cause' | 'setup';
export const LINK_KINDS: LinkKind[] = ['cause', 'setup'];
export const LINK_KIND_LABELS: Record<LinkKind, string> = { cause: 'Příčina → následek', setup: 'Příprava → vyplacení' };
/** Longest label of a link (characters). */
export const LINK_LABEL_MAX = 60;

/** A link as shown: validated, with its id and a known kind. */
export interface ShownLink {
  id: string;
  from: string;
  /** Missing = an open setup. */
  to?: string;
  kind: LinkKind;
  label: string;
}

/** Kind of a stored link; an unknown kind (newer app version) is shown as a cause link. */
export function linkKind(l: CanvasLink): LinkKind {
  return l.k === 'setup' ? 'setup' : 'cause';
}

/**
 * The links to show, in a stable order (by id): both cards exist (the payoff may be missing only for
 * a setup), no link to itself, and of several links with the same cards and kind only the first.
 * Orphans and duplicates are hidden here only – the data stay as they are (D-021).
 */
export function shownLinks(b: BeatBoardData): ShownLink[] {
  const links = b.canvas.links;
  if (!links) return [];
  const ids = new Set(b.beats.map((x) => x.id));
  const seen = new Set<string>();
  const out: ShownLink[] = [];
  for (const id of Object.keys(links).sort()) {
    const l = links[id];
    const kind = linkKind(l);
    if (!ids.has(l.f)) continue;
    if (l.t === undefined ? kind !== 'setup' : !ids.has(l.t) || l.t === l.f) continue;
    const sig = `${kind}\n${l.f}\n${l.t ?? ''}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ id, from: l.f, to: l.t, kind, label: l.l ?? '' });
  }
  return out;
}

/** Links of one card, split by role. */
export function linksOfBeat(b: BeatBoardData, id: string) {
  const all = shownLinks(b);
  return {
    /** cause -> effect: this card is the cause. */
    leadsTo: all.filter((l) => l.kind === 'cause' && l.from === id),
    /** cause -> effect: this card is the effect. */
    comesFrom: all.filter((l) => l.kind === 'cause' && l.to === id),
    /** setup -> payoff (or open): this card is the setup. */
    setsUp: all.filter((l) => l.kind === 'setup' && l.from === id),
    /** setup -> payoff: this card is the payoff. */
    paysOff: all.filter((l) => l.kind === 'setup' && l.to === id),
  };
}

/** One card of a chain (#166): how many links away from the chosen card, and the link that reached it. */
export interface ChainStep {
  id: string;
  depth: number;
  via: ShownLink;
}

/** The causes and effects of a card along its links (#166). */
export interface Chain {
  /** Cards it comes from (causes, setups), nearest first, then in story order. */
  before: ChainStep[];
  /** Cards it leads to (effects, payoffs), nearest first, then in story order. */
  after: ChainStep[];
  /** Open setups (no payoff yet) of the card and of the cards after it. */
  open: ShownLink[];
  /** Ids of the links walked (for highlighting). */
  links: Set<string>;
}

/**
 * The chain of a card: both kinds of links (D-111) walked against and along their direction, each card
 * once per direction (a cycle ends at the card itself; a card of a cycle is both a cause and an effect).
 */
export function chainOf(b: BeatBoardData, id: string): Chain {
  const all = shownLinks(b);
  const lane = new Map(b.lanes.map((l, i) => [l.id, i]));
  const beat = new Map(b.beats.map((x) => [x.id, x]));
  // Story order as sortBeats (story.ts imports this module – no import back).
  const story = (x: string, y: string) => {
    const p = beat.get(x)!;
    const q = beat.get(y)!;
    return p.start - q.start || (lane.get(p.laneId) ?? 0) - (lane.get(q.laneId) ?? 0) || (x < y ? -1 : 1);
  };
  const links = new Set<string>();
  const walk = (next: (cur: string) => { to: string | undefined; l: ShownLink }[]): ChainStep[] => {
    const seen = new Set([id]);
    const out: ChainStep[] = [];
    let level = [id];
    for (let depth = 1; level.length; depth++) {
      const found: ChainStep[] = [];
      for (const cur of level) {
        for (const { to, l } of next(cur)) {
          if (to === undefined) continue;
          links.add(l.id);
          if (seen.has(to)) continue;
          seen.add(to);
          found.push({ id: to, depth, via: l });
        }
      }
      found.sort((x, y) => story(x.id, y.id));
      out.push(...found);
      level = found.map((x) => x.id);
    }
    return out;
  };
  const before = walk((cur) => all.filter((l) => l.to === cur).map((l) => ({ to: l.from, l })));
  const after = walk((cur) => all.filter((l) => l.from === cur).map((l) => ({ to: l.to, l })));
  const from = new Set([id, ...after.map((x) => x.id)]);
  const open = all.filter((l) => l.to === undefined && from.has(l.from));
  for (const l of open) links.add(l.id);
  return { before, after, open, links };
}

/** Open setups (no payoff yet) – the loose ends. */
export function looseEnds(b: BeatBoardData): ShownLink[] {
  return shownLinks(b).filter((l) => l.kind === 'setup' && l.to === undefined);
}

/**
 * The effect / payoff comes before its cause / setup (shown as a gentle warning only): in the story's
 * chronology when the project has one (D-119), else on the timeline. `ranks`: chronoRanks computed once
 * for many links (null = no chronology).
 */
export function timeConflict(b: BeatBoardData, l: ShownLink, ranks?: ReadonlyMap<string, number> | null): boolean {
  if (l.to === undefined) return false;
  const f = b.beats.find((x) => x.id === l.from);
  const t = b.beats.find((x) => x.id === l.to);
  if (!f || !t) return false;
  // With a chronology (D-119) the order the things happen in decides, not where the script tells them.
  const r = ranks === undefined ? (hasChrono(b) ? chronoRanks(b) : null) : ranks;
  return r ? (r.get(t.id) ?? 0) < (r.get(f.id) ?? 0) : t.start < f.start;
}

/** Whether a shown link with these cards and kind already exists (other than `except`). */
function exists(b: BeatBoardData, from: string, to: string | undefined, kind: LinkKind, except?: string): boolean {
  return shownLinks(b).some((l) => l.id !== except && l.from === from && l.to === to && l.kind === kind);
}

function beatExists(b: BeatBoardData, id: string | undefined): id is string {
  return !!id && safeKey(id) && b.beats.some((x) => x.id === id);
}

/**
 * Adds a link; returns its id, or null when it can't be made (a missing card, a link to itself, the
 * same link already there, a cause link without an effect). Linking a setup to a payoff closes an
 * open setup of the same card first, instead of adding another link.
 */
export function addLink(b: BeatBoardData, from: string, to: string | undefined, kind: LinkKind, label = ''): string | null {
  if (!beatExists(b, from)) return null;
  if (to !== undefined && (!beatExists(b, to) || to === from)) return null;
  if (to === undefined && kind !== 'setup') return null;
  if (exists(b, from, to, kind)) return null;
  const links = (b.canvas.links ??= {});
  if (kind === 'setup' && to !== undefined) {
    const open = looseEnds(b).find((l) => l.from === from);
    if (open) {
      links[open.id] = { ...links[open.id], t: to };
      return open.id;
    }
  }
  const id = 'k' + uid();
  const l: CanvasLink = { f: from };
  if (to !== undefined) l.t = to;
  if (kind !== 'cause') l.k = kind;
  const text = cleanLabel(label);
  if (text) l.l = text;
  links[id] = l;
  return id;
}

/** One line, at most LINK_LABEL_MAX characters (never half an emoji), no spaces at the ends – the same as validation (cleanLink). */
export function cleanLabel(s: string): string {
  return Array.from(s.replace(/\s+/g, ' ').trim()).slice(0, LINK_LABEL_MAX).join('').trim();
}

/** Changes a link; refused when it is gone or the change would make it a second copy of a shown link. */
function edit(b: BeatBoardData, id: string, fn: (l: CanvasLink) => CanvasLink | null): boolean {
  const links = b.canvas.links;
  if (!links || !safeKey(id) || !hasOwn(links, id)) return false;
  const next = fn({ ...links[id] });
  if (!next) return false;
  if (exists(b, next.f, next.t, linkKind(next), id)) return false;
  links[id] = next;
  return true;
}

export function removeLink(b: BeatBoardData, id: string): boolean {
  const links = b.canvas.links;
  if (!links || !safeKey(id) || !hasOwn(links, id)) return false;
  delete links[id];
  return true;
}

export function setLinkLabel(b: BeatBoardData, id: string, label: string): boolean {
  return edit(b, id, (l) => {
    const text = cleanLabel(label);
    if (text) l.l = text;
    else delete l.l;
    return l;
  });
}

/** Changes the kind; a cause link can't be left without an effect (an open setup stays a setup). */
export function setLinkKind(b: BeatBoardData, id: string, kind: LinkKind): boolean {
  return edit(b, id, (l) => {
    if (kind === 'cause' && l.t === undefined) return null;
    if (kind === 'cause') delete l.k;
    else l.k = kind;
    return l;
  });
}

/** Swaps cause and effect (not for an open setup). */
export function reverseLink(b: BeatBoardData, id: string): boolean {
  return edit(b, id, (l) => (l.t === undefined ? null : { ...l, f: l.t, t: l.f }));
}

/** Gives an open setup its payoff (or moves the payoff of a setup). */
export function setLinkTarget(b: BeatBoardData, id: string, to: string): boolean {
  if (!beatExists(b, to)) return false;
  return edit(b, id, (l) => (l.f === to ? null : { ...l, t: to }));
}

/** Removes every link of the given cards (part of deleting them, `deleteBeats`). */
export function removeLinksOfBeats(b: BeatBoardData, ids: ReadonlySet<string>): void {
  const links = b.canvas.links;
  if (!links) return;
  for (const id of Object.keys(links)) {
    const l = links[id];
    if (ids.has(l.f) || (l.t !== undefined && ids.has(l.t))) delete links[id];
  }
}

/** Whether the card has a shown link (deleting it then asks first). */
export function hasLinks(b: BeatBoardData, beat: Beat): boolean {
  return shownLinks(b).some((l) => l.from === beat.id || l.to === beat.id);
}

// ------------------------------------------------------------------ geometry (world pixels)

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Point where the line from the box's centre towards (tx, ty) leaves the box. */
export function edgePoint(r: Box, tx: number, ty: number): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const s = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity);
  return { x: cx + dx * s, y: cy + dy * s };
}

/** Length of the stub of an open setup (world pixels). */
export const OPEN_STUB = 56;

/** End points of a link between two boxes (edge to edge); an open setup = a stub to the right. */
export function linkLine(a: Box, b: Box | null): { x1: number; y1: number; x2: number; y2: number } {
  if (!b) {
    const y = a.y + a.h / 2;
    return { x1: a.x + a.w, y1: y, x2: a.x + a.w + OPEN_STUB, y2: y };
  }
  const p = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2);
  const q = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y };
}
