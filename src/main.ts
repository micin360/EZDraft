import './styles.css';
import { Block, ElementType, ELEMENT_LABELS, ELEMENT_ORDER, newProject, normalizeProject, PageSize, Project, TitleMeta, uid } from './types';
import { applySharedBoard, sceneInsertIndex } from './story';
import { addConflicts, applySharedConflicts, bulkResolve, deleteConflicts, markerRange, removeLeftoverMarker, resolveConflict, sharedCopyConflict, withoutMarkers } from './conflicts';
import { ConflictMarks } from './conflictmarks';
import { ConflictPanel } from './conflictview';
import type { MergeConflict } from './types';
import { ScriptEditor } from './editor';
import { formatRuntime, paginate, Pagination } from './paginate';
import { characterStats, countWords, deleteScene, getScenes, moveScene, SceneInfo } from './scenes';
import { Sidebar } from './sidebar';
import { Board } from './board';
import { parseFountain, toFountain } from './fountain';
import { authorTag } from './identity';
import { openSettings } from './settingsview';
import { putDoc } from './local/db';
import { ask, downloadText, FileKind, isTauri, notify, openScript, pickSavePath, setWindowTitle, writeText } from './fileio';
import { printProject } from './print';
import { sampleBlocks } from './sample';
import { BeatBoard } from './beatboard';
import { Stripboard } from './stripboard';
import { openScheduleExport } from './schedulereport';
import { BudgetView } from './budgetview';
import { ScriptNotes } from './scriptnotes';
import { showContextMenu } from './contextmenu';
import { teamReport } from './report';
import { saveTextFile } from './fileio';
import { applyEdit, Revisions } from './revisions';
import { lockScenes } from './scenes';
import { DEFAULT_PRINT, PrintOptions } from './print';
import { revisionColor } from './types';
import { CloudController } from './cloud/controller';
import { ProjectsHub } from './hub';
import { addRecent, recentFiles, removeRecent, TemplateId, templateProject } from './templates';
import { OpenedFile } from './fileio';
import { FileDamaged, Location, LOCKED_MSG, opensAsProjectFile, ProjectStore, projectNameFromFile, sanitizeName, recordWrote, StaleOpen, StoreSnapshot, storeDeviceOnly } from './store';
import { MenuItem } from './contextmenu';
import { DriveFile, rootFolderId, trashDriveProject } from './cloud/drive';
import { merge3, sameContent } from './local/merge';
import { BibleView } from './bibleview';
import { SceneBreakdown } from './breakdown';
import { syncQueue } from './local/syncqueue';
import { lockApiFrom, lockBusFrom, ProjectLocks } from './local/projectlock';
import { BackupData, describe as describeBackup, KV, SessionKV, Taken, WindowBackups } from './local/backup';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
};

const ZOOM_KEY = 'aidraft.zoom';
const SPLIT_KEY = 'aidraft.split';

type View = 'editor' | 'board' | 'beats' | 'bible' | 'schedule' | 'budget';

const state = {
  project: newProject(),
  /** Unsaved changes in a project that has no location yet (browser). */
  dirty: false,
  view: 'editor' as View,
  scenes: [] as SceneInfo[],
  pagination: null as Pagination | null,
  caretIndex: 0,
  /** Beat Board shown next to the script. */
  split: false,
  /** The last editor change came from local typing (attributed to the current revision). */
  localEdit: false,
  /** The next refresh moves revision marks without attributing the change (a conflict marker removed). */
  noRevision: false,
};

// ------------------------------------------------------------------ components

const editor = new ScriptEditor($('#script'), {
  change: () => {
    state.localEdit = true;
    cloud.localEdit();
    setDirty(true);
    scheduleRefresh();
  },
  caret: (type, index) => {
    state.caretIndex = index;
    updateTypeIndicator(type);
    sidebar.setActive(sceneAt(index));
    cloud.caret();
    breakdown.refresh();
  },
});

const sidebar = new Sidebar($('#sidebar'), {
  select: (id) => {
    showView('editor');
    editor.focusBlock(id);
    if (window.innerWidth < 900) document.body.classList.add('sidebar-hidden');
  },
  move: (from, to) => moveScenes(from, to),
  remove: (index) => void removeScene(index),
});

const board = new Board($('#board-view'), {
  remove: (index) => void removeScene(index),
  open: (id) => {
    showView('editor');
    editor.focusBlock(id);
  },
  move: (from, to) => moveScenes(from, to),
  synopsis: (id, text) => {
    if (refused()) return;
    editor.setMeta(id, { synopsis: text });
    setDirty(true);
    scheduleRefresh();
  },
  color: (id, color) => {
    if (refused()) return;
    editor.setMeta(id, { color });
    setDirty(true);
    refresh();
    board.render(state.scenes, state.project.plotLines);
  },
  renamePlotLine: (id, name) => {
    if (refused()) return;
    const pl = state.project.plotLines.find((p) => p.id === id);
    if (pl) pl.name = name;
    setDirty(true);
    scheduleRefresh();
  },
});

const beatBoard = new BeatBoard($('#beat-view'), {
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  openScene: (id) => {
    if (!state.split) showView('editor');
    editor.focusBlock(id);
  },
  exportTeam: () => void cmdExportTeam(),
  toggleSplit: () => setSplit(!state.split),
  // "Vytvořit scénu" from a beat: a new scene heading (synopsis = the beat) at the matching place in the script.
  createScene: (beat) => {
    const blocks = editor.getBlocks();
    const at = sceneInsertIndex(state.project.beatBoard, beat, state.scenes, blocks.length);
    const id = uid();
    const synopsis = [beat.title, beat.text].filter(Boolean).join(' – ');
    const heading: Block = { id, type: 'scene', text: '', ...(synopsis ? { synopsis } : {}) };
    editor.replaceBlocks([...blocks.slice(0, at), heading, { id: uid(), type: 'action', text: '' }, ...blocks.slice(at)]);
    refresh();
    return id;
  },
});

const scriptNotes = new ScriptNotes({
  editor,
  paperWrap: $('#paper-wrap'),
  panel: $('#notes-panel'),
  project: () => state.project,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  showPanel: (open) => {
    $('#notes-panel').hidden = !open;
    $('#btn-notes').setAttribute('aria-pressed', String(open));
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && state.view !== 'editor' && !(state.view === 'beats' && state.split)) showView('editor');
  },
  count: (n) => {
    const badge = $('#notes-count');
    badge.textContent = String(n);
    badge.hidden = n === 0;
  },
});

const revisions = new Revisions({
  editor,
  paperWrap: $('#paper-wrap'),
  project: () => state.project,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    updateRevisionButton();
  },
});

const isReadOnly = () => document.body.classList.contains('read-only');
/** A change asked for while the project is read-only: refused (the bar shown when another window edits it). */
function refused(): boolean {
  if (!isReadOnly()) return false;
  if (store.readOnly) flashLockBanner();
  return true;
}

const bibleView = new BibleView($('#bible-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    breakdown.refresh(true);
  },
  openScene: (id) => {
    showView('editor');
    editor.focusBlock(id);
  },
  readOnly: isReadOnly,
});

const stripboard = new Stripboard($('#schedule-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  openScene: (id) => {
    showView('editor');
    editor.focusBlock(id);
  },
  readOnly: isReadOnly,
  exportPdf: (dayId) => {
    refresh();
    openScheduleExport(
      () => {
        // Without conflict markers (D-063) – the scenes' descriptions too.
        const out = withoutMarkers(currentProject());
        return { project: out, scenes: getScenes(out.blocks, out.sceneLock) };
      },
      (m) => void notify(m),
      dayId,
    );
  },
});

const budgetView = new BudgetView($('#budget-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  readOnly: isReadOnly,
  openInBible: (id) => {
    showView('bible');
    void bibleView.focus(id);
  },
  openSchedule: () => showView('schedule'),
});

const breakdown = new SceneBreakdown($('#breakdown-panel'), {
  project: () => state.project,
  scenes: () => state.scenes,
  currentScene: () => sceneAt(state.caretIndex),
  change: () => {
    setDirty(true);
    scheduleAutosave();
    bibleView.refresh();
  },
  openInBible: (id) => {
    showView('bible');
    void bibleView.focus(id);
  },
  showPanel: (open) => {
    $('#breakdown-panel').hidden = !open;
    $('#btn-breakdown').setAttribute('aria-pressed', String(open));
    if (open && scriptNotes.isOpen) scriptNotes.open(false);
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && state.view !== 'editor' && !(state.view === 'beats' && state.split)) showView('editor');
  },
  readOnly: isReadOnly,
});

// ------------------------------------------------------------------ merge conflicts (D-064, K3)

const conflictMarks = new ConflictMarks(editor);
const conflictPanel: ConflictPanel = new ConflictPanel({
  panel: $('#conflicts-panel'),
  project: () => currentProject(),
  goTo: (c) => goToConflict(c),
  resolve: (id, how) => resolveFromPanel(id, how),
  removeMarker: (id) => resolveFromPanel(id, 'marker'),
  bulk: (ids, action) => bulkFromPanel(ids, action),
  confirm: (message, ok) => ask(message, { ok, cancel: 'Zrušit' }),
  showPanel: (open) => {
    $('#conflicts-panel').hidden = !open;
    if (open && scriptNotes.isOpen) scriptNotes.open(false);
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open) hideNotice();
    if (!open) {
      conflictMarks.active = null;
      conflictMarks.paint(currentProject());
    }
  },
  count: (n) => {
    const b = $('#conflict-status');
    b.hidden = n === 0;
    b.textContent = `⟦⟧ Konflikty: ${n}`;
    b.setAttribute('aria-label', `Konflikty sloučení: ${n} ${n === 1 ? 'otevřený' : n <= 4 ? 'otevřené' : 'otevřených'}. Otevřít seznam`);
  },
  readOnly: isReadOnly,
});
$('#conflict-status').addEventListener('click', () => conflictPanel.open(true, 'open'));
$('#notice-show').addEventListener('click', () => conflictPanel.open(true, 'open'));
$('#notice-close').addEventListener('click', () => hideNotice());

/** The message after a merge as a bar (D-064): with conflicts it stays until closed, else 8 s. */
let noticeTimer = 0;
function showNotice(text: string, conflicts: number) {
  clearTimeout(noticeTimer);
  $('#notice-show').hidden = conflicts === 0;
  $('#notice').hidden = false;
  // Set after showing it, so screen readers announce it.
  requestAnimationFrame(() => ($('#notice-text').textContent = text));
  if (!conflicts) noticeTimer = window.setTimeout(hideNotice, 8000);
}
function hideNotice() {
  clearTimeout(noticeTimer);
  $('#notice').hidden = true;
}

/** Shows where a record is: the view, the element, the marker highlighted. */
function goToConflict(c: MergeConflict) {
  const pl = c.place;
  if (!pl) return;
  if (pl.col === 'blocks') {
    showView('editor');
    const b = editor.getBlocks().find((x) => x.id === pl.item);
    if (!b) return;
    const m = pl.field === 'text' ? markerRange(currentProject(), c) : null;
    if (m) {
      editor.selectRange(b.id, m.start, m.end);
      conflictMarks.active = { blockId: b.id, start: m.start, end: m.end };
      conflictMarks.paint(currentProject());
    } else editor.focusBlock(b.id);
  } else if (pl.col === 'notes') {
    showView('editor');
    const n = state.project.notes.find((x) => x.id === pl.item);
    if (n) editor.focusBlock(n.blockId);
  } else if (pl.col === 'bible' || pl.col === 'blinks') {
    showView('bible');
    if (pl.col === 'bible') void bibleView.focus(pl.item);
  } else if (pl.col === 'beats' || pl.col === 'acts' || pl.col === 'lanes' || pl.col === 'btype') showView('beats');
  else if (pl.col === 'budget') showView('budget');
  else if (pl.col === 'sdays' || pl.col === 'strips') showView('schedule');
  else if (pl.col === 'f' && pl.item === 'meta') openTitleDialog();
  else showView('editor');
}

/**
 * A change from the conflict panel applied to a copy of the project, then shown: the script as one
 * undoable step, the other parts (Bible, Beat Board, budget, title page …) directly. `revision`: whether
 * a change of the script text counts as a revision (only „Použít druhou“, D-065).
 */
function applyFromPanel(change: (p: Project) => string | null, revision: boolean, focus?: string): string | null {
  if (isReadOnly()) return store.readOnly ? LOCKED_MSG : 'Projekt je jen pro čtení.';
  // Typing not yet tracked is attributed as typing, before the action.
  refresh();
  const before = currentProject();
  const p = JSON.parse(JSON.stringify(before)) as Project;
  const why = change(p);
  if (why) return why;
  conflictMarks.active = null;
  // The list first (a change of the script below saves it along).
  state.project.mergeConflicts = p.mergeConflicts;
  const rest = (x: Project) => JSON.stringify({ ...x, blocks: null, mergeConflicts: null, rev: null });
  if (rest(p) !== rest(before)) {
    const pr = state.project;
    pr.meta = p.meta;
    pr.plotLines = p.plotLines;
    pr.noteTags = p.noteTags;
    pr.notes = p.notes;
    pr.sceneLock = p.sceneLock;
    pr.pageSize = p.pageSize;
    pr.revisions = p.revisions;
    document.body.dataset.pageSize = pr.pageSize;
    beatBoard.beforeExternal();
    applySharedBoard(pr.beatBoard, p.beatBoard);
    pr.bible = p.bible;
    pr.schedule = p.schedule;
    pr.budget = p.budget;
    beatBoard.refreshExternal();
    updateRevisionButton();
    updateLockButton();
  }
  const now = editor.getBlocks();
  if (JSON.stringify(p.blocks) !== JSON.stringify(now)) {
    // Synopsis / colour emptied by the action: the editor keeps them as meta, set explicitly.
    for (const b of p.blocks) {
      const old = now.find((x) => x.id === b.id);
      if (old && ((old.synopsis ?? '') !== (b.synopsis ?? '') || (old.color ?? '') !== (b.color ?? ''))) editor.setMeta(b.id, { synopsis: b.synopsis ?? '', color: b.color ?? '' });
    }
    editor.replaceBlocks(p.blocks, focus);
    state.noRevision = !revision;
    try {
      refresh();
    } finally {
      state.noRevision = false;
    }
  } else {
    setDirty(true);
    refresh();
  }
  return null;
}

/** „Ponechat moji“ / „Použít druhou“ / „Označit jako vyřešené“ / „Odstranit značku“ of one record. */
function resolveFromPanel(id: string, how: 'kept' | 'other' | 'done' | 'marker'): string | null {
  const c = currentProject().mergeConflicts?.find((x) => x.id === id);
  return applyFromPanel(
    (p) => {
      if (how === 'marker') return removeLeftoverMarker(p, id) ? null : 'Značku se nepodařilo najít.';
      const res = resolveConflict(p, id, how, { now: new Date().toISOString(), by: authorTag() });
      return res.ok ? null : res.why ?? 'Nepodařilo se.';
    },
    how === 'other',
    c?.place?.col === 'blocks' ? c.place.item : undefined,
  );
}

/** A bulk action of the panel (D-065): one undoable step for the script; how many were done. */
function bulkFromPanel(ids: string[], action: 'keep' | 'stale' | 'delete'): { done: number; failed: number; why?: string } {
  let done = 0;
  let failed = 0;
  const why = applyFromPanel((p) => {
    if (action === 'delete') {
      done = deleteConflicts(p, ids).length;
      failed = ids.length - done;
    } else {
      const r = bulkResolve(p, ids, action, { now: new Date().toISOString(), by: authorTag() });
      done = r.done.length;
      failed = r.failed.length;
    }
    return done ? null : 'Nic se nezměnilo.';
  }, false);
  return why ? { done: 0, failed: ids.length, why } : { done, failed };
}

/** Where the project lives + autosave. */
const store: ProjectStore = new ProjectStore({
  project: () => currentProject(),
  changed: () => {
    updateTitle();
    // Saved (or failed): the backup tells whether it holds changes not yet in the file (D-073).
    if (store.pending !== backupPending) scheduleAutosave();
  },
  setRev: (rev) => {
    state.project.rev = rev;
  },
  applyMerged: (snapshot, merged) => {
    // Include whatever was typed while the merge was running.
    const cur = currentProject();
    const res = sameContent(cur, snapshot) ? null : merge3(snapshot, cur, merged, { by: authorTag() });
    const result = res ? res.project : merged;
    applyRemoteProject(result);
    state.project.rev = result.rev;
    // The store keeps what this merge holds on the device only and counts its conflicts.
    return res?.report;
  },
  saveConflictCopy: async (p, why) => !!(await saveConflictCopyFile(p, why ?? 'Druhá verze projektu měla při slučování víc konfliktů, než seznam pojme.')),
  mergeNotice: (text, conflicts) => showNotice(text, conflicts),
  // The owner's file now holds this content: the shared project may count it as synchronised (F6b).
  fileWritten: (loc, content) => cloud.noteFile(loc, content),
  // The project file is damaged (#27): replaced only when the user agrees, after a copy is kept.
  fileDamaged: (d, offer) => void askReplaceDamaged(d, offer),
  lockChanged: () => applyReadOnly(),
  // Editing went to another window: its live copy is that window's – this session ends before it starts
  // (never two owner sessions, D-071).
  afterHandOver: (): Promise<void> => cloud.leave(),
  prepareHandOver: () => {
    if (bibleView.isDirty()) return 'V druhém okně je rozepsaná položka Bible – uložte ji tam nebo ji zavřete.';
    refresh(); // what was typed into the project before it is saved
    return null;
  },
  // Renamed in another window (#52): the backup records the new location; the user is told.
  locationMoved: (name) => {
    scheduleAutosave();
    showNotice(`Projekt byl v jiném okně přejmenován na „${name}“.`, 0);
  },
}, undefined, { locks: new ProjectLocks(lockApiFrom(window), lockBusFrom()) });

// ------------------------------------------------------------------ project edited in another window (D-071)

/** Read-only because of the live session (viewer / safe mode) – the lock is the store's. */
let cloudReadOnly = false;
/** Editing is being taken over here (the project is loaded again before anything can be typed). */
let takingOver = false;

/** Read-only state the panels were drawn with (they read it when drawing). */
let drawnReadOnly = false;
function applyReadOnly() {
  const lock = store.readOnly || takingOver;
  const ro = cloudReadOnly || lock;
  editor.setReadOnly(ro);
  beatBoard.setReadOnly(ro);
  document.body.classList.toggle('read-only', ro);
  document.body.classList.toggle('lock-read-only', lock);
  // Bible, budget, breakdown and schedule drawn again: their fields follow (never typed into unsaved).
  if (ro !== drawnReadOnly) {
    drawnReadOnly = ro;
    bibleView.refresh();
    budgetView.refresh();
    breakdown.refresh(true);
    stripboard.refresh();
  }
  renderLockBanner();
  updateTitle();
}

function renderLockBanner() {
  const s = store.lockState;
  const bar = $('#lock-banner');
  const btn = $<HTMLButtonElement>('#lock-take');
  if (!takingOver && (s === 'none' || s === 'own')) {
    bar.hidden = true;
    return;
  }
  const text = takingOver
    ? 'Přebírám úpravy… Ukládá se poslední stav z druhého okna.'
    : s === 'taking'
      ? 'Převzetí úprav se nedokončilo – projekt se znovu nenačetl.'
      : s === 'handing'
        ? 'Úpravy přebírá jiné okno – ukládám poslední změny…'
        : s === 'free'
          ? 'Druhé okno se zavřelo. Můžete pokračovat v úpravách.'
          : store.lockNote === 'handed'
            ? 'Úpravy převzalo jiné okno. Vaše poslední změny jsou uložené.'
            : 'Tento projekt je otevřený i v jiném okně, kde se upravuje. Tady ho můžete jen číst; text nemusí být aktuální.';
  btn.textContent = s === 'free' ? 'Pokračovat v úpravách' : s === 'taking' ? 'Zkusit znovu' : store.lockNote === 'handed' ? 'Převzít zpět' : 'Převzít úpravy';
  btn.title = 'Úpravy se přesunou sem, v druhém okně bude projekt jen ke čtení.';
  btn.hidden = s === 'handing' && !takingOver;
  btn.disabled = takingOver;
  const wasHidden = bar.hidden;
  bar.hidden = false;
  lockText = text;
  const el = $('#lock-text');
  // Set after showing it, so screen readers announce it – the text current then (never an older one).
  if (wasHidden) requestAnimationFrame(() => (el.textContent = lockText));
  else if (el.textContent !== text) el.textContent = text;
}
let lockText = '';

let flashTimer = 0;
function flashLockBanner() {
  const bar = $('#lock-banner');
  if (bar.hidden) return;
  bar.classList.add('flash');
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => bar.classList.remove('flash'), 1200);
}

/** „Převzít úpravy“ / „Pokračovat v úpravách“: the other window saves, then the project is loaded here again. */
async function cmdTakeOver() {
  if (takingOver || store.loc.kind !== 'drive') return;
  const fileId = store.loc.fileId;
  const name = store.name;
  takingOver = true;
  applyReadOnly();
  try {
    const r = await store.takeOver();
    if (!r.ok) {
      void notify(`Úpravy se nepodařilo převzít.\n${r.why}`);
      return;
    }
    // What the other window saved is loaded (never this window's older content). Until it is, the
    // project stays read-only ('taking'); not loaded = the lock given up again.
    const o = beginOpen();
    try {
      const content = await store.openDrive(fileId, name, o.still);
      if (!o.still()) return store.releaseLock(fileId);
      loadProject(normalizeProject(JSON.parse(content)));
      o.done = true;
      afterOpen();
    } catch (e) {
      if (!overtaken(o, e)) failOpen(o);
      store.releaseLock(fileId); // only while held without the project loaded under it
      if (!overtaken(o, e)) void notify(`Úpravy se nepodařilo převzít – projekt nejde znovu načíst.\n${errMsg(e)}`);
    }
  } finally {
    takingOver = false;
    applyReadOnly();
  }
}
$('#lock-take').addEventListener('click', () => void cmdTakeOver());
// Typing into a read-only project shows why (the bar briefly highlighted). The script can't take the
// focus then, so the key reaches the page; typing into a field (dialog, search) is left alone.
document.addEventListener('keydown', (e) => {
  if (!store.readOnly || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && t !== document.body && !t.closest('#main')) return;
  if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete') flashLockBanner();
});

const cloud = new CloudController({
  editor,
  paperWrap: $('#paper-wrap'),
  project: () => state.project,
  loadShared: (p, title) => {
    const o = beginOpen();
    try {
      loadProject(normalizeProject(p));
      store.set({ kind: 'memory' }, title);
    } catch (e) {
      failOpen(o);
      throw e;
    }
  },
  applyRemote: (p) => applyRemoteProject(p),
  setReadOnly: (ro) => {
    cloudReadOnly = ro;
    applyReadOnly();
  },
  stateChanged: () => updateTitle(),
  setShare: (share) => {
    if (share) state.project.share = share;
    else delete state.project.share;
    setDirty(true);
  },
  openHub: () => hub.show(),
  saveCurrent: (still) => store.saveCurrent(still),
  mayOpenOwn: () => !store.readOnly,
  // Owner: collaborators' changes were shown – save the file (on Google Drive after 5 s of quiet: fewer uploads;
  // a local edit still saves after the usual 1.5 s).
  fileChanged: () => {
    if (!cloud.isGuest) store.changed(store.loc.kind === 'drive' ? 5000 : undefined);
  },
  // A file's location; without one, an own shared project's backup (F6b).
  locKey: () => store.locKey ?? backupKey(),
  currentFile: () => store.currentFile() ?? (backupFile && backupFile.loc === backupKey() ? backupFile : null),
  saveConflictCopy: async (p, why) => {
    const kept = await saveConflictCopyFile(p, why);
    // Into the conflict list, so collaborators see it (K1c): kept by the union when the shared
    // state is shown, then sent and saved. Only into the project that was copied; the id from the
    // content that was written.
    if (kept && state.project === p) addConflicts(p, [sharedCopyConflict(p.share?.pid ?? '', kept.name, kept.content, authorTag())]);
    return !!kept;
  },

});

// Background sync status (outbox + connection) in the status bar.
syncQueue.subscribe((s) => {
  const el = $('#sync-status');
  const text = !s.online
    ? s.pending
      ? `⏸ Offline · ${s.pending} ${s.pending === 1 ? 'změna čeká' : s.pending < 5 ? 'změny čekají' : 'změn čeká'} na odeslání`
      : '⏸ Offline – pracujete lokálně'
    : s.pending
      ? `⏳ Odesílám ${s.pending} ${s.pending === 1 ? 'změnu' : s.pending < 5 ? 'změny' : 'změn'}…${s.lastError ? ' (zkusím znovu)' : ''}`
      : '';
  el.textContent = text;
  el.hidden = !text;
  el.title = s.lastError ?? '';
});

const hub = new ProjectsHub({
  cloud,
  store,
  current: () => {
    if (!state.project.blocks.some((b) => b.text.trim()) && store.loc.kind === 'memory') return null;
    const where = cloud.isGuest
      ? `Sdílený projekt (${cloud.info?.ownerName || 'kolega'})`
      : `${store.loc.kind === 'memory' ? 'Rozepsáno, zatím neuloženo' : store.where}${state.project.share ? ' · 👥 sdíleno živě' : ''}`;
    return { name: projectName(), where };
  },
  openSettings: () => openSettings(),
  continueCurrent: () => {
    // The project open now is the choice: an opening still running ends without loading (F8).
    openGen++;
    hub.hide();
    showView(state.view);
    if (state.view === 'editor') editor.focusStart();
    showRestoredNote();
  },
  newProject: (t, title, where) => newFromTemplate(t, title, where),
  openFile: () => cmdOpen(),
  openLocal: async (p) => {
    const { join } = await import('@tauri-apps/api/path');
    await openFromPath(await join(p.dir, p.file));
  },
  openDrive: (f) => openFromDrive(f),
  openShared: async (pid) => {
    if (!(await beforeSwitch())) return;
    await cloud.openCloud(pid);
    if (cloud.isGuest) afterOpen();
  },
  trashDrive: (f) => trashDrive(f),
  openRecent: async (r) => {
    try {
      await openFromPath(r.path);
    } catch (e) {
      removeRecent(r.path);
      void notify(`Soubor „${r.name}“ se nepodařilo otevřít (byl přesunut nebo smazán?).\n${errMsg(e)}`);
    }
  },
  recent: () => recentFiles(),
  forgetRecent: (p) => removeRecent(p),
  isDesktop: () => isTauri(),
  backups: () => backups.list(),
  restoreBackup: (id) => restoreBackup(id),
  downloadBackup: (id) => downloadBackup(id),
  discardBackup: (id, at) => backups.discard(id, at),
});

function projectName(): string {
  return cloud.isGuest ? (cloud.info?.title ?? store.name) : store.name;
}

/** Window title + status bar (name, where it is saved, save state). */
function updateTitle() {
  const name = projectName();
  const unsaved = state.dirty && store.loc.kind === 'memory' && !cloud.isGuest;
  void setWindowTitle(`${unsaved ? '• ' : ''}${name} – AIDraft`);
  $('#doc-name').textContent = name + (unsaved ? ' •' : '');
  $('#doc-name').title = store.where;
  const st = $('#save-status');
  st.textContent = cloud.isGuest ? '' : store.statusText();
  st.dataset.state = store.error ? 'error' : store.pending ? 'pending' : 'ok';
  st.hidden = !st.textContent;
}

/** Collaborators' changes merged into the open document. */
function applyRemoteProject(p: Project) {
  const pr = state.project;
  editor.applyExternal(p.blocks);
  pr.meta = p.meta;
  pr.plotLines = p.plotLines;
  pr.pageSize = p.pageSize;
  pr.noteTags = p.noteTags;
  pr.notes = p.notes;
  pr.revisions = p.revisions;
  pr.sceneLock = p.sceneLock;
  // Beat Board content from collaborators (incl. canvas positions / types); the local view stays.
  // A local change in progress goes into its undo step first (never mixed with theirs).
  beatBoard.beforeExternal();
  applySharedBoard(pr.beatBoard, p.beatBoard);
  pr.bible = p.bible;
  pr.schedule = p.schedule;
  pr.budget = p.budget;
  // Conflict list: a union – records not yet in the shared document stay (D-037).
  applySharedConflicts(pr, p);
  document.body.dataset.pageSize = pr.pageSize;
  beatBoard.refreshExternal();
  state.localEdit = false;
  refresh();
  updateRevisionButton();
  updateLockButton();
  if (state.view === 'board') board.render(state.scenes, state.project.plotLines);
}

function updateRevisionButton() {
  const rs = state.project.revisions;
  const cur = rs.list.find((r) => r.id === rs.current);
  $('#rev-label').textContent = cur ? `Revize: ${cur.name}` : 'Revize';
  $('#rev-dot').style.setProperty('--rev-color', cur ? revisionColor(cur).mark : 'transparent');
  $('#btn-rev').setAttribute('aria-pressed', String(rs.active));
}

function updateLockButton() {
  const locked = state.project.sceneLock.locked;
  $('#btn-lock').setAttribute('aria-pressed', String(locked));
  $('#lock-icon').textContent = locked ? '🔒' : '🔓';
  document.body.classList.toggle('scenes-locked', locked);
}

async function toggleSceneLock() {
  if (refused()) return;
  const lock = state.project.sceneLock;
  if (lock.locked) {
    const ok = await ask('Odemknout čísla scén?\n\nScény se znovu očíslují 1, 2, 3 … a čísla v rozpisech štábu přestanou odpovídat.');
    if (!ok) return;
    state.project.sceneLock = { locked: false, numbers: {} };
  } else {
    state.project.sceneLock = lockScenes(editor.getBlocks(), lock);
  }
  setDirty(true);
  refresh();
  updateLockButton();
  if (state.view === 'board') board.render(state.scenes, state.project.plotLines);
}

// ------------------------------------------------------------------ refresh / status

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(refresh, 200);
}

function refresh() {
  clearTimeout(refreshTimer);
  const blocks = editor.getBlocks();
  state.project.blocks = blocks;
  if (state.localEdit) revisions.track(blocks, !state.noRevision);
  else revisions.accept(blocks);
  state.localEdit = false;
  const pag = paginate(blocks, state.project.pageSize);
  state.pagination = pag;
  editor.applyPagination(pag);
  state.scenes = getScenes(blocks, state.project.sceneLock);
  editor.applySceneLabels(new Map(state.scenes.map((s) => [s.id, s.label])));
  revisions.paint();
  conflictMarks.paint(state.project);
  conflictPanel.refresh();
  sidebar.update(state.scenes, state.project.plotLines, sceneAt(state.caretIndex));

  const words = blocks.reduce((n, b) => n + countWords(b.text), 0);
  $('#st-pages').textContent = String(pag.pageCount);
  $('#st-words').textContent = words.toLocaleString('cs-CZ');
  $('#st-scenes').textContent = String(state.scenes.length);
  $('#st-time').textContent = formatRuntime(pag.minutes);
  scriptNotes.refresh();
  beatBoard.setContext({ scenes: state.scenes, blocks, pageSize: state.project.pageSize });
  cloud.layout();
  bibleView.refresh();
  breakdown.refresh();
  stripboard.refresh();
  budgetView.refresh();
  scheduleAutosave();
}

function sceneAt(blockIndex: number): number {
  let found = -1;
  for (const s of state.scenes) {
    if (s.start <= blockIndex) found = s.index;
    else break;
  }
  return found;
}

function updateTypeIndicator(type: ElementType) {
  $('#st-type').textContent = ELEMENT_LABELS[type];
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('#el-buttons [data-type]'))) {
    b.setAttribute('aria-pressed', String(b.dataset.type === type));
  }
}

/** Something changed: autosave to the project's location (+ live sharing). */
function setDirty(d: boolean) {
  if (d) {
    cloud.changed();
    if (!cloud.isGuest) store.changed();
    // Another window edits the project: nothing here is saved – shown (D-071).
    if (store.readOnly) flashLockBanner();
  }
  state.dirty = d && store.loc.kind === 'memory';
  updateTitle();
}

// ------------------------------------------------------------------ crash-recovery backup

/**
 * An own shared project without a file (web without Drive): the backup is where it lives (F6b, D-066),
 * so the shared project tells by content what changed since – `backup:<pid>`, like a file's location.
 */
function backupKey(): string | null {
  const pid = state.project.share?.pid;
  return store.loc.kind === 'memory' && pid && !cloud.isGuest ? `backup:${pid}:${backupId}` : null;
}
/**
 * Which backup this is: new with every project loaded (a downloaded file opened, a failed opening …),
 * kept only by restoring the backup itself – content from elsewhere is never taken for what this
 * backup held (like a file at another path: a copy, never a replay over the shared project).
 */
const newBackupId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
let backupId = newBackupId();
/** What the backup holds as this window knows it (restored / written last). */
let backupFile: { loc: string; content: string } | null = null;

/** This window's crash-recovery backup (D-073): its own key and lock, abandoned ones in the Hub. */
function storageOf(name: 'localStorage' | 'sessionStorage'): KV | null {
  try {
    const st = window[name];
    return st && typeof st.key === 'function' ? st : null;
  } catch {
    return null; // storage blocked by the browser
  }
}
const backups = new WindowBackups({
  storage: storageOf('localStorage'),
  session: storageOf('sessionStorage') as SessionKV | null,
  locks: lockApiFrom(window),
});
/** The sample shown at startup, never touched: not backed up (it would end up as a backup to restore). */
let showingSample = false;
/** The browser storage was full: said once (until a backup fits again). */
let quotaWarned = false;
/** `pending` as written into the backup last. */
let backupPending = false;

/** A copy of the open project in the app's local storage (in case the app is closed mid-edit). */
let backupTimer = 0;
function scheduleAutosave() {
  clearTimeout(backupTimer);
  backupTimer = window.setTimeout(() => void writeBackup(), 1500);
}

async function writeBackup() {
  // A read-only window (D-071) never replaces the backup of the window that edits the project.
  if (store.readOnly) return;
  if (showingSample && !state.dirty) return;
  const project = currentProject();
  const key = backupKey();
  const pending = store.pending;
  const r = await backups.write({
    project,
    loc: store.loc,
    name: store.name,
    dirty: state.dirty,
    guestPid: cloud.isGuest ? cloud.info?.pid : null,
    backupId,
    at: Date.now(),
    pending,
  });
  if (r === 'quota' && !quotaWarned) {
    quotaWarned = true;
    showNotice('Záloha v prohlížeči se nevešla – uložte projekt (Soubor → Uložit jako).', 0);
  }
  if (r !== 'ok') return;
  quotaWarned = false;
  backupPending = pending;
  // Stored: for a shared project without a file, the backup now holds this content (the same project still).
  if (key && key === backupKey()) {
    const content = JSON.stringify(project);
    backupFile = { loc: key, content };
    void recordWrote(key, content);
    cloud.noteFile(key, content);
  }
}

/** Shown once the Hub is left: the project came from a backup of a window that ended unexpectedly. */
let restoredNote: string | null = null;
function showRestoredNote() {
  if (restoredNote) showNotice(restoredNote, 0);
  restoredNote = null;
}

/**
 * Startup: reopen the last project of this window (a reload) or of a window that ended (D-073). The saved
 * file is the source of truth; the backup is used when the file can't be read (or the project was never saved).
 */
async function restoreLast(): Promise<boolean | 'stale'> {
  // The sample shown until now is not saved anywhere – its pending backup must not replace the
  // user's backup (or end up there bound to the user's file while it is being opened).
  clearTimeout(backupTimer);
  let taken: Taken | null = null;
  try {
    taken = await backups.start();
  } catch {
    taken = null;
  }
  if (!taken) return false;
  const r = await openBackup(taken);
  if (r === true && keptBackup) restoredNote = KEPT_NOTE;
  else if (r === true && !taken.own && usedBackup) restoredNote = restoreMessage(taken);
  return r;
}

function restoreMessage(t: Taken): string {
  return t.info.locKey
    ? `Obnovena záloha projektu „${t.info.title || 'Bez názvu'}“ po neočekávaném ukončení.`
    : 'Obnovena záloha po neočekávaném ukončení. Projekt zatím není uložený – uložte ho přes Soubor → Uložit jako.';
}

/** The last openBackup used the backup's content (not the file). */
let usedBackup = false;
/**
 * The last openBackup opened the file, but the backup holds changes that aren't in it (saving had failed):
 * the backup is kept (abandoned, in the Hub) – never replaced by the file's content (D-073).
 */
let keptBackup = false;
const KEPT_NOTE = 'Záloha obsahuje změny, které nejsou v souboru. Otevřel jsem soubor; záloha zůstává v přehledu projektů, kde ji můžete stáhnout.';

/** Opens a backup taken over; adopts it when its project is open, otherwise lets it go (it stays as it was). */
async function openBackup(t: Taken): Promise<boolean | 'stale'> {
  let r: boolean | 'stale' = false;
  try {
    r = await openBackupData(t.data);
  } finally {
    if (r === true && !keptBackup) t.adopt();
    else t.abandon();
  }
  return r;
}

async function openBackupData(data: BackupData): Promise<boolean | 'stale'> {
  usedBackup = false;
  keptBackup = false;
  /** Opened from the file: a backup with unsaved changes that differ from it is kept. */
  const fromFile = (content: string) => {
    const p = normalizeProject(JSON.parse(content));
    if (data.pending) {
      try {
        keptBackup = !sameContent(p, normalizeProject(data.project));
      } catch {
        keptBackup = true;
      }
    }
    return p;
  };
  const l = data.loc as Location | undefined;
  const loc: Location = l && ['local', 'drive', 'memory'].includes(l.kind) ? l : { kind: 'memory' };
  const name = data.name || 'Bez názvu';
  const o = beginOpen();
  try {
    if (loc.kind === 'local' && isTauri()) {
      const { join } = await import('@tauri-apps/api/path');
      const content = await store.openLocal(await join(loc.dir, loc.file), o.still);
      if (!o.still()) return 'stale'; // the user opened something else meanwhile: that one stays
      loadProject(fromFile(content));
      return true;
    }
    if (loc.kind === 'drive') {
      const content = await store.openDrive(loc.fileId, '', o.still);
      if (!o.still()) return 'stale';
      loadProject(fromFile(content));
      return true;
    }
  } catch (e) {
    keptBackup = false;
    if (overtaken(o, e)) return 'stale';
    /* fall back to the backup below */
  }
  if (!o.still()) return 'stale';
  try {
    loadProject(normalizeProject(data.project));
    store.set(loc, name);
    usedBackup = true;
    // Write the backup to the file when possible – a Drive project only when no other window edits it (D-071).
    if (loc.kind !== 'memory') {
      const mine = await store.claimLock();
      // Another project opened while waiting for the lock: it owns the app now (nothing of this backup).
      if (!o.still()) return 'stale';
      if (mine) store.changed();
    }
    else {
      // The backup is where a shared project without a file lives: the same backup again (its id),
      // and what it holds is known (F6b).
      if (typeof data.backupId === 'string' && /^[a-z0-9]{1,40}$/.test(data.backupId)) backupId = data.backupId;
      const key = backupKey();
      backupFile = key ? { loc: key, content: JSON.stringify(data.project) } : null;
    }
    o.done = true;
    cloud.pendingShared = data.guestPid ?? null;
    setDirty(!!data.dirty);
    return true;
  } catch {
    // Neither the file nor the backup could be opened: never stay bound to the file (the sample
    // or a half-loaded project would be saved into it).
    failOpen(o);
    return false;
  }
}

/** Hub: „Obnovit“ an abandoned backup. A message for its card, or null (done / cancelled). */
async function restoreBackup(id: string): Promise<string | null> {
  const info = (await backups.list()).find((b) => b.id === id);
  if (info?.elsewhere) return 'Tento soubor je otevřený v jiném okně. Stáhněte zálohu jako soubor, nebo ji zahoďte.';
  const t = await backups.take(id);
  if (!t) return 'Tuto zálohu už obnovilo nebo zahodilo jiné okno.';
  // A pending backup of the project open until now must not land while the backup is being opened.
  clearTimeout(backupTimer);
  let ok = false;
  try {
    ok = await beforeSwitch();
  } catch {
    ok = false;
  }
  if (!ok) {
    t.abandon();
    return null;
  }
  const r = await openBackup(t);
  if (r !== true) return r === 'stale' ? null : 'Zálohu se nepodařilo otevřít.';
  afterOpen();
  // Unsaved work stays unsaved (afterOpen marks an opened project as saved): asked before it is closed.
  if (usedBackup && t.data.dirty && store.loc.kind === 'memory' && !cloud.isGuest) {
    state.dirty = true;
    updateTitle();
    scheduleAutosave();
  }
  if (keptBackup) showNotice(KEPT_NOTE, 0);
  const pid = t.data.guestPid;
  if (pid && cloud.user) void cloud.openCloud(pid);
  return null;
}

/** Hub: „Stáhnout“ – the backup's project as a file; the backup stays. */
async function downloadBackup(id: string): Promise<string | null> {
  const data = backups.read(id);
  if (!data) return 'Tuto zálohu už obnovilo nebo zahodilo jiné okno.';
  const title = sanitizeName(describeBackup(id, data).title || 'Bez názvu');
  try {
    await saveTextFile(`${title} (záloha).aidraft.json`, JSON.stringify(data.project, null, 2), { name: 'Projekt AIDraft (.json)', extensions: ['json'] });
    return null;
  } catch (e) {
    return `Zálohu se nepodařilo uložit do souboru: ${errMsg(e)}`;
  }
}

// ------------------------------------------------------------------ project / files

function currentProject(): Project {
  return { ...state.project, blocks: editor.getBlocks() };
}

/**
 * One attempt to open another project. When it fails, the app never stays bound to a file whose
 * content isn't the open project (see ProjectStore.restoreAfterFailedOpen). `done`: the project is
 * loaded and bound – an error after that (UI, recent files) no longer undoes anything.
 */
type OpenAttempt = { project: Project; store: StoreSnapshot; done: boolean; still: () => boolean };
/** Every opening has a number: only the latest one may load or bind anything (F8). */
let openGen = 0;
const beginOpen = (): OpenAttempt => {
  const gen = ++openGen;
  return { project: state.project, store: store.snapshot(), done: false, still: () => gen === openGen };
};
function failOpen(o: OpenAttempt) {
  // Overtaken by a newer opening: that one owns the project and the store now – nothing to undo.
  if (!o.done && o.still()) store.restoreAfterFailedOpen(o.store, state.project !== o.project);
}
/** An opening that ended because a newer one took over: quiet (no message). */
const overtaken = (o: OpenAttempt, e?: unknown) => e instanceof StaleOpen || !o.still();

function loadProject(p: Project) {
  // Before any edit: an own shared project loaded without the canvas gets the mark (D-060 (1)).
  cloud.noteLoaded(p);
  backupFile = null;
  backupId = newBackupId();
  showingSample = false;
  restoredNote = null;
  // Another project: the merge message and the highlighted conflict belong to the previous one.
  hideNotice();
  conflictMarks.active = null;
  // A deletion still within its 6 s belongs to the previous project: dropped (stays resolved there).
  conflictPanel.discardPending();
  state.project = p;
  document.body.dataset.pageSize = p.pageSize;
  editor.load(p.blocks);
  beatBoard.load(p.beatBoard);
  state.localEdit = false;
  setDirty(false);
  refresh();
  updateRevisionButton();
  updateLockButton();
  if (state.view === 'board') board.render(state.scenes, state.project.plotLines);
}

/** A version that can't be merged automatically kept as its own project – never lost. Its name, or null. */
async function saveConflictCopyFile(p: Project, why = 'Vaše verze se lišila od sdílené kopie a nešla automaticky sloučit.'): Promise<{ name: string; content: string } | null> {
  const name = `${store.name} (konflikt ${new Date().toLocaleString('cs-CZ').replace(/[/:]/g, '-')})`;
  try {
    const copy = JSON.parse(JSON.stringify(p)) as Project;
    delete copy.share;
    if (isTauri()) {
      const { join } = await import('@tauri-apps/api/path');
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      // Its own new folder (never an existing one) and a new file – two copies in the same second never overwrite each other (#71).
      const u = await store.claimDir(await store.localBase(), sanitizeName(name));
      await writeTextFile(await join(u.dir, u.name + '.aidraft.json'), JSON.stringify(copy), { createNew: true });
      void notify(`${why} Uložil jsem ji jako samostatný projekt „${u.name}“ (Dokumenty › AIDraft).`);
      return { name: u.name, content: JSON.stringify(copy) };
    } else {
      // A download can't be checked (a browser may block it): kept on this device too (D-066).
      // Not stored -> not kept (the own version stays shown, nothing is overwritten).
      if (!(await putDoc({ key: `ccopy:${p.share?.pid ?? 'local'}:${Date.now().toString(36)}`, content: JSON.stringify(copy), version: sanitizeName(name) }))) {
        throw new Error('kopii se nepodařilo uložit v zařízení (úložiště prohlížeče je plné nebo nedostupné)');
      }
      downloadText(sanitizeName(name) + '.aidraft.json', JSON.stringify(copy, null, 2));
    }
    return { name: sanitizeName(name), content: JSON.stringify(copy) };
  } catch (e) {
    void notify(`Konfliktní kopii se nepodařilo uložit.\n${errMsg(e)}`);
    return null;
  }
}

function serialize(kind: FileKind): string {
  const p = currentProject();
  if (kind === 'json') return JSON.stringify(p, null, 2);
  // Exported text without conflict markers (D-063): the kept version.
  const out = withoutMarkers(p);
  return toFountain(out.meta, out.blocks);
}

function suggestName(kind: FileKind): string {
  return `${sanitizeName(projectName())}.${kind}`;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Before switching to another project: finish pending saves, leave a live session.
 * Only a never-saved project (plain browser) can lose changes – ask then.
 */
async function beforeSwitch(): Promise<boolean> {
  if (!(await bibleView.confirmLeave())) return false;
  if (state.dirty && store.loc.kind === 'memory' && !cloud.isGuest) {
    if (!(await ask('Projekt není uložený. Opravdu ho chcete zavřít?'))) return false;
  }
  // The last changes could not be saved (e.g. device storage full): ask, as when closing the app.
  if (store.pending && !(await store.save()) && !(await ask(`Poslední změny se nepodařilo uložit${store.error ? ` (${store.error})` : ''}. Pokud jiný projekt otevřete, mohou se ztratit – doporučujeme nejdřív Soubor → Uložit jako. Přesto pokračovat?`))) {
    return false;
  }
  await cloud.leave();
  return true;
}

/** After a project was loaded from somewhere. */
function afterOpen() {
  hub.hide();
  showView(state.view);
  setDirty(false);
  scheduleAutosave();
  // Own shared project: reconnect to its live copy (not when another window edits it, D-071).
  if (!store.readOnly) void cloud.reconnect();
}

/** Ctrl+N: the Hub has the "new project" card (name, template, where). */
function cmdNew() {
  hub.show();
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.hub-new .hub-input')?.focus());
}

async function newFromTemplate(template: TemplateId, title: string, where: 'local' | 'drive') {
  if (!(await beforeSwitch())) return;
  const name = sanitizeName(title || 'Bez názvu');
  const p = templateProject(template, title);
  const o = beginOpen();
  try {
    // Not bound to the previous file while the new content is shown: a save or a merge of the
    // previous project still running must not reach it (D-037, K0).
    store.set({ kind: 'memory' }, name);
    loadProject(p);
  } catch (e) {
    failOpen(o);
    throw e;
  }
  try {
    if (where === 'drive') await store.createDrive(name, o.still);
    else if (isTauri()) await store.createLocal(name, undefined, o.still);
    else store.set({ kind: 'memory' }, name);
  } catch (e) {
    if (overtaken(o, e)) return;
    store.set({ kind: 'memory' }, name);
    void notify(`Projekt se nepodařilo uložit.\n${errMsg(e)}\n\nPracujete s neuloženou verzí – zkuste Soubor → Uložit jako.`);
  }
  if (!o.still()) return;
  afterOpen();
  showView('editor');
  editor.focusStart();
}

/** Loads a JSON project or imports a Fountain screenplay (imports get their own project folder). */
async function loadContent(f: OpenedFile, o: OpenAttempt) {
  const isJson = /\.json$/i.test(f.name) || f.content.trimStart().startsWith('{');
  if (isJson) {
    loadProject(normalizeProject(JSON.parse(f.content)));
    // Only a project file binds the store when it is opened (.txt / .fountain with a project
    // inside don't): anything else must not stay bound to the previously open file.
    if (!f.path || !opensAsProjectFile(f.name)) store.set({ kind: 'memory' }, projectNameFromFile(f.name));
  } else {
    const { meta, blocks } = parseFountain(f.content);
    const p = newProject(blocks);
    p.meta = { ...p.meta, ...meta };
    const name = sanitizeName(meta.title || projectNameFromFile(f.name));
    store.set({ kind: 'memory' }, name); // not bound to the previous file (D-037, K0)
    loadProject(p);
    if (isTauri()) await store.createLocal(name, undefined, o.still);
    else store.set({ kind: 'memory' }, name);
  }
  if (!o.still()) throw new StaleOpen();
  o.done = true;
  afterOpen();
}

async function openFromPath(path: string) {
  if (!(await beforeSwitch())) return;
  const o = beginOpen();
  try {
    // The name first: nothing may wait between binding the store to the file and loading its content.
    const { basename } = await import('@tauri-apps/api/path');
    const name = await basename(path);
    if (!o.still()) return;
    const content = await store.openLocal(path, o.still);
    // A newer opening took over while waiting: it owns the project (never this content in its file).
    if (!o.still()) return;
    await loadContent({ path, name, content }, o);
    // Projects in Documents/AIDraft are listed in the Hub anyway; remember the others.
    if (!path.startsWith(await store.localBase())) addRecent(path, name);
  } catch (e) {
    if (overtaken(o, e)) return;
    failOpen(o);
    void notify(`Soubor se nepodařilo otevřít.\n${errMsg(e)}`);
    throw e;
  }
}

async function openFromDrive(f: DriveFile) {
  if (!(await beforeSwitch())) return;
  const o = beginOpen();
  try {
    const content = await store.openDrive(f.id, projectNameFromFile(f.name), o.still);
    if (!o.still()) return;
    loadProject(normalizeProject(JSON.parse(content)));
    o.done = true;
    afterOpen();
  } catch (e) {
    if (overtaken(o, e)) return;
    failOpen(o);
    void notify(`Projekt z Google Disku se nepodařilo otevřít.\n${errMsg(e)}`);
  }
}

async function trashDrive(f: DriveFile): Promise<boolean> {
  if (!(await ask(`Přesunout projekt „${projectNameFromFile(f.name)}“ do koše na Google Disku?\n\nZ koše ho lze 30 dní obnovit.`))) return false;
  try {
    const root = await rootFolderId();
    const parent = f.parents?.[0];
    await trashDriveProject(f.id, parent && parent !== root ? parent : null);
    return true;
  } catch (e) {
    void notify(`Projekt se nepodařilo smazat.\n${errMsg(e)}`);
    return false;
  }
}

/** Soubor → Otevřít… (a project .json, or a .fountain to import). */
async function cmdOpen() {
  try {
    if (isTauri()) {
      const { open } = await import('@tauri-apps/plugin-dialog');
      let defaultPath: string | undefined;
      try {
        defaultPath = await store.localBase();
      } catch {
        /* ignore */
      }
      const path = await open({
        multiple: false,
        directory: false,
        defaultPath,
        filters: [{ name: 'Projekty a scénáře (AIDraft, Fountain)', extensions: ['json', 'fountain', 'txt'] }],
      });
      if (!path || typeof path !== 'string') return;
      await openFromPath(path);
    } else {
      if (!(await beforeSwitch())) return;
      // Chosen first: cancelling the file dialog never cancels another opening still running.
      let o: OpenAttempt | null = null;
      try {
        const f = await openScript();
        if (!f) return;
        o = beginOpen();
        await loadContent(f, o);
      } catch (e) {
        if (o && overtaken(o, e)) return;
        if (o) failOpen(o);
        void notify(`Soubor se nepodařilo otevřít.\n${errMsg(e)}`);
        throw e;
      }
    }
  } catch {
    /* reported */
  }
}

/** Ctrl+S – the project is saved automatically; this saves right now. */
async function cmdSave() {
  if (store.readOnly) return flashLockBanner();
  if (cloud.isGuest) return void notify('Tento projekt patří kolegovi a ukládá se v jeho kopii. Vlastní kopii si uložíte přes Soubor → Uložit jako.');
  if (store.autosaves) {
    await store.save();
    return;
  }
  await cmdSaveAs('local');
}

/** Soubor → Uložit jako → lokální disk / Google Disk: the project moves there. */
/** The project file is damaged (#27): replace it with the editor's version (a copy kept first), or Save as. */
async function askReplaceDamaged(d: FileDamaged, offer: boolean) {
  const saveAs = async (why: string) => {
    if (await ask(`${why}\n\nUložit projekt jinam?`, { ok: 'Uložit jako…', cancel: 'Zrušit' })) await cmdSaveAs('local');
  };
  if (!offer) return saveAs('Soubor projektu je poškozený (useknutý nebo prázdný) a nic se do něj neuložilo. Vaše práce je v tomto okně a v záloze.');
  const yes = await ask(
    'Soubor projektu je poškozený (useknutý nebo prázdný), proto se do něj nic neuložilo. Vaše práce je v tomto okně a v záloze.\n\nNahradit soubor verzí z editoru? Poškozený soubor se předtím uschová vedle něj jako kopie (.txt).',
    { ok: 'Nahradit', cancel: 'Zrušit' },
  );
  if (!yes) return;
  try {
    const r = await store.replaceDamaged(d);
    if (r.kind === 'replaced') void notify(`Projekt je uložený. Poškozený soubor je uschovaný vedle něj jako „${r.copy}“.`);
    else if (r.kind === 'copyfailed') await saveAs(`Poškozený soubor se nepodařilo uschovat (${r.why}), proto se nepřepsal.`);
  } catch (e) {
    void notify(`Projekt se nepodařilo uložit.\n${errMsg(e)}`);
  }
}

async function cmdSaveAs(target: 'local' | 'drive') {
  if (target === 'drive' && !cloud.hasDrive) {
    return void notify(cloud.user ? 'Povolte přístup ke Google Disku (účet vpravo nahoře).' : 'Pro ukládání na Google Disk se přihlaste účtem Google (vpravo nahoře).');
  }
  try {
    if (cloud.isGuest) {
      // Own copy of a colleague's shared project: leave the session, continue with the copy.
      await cloud.leave();
      delete state.project.share;
    } else if (store.pending) await store.save();
    // Another project opened while saving as: it is never bound to this copy (F8).
    const gen = openGen;
    const still = () => gen === openGen;
    const ok = target === 'drive' ? await store.saveAsDrive(still) : await store.saveAsLocal(still);
    if (ok && still()) {
      setDirty(false);
      scheduleAutosave();
    }
  } catch (e) {
    if (e instanceof StaleOpen) return;
    void notify(`Uložení se nezdařilo.\n${errMsg(e)}`);
  }
}

/** Soubor → Přejmenovat projekt… (folder + file). */
async function cmdRename() {
  if (cloud.isGuest) return;
  if (store.readOnly) return flashLockBanner();
  const old = store.name;
  const name = await promptText('Přejmenovat projekt', 'Nový název projektu', old);
  if (!name || sanitizeName(name) === old) return;
  try {
    if (store.pending) await store.save();
    await store.rename(name);
    // The title page follows the project name when it was empty or the same.
    if (!state.project.meta.title.trim() || state.project.meta.title.trim() === old) state.project.meta.title = store.name;
    setDirty(true);
    scheduleAutosave();
  } catch (e) {
    void notify(`Projekt se nepodařilo přejmenovat.\n${errMsg(e)}`);
  }
}

/** Small text prompt (window.prompt is not available in every web view). */
function promptText(title: string, label: string, value: string): Promise<string | null> {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'prompt-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const h2 = document.createElement('h2');
    h2.textContent = title;
    const l = document.createElement('label');
    l.textContent = label;
    const input = document.createElement('input');
    input.value = value;
    l.append(input);
    const actions = document.createElement('div');
    actions.className = 'dlg-actions';
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.value = 'cancel';
    cancel.textContent = 'Zrušit';
    const ok = document.createElement('button');
    ok.className = 'btn primary';
    ok.value = 'ok';
    ok.textContent = 'Přejmenovat';
    actions.append(cancel, ok);
    form.append(h2, l, actions);
    d.append(form);
    document.body.append(d);
    let result: string | null = null;
    form.addEventListener('submit', (e) => {
      if ((e as SubmitEvent).submitter === ok && input.value.trim()) result = input.value.trim();
    });
    d.addEventListener('close', () => {
      d.remove();
      resolve(result);
    });
    d.showModal();
    input.select();
  });
}

/** Contents of the "Soubor" menu. */
function fileMenu(): MenuItem[] {
  const guest = cloud.isGuest;
  const sep = { separator: true, label: '' };
  return [
    { label: 'Nový projekt…', hint: 'Ctrl+N', action: () => cmdNew() },
    { label: 'Otevřít…', hint: 'Ctrl+O', action: () => void cmdOpen() },
    { label: 'Projekty', action: () => hub.show() },
    sep,
    { label: 'Uložit', hint: 'Ctrl+S', disabled: guest, action: () => void cmdSave() },
    {
      label: 'Uložit jako',
      submenu: [
        { label: 'Uložit na lokální disk…', action: () => void cmdSaveAs('local') },
        {
          label: cloud.hasDrive ? 'Uložit na Google Disk' : 'Uložit na Google Disk (přihlaste se)',
          disabled: !cloud.configured,
          action: () => void cmdSaveAs('drive'),
        },
      ],
    },
    { label: 'Přejmenovat projekt…', hint: 'F2', disabled: guest, action: () => void cmdRename() },
    { label: 'Konflikty sloučení', action: () => conflictPanel.open(true) },
    { label: 'Nastavení…', hint: 'Ctrl+,', action: () => openSettings() },
    sep,
    ...cloud.shareMenuItems(),
    sep,
    {
      label: 'Exportovat',
      submenu: [
        { label: 'PDF / tisk…', hint: 'Ctrl+P', action: () => cmdPrint() },
        { label: 'Fountain (.fountain)…', action: () => void cmdExportFountain() },
        { label: 'Podklady pro tým (.md)…', action: () => void cmdExportTeam() },
      ],
    },
    { label: 'Titulní strana a dokument…', action: () => openTitleDialog() },
  ];
}

async function cmdExportFountain() {
  try {
    const content = serialize('fountain');
    if (!isTauri()) return downloadText(suggestName('fountain'), content);
    const path = await pickSavePath(suggestName('fountain'), 'fountain');
    if (path) await writeText(path, content);
  } catch (e) {
    void notify(`Export se nezdařil.\n${errMsg(e)}`);
  }
}

const PRINT_KEY = 'aidraft.print';

function loadPrintOptions(): PrintOptions {
  try {
    return { ...DEFAULT_PRINT, ...JSON.parse(localStorage.getItem(PRINT_KEY) ?? '{}') };
  } catch {
    return { ...DEFAULT_PRINT };
  }
}

/** Opens the print options; printing starts from the dialog. */
function cmdPrint() {
  const o = loadPrintOptions();
  const form = $<HTMLFormElement>('#form-print');
  const el = (n: string) => form.elements.namedItem(n);
  (el('titlePage') as HTMLInputElement).checked = o.titlePage;
  (el('sceneNumbers') as HTMLInputElement).checked = o.sceneNumbers;
  (el('onlyRevised') as HTMLInputElement).checked = o.onlyRevised;
  (el('revisions') as RadioNodeList).value = o.revisions;
  (el('notes') as RadioNodeList).value = o.notes;
  $<HTMLDialogElement>('#dlg-print').showModal();
}

$<HTMLFormElement>('#form-print').addEventListener('submit', (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== 'print') return;
  const form = e.target as HTMLFormElement;
  const el = (n: string) => form.elements.namedItem(n);
  const opts: PrintOptions = {
    titlePage: (el('titlePage') as HTMLInputElement).checked,
    sceneNumbers: (el('sceneNumbers') as HTMLInputElement).checked,
    onlyRevised: (el('onlyRevised') as HTMLInputElement).checked,
    revisions: ((el('revisions') as RadioNodeList).value || 'stripe') as PrintOptions['revisions'],
    notes: ((el('notes') as RadioNodeList).value || 'hide') as PrintOptions['notes'],
  };
  try {
    localStorage.setItem(PRINT_KEY, JSON.stringify(opts));
  } catch {
    /* ignore */
  }
  refresh();
  // Let the dialog close before the system print dialog takes over.
  setTimeout(() => {
    printProject(withoutMarkers(currentProject(), (m, a, b) => applyEdit(m as never, a, b, null)), opts, {
      labels: new Map(state.scenes.map((s) => [s.id, s.label])),
      scenes: state.scenes,
      blockOrder: editor.blockOrder(),
    });
  }, 50);
});

function moveScenes(from: number, to: number) {
  if (refused()) return;
  const blocks = editor.getBlocks();
  const moved = moveScene(blocks, from, to);
  if (moved === blocks) return;
  editor.replaceBlocks(moved);
  refresh();
  if (state.view === 'board') board.render(state.scenes, state.project.plotLines);
}

async function removeScene(index: number) {
  if (refused()) return;
  const blocks = editor.getBlocks();
  const s = getScenes(blocks)[index];
  if (!s) return;
  const ok = await ask(`Smazat scénu ${s.label}: ${s.heading}?\n\nSmaže se záhlaví i celý obsah scény. Vrátit to jde přes Zpět (Ctrl+Z).`);
  if (!ok) return;
  editor.replaceBlocks(deleteScene(blocks, index));
  refresh();
  if (state.view === 'board') board.render(state.scenes, state.project.plotLines);
}

async function cmdExportTeam() {
  try {
    refresh();
    const out = withoutMarkers(currentProject()); // exported without conflict markers (D-063)
    const md = teamReport(out, getScenes(out.blocks, out.sceneLock), editor.blockOrder());
    const base = suggestName('json').replace(/\.json$/, '');
    await saveTextFile(`${base} – podklady pro tým.md`, md, { name: 'Markdown (.md)', extensions: ['md'] });
  } catch (e) {
    void notify(`Export se nezdařil.\n${errMsg(e)}`);
  }
}

// ------------------------------------------------------------------ views & dialogs

function showView(v: View) {
  state.view = v;
  const split = v === 'beats' && state.split;
  document.body.dataset.view = v;
  $('.views').classList.toggle('split', split);
  $('#editor-view').hidden = !(v === 'editor' || split);
  $('#board-view').hidden = v !== 'board';
  $('#beat-view').hidden = v !== 'beats';
  $('#bible-view').hidden = v !== 'bible';
  $('#schedule-view').hidden = v !== 'schedule';
  $('#btn-view-schedule').setAttribute('aria-pressed', String(v === 'schedule'));
  $('#budget-view').hidden = v !== 'budget';
  $('#btn-view-budget').setAttribute('aria-pressed', String(v === 'budget'));
  $('#btn-view-editor').setAttribute('aria-pressed', String(v === 'editor'));
  $('#btn-view-board').setAttribute('aria-pressed', String(v === 'board'));
  $('#btn-view-beats').setAttribute('aria-pressed', String(v === 'beats'));
  $('#btn-view-bible').setAttribute('aria-pressed', String(v === 'bible'));
  bibleView.setVisible(v === 'bible');
  stripboard.setVisible(v === 'schedule');
  budgetView.setVisible(v === 'budget');
  if (v !== 'editor' && !split && breakdown.isOpen) breakdown.open(false);
  editor.hidePopup();
  if (v !== 'editor' && !split && scriptNotes.isOpen) scriptNotes.open(false);
  if (v === 'board') {
    refresh();
    board.render(state.scenes, state.project.plotLines);
  }
  beatBoard.setVisible(v === 'beats');
  beatBoard.setSplit(state.split);
  cloud.setView(v);
  requestAnimationFrame(() => {
    scriptNotes.layout();
    cloud.layout();
  });
}

function setSplit(on: boolean) {
  state.split = on;
  try {
    localStorage.setItem(SPLIT_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
  showView('beats');
}

function openTitleDialog() {
  const dlg = $<HTMLDialogElement>('#dlg-title');
  const form = $<HTMLFormElement>('#form-title');
  const m = state.project.meta;
  for (const key of Object.keys(m) as (keyof TitleMeta)[]) {
    const input = form.elements.namedItem(key) as HTMLInputElement | HTMLTextAreaElement | null;
    if (input) input.value = m[key];
  }
  (form.elements.namedItem('pageSize') as HTMLSelectElement).value = state.project.pageSize;
  dlg.showModal();
}

$<HTMLFormElement>('#form-title').addEventListener('submit', (e) => {
  const dlg = $<HTMLDialogElement>('#dlg-title');
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== 'save') return;
  if (refused()) return;
  const form = e.target as HTMLFormElement;
  const data = new FormData(form);
  const meta = { ...state.project.meta };
  for (const key of Object.keys(meta) as (keyof TitleMeta)[]) meta[key] = String(data.get(key) ?? '');
  state.project.meta = meta;
  state.project.pageSize = (data.get('pageSize') === 'letter' ? 'letter' : 'a4') as PageSize;
  document.body.dataset.pageSize = state.project.pageSize;
  setDirty(true);
  refresh();
  dlg.close();
});

function openStatsDialog() {
  refresh();
  const blocks = state.project.blocks;
  const pag = state.pagination!;
  const stats = characterStats(blocks);
  const words = blocks.reduce((n, b) => n + countWords(b.text), 0);
  const summary: [string, string][] = [
    ['Stran', String(pag.pageCount)],
    ['Odhad stopáže', formatRuntime(pag.minutes)],
    ['Scén', String(state.scenes.length)],
    ['Slov', words.toLocaleString('cs-CZ')],
    ['Postav', String(stats.length)],
    ['Replik', String(stats.reduce((n, s) => n + s.cues, 0))],
  ];
  $('#stats-summary').replaceChildren(
    ...summary.map(([k, v]) => {
      const d = document.createElement('div');
      d.className = 'stat';
      const b = document.createElement('strong');
      b.textContent = v;
      const s = document.createElement('span');
      s.textContent = k;
      d.append(b, s);
      return d;
    }),
  );
  const max = Math.max(1, ...stats.map((s) => s.cues));
  $('#stats-rows').replaceChildren(
    ...stats.map((s) => {
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = s.name;
      const cues = document.createElement('td');
      const bar = document.createElement('span');
      bar.className = 'bar';
      bar.style.width = `${(s.cues / max) * 100}%`;
      cues.append(bar, document.createTextNode(String(s.cues)));
      const w = document.createElement('td');
      w.textContent = String(s.words);
      const sc = document.createElement('td');
      sc.textContent = String(s.scenes);
      tr.append(name, cues, w, sc);
      return tr;
    }),
  );
  $('#stats-empty').hidden = stats.length > 0;
  $<HTMLDialogElement>('#dlg-stats').showModal();
}

// ------------------------------------------------------------------ zoom

let zoom = 1;
function setZoom(z: number) {
  zoom = Math.min(2, Math.max(0.5, Math.round(z * 10) / 10));
  $('#paper-wrap').style.setProperty('--zoom', String(zoom));
  $('#zoom-label').textContent = `${Math.round(zoom * 100)} %`;
  requestAnimationFrame(() => {
    scriptNotes.layout();
    cloud.layout();
  });
  try {
    localStorage.setItem(ZOOM_KEY, String(zoom));
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ wiring

/** Buttons that must not steal focus (and the caret) from the editor. */
function keepFocus(el: HTMLElement) {
  el.addEventListener('pointerdown', (e) => e.preventDefault());
  el.addEventListener('mousedown', (e) => e.preventDefault());
}

const elButtons = $('#el-buttons');
elButtons.replaceChildren(
  ...ELEMENT_ORDER.map((t, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn el-btn';
    b.dataset.type = t;
    b.textContent = ELEMENT_LABELS[t];
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', `${ELEMENT_LABELS[t]} (Ctrl/⌘+${i + 1})`);
    keepFocus(b);
    b.addEventListener('click', () => {
      showView('editor');
      editor.setTypeAtCaret(t);
    });
    return b;
  }),
);

const actions: Record<string, () => void> = {
  fileMenu: () => {
    const r = $('#btn-file').getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, fileMenu());
  },
  exportFountain: () => void cmdExportFountain(),
  print: cmdPrint,
  title: openTitleDialog,
  stats: openStatsDialog,
  viewEditor: () => showView('editor'),
  viewBoard: () => showView('board'),
  viewBeats: () => showView('beats'),
  viewBible: () => showView('bible'),
  viewSchedule: () => showView('schedule'),
  viewBudget: () => showView('budget'),
  breakdown: () => breakdown.toggle(),
  notes: () => scriptNotes.toggle(),
  hub: () => hub.show(),
  revisions: () =>
    revisions.openDialog(() => {
      updateRevisionButton();
      refresh();
    }),
  lockScenes: () => void toggleSceneLock(),
  sidebar: () => document.body.classList.toggle('sidebar-hidden'),
  zoomIn: () => setZoom(zoom + 0.1),
  zoomOut: () => setZoom(zoom - 0.1),
  // ↶ / ↷ in the toolbar: the Beat Board has its own history (unless the script is shown next to it).
  undo: () => (state.view === 'beats' && !state.split ? beatBoard.undo() : editor.undo()),
  redo: () => (state.view === 'beats' && !state.split ? beatBoard.redo() : editor.redo()),
};

for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-action]'))) {
  if (b.dataset.keepFocus !== undefined) keepFocus(b);
  b.addEventListener('click', () => actions[b.dataset.action!]?.());
}

for (const dlg of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog'))) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close(); // tap on backdrop
  });
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as HTMLElement).closest('input, textarea')) {
    e.preventDefault();
    void cmdRename();
    return;
  }
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (!mod) return;
  const map: Record<string, () => void> = {
    KeyS: () => void (e.shiftKey ? cmdSaveAs('local') : cmdSave()),
    KeyO: () => void cmdOpen(),
    KeyN: () => cmdNew(),
    KeyP: cmdPrint,
    KeyE: () => showView(state.view === 'editor' ? 'board' : state.view === 'board' ? 'beats' : 'editor'),
    Backslash: () => document.body.classList.toggle('sidebar-hidden'),
    Comma: () => openSettings(),
    Equal: () => setZoom(zoom + 0.1),
    Minus: () => setZoom(zoom - 0.1),
  };
  if (e.shiftKey && e.code === 'KeyM') {
    // Ctrl/⌘+Shift+M – flag the selected text with a ScriptNote.
    e.preventDefault();
    if (state.view === 'editor' || (state.view === 'beats' && state.split)) scriptNotes.addFromSelection();
    return;
  }
  const fn = map[e.code];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

// Right-click on selected script text -> ScriptNote. Without a selection the native menu (spelling) stays.
$('#script').addEventListener('contextmenu', (e) => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return;
  const anchor = editor.selectionAnchor();
  if (!anchor) return;
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, [
    { label: 'Přidat ScriptNote…', action: () => scriptNotes.addFromSelection(anchor) },
    { label: 'Kopírovat', action: () => document.execCommand('copy') },
  ]);
});

$('#editor-view').addEventListener('scroll', () => editor.hidePopup(), { passive: true });
let layoutTimer = 0;
window.addEventListener('resize', () => {
  editor.hidePopup();
  clearTimeout(layoutTimer);
  layoutTimer = window.setTimeout(() => {
    scriptNotes.layout();
    cloud.layout();
  }, 120);
});
window.addEventListener('beforeunload', (e) => {
  // Also a project on Drive whose last save failed ("⚠ Neuloženo").
  if ((state.dirty || bibleView.isDirty() || (store.pending && store.error)) && !isTauri()) e.preventDefault();
});

if (isTauri()) {
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
    getCurrentWindow().onCloseRequested(async (e) => {
      // Unsaved edits of a Bible entry: save or discard.
      if (!(await bibleView.confirmLeave())) {
        e.preventDefault();
        return;
      }
      // Finish the autosave before closing.
      if (store.pending && !(await store.save()) && !(await ask('Poslední změny se nepodařilo uložit. Přesto zavřít?'))) {
        e.preventDefault();
        return;
      }
      if (state.dirty && !(await ask('Projekt není uložený. Opravdu chcete aplikaci zavřít?'))) e.preventDefault();
    }),
  );
}

// ------------------------------------------------------------------ start

try {
  setZoom(Number(localStorage.getItem(ZOOM_KEY)) || 1);
} catch {
  setZoom(1);
}
if (window.innerWidth < 900) document.body.classList.add('sidebar-hidden');
try {
  state.split = localStorage.getItem(SPLIT_KEY) === '1';
} catch {
  /* ignore */
}

// The sample is shown until a project is restored / opened (it is not saved anywhere).
{
  const p = newProject(sampleBlocks());
  p.meta.title = 'Ukázkový scénář';
  loadProject(p);
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  showingSample = true;
}
showView('editor');
updateTypeIndicator('scene');
void (async () => {
  const restored = await restoreLast();
  // Nothing restored: the sample is unsaved by nature. A restored project keeps its own state (a
  // backup with unsaved work stays unsaved); one opened by the user meanwhile is left as it is (F8).
  if (restored === false) setDirty(false);
  await cloud.init();
  if (restored === 'stale') return; // the user is already in a project they opened
  // Start page (not in the two-window collaboration test mode)
  if (!new URLSearchParams(location.search).has('collab')) hub.show();
  else {
    editor.focusStart();
    showRestoredNote();
  }
})();

// Debug handle for development builds only (npm run dev).
if (import.meta.env.DEV) (window as unknown as { __aidraft: unknown }).__aidraft = { state, editor, cloud, store };
