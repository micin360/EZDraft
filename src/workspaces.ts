/**
 * Workspaces (issue #83, D-081, D-087): the ten views, the switcher, Alt+1–9 and Alt+0 and which toolbar
 * tools each layout shows or disables. Pure data + functions, no DOM access at import time (tested in Node).
 *
 * The workspace ids are also the `view` sent with presence (cloud.setView) – never rename them.
 * Keep to ES2021 here (the app build target): no `.at()`, no `Object.hasOwn`.
 */

import { shortcutLetter } from './keys';

export type WorkspaceId = 'editor' | 'board' | 'beats' | 'bible' | 'schedule' | 'budget' | 'export' | 'shots' | 'research' | 'translation';
export type View = WorkspaceId;

export interface Workspace {
  readonly id: WorkspaceId;
  /** Visible switcher text (Czech). */
  readonly label: string;
  /** data-action of the switcher button (handler in main.ts `actions`). */
  readonly action: string;
  /** Alt+key; equals the position in WORKSPACES (10 = Alt+0, see altDigit). */
  readonly key: number;
  /** id of the view element in index.html. */
  readonly pane: string;
}

export const WORKSPACES: readonly Workspace[] = [
  { id: 'editor', label: 'Editor', action: 'viewEditor', key: 1, pane: 'editor-view' },
  { id: 'board', label: 'Nástěnka', action: 'viewBoard', key: 2, pane: 'board-view' },
  { id: 'beats', label: 'Beat Board', action: 'viewBeats', key: 3, pane: 'beat-view' },
  { id: 'bible', label: 'Bible', action: 'viewBible', key: 4, pane: 'bible-view' },
  { id: 'schedule', label: 'Natáčení', action: 'viewSchedule', key: 5, pane: 'schedule-view' },
  { id: 'budget', label: 'Rozpočet', action: 'viewBudget', key: 6, pane: 'budget-view' },
  { id: 'export', label: 'Export', action: 'viewExport', key: 7, pane: 'export-view' },
  // Shot list and storyboard (#271, D-144) – last, so Alt+1–7 keep their workspaces.
  { id: 'shots', label: 'Záběry', action: 'viewShots', key: 8, pane: 'shots-view' },
  // Research notes, sources and citations (#284, D-149) – last, so Alt+1–9 keep their workspaces.
  { id: 'research', label: 'Rešerše', action: 'viewResearch', key: 9, pane: 'research-view' },
  // Translation mode (#360, D-181) – the tenth, on Alt+0.
  { id: 'translation', label: 'Překlad', action: 'viewTranslation', key: 10, pane: 'translation-view' },
];

/** The digit of a workspace's Alt+key (the tenth is Alt+0). */
export const altDigit = (w: Pick<Workspace, 'key'>): number => w.key % 10;

export function isWorkspaceId(v: unknown): v is WorkspaceId {
  return WORKSPACES.some((w) => w.id === v);
}

/** Label for an untrusted value (e.g. a view reported by another client); null = unknown. */
export function workspaceLabel(v: unknown): string | null {
  const w = WORKSPACES.find((x) => x.id === v);
  return w ? w.label : null;
}

/**
 * Title suffix of a collaborator's avatar for the workspace they are in (a value from another client,
 * maybe an older or a newer one): nothing for the Editor and for anything unknown.
 */
export function presenceNote(view: unknown): string {
  if (view === 'editor') return '';
  const l = workspaceLabel(view);
  return l ? ` (${l})` : '';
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

/** Which view elements are shown for the layout (the split shows the script beside the Beat Board). */
export function panesFor(l: Layout): { pane: string; visible: boolean }[] {
  return WORKSPACES.map((w) => ({ pane: w.pane, visible: w.id === l || (l === 'beats+script' && (w.id === 'beats' || w.id === 'editor')) }));
}

/**
 * What Ctrl+P prints (D-087): the Natáčení and the Rozpočet their own PDF, the Beat Board its outline
 * (D-141; with the script beside it the script) – in its Treatment view the treatment (#268) –, everywhere
 * else the script.
 */
export type PrintTarget = 'script' | 'schedule' | 'budget' | 'outline' | 'treatment' | 'shots' | 'research';
export function printTarget(l: Layout, treatment = false): PrintTarget {
  return l === 'research' ? 'research' : l === 'shots' ? 'shots' : l === 'schedule' ? 'schedule' : l === 'budget' ? 'budget' : l === 'beats' ? (treatment ? 'treatment' : 'outline') : 'script';
}

/** Whether the scene panel (bottom timeline) belongs to the layout (D-081: Editor, Board, Beat Board). */
export function sidebarOnScreen(l: Layout): boolean {
  return toolState('sidebar', l).visible;
}

/**
 * The device setting that remembers the scene panel for the layout (D-088): one per workspace that has
 * the panel (the split remembers it with the Beat Board); null = no scene panel here.
 */
export function scenePanelSetting(l: Layout): 'scenePanelEditor' | 'scenePanelBoard' | 'scenePanelBeats' | null {
  if (!sidebarOnScreen(l)) return null;
  return l === 'editor' ? 'scenePanelEditor' : l === 'board' ? 'scenePanelBoard' : 'scenePanelBeats';
}

/**
 * Whose history ↶ ↷ use; null = nothing to undo here. The Nástěnka uses the editor's history:
 * deleting and moving scenes there goes through it (D-081).
 */
export function historyOwner(l: Layout): 'editor' | 'beatBoard' | 'schedule' | 'shots' | 'research' | 'translation' | null {
  if (l === 'beats') return 'beatBoard';
  if (l === 'translation') return 'translation';
  if (l === 'schedule') return 'schedule';
  if (l === 'shots') return 'shots';
  if (l === 'research') return 'research';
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
/** Where the status bar shows the script's counters (pages, scenes, runtime – D-088). */
const SCRIPT_COUNTS: readonly Layout[] = ['editor', 'board', 'beats+script', 'export'];

/** Every toolbar tool; index.html marks its elements with data-tool="<id>" (checked by a test). */
export const TOOLS = [
  { id: 'hub', bar: 'global', show: 'all' },
  { id: 'file', bar: 'global', show: 'all' },
  { id: 'workspaces', bar: 'global', show: 'all' },
  { id: 'history', bar: 'global', show: 'all', enable: ['editor', 'board', 'beats', 'beats+script', 'schedule', 'shots', 'research', 'translation'] },
  { id: 'sidebar', bar: 'status', show: ['editor', 'board', 'beats', 'beats+script'] },
  { id: 'elements', bar: 'context', show: SCRIPT },
  { id: 'zoom', bar: 'context', show: SCRIPT },
  { id: 'notes', bar: 'context', show: SCRIPT },
  { id: 'breakdown', bar: 'context', show: SCRIPT },
  { id: 'revisions', bar: 'context', show: SCRIPT },
  { id: 'sceneLock', bar: 'context', show: SCRIPT },
  { id: 'stats', bar: 'context', show: SCRIPT },
  { id: 'check', bar: 'context', show: SCRIPT },
  { id: 'spell', bar: 'context', show: SCRIPT },
  { id: 'colors', bar: 'context', show: SCRIPT },
  { id: 'cite', bar: 'context', show: SCRIPT },
  { id: 'alts', bar: 'context', show: SCRIPT },
  { id: 'stash', bar: 'context', show: SCRIPT },
  // Režim soustředění (#343, D-167): the Editor's only.
  { id: 'focus', bar: 'context', show: ['editor'] },
  // The views' own bars, drawn by their modules into slots of the context bar (D-088).
  { id: 'beatTools', bar: 'context', show: ['beats', 'beats+script'] },
  { id: 'bibleTools', bar: 'context', show: ['bible'] },
  { id: 'scheduleTools', bar: 'context', show: ['schedule'] },
  { id: 'budgetTools', bar: 'context', show: ['budget'] },
  { id: 'shotTools', bar: 'context', show: ['shots'] },
  { id: 'researchTools', bar: 'context', show: ['research'] },
  { id: 'translationTools', bar: 'context', show: ['translation'] },
  // The status bar: the script's counters, or the workspace's own summary (D-088).
  { id: 'stElement', bar: 'status', show: SCRIPT },
  { id: 'stScript', bar: 'status', show: SCRIPT_COUNTS },
  { id: 'stWords', bar: 'status', show: SCRIPT },
  // Writing sprints (#300): everywhere – a running sprint stays in sight (idle it is hidden by CSS where
  // no script is written: layout.css).
  { id: 'stSprint', bar: 'status', show: 'all' },
  { id: 'stWorkspace', bar: 'status', show: ['beats', 'bible', 'schedule', 'budget', 'shots', 'research', 'translation'] },
  { id: 'hint', bar: 'status', show: SCRIPT },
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
  /** The typed key (letters of shortcuts go by it, `shortcutLetter`); tests may leave it out. */
  readonly key?: string;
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
 * Alt+1–9, 0 → workspace, by the physical key (`e.code`: a Czech layout gives "+ěščřž" in `e.key`).
 * Never with AltGr (Ctrl+Alt on Windows), Ctrl, ⌘, Shift, the numpad (Alt codes on Windows),
 * a held key or IME composition.
 */
export function workspaceForKey(e: KeyLike, ctx: KeyContext = {}): WorkspaceId | null {
  const m = /^Digit([0-9])$/.exec(e.code);
  if (!m || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (e.repeat || e.isComposing) return null;
  if (e.getModifierState && e.getModifierState('AltGraph')) return null;
  if (ctx.inField || ctx.hubOpen || ctx.modalOpen) return null;
  return WORKSPACES[(Number(m[1]) || 10) - 1]?.id ?? null;
}

/**
 * Paper zoom step for Ctrl/⌘ + = / − ; null = not ours (the paper is not on screen, or another key):
 * the key is then left to the workspace or the WebView.
 */
export function zoomKeyStep(e: KeyLike, l: Layout): number | null {
  if (!scriptOnScreen(l) || !(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.code === 'Equal' || e.code === 'NumpadAdd') return 0.1;
  if (e.code === 'Minus' || e.code === 'NumpadSubtract') return -0.1;
  return null;
}

/**
 * Ctrl/⌘+Z, Ctrl/⌘+Shift+Z and Ctrl/⌘+Y that no view took (#195): the same as ↶ / ↷ in the toolbar
 * (historyOwner) – e.g. on the Nástěnka after clicking a plot line chip, the focus on the page. Null =
 * not ours: a field (its own text undo), the hub, a dialog or a menu, AltGr, IME, or nothing to undo in
 * this layout (the key then stays the WebView's). The script and the Beat Board handle their keys
 * themselves (the event never comes here). A held key repeats the step, as in the script.
 */
export function undoKey(e: KeyLike, ctx: KeyContext, l: Layout): 'undo' | 'redo' | null {
  if (!historyOwner(l)) return null;
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return null;
  if (e.getModifierState && e.getModifierState('AltGraph')) return null;
  if (ctx.inField || ctx.hubOpen || ctx.modalOpen) return null;
  const letter = shortcutLetter(e); // the key labelled Z, also on a Czech QWERTZ keyboard (D-134)
  if (letter === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (letter === 'y' && !e.shiftKey) return 'redo';
  return null;
}

/** The parts of the page a shortcut looks at (document in the app, fakes in Node). */
export interface PageLike {
  readonly body: { readonly classList: { contains(c: string): boolean } };
  querySelector(sel: string): unknown;
}
export interface TargetLike {
  closest(sel: string): unknown;
}

/** The KeyContext of a key press: a field, the hub, a modal dialog or a context menu block shortcuts. */
export function keyContext(page: PageLike, target: TargetLike | null): KeyContext {
  return {
    inField: !!target?.closest('input, textarea, select'),
    hubOpen: page.body.classList.contains('hub-open'),
    modalOpen: !!page.querySelector('dialog[open], .ctx-menu'),
  };
}

/**
 * A key of the workspace shown, pressed with the focus outside it (the page after Alt+N or a click on a
 * heading, a toolbar button), may act (#304): never in another field or editable text, in a side panel
 * (Konflikty …), under a dialog, a menu or the hub. A focused element in a hidden pane (the script left
 * focused by Alt+8) counts as the page.
 */
export function pageKeyFree(page: PageLike, target: (TargetLike & { isContentEditable?: boolean }) | null): boolean {
  const t = target && !target.closest('[hidden]') ? target : null;
  const c = keyContext(page, t);
  return !c.inField && !t?.isContentEditable && !t?.closest('[contenteditable="true"], aside') && !c.hubOpen && !c.modalOpen;
}

/** Something that may hold unsaved input (the Bible's item being edited). */
export interface LeaveGuard {
  isDirty(): boolean;
  /** Asks to save or discard; false = stay (saving was refused). */
  confirmLeave(): Promise<boolean>;
}

/** Leaving the Bible with an item being edited asks first (D-088); other moves never wait. */
export async function mayLeave(from: WorkspaceId, to: WorkspaceId, bible: LeaveGuard): Promise<boolean> {
  if (from !== 'bible' || to === 'bible' || !bible.isDirty()) return true;
  return bible.confirmLeave();
}

/**
 * Which edges of a horizontally scrolled bar hide tools (the context bar on a narrow window or a
 * tablet): a faded edge says the bar scrolls. 1 px of slack for fractional widths.
 */
export function scrollEdges(scrollLeft: number, clientWidth: number, scrollWidth: number): { start: boolean; end: boolean } {
  return { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
}

/** What Esc may close: the element with the focus, as far as the decision needs it (fakes in Node). */
export interface EscTarget {
  readonly tagName: string;
  readonly type?: string;
  readonly value?: string;
  closest(selector: string): { readonly id: string } | null;
}

const NOT_TEXT = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'];

/**
 * Esc in ScriptNotes or the Rozpis scény closes that panel (D-088) – unless the focus is in a text
 * field with something written in it: a half-written note or reply stays. Null = Esc is not ours.
 */
export function escPanel(t: EscTarget): 'notes-panel' | 'breakdown-panel' | null {
  const panel = t.closest('#notes-panel, #breakdown-panel');
  if (!panel) return null;
  const tag = t.tagName.toUpperCase();
  const text = tag === 'TEXTAREA' || (tag === 'INPUT' && !NOT_TEXT.includes(String(t.type ?? 'text').toLowerCase()));
  if (text && String(t.value ?? '').trim() !== '') return null;
  return panel.id === 'notes-panel' ? 'notes-panel' : panel.id === 'breakdown-panel' ? 'breakdown-panel' : null;
}

export interface SwitchDeps {
  readonly current: () => WorkspaceId;
  readonly bible: LeaveGuard;
  readonly show: (v: WorkspaceId) => void;
  readonly restoreCaret: () => void;
}

/**
 * A workspace chosen by the user (switcher, Alt+1–9, Ctrl+E): the Bible may ask first, back in the
 * Editor the caret returns. A second switch while the first one asks is ignored.
 */
export function workspaceSwitcher(deps: SwitchDeps): (v: WorkspaceId) => Promise<void> {
  let busy = false;
  return async (v) => {
    if (busy) return;
    busy = true;
    try {
      if (!(await mayLeave(deps.current(), v, deps.bible))) return;
      deps.show(v);
      if (v === 'editor') deps.restoreCaret();
    } finally {
      busy = false;
    }
  };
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
