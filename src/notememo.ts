/**
 * What the Rešerše workspace remembers on this device for each project (#352, D-176) – never in the
 * project, never synced: the history of visited notes (Alt+← / Alt+→ after a restart) and which version of
 * the project's README was last shown here (so it opens by itself only when it is new or changed).
 */
const KEY = 'aidraft.noteMemo';
/** At most this many projects (the least recently used dropped). */
export const NOTE_MEMO_MAX = 50;

export interface NoteMemo {
  /** VisitHistory.save() */
  visits?: unknown;
  /** `updated` of the README last shown or written here. */
  readme?: string;
}
type Store = Record<string, NoteMemo & { at: number }>;

function read(): Store {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    // Only well-formed entries (a damaged one never blocks writing the others).
    return Object.fromEntries(Object.entries(v).filter(([, m]) => m && typeof m === 'object' && !Array.isArray(m))) as Store;
  } catch {
    return {};
  }
}

export function noteMemo(project: string): NoteMemo {
  const m = read()[project];
  return m && typeof m === 'object' ? m : {};
}

/** Merges `patch` into the project's memory (failing storage: only the memory is lost). */
export function setNoteMemo(project: string, patch: NoteMemo, now = Date.now()): void {
  try {
    const all = read();
    all[project] = { ...(all[project] ?? {}), ...patch, at: now };
    const keys = Object.keys(all).sort((a, b) => (Number(all[b].at) || 0) - (Number(all[a].at) || 0));
    for (const k of keys.slice(NOTE_MEMO_MAX)) delete all[k];
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* private mode / full storage */
  }
}

/** Whether the README should open by itself: it has content and this device has not shown this version. */
export function readmeDue(note: { title: string; text: string; updated: string } | undefined, seen: string | undefined): boolean {
  return !!note && !!(note.title.trim() || note.text.trim()) && note.updated !== seen;
}
