/**
 * Navigation between workspaces (#193): one way for every card, strip, row or link to say "show
 * this thing in that window". Pure logic + two registries (the revealer, the related things) – no
 * DOM access, no app state (tested in Node).
 *
 * A view never calls another view: it builds its menu with `revealItems` (or calls `reveal`), and
 * main.ts, which owns the views, registers the one function that switches the workspace and asks the
 * target view to bring the thing into sight (`setRevealer`). Nothing here changes project data.
 *
 * New kinds of targets are added to `RevealTarget` and `PLACES`.
 */
import type { MenuItem } from './contextmenu';
import type { WorkspaceId } from './workspaces';
import { workspaceLabel } from './workspaces';
import type { BeatBoardData, BibleKind, ProjectBible } from './types';
import type { SceneInfo } from './scenes';
import { detectInScene, linksOfScene } from './bible';
import { beatsOfScene, scenesOfBeat } from './beatscenes';
import type { Beat } from './types';
import { lineMap } from './types';
import { sortBeats } from './story';

export type RevealTarget =
  /** A scene of the script (SceneInfo.id = the id of its heading block). */
  | { kind: 'scene'; id: string }
  /** A Beat Board card. */
  | { kind: 'beat'; id: string }
  /** A Project Bible entry. */
  | { kind: 'entity'; id: string }
  /** A shooting day; `more` = further days highlighted with it (e.g. all days of a budget line). */
  | { kind: 'day'; id: string; more?: readonly string[] }
  /** A story line (D-132: one list – the id of a `beatBoard.lanes` line). */
  | { kind: 'line'; id: string };

export type RevealKind = RevealTarget['kind'];

/** Where each kind of target can be shown, in menu order. The Editor is the script. */
export const PLACES: Record<RevealKind, readonly WorkspaceId[]> = {
  scene: ['editor', 'board', 'beats', 'schedule'],
  beat: ['beats'],
  entity: ['bible'],
  day: ['schedule'],
  line: ['board', 'beats'],
};

/** Menu text of a place ("Scénář" reads better than the switcher's "Editor" here). */
export function placeLabel(p: WorkspaceId): string {
  return p === 'editor' ? 'Scénář' : (workspaceLabel(p) ?? p);
}

export function canReveal(t: RevealTarget, place: WorkspaceId): boolean {
  return PLACES[t.kind].includes(place);
}

/** Places a menu leaves out: its own window, places it offers by itself (null = unknown, ignored). */
export type Skip = WorkspaceId | null | readonly (WorkspaceId | null)[];

export type Revealer = (t: RevealTarget, place: WorkspaceId) => void;

let revealer: Revealer | null = null;

/** main.ts registers the one function that does the switching (null = nothing registered, e.g. tests). */
export function setRevealer(fn: Revealer | null): void {
  revealer = fn;
}

/** Shows the target in the place; a place that cannot show it does nothing. */
export function reveal(t: RevealTarget, place: WorkspaceId): void {
  if (!revealer || !canReveal(t, place)) return;
  revealer(t, place);
}

/**
 * The places where the target can be shown – the "Ukázat v" submenu – without `skip`: the window the
 * menu is in (already on screen) and places the menu offers on its own (e.g. "Otevřít ve scénáři").
 * Empty when there is nowhere else to go.
 */
export function revealItems(t: RevealTarget, skip: Skip = null): MenuItem[] {
  const out: readonly (WorkspaceId | null)[] = Array.isArray(skip) ? (skip as readonly (WorkspaceId | null)[]) : [skip as WorkspaceId | null];
  return PLACES[t.kind]
    .filter((p) => !out.includes(p))
    .map((p): MenuItem => ({ label: placeLabel(p), action: () => reveal(t, p) }));
}

/**
 * The whole "Ukázat v ▸" entry for a context menu, or nothing when there is no other place – followed
 * by the things related to the target (a scene's cards, its Bible entries), each group a submenu.
 */
export function revealMenu(t: RevealTarget, skip: Skip = null): MenuItem[] {
  const sub = revealItems(t, skip);
  return [...(sub.length ? [{ label: 'Ukázat v', submenu: sub }] : []), ...relatedMenu(t)];
}

/** The things related to the target as submenus, one per group (none when nothing is related). */
export function relatedMenu(t: RevealTarget): MenuItem[] {
  const out: MenuItem[] = [];
  for (const g of related ? related(t) : []) {
    if (!g.items.length) continue;
    out.push({ label: g.label, submenu: g.items.map((i): MenuItem => ({ label: i.label, action: () => reveal(i.target, i.place) })) });
  }
  return out;
}

/** Things related to a target, shown as one submenu. */
export interface RelatedGroup {
  label: string;
  items: { label: string; target: RevealTarget; place: WorkspaceId }[];
}

let related: ((t: RevealTarget) => RelatedGroup[]) | null = null;

/** main.ts registers where the related things come from (the open project); null = none. */
export function setRelated(fn: ((t: RevealTarget) => RelatedGroup[]) | null): void {
  related = fn;
}

/** At most this many items in a related submenu (a long list is better searched in its window). */
export const RELATED_MAX = 12;

const KIND_ORDER: BibleKind[] = ['character', 'location', 'prop'];

/**
 * What a scene is connected to: its Beat Board cards (story order) and its Bible entries – assigned
 * in the breakdown or found in the script (characters, then places, then props; by name).
 */
export function sceneRelated(board: BeatBoardData, bible: ProjectBible, scene: SceneInfo): RelatedGroup[] {
  const cards = beatsOfScene(board, scene.id);
  const ids = new Set(linksOfScene(bible, scene.id).map((l) => l.entityId));
  for (const kind of ['character', 'location'] as const) for (const e of detectInScene(scene, bible, kind).matched) ids.add(e.id);
  const entities = bible.entities
    .filter((e) => ids.has(e.id))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, 'cs'));
  return [
    {
      label: cards.length === 1 ? 'Kartička na Beat Boardu' : 'Kartičky na Beat Boardu',
      items: cards.slice(0, RELATED_MAX).map((b) => ({ label: b.title.trim() || 'Bez názvu', target: { kind: 'beat', id: b.id } as RevealTarget, place: 'beats' as WorkspaceId })),
    },
    {
      label: 'V Bibli',
      items: entities.slice(0, RELATED_MAX).map((e) => ({ label: e.name.trim() || 'Bez názvu', target: { kind: 'entity', id: e.id } as RevealTarget, place: 'bible' as WorkspaceId })),
    },
  ];
}

/**
 * What a story line is connected to (#193, D-132): its scenes (script order; a scene's line by its key –
 * id or alias) and its cards (story order), at most RELATED_MAX each.
 */
export function lineRelated(board: BeatBoardData, scenes: readonly SceneInfo[], laneId: string): RelatedGroup[] {
  const lines = lineMap(board.lanes);
  const inLine = scenes.filter((s) => !!s.color && lines.get(s.color)?.id === laneId);
  const cards = sortBeats(board, board.beats.filter((b) => b.laneId === laneId));
  return [
    {
      label: inLine.length === 1 ? 'Scéna v lince' : 'Scény v lince',
      items: inLine.slice(0, RELATED_MAX).map((s) => ({ label: `${s.label}. ${s.heading}`, target: { kind: 'scene', id: s.id } as RevealTarget, place: 'editor' as WorkspaceId })),
    },
    {
      label: cards.length === 1 ? 'Kartička v lince' : 'Kartičky v lince',
      items: cards.slice(0, RELATED_MAX).map((b) => ({ label: b.title.trim() || 'Bez názvu', target: { kind: 'beat', id: b.id } as RevealTarget, place: 'beats' as WorkspaceId })),
    },
  ];
}

/** Minimal element shape for `flash` (fakes in Node). */
export interface FlashElement {
  classList: { add(c: string): void; remove(c: string): void };
  readonly offsetWidth?: number;
}

/** Time the `.reveal-flash` highlight stays on (ms); the CSS animation is as long. */
export const FLASH_MS = 1600;

const flashTimers = new WeakMap<FlashElement, unknown>();

/**
 * Briefly highlights an element just brought into view (a shown card, strip, row). Shown again
 * meanwhile: the highlight starts over and lasts its full time.
 */
export function flash(
  el: FlashElement,
  setTimer: (fn: () => void, ms: number) => unknown = setTimeout,
  clearTimer: (t: unknown) => void = (t) => clearTimeout(t as number),
): void {
  const before = flashTimers.get(el);
  if (before !== undefined) clearTimer(before);
  el.classList.remove('reveal-flash');
  void el.offsetWidth; // a reflow: the animation starts again
  el.classList.add('reveal-flash');
  flashTimers.set(
    el,
    setTimer(() => {
      el.classList.remove('reveal-flash');
      flashTimers.delete(el);
    }, FLASH_MS),
  );
}

/**
 * The thing asked for, in its window: scrolled into view, focused (keyboard users continue from it,
 * not from the hidden window's button) and highlighted.
 */
export function showFound(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center' });
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  flash(el);
}

/**
 * What a card is connected to beyond its scenes: the Bible entries of all its scenes (in the order of
 * its scenes, each entry once, at most RELATED_MAX). Its scenes themselves are in the inspector.
 */
export function beatRelated(board: BeatBoardData, bible: ProjectBible, scenes: readonly SceneInfo[], beat: Beat): RelatedGroup[] {
  const seen = new Set<string>();
  const items: RelatedGroup['items'] = [];
  for (const id of scenesOfBeat(board, beat)) {
    const s = scenes.find((x) => x.id === id);
    if (!s) continue;
    for (const i of sceneRelated(board, bible, s)[1].items) {
      if (seen.has(i.target.id)) continue;
      seen.add(i.target.id);
      items.push(i);
    }
  }
  return [{ label: 'V Bibli', items: items.slice(0, RELATED_MAX) }];
}
