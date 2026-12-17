/**
 * Navigation between workspaces (#193): one way for every card, strip, row or link to say "show
 * this thing in that window". Pure logic + one registry – no DOM access (tested in Node).
 *
 * A view never calls another view: it builds its menu with `revealItems` (or calls `reveal`), and
 * main.ts, which owns the views, registers the one function that switches the workspace and asks the
 * target view to bring the thing into sight (`setRevealer`). Nothing here changes project data.
 *
 * New kinds of targets (e.g. a plot line) are added to `RevealTarget` and `PLACES`.
 */
import type { MenuItem } from './contextmenu';
import type { WorkspaceId } from './workspaces';
import { workspaceLabel } from './workspaces';

export type RevealTarget =
  /** A scene of the script (SceneInfo.id = the id of its heading block). */
  | { kind: 'scene'; id: string }
  /** A Beat Board card. */
  | { kind: 'beat'; id: string }
  /** A Project Bible entry. */
  | { kind: 'entity'; id: string };

export type RevealKind = RevealTarget['kind'];

/** Where each kind of target can be shown, in menu order. The Editor is the script. */
export const PLACES: Record<RevealKind, readonly WorkspaceId[]> = {
  scene: ['editor', 'board', 'beats', 'schedule'],
  beat: ['beats'],
  entity: ['bible'],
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

/** The whole "Ukázat v ▸" entry for a context menu, or nothing when there is no other place. */
export function revealMenu(t: RevealTarget, skip: Skip = null): MenuItem[] {
  const sub = revealItems(t, skip);
  return sub.length ? [{ label: 'Ukázat v', submenu: sub }] : [];
}

/** Minimal element shape for `flash` (fakes in Node). */
export interface FlashElement {
  classList: { add(c: string): void; remove(c: string): void };
}

/** Time the `.reveal-flash` highlight stays on (ms); the CSS animation is as long. */
export const FLASH_MS = 1600;

/** Briefly highlights an element just brought into view (a shown card, strip, row). */
export function flash(el: FlashElement, setTimer: (fn: () => void, ms: number) => unknown = setTimeout): void {
  el.classList.remove('reveal-flash');
  el.classList.add('reveal-flash');
  setTimer(() => el.classList.remove('reveal-flash'), FLASH_MS);
}
