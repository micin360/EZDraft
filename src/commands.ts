/**
 * The command registry (#302): every command of the app with its name, shortcut and where it is available
 * (the workspace, the script on screen, a writable project). The command palette (Ctrl/⌘+K, palette.ts)
 * searches it; the help lists its shortcuts. No DOM here – the registry is testable in Node.
 *
 * Adding a command is one line, from any module:
 *
 *   registerCommand({ id: 'sprint.start', label: 'Spustit psací sprint', group: 'Psaní', keys: 'Ctrl+Shift+J', when: { script: true }, run: () => sprint.start() });
 *
 * `keys` is only the shown shortcut (the key itself stays handled where it is today); write it as in the
 * tooltips („Ctrl+Shift+K“, „Alt+1“, „F2“) – on a Mac the palette shows ⌘ for Ctrl. Menus whose items
 * change with the state (Soubor ▾, sharing) are added as a source (`registerCommandSource`, `menuCommands`):
 * their items come into the palette by themselves, with their hints and disabled states.
 */
import type { WorkspaceId } from './workspaces';

/** Where a command makes sense; every given condition must hold. */
export interface CommandWhen {
  /** Only in these workspaces (state.view). */
  readonly views?: readonly WorkspaceId[];
  /** Only where the script is on screen (the Editor, the Beat Board with the script). */
  readonly script?: boolean;
  /** Only in a project that can be edited (not read-only – a viewer, a newer app's project, another window's lock). */
  readonly write?: boolean;
}

export interface Command {
  /** Stable id (remembered among the recently used commands on the device). */
  readonly id: string;
  /** What the palette shows, in Czech. */
  readonly label: string;
  /** A short group shown next to the name (Soubor, Pracoviště, Scénář …). */
  readonly group?: string;
  /** The shortcut as shown („Ctrl+Shift+K“); none = only from the palette, menus or buttons. */
  readonly keys?: string;
  /** More words the search finds the command by (synonyms, English names). */
  readonly keywords?: string;
  readonly when?: CommandWhen;
  /** A further condition known only to its module (e.g. a guest can't save); false = not offered. */
  readonly enabled?: () => boolean;
  run(): unknown;
}

/** The state the availability is decided in (main.ts gives it when the palette opens). */
export interface CommandContext {
  readonly view: WorkspaceId;
  readonly scriptOnScreen: boolean;
  readonly readOnly: boolean;
}

const registry = new Map<string, Command>();
const sources: (() => readonly Command[])[] = [];

/** Registers a command; the same id again replaces it (a module set up twice never doubles it). */
export function registerCommand(c: Command): void {
  registry.set(c.id, c);
}

export function registerCommands(cs: readonly Command[]): void {
  for (const c of cs) registerCommand(c);
}

/** A function giving commands whose list changes (a menu built each time); asked whenever the palette opens. */
export function registerCommandSource(source: () => readonly Command[]): void {
  sources.push(source);
}

/** Whether a command is offered in the context. */
export function isAvailable(c: Command, ctx: CommandContext): boolean {
  const w = c.when;
  if (w?.views && !w.views.includes(ctx.view)) return false;
  if (w?.script && !ctx.scriptOnScreen) return false;
  if (w?.write && ctx.readOnly) return false;
  try {
    return c.enabled ? c.enabled() !== false : true;
  } catch {
    return false; // a broken condition never breaks the palette
  }
}

/** Squashed for comparing names: lower case, no diacritics, no trailing „…“ or punctuation, single spaces. */
export function labelKey(label: string): string {
  return label
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[….:]+\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Every command: the registered ones, then those of the sources. A source's command with the id or the
 * name (any group) of one already listed is left out – a menu item that is also registered shows once.
 */
export function allCommands(): Command[] {
  const out = [...registry.values()];
  const ids = new Set(out.map((c) => c.id));
  const names = new Set(out.map((c) => labelKey(c.label)));
  for (const src of sources) {
    let list: readonly Command[] = [];
    try {
      list = src();
    } catch {
      continue; // a source that fails (its view not built yet) just adds nothing
    }
    for (const c of list) {
      if (ids.has(c.id) || names.has(labelKey(c.label))) continue;
      ids.add(c.id);
      names.add(labelKey(c.label));
      out.push(c);
    }
  }
  return out;
}

/** The commands offered in the context. */
export function availableCommands(ctx: CommandContext): Command[] {
  return allCommands().filter((c) => isAvailable(c, ctx));
}

/** A registered command (not the sources' – cheap: nothing is built). */
export function registeredCommand(id: string): Command | undefined {
  return registry.get(id);
}

export function getCommand(id: string): Command | undefined {
  return registry.get(id) ?? allCommands().find((c) => c.id === id);
}

/** A menu item as menus have it (contextmenu.ts MenuItem; structurally, so no DOM is imported). */
export interface MenuLike {
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly separator?: boolean;
  readonly submenu?: readonly MenuLike[];
  action?(): void;
}

/**
 * Commands from a menu (Soubor ▾ …): every item with an action, submenus flattened; the group is the path
 * („Soubor › Exportovat“). Disabled items and separators are left out; the hint becomes the shortcut.
 */
export function menuCommands(items: readonly MenuLike[], path: string, idPrefix = 'menu'): Command[] {
  const out: Command[] = [];
  const walk = (list: readonly MenuLike[], group: string, idPath: string) => {
    for (const it of list) {
      if (it.separator || it.disabled || !it.label) continue;
      if (it.submenu) {
        walk(it.submenu, `${group} › ${it.label.replace(/\s*[▾▸]\s*$/u, '')}`, `${idPath}/${labelKey(it.label)}`);
        continue;
      }
      const action = it.action;
      if (!action) continue;
      out.push({ id: `${idPath}/${labelKey(it.label)}`, label: it.label, group, keys: it.hint, run: () => action.call(it) });
    }
  };
  walk(items, path, `${idPrefix}:${labelKey(path)}`);
  return out;
}

/** The shortcut as shown on this platform: ⌘ for Ctrl and ⌥ for Alt on a Mac (iPad with a keyboard too). */
export function displayKeys(keys: string, mac: boolean): string {
  if (!mac) return keys;
  return keys.replace(/\bCtrl\/⌘|\bCtrl\b/g, '⌘').replace(/\bAlt\b/g, '⌥');
}

/** A tooltip carrying the shortcut: „Uložit (Ctrl+S)“; a text that already names the key stays as it is. */
export function withKeys(text: string, keys: string | undefined): string {
  if (!keys || text.includes(keys)) return text;
  return `${text} (${keys})`;
}

/** Recently used commands (ids, newest first) – a device preference; at most this many are kept. */
export const RECENT_MAX = 8;

/** The list after using `id`: it goes first, once, the oldest beyond RECENT_MAX dropped. */
export function pushRecent(list: readonly string[], id: string): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, RECENT_MAX);
}

/** The stored recent list (JSON of ids); anything else = none. */
export function parseRecent(raw: string): string[] | undefined {
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return undefined;
    return v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300).slice(0, RECENT_MAX);
  } catch {
    return undefined;
  }
}
