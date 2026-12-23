/**
 * Device preferences (D-067): typed, validated, each under its own localStorage key in its own format
 * (no migration – older app versions read the same keys). Never part of a project, never synced.
 * A value that can't be stored still applies until the app closes (cache); `setSetting` says so.
 */

import { parseZoom } from './contentzoom';
import { parseRecent } from './commands';
import { parseHubStatus, type HubStatus } from './hubstatus';
import { DEFAULT_FIND_OPTIONS, parseFindOptions, writeFindOptions, type FindOptions } from './findreplace';
import { defaultPrefs, parsePrefs, writePrefs, type TableReadPrefs } from './tableread';
import { isHlColor, type HlColor } from './textmarks';

/** What happens to „Vybrat“ on the canvas when the canvas is left. */
export type SelectLeave = 'ask' | 'off' | 'keep';
/** The inspector's bottom sheet in a narrow window (D-068): its height when it opens. */
export type SheetStart = 'remember' | 'low' | 'mid';
/** Colour theme of the app UI (issue #81); the script page stays white in every theme. */
export type ThemePref = 'system' | 'light' | 'dark';
/** The layer under the acts of the Beat Board timeline (#162; the story value #258). */
export type LayerPref = 'none' | 'density' | 'character' | 'pace' | 'value';
/** The scene panel per workspace (D-088): remembered on the device only. */
export type PanelState = 'open' | 'closed';

interface Def<T> {
  key: string;
  def: T;
  parse(raw: string): T | undefined;
  write(v: T): string;
}
const oneOf =
  <T extends string>(...vals: T[]) =>
  (raw: string): T | undefined =>
    (vals as string[]).includes(raw) ? (raw as T) : undefined;

/** A workspace's content zoom (D-089): remembered on the device only. */
const zoom = (key: string) => ({ key, def: 1, parse: parseZoom, write: (v: number) => String(v) }) as Def<number>;
const panel = (key: string) => ({ key, def: 'open', parse: oneOf<PanelState>('open', 'closed'), write: (v: PanelState) => v }) as Def<PanelState>;

function parseTimelineZoom(raw: string): number | undefined {
  const n = Number(raw);
  return raw.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 1000 ? n : undefined;
}

const DEFS = {
  canvasSelectLeave: { key: 'aidraft.canvas.selectLeave', def: 'ask', parse: oneOf<SelectLeave>('ask', 'off', 'keep'), write: (v: SelectLeave) => v } as Def<SelectLeave>,
  inspectorSheet: { key: 'aidraft.board.sheet', def: 'remember', parse: oneOf<SheetStart>('remember', 'low', 'mid'), write: (v: SheetStart) => v } as Def<SheetStart>,
  /** The last height set with the handle (85 % never). */
  inspectorSheetLast: { key: 'aidraft.board.sheetLast', def: 'low', parse: oneOf<'low' | 'mid'>('low', 'mid'), write: (v: 'low' | 'mid') => v } as Def<'low' | 'mid'>,
  scenePanelEditor: panel('aidraft.scenePanel.editor'),
  scenePanelBoard: panel('aidraft.scenePanel.board'),
  scenePanelBeats: panel('aidraft.scenePanel.beats'),
  zoomBoard: zoom('aidraft.zoom.board'),
  zoomActs: zoom('aidraft.zoom.acts'),
  /**
   * The Beat Board timeline scale in px per unit of story time (D-089): 0 = the whole story fits,
   * -1 = never set on this device (the value a project carries applies until the first change).
   */
  timelineZoom: { key: 'aidraft.zoom.timeline', def: -1, parse: parseTimelineZoom, write: (v: number) => String(v) } as Def<number>,
  /** The layer under the acts of the Beat Board timeline (#162): a device preference. */
  timelineLayer: { key: 'aidraft.timeline.layer', def: 'none', parse: oneOf<LayerPref>('none', 'density', 'character', 'pace', 'value'), write: (v: LayerPref) => v } as Def<LayerPref>,
  /** Automatic versions of projects kept on this device (#176, D-121). */
  autoVersions: { key: 'aidraft.versions.auto', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  /** Versions of Drive projects kept on the owner's Google Drive too (#184, D-125). */
  driveVersions: { key: 'aidraft.versions.drive', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  // How the Záběry workspace shows a scene's shots (#271): a table or the storyboard.
  shotsMode: { key: 'aidraft.shots.mode', def: 'table', parse: oneOf<'table' | 'board'>('table', 'board'), write: (v: 'table' | 'board') => v } as Def<'table' | 'board'>,
  // „Zvýraznit postavy“ in the script (#278, D-147): a view preference of this device, never synchronised.
  charHighlight: { key: 'aidraft.script.charHighlight', def: 'off', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  // Smart typing in the script (#299): device preferences, on by default; only new typing.
  autoCapitalize: { key: 'aidraft.script.autoCapitalize', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  smartPunctuation: { key: 'aidraft.script.smartPunctuation', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  /** The find bar's options (#340, D-166); the query itself is never stored. */
  findOptions: { key: 'aidraft.script.findOptions', def: { ...DEFAULT_FIND_OPTIONS }, parse: parseFindOptions, write: writeFindOptions } as Def<FindOptions>,
  // The one-time message that the pages now break as the industry standard (#298): told once on this device.
  paginationNotice: { key: 'aidraft.notice.pagination', def: 'new', parse: oneOf<'new' | 'seen'>('new', 'seen'), write: (v: 'new' | 'seen') => v } as Def<'new' | 'seen'>,
  // The live word count in the status bar (#300): a view preference of this device, shown by default.
  /** Režim soustředění (#343, D-167) also puts the window on the full screen. */
  focusFullscreen: { key: 'aidraft.focus.fullscreen', def: 'off', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  statusWords: { key: 'aidraft.status.words', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  // The command palette's recently used commands (#302): ids, newest first – this device only.
  recentCommands: { key: 'aidraft.commands.recent', def: [], parse: parseRecent, write: (v: string[]) => JSON.stringify(v) } as Def<string[]>,
  // The script's status of projects as this device last saw them (#348, D-174): shown and filtered in the Hub.
  hubStatus: { key: 'aidraft.hub.status', def: {}, parse: parseHubStatus, write: (v: Record<string, HubStatus>) => JSON.stringify(v) } as Def<Record<string, HubStatus>>,
  // „Čtená zkouška“ (#336, D-163): rate, what is read and the voices chosen by hand per project – this device only.
  tableRead: { key: 'aidraft.tableread', def: defaultPrefs(), parse: parsePrefs, write: writePrefs } as Def<TableReadPrefs>,
  // The formatting bar (#353, D-175): at the bottom, a bubble over the selection, or hidden; the last highlight colour.
  formatBar: { key: 'aidraft.format.bar', def: 'bottom', parse: oneOf<'bottom' | 'bubble' | 'off'>('bottom', 'bubble', 'off'), write: (v: 'bottom' | 'bubble' | 'off') => v } as Def<'bottom' | 'bubble' | 'off'>,
  formatColor: { key: 'aidraft.format.color', def: 'yellow', parse: (r: string) => (isHlColor(r) ? r : undefined), write: (v: HlColor) => v } as Def<HlColor>,
  // Updates and „Co je nového“ (#362, D-184): device preferences; the last check and the last version seen.
  updatesAuto: { key: 'aidraft.updates.auto', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  updatesLastCheck: { key: 'aidraft.updates.lastCheck', def: 0, parse: (r: string) => (/^\d{1,15}$/.test(r) ? Number(r) : undefined), write: (v: number) => String(v) } as Def<number>,
  whatsNew: { key: 'aidraft.whatsNew.show', def: 'on', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  whatsNewSeen: { key: 'aidraft.whatsNew.seen', def: '', parse: (r: string) => r.trim(), write: (v: string) => v.trim() } as Def<string>,
  // Reading the Zotero program on this computer (#285, D-193): off until the user turns it on (desktop only).
  zoteroLocal: { key: 'aidraft.zotero.local', def: 'off', parse: oneOf<'on' | 'off'>('on', 'off'), write: (v: 'on' | 'off') => v } as Def<'on' | 'off'>,
  theme: { key: 'aidraft.theme', def: 'system', parse: oneOf<ThemePref>('system', 'light', 'dark'), write: (v: ThemePref) => v } as Def<ThemePref>,
  // The same key and format as before (a raw trimmed string): identity.ts reads and writes through here.
  author: { key: 'aidraft.author', def: '', parse: (r: string) => r, write: (v: string) => v.trim() } as Def<string>,
};
export type SettingKey = keyof typeof DEFS;
export type SettingValue<K extends SettingKey> = (typeof DEFS)[K] extends Def<infer T> ? T : never;

const cache = new Map<SettingKey, unknown>();
const subs = new Map<SettingKey, Set<(v: unknown) => void>>();
let listening = false;

function listen() {
  if (listening || typeof window === 'undefined' || !window.addEventListener) return;
  listening = true;
  window.addEventListener('storage', (e) => storageChanged(e.key));
}

function read<K extends SettingKey>(k: K): SettingValue<K> {
  const d = DEFS[k] as Def<SettingValue<K>>;
  try {
    const raw = localStorage.getItem(d.key);
    if (raw === null) return d.def;
    const v = d.parse(raw);
    return v === undefined ? d.def : v;
  } catch {
    return d.def;
  }
}

export function getSetting<K extends SettingKey>(k: K): SettingValue<K> {
  listen();
  if (!cache.has(k)) cache.set(k, read(k));
  return cache.get(k) as SettingValue<K>;
}

/** Applies at once; false = not stored on the device (applies until the app closes). */
export function setSetting<K extends SettingKey>(k: K, v: SettingValue<K>): boolean {
  const d = DEFS[k] as Def<SettingValue<K>>;
  const text = d.write(v);
  const value = d.parse(text) ?? d.def;
  const before = getSetting(k);
  cache.set(k, value);
  let stored = true;
  try {
    localStorage.setItem(d.key, text);
  } catch {
    stored = false;
  }
  if (before !== value) for (const fn of subs.get(k) ?? []) fn(value);
  return stored;
}

/** Called on every change of a setting (here or in another tab); returns the unsubscribe. */
export function onSetting<K extends SettingKey>(k: K, fn: (v: SettingValue<K>) => void): () => void {
  listen();
  const set = subs.get(k) ?? new Set();
  set.add(fn as (v: unknown) => void);
  subs.set(k, set);
  return () => set.delete(fn as (v: unknown) => void);
}

/** Another tab / window changed the storage (`storage` event; null = cleared). Exported for tests. */
export function storageChanged(key: string | null): void {
  for (const k of Object.keys(DEFS) as SettingKey[]) {
    if (key !== null && DEFS[k].key !== key) continue;
    const before = cache.has(k) ? cache.get(k) : undefined;
    cache.delete(k);
    const now = getSetting(k);
    if (before !== now) for (const fn of subs.get(k) ?? []) fn(now);
  }
}
