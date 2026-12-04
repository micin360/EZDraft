/**
 * Workspaces (issue #83, D-081): the six views, the switcher, Alt+1–6 and which toolbar tools each
 * layout shows or disables. Pure data + functions, no DOM access at import time (tested in Node).
 *
 * The workspace ids are also the `view` sent with presence (cloud.setView) – never rename them.
 * Keep to ES2021 here (the app build target): no `.at()`, no `Object.hasOwn`.
 */

export type WorkspaceId = 'editor' | 'board' | 'beats' | 'bible' | 'schedule' | 'budget' | 'export';
export type View = WorkspaceId;

export interface Workspace {
  readonly id: WorkspaceId;
  /** Visible switcher text (Czech). */
  readonly label: string;
  /** data-action of the switcher button (handler in main.ts `actions`). */
  readonly action: string;
  /** Alt+key; equals the position in WORKSPACES. */
  readonly key: number;
}

export const WORKSPACES: readonly Workspace[] = [
  { id: 'editor', label: 'Editor', action: 'viewEditor', key: 1 },
  { id: 'board', label: 'Nástěnka', action: 'viewBoard', key: 2 },
  { id: 'beats', label: 'Beat Board', action: 'viewBeats', key: 3 },
  { id: 'bible', label: 'Bible', action: 'viewBible', key: 4 },
  { id: 'schedule', label: 'Natáčení', action: 'viewSchedule', key: 5 },
  { id: 'budget', label: 'Rozpočet', action: 'viewBudget', key: 6 },
  { id: 'export', label: 'Export', action: 'viewExport', key: 7 },
];

export function isWorkspaceId(v: unknown): v is WorkspaceId {
  return WORKSPACES.some((w) => w.id === v);
}

/** Label for an untrusted value (e.g. a view reported by another client); null = unknown. */
export function workspaceLabel(v: unknown): string | null {
  const w = WORKSPACES.find((x) => x.id === v);
  return w ? w.label : null;
}

/** What is on screen: a workspace, or the Beat Board with the script beside it (split). */
export type Layout = WorkspaceId | 'beats+script';

/** The split preference counts only in the Beat Board. */
export function layoutOf(view: WorkspaceId, split: boolean): Layout {
  return view === 'beats' && split ? 'beats+script' : view;
}

/** Whether the script page is visible (Editor, or the Beat Board split). */
export function scriptOnScreen(l: Layout): boolean {
  return l === 'editor' || l === 'beats+script';
}

/** Whether the scene panel (bottom timeline) belongs to the layout (D-081: Editor, Board, Beat Board). */
export function sidebarOnScreen(l: Layout): boolean {
  return toolState('sidebar', l).visible;
}

/**
 * Whose history ↶ ↷ use; null = nothing to undo here. The Nástěnka uses the editor's history:
 * deleting and moving scenes there goes through it (D-081).
 */
export function historyOwner(l: Layout): 'editor' | 'beatBoard' | null {
  if (l === 'beats') return 'beatBoard';
  if (l === 'editor' || l === 'board' || l === 'beats+script') return 'editor';
  return null;
}

export type Bar = 'global' | 'context' | 'status';
type Where = 'all' | readonly Layout[];
interface ToolDef {
  readonly id: string;
  readonly bar: Bar;
  /** Where the tool is visible. */
  readonly show: Where;
  /** Where it is enabled (default: wherever it is visible). */
  readonly enable?: Where;
}

const SCRIPT: readonly Layout[] = ['editor', 'beats+script'];

/** Every toolbar tool; index.html marks its elements with data-tool="<id>" (checked by a test). */
export const TOOLS = [
  { id: 'hub', bar: 'global', show: 'all' },
  { id: 'file', bar: 'global', show: 'all' },
  { id: 'workspaces', bar: 'global', show: 'all' },
  { id: 'history', bar: 'global', show: 'all', enable: ['editor', 'board', 'beats', 'beats+script'] },
  { id: 'sidebar', bar: 'status', show: ['editor', 'board', 'beats', 'beats+script'] },
  { id: 'elements', bar: 'context', show: SCRIPT },
  { id: 'zoom', bar: 'context', show: SCRIPT },
  { id: 'notes', bar: 'context', show: SCRIPT },
  { id: 'breakdown', bar: 'context', show: SCRIPT },
  { id: 'revisions', bar: 'context', show: SCRIPT },
  { id: 'sceneLock', bar: 'context', show: SCRIPT },
  { id: 'stats', bar: 'context', show: SCRIPT },
] as const satisfies readonly ToolDef[];

export type ToolId = (typeof TOOLS)[number]['id'];

export interface ToolState {
  readonly visible: boolean;
  readonly enabled: boolean;
}

const within = (where: Where, l: Layout) => where === 'all' || where.indexOf(l) >= 0;

export function isToolId(v: unknown): v is ToolId {
  return TOOLS.some((t) => t.id === v);
}

export function toolState(tool: ToolId, l: Layout): ToolState {
  const def: ToolDef = TOOLS.find((t) => t.id === tool)!;
  const visible = within(def.show, l);
  return { visible, enabled: visible && within(def.enable ?? def.show, l) };
}

/** Whether a bar has any visible tool in the layout (an empty context bar is hidden). */
export function barVisible(bar: Bar, l: Layout): boolean {
  return TOOLS.some((t) => t.bar === bar && toolState(t.id, l).visible);
}

/** KeyboardEvent satisfies this; tests pass plain objects. */
export interface KeyLike {
  readonly code: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  getModifierState?(key: string): boolean;
}

/** Where the key press happens; any true value blocks the shortcut. */
export interface KeyContext {
  /** Focus in an input, textarea or select (values are typed there; Option+digit types on macOS). */
  readonly inField?: boolean;
  /** The project hub is open (the app is hidden under it). */
  readonly hubOpen?: boolean;
  /** A modal dialog or a context menu is open. */
  readonly modalOpen?: boolean;
}

/**
 * Alt+1–6 → workspace, by the physical key (`e.code`: a Czech layout gives "+ěščřž" in `e.key`).
 * Never with AltGr (Ctrl+Alt on Windows), Ctrl, ⌘, Shift, the numpad (Alt codes on Windows),
 * a held key or IME composition.
 */
export function workspaceForKey(e: KeyLike, ctx: KeyContext = {}): WorkspaceId | null {
  const m = /^Digit([1-7])$/.exec(e.code);
  if (!m || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (e.repeat || e.isComposing) return null;
  if (e.getModifierState && e.getModifierState('AltGraph')) return null;
  if (ctx.inField || ctx.hubOpen || ctx.modalOpen) return null;
  return WORKSPACES[Number(m[1]) - 1].id;
}

/** Minimal element shape (fakes in Node). The registry owns `hidden` / `disabled` of [data-tool] elements. */
export interface ToolElement {
  readonly dataset: { tool?: string };
  hidden: boolean;
  disabled?: boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Shows, hides, enables and disables the toolbar tools for the layout. */
export function applyTools(els: Iterable<ToolElement>, l: Layout): void {
  for (const el of els) {
    const id = el.dataset.tool;
    if (!isToolId(id)) {
      console.warn(`Unknown toolbar tool: ${String(id)}`);
      continue;
    }
    const s = toolState(id, l);
    el.hidden = !s.visible;
    if ('disabled' in el) el.disabled = !s.enabled;
    else if (s.enabled) el.removeAttribute('aria-disabled');
    else el.setAttribute('aria-disabled', 'true');
  }
}
