import './styles.css';
import { applyIcons, setIcon } from './icons';
import { shortcutLetter } from './keys';
import { initTheme } from './theme';
import { getSetting, onSetting, setSetting, type SettingKey } from './settings';
import { applyColorStep, colorMap, type ColorStep } from './scriptcolors';
import { HIGHLIGHT_KEY, ScriptColorsView } from './scriptcolorsview';
import { WorkApp } from './workapp';
import { ChatApp } from './chatapp';
import { chatPartial } from './chatdata';
import { workPartial } from './workdata';
import { applyLayoutStep, breakStep, dualSplitStep, hasFitted, keepsStandard, keepStandardStep, setGeometryVars, widthStep, type LayoutStep } from './pagelayout';
import { BREAKS, DUAL_SPLITS, PAGINATION_NOTICE, paginationNoticeDue, setRulesVars, WIDTHS } from './pagerules';
import { applyFormatStep, defaultFormat, FORMAT_LOCKED_MSG, FORMATS, formatOf, formatSpec, formatStep, type FormatId } from './scriptformats';
import { PageTargetView, statusTargetLabel, statusTargetText } from './pagetargetview';
import { SprintView, sprintKey } from './sprintview';
import { FocusView } from './focusview';
import { pagesInEighths, SPRINT_KEY, type Measure } from './sprint';
import { forgetVoicesAt, TableReadView, TABLE_READ_KEY } from './tablereadview';
import { attachPinch } from './contentzoom';
import { FindBar } from './findbar';
import { FormatBar, notifyFormat } from './formatbar';
import { FootnoteBubble } from './footnoteview';
import { applyTools, barVisible, historyOwner, keyContext, layoutOf, mayLeave, escPanel, panesFor, scrollEdges, printTarget, scenePanelSetting, scriptOnScreen, sidebarOnScreen, undoKey, workspaceForKey, workspaceSwitcher, WORKSPACES, altDigit, zoomKeyStep, type Layout, type View } from './workspaces';
import { fitBar } from './barroom';
import { elementBar, type ElementBar } from './elementbar';
import { dualView, type DualView } from './dualview';
import { Block, ElementType, ELEMENT_LABELS, ELEMENT_ORDER, laneOf, linesJoined, newProject, normalizeProject, cleanPageLayout, pageGeometry, PageSize, plotMirror, Project, sceneKey, shotsPartial, colorsPartial, researchPartial, altsPartial, stashPartial, branchesPartial, translationsPartial, CITE_STYLES, type CiteStyle, TitleMeta, uid } from './types';
import { addLane, applySharedBoard, sceneInsertIndex, sceneLineMismatch } from './story';
import { addConflicts, applySharedConflicts, bulkResolve, deleteConflicts, deviceOtherFits, isLineChange, keepOverwritten, markerRange, placeValue, removeLeftoverMarker, resolveConflict, sharedCopyConflict, valueHash, withoutMarkers, type DeviceOther } from './conflicts';
import { ConflictMarks } from './conflictmarks';
import { ConflictPanel } from './conflictview';
import type { ConflictPlace, MergeConflict } from './types';
import { ScriptEditor, type CutTies, type StepSide } from './editor';
import { UNDO_SKIPPED_MSG } from './undorebase';
import { formatRuntime, pageRules, paginate, Pagination, runtimeMinutes } from './paginate';
import { insertBefore, scriptWords, getScenes, moveSceneTo, SceneInfo } from './scenes';
import { cleanShortText, clipText, iso, stripInvisible } from './shorttext';
import { Sidebar } from './sidebar';
import { showText, writeStyle } from './domwrite';
import { Board } from './board';
import { fountainLeftOut, toFountain } from './fountain';
import { lastAccount, nameOfAccount, setAccountSource } from './accountkeys';
import { authorTag, noteAccount } from './identity';
import { openSettings, registerProjectSettings, registerSettingsSection, settingsAccountChanged, settingsWithoutCloud } from './settingsview';
import { addLibrary, listLibraries } from './libraries';
import { librarySection } from './libraryview';
import { zoteroSettingsSection } from './zoteroview';
import { hasDriveAccess, RefreshTimeout, wasSignedIn } from './cloud/auth';
import { cloudConfig } from './cloud/config';
import { NO_CLOUD } from './cloud/nocloud';
import { currentAccount, driveBaseKey, driveCacheKey, getDoc, onAccountChange } from './local/db';
import { DAMAGED_COPY, damagedFileText } from './neterror';
import { canRetry, downText, takenText, waitingText } from './statuswords';
import { ALL_FILES, AccessGate, errText, FileForbidden, FORBIDDEN_MSG, FORBIDDEN_NO_GATE_MSG, isForbidden, pickFolderChecked, tauriFolderIO } from './local/access';
import { addProjectCopy, copiesForRecords, deleteDeviceCopy, listDeviceCopies, putImageCopies, readDeviceCopy } from './local/devicecopies';
import { addVersion, deleteVersion, driveCopiesOf, driveCopy, listVersions, moveVersions, nameVersion, pruneAll, readVersionOrWhy, retryDriveCopy, retryNamedCopies, versionMeta, type AddResult, type VersionReason } from './local/versions';
import { connectivity, isNetworkError } from './local/connectivity';
import { VersionsDialog } from './versionsview';
import { parseFountain } from './fountain';
import { groupMarks } from './textmarks';
import { FdxError, fdxHeaderNote, fdxLeftOut, looksLikeFdx, parseFdx, toFdx } from './fdx';
import { ask, baseName, confirmOpenSize, downloadNow, downloadText, FileKind, fileText, holdSaves, isTauri, LargeFileDeclined, notify, openScript, pickSavePath, safeFileName, saveFile, setWindowTitle, writeText, type Prepared } from './fileio';
import { announce, OnceSaid, startAnnouncer, unannounce } from './announce';
import { blockNativeMenu, keepSelectionOnShiftMenu } from './nativemenu';
import { barPart, NoticeHost } from './noticehost';
import { isTitleKind, LINES_JOINED_MSG, NEWER_SHARE_MSG, newerBannerText, newerCopyAsk, NoticeQueue, OlderPending, olderNoticeText, sticky, strayLineScenes, strayLineText, UPDATE_URL, type Notice } from './notices';
import { APP_LEVEL, copyRev, nextRev, tooNewJson, withContentLevelJson, withWriteLevel, writeLevelOf } from './caps';
import { newerKeys, noteOpened, rememberNewer } from './newerseen';
import { printProject } from './print';
import { sampleBlocks } from './sample';
import { BeatBoard } from './beatboard';
import { beatsOfScene, scenesOfBeat } from './beatscenes';
import { holdsHere, NOW_READONLY, OTHER_PROJECT } from './askdelete';
import { removeScene, SCENE_GONE } from './removescene';
import type { CanvasLockInfo } from './canvasview';
import { Stripboard } from './stripboard';
import { openScheduleExport } from './schedulereport';
import { BudgetView } from './budgetview';
import { ShotView, SHOT_KEYS } from './shotview';
import { orphanMode, applyShotStep, deleteGoneScenesShots, type ShotStep } from './shots';
import { ResearchView, RESEARCH_KEYS } from './researchview';
import { finishCutRename } from './cutrename';
import { moveConsent } from './mt';
import { TranslationView, fillTextLangs } from './translationview';
import { translatedProject, TR_KEYS } from './translation';
import { CiteMarks, CITE_KEY } from './citeview';
import type { CiteFieldHost } from './textrefsview';
import { missingNotice, plainCiteText } from './textrefs';
import { AltsView } from './altsview';
import { ALT_KEYS } from './alts';
import { StashView } from './stashview';
import { BranchView } from './branchview';
import { SeasonView, seasonKindOf } from './seasonview';
import { seasonShows } from './season';
import { branchPlaces, rememberPlaces } from './branches';
import { addItem, STASH_KEYS, stashExportNote, TYPED_MSG, TYPED_TITLE, typedIntoStashed, withMarks, type MBlock } from './stash';
import { moveMarks } from './anchormove';
import { cutTies, DeletedShots, pointedTo } from './cutpaste';
import { MarkFollower } from './markfollow';
import { anchorCite, applyResearchStep, citeStyleOf, diffResearch, researchEntries, researchSkippedMsg, SCRIPT_UNDO_IN_RESEARCH_MSG, setCiteStyle } from './research';
import { ScriptNotes } from './scriptnotes';
import { showContextMenu } from './contextmenu';
import { teamReport } from './report';
import { buildOutline, outlineDocs, outlineText, readOutlinePrefs, type OutlinePrefs } from './outline';
import { buildTreatment, hasContent, readTreatmentPrefs, treatmentDocs, treatmentMissing, treatmentText, type TreatmentPrefs } from './treatment';
import { printPages } from './printpages';
import { saveTextFile } from './fileio';
import { applyEdit, applyRevStep, Revisions, revStep } from './revisions';
import { RevisionsView } from './revisionsview';
import { anotherProject, sameProjectStill } from './projectturn';
import { unlockPages, unlockScenes, type UnlockHost } from './unlock';
import { keepGuestCopy } from './local/guestcopy';
import { clearDrafts, goneDrafts, unsentDraft } from './thread';
import { UnsentKeeper } from './unsent';
import { UnsentStore } from './local/unsent';
import { keepGone, type LostEdit } from './goneedit';
import { onClash } from './livefield';
import { paperMarks } from './papermarks';
import { SamePlace } from './sameplace';
import { bothKnew, forgetWritten, onKnew, onWritingOver, onWrote } from './writingplace';
import { inPair, textDiff } from './textdiff';
import { revisionLook } from './revpalette';
import { lastPageNumber, lockedPagesQuestion, lockPages, pageLabel, pagesOf } from './pagelock';
import { isOmittedHeading, lockScenes } from './scenes';
import { workspaceStatus } from './workspacestatus';
import type { PrintOptions } from './print';
import { createExportDialog } from './exportdialog';
import { exportPaper, type ExportFormat, type ExportOptions, type PageRange } from './exportopts';
import { scriptText } from './scripttext';
import { TitlePageView, type TitleTab } from './titlepageview';
import { applyMetaStep, metaStep, type MetaStep, type MetaValues } from './titlepage';
import { pageRanges, pickedScenes, readSidesPrefs, sidesCharacters, sidesScenes, sidesLabel, sidesLayout, toggleCharacter, toggleScene, writeSidesPrefs, type SidesCharacter, type SidesPick } from './sides';
import { cleanPageLock, metaWithPid, newPid, STANDARD_GEOMETRY } from './types';
import { consentKey, memoKey, placeKey, projectIds, voicesKey } from './projectkey';
import { CloudController, TITLE_SEEN_MS, type CanvasLockWhy } from './cloud/controller';
import { ProjectsHub } from './hub';
import { addRecent, listedItself, moveRecent, recentFiles, removeRecent, TemplateId, templateProject } from './templates';
import { driveHas, FileDamaged, type DiscardResult, type UnsentDamaged, NewProjectTarget, noteCopiesSeen, onOlderVersionSaved, ProjectStore, startCopyLog, projectNameFromFile, sanitizeName, cutName, StaleOpen, storeDeviceOnly, locKeyOf } from './store';
import { MenuItem } from './contextmenu';
import { DriveFile, DriveGone, DriveTimeout, driveTrashFolder, mayBeDone, readDriveContent, restoreDriveProject, trashDriveProject } from './cloud/drive';
import { onSentToTrash, onTrashChange, onTrashNews, takeTrashNews, trashState } from './cloud/drivetrash';
import { SentToTrash, TrashBar, trashProject } from './trashbar';
import { BackCheck, NewsBar } from './drivenews';
import { merge3, notCarriedNotice, sameContent, takeLaterBranchLink } from './local/merge';
import { MergeFailed } from './mergefailed';
import { BibleView } from './bibleview';
import { SceneBreakdown } from './breakdown';
import { BreakdownMode } from './breakdownmarks';
import { applyBdStep, bdEntries, diffBd } from './breakdowntags';
import { breakdownCsv, breakdownDocs, breakdownSheets } from './breakdownreport';
import { NEXT_KEY, PREV_KEY, ScriptCheckPanel } from './scriptcheckview';
import { applyFix, ignoredKey, moveIgnored } from './scriptcheck';
import { linkSummary, linkTotal, moreScenesOf, relinkScene, revertRelink, sceneLinkCounts, type RelinkLog, type RelinkMode } from './scenelinks';
import { StatsDialog } from './statsview';
import { scriptStats } from './scriptstats';
import { syncQueue } from './local/syncqueue';
import { createScriptImport, IMPORT_KEY, IMPORT_ONLY } from './importcmd';
import { IMPORT_BUSY } from './importbusy';
import { afterRestore, endOfStart, frontWatcher, openNewWindow, reopenRoom, reopenWindows, startPlan, takeLaunch, tellTheme, type StartPlan } from './windows';
import { askFirst, beginStart, decided, endStart, heldUntilShown, inTurn, startOver } from './startcover';
import { installFileDrop } from './filedrop';
import { driveListing, readDriveVersion, trashDriveVersion, untrashDriveVersion, versionDelivery } from './cloud/driveversions';
import { localLockKey, lockApiFrom, lockBusFrom, NO_ANSWER, ProjectLocks } from './local/projectlock';
import { bigBackups } from './local/bigbackup';
import { asideUid, type BackupData, describe as describeBackup, KV, SessionKV, WindowBackups } from './local/backup';
import { aheadNote, BackupWriter, contentMissing, copiedNote, detachedMessage, guestSaveAsStep, keptNote, lostNote, neverJoined, OLDER_NOTE, OpenAttempts, type OpenedNote, ProjectOpener, saveAndLeave, saveAsStep, savedOrKept, sharedTell, UNJOINED, unjoinedCopyNote, unjoinedNote, unkeptMessage } from './opening';
import { Agreed, guardReload, lossText, mayLose, maySwitch, placedBefore, projectReplaced, unsavedQuestion, unsentNames, watchForms, WindowClosing } from './closing';
import { installLastWords } from './lastwords';
import { beatRelated, lineRelated, reveal, revealMenu, sceneRelated, setRelated, setRevealer, type RevealTarget } from './navigate';
import { findByName } from './bible';
import { chooseAction, promptText } from './promptdialog';
import { SpellCheck, SPELL_KEYS } from './spell/spellview';
import { refocusOnPress, trackFocusOrigin } from './spell/userfocus';
import { captureFocus, giveBack, noteFocus, openModal, releaseFocus, restoreFocus, type FocusReturn } from './focusreturn';
import { SCRIPT_LANGS, isScriptLang, scriptLang, setScriptLang, type ScriptLang } from './scriptlang';
import { registerSmartTypingCommands, smartTypingFor, smartTypingMenu } from './smarttypeprefs';
import { menuCommands, registeredCommand, registerCommand, registerCommands, registerCommandSource, withKeys, type Command } from './commands';
import { barCommands, keysFromText } from './barcommands';
import type { CommandPalette } from './palette';
import { captureErrors, closeRefused, shellMenu, startDesktopShell } from './desktopshell';
import { ScriptImages, sizeLabel } from './scriptimageview';
import { IMAGE_SIZES, keptImages } from './scriptimages';
import { notePictures } from './notedoc';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
};

// Look first (issue #81): the chosen theme and the line icons of the static markup.
// The error log (D-184): the page's errors from here on, kept on this device only.
captureErrors();
// Before anything can be said: the regions screen readers listen to (#598, D-211).
startAnnouncer();
if (isTauri()) blockNativeMenu();
/** The save error for screen readers (updateTitle). */
const saveError = new OnceSaid({ urgent: true });
initTheme((pref) => void tellTheme(isTauri(), pref));
applyIcons();

const ZOOM_KEY = 'aidraft.zoom';
const SPLIT_KEY = 'aidraft.split';

/** A narrow window starts with the scene panel closed (not stored) until the user opens it. */
let scenePanelNarrow = window.innerWidth < 900;

/** The bar of the Drive trash (#731): made with the store, asked for by the title before that. */
let trashBar: TrashBar | undefined;
let newsBar: NewsBar | undefined;
const state = {
  project: newProject(),
  /** Unsaved changes in a project that has no location yet (browser). */
  dirty: false,
  view: 'editor' as View,
  scenes: [] as SceneInfo[],
  pagination: null as Pagination | null,
  /** Estimated runtime in minutes – of standard pages, whatever the layout (D-148). */
  minutes: 0,
  caretIndex: 0,
  /** Beat Board shown next to the script. */
  split: false,
  /** The last editor change came from local typing (attributed to the current revision). */
  localEdit: false,
  /** The next refresh moves revision marks without attributing the change (a conflict marker removed). */
  noRevision: false,
  /** The story lines the scenes' views show (`linesSig`, D-132). */
  linesShown: '',
};

/** What the story lines are now (D-132) – a change makes the scenes' views follow. */
const linesSig = () => JSON.stringify(state.project.beatBoard.lanes);

// Versions of the project on this device (#176, D-121) – before any project is loaded.
/** Automatic versions: at most one per hour of writing; before merged changes at most every 10 min. */
const VERSION_HOURLY_MS = 60 * 60_000;
const VERSION_MERGE_MS = 10 * 60_000;
/** Largest file imported as a version (characters). */
const VERSION_IMPORT_MAX = 60 * 1024 * 1024;

const versionClock = {
  /** Key of an unsaved project (no location): one per loaded project. */
  mem: `mem:${uid()}`,
  /** Last local edit / automatic version / version before a merge (ms). */
  edited: 0,
  auto: Date.now(),
  merge: 0,
  /** The storage was full: said once per run. */
  fullSaid: false,
  reset() {
    this.mem = `mem:${uid()}`;
    this.edited = 0;
    this.auto = Date.now();
    this.merge = 0;
  },
};

// ------------------------------------------------------------------ components

/** Edits tracked when a new step started (#519), before the refresh: their marks / anchors still to send. */
let trackedEarly = false;
/** What was typed and waits for the refresh goes into the revision marks and the locked pages' anchors now. */
function trackTyped() {
  if (state.localEdit && revisions.track(editor.getBlocks(), !state.noRevision)) trackedEarly = true;
}
/** Marks went with the text of the edit being made (#790). */
let marksMoved = false;
/** … and stay on their words when the text around them is edited (#805). */
const markPlaces: MarkFollower = new MarkFollower({
  project: () => state.project,
  text: (id) => editor.getBlock(id)?.text,
  history: () => ({ at: editor.historyAt, from: editor.historyFrom }),
  senders: () => cloud.senders,
  caret: (id) => {
    const at = editor.selectionInfo();
    return at?.blockId === id && at.start === at.end ? at.start : undefined;
  },
});
const editor = new ScriptEditor($('#script'), {
  // A step a collaborator changed meanwhile is never half undone (#248, D-140): said, like the Beat Board.
  skipped: () => showNotice(UNDO_SKIPPED_MSG, 0),
  // Nothing to undo in the script, but a source deleted in Rešerše took citations of it (#520): its Zpět has it.
  nothingToUndo: () => {
    if (researchView.history.undoesCites) showNotice(SCRIPT_UNDO_IN_RESEARCH_MSG, 0);
  },
  // Capitals and typographic quotes while typing (#299); the quotes by the script's language.
  smartTyping: () => smartTypingFor(state.project),
  lockEnded: (why) => focusView.lockEnded(why),
  // Pictures of image paragraphs (#359, D-177).
  imageUrl: (src: string): string | null => scriptImageUi.urlOf(src),
  // Cue suggestions (#518): the Bible's characters too – its own and, in an episode, the season's (D-180).
  knownNames: () => state.project.bible.entities.flatMap((e) => (e.kind === 'character' ? [e.name, ...e.aliases] : [])),
  // A new step starts (#519): the edits not yet tracked (typing within the refresh's 200 ms) are tracked now, so
  // the locked pages' anchors they moved join their own step of Zpět; sent with the next refresh.
  beforeStep: () => {
    trackTyped();
    markPlaces.step();
  },
  // Text went to another paragraph (Enter, a join, a paste into the middle): the marks on it with it (#790), and its
  // revisions' marks (#793).
  textMoved: (move) => {
    let done = moveMarks(state.project, move);
    /** The places of the marks moved are for the texts of the step already. */
    const placed = (on?: { next: readonly Block[] }, texts = move.now) => {
      const next = on && new Map(on.next.map((b) => [b.id, b.text]));
      markPlaces.moved(done.placed, (id) => (next ?? texts).get(id));
    };
    placed();
    const rev = revisions.moveText(move, !state.noRevision);
    marksMoved ||= done.changed || rev.changed;
    return {
      undo: (on) => {
        marksMoved = done.back(state.project, on) || marksMoved;
        placed(on, move.was);
        marksMoved = rev.undo(on) || marksMoved;
      },
      redo: (on) => {
        done = moveMarks(state.project, move, on);
        placed(on);
        marksMoved = rev.redo(on) || done.changed || marksMoved;
      },
    };
  },
  // Paragraphs cut whole and pasted back are moved (#804, D-286): what is on them comes back with them.
  cutOut: (paras): CutTies =>
    cutTies(
      {
        project: () => state.project,
        revisions,
        shots: deletedShots,
        shotSide,
        marked: () => (marksMoved = true),
        shotsBack: () => showNotice('Záběry vložené scény jsou zpátky.', 0),
      },
      paras,
    ),
  pointedTo: (id) => pointedTo(state.project, id),
  // Formatting (#353): the bar follows the selection; Ctrl/⌘+Shift+A highlights with the last colour.
  format: () => notifyFormat(),
  highlightColor: () => getSetting('formatColor'),
  change: () => {
    state.localEdit = true;
    const places = markPlaces.edited(editor.replaying);
    scenesEdited();
    cloud.localEdit();
    setDirty(true);
    if (places) cloud.placesMoved();
    // The marks go to the others together with the text they are on, not a moment after it.
    if (marksMoved) cloud.sendSoon();
    marksMoved = false;
    scheduleRefresh();
  },
  caret: (type, index) => {
    // Another element: an empty one just left is an extra line now (#245) – checked again.
    if (index !== state.caretIndex) scriptCheck.refresh();
    state.caretIndex = index;
    updateTypeIndicator(type);
    sidebar.setActive(sceneAt(index));
    cloud.caret();
    breakdown.refresh();
    altsView.caret();
  },
  caretPlace: (index) => void (state.caretIndex = index),
});

// Image paragraphs (#359, D-177): inserting, their width, replacing and removing; the pictures the editor draws.
const scriptImageUi: ScriptImages = new ScriptImages({
  editor,
  images: () => state.project.scriptImages,
  project: () => state.project,
  addImages: (add) => void (state.project.scriptImages = { ...state.project.scriptImages, ...add }),
  readOnly: () => isReadOnly() || !!keyContext(document, null).modalOpen,
  notify: (msg) => showNotice(msg, 0),
  showScript: () => {
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
});

// Assignments, statuses and tasks (#348, D-174): made below the editor; the views read it lazily.
let workApp: WorkApp | undefined;
/** Chat, notifications, progress reports and writing reminders (#357, D-182). */
let chatApp: ChatApp | undefined;
/** What is written and not sent, kept in this device (#827, D-275). */
let unsentKeeper: UnsentKeeper | undefined;
/** What the open project is known by (#591, projectkey.ts): every key of what is kept per project is made from it. */
const openIds = () => projectIds(state.project, store.locKey, cloud.guestPidShown);
/** The colleague's shared project the last refresh knew of. */
let guestSeen: string | null = null;

// Najít a nahradit ve scénáři (#340, D-166): Ctrl/⌘+F, Ctrl+H (⌘+⌥+F), F3 where the script is on screen.
const findBar = new FindBar({
  editor,
  mount: $('#editor-view'),
  available: () => {
    const c = keyContext(document, null);
    return scriptOnScreen(layoutOf(state.view, state.split)) && !c.hubOpen && !c.modalOpen;
  },
  shown: () => scriptOnScreen(layoutOf(state.view, state.split)),
  // Nahradit vše in passes (one place per element each): the revision marks see each place, not the stretch.
  replaced: () => {
    if (revisions.track(editor.getBlocks(), !state.noRevision)) setDirty(true);
  },
  // Zpět / Znovu of a replacement give its elements' revision marks back exactly (not the undone text as new).
  revisions: {
    marks: () => state.project.revisions.marks,
    track: () => {
      if (revisions.here(() => revisions.track(editor.getBlocks(), !state.noRevision))) setDirty(true);
    },
    changed: () => {
      revisions.changedHere();
      setDirty(true);
      revisions.paint();
    },
  },
  canEdit: () => !isReadOnly(),
  mac: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent),
});

// Footnotes in the script (#359, D-177): inserted from the palette, the format bar and the script's menu; a
// click on a mark opens its bubble.
const footnotes = new FootnoteBubble({
  editor,
  lang: () => scriptLang(state.project),
  readOnly: () => isReadOnly() || !!keyContext(document, null).modalOpen,
  notify: (msg) => showNotice(msg, 0),
  showScript: () => {
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  // After the collaborator's change is applied whole (the footnotes are read with the script).
  lost: (...a) => {
    const p = state.project;
    setTimeout(() => state.project === p && lostEdit(...a), 0);
  },
});
$('#script').addEventListener('click', (e) => {
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) footnotes.click(e.target, e.clientX);
});

// Formátování textu (#353, D-175): the bar at the bottom of the script (or a bubble over the selection).
new FormatBar({
  editor,
  mount: $('#editor-view'),
  shown: () => scriptOnScreen(layoutOf(state.view, state.split)),
  canEdit: () => !isReadOnly(),
  mac: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent),
  footnote: () => footnotes.insert(),
});

const sidebar = new Sidebar($('#sidebar'), {
  onScreen: () => !$('#sidebar').hidden && !document.body.classList.contains('sidebar-hidden'),
  workMenus: (id) => workApp?.sceneMenus(id) ?? [],
  workChips: (id) => workApp?.sceneChips(id) ?? null,
  workWords: (id) => workApp?.sceneWords(id) ?? '',
  workFilters: () => workApp?.sceneFilters() ?? [],
  workPasses: (id, f) => workApp?.scenePasses(id, f) ?? true,
  select: (id) => {
    openSceneEnd(id);
  },
  move: (id, target, after) => moveSceneBy(id, target, after),
  remove: (id) => void removeSceneById(id),
  readOnly: () => isReadOnly(),
  insert: (beforeId) => insertSceneBefore(beforeId),
  stashMenu: (sid) => stashSceneMenu(sid),
  beatsOf: (sid) => {
    const board = state.project.beatBoard;
    return beatsOfScene(board, sid).map((b) => {
      // A card in another line than this scene (its main one, D-132): shown, never forced.
      // Only under its main scene – the further ones (D-112) don't count, as the menu's alignment.
      const off = b.sceneId === sid && sceneLineMismatch(board, b, state.scenes) ? board.lanes.find((l) => l.id === b.laneId) : undefined;
      return { id: b.id, title: b.title, ...(off ? { line: off.name || 'Linka' } : {}) };
    });
  },
  // Putting a card and its scene in one line (D-132), in the history the ↶ of this layout reaches: the
  // Beat Board – the card goes to the scene's line; elsewhere – the scene gets the card's line.
  lineFix: (sid) => {
    const board = state.project.beatBoard;
    const layout = layoutOf(state.view, state.split);
    const byCard = historyOwner(layout) === 'beatBoard';
    const items: MenuItem[] = [];
    for (const b of board.beats) {
      if (b.sceneId !== sid) continue;
      const line = sceneLineMismatch(board, b, state.scenes);
      const own = board.lanes.find((l) => l.id === b.laneId);
      if (!line || !own) continue;
      const title = b.title.trim() || 'Kartička bez názvu';
      items.push(
        byCard
          ? { label: `Dát kartičku „${title}“ do linky „${line.name || 'Linka'}“`, action: () => beatBoard.putInLine(b.id, line.id) }
          : { label: `Dát scéně linku „${own.name || 'Linka'}“ (kartička „${title}“)`, action: () => setSceneLine(sid, sceneKey(own)) },
      );
    }
    return items.length ? [{ separator: true, label: '' }, ...items] : [];
  },
  openBeat: (id) => {
    showView('beats');
    beatBoard.revealBeat(id);
  },
  // The scene's plot line from the panel of scenes (#195): the same write as the Nástěnka's chips.
  plotLine: (id, color) => setSceneLine(id, color),
});

/** A scene's line (its key; undefined = none): one step of the script's history (#195, D-132). */
function setSceneLine(id: string, color: string | undefined): boolean {
  if (refused()) return false;
  editor.setMeta(id, { color }, 'step');
  setDirty(true);
  refresh(); // (the Nástěnka too)
  return true;
}

const board = new Board($('#board-view'), {
  remove: (id) => void removeSceneById(id),
  readOnly: () => isReadOnly(),
  insert: (beforeId) => insertSceneBefore(beforeId),
  open: (id) => {
    openSceneEnd(id);
  },
  move: (id, target, after) => moveSceneBy(id, target, after),
  synopsis: (id, text) => {
    if (refused()) return;
    editor.setMeta(id, { synopsis: text }, 'typing'); // Zpět on the Nástěnka undoes it (#193)
    setDirty(true);
    scheduleRefresh();
  },
  color: (id, color) => {
    if (refused()) return;
    editor.setMeta(id, { color }, 'step');
    setDirty(true);
    refresh();
  },
  // The story lines are one list (D-132): the legend changes the Beat Board's lines – one step of its
  // history each (said with „Zpět“ here); the legend's ids are the lines' scene keys.
  renamePlotLine: (id, name) => {
    if (refused()) return;
    const lane = laneOf(state.project.beatBoard.lanes, id);
    const clean = stripInvisible(name); // D-120
    const renamed = () => {
      if (!lane || lane.name === clean) return false;
      lane.name = clean;
      return true;
    };
    if (!lane) return;
    // Typing the name on: one step while nothing else came in between (G4) – „Zpět“ gives the whole name back.
    const r = renaming;
    const join = !!r && r.id === lane.id && Date.now() - r.at < 3000 && beatBoard.undoMark() === r.mark;
    if (!beatBoard.lineEdit(renamed, `line-name:${lane.id}`, join)) return;
    const mark = beatBoard.undoMark();
    renaming = { id: lane.id, mark, at: Date.now() };
    // Said once the typing pauses (never on every key – a screen reader would read each).
    clearTimeout(renameNoticeTimer);
    renameNoticeTimer = window.setTimeout(() => board.lineNotice(`Linka přejmenována na „${lane.name || 'Linka'}“.`, undoLines(mark)), 800);
  },
  addPlotLine: () => {
    if (refused()) return '';
    let key = '';
    beatBoard.lineEdit((b) => {
      const l = addLane(b, 'Nová linka');
      key = sceneKey(l);
      return true;
    });
    if (!key) return '';
    refresh();
    board.lineNotice('Přidána linka „Nová linka“.', undoLines(beatBoard.undoMark()));
    return key;
  },
  removePlotLine: (id, anchor) => {
    if (refused()) return;
    const lane = laneOf(state.project.beatBoard.lanes, id);
    if (!lane) return;
    const name = lane.name || 'Linka';
    const done = (ok: boolean) => {
      // Refused on the Beat Board (a collaborator changed the line since the menu opened, #575): said here.
      if (!ok) return board.lineNotice(`Linka „${name}“ se nesmazala – kolega mezitím změnil její obsah nebo cílovou linku. Zkuste to znovu.`);
      refresh();
      board.lineNotice(`Linka „${name}“ smazána.`, undoLines(beatBoard.undoMark()));
    };
    // Something in the line: where its cards and scenes go (the Beat Board's menu); empty: deleted at once.
    const items = beatBoard.lineDeleteMenu(lane.id, () => {}); // refused: `done` says it, once
    if (!items) return done(beatBoard.deleteLine(lane.id));
    const r = anchor.getBoundingClientRect();
    showContextMenu(
      r.left,
      r.bottom + 4,
      // Gone = no line has its id any more (moved, it is an alias of the target – laneOf would find that).
      items.map((it) =>
        it.action
          ? {
              ...it,
              action: () => {
                const there = () => state.project.beatBoard.lanes.some((l) => l.id === lane.id);
                // While the menu was open: read-only, or a collaborator deleted the line – no step to take back.
                if (isReadOnly()) return refusedLate();
                if (!there()) return board.lineNotice(`Linku „${name}“ mezitím smazal kolega.`);
                it.action!();
                done(!there());
              },
            }
          : it,
      ),
      { opener: anchor },
    );
  },
  // A line's menu in the legend (#193): the line on the Beat Board, its scenes and cards (the legend's id
  // is the line's scene key).
  lineMenu: (key) => {
    const lane = laneOf(state.project.beatBoard.lanes, key);
    return lane ? revealMenu({ kind: 'line', id: lane.id }, ['board']) : [];
  },
  setPlotLineColor: (id, color) => {
    if (refused()) return;
    const lane = laneOf(state.project.beatBoard.lanes, id);
    if (!lane || lane.color === color) return;
    const recoloured = () => {
      lane.color = color;
      return true;
    };
    if (!beatBoard.lineEdit(recoloured)) return;
    refresh();
    board.lineNotice(`Barva linky „${lane.name || 'Linka'}“ změněna.`, undoLines(beatBoard.undoMark()));
  },
});

/** The name of a line being typed on the Nástěnka (its step, see renamePlotLine). */
let renaming: { id: string; mark: object | undefined; at: number } | null = null;
let renameNoticeTimer = 0;

/**
 * „Zpět“ of a change of the lines made on the Nástěnka: its step of the Beat Board's history (D-132) – only
 * while it still is the last one (G4: never another change made since, e.g. on the Beat Board).
 */
function undoLines(mark: object | undefined) {
  return () => {
    if (refused()) return;
    if (!beatBoard.undoStep(mark)) {
      board.lineNotice('Mezitím přibyla jiná změna Beat Boardu – tuto vraťte na Beat Boardu (↶).');
      return;
    }
    renaming = null;
    refresh();
  };
}

/**
 * Citations of research sources in the text of cards and Bible entries (#286, D-194): the research is read
 * live; „Otevřít zdroj“ goes through the switcher (an unsaved edit is asked about first – D-088).
 */
const textCiteHost: CiteFieldHost = {
  project: () => state.project,
  readOnly: () => isReadOnly(),
  say: (t) => showNotice(t, 0),
  openRef: (id) =>
    void switchWorkspace('research').then(() => {
      if (state.view === 'research') researchView.focusRef(id);
    }),
  openResearch: () => void switchWorkspace('research'),
};

const beatBoard = new BeatBoard($('#beat-view'), {
  // Characters and places tag cards (#256): read live, so a Bible edit shows when the board is drawn.
  entities: () => state.project.bible.entities,
  cites: () => textCiteHost,
  conflicts: () => state.project.mergeConflicts,
  workUi: () => workApp?.ui,
  lost: lostEdit,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    refreshSceneCards();
    // A season's „Série · x/y scénářů“ counts its columns: an episode added or removed shows at once (#489).
    seasonView.boardChanged();
    // The lines changed (one list, D-132): the scenes' views follow – the Nástěnka, the panel of scenes,
    // the plan, the breakdown (the scenes' line keys are worked out again in refresh).
    if (linesSig() !== state.linesShown) scheduleRefresh();
  },
  openScene: (id) => {
    if (!state.split) showView('editor');
    focusSceneEnd(id);
  },
  exportTeam: () => void cmdExportTeam(),
  exportOutline: () => cmdOutline(),
  exportTreatment: () => cmdTreatment(),
  toggleSplit: () => setSplit(!state.split),
  // "Vytvořit scénu" from a beat: a new scene heading (synopsis = the beat) at the matching place in the script.
  createScene: (beat) => {
    const blocks = editor.getBlocks();
    const at = sceneInsertIndex(state.project.beatBoard, beat, getScenes(blocks), blocks.length);
    const id = uid();
    // Citations as readable text (#286, D-194): a scene's synopsis has no citation marks.
    const synopsis = [beat.title, plainCiteText(state.project, beat.text)].filter(Boolean).join(' – ');
    const heading: Block = { id, type: 'scene', text: '', ...(synopsis ? { synopsis } : {}) };
    editor.replaceBlocks([...blocks.slice(0, at), heading, { id: uid(), type: 'action', text: '' }, ...blocks.slice(at)]);
    refresh();
    return id;
  },
  // „Dát scéně linku kartičky“ (D-132): a step of the script's history – „Zpět“ on the Beat Board undoes it.
  // Its „Zpět“ puts the scene's line back – only while the scene still has the one given (G4: never the
  // script's last step, which may be typing done since).
  sceneLine: (sceneId, key) => {
    const was = editor.getBlocks().find((b) => b.id === sceneId)?.color;
    if (!setSceneLine(sceneId, key)) return null;
    return () => {
      if (editor.getBlocks().find((b) => b.id === sceneId)?.color === key) setSceneLine(sceneId, was);
    };
  },
}, $('#ctx-beats'));

/** The panel of scenes shows the cards of each scene (D-112): re-rendered only when that changes. */
let sceneCardsSig = '';
function refreshSceneCards() {
  const b = state.project.beatBoard;
  const sig = JSON.stringify(b.beats.map((x) => [x.id, x.title, x.start, x.laneId, scenesOfBeat(b, x)]).filter((x) => (x[4] as string[]).length));
  if (sig === sceneCardsSig) return;
  sceneCardsSig = sig;
  sidebar.refresh();
}

const scriptNotes = new ScriptNotes({
  editor,
  paperWrap: $('#paper-box'),
  panel: $('#notes-panel'),
  project: () => state.project,
  lost: lostEdit,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  showPanel: (open) => {
    $('#notes-panel').hidden = !open;
    $('#btn-notes').setAttribute('aria-pressed', String(open));
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  count: (n) => {
    const badge = $('#notes-count');
    badge.textContent = String(n);
    badge.hidden = n === 0;
  },
});

const revisions = new Revisions({
  editor,
  paperWrap: $('#paper-box'),
  project: () => state.project,
  change: () => revChanged(),
});

/** The marks beside the script (#724): drawn again when the paper changed without an edit (papermarks.ts). */
const paper = paperMarks(
  $('#paper-box'),
  $('#script'),
  () => {
    if (!state.localEdit) editor.measureNotes(); // (first: it moves the paragraphs)
    scriptNotes.layout();
    revisions.paintAsterisks();
    citeMarks.refresh();
    bdMode.refresh();
    altsView.refresh();
    cloud.layout();
  },
  () => state.localEdit,
);

/** The revisions or locked pages changed (#345): drawn, saved and sent. */
function revChanged() {
  setDirty(true);
  scheduleAutosave();
  refresh();
  updateRevisionButton();
}

/**
 * A change of the revisions or locked pages (#345, D-169): one step of the script's Zpět / Znovu (the
 * script stays); changed meanwhile by a collaborator = skipped, said (D-140). `ids`: elements whose marks change.
 */
function revStepRun(ids: string[] | 'all', f: () => void): boolean {
  if (refused()) return false;
  refresh(); // typing not yet tracked goes into its own step first
  const step = revisions.here(() => revStep(state.project, ids, f));
  if (!step) return false;
  const run = (dir: 'undo' | 'redo') => {
    if (revisions.here(() => applyRevStep(state.project, step, dir)) === 'skipped') showNotice(UNDO_SKIPPED_MSG, 0);
    else revChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  revChanged();
  return true;
}

/** „Označit jako revidované“ / „Zrušit označení revize“ (#345) on the selected text (a bare caret = its element). */
function markRevised(on: boolean) {
  if (refused()) return;
  const spans = editor.selectionSpans();
  if (!spans.length) {
    showNotice('Nejdřív klikněte do řádku nebo označte text ve scénáři.', 0);
    return;
  }
  const done = revStepRun(
    spans.map((x) => x.blockId),
    () => void revisions.markSpans(spans, on),
  );
  if (done && on) {
    const cur = revisions.currentRevision();
    showNotice(`Označeno jako revidované: ${revisionLook(state.project.revisions, cur).name}.`, 0);
  }
}

/** Locks the pages as they are now (#345). */
function lockPagesNow() {
  if (!editor.getBlocks().some((b) => b.text.trim())) return void showNotice('Scénář je prázdný – zatím není co zamknout.', 0);
  revStepRun([], () => {
    const blocks = editor.getBlocks();
    const lock = lockPages(blocks, pagesOf({ ...state.project, pageLock: undefined }, blocks));
    if (lock) state.project.pageLock = lock;
  });
  if (state.project.pageLock) showNotice('Strany jsou zamčené – nový text přeteče na strany 12A, 12B …', 0);
}

/** Unlocks the pages after a confirmation (#345). */
async function unlockPagesNow() {
  if (!state.project.pageLock || refused()) return;
  await unlockPages(unlockHost, (f) => revStepRun([], f));
}
const unlockHost: UnlockHost = { project: () => state.project, readOnly: () => isReadOnly(), say: (t) => showNotice(t, 0), refusedLate: () => refusedLate() };

const MARK_REVISED_KEY = 'Ctrl+Shift+U';
const revisionsView = new RevisionsView({
  project: () => state.project,
  revisions,
  step: (f) => revStepRun('all', f),
  readOnly: () => isReadOnly(),
  lockPages: () => lockPagesNow(),
  unlockPages: () => unlockPagesNow(),
  markKeys: MARK_REVISED_KEY,
  changed: () => updateRevisionButton(),
});

const isReadOnly = () => document.body.classList.contains('read-only');
/** A change asked for while the project is read-only: refused (the bar shown when another window edits it). */
function refused(): boolean {
  if (!isReadOnly()) return false;
  if (store.readOnly) flashLockBanner();
  return true;
}

/** A text written into an item a collaborator deleted meanwhile (#571, #572): into „Konflikty sloučení“, and said. */
function lostEdit(...a: Parameters<LostEdit>) {
  keepGone(
    {
      project: () => state.project,
      change: () => {
        setDirty(true);
        scheduleAutosave();
        conflictPanel.refresh();
      },
      readOnly: isReadOnly,
      say: (t) => showNotice(t, 0),
    },
    ...a,
  );
}

/** Characters of the other version in a message (these fields are names, much shorter). */
const OTHER_SHOWN = 500;
// The same place written here and by a collaborator while the field was open (#679): theirs is never lost silently.
/** The value of a place: the script's own (a synopsis, a footnote) are in the editor first, in the project a moment later. */
const valueNow = (place: ConflictPlace) =>
  placeValue(place.col === 'blocks' ? { ...state.project, blocks: [editor.getBlock(place.item)].filter((b) => b !== undefined) } : place.col === 'footnote' ? { ...state.project, textMarks: editor.getTextMarks() } : state.project, place);
onClash({
  value: valueNow,
  keep: ({ place, kept, other, instead }) => {
    // Read-only since the text was begun: nothing is saved, the project has theirs.
    if (isReadOnly()) {
      if (instead) return; // told already; the value itself was saved while written
      const at = Math.max(0, textDiff(kept, other).p - 100);
      const from = inPair(kept, at) ? at - 1 : at; // where the two differ, not the start of a long text
      return showNotice(`Projekt je teď jen pro čtení, váš text se neuložil: „${from ? '…' : ''}${iso(clipText(kept.slice(from), OTHER_SHOWN))}“`, 0, 0, undefined, undefined, true);
    }
    if (!place) {
      // Not an item of the conflict list (a colour's name, a link's label): said with their version.
      return showNotice(`Totéž pole mezitím změnil kolega. Zůstala vaše verze, jeho byla: „${iso(clipText(other, OTHER_SHOWN)) || '(prázdné)'}“`, 0, 0, undefined, undefined, true);
    }
    if (!keepOverwritten(state.project, place, kept, other, instead)) {
      if (kept !== other) sameplace.again(place); // the same two values met once more: their record is there still
      return;
    }
    setDirty(true);
    scheduleAutosave();
    conflictPanel.refresh();
    if (!instead) sameplace.look(place);
  },
});
/** Two people writing at one place at once: said once, when it is over (#695). */
const sameplace = new SamePlace({
  project: () => state.project,
  value: valueNow,
  readOnly: isReadOnly,
  changed: () => {
    setDirty(true);
    scheduleAutosave();
    conflictPanel.refresh();
  },
  say: (text) => !isReadOnly() && showNotice(text, 1),
  knew: bothKnew,
  left: () => cloud.session?.leftWritings() ?? { clients: [], at: [] },
  looked: (clients) => cloud.session?.leftSeen(clients),
  ordinary: (place, version, has) => cloud.session?.takenOut(place, version, has) ?? false,
  decided: (place) => cloud.session?.decidedAt(place),
  behind: () => cloud.unread,
  now: () => Date.now(),
  later: (f, ms) => {
    const t = window.setTimeout(f, ms);
    return () => clearTimeout(t);
  },
});
onWrote((place, value, was) => sameplace.typed(place, value, was));
onWritingOver((id) => sameplace.isOver(id));
onKnew((id, place, text) => cloud.session?.knew(id, place, text) ?? false);

/** The cards and notes (`draftKey`) a collaborator deleted – never those deleted here (comments being written to them). */
const remoteGone = new Set<string>();
const draftItem = (key: string) => ({ col: key.startsWith('beat:') ? 'beats' : 'notes', id: key.slice(key.indexOf(':') + 1) });
const draftItemThere = (key: string) => {
  const { col, id } = draftItem(key);
  return (col === 'beats' ? state.project.beatBoard.beats : state.project.notes).some((x) => x.id === id);
};

const discussed = (p: Project) => new Set([...p.beatBoard.beats.map((b) => `beat:${b.id}`), ...p.notes.map((n) => `note:${n.id}`)]);
/** What was there before the project shown was replaced by a newer version of it, and is not any more. */
function followGone(had: Set<string>) {
  const pr = state.project;
  const has = discussed(pr);
  for (const key of had) if (!has.has(key)) remoteGone.add(key);
  for (const key of has) remoteGone.delete(key); // brought back
  if (remoteGone.size) setTimeout(() => state.project === pr && keepGoneDrafts(), 0);
}

/**
 * Comments being written to a card or a note a collaborator deleted: offered to the user only (#827) – they were never
 * sent, so not in the project's conflicts. One still written in waits for its field to be left.
 */
function keepGoneDrafts() {
  unsentKeeper?.gone(goneDrafts((key) => !remoteGone.has(key) || draftItemThere(key)));
}

document.addEventListener('focusout', (e) => {
  if (remoteGone.size && e.target instanceof Element && e.target.closest('.thread-form')) setTimeout(keepGoneDrafts, 0);
});

/** Taken before a question, a name or a choice of a file: whether its answer still holds (#775). */
const holds = () => holdsHere((t) => (t === NOW_READONLY ? refusedLate() : showNotice(t, 0)), () => isReadOnly());

/** Read-only since a question was asked (or a menu opened): nothing is done, and it is said why. */
function refusedLate() {
  if (store.readOnly) flashLockBanner();
  else showNotice(NOW_READONLY, 0);
}

const bibleView = new BibleView($('#bible-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    breakdown.refresh(true);
    scriptCheck.refresh();
  },
  // Through the common reveal (#193): unsaved changes of the entry are asked about first (D-088).
  openScene: (id) => reveal({ kind: 'scene', id }, 'editor'),
  readOnly: isReadOnly,
  // Through the switcher: an unsaved edit of the entry is asked about first (D-088).
  openResearchNote: (id) =>
    void switchWorkspace('research').then(() => {
      if (state.view === 'research') researchView.focusNote(id);
    }),
  cites: () => textCiteHost,
  lost: lostEdit,
}, $('#ctx-bible'));

const stripboard = new Stripboard($('#schedule-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  openScene: (id) => openSceneEnd(id),
  readOnly: isReadOnly,
  say: (t) => {
    showNotice(t, 0);
    conflictPanel.refresh(); // (the text went into the list of conflicts)
  },
  // (One of a kind: the next Zpět replaces it.)
  stepped: (t) => showNotice(t, 0, 0, undefined, undefined, false, false, 'schedule-step'),
  exportPdf: (dayId) => exportSchedulePdf(dayId),
}, $('#ctx-schedule'));

/** The shooting schedule as PDF (its own button, Ctrl+P in the Natáčení, File → Export – D-087). */
function exportSchedulePdf(dayId?: string) {
  refresh();
  openScheduleExport(
    () => {
      // Without conflict markers (D-063) – the scenes' descriptions too.
      const out = withoutMarkers(currentProject());
      return { project: out, scenes: getScenes(out.blocks, out.sceneLock, out.beatBoard.lanes) };
    },
    (m) => void notify(m),
    dayId,
  );
}

const budgetView = new BudgetView($('#budget-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
  },
  readOnly: isReadOnly,
  openInBible: (id) => {
    void openBibleEntry(id);
  },
  openSchedule: () => showView('schedule'),
  lost: lostEdit,
}, $('#ctx-budget'));

// Shot list and storyboard (#271, D-144): its own history of Zpět / Znovu.
const shotView = new ShotView($('#shots-view'), {
  lost: lostEdit,
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    updateWorkspaceStatus();
    breakdown.refresh(true);
  },
  readOnly: isReadOnly,
  skipped: () => showNotice(UNDO_SKIPPED_MSG, 0),
  openScene: (id) => {
    showView('editor');
    if (editor.getBlocks().some((b) => b.id === id)) editor.focusBlock(id);
  },
  say: (t) => showNotice(t, 0),
}, $('#ctx-shots'));

// Research notes, sources and citations (#284, D-149): the Rešerše workspace has its own history of
// Zpět / Znovu; citations in the script are steps of the script's history (the script stays as it is).
const researchView = new ResearchView($('#research-view'), {
  lost: lostEdit,
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => researchChanged(),
  readOnly: isReadOnly,
  skipped: () => showNotice(researchSkippedMsg(!!openIds().share, 'research'), 0),
  say: (t) => showNotice(t, 0),
  openScene: (id) => reveal({ kind: 'scene', id }, 'editor'),
  openEntity: (id) => {
    void openBibleEntry(id);
  },
  openBeat: (id) => reveal({ kind: 'beat', id }, 'beats'),
  openCite: (c) => {
    showView('editor');
    const at = anchorCite(editor.blockEl(c.blockId)?.textContent ?? '', c);
    if (at) editor.selectRange(c.blockId, at.start, at.end);
  },
  // Visited notes and the README read are kept per project on the device (D-176).
  projectKey: () => memoKey(openIds()),
  shared: () => !!openIds().share,
  showWorkspace: () => switchWorkspace('research'),
  // Pictures in notes (#352 part B): the project's pictures, one map with the script's (D-177).
  images: () => state.project.scriptImages,
  addImages: (add) => void (state.project.scriptImages = { ...state.project.scriptImages, ...add }),
}, $('#ctx-research'));

// Translation mode (#360, D-181): the Překlad workspace, the original and its translation side by side; its own
// history of Zpět / Znovu. The text chosen in the export dialog (a translation's language, '' = the original).
let exportTextLang = '';
const translationView = new TranslationView($('#translation-view'), {
  project: () => state.project,
  scenes: () => state.scenes,
  change: () => {
    setDirty(true);
    scheduleAutosave();
    updateWorkspaceStatus();
  },
  status: () => updateWorkspaceStatus(),
  readOnly: isReadOnly,
  skipped: () => showNotice(UNDO_SKIPPED_MSG, 0),
  say: (t) => showNotice(t, 0),
  sourceLang: () => scriptLang(state.project),
  openBlock: (id) => {
    showView('editor');
    if (editor.blockEl(id)) editor.focusBlock(id);
  },
  exportTranslation: (l) => {
    exportTextLang = l;
    cmdExport();
  },
  // The consent to machine translation is kept per project on the device (D-196).
  projectKey: () => consentKey(openIds()),
}, $('#ctx-translation'));

/** Research changed (a note, a source, a citation): drawn, saved and sent. */
function researchChanged() {
  setDirty(true);
  scheduleAutosave();
  updateWorkspaceStatus();
  citeMarks.refresh();
  researchView.refresh();
  bibleView.refresh();
}

/**
 * A change of the research made from the script (a citation, the style in the print dialog): one step of the
 * script's Zpět / Znovu (the script stays); changed meanwhile by a collaborator = skipped, said (D-140).
 */
function citeStep(f: (p: Project) => boolean): boolean {
  if (refused()) return false;
  refresh(); // typing not yet tracked goes into its own step first
  const before = researchEntries(state.project);
  if (!f(state.project)) return false;
  const step = diffResearch(before, researchEntries(state.project));
  if (!step) return false;
  const run = (dir: 'undo' | 'redo') => {
    // Changed meanwhile: by a colleague only in a shared project – else by Rešerše (#486).
    if (!applyResearchStep(state.project, step, dir)) showNotice(researchSkippedMsg(!!openIds().share, 'script'), 0);
    else researchChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  researchChanged();
  return true;
}

const citeMarks = new CiteMarks({
  editor,
  paperWrap: $('#paper-box'),
  project: () => state.project,
  readOnly: isReadOnly,
  step: (f) => citeStep(f),
  say: (t) => showNotice(t, 0),
  openRef: (id) => {
    showView('research');
    researchView.focusRef(id);
  },
  openResearch: () => void switchWorkspace('research'),
});

/**
 * A change of the scene breakdown (#349, D-171: marks, items, categories, merging) made in the script or its
 * panel: one step of the script's Zpět / Znovu (the script stays); changed meanwhile by a collaborator =
 * skipped, said (D-140).
 */
function bdStep(f: (p: Project) => boolean): boolean {
  if (refused()) return false;
  refresh(); // typing not yet tracked goes into its own step first
  const before = bdEntries(state.project);
  if (!f(state.project)) return false;
  const step = diffBd(before, bdEntries(state.project));
  if (!step) return false;
  const run = (dir: 'undo' | 'redo') => {
    if (!applyBdStep(state.project, step, dir)) showNotice(UNDO_SKIPPED_MSG, 0);
    else bdChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  bdChanged();
  return true;
}

function bdChanged() {
  setDirty(true);
  scheduleAutosave();
  bdMode.refresh();
  breakdown.refresh(true);
  bibleView.refresh();
}

// The breakdown mode in the script (#349): category keys, coloured marks; no global shortcut (panel, palette).
const bdMode: BreakdownMode = new BreakdownMode({
  editor,
  project: () => state.project,
  scenes: () => state.scenes,
  readOnly: isReadOnly,
  step: (f) => bdStep(f),
  say: (t) => showNotice(t, 0),
  modeChanged: (on) => {
    if (on && !breakdown.isOpen) breakdown.open(true);
    else breakdown.refresh(true);
  },
  panelOpen: () => breakdown.isOpen,
});

/** The breakdown sheet (#349): PDF or CSV of a scene or of the whole script. */
async function exportBreakdownSheet(kind: 'pdf' | 'csv', sceneId: string | null) {
  try {
    refresh();
    const out = withoutMarkers(currentProject()); // exported without conflict markers (D-063)
    const sheets = breakdownSheets(out, getScenes(out.blocks, out.sceneLock, out.beatBoard.lanes), sceneId);
    if (!sheets.length) return void notify('Scénář nemá žádnou scénu k rozpisu.');
    const title = out.meta.title || 'Bez názvu';
    if (kind === 'csv') {
      await saveTextFile(`${title.replace(/[\\/:*?"<>|]/g, '')} – rozpis scén.csv`, breakdownCsv(sheets), { name: 'CSV (Excel)', extensions: ['csv'] });
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
    await printPages(breakdownDocs(title, sheets), { paper: out.pageSize === 'letter' ? 'letter' : 'a4', orientation: 'portrait', footer: `${title} · Rozpis scén`, created: new Date() });
  } catch (err) {
    void notify(`Export se nezdařil.\n${errMsg(err)}`);
  }
}

// Paragraph alternates (#346, D-172): margin marks and the Alternativy panel; steps of the script's Zpět / Znovu.
const altsView: AltsView = new AltsView($('#alts-panel'), {
  twinOf: (id) => cloud.altTwin(id),
  editor,
  paperWrap: $('#paper-box'),
  project: () => state.project,
  scenes: () => state.scenes,
  refused,
  readOnly: isReadOnly,
  sync: () => refresh(),
  changed: () => {
    setDirty(true);
    scheduleAutosave();
    altsView.refresh();
  },
  say: (t) => showNotice(t, 0),
  caretBlockId: () => editor.blockIdAt(state.caretIndex) ?? null,
  showPanel: (open) => {
    $('#alts-panel').hidden = !open;
    $('#btn-alts').setAttribute('aria-pressed', String(open));
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open && scriptCheck.isOpen) scriptCheck.open(false);
    if (open && conflictPanel.isOpen) conflictPanel.open(false);
    if (open && spell.isOpen) spell.open(false);
    if (open && stashView?.isOpen) stashView.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  restoreCaret: () => void (scriptOnScreen(layoutOf(state.view, state.split)) && editor.restoreCaret()),
  showScript: () => void (scriptOnScreen(layoutOf(state.view, state.split)) || showView('editor')),
});

// The stash and omitted scenes (#355, D-173): the Odkladiště panel; its moves are steps of the script's Zpět / Znovu.
const stashView: StashView = new StashView($('#stash-panel'), {
  lost: lostEdit,
  editor,
  project: () => state.project,
  revisions: { stashed: (x) => revisions.stashed(x), caughtUp: (ids, blocks) => revisions.caughtUp(ids, blocks) },
  marked: () => void (marksMoved = true),
  refused,
  readOnly: isReadOnly,
  sync: () => refresh(),
  changed: () => {
    setDirty(true);
    scheduleAutosave();
    stashView.refresh();
  },
  say: (t) => showNotice(t, 0),
  showPanel: (open) => {
    $('#stash-panel').hidden = !open;
    $('#btn-stash').setAttribute('aria-pressed', String(open));
    for (const x of [breakdown, scriptCheck, conflictPanel, spell, altsView]) if (open && x.isOpen) x.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  restoreCaret: () => void (scriptOnScreen(layoutOf(state.view, state.split)) && editor.restoreCaret()),
  showScript: () => void (scriptOnScreen(layoutOf(state.view, state.split)) || showView('editor')),
  smartTyping: () => smartTypingFor(state.project),
});

// The device's spelling check in the panels' fields the app focuses itself (#535, src/spell/userfocus.ts): the first
// click in such a field gives it the focus as the user's – Chromium checks only those.
trackFocusOrigin();
for (const el of [$('#stash-panel'), $('#research-view'), $('#alts-panel'), footnotes.el]) refocusOnPress(el);

// Branches and their merge (#358, D-179): the dialog Větve and the merge preview (branchview.ts); glue only here.
const branchView: BranchView = new BranchView({
  project: () => (refresh(), state.project),
  name: () => projectName(),
  locKey: () => (cloud.isGuest ? null : store.locKey),
  refused,
  guest: () => cloud.isGuest,
  openAsNew: (p, title, near) => openBranchAsNew(p, title, near),
  openKey: (key) => openByKey(key),
  readKey: (key) => readByKey(key),
  pickFile: async () => {
    const f = await openScript().catch(() => null);
    if (!f) return null;
    return { content: f.content, ...(f.path ? { key: await localKeyOf(f.path) } : {}) };
  },
  keepVersion: async (name) => ['added', 'same'].includes((await keepVersion('named', 'merge', name)).kind),
  // This window's own change (as a version chosen in the conflict panel): the script one step of Zpět.
  applyMerged: (merged, side) =>
    applyFromPanel(
      (p) => {
        // Exactly the merge (a part it has none of goes too), this window's own stamp, sharing and link kept.
        const own = { rev: p.rev, share: p.share, branch: p.branch };
        const o = p as unknown as Record<string, unknown>;
        for (const k of Object.keys(o)) delete o[k];
        Object.assign(o, JSON.parse(JSON.stringify(merged)) as unknown, own);
        for (const k of Object.keys(own) as (keyof typeof own)[]) if (own[k] === undefined) delete o[k];
        return null;
      },
      false,
      undefined,
      side,
    ),
  keepImages: (report) => storeDeviceOnly(report, { ...(store.locKey ? { loc: store.locKey } : {}), title: projectName() }),
  rewriteKey: (key, change) => rewriteByKey(key, change),
  // A branch's file open in another window (#507): its base isn't moved under it.
  openElsewhere: (key) => backups.openElsewhere(key),
  recordSide: (side) => editor.recordSide(side),
  changed: () => {
    setDirty(true);
    scheduleAutosave();
    updateBranchStatus();
  },
  author: () => authorTag() ?? '',
  say: (t, urgent) => (urgent ? showUrgent(t) : showNotice(t, 0)),
  prompt: (title, label, value, ok) => promptText(title, label, value, ok),
  confirm: (message, ok) => ask(message, { ok, cancel: 'Zrušit' }),
});

// TV season outline (#361, D-180): the status bar's „Série“, its dialog and the exchange (seasonview.ts); glue only here.
const seasonView: SeasonView = new SeasonView({
  project: () => (refresh(), state.project),
  shown: () => state.project,
  locKey: () => (cloud.isGuest ? null : store.locKey),
  refused: () => isReadOnly(),
  readKey: (key, auto) => readByKey(key, auto),
  openKey: (key) => openByKey(key),
  pickFile: async () => {
    const f = await openScript().catch(() => null);
    if (!f) return null;
    return { content: f.content, ...(f.path ? { key: await localKeyOf(f.path) } : {}) };
  },
  during: (run) => store.place(run),
  createNear: (p, title, near) => createProjectNear(p, title, near),
  // Taken from the other file as a colleague's change would be: never a step of this window's Zpět.
  apply: (next) => {
    applyRemoteProject(next, true);
    setDirty(true);
    scheduleAutosave();
  },
  showBeat: (id) => {
    showView('beats');
    if (id) requestAnimationFrame(() => beatBoard.revealBeat(id));
  },
  author: () => authorTag() ?? '',
  say: (t) => showNotice(t, 0),
  confirm: (message, ok) => ask(message, { ok, cancel: 'Zrušit' }),
});
beatBoard.season = seasonView.hooks;

/** „Vypustit scénu“ / „Obnovit scénu“ for a scene heading (#355, D-173): the scene menu, the palette. */
function stashSceneMenu(sceneId: string): MenuItem[] {
  // Restored only while the heading still reads OMITTED (a heading rewritten meanwhile can be omitted again).
  const omitted = stashView.isOmitted(sceneId) && state.project.blocks.some((b) => b.id === sceneId && isOmittedHeading(b));
  return [{ label: omitted ? 'Obnovit scénu' : 'Vypustit scénu (OMITTED)', disabled: isReadOnly(), action: () => (omitted ? stashView.unomit(sceneId) : stashView.omit(sceneId)) }];
}

/** The project's citation style chosen outside the Rešerše (print dialog): a step of the script's history. */
function setStyleFromScript(style: CiteStyle) {
  if (citeStyleOf(state.project) === style) return;
  citeStep((p) => setCiteStyle(p, style));
}

workApp = new WorkApp({
  noCloud: !cloudConfig,
  project: () => state.project,
  scenes: () => state.scenes,
  readOnly: () => (isReadOnly() ? 'Projekt je jen pro čtení – úkoly a stavy nejde měnit.' : null),
  uid: () => cloud.user?.uid ?? null,
  peers: () => (cloud.session?.peers ?? []).map((x) => ({ n: x.name, u: x.uid })),
  recordSide: (side) => editor.recordSide(side),
  undo: () => editor.undo(),
  redo: () => editor.redo(),
  changed: () => {
    setDirty(true);
    scheduleAutosave();
    sidebar.refresh();
    beatBoard.workChanged();
    updateWorkStatus();
  },
  notice: (t) => showNotice(t, 0),
  lost: lostEdit,
  prompt: (title, label, value, ok) => promptText(title, label, value, ok),
  locKey: () => (store.accountLocked ? null : locKeyOf(store.loc)), // (another account's Drive project: not this one's)
  sharedPid: () => cloud.guestPidShown,
  openScene: (id) => openSceneEnd(id),
  openCard: (id) => {
    showView('beats');
    beatBoard.revealBeat(id);
  },
});

/** The script's status in the status bar (#348, D-174): shown when the project has statuses. */
function updateWorkStatus() {
  const el = document.getElementById('st-work');
  if (!el || !workApp) return;
  const w = state.project.work;
  const st = w?.statuses.find((x) => x.id === w.marks.p?.s);
  el.hidden = !w?.statuses.length && !st;
  el.textContent = st ? `Stav: ${st.name || 'Bez názvu'}` : 'Bez stavu';
  el.style.setProperty('--c', st?.color ?? 'transparent');
  // Its name says what it is (#598) – „Bez stavu“ alone doesn't.
  el.setAttribute('aria-label', `Stav: ${st ? st.name || 'Bez názvu' : 'Bez stavu'}`);
  el.title = 'Stav scénáře – kliknutím změníte (úkoly a stavy: Soubor › Úkoly a stavy…)';
}
document.getElementById('st-work')?.addEventListener('click', (e) => workApp?.scriptStatusMenu(e.currentTarget as HTMLElement));

chatApp = new ChatApp({
  noCloud: !cloudConfig,
  project: () => state.project,
  readOnly: () => (!isReadOnly() ? null : cloud.session?.role === 'viewer' ? 'Máte k projektu jen čtení – chat vidíte, psát mohou vlastník a lidé s právem úprav.' : 'Projekt je jen pro čtení – chat můžete číst, ale ne psát.'),
  user: () => cloud.user,
  // A colleague's project open: never its owner (the chat's moderation, #563).
  guest: () => cloud.isGuest,
  peers: () => (cloud.session?.peers ?? []).map((x) => ({ n: x.name, u: x.uid })),
  changed: () => {
    setDirty(true);
    scheduleAutosave();
  },
  recordSide: (side) => editor.recordSide(side),
  notice: (t) => showNotice(t, 0),
  prompt: (title, label, value, ok) => promptText(title, label, value, ok),
  ids: () => openIds(),
  openNote: (id) => void switchWorkspace('editor').then(() => scriptNotes.reveal(id)),
  openCard: (id) => {
    showView('beats');
    beatBoard.revealBeat(id);
  },
  openTasks: () => workApp?.open('tasks'),
  startSprint: () => sprintView.open(),
  numbers: () => ({ pages: state.pagination?.pageCount ?? 0, scenes: state.scenes.length, words: scriptWords(editor.getBlocks()) }),
});

// Colours of the script (#278, D-147): heading rules and characters' colours – steps of the editor's Zpět / Znovu.
const colorsView = new ScriptColorsView({
  project: () => state.project,
  blocks: () => editor.getBlocks(),
  locked: colorsLocked,
  step: (s) => colorStep(s),
  restep: (s) => {
    if (applyColorStep(state.project, s, 'redo', true) === 'applied') colorsChanged();
  },
  forget: (s) => {
    const side = colorSides.get(s);
    if (side) editor.dropSide(side);
  },
  undo: () => editor.undo(),
  redo: () => editor.redo(),
});

/**
 * Why the colours can't be changed now: read-only, or a shared project whose colours are unknown here (its
 * file from an older app) until the shared ones are shown – a change then could overwrite collaborators'.
 */
function colorsLocked(): string | null {
  if (isReadOnly()) return 'Projekt je jen pro čtení – barvy nejde měnit.';
  if (state.project.share && !state.project.scriptColors) return `Barvy sdíleného projektu půjde upravit, až se zobrazí jeho sdílený stav${cloudConfig ? ' (připojení k internetu a přihlášení).' : `. ${NO_CLOUD}`}`;
  return null;
}

/** The side of every recorded colour step (a step picked back to where it was leaves the history). */
const colorSides = new WeakMap<ColorStep, StepSide>();

/** The colour of every coloured block (headings by the rules, characters' dialogue when highlighted on this device). */
function scriptColorMap(blocks: Block[]): Map<string, string> {
  return colorMap(blocks, state.project.scriptColors, { characters: getSetting('charHighlight') === 'on', bible: state.project.bible });
}

/** The colours changed: drawn, saved and sent (as any change of the project's data). */
function colorsChanged() {
  editor.applyColors(scriptColorMap(editor.getBlocks()));
  colorsView.refresh();
  setDirty(true);
  scheduleAutosave();
}

/** A change of the colours: applied now and recorded as one step of Zpět / Znovu (the script stays). */
function colorStep(s: ColorStep): boolean {
  if (colorsLocked() || applyColorStep(state.project, s, 'redo') !== 'applied') return false;
  // Zpět / Znovu change only what the step names; changed meanwhile by a collaborator = skipped, said (D-140).
  const run = (dir: 'undo' | 'redo') => {
    const r = applyColorStep(state.project, s, dir);
    // Said in the bar – over the colours' dialog while it is open (#307, #320).
    if (r === 'skipped') showNotice(UNDO_SKIPPED_MSG, 0);
    if (r === 'applied') colorsChanged();
  };
  const side: StepSide = { undo: () => run('undo'), redo: () => run('redo') };
  colorSides.set(s, side);
  editor.recordSide(side);
  colorsChanged();
  return true;
}

/** „Zvýraznit postavy“ on / off (a preference of this device, D-147). */
function toggleCharHighlight() {
  const on = getSetting('charHighlight') !== 'on';
  setSetting('charHighlight', on ? 'on' : 'off');
  showNotice(on ? `Postavy jsou zvýrazněné – barvy upravíte v Barvy › Barvy postav… (${HIGHLIGHT_KEY} vypne).` : 'Zvýraznění postav je vypnuté.', 0); // 0 conflicts – it goes by itself
}
onSetting('charHighlight', () => {
  editor.applyColors(scriptColorMap(editor.getBlocks()));
  updateColorsButton();
});

function updateColorsButton() {
  $('#btn-colors').classList.toggle('on', getSetting('charHighlight') === 'on');
}
updateColorsButton();

/** The commands of the colours (the context bar's „Barvy ▾“, File › Barvy scénáře). */
function colorsMenu(): MenuItem[] {
  const on = getSetting('charHighlight') === 'on';
  return [
    { label: on ? 'Vypnout zvýraznění postav' : 'Zvýraznit postavy', hint: HIGHLIGHT_KEY, action: () => toggleCharHighlight() },
    { label: 'Barvy záhlaví scén…', action: () => colorsView.openRules() },
    { label: 'Barvy postav…', action: () => colorsView.openChars() },
  ];
}

registerProjectSettings({
  orphanMode: () => orphanMode(state.project),
  setOrphanMode: (m) => shotView.setOrphanMode(m),
  keepStandard: () => keepsStandard(state.project),
  setKeepStandard: (keep) => {
    const s = keepStandardStep(state.project, keep);
    return s ? pageLayoutStep(s) : undefined;
  },
  pageRules: () => pageRules(state.project),
  setPageWidth: (w) => {
    const s = widthStep(state.project, w);
    return s ? pageLayoutStep(s) : undefined;
  },
  setBreakAnywhere: (any) => {
    const s = breakStep(state.project, any);
    return s ? pageLayoutStep(s) : undefined;
  },
  setSplitDual: (split) => {
    const s = dualSplitStep(state.project, split);
    return s ? pageLayoutStep(s) : undefined;
  },
  format: () => formatOf(state.project),
  formatLocked: () => (state.project.pageLock ? FORMAT_LOCKED_MSG : null),
  setFormat: (id) => chooseFormat(id),
  readOnly: isReadOnly,
});

// ------------------------------------------------------------------ target page count (#281, D-148)

function layoutLocked(): string | null {
  return isReadOnly() ? 'Projekt je jen pro čtení – cílový počet stran a rozvržení nejde měnit.' : null;
}

/** The page layout changed: paged and drawn again, saved and sent (as any change of the project's data). */
function layoutChanged() {
  setDirty(true);
  refresh();
}

/**
 * A change of the target / layout: applied now and recorded as one step of Zpět / Znovu (the script stays).
 * Adding A-pages to locked pages (#345, D-169) is asked first: then the answer (a Promise), false = declined.
 */
function pageLayoutStep(s: LayoutStep): boolean | Promise<boolean> {
  if (layoutLocked()) return false;
  const here = holds();
  refresh(); // typing not yet tracked goes into its own step first
  const q = lockedQuestion((t) => applyLayoutStep(t, s, 'redo'));
  if (!q) return layoutStepNow(s);
  return askLocked(q).then((ok) => ok && here() && (refresh(), layoutStepNow(s)));
}

/** Locked pages (#345, D-169): the question before a change of the paper or layout that adds A-pages; null = ask nothing. */
function lockedQuestion(change: (trial: Project) => unknown): string | null {
  const p = state.project;
  if (!p.pageLock) return null;
  const trial: Project = { ...p };
  change(trial);
  return lockedPagesQuestion(state.pagination?.labels, pagesOf(trial, p.blocks).labels);
}

const askLocked = (q: string) => ask(q, { ok: 'Změnit', cancel: 'Zrušit' }).catch(() => false);

function layoutStepNow(s: LayoutStep): boolean {
  if (applyLayoutStep(state.project, s, 'redo') !== 'applied') return false;
  // Zpět / Znovu change only the fields the step names; changed meanwhile by a collaborator = skipped, said (D-140).
  const run = (dir: 'undo' | 'redo') => {
    const r = applyLayoutStep(state.project, s, dir);
    if (r === 'skipped') showNotice(UNDO_SKIPPED_MSG, 0);
    if (r === 'applied') layoutChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  // One the open target dialog's Ctrl+Z reaches – also made in Nastavení opened from it (#338).
  pageTarget.recorded();
  layoutChanged();
  return true;
}

const pageTarget = new PageTargetView({
  project: () => state.project,
  pages: () => state.pagination?.pageCount ?? 1,
  locked: layoutLocked,
  step: (s) => pageLayoutStep(s),
  say: (t) => showNotice(t, 0),
  openSettings: () => openSettings('pages'),
  flush: () => refresh(),
  undo: () => editor.undo(),
  redo: () => editor.redo(),
});
$('#st-pages-btn').addEventListener('click', () => pageTarget.open());

// Writing sprints (#300): kept on this device only (sprintview.ts / sprint.ts); refresh() reports the numbers.
const sprintView = new SprintView(
  {
    flush: () => refresh(),
    // A newer sprint message replaces an older one, shown or waiting (#491: never a stale one later).
    say: (t, stay, urgent) => sprintSay(t, !!stay, !!urgent),
    save: async (name, text) => {
      try {
        await saveTextFile(name, text, { name: 'CSV (Excel)', extensions: ['csv'] });
      } catch (e) {
        void notify(`Export se nezdařil.\n${errText(e)}`);
      }
    },
    confirm: async (title, message, ok) => (await chooseAction(title, message, [{ value: 'ok', label: ok }])) === 'ok',
    gone: () => sprintUnsay(),
  },
  $<HTMLButtonElement>('#st-sprint'),
  $('#statusbar'),
);
// Režim soustředění and „Jen piš dál“ (#343, D-167): only on this device, focusview.ts.
const focusView = new FocusView({ editor, inEditor: () => layoutOf(state.view, state.split) === 'editor', readOnly: isReadOnly, say: (t, stay) => showNotice(t, 0, 0, undefined, undefined, !!stay) });
/** Changes not written here are about to be shown (a collaborator's, a merge, a version chosen): not counted. */
// Čtená zkouška (#336, D-163): reads the script aloud with the device's voices; never changes the script.
// The voices chosen by hand are kept on this device per project, keyed by `meta.pid` (made on the first choice).
const tableRead = new TableReadView({
  blocks: () => editor.getBlocks(),
  caretIndex: () => state.caretIndex,
  blockEl: (id) => editor.blockEl(id),
  // A shared project without an id uses its share id: no write of `f/meta` (one value in a live session –
  // a collaborator's title edit at the same moment must never be lost to it).
  projectKey: () => voicesKey(openIds()),
  ensureProjectKey: () => {
    const have = voicesKey(openIds());
    // Never written into a colleague's project (#591): its key is the shared id.
    if (have || cloud.isGuest || isReadOnly()) return have;
    const pid = newPid();
    // An invisible change of the metadata: saved and shared as usual, no step of Zpět / Znovu.
    state.project.meta = metaWithPid(state.project.meta, pid);
    setDirty(true);
    refresh();
    return pid;
  },
  writable: () => !isReadOnly(),
  say: (msg) => showNotice(msg, 0),
  scriptOnScreen: () => scriptOnScreen(layoutOf(state.view, state.split)),
  lang: () => scriptLang(state.project),
  // Its voices go with the project when the app deletes it there (the Drive trash, D-163).
  location: () => locKeyOf(store.loc),
}, undefined, $('#statusbar'));

function sprintRemote() {
  sprintView.remote(() => {
    const blocks = editor.getBlocks();
    // The pages as the status bar counts them (the project's rules and format template, #356).
    return sprintNumbers(blocks, pagesOf(state.project, blocks));
  });
  chatApp?.remote();
}
/** The open project's numbers for the sprint: words, pages (eighths) and the page layout they are of. */
function sprintNumbers(blocks: Block[], pag: Pagination, words = scriptWords(blocks)): Measure {
  const p = state.project;
  // Another format template (#356) is another layout: its pages are not written pages.
  const format = pageRules(p).format;
  // The history's „Projekt“ is the project's name as the status bar and the hub show it, not the title
  // page's title – two projects with the same title page (an import and its copy „X (3)“) stay apart (#522).
  // Its place (file, Drive file) is the same after a restart: a sprint goes back to the window with it (#532).
  const place = placeKey(openIds()); // a colleague's project: its shared id (#591)
  return { key: sprintKey(p), title: cloud.copyOwner ? (cloud.ownCopy ? 'Sdílený projekt' : 'Projekt kolegy') : projectName() || p.meta.title, ...(place ? { place } : {}), ...(writer.showingSample ? { sample: true } : {}), words, eighths: pagesInEighths(pag), layout: `${p.pageSize} ${JSON.stringify(pageGeometry(p) ?? null)}${format ? ` ${format}` : ''}` };
}

/** The commands of the pages (File › Stránky). */
function pagesMenu(): MenuItem[] {
  const p = state.project;
  const target = p.pageLayout?.target;
  return [
    { label: 'Cílový počet stran…', action: () => pageTarget.open() },
    { label: 'Přizpůsobit rozvržení cíli', disabled: target === undefined || keepsStandard(p) || isReadOnly(), action: () => pageTarget.fit() },
    { label: 'Obnovit standardní rozvržení', disabled: !hasFitted(p) || isReadOnly(), action: () => pageTarget.reset() },
    { label: 'Šířka řádku', submenu: pageRulesMenu().width },
    { label: 'Dělení přes stranu', submenu: pageRulesMenu().breaks },
    p.pageLock
      ? { label: 'Odemknout strany…', disabled: isReadOnly(), action: () => void unlockPagesNow() }
      : { label: 'Zamknout strany', disabled: isReadOnly(), action: () => lockPagesNow() },
    { label: 'Dvojitý dialog přes stranu', submenu: pageRulesMenu().duals },
    { label: 'Šablona formátu', submenu: formatMenu() },
  ];
}

/** The format templates (#356, D-178): the one in use ticked; none while the pages are locked (D-169). */
function formatMenu(): MenuItem[] {
  const p = state.project;
  const cur = formatOf(p);
  const off = isReadOnly() || !!p.pageLock;
  return [
    ...(p.pageLock ? [{ label: FORMAT_LOCKED_MSG, disabled: true }] : []),
    ...FORMATS.map((f) => ({ label: f.id === cur ? `${f.name} ✓` : f.name, disabled: off || f.id === cur, action: () => void chooseFormat(f.id) })),
    { label: `Obnovit výchozí šablonu (${formatSpec(defaultFormat(p)).name})`, disabled: off || cur === defaultFormat(p), action: () => void chooseFormat(defaultFormat(p)) },
  ];
}

/** Chooses a format template: one step of Zpět / Znovu (a film sets its paper too); refused while the pages are locked. */
function chooseFormat(id: FormatId): boolean {
  if (layoutLocked()) return false;
  const locked = () => !!state.project.pageLock && (showNotice(FORMAT_LOCKED_MSG, 0), true);
  if (locked()) return false;
  refresh(); // typing not yet tracked goes into its own step first
  const s = formatStep(state.project, id);
  if (!s) return true;
  applyFormatStep(state.project, s, 'redo');
  const run = (dir: 'undo' | 'redo') => {
    if (locked()) return;
    if (applyFormatStep(state.project, s, dir) === 'skipped') showNotice(UNDO_SKIPPED_MSG, 0);
    else titleChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  // One the open target dialog's Ctrl+Z reaches – also made in Nastavení opened from it (#338).
  pageTarget.recorded();
  titleChanged();
  // A film changes the paper too: said, so the page count changing is no surprise.
  if (s.size) showNotice(`Šablona ${formatSpec(id).name} – papír ${s.size.to === 'letter' ? 'US Letter' : 'A4'}. Zpět (Ctrl+Z) vrátí obojí.`, 0);
  return true;
}

/**
 * The rules of the pages (#298): the width preset and the sentence rule – the one in use ticked, each change
 * one step of Zpět / Znovu (also in Nastavení › Stránky).
 */
function pageRulesMenu(): { width: MenuItem[]; breaks: MenuItem[]; duals: MenuItem[] } {
  const p = state.project;
  const r = pageRules(p);
  const ro = isReadOnly();
  const run = (s: LayoutStep | null) => s && pageLayoutStep(s);
  return {
    // The one in use: ticked and disabled (the palette then offers only the switch to the other – a hint would read as a shortcut).
    width: WIDTHS.map(([w, label]) => ({ label: r.width === w ? `${label} ✓` : label, disabled: ro || r.width === w, action: () => run(widthStep(p, w)) })),
    breaks: BREAKS.map(([any, label]) => ({ label: r.anywhere === any ? `${label} ✓` : label, disabled: ro || r.anywhere === any, action: () => run(breakStep(p, any)) })),
    duals: DUAL_SPLITS.map(([split, label]) => ({ label: !!r.splitDual === split ? `${label} ✓` : label, disabled: ro || !!r.splitDual === split, action: () => run(dualSplitStep(p, split)) })),
  };
}

/** Shows the shots of a scene in the Záběry workspace (from the Rozpis scény). */
function openShots(sceneId: string) {
  shotView.focusScene(sceneId);
  showView('shots');
}

/**
 * Scenes the script had at the last local edit (#271): a scene deleted by an edit takes its shots along in
 * the same step of Zpět when the project says so (D-144); otherwise they stay „bez scény“.
 */
let knownScenes: ReadonlySet<string> | null = null;
/** The shots deleted so: a cut scene pasted back has them again (#804). */
const deletedShots = new DeletedShots();
/** A change of the shots as a part of a step of the script. */
const shotSide = (step: ShotStep): StepSide => {
  const run = (dir: 'undo' | 'redo') => {
    if (!applyShotStep(state.project, step, dir)) showNotice(UNDO_SKIPPED_MSG, 0);
    shotView.refresh();
  };
  return { undo: () => run('undo'), redo: () => run('redo') };
};
function scenesEdited() {
  const now = editor.blockIds();
  const before = knownScenes;
  knownScenes = now;
  // Zpět / Znovu bring their own side (the step's shots); a load or a collaborator's change isn't an edit.
  if (!before || editor.replaying) return;
  // A scene moved into the stash (#355, D-173) is not deleted: its heading's id comes back with it.
  const stashed = state.project.stash?.paras.map((x) => x.id) ?? [];
  const had = state.project.shots ?? [];
  const del = deleteGoneScenesShots(state.project, before, stashed.length ? new Set([...now, ...stashed]) : now);
  if (!del) return;
  const { step, count } = del;
  deletedShots.add(had, state.project.shots ?? []);
  const ok = editor.addSide(shotSide(step));
  // No step of the script to join (never expected): the shots are deleted all the same, as the option says.
  if (!ok) shotView.history.clear();
  shotView.refresh();
  // Said every time: the option deletes data (D-144); a cut scene pasted back has them again (D-286).
  showNotice(`${count === 1 ? 'Smazán 1 záběr' : count < 5 ? `Smazány ${count} záběry` : `Smazáno ${count} záběrů`} odstraněné scény (volba „Smazat se scénou“). Vrátíte ${count === 1 ? 'ho' : 'je'} přes Zpět (Ctrl+Z).`, 0);
}

const breakdown: SceneBreakdown = new SceneBreakdown($('#breakdown-panel'), {
  openShots: (id) => openShots(id),
  project: () => state.project,
  scenes: () => state.scenes,
  currentScene: () => sceneAt(state.caretIndex),
  step: (f) => bdStep(f),
  say: (t) => showNotice(t, 0),
  modeActive: () => bdMode.active,
  toggleMode: () => bdMode.toggle(),
  tag: (id) => bdMode.tag(id),
  exportSheet: (kind, id) => void exportBreakdownSheet(kind, id),
  prompt: (title, label, value, ok) => promptText(title, label, value, ok),
  openInBible: (id) => {
    void openBibleEntry(id);
  },
  showPanel: (open) => {
    $('#breakdown-panel').hidden = !open;
    $('#btn-breakdown').setAttribute('aria-pressed', String(open));
    if (!open) bdMode.set(false); // the mode ends with its panel
    bdMode.refresh(); // the marks' colours show with the panel
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && scriptCheck?.isOpen) scriptCheck.open(false); // one panel in the column next to the script
    if (open && altsView.isOpen) altsView.open(false);
    if (open && stashView?.isOpen) stashView.open(false);
    if (open && spell?.isOpen) spell.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  readOnly: isReadOnly,
});

// Script check (#180, D-123): the same column as the Rozpis scény, one of them at a time.
const scriptCheck: ScriptCheckPanel = new ScriptCheckPanel($('#check-panel'), {
  project: () => state.project,
  projKey: () => ignoredKey(currentAccount(), versionProj()),
  goToBlock: (id) => {
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
    if (editor.getBlocks().some((b) => b.id === id)) editor.focusBlock(id);
  },
  openInBible: (id) => {
    void openBibleEntry(id);
  },
  showPanel: (open) => {
    $('#check-panel').hidden = !open;
    $('#btn-check').setAttribute('aria-pressed', String(open));
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open && spell?.isOpen) spell.open(false);
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && altsView.isOpen) altsView.open(false);
    if (open && stashView?.isOpen) stashView.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  restoreCaret: () => {
    if (scriptOnScreen(layoutOf(state.view, state.split))) editor.restoreCaret();
  },
  storage: () => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  },
  caretIndex: () => state.caretIndex,
  caretBlockId: () => ($('#script').contains(document.activeElement) ? (editor.blockIdAt(state.caretIndex) ?? null) : null),
  // A one-click fix (#241): the script as one undoable step (Zpět / Znovu), saved like any edit. A merged
  // scene with links asks first: moved to the first scene or dropped – in the same step (#245, D-139).
  fix: async (f) => {
    const ro = () => ({ error: store.readOnly ? store.readOnlyWhy : 'Projekt je jen pro čtení.' });
    const stale = { error: 'Nález už neplatí – seznam je obnovený.' };
    if (refused()) return ro();
    const still = sameProjectStill();
    // Checked on the script as it is now (typing since the last re-check may have fixed it already).
    let before = editor.getBlocks();
    let r = applyFix({ ...state.project, blocks: before }, f);
    if (!r) return stale;
    let mode: RelinkMode | null = null;
    if (r.merged) {
      const { from } = r.merged;
      let c = sceneLinkCounts(state.project, from);
      // Asked again when the links changed while the question was open (a colleague) – never moved or
      // dropped unseen (G4).
      for (let tries = 0; linkTotal(c) && tries < 3; tries++) {
        const heading = before.find((b) => b.id === from)?.text.trim() ?? '';
        const kept = c.notes ? '\n\nScriptNotes u záhlaví se nemažou ani při Zahodit – zůstanou jako poznámky smazaného řádku.' : '';
        const frozen = cloud.canvasLock() && moreScenesOf(state.project, from) ? '\n\nPlátno Beat Boardu je zamčené: kartičky, které mají scénu mezi dalšími scénami, ji ponechají jako smazanou scénu.' : '';
        const pick = await chooseAction(
          'Sloučit scény',
          `Druhé záhlaví ${iso(heading)} má vazby: ${linkSummary(c)}.\n\nPřevést je na první scénu (bez duplicit), nebo zahodit? Obojí jde vrátit přes Zpět (Ctrl+Z).${kept}${frozen}`,
          [
            { value: 'move', label: 'Převést na první scénu' },
            { value: 'drop', label: 'Zahodit' },
          ],
        );
        if (pick !== 'move' && pick !== 'drop') return { cancelled: true };
        mode = pick;
        // Meanwhile (a colleague, another window): checked again on the script as it is now.
        if (!still()) return { error: OTHER_PROJECT }; // (#775)
        if (refused()) return ro();
        before = editor.getBlocks();
        r = applyFix({ ...state.project, blocks: before }, f);
        if (!r || r.merged?.from !== from) return stale;
        const now = sceneLinkCounts(state.project, from);
        if (JSON.stringify(now) === JSON.stringify(c)) break;
        c = now;
        mode = null;
      }
      if (linkTotal(c) && !mode) return { cancelled: true };
    }
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
    let side: StepSide | undefined;
    if (r.merged && mode) {
      const { from, to } = r.merged;
      const how = mode;
      // The Beat Board's own history takes it as an outside change (the script's Zpět undoes it).
      const relink = (fn: (p: Project) => void) => {
        beatBoard.beforeExternal();
        fn(state.project);
        beatBoard.refreshExternal();
      };
      let log!: RelinkLog;
      // The locked canvas's further scenes are frozen (D-090 (4)) – checked at each step (it may unlock).
      const opts = () => ({ canvas: !cloud.canvasLock() });
      relink((p) => (log = relinkScene(p, from, to, how, opts())));
      side = {
        undo: () => relink((p) => revertRelink(p, log, opts())),
        redo: () => relink((p) => (log = relinkScene(p, from, to, how, opts()))),
      };
    }
    editor.replaceBlocks(r.blocks, undefined, true, side);
    refresh();
    if (r.focus) editor.focusBlockEnd(r.focus);
    // F8 goes on from the fixed place (a deleted element: the one now in its place).
    const at = r.blocks.findIndex((b) => b.id === f.blockId);
    return { at: at >= 0 ? at : before.findIndex((b) => b.id === f.blockId) };
  },
  readOnly: isReadOnly,
});

/**
 * F8 / the File menu from a window without the script: through the workspace switch, so the Bible asks
 * about an entry being edited first (D-088, G4); staying there = nothing happens.
 */
async function checkFromAnywhere(run: () => void) {
  if (!scriptOnScreen(layoutOf(state.view, state.split))) {
    await switchWorkspace('editor');
    if (!scriptOnScreen(layoutOf(state.view, state.split))) return;
  }
  run();
}

// Spelling (#303): misspellings underlined, the panel „Pravopis“ in the column of the Kontrola scénáře.
const spell: SpellCheck = new SpellCheck({
  editor,
  script: $('#script'),
  panel: $('#spell-panel'),
  project: () => state.project,
  lang: () => scriptLang(state.project),
  setLang: (l) => setProjectLang(l),
  readOnly: isReadOnly,
  caret: () => {
    const info = editor.selectionInfo();
    const index = info ? editor.blockOrder().get(info.blockId) : undefined;
    return index !== undefined ? { index, offset: info!.start } : { index: state.caretIndex, offset: 0 };
  },
  viewport: () => $('#editor-view'),
  typing: () => $('#script').contains(document.activeElement),
  showPanel: (open) => {
    $('#spell-panel').hidden = !open;
    $('#btn-spell').setAttribute('aria-pressed', String(open));
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open && scriptCheck.isOpen) scriptCheck.open(false);
    if (open && conflictPanel?.isOpen) conflictPanel.open(false);
    if (open && altsView.isOpen) altsView.open(false);
    if (open && stashView?.isOpen) stashView.open(false);
    if (open && !scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  },
  restoreCaret: () => {
    if (scriptOnScreen(layoutOf(state.view, state.split))) editor.restoreCaret();
  },
  say: (t) => showNotice(t, 0),
  storage: () => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  },
  historyKey: (e) => {
    const step = undoKey(e, keyContext(document, null), layoutOf(state.view, state.split));
    if (step) actions[step]();
    return !!step;
  },
});

/** The script's language (#303) – a project setting, saved like any change. */
function setProjectLang(l: ScriptLang) {
  if (refused()) return;
  if (!setScriptLang(state.project, l)) return;
  setDirty(true);
  refresh();
}

/** Hidden findings (of every account on this device, like versions) follow the project to its new place (D-123). */
function moveCheckIgnored(from: string, to: string) {
  try {
    moveIgnored(localStorage, from, to);
    scriptCheck.refresh(true);
  } catch {
    /* storage blocked: they stay where they were */
  }
}

// ------------------------------------------------------------------ merge conflicts (D-064, K3)

const conflictMarks = new ConflictMarks(editor);
const conflictPanel: ConflictPanel = new ConflictPanel({
  panel: $('#conflicts-panel'),
  project: () => currentProject(),
  goTo: (c) => void goToConflictAsked(c),
  resolve: (id, how) => resolveFromPanel(id, how),
  removeMarker: (id) => resolveFromPanel(id, 'marker'),
  bulk: (ids, action) => bulkFromPanel(ids, action),
  notice: (t) => showNotice(t, 0),
  confirm: (message, ok) => ask(message, { ok, cancel: 'Zrušit' }),
  // Copies and image versions kept on this device (#115, #35) – the signed-in account's.
  device: {
    copies: (recs) => copiesForRecords(recs, currentAccount()),
    read: async (key) => (await readDeviceCopy(key, currentAccount()))?.content ?? null,
    remove: (key, at) => deleteDeviceCopy(key, at, currentAccount()),
    openCopy: (key) => openDeviceCopy(key),
    useOther: (id, dev) => useDeviceOther(id, dev),
  },
  showPanel: (open) => {
    $('#conflicts-panel').hidden = !open;
    if (open && scriptNotes.isOpen) scriptNotes.open(false);
    if (open && breakdown.isOpen) breakdown.open(false);
    if (open && scriptCheck.isOpen) scriptCheck.open(false);
    if (open && altsView.isOpen) altsView.open(false);
    if (open && stashView?.isOpen) stashView.open(false);
    if (open && spell?.isOpen) spell.open(false);
    // The panel covers the bar's message – but not how to update (#127): that stays until closed.
    if (open && !notices.shown?.update) hideNotice();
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
// The message bar and its parts, held here (#491): a dialog holding the bar (#320) re-rendered or taken out of
// the page takes the bar with it until NoticeHost brings it back – a lookup in the page would miss it then.
const noticeBar = $('#notice');
const np = <T extends HTMLElement = HTMLElement>(sel: string): T => barPart<T>(noticeBar, sel);
// A message naming a conflict copy shows the whole list (a copy may be resolved already, #29).
np('#notice-show').addEventListener('click', () => conflictPanel.open(true, noticeFilter));
np('#notice-close').addEventListener('click', () => hideNotice());
// Another message came under the user's hand – a shared project's name changed elsewhere (#678): a click at that moment
// was for the one before, so it does nothing (closed unread, it would never be told again).
let noticeSwapped = -Infinity;
noticeBar.addEventListener(
  'click',
  (e) => {
    if (performance.now() - noticeSwapped >= TITLE_SEEN_MS) return;
    e.stopPropagation();
    e.preventDefault();
  },
  true,
);
// How to update (#127): the page of the app's versions – in the system browser on the desktop.
function openUpdatePage() {
  if (isTauri()) void import('@tauri-apps/plugin-opener').then(({ openUrl }) => openUrl(UPDATE_URL)).catch(() => notify(`Stránku se nepodařilo otevřít: ${UPDATE_URL}`));
  else window.open(UPDATE_URL, '_blank', 'noopener,noreferrer');
}
np('#notice-update').addEventListener('click', openUpdatePage);
// A conflict copy kept in this browser (#115): downloaded right in the click (a browser blocks it later).
np('#notice-download').addEventListener('click', () => {
  const d = notices.shown?.download;
  if (!d) return;
  downloadNow(d.name, d.content);
  np('#notice-download').textContent = 'Stáhnout znovu';
  noticeSay(`Kopie se stahuje jako soubor „${safeFileName(d.name)}“. Zůstává uložená i v tomto prohlížeči – najdete ji na úvodní stránce v sekci Kopie z konfliktů.`);
});

// A backup with changes that aren't in its file (#66): its content opened unsaved (the file untouched) …
const backupButtons = () => ['#notice-backup-open', '#notice-backup-download', '#notice-later'].map((s) => np<HTMLButtonElement>(s));
np('#notice-backup-open').addEventListener('click', async () => {
  const b = notices.shown?.backup;
  if (!b) return;
  const bar = noticeBar;
  for (const x of backupButtons()) x.disabled = true;
  bar.setAttribute('aria-busy', 'true');
  let msg: string | null = null;
  try {
    msg = await restoreBackup(b.id, { unsaved: true, at: b.at });
  } finally {
    bar.removeAttribute('aria-busy');
    for (const x of backupButtons()) x.disabled = false;
  }
  // A script import runs (#536): said; the bar stays as it was – the backup is offered again once it has ended.
  if (msg === IMPORT_BUSY) void notify(msg);
  else if (notices.shown?.backup === b) {
    // Not opened (changed or taken meanwhile): said here, the backup is on the start page – not offered again.
    if (msg) {
      noticeSay(msg, true);
      const open = np<HTMLButtonElement>('#notice-backup-open');
      open.hidden = true;
      np('#notice-later').focus();
    }
  } else if (state.view === 'editor') editor.focusStart(); // opened: back to writing (the bar is gone)
});
// … downloaded (the backup stays) – in the click itself (a browser blocks it later) …
np('#notice-backup-download').addEventListener('click', async () => {
  const b = notices.shown?.backup;
  if (!b) return;
  const now = backupFile(b.id);
  const r = now instanceof Promise ? await now : now;
  const say = (m: string, urgent = false) => {
    if (notices.shown?.backup === b) noticeSay(m, urgent);
  };
  if (typeof r === 'string') return say(r, true);
  if (!isTauri()) {
    downloadNow(r.name, r.content);
    return say(`Záloha se stahuje jako soubor „${safeFileName(r.name)}“. Zůstává i na úvodní stránce.`);
  }
  try {
    if (await saveFile(r.name, r.content, r.filter)) say(`Uloženo: ${safeFileName(r.name)}. Záloha zůstává i na úvodní stránce.`);
  } catch (e) {
    say(`Zálohu se nepodařilo uložit: ${errMsg(e)}`, true);
  }
});
// … or left for the start page (the Hub shows it; startup doesn't open it again).
np('#notice-later').addEventListener('click', () => hideNotice());

// A text whose card, note or scene is gone (#827): copied, made a new note, or thrown away.
np('#notice-text-copy').addEventListener('click', async () => {
  const g = notices.shown?.gone;
  if (!g) return;
  const ok = await navigator.clipboard.writeText(g.text).then(
    () => true,
    () => false,
  );
  if (notices.shown?.gone !== g) return;
  noticeSay(ok ? 'Text je zkopírovaný. Zůstává i v tomto zařízení, dokud ho nezahodíte.' : `Text se nepodařilo zkopírovat. Označte ho tady a zkopírujte klávesami: ${iso(g.text)}`);
});
np('#notice-text-note').addEventListener('click', () => {
  const g = notices.shown?.gone;
  if (!g) return;
  if (isReadOnly()) return noticeSay(`Projekt je teď jen pro čtení, poznámku vložit nejde. Text zůstává v tomto zařízení: „${iso(clipText(g.text, OTHER_SHOWN))}“`);
  const still = sameProjectStill();
  scriptNotes.addWritten(g.text, () => still() && textSettled(g.field));
});
np('#notice-text-drop').addEventListener('click', () => {
  const g = notices.shown?.gone;
  if (!g) return;
  textSettled(g.field);
  if (noticeBar.hidden) announce('Text je zahozený.');
});
const goneKind = (field: string) => `gone:${field}`;
function textSettled(field: string) {
  unsentKeeper?.settled(field);
  unsay(goneKind(field));
  // The button pressed is hidden now: the keyboard goes on in the next message, else in the workspace.
  setTimeout(() => {
    const at = document.activeElement;
    if (at && at !== document.body && !(at instanceof HTMLButtonElement && noticeBar.contains(at) && !at.offsetParent)) return;
    const next = noticeBar.hidden ? null : [...noticeBar.querySelectorAll('button')].find((b) => !b.hidden);
    const main = document.getElementById('main')!;
    if (!next) main.tabIndex = -1;
    (next ?? main).focus({ preventScroll: true });
  }, 0);
}

/** The message after a merge as a bar (D-064): with conflicts or a file to download it stays until closed, else 8 s. */
let noticeTimer = 0;
let noticeFilter: 'open' | 'all' = 'open';
/** Messages waiting while one that stays is shown (#29): each shown after the one before is closed. */
const notices = new NoticeQueue();
/** 8 s, counted only while no modal dialog is open (#320: never gone unread under one). */
function noticeCountdown() {
  clearTimeout(noticeTimer);
  const n = notices.shown;
  if (n && !noticeBar.hidden && !sticky(n) && !noticeHost.modalOpen) noticeTimer = window.setTimeout(hideNotice, 8000);
}
// The bar over a modal dialog (#320): moved into it while it is open – seen and closable there.
const noticeHost = new NoticeHost(noticeBar, { modal: (open) => (open ? clearTimeout(noticeTimer) : noticeCountdown()) });
/** The bar's words, seen and said – once, wherever the bar is or moves to (#598). */
function noticeSay(text: string, urgent = false, kind?: string) {
  np('#notice-text').textContent = text;
  announce(text, { urgent, ...(kind ? { kind } : {}) });
}
/**
 * A sprint's message while the app starts or on the start page (a window after a restart begins there – #532)
 * waits until the project is shown: the message bar is under the page, and a project opened would drop it unseen.
 */
let sprintPending: { text: string; stay: boolean; urgent: boolean } | null = null;
let sprintStarting = true;
function sprintSay(text: string, stay: boolean, urgent = false) {
  if (sprintStarting || document.body.classList.contains('hub-open')) sprintPending = { text, stay, urgent };
  else showNotice(text, 0, 0, undefined, undefined, stay, false, 'sprint', urgent);
}
function sprintSayPending() {
  const p = sprintPending;
  sprintPending = null;
  if (p) sprintSay(p.text, p.stay, p.urgent);
  sentToTrash.show(); // the same wait (#731)
}
/** The window no longer holds its sprint (#555): its messages – waiting or shown – are no longer true. */
function sprintUnsay() {
  sprintPending = null;
  if (notices.forget('sprint')) hideNotice();
}
/**
 * A message about a shared project's name is no longer true (#678): taken back, the next one shown. True = the user
 * had not closed it. Under the Projects page it is only hidden, the next one is shown when the page is left: it would
 * pass unseen there.
 */
function unsay(kind: string): boolean {
  unannounce(kind);
  const had = notices.has(kind);
  const shown = notices.shown?.kind === kind;
  if (notices.unsay(kind, hub.visible)) {
    hideNotice();
    noticeSwapped = performance.now();
  } else if (shown) noticeBar.hidden = true;
  return had;
}
function showNotice(text: string, conflicts: number, copies = 0, download?: Notice['download'], backup?: Notice['backup'], stay = false, update = false, kind?: string, urgent = !!download) {
  // A message that stays still showing: the next one waits until it is closed – never replaces it unread
  // (one of the same kind, #491: the newer one replaces it).
  if (isTitleKind(kind) && notices.shown && !noticeBar.hidden && (notices.shown.kind === kind || !sticky(notices.shown))) noticeSwapped = performance.now();
  if (notices.offer({ text, conflicts, copies, ...(download ? { download } : {}), ...(backup ? { backup } : {}), ...(stay ? { stay } : {}), ...(update ? { update } : {}), ...(kind ? { kind } : {}), ...(urgent ? { urgent } : {}) }) === 'show') renderNotice(notices.shown!);
}
/** A text whose card, note or scene is in the project no more (#827). */
function offerGone(field: string, text: string) {
  const [kind, where] = field.split(':');
  const what =
    kind === 'item' ? 'Rozepsaná položka rozpisu patřila ke scéně, která už ve scénáři není'
    : where === 'beat' ? 'Rozepsaný komentář patřil ke kartičce, která už v projektu není'
    : 'Rozepsaný komentář patřil k poznámce, která už v projektu není';
  const n: Notice = { text: `${what}: „${iso(clipText(text, OTHER_SHOWN))}“`, conflicts: 0, copies: 0, gone: { field, text, note: kind === 'comment' }, kind: goneKind(field) };
  if (notices.offer(n) === 'show') renderNotice(n);
}
/** Work not saved or data lost: as any message, read out at once by screen readers (#598). */
const showUrgent = (text: string, stay = false) => showNotice(text, 0, 0, undefined, undefined, stay, false, undefined, true);
/** An older app saved a project (#127, D-098): said when that project is the one shown. */
const olderPending = new OlderPending(() => store.locKey);
const showOlder = (loc: string) => showNotice(olderNoticeText(loc, olderPending.lost(loc)), 0, 0, undefined, undefined, false, true);
onOlderVersionSaved((loc, lost) => {
  // The canvas parts that save may have left out are named (#149) – also when its message is up already.
  const had = olderPending.lost(loc).length;
  if (olderPending.told(loc, lost)) showOlder(loc);
  else if (olderPending.isUp(loc) && olderPending.lost(loc).length > had) {
    // The only message with „Jak aktualizovat“ is this one (one per project at a time).
    if (notices.retext((n) => !!n.update, olderNoticeText(loc, olderPending.lost(loc))) === 'shown') noticeSay(notices.shown!.text);
  }
});
function renderNotice(n: Notice) {
  clearTimeout(noticeTimer);
  // Where it belongs now (#491): back in the page at once when a dialog holding it was re-rendered or removed.
  noticeHost.update();
  noticeFilter = n.copies || n.download ? 'all' : 'open';
  const dl = np<HTMLButtonElement>('#notice-download');
  dl.hidden = !n.download;
  np('#notice-update').hidden = !n.update;
  dl.textContent = 'Stáhnout kopii';
  np('#notice-backup-open').hidden = !n.backup;
  np('#notice-backup-download').hidden = !n.backup;
  np('#notice-later').hidden = !n.backup;
  np('#notice-text-copy').hidden = np('#notice-text-drop').hidden = !n.gone;
  np('#notice-text-note').hidden = !n.gone?.note;
  // Told now (#66): startup leaves this backup for the Hub from here on – until it changes. Not stored =
  // told again next time (never left unseen).
  if (n.backup) backups.tell(n.backup.id, n.backup.at);
  const show = np('#notice-show');
  show.hidden = n.conflicts === 0 && !n.download;
  // Only a copy (no conflicts): it is shown in the list, not "conflicts" (G4 UI 2.17).
  show.textContent = n.conflicts ? 'Zobrazit konflikty' : 'Zobrazit v seznamu';
  // One main action per bar: the download when there is one.
  show.classList.toggle('primary', !n.download && !n.backup && !n.gone);
  noticeBar.hidden = false;
  noticeSay(n.text, !!n.urgent, isTitleKind(n.kind) ? n.kind : undefined);
  // In a dialog its actions (for the app under it) wait until it is closed; one that stays can't be closed there.
  noticeBar.classList.toggle('keep', sticky(n));
  noticeCountdown();
}
function hideNotice() {
  clearTimeout(noticeTimer);
  noticeBar.hidden = true;
  if (notices.shown?.update) olderPending.closed();
  const next = notices.close();
  if (next) renderNotice(next);
}
/** Another project: the messages of the previous one (shown and waiting) are dropped. */
function dropNotices() {
  cloud.noticesDropped();
  notices.drop();
  olderPending.dropped();
  clearTimeout(noticeTimer);
  noticeBar.hidden = true;
}

/**
 * Leaving the Bible for a conflict asks first, like the switcher (D-088). A conflict without a place
 * or one in the title page (a dialog over the current workspace) leaves nothing, nor does one of a paragraph
 * that is no more, so nothing is asked.
 */
async function goToConflictAsked(c: MergeConflict) {
  const pl = c.place;
  const noMore = pl?.col === 'blocks' && !currentProject().blocks.some((x) => x.id === pl.item);
  const leaves = !!pl && !noMore && !(pl.col === 'f' && pl.item === 'meta');
  const to = pl?.col === 'bible' || pl?.col === 'blinks' ? 'bible' : 'editor';
  if (!leaves || (await mayLeave(state.view, to, bibleView))) goToConflict(c);
}

/** Shows where a record is: the view, the element, the marker highlighted. */
function goToConflict(c: MergeConflict) {
  const pl = c.place;
  if (!pl) return;
  if (pl.col === 'blocks') {
    // (A deleted paragraph: only the record has its text – nowhere to go, the view stays.)
    if (!currentProject().blocks.some((x) => x.id === pl.item)) return showNotice(`Tenhle odstavec už ve scénáři není.${isLineChange(c) ? ' Nepřenesená změna je v seznamu konfliktů.' : c.kind === 'deleted' ? ' Text úpravy je v seznamu konfliktů.' : ''}`, 0);
    showView('editor');
    const b = editor.getBlocks().find((x) => x.id === pl.item);
    if (!b) return;
    const m = pl.field === 'text' ? markerRange(currentProject(), c) : null;
    if (m) {
      editor.selectRange(b.id, m.start, m.end);
      conflictMarks.active = { blockId: b.id, start: m.start, end: m.end };
      conflictMarks.paint(currentProject());
    } else editor.focusBlock(b.id);
  } else if (pl.col === 'footnote') {
    // A footnote that is back in the script (#571): its paragraph.
    showView('editor');
    const m = currentProject().textMarks?.find((x) => x.note?.id === pl.item);
    if (m) editor.focusBlock(m.blockId);
  } else if (pl.col === 'notes') {
    showView('editor');
    const n = state.project.notes.find((x) => x.id === pl.item);
    if (n) editor.focusBlock(n.blockId);
  } else if (pl.col === 'bible') void openBibleEntry(pl.item);
  else if (pl.col === 'blinks') showView('bible');
  else if (pl.col === 'beats' || pl.col === 'acts' || pl.col === 'lanes' || pl.col === 'btype') showView('beats');
  else if (pl.col === 'budget') showView('budget');
  else if (pl.col === 'shots') {
    showView('shots');
    shotView.focusShot(pl.item);
  } else if (pl.col === 'f' && pl.item === 'shotOpts') openSettings();
  else if (pl.col === 'rnote' || pl.col === 'rref' || (pl.col === 'f' && pl.item === 'rstyle')) {
    showView('research');
    if (pl.col === 'rnote') researchView.focusNote(pl.item);
    else if (pl.col === 'rref') researchView.focusRef(pl.item);
  } else if (pl.col === 'rcite') {
    const c = state.project.research?.cites.find((x) => x.id === pl.item);
    showView('editor');
    if (c) editor.focusBlock(c.blockId);
  } else if (pl.col === 'alt') {
    const a = state.project.alts?.find((x) => x.id === pl.item);
    showView('editor');
    if (a && editor.blockEl(a.b)) editor.focusBlock(a.b);
    altsView.open(true, a && editor.blockEl(a.b) ? 'block' : 'all');
  } else if (pl.col === 'tr') {
    // A translation (#360, D-181): its language and field in the Překlad workspace.
    showView('translation');
    translationView.focusRecord(pl.item);
  } else if (pl.col === 'stash' || pl.col === 'sblk') {
    // The stash (#355, D-173): its panel.
    showView('editor');
    stashView.open(true);
  }
  else if (pl.col === 'f' && pl.item === 'pageLayout') pageTarget.open();
  else if (pl.col === 'sdays' || pl.col === 'strips') showView('schedule');
  else if (pl.col === 'f' && pl.item === 'meta') openTitleDialog(pl.field === 'intro' ? 'intro' : /^(hdr|ftr|hfFirst)/.test(pl.field ?? '') ? 'hf' : 'title');
  else showView('editor');
}

/**
 * A change from the conflict panel applied to a copy of the project, then shown: the script as one
 * undoable step, the other parts (Bible, Beat Board, budget, title page …) directly. `revision`: whether
 * a change of the script text counts as a revision (only „Použít druhou“, D-065).
 */
function applyFromPanel(change: (p: Project) => string | null, revision: boolean, focus?: string, side?: StepSide): string | null {
  if (isReadOnly()) return store.readOnly ? store.readOnlyWhy : 'Projekt je jen pro čtení.';
  // Typing not yet tracked is attributed as typing, before the action.
  refresh();
  const before = currentProject();
  const p = JSON.parse(JSON.stringify(before)) as Project;
  const why = change(p);
  if (why) return why;
  // A version chosen in the panel is no writing of a sprint (#300).
  sprintRemote();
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
    stripboard.history.seal();
    pr.schedule = p.schedule;
    pr.budget = p.budget;
    // The shot list too (a conflict of a shot's description / image, f/shotOpts – D-144); typing in
    // progress ends its step first, a later Zpět of an older step skips a field the panel changed.
    shotView.history.seal();
    pr.shots = p.shots;
    pr.shotOpts = p.shotOpts;
    pr.scriptColors = p.scriptColors;
    // Research (a conflict of a note's text, a source – D-149): typing in progress ends its step first.
    researchView.history.seal();
    pr.research = p.research;
    pr.work = p.work;
    // Translations (a conflict of a translation's text – D-181): typing in progress ends its step first.
    translationView.history.seal();
    pr.translations = p.translations;
    // Paragraph alternates (a conflict of an alternate's text – D-172).
    altsView.endTyping();
    pr.alts = p.alts;
    // The stash (a conflict of an item's text – D-173).
    stashView.endTyping();
    pr.stash = p.stash;
    pr.branches = p.branches; // a branch's name (D-179)
    pr.season = p.season; // a season / an episode (D-180)
    pr.episode = p.episode;
    if (p.scriptImages) pr.scriptImages = { ...pr.scriptImages, ...p.scriptImages }; // a branch's pictures (#580)
    pr.pageLayout = cleanPageLayout(p.pageLayout); // a conflict's „Použít druhou“ writes past the validation
    if (!pr.pageLayout) delete pr.pageLayout;
    pr.pageLock = cleanPageLock(p.pageLock); // a conflict's „Použít druhou“ writes past the validation
    if (!pr.pageLock) delete pr.pageLock;
    beatBoard.refreshExternal();
    shotView.refresh();
    researchView.refresh();
    citeMarks.refresh();
    bdMode.refresh();
    altsView.refresh();
    stashView.refresh();
    translationView.refresh();
    updateRevisionButton();
    updateLockButton();
  }
  markPlaces.arrived(p.blocks);
  const now = editor.getBlocks();
  // `side`: a step of its own (a branch's merge, #358) – the formatting exactly as the change left it.
  // Changed by the panel itself (another version of a footnote's text, #688): so too.
  const marksToo = JSON.stringify(p.textMarks ?? []) !== JSON.stringify(before.textMarks ?? []);
  const marksDiffer = marksToo || (side !== undefined && JSON.stringify(p.textMarks ?? []) !== JSON.stringify(editor.getTextMarks(now)));
  if (JSON.stringify(p.blocks) !== JSON.stringify(now) || marksDiffer) {
    // Synopsis / colour exactly as the action left them (emptied ones too) – in the same undo step as the
    // text, so Zpět gives them back as well (#193). The formatting moves with each element's text (#353).
    editor.replaceBlocks(p.blocks, focus, true, side, side || marksToo ? (p.textMarks ?? []) : undefined);
    state.noRevision = !revision;
    try {
      refresh();
    } finally {
      state.noRevision = false;
    }
  } else {
    if (side) editor.recordSide(side);
    setDirty(true);
    refresh();
  }
  return null;
}

/** „Ponechat moji“ / „Použít druhou“ / „Označit jako vyřešené“ / „Odstranit značku“ of one record. */
function resolveFromPanel(id: string, how: 'kept' | 'other' | 'done' | 'marker', dev?: DeviceOther): string | null {
  const c = currentProject().mergeConflicts?.find((x) => x.id === id);
  // The other version of a card's type / position would change the locked canvas (D-090 (4)).
  if (how === 'other' && (c?.place?.col === 'btype' || c?.place?.col === 'bpos') && cloud.canvasLock())
    return 'Plátno je zatím zamčené – tuto verzi půjde použít, až se načte sdílená verze projektu.';
  const why = applyFromPanel(
    (p) => {
      if (how === 'marker') return removeLeftoverMarker(p, id) ? null : 'Značku se nepodařilo najít.';
      const res = resolveConflict(p, id, how, { now: new Date().toISOString(), by: authorTag() }, dev);
      return res.ok ? null : res.why ?? 'Nepodařilo se.';
    },
    how === 'other',
    c?.place?.col === 'blocks' ? c.place.item : undefined,
  );
  if (!why && c?.place) sameplace.decided(c.place);
  return why;
}

/**
 * "Use the other" with an image version kept on this device (#35): only over "my" version, and the image
 * on the card now is kept on the device first (a Beat Board change from the panel has no undo). Checked
 * again in the same step that changes the project.
 */
async function useDeviceOther(id: string, dev: DeviceOther): Promise<string | null> {
  if (isReadOnly()) return 'Projekt je jen pro čtení.';
  const still = sameProjectStill();
  const c = currentProject().mergeConflicts?.find((x) => x.id === id);
  if (!c || c.state !== 'open' || !c.place) return 'Konflikt už je vyřešený.';
  const fit = deviceOtherFits(currentProject(), c, dev);
  if (!fit.ok) return fit.why;
  try {
    await putImageCopies([
      {
        rec: id,
        value: fit.current,
        place: c.place,
        // What it may later replace: the other version, now on the card.
        keptHash: valueHash(dev.value),
        ...(store.locKey ? { loc: store.locKey } : {}),
        title: store.name,
        ...(store.loc.kind === 'drive' && store.driveAccount ? { uid: store.driveAccount } : {}),
        role: 'mine',
      },
    ]);
  } catch {
    const go = await ask('Současný obrázek se nepodařilo uložit v zařízení (úložiště je plné nebo nedostupné). Když teď použijete druhou verzi, původní obrázek nepůjde vrátit. Pokračovat?', { ok: 'Použít druhou', cancel: 'Zrušit' });
    if (!go) return 'Nic se nezměnilo.';
  }
  if (!still()) return OTHER_PROJECT;
  return resolveFromPanel(id, 'other', dev);
}

/** A conflict copy kept in this browser opened as an unsaved project (#115) – never with its sharing. */
async function openDeviceCopy(key: string): Promise<string | null> {
  if (scriptImport.busy) return IMPORT_BUSY; // on its card (#536)
  const account = currentAccount();
  const r = await readDeviceCopy(key, account);
  if (!r) return 'Kopie už v tomto prohlížeči není.';
  const guest = r.meta.guest ? account : await cloud.guestAccountOf(r.meta.pid ?? null);
  let p: Project;
  try {
    p = normalizeProject(JSON.parse(r.content));
  } catch (e) {
    return damagedFileText(e, DAMAGED_COPY) ?? 'Kopii se nepodařilo přečíst jako projekt – stáhněte ji jako soubor.';
  }
  // Before it is loaded: a share id would link it to the live shared project (security N6).
  delete p.share;
  if (!(await beforeSwitch()) || currentAccount() !== account) return null;
  keepUnsaved(p, r.meta.title, false);
  cloud.setCopyOwner(guest); // of a colleague's project: this account's only (D-204)
  return null;
}

/** A bulk action of the panel (D-065): one undoable step for the script; how many were done. */
function bulkFromPanel(ids: string[], action: 'keep' | 'stale' | 'delete'): { done: number; failed: number; why?: string } {
  let done = 0;
  let failed = 0;
  const places = (currentProject().mergeConflicts ?? []).flatMap((c) => (ids.includes(c.id) && c.place ? [c.place] : []));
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
  if (!why) for (const x of places) sameplace.decided(x);
  return why ? { done: 0, failed: ids.length, why } : { done, failed };
}

/** Where the project lives + autosave. */
/**
 * Desktop: files outside Documents, Desktop and Downloads need access confirmed once per run (#115).
 * Not on iPadOS / Android: their dialogs give a copy (or no folders) – Save as is offered there instead.
 */
const mobileApp = /Android|iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const access: AccessGate | null =
  isTauri() && !mobileApp
    ? new AccessGate({
        can: async (path) => {
          const { exists } = await import('@tauri-apps/plugin-fs');
          return exists(path).then(
            () => true,
            (e: unknown) => !isForbidden(e),
          );
        },
        explain: (text, pickLabel) => ask(text, { ok: pickLabel, cancel: 'Zrušit' }),
        pick: async ({ defaultPath, directory }) => {
          // A folder: granted only after the check for a disk's root or the home folder (#123).
          if (directory) return pickFolderChecked(tauriFolderIO, { defaultPath, title: 'Potvrďte přístup ke složce' });
          const { open } = await import('@tauri-apps/plugin-dialog');
          // The type filter named in Czech on Windows: without one, its dialog shows „All Files (*.*)“ (#485).
          const filters = /Windows/.test(navigator.userAgent) ? [ALL_FILES] : undefined;
          const r = await open({ defaultPath, directory: false, multiple: false, title: 'Potvrďte přístup k souboru', filters });
          return typeof r === 'string' ? r : null;
        },
        turn: inTurn, // the whole of it, with picking the file
      })
    : null;

// The project locks between windows (D-071); the Hub reads which projects another window edits (#55).
const projectLocks = new ProjectLocks(lockApiFrom(window), lockBusFrom());

const store: ProjectStore = new ProjectStore({
  // Saved right after a key (Ctrl+S, the window closed): with the marks and anchors of it, as they belong to the text (#715).
  project: () => {
    trackTyped();
    return currentProject();
  },
  changed: () => {
    updateTitle();
    // Saved (or failed): the backup tells whether it holds changes not yet in the file (D-073).
    writer.storeChanged();
  },
  setRev: (rev) => {
    state.project.rev = rev;
  },
  // A newer EZDraft's version shown (#128, D-099): read-only.
  writeLevel: () => writeLevelOf(state.project),
  newerSeen: (key, rw) => rememberNewer(key, rw ?? APP_LEVEL + 1),
  applyMerged: (snapshot, merged) => {
    // Include whatever was typed while the merge was running.
    const cur = currentProject();
    // What was shown before the merged changes: kept as a version (at most every 10 min, #176).
    if (!store.readOnly || store.lockState === 'handing') keepMergeVersion(() => cur); // (a window that only reads writes nothing)
    const res = sameContent(cur, snapshot) ? null : merge3(snapshot, cur, merged, { by: authorTag() });
    const result = res ? res.project : merged;
    // The script's Zpět / Znovu stay (#248): `cur` is what was shown, the merge only adds the other side.
    // What is on the screen stays there, whatever came above it (#828).
    editor.keepPlace(() => applyRemoteProject(result, true));
    state.project.rev = result.rev;
    // A branch's base moved by a later merge into the main version (D-179, #507): this window saves it from now on.
    takeLaterBranchLink(state.project, result);
    // The store keeps what this merge holds on the device only and counts its conflicts.
    return res?.report;
  },
  // Its name and content: the store records the copy in the project's conflict list (#29).
  // Not kept: why is returned – the store says it once while it keeps failing (#118).
  saveConflictCopy: (p, why) => saveConflictCopyFile(p, why ?? 'Druhá verze projektu měla při slučování víc konfliktů, než seznam pojme.'),
  mergeNotice: (text, conflicts, copies) => showNotice(text, conflicts, copies),
  // The owner's file now holds this content: the shared project may count it as synchronised (F6b).
  fileWritten: (loc, content) => cloud.noteFile(loc, content),
  // The project file is damaged (#27): replaced only when the user agrees, after a copy is kept.
  fileDamaged: (d, offer) => void askReplaceDamaged(d, offer),
  lockChanged: () => applyReadOnly(),
  // Editing went to another window: its live copy is that window's – this session ends before it starts
  // (never two owner sessions, D-071).
  afterHandOver: (): Promise<void> => cloud.leave(),
  editingBack: () => cloud.reconnectIdle(),
  prepareHandOver: () => {
    if (bibleView.isDirty()) return 'V druhém okně je rozepsaná položka Bible – uložte ji tam nebo ji zavřete.';
    if (cloud.endingSharing) return 'V druhém okně se právě ukončuje sdílení projektu – chvíli počkejte.';
    refresh(); // what was typed into the project before it is saved
    return null;
  },
  // Renamed in another window (#52): the backup records the new location; the user is told.
  locationMoved: (name) => {
    scheduleAutosave();
    const text = `Projekt byl v jiném okně přejmenován na „${name}“.`;
    if (!hub.visible) return showNotice(text, 0);
    sayOnceSeen(text);
    void hub.show(false); // (its card)
  },
  placeMoved: (from, to) => movePlace(from, to),
  // Its unsent changes were discarded in another window (#78): what is shown stays, unsaved.
  droppedElsewhere: () => {
    state.dirty = true;
    writer.changed();
    updateTitle();
    applyReadOnly();
    scheduleAutosave();
    showUrgent('Neodeslané změny tohoto projektu byly v jiném okně zahozeny (soubor na Google Disku je poškozený). Obsah tu zůstal jako neuložený projekt – do souboru se nic nezapíše; uložte ho přes Soubor → Uložit jako, nebo ho zavřete.');
  },
  // A merge with Drive could not be shown (D-096): what is shown is an unsaved project now; the merged
  // version goes to Drive (nothing of the other device is overwritten).
  mergeFailed: (fileId, differs) => {
    failedMerge = state.project;
    state.dirty = true;
    writer.changed();
    updateTitle();
    applyReadOnly();
    scheduleAutosave();
    void mergeFailed.offer(fileId, differs);
  },
  // Desktop only (#115): elsewhere access can't be confirmed – the save error then says so.
  accessNeeded: access
    ? async (dir, file, auto) => {
        const { join } = await import('@tauri-apps/api/path');
        // Another file picked: never bound to it here (the user opens it, or uses Save as).
        return (await access.file(await join(dir, file), { auto })).kind === 'same';
      }
    : undefined,
  madeFile: (path) => noteRecent(path),
}, undefined, { locks: projectLocks });
// A file being saved through a dialog (an export): the window waits for it as for the project (#840).
holdSaves((run) => store.place(run));
/** A project file the Projects page doesn't list by itself goes among the recent ones (#848). */
async function noteRecent(path: string): Promise<void> {
  if (!listedItself(path, await store.localBase())) addRecent(path, baseName(path));
}

// The open project's file in the Google Drive trash (#731, D-260): a bar of its own, until it is solved.
const openDriveFile = () => (store.loc.kind === 'drive' && !cloud.isGuest && !store.accountLocked ? store.loc.fileId : null);
/** A bar above the page went away while it had the focus. */
function leftBar() {
  if (state.view !== 'editor') document.querySelector<HTMLElement>(`[data-workspace="${state.view}"]`)?.focus({ preventScroll: true });
  else if (!editor.restoreCaret()) editor.focusStart();
}
trashBar = new TrashBar({
  file: openDriveFile,
  restore: (id) => restoreDriveProject(id),
  // On the web a file is only downloaded and the project stays where it was: a new one on Drive there.
  saveAs: () => void cmdSaveAs(isTauri() ? 'local' : 'drive'),
  say: (t) => showNotice(t, 0),
  errText: (e) => errMsg(e),
  left: leftBar,
  restored: () => syncQueue.retryRefused(0),
});
// A newer version of it on Drive (#828, D-272): looked for after a return to the window. A live shared project gets its changes live.
newsBar = new NewsBar({
  news: () => {
    const id = openDriveFile();
    // (In the trash it can't be loaded – its own bar says so.)
    // (Under Projekty nobody sees which project it is about: said once that is left.)
    return id && !state.project.share && !trashState(id) && !document.body.classList.contains('hub-open') ? store.driveNews : null;
  },
  load: async () => {
    const r = await store.loadNewer();
    if (r === 'reopen' && store.loc.kind === 'drive') await opener.openDrive({ id: store.loc.fileId, name: `${store.name}.aidraft.json` });
    return r === 'loaded';
  },
  errText: (e) => errMsg(e),
  left: leftBar,
});
const backCheck = new BackCheck({
  ask: async () => {
    // Without access to Drive nothing is asked: coming back never leads to signing in.
    if (!openDriveFile() || state.project.share || !hasDriveAccess()) return 'skipped';
    if (!connectivity.up('drive')) return 'offline';
    return (await store.checkNewer()) ? 'asked' : 'skipped';
  },
  lost: (e) => isNetworkError(e) || e instanceof DriveTimeout || e instanceof RefreshTimeout,
  whenOnline: (fn) => connectivity.onChange('drive', (up) => up && fn()),
  inFront: () => document.visibilityState === 'visible' && document.hasFocus(),
});
window.addEventListener('focus', () => backCheck.back());
document.addEventListener('visibilitychange', () => backCheck.back());
onTrashChange(() => trashBar?.render());
onAccountChange(() => trashBar?.render());
onTrashChange(() => newsBar?.render());
onAccountChange(() => newsBar?.render());
onTrashNews((what) => projectLocks.news(what));
const sentToTrash = new SentToTrash({
  covered: () => sprintStarting || document.body.classList.contains('hub-open'),
  file: openDriveFile,
  say: (t) => showNotice(t, 0, 0, undefined, undefined, true),
});
onSentToTrash((id, name, own) => sentToTrash.add(id, iso(projectNameFromFile(name)), own));

// ------------------------------------------------------------------ project edited in another window (D-071)

/** Read-only because of the live session (viewer / safe mode) – the lock is the store's. */
let cloudReadOnly = false;
/** Editing is being taken over here (the project is loaded again before anything can be typed). */
let takingOver = false;

/** What the locked canvas says and offers (D-090 (4)); null = not locked. */
function canvasLockInfo(why: CanvasLockWhy | null): CanvasLockInfo | null {
  const why1 = 'aby se kolegům nepřepsalo rozmístění kartiček. Text, osa a mazání fungují dál.';
  // Signed in from the bar: the shared project is opened right away (no second click).
  const signIn = { label: 'Přihlásit se', run: () => void cloud.signInInteractive().then(() => cloud.reconnect()).catch(() => undefined) };
  switch (why) {
    case 'signin':
      if (!cloudConfig) return { text: `Plátno je zamčené, aby se kolegům nepřepsalo rozmístění kartiček. Text, osa a mazání fungují dál. ${NO_CLOUD}`, action: { label: 'Pracovat s kopií', run: () => void workOnCopy() } };
      return { text: `Plátno je zamčené, dokud se nepřihlásíte a nenačte se sdílená verze projektu – ${why1}`, action: signIn };
    case 'account':
      return {
        text: 'Plátno je zamčené – projekt sdílí jiný účet. Přihlaste se účtem, který ho sdílí, nebo pracujte s kopií bez sdílení (původní soubor zůstane beze změny). Text, osa a mazání fungují dál.',
        action: { label: 'Pracovat s kopií', run: () => void workOnCopy() },
      };
    case 'connect':
      return { text: `Plátno je zamčené, dokud se nenačte sdílená verze projektu – ${why1}`, action: { label: 'Připojit znovu', run: () => void cloud.reconnect() } };
    default:
      return null;
  }
}

/**
 * The open project as a new, unsaved copy without sharing (D-090 (4), another account's project): its
 * canvas may be edited; the original file is left as it is. Saved with Soubor → Uložit jako.
 */
async function workOnCopy() {
  const here = holdsHere((t) => showNotice(t, 0)); // (#775)
  if (!(await mayLose(agreed.host))) return;
  if (!(await bibleView.confirmLeave())) return;
  // What was typed in the original goes into its file first (as when switching projects); a failed
  // save is said, never dropped quietly.
  if (store.pending && !(await store.saveCurrent()) && !store.goneUnchanged && !(await ask(`Poslední změny se do původního souboru nepodařilo uložit${store.error ? ` (${store.error})` : ''}. Kopie je obsahovat bude. Přesto pokračovat?`))) return;
  // Still the same locked project (nothing else opened, not unlocked) meanwhile.
  if (!here()) return;
  const lock = cloud.canvasLock();
  if (lock !== 'account' && !(lock === 'signin' && !cloudConfig)) return;
  const p = JSON.parse(JSON.stringify(currentProject())) as Project;
  delete p.share;
  keepUnsaved(p, `${store.name || 'Projekt'} – kopie`, false);
}

/** Read-only state the panels were drawn with (they read it when drawing). */
let drawnReadOnly = false;
function applyReadOnly() {
  const lock = store.readOnly || takingOver;
  const ro = cloudReadOnly || lock;
  editor.setReadOnly(ro);
  beatBoard.setReadOnly(ro);
  translationView.setReadOnly(ro);
  document.body.classList.toggle('read-only', ro);
  document.body.classList.toggle('lock-read-only', lock);
  // Bible, budget, breakdown and schedule drawn again: their fields follow (never typed into unsaved).
  if (ro !== drawnReadOnly) {
    drawnReadOnly = ro;
    bibleView.refresh();
    budgetView.refresh();
    shotView.refresh();
    researchView.refresh();
    breakdown.refresh(true);
    stripboard.refresh();
    findBar.refresh(); // the replace row follows (#340)
  }
  renderLockBanner();
  updateTitle();
}

function renderLockBanner() {
  const s = store.lockSaid;
  const bar = $('#lock-banner');
  const btn = $<HTMLButtonElement>('#lock-take');
  // Written by a newer EZDraft (#128, D-099): read-only until this one is updated – the way out offered.
  const newer = store.newer;
  if (!takingOver && newer) {
    const web = !isTauri();
    const text = newerBannerText(newer, store.loc.kind, { unsaved: newer === 'found' && store.loc.kind === 'local' && store.pending, web });
    // On the web the newest app is loaded with the page; the desktop app is updated from its releases.
    btn.textContent = web ? 'Obnovit stránku' : 'Jak aktualizovat';
    if (web) btn.removeAttribute('aria-label');
    else btn.setAttribute('aria-label', 'Jak aktualizovat – otevře stránku s verzemi EZDraftu v prohlížeči');
    btn.title = web ? 'Načte stránku znovu – s nejnovější verzí EZDraftu.' : 'Otevře stránku s verzemi EZDraftu v prohlížeči.';
    btn.hidden = false;
    btn.disabled = false;
    lockSay(text, newer === 'found');
    return;
  }
  btn.removeAttribute('aria-label');
  // A Drive project of another account than the one signed in now (D-080): read-only, no taking over here.
  if (!takingOver && store.accountLocked) {
    const text = 'Tento projekt z Google Disku patří účtu, který tu teď není přihlášený. Přihlaste se tím účtem (vpravo nahoře), nebo projekt uložte jinam přes Soubor → Uložit jako.';
    btn.hidden = true;
    lockSay(text);
    return;
  }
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
          ? store.lockNote === 'lost' && store.lostCopy === 'failed' && store.pending
            ? 'Druhé okno se zavřelo. Vaše neuložené změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako.'
            : 'Druhé okno se zavřelo. Můžete pokračovat v úpravách.'
          : store.lockNote === 'handed' || store.lockNote === 'lost'
            ? takenText(store.lockNote, store.lostCopy, isTauri())
            : 'Tento projekt je otevřený i v jiném okně, kde se upravuje. Tady ho můžete jen číst; text nemusí být aktuální.';
  btn.textContent = s === 'free' ? 'Pokračovat v úpravách' : s === 'taking' ? 'Zkusit znovu' : store.lockNote === 'handed' || store.lockNote === 'lost' ? 'Převzít zpět' : 'Převzít úpravy';
  btn.title = 'Úpravy se přesunou sem, v druhém okně bude projekt jen ke čtení.';
  btn.hidden = s === 'handing' && !takingOver;
  btn.disabled = takingOver;
  lockSay(text, !takingOver && (s === 'taking' || store.lockNote === 'lost'));
}
/** The banner's words, for this project – said when they appear or change (#598), not at every redraw. */
let lockSaid = '';
function lockSay(text: string, urgent = false) {
  const bar = $('#lock-banner');
  const now = `${store.locKey ?? ''}\n${text}`;
  const fresh = bar.hidden || lockSaid !== now;
  lockSaid = now;
  bar.hidden = false;
  $('#lock-text').textContent = text;
  if (fresh) announce(text, { urgent });
}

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
  const loc = store.loc;
  const key = store.editKey;
  if (takingOver || !key || loc.kind === 'memory') return;
  const name = store.name;
  takingOver = true;
  applyReadOnly();
  try {
    let r = await store.takeOver();
    // A window that doesn't answer (frozen, asleep): taken over only when the user confirms it (#53).
    if (!r.ok && r.why === NO_ANSWER && store.canForce && store.editKey === key) {
      const force = await ask(
        store.forceAware
          ? 'Druhé okno neodpovídá. Převzít úpravy i tak?\n\nCo v něm zůstalo neuložené, se při jeho probuzení uloží jako konfliktní kopie v tomto zařízení.'
          : 'Druhé okno neodpovídá. Převzít úpravy i tak?\n\nDruhé okno možná používá starší verzi EZDraftu. Co v něm zůstalo neuložené, se pak po jeho probuzení sloučí s vašimi úpravami (může vzniknout konflikt).',
        { ok: 'Převzít i tak', cancel: 'Zrušit' },
      );
      if (!force) return;
      if (store.editKey !== key) return showNotice(OTHER_PROJECT, 0);
      r = await store.forceTakeOver();
    }
    if (!r.ok) {
      void notify(`Úpravy se nepodařilo převzít.\n${r.why}`);
      return;
    }
    // What the other window saved is loaded (never this window's older content). Until it is, the
    // project stays read-only ('taking'); not loaded = the lock given up again.
    const msg = await opener.reloadTakenOver(loc.kind === 'drive' ? loc.fileId : loc, name);
    if (msg) void notify(msg);
  } finally {
    takingOver = false;
    applyReadOnly();
  }
}
// The bar's button: how to update for a newer app's project (#128), else taking editing over (D-071).
$('#lock-take').addEventListener('click', () => {
  if (!store.newer || takingOver) return void cmdTakeOver();
  if (isTauri()) openUpdatePage();
  else location.reload();
});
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
  paperWrap: $('#paper-box'),
  // Typing not yet tracked (refresh runs 200 ms after the last key) goes into the revision marks and the locked
  // pages' anchors first (#345): what is sent – also right before a colleague's change is read – carries it.
  project: () => {
    if (state.localEdit) revisions.track(editor.getBlocks(), !state.noRevision);
    return state.project;
  },
  // With every key (#715): the script was read for the push already, never gone through again for the revisions.
  alts: () => state.project.alts,
  places: { hold: (k) => markPlaces.hold(k), release: (all) => markPlaces.release(all), sent: () => markPlaces.sent(), waits: () => markPlaces.waits(), takeOver: (...x) => markPlaces.takeOver(...x) },
  openShared: (pid) => openShared(pid),
  mayReplace: () => agreed.mayReplace(),
  lostWith: () => lostSentence(),
  loadShared: (p, title, same) => {
    const tell = copiedTell;
    const waits = restoredNote !== null;
    opener.loadShared(p, title, same);
    copiedTell = null;
    // Where the last changes are (#720): said over the shared version too, which replaced them.
    if (tell && waits) restoredNote = { text: tell, stay: true };
    else if (tell) showUrgent(tell, true);
  },
  applyRemote: (p, live) => {
    keepMergeVersion(currentProject);
    // Text typed here into paragraphs a collaborator moved into the stash meanwhile (#355, Z6).
    const typed = isReadOnly() ? [] : typedIntoStashed(withMarks(editor.getBlocks(), editor.marksById(), state.project.revisions.marks), state.project, p);
    applyRemoteProject(p, live, true);
    keepTyped(typed);
  },
  notCarried: (what) => showNotice(notCarriedNotice(what), 1),
  leftOver: () => sameplace.opened(),
  setReadOnly: (ro) => {
    cloudReadOnly = ro;
    applyReadOnly();
  },
  stateChanged: () => {
    updateTitle();
    chatApp?.keyChanged();
    // A colleague's project known only now: the sprint gets its place (#591).
    if (guestSeen !== cloud.guestPidShown) {
      guestSeen = cloud.guestPidShown;
      scheduleRefresh();
      // Changes of it left in a closed window's backup (#739).
      const pid = guestSeen;
      if (pid) void opener.sharedWaiting(pid).then((n) => void (n && cloud.guestPidShown === pid && sayOpened(n)));
    }
  },
  setShare: (share) => {
    chatApp?.keyChanged(); // the key until now, also right after opening (its state goes along)
    if (share) state.project.share = share;
    else {
      const was = state.project.share?.pid;
      delete state.project.share;
      if (was) unsentKeeper?.unshared(`shared:${was}`);
    }
    chatApp?.keyChanged();
    setDirty(true);
    if (!share) void store.unshared();
  },
  openHub: () => hub.show(),
  // Without a file, an own shared project lives in the window's backup (F6b): writing it is its save (#31).
  saveCurrent: async (still) =>
    store.loc.kind !== 'memory' ? store.saveCurrent(still) : still() && !!writer.key() && (await writer.write()) && still(),
  mayOpenOwn: () => !store.readOnly,
  refresh: () => refresh(),
  claimShared: () => store.claimShared(),
  holdsShared: () => store.holdsShared,
  unclaimShared: () => void store.unshared(),
  shareBlocked: () => (store.newer ? NEWER_SHARE_MSG : null),
  projectName: () => store.name,
  asFileName: sanitizeName,
  renameFile: (name) => {
    if (cloud.isGuest || sanitizeName(name) === store.name) return;
    if (store.readOnly) return flashLockBanner();
    void renameProject(name);
  },
  say: (text, kind) => showNotice(text, 0, 0, undefined, undefined, true, false, kind),
  unsay,
  saying: (kind) => notices.has(kind),
  hubShown: (): boolean => hub.visible,
  // The canvas of an own shared project's file without (part of) it: locked until the shared state is shown (D-090 (4)).
  canvasLockChanged: () => beatBoard.setCanvasLock(canvasLockInfo(cloud.canvasLock())),
  putAway: (text) => showNotice(text, 0, 0, undefined, undefined, true),
  // Owner: collaborators' changes were shown – save the file (on Google Drive after 5 s of quiet: fewer uploads;
  // a local edit still saves after the usual 1.5 s).
  fileChanged: () => {
    if (!cloud.isGuest) store.changed(store.loc.kind === 'drive' ? 5000 : undefined);
  },
  // A file's location; without one, an own shared project's backup (F6b).
  locKey: () => store.locKey ?? writer.key(),
  currentFile: () => store.currentFile() ?? writer.file(),
  // Sharing of a colleague's project ended (#60): its content stays open, unsaved (asked before it is
  // closed, kept by the window's backup) until the user saves it.
  keepUnsaved: (p, title, replace, same) => keepUnsaved(p, title, replace, same),
  // Its account signed out (D-204): what is being written in it is finished first (a window or a question over it closed).
  finishEditing: () => {
    lostTexts = unsentTexts().filter((t) => !cloud.signingOut || !agreedLoss.includes(t)); // (signed out elsewhere: nothing was agreed to)
    unsentKeeper?.leave(); // what is written stays its account's
    finishEditing();
  },
  keepGuestCopy: async (uid, pid) => {
    const p = normalizeProject(JSON.parse(JSON.stringify(currentProject())));
    const title = sanitizeName(store.name || p.meta.title || 'Sdílený projekt');
    if (!(await keepGuestCopy(uid, pid, title, p))) return false;
    copiedTell = unjoinedCopyNote(title);
    return true;
  },
  keepForAccount: (uid, pid, stored) => writer.keepForAccount(uid, pid, stored),
  localFile: async (loc) => {
    if (!isTauri()) return null;
    const { exists } = await import('@tauri-apps/plugin-fs');
    return exists(pathOfKey(loc));
  },
  endWithoutFile: async () => {
    const r = await saveSomewhere(
      'Ukončit sdílení?',
      'Kolegové ztratí přístup a živá kopie projektu se smaže z Firebase. Projekt tu není otevřený ze souboru, proto si ho nejdřív uložte. Bez uložení zůstane jen otevřený v tomto okně a v jeho záloze v tomto zařízení.',
      'Ukončit bez uložení',
    );
    return r !== null;
  },
  sharedClosed: (joined, own) => {
    const where = own
      ? 'Váš projekt bez souboru se odhlášením zavřel. Až se přihlásíte stejným účtem, najdete ho tady v Projektech.'
      : `Projekt kolegy se odhlášením zavřel, ${joined ? 'vaše úpravy v něm zůstaly' : 'jeho kopie zůstala'} v tomto zařízení. Až se přihlásíte stejným účtem, najdete ${joined ? 'ho v části Sdíleno se mnou' : 'ji tady v Projektech'}.`;
    hub.tell(where + lostSentence());
  },
  closeShared: () => {
    const o = attempts.begin(); // an opening still running ends without loading
    showSample();
    o.done = true;
    showView('editor');
    void hub.show();
  },
  beforeSignOut: async (signal) => (await placedBefore(store, signal)) && (await mayLoseDrafts(signal)),
  mayCloseShared: async (uid, stored, seen) => {
    agreedLoss = [];
    // What is written and not sent goes with the project (#758).
    const texts = unsentTexts();
    if (texts.length) {
      const lost = await chooseAction(
        'Zavřít projekt s rozepsaným textem?',
        lossText(texts, `Odhlášením se ${cloud.ownCopy ? 'sdílený projekt' : 'projekt kolegy'} zavře a rozepsaný text se ztratí`),
        [
          { value: 'keep', label: 'Nechat otevřený' },
          { value: 'close', label: 'Zahodit a odhlásit' },
        ],
        null,
      );
      if (lost !== 'close') return false;
      agreedLoss = texts;
    }
    if (!(await bibleView.confirmLeave()) || !(await seen())) return false;
    // Joined: what was typed is in the account's shared copy on this device.
    if (await stored()) return true;
    const at = noteFocus();
    finishEditing(); // what is judged is what will be closed
    const may = await writer.mayClose(
      uid,
      async () =>
        (await chooseAction(
          'Zavřít projekt bez uložení v tomto zařízení?',
          'Projekt se do tohoto zařízení nevejde (úložiště je plné). Úpravy, které se ještě neodeslaly, zůstanou jen ve staženém souboru. Než projekt zavřete, zkontrolujte, že se soubor opravdu stáhl.',
          [
            { value: 'keep', label: 'Nechat otevřený' },
            { value: 'close', label: 'Zavřít a odhlásit' },
          ],
          null,
        )) === 'close',
    );
    if (may !== 'yes') giveBack(at, false); // the project stays open
    if (may !== 'full') return may === 'yes';
    void notify('Otevřený projekt se nepodařilo uložit do tohoto zařízení (úložiště je plné), odhlášením by se ztratil. Nejdřív ho uložte přes Soubor → Uložit jako, pak se odhlaste.');
    return false;
  },
  saveConflictCopy: async (p, why, uid) => {
    const kept = await saveConflictCopyFile(p, why, uid ?? null);
    // Not kept: the controller says it once, with why and what it means (#33).
    if ('error' in kept) return kept;
    // Into the conflict list, so collaborators see it (K1c): kept by the union when the shared
    // state is shown, then sent and saved. Only into the project that was copied; the id from the
    // content that was written.
    if (state.project === p) {
      const rec = sharedCopyConflict(p.share?.pid ?? '', kept.name, kept.content, authorTag());
      addConflicts(p, [rec]);
      // Made here: never announced to this device as another device's copy (#29).
      void noteCopiesSeen([rec]);
    }
    return true;
  },

});

// Versions of Drive projects on the owner's Drive (#184, D-125): one window at a time per version (never two files).
syncQueue.register('drive-version', versionDelivery({ enabled: () => getSetting('driveVersions') === 'on' }), { exclusive: true, lanes: 1 });

// The sign-in still being restored (a network that does not answer – #606): the account that stayed signed in.
setAccountSource(() => (cloud.user ? { uid: cloud.user.uid, name: nameOfAccount(cloud.user) } : wasSignedIn() ? lastAccount() : null));

// Background sync status (outbox + connection) in the status bar.
/** A colleague's project restored and being joined to its sharing: told only if that fails (#739) – its shared version clears it. */
let unjoined: { pid: string; text: string } | null = null;
const refusedSaid = new OnceSaid({ urgent: true });
syncQueue.subscribe((s) => {
  sayUnjoined();
  const el = $('#sync-status');
  // A target refusing its changes for good (a damaged file on Drive, #78): said plainly, not as "sending".
  const refused = s.refused && !s.down.includes(s.refused.kind === 'yjs' ? 'firebase' : 'drive')
    ? // A full Drive is the account's, not one project's (#185): no "another project" note.
      `⚠ Neodesláno – ${s.refused.short}${s.refused.kind === 'drive-save' && s.refused.code !== 'drive-full' && !(store.loc.kind === 'drive' && store.loc.fileId === s.refused.key) ? ' (jiný projekt na Google Disku)' : ''}`
    : '';
  // Refused by one service while the other doesn't answer (#682): both said.
  const down = refused && s.down.length ? ` · ${downText(s).replace(/^⏸ /, '')}` : '';
  const text = refused
    ? '⚠ Neodesláno'
    : s.down.length
    ? downText(s)
    : s.pending > s.waiting
      ? `⏳ Odesílám ${s.pending - s.waiting} ${s.pending - s.waiting === 1 ? 'změnu' : s.pending - s.waiting < 5 ? 'změny' : 'změn'}…${s.lastError ? ' (zkusím znovu)' : ''}`
      : s.waiting
        ? // Kept for a project that is not open here with the right to edit (closed, or read-only – #59), or for another reason (#672).
          waitingText(s, [cloud.info?.pid, state.project.share?.pid, store.loc.kind === 'drive' ? store.loc.fileId : null], !isReadOnly(), cloud.connectingPid)
        : // Versions going to Drive (#184): said apart from the project's changes.
          s.versions
          ? `⏳ Ukládám ${s.versions} ${s.versions === 1 ? 'verzi' : s.versions < 5 ? 'verze' : 'verzí'} na Google Disk…`
          : '';
  // Rebuilt only when it changes: the status is emitted often, a focused „Co s tím?“ must stay (#78).
  const sig = `${text}\u0000${refused}${down}\u0000${s.refused?.code ?? ''}`;
  // Refused for good: said once, until all is sent (#598).
  if (refused) refusedSaid.tell(refused, refused.replace(/^⚠ /, ''));
  else if (s.online && !s.pending) refusedSaid.reset();
  if (el.dataset.sig !== sig) {
    el.dataset.sig = sig;
    el.textContent = text;
    el.dataset.state = refused ? 'error' : '';
    // Everything else in the bar gives way to its buttons (#706, cloud.css).
    $('#global-bar').classList.toggle('sync-refused', !!refused);
    if (refused) {
      const said = document.createElement('span');
      said.className = 'sync-text';
      said.textContent = text;
      el.replaceChildren(said);
    }
    // The reason after „⚠ Neodesláno“ and its buttons (left out on a narrow window – the Hub explains it):
    // last, so a bar too narrow for it cuts the reason, never the buttons (#218, #706).
    let why: HTMLElement | null = null;
    if (refused) {
      why = document.createElement('span');
      why.className = 'sync-why';
      why.textContent = refused.replace(/^⚠ Neodesláno/, '') + down;
    }
    // Drive keeps refusing (#185: full, the file gone, no permission, a limit): once fixed on Drive,
    // sent at once – not after the half hour. The same with room made on the device (D-244).
    if (refused && canRetry(s.refused!.code)) {
      // Too large for Drive and open here (#192, D-131): never stuck – its own copy saved as a file. Two
      // buttons at most (the bar's start clips a third): no „Zkusit znovu“ then – tried again on coming
      // back to the app and at once when it is saved small enough.
      const openLarge = s.refused!.code === 'drive-large' && store.loc.kind === 'drive' && store.loc.fileId === s.refused!.key;
      if (!openLarge) {
        const again = document.createElement('button');
        again.type = 'button';
        again.className = 'sync-fix';
        again.textContent = 'Zkusit znovu';
        again.setAttribute('aria-label', 'Zkusit znovu odeslat změny na Google Disk');
        again.addEventListener('click', () => syncQueue.flushSoon('drive'));
        el.append(' ', again);
      }
      if (openLarge) {
        const asFile = document.createElement('button');
        asFile.type = 'button';
        asFile.className = 'sync-fix';
        asFile.textContent = 'Uložit jako…';
        asFile.setAttribute('aria-label', 'Uložit projekt jako soubor v tomto zařízení');
        asFile.addEventListener('click', () => void cmdSaveAs('local'));
        el.append(' ', asFile);
      }
      // Too large (#218): the way out for any project (open, download, discard) is in the Hub.
      if (s.refused!.code === 'drive-large') {
        const fix = document.createElement('button');
        fix.type = 'button';
        fix.className = 'sync-fix';
        fix.textContent = 'Co s tím?';
        fix.setAttribute('aria-label', 'Co s tím? Neodeslané změny v Projektech');
        fix.addEventListener('click', () => void hub.showUnsent());
        el.append(' ', fix);
      }
    }
    // A damaged Drive file: the way out (restore on Drive, open / save elsewhere, discard) is in the Hub.
    else if (refused && s.refused!.kind === 'drive-save') {
      const fix = document.createElement('button');
      fix.type = 'button';
      fix.className = 'sync-fix';
      fix.textContent = 'Co s tím?';
      fix.setAttribute('aria-label', 'Co s tím? Neodeslané změny v Projektech');
      fix.addEventListener('click', () => void hub.showUnsent());
      el.append(' ', fix);
    }
    if (why) el.append(why);
  }
  el.hidden = !text;
  el.title = refused ? s.refused!.detail : (s.lastError ?? '');
});

// Back in the app (maybe after making room or restoring the file on drive.google.com): a refused
// delivery is tried again now (at most every 90 s, #185).
window.addEventListener('focus', () => {
  syncQueue.retryRefused();
  syncQueue.recount();
});
window.addEventListener('focus', () => seasonView.focused());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  syncQueue.retryRefused();
  syncQueue.recount();
});

// What one window sent, or did with the backups after closed windows, the others say too (#706).
projectLocks.setNews((what) => {
  if (takeTrashNews(what)) return;
  if (what === 'backup') return hub.backupsChanged();
  syncQueue.recount(what);
  if (what.startsWith('drive-save:')) hub.backupsChanged();
});
syncQueue.onSent = (kind, key) => {
  projectLocks.news(`${kind}:${key}`);
  if (kind !== 'drive-save') return;
  // Judged now, whether or not the Projects page is shown: many saves later it could no longer be told.
  void backups.noteSent(key).finally(() => hub.backupsChanged());
};

const hub = new ProjectsHub({
  cloud,
  store,
  current: () => {
    if (!state.project.blocks.some((b) => b.text.trim()) && store.loc.kind === 'memory') return null;
    const where = cloud.isGuest
      ? `Sdílený projekt (${cloud.info?.ownerName || 'kolega'})`
      : store.loc.kind === 'memory' && state.project.share
        ? `👥 Sdíleno živě, ${cloud.info?.hasFile ? 'soubor je jinde' : 'zatím bez souboru'}` // (without one its card is on this page, #831)
        : `${store.loc.kind === 'memory' ? 'Rozepsáno, zatím neuloženo' : store.where}${state.project.share ? ' · 👥 sdíleno živě' : ''}`;
    return { name: projectName(), where };
  },
  sampleShown: () => writer.showingSample && !state.dirty,
  cloudLast: () => backups.cloudLast,
  opening: () => opener.starting,
  openSettings: () => openSettings(),
  // The start page left: a sprint's message kept for then is shown (#532).
  hidden: () => {
    sprintSayPending();
    // The open project shown again, however the Projects page was left (#566). A name told now comes in the place of
    // the older one (#678).
    void cloud.projectShown().finally(() => {
      if (!hub.visible && notices.uncover()) hideNotice();
    });
    newsBar?.render(); // kept back under Projekty (#828)
  },
  continueCurrent: () => {
    // The start is still opening the window's project (D-242): it goes on, the project is shown once it is open.
    if (opener.continueStart()) return;
    // The project open now is the choice: an opening still running ends without loading (F8) – its live
    // session joined again if that opening left it already (#229; nothing happens while still joined).
    attempts.supersede();
    void cloud.projectShown(); // a lost access said while the Projects page was shown (#566) – before any reconnection
    if (!store.readOnly) void cloud.reconnect(true);
    hub.hide();
    showView(state.view);
    unsentKeeper?.loaded(); // (what waited for a free field)
    if (state.view === 'editor') editor.focusStart();
    showRestoredNote();
  },
  newProject: (t, title, where) => newFromTemplate(t, title, where),
  openFile: () => cmdOpen(),
  importFile: () => scriptImport.pick(),
  openLocal: async (p) => {
    const { join } = await import('@tauri-apps/api/path');
    // Reported by the opener already; the Hub doesn't wait for it (never an unhandled rejection, G4 #229).
    await openFromPath(await store.nowAt(await join(p.dir, p.file))).catch(() => undefined);
  },
  openDrive: (f) => openFromDrive(f),
  openShared: (pid) => openShared(pid),
  saveShared: async (pid) => {
    await openShared(pid);
    // (Not opened, or it is somebody else's or in a file: nothing to save.)
    if (state.project.share?.pid === pid && store.loc.kind === 'memory') await saveSomewhere('Uložit sdílený projekt', 'Kolegové v něm píšou dál. Vy budete mít i svůj soubor.');
  },
  trashDrive: (f) => trashDrive(f),
  openRecent: async (at) => {
    const r = { ...at, path: await store.nowAt(at.path) };
    try {
      // Told here only (why: gone, no access…) – never twice (G4 #229).
      await opener.openPath(r.path, false);
    } catch (e) {
      // Only a file that is gone leaves the list – never one that only lacks access, nor because another
      // file picked in the access dialog failed to open (#115, G4 Z2).
      if (await recentGone(r.path)) {
        removeRecent(r.path);
        void notify(`Soubor „${r.name}“ se nepodařilo otevřít (byl přesunut nebo smazán?).\n${errMsg(e)}`);
        // Still shared: its card without a file (#831).
        void localKeyOf(r.path).then((k) => cloud.fileGone(k)).then((shared) => shared && hub.listsChanged()).catch(() => undefined);
      } else if (isForbidden(e)) void notify(access ? `K souboru „${r.name}“ nebyl potvrzen přístup – zůstává v seznamu, zkuste ho otevřít znovu.` : `K souboru „${r.name}“ nemá aplikace přístup – zůstává v seznamu.`);
      else void notify(`Soubor „${r.name}“ se nepodařilo otevřít.\n${errMsg(e)}`);
    }
  },
  recent: () => recentFiles(),
  newerKeys: () => newerKeys(),
  seasonKind: (key) => seasonKindOf(key),
  editedElsewhere: () => projectLocks.editedElsewhere(),
  forgetRecent: (p) => removeRecent(p),
  isDesktop: () => isTauri(),
  backups: () => {
    // A window closed or crashed while Projekty are shown: its card comes by itself (#731).
    void backups.watchWindows(() => hub.backupsChanged());
    return backups.list();
  },
  restoreBackup: (id) => restoreBackup(id),
  downloadBackup: (id) => downloadBackup(id),
  discardBackup: (id, at) => backups.discard(id, at),
  openRescued: async (pid) => {
    if (scriptImport.busy) return IMPORT_BUSY; // on its card (#536)
    // Read before the open project (and its live session) is left (#229): nothing changes when it can't be.
    const account = currentAccount();
    const r = await cloud.rescuedProject(pid);
    if (!r) return 'Zachráněnou verzi se nepodařilo načíst.';
    if (!(await beforeSwitch()) || currentAccount() !== account) return null;
    keepUnsaved(r.project, r.title, false);
    cloud.setCopyOwner(account, r.own); // a colleague's project: this account's only (D-204)
    return null;
  },
  unsentDamaged: () => store.unsentDamaged(),
  openUnsent: async (u) => {
    // Open here, bound to the damaged file: kept open as an unsaved project (never written into the file).
    if (await detachDamaged(u.fileId)) {
      hub.hide();
      showView(state.view);
      return null;
    }
    return scriptImport.busy ? IMPORT_BUSY : openAsUnsaved(u.content, u.title); // #536
  },
  downloadUnsent: async (u) => projectFile(u.content, `${u.title} (neodesláno)`),
  discardUnsent: (u) => discardUnsent(u),
  droppedVersions: () => store.listDropped(),
  openDropped: async (d) => {
    if (scriptImport.busy) return IMPORT_BUSY; // #536
    const c = await store.droppedContent(d.key);
    return c === null ? 'Zahozené změny už tu nejsou (smazalo je jiné okno).' : openAsUnsaved(c, d.title);
  },
  downloadDropped: async (d) => {
    const c = await store.droppedContent(d.key);
    return c === null ? 'Zahozené změny už tu nejsou (smazalo je jiné okno).' : projectFile(c, `${d.title} (zahozeno)`);
  },
  deleteDropped: (d) => store.deleteDropped(d.key, d.at),
  deviceCopies: () => listDeviceCopies(currentAccount()),
  // A project copy downloaded with its stamp raised (#297 G4); an image (data URL) stays as it is.
  readDeviceCopy: async (key) => ((c) => (c === null ? null : withContentLevelJson(c)))((await readDeviceCopy(key, currentAccount()))?.content ?? null),
  openDeviceCopy: (key) => openDeviceCopy(key),
  deleteDeviceCopy: (key, at) => deleteDeviceCopy(key, at, currentAccount()),
  confirmFolder: access ? (d) => access.folder(d, { auto: false, why: 'se ukázaly její projekty' }) : undefined,
  // Project libraries (D-164): where files can be confirmed (the desktop), not iPadOS / Android.
  libraries: access ? () => listLibraries().then((l) => l.map((x) => x.path)) : undefined,
  addLibrary: access ? (d) => addLibrary(tauriFolderIO, { start: d }).then((r) => (r === null ? null : r.added ? 'added' : 'already')) : undefined,
});
// Nastavení → Knihovny projektů (D-164), on the desktop.
if (access) registerSettingsSection(librarySection({ io: tauriFolderIO, changed: () => void (hub.visible ? hub.show(false) : undefined), errMsg: (e) => errMsg(e) }));
// Nastavení → Zotero (#285, D-193): the read-only key, the local program on the desktop.
registerSettingsSection(zoteroSettingsSection());

/** A shared project opened by its card or its link. */
async function openShared(pid: string): Promise<void> {
  if (scriptImport.busy) return void notify(IMPORT_BUSY); // #536
  const uid = cloud.user?.uid;
  if (await opener.joinsStart(`shared:${pid}`)) return; // the start is opening it (#739)
  // The own one is open here already, also from its file (#831): never a second time without it.
  if (uid && state.project.share?.pid === pid && state.project.share.owner === uid && !(cloud.applyFailed && store.loc.kind === 'memory')) return hub.goOn();
  if (!(await beforeSwitch(cloud.shows(pid))) || cloud.user?.uid !== uid) return; // chosen by another account (D-215)
  await agreed.during(() => cloud.openCloud(pid, false, false, true));
  if (cloud.isGuest || cloud.info?.pid === pid) afterOpen(); // (also the own one, #831)
  // Its shared content shown now: the script status remembered for its card (#566).
  if (cloud.guestPidShown) workApp?.remember();
}

/** The project bound here is the damaged Drive file (#78): kept open, unsaved (asked before it is closed). */
async function detachDamaged(fileId: string): Promise<boolean> {
  if (!(await store.detachDamaged(fileId))) return false;
  state.dirty = true;
  writer.changed();
  updateTitle();
  scheduleAutosave();
  return true;
}

/** The project whose merge could not be shown: only over it is its file the same project again (#761). */
let failedMerge: Project | null = null;
/** A merge with Drive could not be shown (D-096): what to do with the window's version is asked. */
const mergeFailed = new MergeFailed({
  ask,
  name: () => store.name,
  content: () => currentProject(),
  commit: () => {
    try {
      footnotes.refresh(); // one whose mark is gone: its text goes to the conflicts
      footnotes.close(true);
    } finally {
      const f = document.activeElement;
      if (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) {
        f.blur();
        f.focus({ preventScroll: true }); // „Později“: written on in it
      }
    }
  },
  saveAs: () => cmdSaveAs('local'),
  reopen: (id, name) => opener.openDrive({ id, name: `${name}.aidraft.json` }, state.project === failedMerge),
});

/**
 * Content kept on the device (#78) opened as an unsaved project; a message for the card, or null. `owner`: made
 * from a colleague's project – that account's only (D-204).
 */
async function openAsUnsaved(content: string, title: string, owner: string | null = null, own = false): Promise<string | null> {
  let p: Project;
  try {
    p = normalizeProject(JSON.parse(content));
  } catch (e) {
    return damagedFileText(e, DAMAGED_COPY) ?? 'Obsah se nepodařilo přečíst jako projekt – stáhněte ho jako soubor.';
  }
  const account = currentAccount();
  if (!(await beforeSwitch()) || currentAccount() !== account) return null;
  keepUnsaved(p, title, false);
  cloud.setCopyOwner(owner, own);
  return null;
}

/** A project's content as a file to save (Hub „Stáhnout“, two steps – #115). */
function projectFile(content: string, title: string): Prepared {
  // The stamp raised to what the content needs (#297 G4): an older app opens such a copy read-only.
  return { name: `${sanitizeName(title)}.aidraft.json`, content: withContentLevelJson(content), filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
}

const DISCARD_MSG: Record<Exclude<DiscardResult, 'discarded' | 'open'>, string> = {
  changed: 'Mezitím přibyly další změny – nic nebylo zahozeno. Zkontrolujte je a zkuste to znovu.',
  repaired: 'Soubor na Google Disku je teď v pořádku – změny se odešlou samy, nic nebylo zahozeno.',
  elsewhere: 'Projekt upravuje jiné okno – zahoďte změny tam, nebo ho tam zavřete.',
  busy: 'Projekt se právě odesílá nebo otevírá – zkuste to za chvíli znovu.',
  account: 'Přihlášený účet se změnil – nic nebylo zahozeno.',
  storage: 'Úložiště v zařízení teď nejde zapsat – nic nebylo zahozeno.',
};

/** Too large no more (#218): sent as usual. */
const SENDABLE_MSG = 'Projekt teď není větší než 200 MB (v zařízení ani na Google Disku) – změny se zkusí odeslat znovu, nic nebylo zahozeno.';

/** Hub: „Zahodit“ unsent changes of a damaged Drive file (#78) or a project too large (#218). A message for the card, or null (done). */
async function discardUnsent(u: UnsentDamaged): Promise<string | null> {
  let r: DiscardResult;
  const repaired = u.why === 'large' ? SENDABLE_MSG : DISCARD_MSG.repaired;
  try {
    // Bound here: kept open as an unsaved project first (another keystroke would queue the changes
    // again) – only once they are known to be still unsendable (checked again when dropping).
    if (store.loc.kind === 'drive' && store.loc.fileId === u.fileId) {
      if (!(await store.stillUnsendable(u))) return repaired;
      if (!(await detachDamaged(u.fileId))) return DISCARD_MSG.elsewhere;
    }
    r = await store.discardDamaged(u.token);
  } catch (e) {
    if (e instanceof DriveGone) return 'Soubor na Google Disku už neexistuje (byl smazán nebo je v koši) – nic nebylo zahozeno. Otevřete změny jako neuložený projekt a uložte je přes Soubor → Uložit jako.';
    return u.why === 'large'
      ? `Zahodit lze jen online (ověří se, že je projekt pořád větší než 200 MB): ${errMsg(e)}`
      : `Zahodit lze jen online (ověří se, že je soubor na Disku pořád poškozený): ${errMsg(e)}`;
  }
  if (r === 'repaired') return repaired;
  // Shown in the Hub (the card is gone; the window's notice is hidden under the Hub).
  if (r === 'discarded') {
    return `Neodeslané změny projektu „${u.title}“ byly zahozeny a uloženy mezi zahozené změny níže. Soubor na Google Disku zůstal beze změny.${u.shared ? ' Sdílená kopie projektu (a kolegové) o změny nepřišla.' : ''}`;
  }
  return r === 'open' ? DISCARD_MSG.busy : DISCARD_MSG[r];
}

/**
 * A colleague's shared project whose sharing ended (#60): its content stays open, unsaved (asked
 * before it is closed, kept by the window's backup) until the user saves it. `replace` = it is the
 * open project already (only marked unsaved), otherwise it is loaded (`same` = over another version of the same project).
 */
function keepUnsaved(p: Project, title: string, replace: boolean, same = false) {
  if (!replace) {
    const tell = same ? copiedTell : null; // where the version it replaces is (#767)
    opener.loadShared(p, title, same);
    if (tell) showUrgent(tell, true);
    hub.hide();
    showView(state.view);
  }
  state.dirty = store.loc.kind === 'memory';
  writer.changed();
  updateTitle();
  scheduleAutosave();
}

function projectName(): string {
  // A file name, a Drive name or a shared title: shown without invisible characters (D-120).
  return stripInvisible(cloud.isGuest ? (cloud.info?.title ?? store.name) : store.name);
}

const writtenForms = watchForms(document);
/** Written and not sent, added or confirmed yet – the web and the desktop app ask by it (#758). */
const writtenTexts = (): string[] =>
  unsentNames({
    comment: unsentDraft((key) => remoteGone.has(key) || draftItemThere(key)) || !!unsentKeeper?.hasHomeless,
    message: !!chatApp?.chat.unsent,
    item: breakdown.unsent,
    task: !!workApp?.view.unsent,
    forms: writtenForms(),
  });
/** … that would be lost: what is kept in this device comes back with its project (#827). `leaving` = with the project closed, the window stays. */
const unsentTexts = (leaving = false): string[] =>
  unsentKeeper?.safe(leaving) ? unsentNames({ comment: false, message: false, item: false, task: false, forms: writtenForms() }) : writtenTexts();
/** Until the start learns who is signed in (without a network it may not): the one signed in last, as with its settings. */
let accountTold = false;
unsentKeeper = new UnsentKeeper({
  store: new UnsentStore({ storage: storageOf('localStorage'), locks: lockApiFrom(window) }),
  place: () => {
    if (attempts.midSwitch()) return undefined;
    // (Also the file of a shared project: the same one without it, #831.)
    const pid = state.project.share?.pid ?? (store.locKey ? null : cloud.shownGuestPid);
    if (pid) return `shared:${pid}`;
    return store.locKey ?? (writer.showingSample && !state.dirty ? null : `mem:${writer.id}`);
  },
  file: () => (state.project.share ? store.locKey : null),
  own: () => !!state.project.share,
  account: () => currentAccount() ?? (accountTold || !wasSignedIn() ? null : (lastAccount()?.uid ?? null)),
  there: (kind, id) => (kind === 'comment' ? draftItemThere(id) : state.scenes.some((s) => s.id === id)),
  counts: (key) => remoteGone.has(key) || draftItemThere(key),
  waits: () => !!state.project.share || !!cloud.shownGuestPid,
  views: { chat: () => chatApp?.chat, work: () => workApp?.view, breakdown: () => breakdown },
  offer: ({ field, text }) => offerGone(field, text),
  unoffer: (field) => void unsay(goneKind(field)),
  waiting: (names) => showNotice(`V zařízení čeká k tomuto projektu ještě jiný rozepsaný text (${names.join(', ')}). Jeho pole je už vyplněné, vrátí se do něj, až ho uvolníte a projekt znovu otevřete.`, 0, 0, undefined, undefined, true, false, 'unsent:waiting'),
  putAway: (kept) =>
    kept
      ? showNotice('Rozepsaný text zůstal v tomto zařízení u účtu, který ho napsal. Po jeho přihlášení bude zpátky ve svém poli.', 0)
      : showUrgent('Rozepsaný text se nepodařilo uložit do tohoto zařízení a odhlášením účtu se ztratil.', true),
});
onAccountChange(() => {
  accountTold = true;
  unsentKeeper?.accountChanged();
});
/** Signing out with a project that stays open: its texts leave the fields, asked when they could not be stored. */
async function mayLoseDrafts(signal: AbortSignal): Promise<boolean> {
  if (cloud.copyOwner || unsentKeeper?.safe()) return true; // (a project that closes: mayCloseShared)
  const forms = writtenForms();
  const texts = writtenTexts().slice(forms.length);
  if (!texts.length) return true;
  return (await chooseAction('Odhlásit se?', lossText(texts, 'Do tohoto zařízení se nepodařilo uložit rozepsaný text, odhlášením se ztratí'), [{ value: 'out', label: 'Zahodit a odhlásit' }], 'Zrušit', signal)) === 'out';
}
const agreed = new Agreed(document, { unsent: () => unsentTexts(true), ask });
/** What the user agreed to lose by signing out, and what the project closed by another sign-in or sign-out took with it. */
let agreedLoss: string[] = [];
let lostTexts: string[] = [];
const lostSentence = () => (lostTexts.length ? ` Co jste měli rozepsané, se nezachovalo: ${lostTexts.join(', ')}.` : '');

/** What is being written goes into the open project now (a footnote, a field, a Bible entry); windows over it close. */
function finishEditing() {
  footnotes.close(true);
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // a field writes its text when left
  titleView.finish();
  document.querySelectorAll<HTMLDialogElement>('dialog[open]:not(.cloud-dialog)').forEach((d) => d.close());
  bibleView.finish();
  refresh();
}

/** The sample: shown until a project is restored / opened, and after a colleague's project was closed (D-204). Not saved anywhere. */
function showSample() {
  const p = newProject(sampleBlocks());
  p.meta.title = 'Ukázkový scénář';
  // Its name first: what is drawn and kept (a running sprint) while it is loaded never has the closed project's (D-204).
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  loadProject(p);
  writer.showingSample = true;
}

/** Window title + status bar (name, where it is saved, save state). */
function updateTitle() {
  const name = projectName();
  const unsaved = state.dirty && store.loc.kind === 'memory' && !cloud.isGuest;
  void setWindowTitle(`${unsaved ? '• ' : ''}${name} – AIDraft`);
  showText($('#doc-name'), name + (unsaved ? ' •' : ''));
  $('#doc-name').title = store.where;
  const st = $('#save-status');
  showText(st, cloud.isGuest ? '' : store.statusText());
  st.dataset.state = store.error ? 'error' : store.pending ? 'pending' : 'ok';
  st.hidden = !st.textContent;
  // „⚠ Neuloženo“ in the status bar: said once, until the project is saved (each retry fails the same, #598).
  if (store.error) {
    if (!cloud.isGuest) saveError.tell(store.error, `Neuloženo: ${store.error}`);
  } else if (!store.pending) saveError.reset();
  newsBar?.render(); // sent, loaded, another project (#828)
  unsentKeeper?.check();
  trashBar?.render(); // another project, or saved elsewhere (#731)
  cloud.titleCheck(); // the name shown may be another one now (#678)
}

/** Collaborators' changes merged into the open document; `keepHistory`: the script's Zpět / Znovu stay (#248); `shared`: as the shared document has them. */
function applyRemoteProject(p: Project, keepHistory = false, shared = false) {
  const pr = state.project;
  // A writing sprint counts what was typed here so far, never what this brings (#300, D-155).
  sprintRemote();
  sameplace.before();
  markPlaces.look();
  editor.applyExternal(p.blocks, keepHistory, p.textMarks ?? []);
  // All of them: a comment may be started after the card is gone (its inspector stays while written in).
  const had = discussed(pr);
  // A footnote whose bubble is open removed by a collaborator (#359): the bubble goes too.
  footnotes.refresh();
  // Pictures of image paragraphs (#359): theirs added (saving keeps only those shown), drawn once they are here.
  if (p.scriptImages) pr.scriptImages = { ...pr.scriptImages, ...p.scriptImages };
  editor.refreshImages();
  // A scene a collaborator deleted is not this device's edit: its shots are never deleted here (D-144).
  knownScenes = editor.blockIds();
  pr.meta = p.meta;
  pr.plotLines = p.plotLines;
  pr.pageSize = p.pageSize;
  pr.noteTags = p.noteTags;
  pr.notes = p.notes;
  pr.revisions = p.revisions;
  pr.sceneLock = p.sceneLock;
  // Locked pages (#345): the shared ones.
  if (p.pageLock) pr.pageLock = p.pageLock;
  else delete pr.pageLock;
  // The shared document's write level (#140): kept in the stamp, saved with the file.
  pr.rev = withWriteLevel(pr.rev, writeLevelOf(p));
  // Beat Board content from collaborators (incl. canvas positions / types); the local view stays.
  // A local change in progress goes into its undo step first (never mixed with theirs).
  beatBoard.beforeExternal();
  applySharedBoard(pr.beatBoard, p.beatBoard);
  pr.bible = p.bible;
  // Its history as the shot list's below (D-273).
  if (keepHistory) stripboard.history.seal();
  else stripboard.history.clear();
  pr.schedule = p.schedule;
  pr.budget = p.budget;
  // The shot list (D-144): the shared one – the local list is no longer partial (its pushes may delete).
  // Typing in progress ends its step (never joined with theirs); a document opened anew (not live
  // changes) drops the history, as the script's does.
  if (keepHistory) shotView.history.seal();
  else shotView.history.clear();
  pr.shots = p.shots;
  pr.shotOpts = p.shotOpts;
  shotsPartial.delete(pr);
  // The colours of the script (D-147): the shared ones – the local ones are no longer partial.
  pr.scriptColors = p.scriptColors;
  colorsPartial.delete(pr);
  // Research (D-149): the shared one – the local one is no longer partial; history as the shots'.
  if (keepHistory) researchView.history.seal();
  else researchView.history.clear();
  pr.research = p.research;
  researchPartial.delete(pr);
  // Assignments, statuses and tasks (D-174): the shared ones – the local ones are no longer partial.
  pr.work = p.work;
  workPartial.delete(pr);
  // Paragraph alternates (D-172): the shared ones – the local ones are no longer partial; typing into one ends its step.
  altsView.endTyping();
  pr.alts = p.alts;
  altsPartial.delete(pr);
  // Translations (D-181): the shared ones – the local ones are no longer partial; history as research's.
  if (keepHistory) translationView.history.seal();
  else translationView.history.clear();
  pr.translations = p.translations;
  translationsPartial.delete(pr);
  // The stash (D-173): the shared one; the local one is no longer partial.
  stashView.endTyping();
  pr.stash = p.stash;
  stashPartial.delete(pr);
  // Branches of the project (D-179): the shared records; the local list is no longer partial.
  pr.branches = p.branches;
  branchesPartial.delete(pr);
  // A TV season / an episode (D-180): the shared records.
  pr.season = p.season;
  pr.episode = p.episode;
  // The chat (D-182): the shared messages and options – the local ones are no longer partial.
  pr.chat = p.chat;
  pr.chatOpts = p.chatOpts;
  chatPartial.delete(pr);
  chatApp?.remoteApplied();
  branchView.refresh();
  // The target page count and layout (D-148): the shared ones (an older app's document has none = standard).
  pr.pageLayout = p.pageLayout;
  colorsView.refresh();
  // Conflict list: a union – records not yet in the shared document stay (D-037).
  applySharedConflicts(pr, p);
  sameplace.look();
  document.body.dataset.pageSize = pr.pageSize;
  beatBoard.refreshExternal();
  // The marks go with the text as it is now (#805); the one who wrote it writes their places.
  if (markPlaces.remote(shared ? (k, block) => cloud.placeRecord(k, block) : null, keepHistory)) cloud.placesMoved();
  state.localEdit = false;
  refresh();
  updateRevisionButton();
  updateLockButton();
  followGone(had);
}

/** Never lost (Z6): text typed here into a paragraph stashed meanwhile goes into the stash as a new item (fresh ids). */
function keepTyped(typed: MBlock[]) {
  if (!typed.length) return;
  // Over the stash's limits too: this text exists nowhere else.
  addItem(state.project, typed, TYPED_TITLE, Date.now(), uid(), true);
  setDirty(true);
  scheduleAutosave();
  stashView.refresh();
  showNotice(TYPED_MSG, 0);
}

function updateRevisionButton() {
  const rs = state.project.revisions;
  const cur = rs.list.find((r) => r.id === rs.current);
  const look = revisionLook(rs, cur);
  $('#rev-label').textContent = cur ? `Revize: ${look.name}` : 'Revize';
  $('#rev-dot').style.setProperty('--rev-color', cur ? look.color.mark : 'transparent');
  $('#btn-rev').setAttribute('aria-pressed', String(rs.active));
  revisionsView.refresh();
}

function updateLockButton() {
  const locked = state.project.sceneLock.locked;
  $('#btn-lock').setAttribute('aria-pressed', String(locked));
  setIcon($('#lock-icon'), locked ? 'lock' : 'unlock');
  document.body.classList.toggle('scenes-locked', locked);
}

async function toggleSceneLock() {
  if (refused()) return;
  const lock = state.project.sceneLock;
  if (lock.locked) {
    if (!(await unlockScenes(unlockHost))) return;
  } else {
    state.project.sceneLock = lockScenes(editor.getBlocks(), lock);
  }
  setDirty(true);
  refresh();
  updateLockButton();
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
  markPlaces.look();
  state.project.blocks = blocks;
  // The formatting (#353) goes with the text it belongs to, so collaboration and copies see the current one.
  const marks = editor.getTextMarks(blocks);
  if (marks.length) state.project.textMarks = marks;
  else delete state.project.textMarks;
  // Marks or a locked page's anchor moved by the typing (#345): sent now, not with the next edit.
  if (state.localEdit) {
    if (revisions.track(blocks, !state.noRevision) || trackedEarly) cloud.changed();
  } else revisions.accept(blocks);
  trackedEarly = false;
  state.localEdit = false;
  // The pages of the project's layout (a fitted one – D-148 – or the standard); the runtime always of standard pages.
  const geo = pageGeometry(state.project);
  // The width preset and the sentence rule (#298) too.
  const rules = pageRules(state.project);
  // Locked pages (#345): every locked page starts where it did, the rest flows onto A-pages.
  const pag = pagesOf(state.project, blocks, geo, rules);
  state.pagination = pag;
  state.minutes = runtimeMinutes(blocks, state.project.pageSize, pag, geo, rules);
  setGeometryVars($('#paper-wrap'), geo);
  setRulesVars($('#paper-wrap'), rules);
  editor.applyPagination(pag, rules);
  dualUi?.update();
  // One list of lines (D-132): the old list of plot lines is derived (the views read it), and the scenes'
  // line keys follow the lines' aliases.
  state.project.plotLines = plotMirror(state.project.beatBoard.lanes);
  state.linesShown = linesSig();
  state.scenes = getScenes(blocks, state.project.sceneLock, state.project.beatBoard.lanes);
  editor.applySceneLabels(new Map(state.scenes.map((s) => [s.id, s.label])));
  editor.applyColors(scriptColorMap(blocks));
  revisions.paint();
  conflictMarks.paint(state.project);
  conflictPanel.refresh();
  sidebar.update(state.scenes, state.project.plotLines, sceneAt(state.caretIndex));
  workApp?.refresh();
  updateWorkStatus();
  chatApp?.refresh();

  const words = scriptWords(blocks);
  showText($('#st-pages'), String(pag.pageCount));
  const target = state.project.pageLayout?.target;
  const tEl = $('#st-target');
  showText(tEl, statusTargetText(pag.pageCount, target));
  tEl.hidden = target === undefined;
  tEl.classList.toggle('off', target !== undefined && target !== pag.pageCount);
  const pBtn = $('#st-pages-btn');
  pBtn.title = `${statusTargetLabel(pag.pageCount, target)} (Soubor › Stránky › Cílový počet stran…)${state.project.pageLock ? ' · strany jsou zamčené (Soubor › Stránky › Odemknout strany…)' : ''}`;
  pBtn.classList.toggle('pages-locked', !!state.project.pageLock);
  pBtn.setAttribute('aria-label', `Stran: ${statusTargetLabel(pag.pageCount, target)}`);
  pageTarget.refresh();
  showText($('#st-words'), words.toLocaleString('cs-CZ'));
  sprintView.report(sprintNumbers(blocks, pag, words));
  chatApp?.measure(sprintNumbers(blocks, pag, words));
  tableRead.repaint();
  showText($('#st-scenes'), String(state.scenes.length));
  showText($('#st-time'), formatRuntime(state.minutes));
  scriptNotes.refresh();
  findBar.refresh();
  scriptCheck.refresh();
  spell.refresh();
  beatBoard.setContext({ scenes: state.scenes, blocks, pageSize: state.project.pageSize });
  cloud.layout();
  bibleView.refresh();
  breakdown.refresh();
  stripboard.refresh();
  budgetView.refresh();
  shotView.refresh();
  researchView.refresh();
  citeMarks.refresh();
  bdMode.refresh();
  altsView.refresh();
  paper.drawn();
  stashView.refresh();
  translationView.refresh();
  updateBranchStatus();
  seasonView.refresh();
  // The Nástěnka shows what changed (Zpět / Znovu, the scene panel) without being switched to (#193). Here only: drawn
  // again after it as well, it took as long once more (#773).
  if (state.view === 'board') board.update(state.scenes, state.project.plotLines);
  updateWorkspaceStatus();
  scheduleAutosave();
  editor.untilDrawn();
}

function sceneAt(blockIndex: number): number {
  let found = -1;
  for (const s of state.scenes) {
    if (s.start <= blockIndex) found = s.index;
    else break;
  }
  return found;
}

/** The element type buttons (#297): set up with the toolbar's wiring below. */
let elButtons: ElementBar | null = null;
/** „Dvojitý dialog“ (#350, D-170): its button after the element types. */
let dualUi: DualView | null = null;

function updateTypeIndicator(type: ElementType) {
  showText($('#st-type'), ELEMENT_LABELS[type]);
  elButtons?.setCurrent(type);
  dualUi?.update();
}

/** Something changed: autosave to the project's location (+ live sharing). */
function setDirty(d: boolean) {
  if (d) {
    versionClock.edited = Date.now();
    cloud.changed();
    if (!cloud.isGuest) store.changed();
    writer.changed();
    // Another window edits the project: nothing here is saved – shown (D-071).
    if (store.readOnly) flashLockBanner();
  }
  state.dirty = d && store.loc.kind === 'memory';
  updateTitle();
  if (d) updateWorkspaceStatus();
}

let wsStatusQueued = false;
/** The workspace summary in the status bar (Beat Board, Bible, Natáčení, Rozpočet – D-088), once a frame. */
function updateWorkspaceStatus() {
  if (wsStatusQueued) return;
  wsStatusQueued = true;
  requestAnimationFrame(() => {
    wsStatusQueued = false;
    const el = $('#st-workspace');
    if (!el.hidden) showText(el, state.view === 'translation' ? translationView.statusText() : workspaceStatus(layoutOf(state.view, state.split), state.project, state.scenes));
  });
}

// ------------------------------------------------------------------ crash-recovery backup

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
  account: () => currentAccount(),
  // Without Web Locks: another account's work in the single backup goes among its copies (D-204).
  keepAside: async (d) => {
    const p = JSON.parse(JSON.stringify(d.project)) as Project;
    delete p.share;
    return (await addProjectCopy({ uid: asideUid(d), pid: null, title: sanitizeName(d.name || p.meta?.title || 'Sdílený projekt'), content: JSON.stringify(p), guest: !!d.owner })) !== null;
  },
  // A project too big for localStorage (#652).
  big: bigBackups(),
  noCloud: !cloudConfig,
  inFile: driveHas,
  changed: () => projectLocks.news('backup'),
  began: () => projectLocks.news('backup'),
  // The desktop app marks the windows open now: the next start restores them (#369).
  track: isTauri() && !mobileApp,
  sudden: true,
});
/** Every opening has a number: only the latest one may load or bind anything (F8). */
const attempts: OpenAttempts = new OpenAttempts({ project: () => state.project, store });
const writer: BackupWriter = new BackupWriter({
  backups,
  store,
  project: () => currentProject(),
  shown: () => state.project,
  dirty: () => state.dirty,
  isGuest: () => cloud.isGuest,
  guestPid: () => cloud.shownGuestPid,
  copyOwner: () => cloud.copyOwner,
  ownCopy: () => cloud.ownCopy,
  unsent: () => cloud.guestUnsent(state.localEdit),
  noteFile: (key, content) => cloud.noteFile(key, content),
  quotaFull: (what) => showUrgent(unkeptMessage(what), true),
  attempts,
});
const opener: ProjectOpener = new ProjectOpener({
  noCloud: !cloudConfig,
  store,
  backups,
  attempts,
  writer,
  load: (p, same) => loadProject(p, same),
  afterOpen: () => afterOpen(),
  beforeSwitch: (same) => beforeSwitch(same),
  moved: (from, to) => movePlace(from, to),
  startLeft: () => startOver(true),
  startChanged: () => hub.startChanged(),
  // An opening that left the live session and then failed or was overtaken (#229): joined again.
  rejoin: () => {
    if (!store.readOnly) void cloud.reconnect(true);
  },
  setDirty: (d) => setDirty(d),
  setPendingShared: (pid) => {
    cloud.restoredShared(pid);
  },
  setCopyOwner: (uid, own) => cloud.setCopyOwner(uid, own),
  fileGone: (loc) => void cloud.fileGone(loc).catch(() => undefined),
  notify: (msg) => void notify(msg),
  opened: (n) => sayOpened(n),
  addRecent: (path, name) => {
    // (A rename cut off may have been finished since it was opened.)
    void store.nowAt(path).then((p) => addRecent(p, p === path ? name : p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1)));
  },
  errMsg: (e) => errMsg(e),
  access: access ?? undefined,
  // No other project opened while a script import runs (#536): its preview would replace it.
  importing: () => scriptImport.busy,
});
// Script import (#301): Soubor → Importovat scénář…, Otevřít… with PDF / Word / Markdown, a dropped file.
const scriptImport = createScriptImport({
  opener,
  notify: (msg) => void notify(msg),
  openProjectFile: (f) => void opener.openChosen(() => openChosenFile(f)).catch(() => undefined),
});
installFileDrop({ accepts: () => !keyContext(document, null).modalOpen, dropped: (f, n) => void scriptImport.fromFile(f, n), images: scriptImageUi.dropHost });
/** A copy of the open project in the app's local storage (in case the app is closed mid-edit). */
function scheduleAutosave() {
  writer.schedule();
}

/**
 * Shown once the Hub is left: the project came from a backup of a window that ended unexpectedly; `backup` –
 * the file was opened, its backup (changes that aren't in it) waits for a decision (#66).
 */
let restoredNote: { text: string; backup?: Notice['backup']; stay?: boolean } | null = null;
/** A colleague's project restored whose last changes are kept as a copy or missing: told until its shared version is shown (#720). */
let copiedTell: string | null = null;
function sayUnjoined() {
  if (!unjoined || cloud.active || cloud.connectingPid === unjoined.pid) return;
  restoredNote = unjoinedNote(restoredNote, unjoined.text, !!store.locKey);
  unjoined = null;
  if (!hub.visible) showRestoredNote();
}
/** … also this, the Projects page being over the project. */
function sayOnceSeen(text: string) {
  restoredNote = { ...restoredNote, text: restoredNote ? `${restoredNote.text} ${text}` : text };
}
function showRestoredNote() {
  if (restoredNote) showNotice(restoredNote.text, 0, 0, undefined, restoredNote.backup, !!restoredNote.stay);
  if (restoredNote) backups.untold(opener.placeKey, null);
  restoredNote = null;
}

/** What the opener says about the backup of the project just opened (#739). */
const sayOpened = (n: OpenedNote) => showNotice(n.text, 0, 0, undefined, n.backup, !!n.stay);

/**
 * Hub: „Obnovit“ an abandoned backup; `unsaved` – its content over its file (#66: the message about it, `at` as
 * told). A message for its card, or null (done / cancelled).
 */
async function restoreBackup(id: string, opts: { unsaved?: boolean; at?: number } = {}): Promise<string | null> {
  const { msg, opened } = await opener.restoreBackup(id, opts);
  if (!opened) return msg;
  // Unsaved work stays unsaved (afterOpen marks an opened project as saved): asked before it is closed.
  if (opened.used && (opened.data.dirty || opened.detached || opened.copied === false) && store.loc.kind === 'memory' && !cloud.isGuest) {
    state.dirty = true;
    updateTitle();
    scheduleAutosave();
  }
  // Opened unsaved: the advice to save it elsewhere stays until closed (#66).
  if (opened.detached) showUrgent(detachedMessage(opened.detached, opened.data.name || '', !!access, !cloudConfig, !!opened.data.guestPid) + (opened.older ? OLDER_NOTE : ''), true);
  else if (opened.copied !== undefined) showUrgent(copiedNote(opened.data.name || '', opened.copied) + (opened.older ? OLDER_NOTE : ''), true);
  else if (opened.kept) showNotice(keptNote(opened.data.name || '') + (opened.older ? OLDER_NOTE : ''), 0);
  else if (opened.ahead) showNotice(aheadNote(opened.data.name || '', opened.older), 0);
  else if (neverJoined(opened)) showUrgent(UNJOINED + (opened.older ? OLDER_NOTE : ''), true);
  else if (opened.older) showUrgent(OLDER_NOTE.trim(), true);
  else if (opened.lost) showUrgent(lostNote(opened.data.name || ''), true);
  // A copy opened over its file (#66) is never joined to the shared project it came from.
  const pid = opened.detached === 'differs' || opened.copied === false ? null : opened.data.guestPid;
  copiedTell = pid ? sharedTell(opened, opened.data.name || '') : null;
  if (pid && cloud.user) void cloud.openCloud(pid);
  return null;
}

/** A recent file that is really gone (not only unreachable for lack of access): removed from the list. */
async function recentGone(path: string): Promise<boolean> {
  const { exists } = await import('@tauri-apps/plugin-fs');
  return exists(path).then(
    (there) => !there,
    () => false,
  );
}

/** Hub: „Stáhnout“ – the backup's project as a file; the backup stays. */
async function downloadBackup(id: string): Promise<Prepared | string> {
  return backupFile(id);
}

/** A backup's project as a file (read right away: a download from the message bar happens in the click – a big one's content is read first). */
function backupFile(id: string): Prepared | string | Promise<Prepared | string> {
  const data = backups.read(id);
  if (typeof data?.big === 'string' || data?.next || data?.cut !== undefined) return backups.readFull(id).then((d) => fileOfBackup(id, d));
  return fileOfBackup(id, data);
}
function fileOfBackup(id: string, data: BackupData | null): Prepared | string {
  if (!data) return 'Tuto zálohu už obnovilo nebo zahodilo jiné okno.';
  if (!data.project) return data.missing === 'unread' ? contentMissing('unread') : data.missing ? contentMissing('gone') : 'Záloha obsahuje jen umístění projektu – otevřete ho tlačítkem Obnovit.';
  return projectFile(JSON.stringify(data.project, null, 2), `${describeBackup(id, data).title || 'Bez názvu'} (záloha)`);
}

// ------------------------------------------------------------------ project / files

function currentProject(): Project {
  // The old list of plot lines is only ever written derived from the lines (D-132).
  const blocks = editor.getBlocks();
  // Only the pictures the script (or its stash) or a research note shows (#359, D-177; #352) – a removed one isn't saved (Zpět has the session's copy).
  const { scriptImages: _all, ...rest } = state.project;
  const pics = keptImages([...blocks, ...(state.project.stash?.paras ?? []), ...notePictures(state.project.research?.notes)], state.project.scriptImages);
  const out: Project = { ...rest, blocks, plotLines: plotMirror(state.project.beatBoard.lanes), ...(pics ? { scriptImages: pics } : {}) };
  // The formatting of the text (#353, D-175) as the editor has it; none = no section.
  const marks = editor.getTextMarks(blocks);
  if (marks.length) out.textMarks = marks;
  else delete out.textMarks;
  return out;
}

/** Shows a project; `same` = the open one again (a newer version of it): what is written and not sent stays (#761). */
function loadProject(p: Project, same = false) {
  if (!same) unsentKeeper?.leave(true); // first of all: what follows already changes the place
  const had = same ? discussed(state.project) : null;
  versionClock.reset();
  // A version on opening – also the project restored at start (if it differs from the last one), once
  // it is shown and bound to its location (#176).
  window.setTimeout(() => {
    // Not the sample, not an unsaved project (its backup covers it), not a newer app's version (this app
    // may not read all of it).
    if (state.project !== p || writer.showingSample || store.newer || versionProj().startsWith('mem:')) return;
    void keepAutoVersion('open');
  }, 3000);
  // Before any edit: an own shared project loaded without the canvas gets the mark (D-060 (1)).
  cloud.noteLoaded(p);
  writer.projectLoaded(same);
  restoredNote = null;
  copiedTell = null;
  unjoined = null;
  // Another project: the merge message and the highlighted conflict belong to the previous one.
  dropNotices();
  // … but an older app's save of this one, told before it was shown, is said now (#127) – once its
  // location is set (a backup or a colleague's project is bound right after it is loaded).
  const stray = strayLineScenes(p);
  setTimeout(() => {
    const loc = store.locKey;
    if (olderPending.loaded(loc)) showOlder(loc!);
    // The start page's mark of a newer app's project (#144): set when it opens read-only, gone otherwise.
    if (state.project === p) noteOpened(loc, store.newer, writeLevelOf(p));
    // One list of story lines (D-132): an older app's project whose lines were joined now – said until it is
    // saved (then it is one list); not the sample, not a newer app's version (read-only, nothing joined).
    if (state.project === p && !writer.showingSample && !store.newer && linesJoined(p.beatBoard)) showNotice(LINES_JOINED_MSG, 0, 0, undefined, undefined, true);
    // Scenes whose line an older app dropped when it saved (its „Uložit kopii“ of a one-list project, #195):
    // told, never fixed – the user gives them a line. Counted from the version loaded (before any save).
    if (stray && state.project === p && !writer.showingSample && !store.newer) showNotice(strayLineText(stray), 0, 0, undefined, undefined, true);
    // The pages now break as the industry standard (#298): told once on this device, with a project it shows in.
    if (state.project === p && !writer.showingSample && paginationNoticeDue(state.pagination)) showNotice(PAGINATION_NOTICE, 0, 0, undefined, undefined, true);
  }, 0);
  conflictMarks.active = null;
  // A deletion still within its 6 s belongs to the previous project: dropped (stays resolved there).
  conflictPanel.discardPending(same);
  // Typing into an alternate belongs to the previous project (#346): ended before the project changes.
  altsView.endTyping();
  stashView.endTyping();
  // A footnote's text being written belongs to the previous project (#359): written there first.
  footnotes.close(true);
  // Pages prepared for printing hold the previous project's text (D-204).
  document.getElementById('print-root')?.replaceChildren();
  const was = state.project;
  state.project = p;
  if (!same) anotherProject();
  else bibleView.loadedAgain(was);
  forgetWritten();
  sameplace.reset();
  projectReplaced(same, { clearDrafts, forms: writtenForms, views: [chatApp, breakdown, workApp?.view] });
  document.body.dataset.pageSize = p.pageSize;
  tableRead.projectChanged();
  editor.load(p.blocks, p.textMarks);
  deletedShots.clear();
  knownScenes = editor.blockIds();
  beatBoard.load(p.beatBoard, same);
  stripboard.load();
  shotView.load();
  researchView.load();
  translationView.load();
  altsView.load();
  stashView.load();
  if (!had) remoteGone.clear();
  state.localEdit = false;
  setDirty(false);
  if (had) followGone(had);
  refresh();
  spell.projectChanged();
  updateRevisionButton();
  updateLockButton();
  // Read-only follows what is shown too (#128: a newer app's version).
  applyReadOnly();
  setTimeout(() => state.project === p && unsentKeeper?.loaded(), 0); // (at its place by then)
}

/**
 * A version that can't be merged automatically kept as its own project – never lost. Its name, or why it
 * failed (not told here: the caller says it once, with its consequence, #33).
 */
async function saveConflictCopyFile(p: Project, why = 'Vaše verze se lišila od sdílené kopie a nešla automaticky sloučit.', uid: string | null = currentAccount()): Promise<{ name: string; content: string } | { error: string }> {
  // The project's name shortened first: "(konflikt …)" always fits (#34 6c).
  const name = `${cutName(store.name, 80).trim()} (konflikt ${new Date().toLocaleString('cs-CZ').replace(/[/:]/g, '-')})`;
  // Taken before any wait (#115): the copy belongs to the account whose project it is, and to that project.
  // A colleague's project (D-204): the copy stays that account's – on the device, never a file for everybody.
  const guest = cloud.copyOwner;
  if (guest) uid = guest;
  const pid = p.share?.pid ?? cloud.shownGuestPid;
  try {
    const copy = JSON.parse(JSON.stringify(p)) as Project;
    delete copy.share;
    // A sequence: the copy too is read-only for older apps (D-142).
    copy.rev = copyRev(copy);
    if (isTauri() && !guest) {
      // Its own new folder (never an existing one) and a new file – two copies in the same second never overwrite each other (#71).
      const u = await store.createLocalDetached(name, await store.localBase(), copy);
      void notify(`${why} Uložil jsem ji jako samostatný projekt „${u.name}“ (Dokumenty › AIDraft).`);
      return { name: u.name, content: JSON.stringify(copy) };
    } else {
      // In a browser the copy is kept in it (D-066, #115) – never over another one – and offered for
      // download in a bar: a download started after this wait would be blocked (Safari, iPad).
      // Not stored -> not kept (the own version stays shown, nothing is overwritten).
      const content = JSON.stringify(copy);
      const title = sanitizeName(name);
      const rec = pid ? sharedCopyConflict(pid, title, content).id : undefined;
      if (!(await addProjectCopy({ uid, pid, title, content, ...(rec ? { rec } : {}), ...(guest ? { guest: true } : {}) }))) {
        throw new Error('kopii se nepodařilo uložit v zařízení (úložiště prohlížeče je plné nebo nedostupné)');
      }
      // Signed out meanwhile (D-204): its account finds it in the Projects, nobody else is told.
      if (guest && currentAccount() !== guest) return { name: title, content };
      showNotice(
        `${why} Uložil jsem ji v tomto ${isTauri() ? 'zařízení' : 'prohlížeči'} jako samostatný projekt „${title}“. Stáhněte si ji jako soubor – najdete ji i na úvodní stránce v sekci Kopie z konfliktů.`,
        0,
        1,
        { name: title + '.aidraft.json', content: JSON.stringify(copy, null, 2) },
      );
      return { name: title, content };
    }
    return { name: sanitizeName(name), content: JSON.stringify(copy) };
  } catch (e) {
    return { error: errMsg(e) };
  }
}

/** The pages of a Final Draft export: for its header and footer (#697). */
const fdxPages = (p: Project) => ({ meta: p.meta, pages: lastPageNumber(pagesOf(p, p.blocks, pageGeometry(p), pageRules(p), p.pageSize)) });

function serialize(kind: FileKind): string {
  const p = currentProject();
  if (kind === 'json') return JSON.stringify(p, null, 2);
  // Exported text without conflict markers (D-063): the kept version.
  const out = withoutMarkers(p);
  if (kind === 'fdx') return toFdx(out.meta, out.blocks, out.sceneLock, groupMarks(out.textMarks), out.revisions, pageRules(out).format, fdxPages(out));
  return toFountain(out.meta, out.blocks, groupMarks(out.textMarks));
}

function suggestName(kind: FileKind): string {
  return `${sanitizeName(projectName())}.${kind}`;
}

// A raw file system error in Czech (#485).
const errMsg = errText;

/**
 * Before switching to another project: finish pending saves, leave a live session.
 * What is written and not sent is asked about first (#761), unless the `same` project is only loaded again.
 * Only a never-saved project (plain browser) can lose changes – ask then.
 */
const beforeSwitch = (same = false): Promise<boolean> => {
  agreed.start();
  return maySwitch(agreed.host, same, [
    () => bibleView.confirmLeave(),
    async () => !(state.dirty && store.loc.kind === 'memory' && !cloud.guestKept(state.localEdit)) || (await cloud.ownKept(state.localEdit)) || mergeFailed.discard(),
    // Saved (also after leaving the live session, #33); the last changes could not be saved (e.g. device
    // storage full): asked, as when closing the app.
    // A colleague's project left (G4 #229): joined again when the opening fails or is cancelled after leaving.
    () => saveAndLeave({ store, kept: () => writer.keepsGone(true), leave: () => cloud.leaveForSwitch(), reconnect: () => void cloud.reconnect(true), ask }),
  ]);
};

/** After a project was loaded from somewhere. */
function afterOpen() {
  hub.hide();
  showView(state.view);
  // Opened (never the restore of the start): what the start would show gives way to it (D-214).
  decided();
  endStart();
  setDirty(false);
  scheduleAutosave();
  // Own shared project: reconnect to its live copy (not when another window edits it, D-071) – once a rename the app
  // ended in the middle of is finished (#822).
  const still = sameProjectStill();
  const join = () => void (!store.readOnly && cloud.reconnect());
  if (store.maybeCutOff) void finishRename().finally(() => still() && join());
  else join();
  // Conflict copies another device made that this one doesn't know yet (taken over without a merge
  // shown here): told once (#29).
  void store.announceCopies(state.project);
}

// ------------------------------------------------------------------ versions (#176, D-121)

/** The key the open project's versions are kept under. */
function versionProj(): string {
  if (store.locKey) return store.locKey;
  if (cloud.isGuest && cloud.info?.pid) return `shared:${cloud.info.pid}`;
  return versionClock.mem;
}

/**
 * The account a version of the open project belongs to: a Drive project's its account (D-080), a shared
 * one's the signed-in account; a local / unsaved one everybody's (null). `undefined` = not known (a Drive
 * project without its account signed in) – no version then, never one everybody would see.
 */
function versionOwner(proj: string): string | null | undefined {
  if (proj.startsWith('drive:')) return store.driveAccount && store.driveAccount === currentAccount() ? store.driveAccount : undefined;
  if (proj.startsWith('shared:')) return currentAccount() ?? undefined;
  return null;
}

type Snapshot = { content: string; stats: { pages: number; scenes: number; words: number } };

/** The project as it is now (taken at once – the open project changes right after a merge). */
function snapshotOf(p: Project): Snapshot {
  const pages = paginate(p.blocks, p.pageSize, pageGeometry(p), pageRules(p)).pageCount;
  // A sequence: the version too is read-only for older apps (D-142).
  const rev = copyRev(p);
  return { content: JSON.stringify(rev === p.rev ? p : { ...p, rev }), stats: { pages, scenes: getScenes(p.blocks).length, words: scriptWords(p.blocks) } };
}

/**
 * The outbox for versions of a project on its owner's Drive (#184, D-125): only under the signed-in
 * account, with Drive versions on (a guest's project is `shared:`, never here).
 */
function versionsToDrive(proj: string, owner = currentAccount()) {
  return owner && proj.startsWith('drive:') && getSetting('driveVersions') === 'on'
    ? { enqueue: (key: string, write: () => Promise<boolean>) => syncQueue.enqueue('drive-version', key, proj, false, owner, write) }
    : undefined;
}

/** The Drive file of a project key (`drive:<id>`). */
const driveFileOf = (proj: string) => proj.slice('drive:'.length);

async function keepVersion(kind: 'named' | 'auto', reason: VersionReason, name: string, snap?: Snapshot): Promise<AddResult> {
  const proj = versionProj();
  const owner = versionOwner(proj);
  if (owner === undefined) return { kind: 'account' };
  const s = snap ?? snapshotOf(currentProject());
  // A version of a project on the owner's own Drive goes there too (#184, D-125; a guest's never: proj is shared:).
  const toDrive = owner && !cloud.isGuest ? versionsToDrive(proj, owner) : undefined;
  const r = await addVersion({ proj, title: projectName(), name, kind, reason, content: s.content, stats: s.stats, owner }, Date.now(), toDrive);
  if (r.kind === 'full' && !versionClock.fullSaid) {
    versionClock.fullSaid = true;
    showUrgent('Úložiště v tomto zařízení je téměř plné – automatické verze projektu se teď neukládají. Smažte nepotřebné verze (Soubor → Verze projektu…) nebo si projekt stáhněte jako soubor.');
  }
  return r;
}

async function keepAutoVersion(reason: VersionReason, snap?: Snapshot) {
  if (getSetting('autoVersions') !== 'on') return;
  versionClock.auto = Date.now();
  await keepVersion('auto', reason, '', snap);
}

/**
 * The project as shown before merged / collaborators' changes: a version, at most every 10 min. Never
 * stops the changes from being applied (any failure here is only a missing version).
 */
function keepMergeVersion(project: () => Project) {
  try {
    const now = Date.now();
    if (now - versionClock.merge < VERSION_MERGE_MS || getSetting('autoVersions') !== 'on') return;
    if (writer.showingSample) return;
    versionClock.merge = now;
    void keepAutoVersion('merge', snapshotOf(project())).catch(() => undefined);
  } catch {
    /* no version this time */
  }
}

// Once per run, when the app is idle: automatic versions of all projects pruned – also of projects
// not opened any more (#176). Named versions never. Named versions kept on the device for a full Drive
// or the limit are sent again, once a run (#184, 7A).
window.setTimeout(() => {
  void pruneAll();
  unsentKeeper?.sweep();
  void retryNamedCopies(currentAccount(), (proj) => versionsToDrive(proj));
}, 60_000);
cloud.subscribe(() => sayUnjoined());
cloud.subscribe(() => settingsAccountChanged()); // also „nobody“ answered for a sign-in being restored (#606)
onAccountChange(() => {
  noteAccount(); // each account its own name, sprints and settings of them (#606)
  settingsAccountChanged();
  sprintView.accountChanged();
  versionsDialog.refresh();
  scriptCheck.refresh(true); // the hidden findings belong to the account (D-123)
});

// An hour of writing since the last automatic version: another one (checked every 5 min).
window.setInterval(() => {
  const now = Date.now();
  if (versionClock.edited > versionClock.auto && now - versionClock.auto >= VERSION_HOURLY_MS) void keepAutoVersion('hourly');
}, 5 * 60_000);

/** A project file or a Fountain screenplay picked by the user, kept as a named version of the open project. */
async function importVersionFile(): Promise<string | null> {
  const still = sameProjectStill();
  let f;
  try {
    f = await openScript();
  } catch (e) {
    // Not opened by the user's choice (above 200 MB, #219): nothing to say.
    if (e instanceof LargeFileDeclined) return '';
    return `Soubor se nepodařilo otevřít: ${errMsg(e)}`;
  }
  if (!f) return '';
  if (!still()) return OTHER_PROJECT; // (#775)
  if (versionOwner(versionProj()) === undefined) return 'Projekt patří účtu, který tu teď není přihlášený – přihlaste se jím.';
  if (f.content.length > VERSION_IMPORT_MAX) return 'Soubor je na verzi příliš velký.';
  let p: Project;
  try {
    if (looksLikeFdx(f.name, f.content)) {
      const parsed = parseFdx(f.content);
      p = newProject(parsed.blocks);
      p.meta = { ...p.meta, ...parsed.meta };
      if (parsed.sceneLock) p.sceneLock = parsed.sceneLock;
      if (parsed.textMarks) p.textMarks = parsed.textMarks;
      if (parsed.format) p.pageLayout = { ...STANDARD_GEOMETRY, format: parsed.format }; // its format template (#356)
      p = normalizeProject(JSON.parse(JSON.stringify(p)));
    } else if (/\.json$/i.test(f.name) || f.content.trimStart().startsWith('{')) {
      if (tooNewJson(f.content)) return 'Soubor uložila novější verze EZDraftu – aktualizujte aplikaci, pak ho půjde načíst.';
      p = normalizeProject(JSON.parse(f.content));
    } else {
      const { meta, blocks, textMarks } = parseFountain(f.content);
      p = newProject(blocks);
      p.meta = { ...p.meta, ...meta };
      if (textMarks) p.textMarks = textMarks;
    }
  } catch (e) {
    if (e instanceof FdxError) return e.message;
    return damagedFileText(e) ?? 'Soubor není projekt EZDraftu ani scénář Fountain nebo Final Draft.';
  }
  delete p.share;
  const name = cleanShortText(projectNameFromFile(f.name.replace(/\.fdx$/i, '')), 80) || 'Ze souboru';
  const r = await keepVersion('named', 'import', name, snapshotOf(p));
  return r.kind === 'added' ? null : 'Verzi se nepodařilo uložit – úložiště v zařízení je plné nebo nedostupné.';
}

if (!cloudConfig) settingsWithoutCloud();
const versionsDialog = new VersionsDialog({
  noCloud: !cloudConfig,
  proj: () => versionProj(),
  list: (proj) => listVersions(currentAccount(), proj),
  blocks: () => editor.getBlocks(),
  textMarks: () => editor.getTextMarks(),
  saveNamed: (name) => keepVersion('named', 'manual', name),
  importFile: () => importVersionFile(),
  read: (key) => readVersionOrWhy(key, currentAccount()),
  restore: async (v, content) => {
    if (tooNewJson(content)) return 'Tuto verzi uložila novější verze EZDraftu – otevřete ji tam, nebo ji stáhněte a otevřete po aktualizaci.';
    let p: Project;
    try {
      p = normalizeProject(JSON.parse(content));
    } catch {
      return 'Verzi se nepodařilo přečíst jako projekt – stáhněte ji jako soubor.';
    }
    // A new project: never bound to the sharing it came from.
    delete p.share;
    const same = sameProjectStill();
    if (scriptImport.busy) return IMPORT_BUSY; // #536
    const why = await openAsUnsaved(JSON.stringify(p), cutName(`${v.title || 'Projekt'} (verze ${new Date(v.at).toLocaleDateString('cs-CZ')})`, 80), versionProj().startsWith('shared:') ? currentAccount() : cloud.copyOwner, cloud.ownCopy);
    // Not switched (the user kept the open project): '' – the dialog stays.
    return why ?? (same() ? '' : null);
  },
  // Named now: to Drive like every named version of the owner's Drive project; one there gets the name (#184, 2A).
  rename: (v, name) => nameVersion(v.key, v.updatedAt, name, currentAccount(), Date.now(), versionsToDrive(v.proj)),
  remove: async (v, drive) => {
    // The copy on Drive first (to its trash): failing, nothing is deleted on the device (3A). Only the
    // version's own file, and only of the row the user saw (renamed meanwhile: nothing trashed).
    if (drive) {
      const now = await versionMeta(v.key, currentAccount()).catch(() => null);
      if (!now) return 'gone';
      if (now.updatedAt !== v.updatedAt) return 'changed';
      if (drive.vid !== v.key.slice(v.key.lastIndexOf(':') + 1)) return 'Soubor na Google Disku není kopií této verze – nic se nesmazalo.';
      const why = await trashDriveVersion(drive, driveFileOf(v.proj)).catch((e: unknown) => `Kopii na Google Disku se nepodařilo přesunout do koše: ${errMsg(e)} Nic se nesmazalo.`);
      if (why) return why;
    }
    const r = await deleteVersion(v.key, v.updatedAt, currentAccount());
    // Not deleted here after its copy went to the trash: the copy back (never one without the other).
    if (drive && r !== 'done') {
      const back = await untrashDriveVersion(drive, driveFileOf(v.proj)).catch(() => false);
      if (!back) return 'Verze v zařízení se nesmazala, ale její kopie zůstala v koši na Google Disku (obnovíte ji tam do 30 dní).';
    }
    // A copy still waiting to go: never sent now.
    if (r === 'done' && (await driveCopy(v.key)) === null) await syncQueue.discard('drive-version', v.key);
    return r;
  },
  title: () => projectName(),
  driveApplies: (proj) => proj.startsWith('drive:') && !cloud.isGuest && typeof versionOwner(proj) === 'string',
  copies: (proj) => driveCopiesOf(currentAccount(), proj),
  driveList: (proj) =>
    driveListing(driveFileOf(proj)).catch((e: unknown) =>
      connectivity.browser ? `Verze na Google Disku se teď nepodařilo načíst: ${errMsg(e)}` : 'Verze na Google Disku teď nejde načíst – zařízení není připojené k internetu.',
    ),
  readDrive: (f) => readDriveVersion(f, driveFileOf(versionProj())),
  trashDrive: (f) => trashDriveVersion(f, driveFileOf(versionProj())),
  retry: (v, gone) => {
    const to = versionsToDrive(v.proj);
    return to ? retryDriveCopy(v.key, currentAccount(), to, Date.now(), gone) : Promise.resolve(false);
  },
  online: () => connectivity.browser,
  goTo: (id) => {
    showView('editor');
    if (editor.getBlocks().some((b) => b.id === id)) editor.focusBlock(id);
  },
  prompt: (title, label, value, ok) => promptText(title, label, value, ok),
  confirm: (message, ok) => ask(message, { ok, cancel: 'Zrušit' }),
});

/** A location key's local path (`local:<dir>/<file>`). */
const pathOfKey = (key: string) => key.slice('local:'.length);
async function localKeyOf(path: string): Promise<string> {
  const { basename, dirname } = await import('@tauri-apps/api/path');
  return locKeyOf({ kind: 'local', dir: await dirname(path), file: await basename(path) })!;
}

/** Opens the project at a location key (a branch, a main version – D-179); whether the window shows it now. */
async function openByKey(key: string): Promise<boolean> {
  const before = state.project;
  if (key.startsWith('drive:')) await opener.openDrive({ id: key.slice('drive:'.length), name: 'Projekt.aidraft.json' });
  else if (isTauri()) await opener.openPath(pathOfKey(key)).catch(() => undefined);
  else {
    showNotice('Projekt na lokálním disku jde otevřít jen v desktopové aplikaci.', 0);
    return false;
  }
  if (state.project === before) return false;
  if (store.locKey !== key) {
    showNotice('Otevřel se jiný soubor, než kde je projekt podle tohoto zařízení – nic dalšího se neprovedlo.', 0);
    return false;
  }
  return true;
}

/** A project file at a location key rewritten through the store's checked write (a branch's base, #358). */
async function rewriteByKey(key: string, change: (content: string) => string | null): Promise<'written' | 'changed' | 'left' | 'raced'> {
  if (key.startsWith('drive:')) return store.rewriteAt(key, change);
  if (!isTauri()) throw new Error('soubor na lokálním disku jde zapsat jen v desktopové aplikaci');
  const path = pathOfKey(key);
  if (access) {
    // (Closing the window waits for the answer and for the writing, #840.)
    const gate = access;
    const a = await store.place(() => gate.file(path, { auto: false }));
    // Another file chosen in the dialog: never written in place of the branch's.
    if (a.kind !== 'same') throw new Error('přístup k souboru větve nebyl povolen');
  }
  return store.place(() => store.rewriteAt(`local:${path}`, change));
}

/** A project's content at a location key, without opening it; on Drive the device's newer unsent copy wins. */
async function readByKey(key: string, auto = false): Promise<string> {
  if (key.startsWith('drive:')) {
    const id = key.slice('drive:'.length);
    const uid = currentAccount();
    // The copy may not have fitted into the device: what was sent last then (D-244).
    const cached = uid ? (await getDoc(driveCacheKey(uid, id)))?.content || (await getDoc(driveBaseKey(uid, id)))?.content : undefined;
    const at = (c: string | undefined) => {
      try {
        return c ? (normalizeProject(JSON.parse(c)).rev?.updatedAt ?? 0) : -1;
      } catch {
        return -1;
      }
    };
    let remote: string | undefined;
    try {
      remote = await readDriveContent(id);
    } catch (e) {
      if (!cached) throw e;
    }
    return remote === undefined || at(cached) > at(remote) ? cached! : remote;
  }
  if (!isTauri()) throw new Error('soubor na lokálním disku jde přečíst jen v desktopové aplikaci.');
  let path = pathOfKey(key);
  if (access) {
    const a = await access.file(path, { auto });
    if (a.kind === 'cancel') throw new Error('přístup k souboru nebyl povolen.');
    if (a.kind === 'other') path = a.path;
  }
  return store.peekLocal(path);
}

/**
 * A new branch shown as an unsaved project and saved next to its main version (D-179): a local project's folder
 * beside the main version's folder, a Drive project on Drive. null = the user kept the open project.
 */
async function openBranchAsNew(p: Project, title: string, near: string): Promise<{ key: string } | { error: string } | null> {
  const same = sameProjectStill();
  const why = await openAsUnsaved(JSON.stringify(p), title, cloud.copyOwner, cloud.ownCopy);
  if (why) return { error: why };
  if (same()) return null; // (also loaded again while asked: its file never becomes the branch's, #767)
  const fromKey = versionProj();
  const still = attempts.stillFn();
  try {
    if (near.startsWith('drive:')) {
      if (!cloud.hasDrive) return { error: 'Google Disk teď není dostupný (přihlaste se).' };
      await store.createDrive(title, still);
    } else {
      const { dirname } = await import('@tauri-apps/api/path');
      const parent = await dirname(await dirname(pathOfKey(near)));
      try {
        await store.createLocal(title, parent, still);
      } catch (e) {
        // The folder outside the permitted ones (#115): access confirmed, then tried once more.
        // (Closing the window waits for the answer too, #840.)
        await store.place(async () => {
          if (!(e instanceof FileForbidden) || !access || !(await access.folder(e.path, { auto: false, why: 'šlo vedle projektu uložit větev' }))) throw e;
          await store.createLocal(title, parent, still);
        });
      }
    }
  } catch (e) {
    return { error: accessErr(e) };
  }
  if (!still() || !store.locKey) return { error: 'Okno mezitím otevřelo jiný projekt.' };
  setDirty(false);
  scheduleAutosave();
  carryVersions(fromKey, store.locKey);
  return { key: store.locKey };
}

/**
 * A new project saved next to the location `near` without opening it (an episode of a season, #361): a local
 * project's folder beside the folder of `near` (never an existing one), a Drive project on Drive.
 */
async function createProjectNear(p: Project, title: string, near: string): Promise<{ key: string } | { error: string }> {
  const copy = JSON.parse(JSON.stringify(p)) as Project;
  copy.rev = nextRev(copy);
  const content = JSON.stringify(copy);
  try {
    if (near.startsWith('drive:')) {
      if (!cloud.hasDrive) return { error: 'Google Disk teď není dostupný (přihlaste se).' };
      return { key: `drive:${await store.createDriveDetached(title, content)}` };
    }
    if (!isTauri()) return { error: 'projekt na lokálním disku jde založit jen v desktopové aplikaci' };
    const { dirname } = await import('@tauri-apps/api/path');
    const parent = await dirname(await dirname(pathOfKey(near)));
    // Its own new folder and a new file: an existing project is never overwritten (#71).
    const write = async () => (await store.createLocalDetached(title, parent, copy)).path;
    let path: string;
    try {
      path = await write();
    } catch (e) {
      // The folder outside the permitted ones (#115): access confirmed, then tried once more.
      if (!(e instanceof FileForbidden) || !access || !(await access.folder(e.path, { auto: false, why: 'šlo vedle série uložit scénáře epizod' }))) throw e;
      path = await write();
    }
    return { key: await localKeyOf(path) };
  } catch (e) {
    return { error: accessErr(e) };
  }
}

/** The status bar's „Větev: …“ (D-179); the places of an open branch / main version remembered on this device. */
function updateBranchStatus() {
  const link = state.project.branch;
  const el = document.getElementById('st-branch');
  if (el) {
    el.hidden = !link;
    el.textContent = link ? `Větev: ${link.name}` : '';
    el.title = link ? `Větev „${link.name}“ projektu „${link.of}“ – Soubor › Větve (sloučit do hlavní verze)` : '';
  }
  const key = cloud.isGuest ? null : store.locKey;
  const seen = `${key}|${link?.id ?? ''}|${state.project.branches?.length ?? 0}`;
  const last = updateBranchStatus as { seen?: string };
  if (!key || seen === last.seen) return;
  last.seen = seen;
  if (link) void rememberPlaces(link.id, { branch: key });
  for (const r of state.project.branches ?? []) if (r.state === 'active') void branchPlaces(r.id).then((x) => (x.main ? undefined : rememberPlaces(r.id, { main: key })));
}

/** Ctrl+N: the Hub has the "new project" card (name, template, where). */
function cmdNew() {
  hub.show();
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.hub-new .hub-input')?.focus());
}

async function newFromTemplate(template: TemplateId, title: string, where: NewProjectTarget) {
  if (!(await opener.newProject(templateProject(template, title), sanitizeName(title || 'Bez názvu'), where))) return;
  // A season (#361) is its board: the episodes' columns.
  if (state.project.season) return showView('beats');
  showView('editor');
  editor.focusStart();
}

async function openFromPath(path: string) {
  await opener.openPath(path);
}

async function openFromDrive(f: DriveFile) {
  await opener.openDrive(f);
}

async function trashDrive(f: DriveFile): Promise<boolean> {
  const loc = locKeyOf({ kind: 'drive', fileId: f.id, folderId: null })!;
  const done = await trashProject(f.id, iso(projectNameFromFile(f.name)), {
    folder: () => driveTrashFolder(f.id),
    trash: (folder, may) => trashDriveProject(f.id, folder, may),
    ask: (text) => ask(text),
    isOpen: () => store.locKey === loc || store.isOpening(loc),
    openElsewhere: () => projectLocks.askElsewhere(loc),
    account: () => currentAccount(),
    say: (text) => void notify(text),
    errText: (e) => errMsg(e),
    timedOut: (e) => e instanceof DriveTimeout,
    mayBeDone,
  });
  // The voices of its table read on this device go too (D-163).
  if (done) forgetVoicesAt(loc);
  if (done) await fileGone(loc, async () => normalizeProject(JSON.parse(await readDriveContent(f.id))).share);
  return done;
}

/** The file of a project still shared is gone: its card without one is there when the lists are read again (#831; not waited for long). */
async function fileGone(loc: string, sharing?: () => Promise<Project['share']>) {
  if (cloud.user) await Promise.race([cloud.fileGone(loc, sharing).catch(() => undefined), new Promise((r) => setTimeout(r, 3000))]);
}

/** A file picked in the browser for Otevřít…, asked about above 200 MB (#219) like openScript. */
async function openChosenFile(f: File) {
  await confirmOpenSize(f.name, f.size);
  // A screenplay's encoding recognised as on import (#509: Windows-1250 too).
  return { path: null, name: f.name, content: await fileText(f) };
}

/** Soubor → Otevřít… (a project .json, or a .fountain / .cau screenplay to import). */
async function cmdOpen() {
  // While a script import runs, no file dialog: its preview would replace what is opened (#536).
  if (scriptImport.busy) return void notify(IMPORT_BUSY);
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
        filters: [{ name: 'Projekty a scénáře (AIDraft, Fountain, Final Draft, text, Markdown, Word, PDF, Causality)', extensions: ['json', 'fountain', 'fdx', 'txt', 'md', 'markdown', 'docx', 'pdf', 'cau'] }],
      });
      if (!path || typeof path !== 'string') return;
      // PDF, Word and Markdown are imports with a preview (#301).
      if (IMPORT_ONLY.test(path)) await scriptImport.fromPath(path);
      else await openFromPath(path);
    } else {
      const f = await scriptImport.chooseFile('.fountain,.json,.fdx,.txt,.cau,.md,.markdown,.docx,.pdf,text/plain,application/json');
      if (!f) return;
      if (IMPORT_ONLY.test(f.name)) await scriptImport.fromFile(f);
      else await opener.openChosen(() => openChosenFile(f));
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
    // Access to the file missing (#115): Ctrl+S asks again (the user's own action).
    if (store.error && store.loc.kind === 'local' && access && store.error === FORBIDDEN_MSG) await store.confirmAccess();
    await store.save();
    return;
  }
  await cmdSaveAs('local');
}

/** The project file is damaged (#27): replace it with the editor's version (a copy kept first), or Save as. */
async function askReplaceDamaged(d: FileDamaged, offer: boolean) {
  const here = holdsHere((t) => showNotice(t, 0)); // (#775)
  const saveAs = async (why: string) => {
    if (await ask(`${why}\n\nUložit projekt jinam?`, { ok: 'Uložit jako…', cancel: 'Zrušit' }) && here()) await cmdSaveAs('local');
  };
  if (!offer) return saveAs('Soubor projektu je poškozený (useknutý nebo prázdný) a nic se do něj neuložilo. Vaše práce je v tomto okně a v záloze.');
  const yes = await ask(
    'Soubor projektu je poškozený (useknutý nebo prázdný), proto se do něj nic neuložilo. Vaše práce je v tomto okně a v záloze.\n\nNahradit soubor verzí z editoru? Poškozený soubor se předtím uschová vedle něj jako kopie (.txt).',
    { ok: 'Nahradit', cancel: 'Zrušit' },
  );
  if (!yes || !here()) return;
  try {
    let r = await store.replaceDamaged(d);
    // The copy's folder outside the permitted ones (#115): access confirmed, then tried once more.
    if (r.kind === 'copyfailed' && r.scope && access && store.loc.kind === 'local') {
      const { dir } = store.loc;
      await store.place(async () => {
        if (await access.folder(dir, { auto: false, why: 'se vedle souboru mohla uschovat kopie poškozeného souboru' })) r = await store.replaceDamaged(d);
      });
    }
    if (r.kind === 'replaced') void notify(`Projekt je uložený. Poškozený soubor je uschovaný vedle něj jako „${r.copy}“.`);
    else if (r.kind === 'copyfailed') await saveAs(`Poškozený soubor se nepodařilo uschovat (${r.why}), proto se nepřepsal.`);
    else if (r.kind === 'stale') here(); // (another project since: said)
  } catch (e) {
    void notify(`Projekt se nepodařilo uložit.\n${accessErr(e)}`);
  }
}

/**
 * Where to save the open project, then „Uložit jako“ (#831). True = it is saved (in a browser maybe downloaded), false =
 * `without` was chosen, null = neither.
 */
async function saveSomewhere(title: string, text: string, without?: string): Promise<boolean | null> {
  const here = sameProjectStill();
  const local = { value: 'local', label: isTauri() ? 'Uložit do počítače…' : 'Stáhnout soubor' };
  const drive = cloudConfig && cloud.hasDrive ? [{ value: 'drive', label: 'Uložit na Google Disk' }] : [];
  const to = await chooseAction(title, text, [...(isTauri() ? [local, ...drive] : [...drive, local]), ...(without ? [{ value: 'without', label: without }] : [])]);
  if (!to || !here()) return null;
  if (to === 'without') return false;
  let saved = false;
  await cmdSaveAs(to as 'local' | 'drive', () => (saved = true));
  return saved || null;
}

/** Soubor → Uložit jako → lokální disk / Google Disk: the project moves there. */
async function cmdSaveAs(target: 'local' | 'drive', done?: () => void) {
  if (target === 'drive' && !cloudConfig) return cloud.explainNoCloud(); // #668
  if (target === 'drive' && !cloud.hasDrive) {
    return void notify(cloud.user ? 'Povolte přístup ke Google Disku (účet vpravo nahoře).' : 'Pro ukládání na Google Disk se přihlaste účtem Google (vpravo nahoře).');
  }
  const here = holdsHere((t) => showNotice(t, 0)); // (#775)
  try {
    // Own copy of a colleague's shared project: the session left and its sharing dropped only once the
    // folder is chosen (cancelling keeps the colleague's project live, G4 #229) – before the copy is made
    // (it never carries the sharing, security N6).
    // Another project opened while saving as: it is never bound to this copy (F8).
    const still = attempts.stillFn();
    const leaveGuest = guestSaveAsStep({
      guestPid: () => (cloud.isGuest ? (cloud.info?.pid ?? null) : null),
      still,
      leave: () => cloud.leave(),
      dropShare: () => void delete state.project.share,
    });
    if (!leaveGuest && store.pending) await store.saveCurrent(); // the current content into the original file (#118)
    // A newer app's version (#128): the copy has only what this version can read – said before it is made.
    if (store.newer === 'opened' && (!(await ask(newerCopyAsk(store.saveAsName), { ok: 'Uložit kopii', cancel: 'Zrušit' })) || !here())) return;
    const fromKey = versionProj();
    const saved = await saveAsStep({
      save: () => (target === 'drive' ? store.saveAsDrive(still, leaveGuest) : store.saveAsLocal(still, leaveGuest)),
      still,
      locKey: () => store.locKey,
      ownFile: () => cloud.inFile(),
      downloaded: () => writer.downloaded(),
    });
    if (saved) {
      setDirty(false);
      // The window's backup says where the project is from this step on: closed right away, the next start would open
      // the file it was saved away from (#731: one in the Drive trash).
      if (store.locKey) writer.showingSample = false; // the sample saved is a project as any other
      writer.changed();
      writer.writeNow();
      scheduleAutosave();
      // An unsaved project's versions go with it to its first file (#176); a file's stay with that file.
      if (fromKey.startsWith('mem:') && store.locKey) {
        carryVersions(fromKey, store.locKey);
        moveCheckIgnored(fromKey, store.locKey); // the hidden findings too (D-123)
      }
      done?.();
    }
  } catch (e) {
    // (The same project loaded again, or an opening that came to nothing: not saved, never without a word.)
    if (e instanceof StaleOpen) return void (here() && showNotice('Uložit jako se nedokončilo – mezitím se otevíral projekt nebo změnil účet. Zkuste to znovu.', 0));
    void notify(`Uložení se nezdařilo.\n${errMsg(e)}`);
  }
}

/** Soubor → Přejmenovat projekt… (folder + file). */
async function cmdRename() {
  if (cloud.isGuest) return void cloud.renameShared(); // a Správce: only the shared title (D-183)
  if (store.readOnly) return flashLockBanner();
  const old = store.name;
  const still = sameProjectStill();
  const name = await promptText('Přejmenovat projekt', 'Nový název projektu', old, 'Přejmenovat');
  if (!name || sanitizeName(name) === old) return;
  if (!still()) return showNotice(OTHER_PROJECT, 0); // (#575; loaded again meanwhile it is the same one, #767)
  if (cloud.isGuest) return void cloud.renameShared(); // (joined to its sharing meanwhile)
  if (isReadOnly()) return showNotice(NOW_READONLY, 0);
  await renameProject(name);
}

/** The versions go with their project; the window isn't closed before (#765). */
const carryVersions = (from: string, to: string) => store.place(() => moveVersions(from, to));

/** … with the question about access and what follows it (#765). */
const renameProject = (name: string) => store.place(() => renameNow(name));
/** What the device keeps by a project's place goes with it (`to` null = it isn't known where: only the consent ends). */
async function movePlace(from: string, to: string | null): Promise<void> {
  if (to) unsentKeeper?.moved(from, to);
  const versions = to ? carryVersions(from, to) : null; // #176
  if (to) {
    moveCheckIgnored(from, to); // the hidden findings too (D-123)
    moveRecent(from, to);
  }
  // … the consent to machine translation and the notifications' state (#591): nothing is left for a new project there.
  moveConsent(from, to);
  if (to) chatApp?.moved(from);
  await versions;
}
/** A rename the app ended in the middle of (#822, D-269), of the project just opened; said once the project is seen. */
async function finishRename(starting = () => false): Promise<boolean> {
  const was = opener.placeKey;
  const done = await finishCutRename({ store, still: sameProjectStill(), readOnly: () => isReadOnly(), movePlace, rename: (name) => store.place(() => renameNow(name, true)) }).catch(() => false);
  if (!done) return false;
  const text = `Dokončilo se přerušené přejmenování projektu na „${iso(store.name)}“.`;
  // What the start had to say and nobody has seen goes with the project (#759).
  const untold = backups.stillUntold(was);
  if (untold !== null) {
    backups.untold(was, null);
    backups.untold(opener.placeKey, untold);
  }
  if (!hub.visible && !starting()) {
    // What was said about the project just opened isn't replaced unread.
    const shown = noticeBar.hidden ? null : notices.shown;
    if (!shown || sticky(shown)) showNotice(text, 0);
    else {
      notices.retext((n) => n === shown, `${shown.text} ${text}`);
      renderNotice(notices.shown!);
    }
    return true;
  }
  sayOnceSeen(text);
  if (hub.visible) void hub.show(false); // its card has the new name
  return true;
}
/** `cutOff`: one the app ended in the middle of, finished by itself. */
async function renameNow(name: string, cutOff = false): Promise<boolean> {
  const old = store.name;
  let left: string | null = null; // the place whose things didn't go along yet
  const here = holdsHere((t) => void (cutOff || showNotice(t, 0)));
  const still = sameProjectStill();
  try {
    await store.flush();
    if (!here()) return false;
    const fromKey = (left = versionProj());
    try {
      await store.rename(name);
    } catch (e) {
      // The folder outside the permitted ones (#115): access confirmed, then tried once more.
      if (!(e instanceof FileForbidden) || !access || cutOff) throw e;
      if (!(await access.folder(e.path, { auto: false, why: 'šel projekt přejmenovat' }))) {
        void notify('Projekt se nepřejmenoval – na disku se nic nezměnilo. Přejmenujte ho ve správci souborů, nebo použijte Soubor → Uložit jako.');
        return false;
      }
      // (A rename the app ended after: what is kept by the old place can be brought now, #822.)
      await store.leftBehind().catch(() => undefined);
      if (!here()) return false;
      await store.rename(name);
    }
    // What is kept by its place goes with the project – only while it is still the open one (else its key is unknown here).
    left = null;
    movePlace(fromKey, still() ? store.locKey : null);
    if (!still()) chatApp?.moved(fromKey);
    // Another project opened meanwhile: nothing of it changes (renamed on the disk only, G4).
    if (!still()) return false;
    // Shared by this account: its shared title follows (#566), unless a Správce changed it (#660).
    if (cutOff) cloud.renamedEarly(store.name, old);
    else void cloud.renamed(store.name, old);
    // The title page follows the project name when it was empty or the same.
    if (!state.project.meta.title.trim() || state.project.meta.title.trim() === old) state.project.meta.title = store.name;
    setDirty(true);
    scheduleAutosave();
    return true;
  } catch (e) {
    if (!cutOff) void notify(`Projekt se nepodařilo přejmenovat.\n${accessErr(e)}`);
    return false;
  } finally {
    // Moved all the same (a rename cut off was finished first, or only the folder was renamed): they go there too.
    if (left && still() && store.locKey && store.locKey !== left) movePlace(left, store.locKey);
  }
}

/** A failure's text; missing access where it can't be confirmed (iPadOS, Android) never advises confirming it (#115). */
function accessErr(e: unknown): string {
  return e instanceof FileForbidden && !access ? FORBIDDEN_NO_GATE_MSG : errMsg(e);
}

/** More windows of the one desktop app (D-161); not iPadOS / Android, not the browser (tabs there). */
const desktopWindows = isTauri() && !mobileApp;
const NEW_WINDOW_KEY = 'Ctrl+Shift+N';
/** Nové okno (Ctrl+Shift+N): a further window with the Hub. */
async function cmdNewWindow() {
  try {
    await openNewWindow();
  } catch (e) {
    void notify(`Nové okno se nepodařilo otevřít.\n${errMsg(e)}`);
  }
}

/**
 * A file the window was started with (D-161): as from Otevřít… – what fails is told there. `newWindow`: in a
 * further window (this one keeps its project); a window that can't be made – here.
 */
async function openLaunched(o: NonNullable<StartPlan['open']>, newWindow = false) {
  if (newWindow) {
    try {
      await openNewWindow(undefined, o.path);
      return;
    } catch {
      /* here then */
    }
  }
  try {
    if (o.how === 'import') await scriptImport.fromPath(o.path);
    else await openFromPath(await store.nowAt(o.path));
  } catch {
    /* told already */
  }
}

/** Contents of the "Soubor" menu. */
function fileMenu(): MenuItem[] {
  const guest = cloud.isGuest;
  const sep = { separator: true, label: '' };
  return [
    { label: 'Nový projekt…', hint: 'Ctrl+N', action: () => cmdNew() },
    { label: 'Otevřít…', hint: 'Ctrl+O', action: () => void cmdOpen() },
    ...(desktopWindows ? [{ label: 'Nové okno', hint: NEW_WINDOW_KEY, action: () => void cmdNewWindow() }] : []),
    { label: 'Importovat scénář…', hint: IMPORT_KEY, action: () => void scriptImport.pick() },
    { label: 'Projekty', action: () => hub.show() },
    sep,
    { label: 'Uložit', hint: 'Ctrl+S', disabled: guest, action: () => void cmdSave() },
    {
      label: 'Uložit jako',
      submenu: [
        { label: 'Uložit na lokální disk…', action: () => void cmdSaveAs('local') },
        {
          // Without the cloud it says why (#668).
          label: cloud.hasDrive || !cloudConfig ? 'Uložit na Google Disk' : 'Uložit na Google Disk (přihlaste se)',
          action: () => void cmdSaveAs('drive'),
        },
      ],
    },
    { label: 'Přejmenovat projekt…', hint: 'F2', disabled: guest && !cloud.canRenameShared, action: () => void cmdRename() },
    { label: 'Verze projektu…', action: () => void versionsDialog.open() },
    {
      // Branches (#358, D-179).
      label: 'Větve',
      submenu: [
        { label: 'Větve projektu…', action: () => void branchView.open() },
        { label: 'Vytvořit větev…', disabled: guest, action: () => void branchView.create() },
        ...(state.project.branch ? [{ label: 'Sloučit do hlavní verze…', action: () => void branchView.mergeIntoMain() }] : []),
      ],
    },
    ...(state.project.season || state.project.episode
      ? [
          {
            // TV season (#361, D-180).
            label: 'Série',
            submenu: [
              { label: state.project.season ? 'Epizody série…' : 'Série…', action: () => void seasonView.open() },
              ...(state.project.season ? [{ label: 'Vytvořit scénáře epizod', disabled: guest || isReadOnly(), action: () => void seasonView.createEpisodes() }] : [{ label: 'Otevřít sérii', action: () => void seasonView.openSeason(null) }]),
              { label: state.project.season ? 'Převzít změny z epizod' : 'Převzít změny ze série', action: () => void seasonView.exchangeNow(true) },
            ],
          },
        ]
      : []),
    { label: 'Konflikty sloučení', action: () => conflictPanel.open(true) },
    { label: 'Kontrola scénáře', action: () => void checkFromAnywhere(() => scriptCheck.open(true)) },
    { label: 'Další problém ve scénáři', hint: NEXT_KEY, action: () => void checkFromAnywhere(() => scriptCheck.step(1)) },
    { label: 'Předchozí problém ve scénáři', hint: PREV_KEY, action: () => void checkFromAnywhere(() => scriptCheck.step(-1)) },
    {
      label: 'Pravopis',
      submenu: [
        { label: 'Projít pravopis…', hint: SPELL_KEYS.next, action: () => void checkFromAnywhere(() => spell.start(1)) },
        { label: 'Předchozí chyba v pravopisu', hint: SPELL_KEYS.prev, action: () => void checkFromAnywhere(() => spell.start(-1)) },
        { label: spell.on ? 'Nepodtrhávat chyby ve scénáři' : 'Podtrhávat chyby ve scénáři', action: () => spell.setEnabled(!spell.on) },
        { label: '', separator: true },
        ...SCRIPT_LANGS.map((l) => ({
          label: `Jazyk scénáře: ${l.label}${l.id === scriptLang(state.project) ? ' ✓' : ''}`,
          disabled: isReadOnly(),
          action: () => setProjectLang(l.id),
        })),
      ],
    },
    {
      // The Záběry workspace's commands with their keys (#271): enabled there.
      label: 'Záběry',
      submenu: ((here) => [
        { label: 'Otevřít pracoviště Záběry', hint: 'Alt+8', action: () => switchWorkspace('shots') },
        { label: '', separator: true },
        { label: 'Nový záběr', hint: SHOT_KEYS.add, disabled: !here || isReadOnly(), action: () => shotView.run('add') },
        { label: 'Posunout záběr výš', hint: SHOT_KEYS.up, disabled: !here || isReadOnly(), action: () => shotView.run('up') },
        { label: 'Posunout záběr níž', hint: SHOT_KEYS.down, disabled: !here || isReadOnly(), action: () => shotView.run('down') },
        { label: 'Smazat záběr', hint: SHOT_KEYS.del, disabled: !here || isReadOnly(), action: () => shotView.run('del') },
        { label: 'Předchozí scéna', hint: SHOT_KEYS.prevScene, disabled: !here, action: () => shotView.run('prevScene') },
        { label: 'Další scéna', hint: SHOT_KEYS.nextScene, disabled: !here, action: () => shotView.run('nextScene') },
        { label: 'Tabulka / Storyboard', hint: SHOT_KEYS.mode, disabled: !here, action: () => shotView.run('mode') },
      ])(state.view === 'shots'),
    },
    {
      // The Rešerše workspace's commands with their keys (#284, D-149); Vložit citaci where the script is.
      label: 'Rešerše',
      submenu: ((here, script) => [
        { label: 'Otevřít pracoviště Rešerše', hint: 'Alt+9', action: () => switchWorkspace('research') },
        { label: 'Vložit citaci k označenému textu…', hint: CITE_KEY, disabled: !script || isReadOnly(), action: () => citeMarks.insert() },
        { label: '', separator: true },
        { label: 'Nová poznámka', hint: RESEARCH_KEYS.addNote, disabled: !here || isReadOnly(), action: () => researchView.run('addNote') },
        { label: 'Nový zdroj', hint: RESEARCH_KEYS.addRef, disabled: !here || isReadOnly(), action: () => researchView.run('addRef') },
        { label: 'Importovat zdroje (Zotero: CSL-JSON, BibTeX, RIS)…', disabled: isReadOnly(), action: () => void switchWorkspace('research').then(() => researchView.importFile()) },
        { label: 'Posunout poznámku výš', hint: RESEARCH_KEYS.up, disabled: !here || isReadOnly(), action: () => researchView.run('up') },
        { label: 'Posunout poznámku níž', hint: RESEARCH_KEYS.down, disabled: !here || isReadOnly(), action: () => researchView.run('down') },
        { label: 'Smazat vybranou poznámku / zdroj', hint: RESEARCH_KEYS.del, disabled: !here || isReadOnly(), action: () => researchView.run('del') },
        { label: 'Hledat v rešerši', hint: RESEARCH_KEYS.find, disabled: !here, action: () => researchView.run('find') },
        { label: '', separator: true },
        ...researchView.menuItems(here),
      ])(state.view === 'research', scriptOnScreen(layoutOf(state.view, state.split))),
    },
    {
      // The Překlad workspace (#360, D-181) with its keys.
      label: 'Překlad',
      submenu: ((here) => [
        { label: 'Otevřít pracoviště Překlad', hint: TR_KEYS.open, action: () => switchWorkspace('translation') },
        { label: 'Další odstavec k překladu', hint: TR_KEYS.next, disabled: !here, action: () => translationView.run('next') },
        { label: 'Přeložit scénu strojově…', disabled: !here || isReadOnly(), action: () => void translationView.machineTranslate() },
        { label: 'Strojový překlad – služba a klíč…', action: () => void translationView.mtSetup() },
        { label: 'Exportovat přeložený scénář…', action: () => translationView.run('export') },
        { label: 'Smazat překlad jazyka…', disabled: !here || isReadOnly(), action: () => void translationView.deleteLanguage() },
      ])(state.view === 'translation'),
    },
    {
      // Paragraph alternates (#346, D-172) with their keys; where the script is on screen.
      label: 'Alternativy odstavců',
      submenu: ((script, ro) => [
        { label: 'Uložit odstavec jako alternativu', hint: ALT_KEYS.save, disabled: !script || ro, action: () => altsView.save() },
        { label: 'Další alternativa do scénáře', hint: ALT_KEYS.next, disabled: !script || ro, action: () => altsView.cycle(1) },
        { label: 'Předchozí alternativa do scénáře', hint: ALT_KEYS.prev, disabled: !script || ro, action: () => altsView.cycle(-1) },
        { label: 'Alternativy odstavce', action: () => altsView.open(true, 'block') },
        { label: 'Všechny alternativy a hledání', action: () => altsView.open(true, 'all') },
      ])(scriptOnScreen(layoutOf(state.view, state.split)), isReadOnly()),
    },
    {
      // The stash and omitted scenes (#355, D-173); where the script is on screen.
      label: 'Odkladiště',
      submenu: ((script, ro, scene) => [
        { label: 'Přesunout výběr do odkladiště', hint: STASH_KEYS.take, disabled: !script || ro, action: () => stashView.take() },
        ...(scene && script ? stashSceneMenu(scene).map((m) => ({ ...m, label: `${m.label} u kurzoru` })) : []),
        { label: 'Odkladiště (panel)', action: () => stashView.open(true) },
      ])(scriptOnScreen(layoutOf(state.view, state.split)), isReadOnly(), state.scenes.find((x) => x.index === sceneAt(state.caretIndex))?.id),
    },
    // Colours of headings and characters (#278, D-147) with the key of „Zvýraznit postavy“.
    { label: 'Barvy scénáře', submenu: colorsMenu() },
    { label: 'Psaní scénáře', submenu: smartTypingMenu((msg) => showNotice(msg, 0)) },
    { label: 'Psací sprint…', hint: SPRINT_KEY, action: () => sprintView.open() },
    // Chat and notifications (#357, D-182): no shortcut (none free) – the buttons in the top bar and the palette.
    { label: 'Chat a oznámení', submenu: chatApp?.menu() ?? [] },
    // Assignments, statuses and tasks (#348, D-174): no shortcut – the palette finds them here.
    {
      label: 'Úkoly a stavy',
      submenu: [
        { label: 'Úkoly a stavy…', action: () => workApp?.open('tasks') },
        { label: 'Upravit stavy…', action: () => workApp?.open('statuses') },
        { label: 'Zvýraznit moje kartičky (Beat Board)', action: () => void workApp?.ensureMe().then((ok) => ok && switchWorkspace('beats').then(() => beatBoard.toggleMine())) },
      ],
    },
    // Čtená zkouška (#336, D-163): play from the caret / pause / resume, stop, the voices.
    {
      label: 'Čtená zkouška',
      submenu: ((script) => [
        { label: tableRead.playing ? 'Pozastavit čtení' : tableRead.active ? 'Pokračovat ve čtení' : 'Přehrát od kurzoru', hint: TABLE_READ_KEY, disabled: !script, action: () => tableRead.toggle() },
        { label: 'Zastavit čtení', hint: 'Esc', disabled: !tableRead.active, action: () => tableRead.stop() },
        { label: 'Hlasy čtené zkoušky…', disabled: !script, action: () => tableRead.openVoices() },
      ])(scriptOnScreen(layoutOf(state.view, state.split))),
    },
    { label: 'Nastavení…', hint: 'Ctrl+,', action: () => openSettings() },
    // What's new, updates, the error log (D-184) and the palette's help.
    { label: 'Nápověda', submenu: [{ label: 'Nápověda a klávesové zkratky', action: () => openPalette('help') }, ...shellMenu()] },
    sep,
    ...cloud.shareMenuItems(),
    sep,
    {
      label: 'Exportovat',
      submenu: [
        { label: 'Scénář – PDF, Final Draft, Fountain, text…', action: () => cmdExport() },
        { label: 'PDF scénáře / tisk…', hint: printHere() === 'script' ? 'Ctrl+P' : undefined, action: () => cmdPrint() },
        { label: 'Sides pro herce (PDF)…', action: () => cmdSides() },
        { label: 'PDF natáčecího plánu…', hint: state.view === 'schedule' ? 'Ctrl+P' : undefined, action: () => exportSchedulePdf() },
        { label: 'PDF rozpočtu…', hint: state.view === 'budget' ? 'Ctrl+P' : undefined, action: () => void budgetView.exportPdf() },
        { label: 'PDF tabulky záběrů…', hint: state.view === 'shots' && shotView.mode === 'table' ? 'Ctrl+P' : undefined, action: () => void shotView.exportPdf('table') },
        { label: 'Storyboard PDF…', hint: state.view === 'shots' && shotView.mode === 'board' ? 'Ctrl+P' : undefined, action: () => void shotView.exportPdf('board') },
        { label: 'Tabulka záběrů (.csv)…', action: () => void shotView.exportCsv() },
        { label: 'PDF rešerše…', hint: state.view === 'research' ? 'Ctrl+P' : undefined, action: () => void researchView.exportPdf() },
        { label: 'Seznam zdrojů (.txt)…', action: () => void researchView.exportBibliography() },
        { label: 'Zdroje jako CSL-JSON…', action: () => void researchView.exportCsl() },
        { label: 'PDF osnovy Beat Boardu…', hint: printHere() === 'outline' ? 'Ctrl+P' : undefined, action: () => cmdOutline('pdf') },
        { label: 'Osnova Beat Boardu (.txt)…', action: () => cmdOutline('txt') },
        { label: 'PDF treatmentu a bible příběhu…', hint: printHere() === 'treatment' ? 'Ctrl+P' : undefined, action: () => cmdTreatment('pdf') },
        { label: 'Treatment a bible příběhu (.txt)…', action: () => cmdTreatment('txt') },
        { label: 'Fountain (.fountain)…', action: () => void cmdExportFountain() },
        { label: 'Final Draft (.fdx)…', action: () => void cmdExportFdx() },
        { label: 'Prostý text scénáře (.txt)…', action: () => cmdExport('txt') },
        { label: 'Podklady pro tým (.md)…', action: () => void cmdExportTeam() },
      ],
    },
    { label: 'Titulní strana a dokument…', action: () => openTitleDialog() },
    { label: 'Stránky', submenu: pagesMenu() },
  ];
}

/** Alternates (#346, D-172) are not carried into Final Draft, Fountain or plain text: the notice when the project has any. */
const FORMAT_NAMES: Record<Exclude<ExportFormat, 'pdf'>, string> = { fdx: 'Final Draftu', fountain: 'Fountainu', txt: 'prostého textu' };
const altsNotCarried = (into: string): string | null =>
  state.project.alts?.length ? `Do ${into} se exportuje jen verze ve scénáři – alternativy odstavců se nepřenášejí (v PDF mohou být jako příloha).` : null;

/** Final Draft XML (#177, D-122) – through the export dialog (#335, D-162). */
function cmdExportFdx() {
  cmdExport('fdx');
}

function cmdExportFountain() {
  cmdExport('fountain');
}

/** What Ctrl+P prints now (D-087): the Beat Board's Treatment view its treatment (#268). */
function printHere() {
  return printTarget(layoutOf(state.view, state.split), state.project.beatBoard.view.mode === 'treatment');
}

/** Ctrl+P: the PDF of what is on screen (D-087) – the schedule, the budget, otherwise the script. */
function cmdPrintHere() {
  const t = printHere();
  // A field still being typed in commits its value first (change on blur).
  if (t !== 'script' && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (t === 'schedule') exportSchedulePdf();
  else if (t === 'budget') void budgetView.exportPdf();
  else if (t === 'shots') void shotView.exportPdf();
  else if (t === 'research') void researchView.exportPdf();
  else if (t === 'outline') cmdOutline('pdf');
  else if (t === 'treatment') cmdTreatment('pdf');
  else cmdPrint();
}

// ------------------------------------------------------------------ script export (#335, D-162)

/** The project as the export dialog chose its text: the original, or its translation (#360, D-181). */
function exportText(p: Project, lang = ($('#form-print').querySelector<HTMLSelectElement>('select[name="textLang"]')?.value ?? '')): Project {
  return lang ? translatedProject(p, lang) : p;
}

const exportDialog = createExportDialog({
  projectSize: () => state.project.pageSize,
  stashNote: () => stashExportNote(state.project),
  fdxNote: () => fdxHeaderNote(state.project.meta),
  pageCount: (size) => {
    refresh();
    const p = withoutMarkers(exportText(currentProject())); // as the export lays it out
    // Locked pages (#345): the range is by their numbers – the last one.
    return lastPageNumber(pagesOf(p, p.blocks, pageGeometry(p), pageRules(p), size));
  },
  // The citation style is the project's (D-149): changing it here is a step of the script's Zpět.
  prepare: (form) => {
    const style = form.elements.namedItem('citeStyle') as HTMLSelectElement;
    if (!style.options.length) for (const x of CITE_STYLES) {
      const o = document.createElement('option');
      o.value = x.id;
      o.textContent = x.label;
      style.append(o);
    }
    style.value = citeStyleOf(state.project);
    style.disabled = isReadOnly();
    // The text: the original or a translation (#360) – chosen from the Překlad workspace, else the original.
    const lang = form.elements.namedItem('textLang') as HTMLSelectElement;
    fillTextLangs(lang, state.project, scriptLang(state.project), exportTextLang || (state.view === 'translation' ? translationView.language : ''));
    exportTextLang = '';
  },
  run: (opts, range, form) => {
    if (opts.format !== 'pdf') return void exportScriptFile(opts, range);
    const style = (form.elements.namedItem('citeStyle') as HTMLSelectElement).value as CiteStyle;
    if (opts.sources && CITE_STYLES.some((x) => x.id === style)) setStyleFromScript(style);
    refresh();
    const print: PrintOptions = { ...opts, range, paper: exportPaper(opts, state.project.pageSize) };
    // Let the dialog close before the system print dialog takes over.
    setTimeout(() => {
      const p = withoutMarkers(exportText(currentProject()), (m, a, b) => applyEdit(m as never, a, b, null));
      printProject(p, print, {
        labels: new Map(state.scenes.map((s) => [s.id, s.label])),
        scenes: state.scenes,
        blockOrder: editor.blockOrder(),
        colors: opts.colors ? scriptColorMap(p.blocks) : undefined,
      });
    }, 50);
  },
});

/** The export dialog; `format` preselects one (Ctrl+P = PDF). */
function cmdExport(format?: ExportFormat) {
  exportDialog.open(format);
}

/** Opens the export dialog with PDF; printing starts from the dialog. */
function cmdPrint() {
  cmdExport('pdf');
}

const FILE_FILTERS: Record<Exclude<ExportFormat, 'pdf'>, { name: string; extensions: string[] }> = {
  fdx: { name: 'Final Draft (.fdx)', extensions: ['fdx'] },
  fountain: { name: 'Fountain (.fountain)', extensions: ['fountain'] },
  txt: { name: 'Text (.txt)', extensions: ['txt'] },
};

/** Final Draft, Fountain or plain text of the script, without conflict markers (D-063). */
async function exportScriptFile(opts: ExportOptions, range: PageRange | null) {
  try {
    refresh();
    const out = withoutMarkers(exportText(currentProject()));
    // No title page: the exports write one only from a filled title page.
    const meta: TitleMeta = opts.titlePage ? out.meta : { ...out.meta, title: '', subtitle: '', credit: '', author: '', source: '', draftDate: '', contact: '', contactR: '' };
    const format = opts.format === 'pdf' ? 'txt' : opts.format;
    const content =
      format === 'fdx'
        ? toFdx(meta, out.blocks, out.sceneLock, groupMarks(out.textMarks), out.revisions, pageRules(out).format, fdxPages(out))
        : format === 'fountain'
          ? toFountain(meta, out.blocks, groupMarks(out.textMarks))
          : scriptText(
              { meta: out.meta, blocks: out.blocks, size: exportPaper(opts, out.pageSize), geometry: pageGeometry(out), rules: pageRules(out), labels: new Map(state.scenes.map((s) => [s.id, s.label])), lock: out.pageLock, marks: groupMarks(out.textMarks) },
              { titlePage: opts.titlePage, sceneNumbers: opts.sceneNumbers, paginated: opts.paginated, range },
            );
    const saved = await saveTextFile(`${suggestName('json').replace(/\.json$/, '')}.${format}`, content, FILE_FILTERS[format]);
    // Working notes are left out of Final Draft (#341, D-165), formatting Fountain has no marks for (#521):
    // said once the file is written.
    const left = format === 'fdx' ? fdxLeftOut(out.blocks, out.textMarks) : format === 'fountain' ? fountainLeftOut(out.blocks, out.textMarks) : null;
    const notice = [left, altsNotCarried(FORMAT_NAMES[format])].filter(Boolean).join(' ');
    if (saved && notice) showNotice(notice, 0);
  } catch (e) {
    void notify(`Export se nezdařil.\n${errMsg(e)}`);
  }
}

// ------------------------------------------------------------------ sides (#274, D-146)

const SIDES_KEY = 'aidraft.sides';
/** The sides choice is remembered per project on this device (by its location; an unsaved one shares one). */
const sidesProject = () => placeKey(openIds()) ?? 'memory';
const sidesState: { pick: SidesPick; chars: SidesCharacter[]; scenes: SceneInfo[] } = { pick: { characters: [], added: [], removed: [] }, chars: [], scenes: [] };

function readSidesRaw(): string | null {
  try {
    return localStorage.getItem(SIDES_KEY);
  } catch {
    return null;
  }
}

/** Opens the sides dialog (File → Export, the Export workspace): characters and scenes to choose. */
function cmdSides() {
  const dlg = $<HTMLDialogElement>('#dlg-sides');
  if (dlg.open) return;
  refresh();
  const o = readSidesPrefs(readSidesRaw(), sidesProject());
  // An omitted scene (#355) is never in sides: nothing to act.
  sidesState.scenes = sidesScenes(state.scenes);
  sidesState.chars = sidesCharacters(sidesState.scenes, state.project.bible);
  // Choices of characters no longer in the script are dropped (scene ids are ignored when missing).
  sidesState.pick = { characters: o.characters.filter((k) => sidesState.chars.some((c) => c.key === k)), added: o.added, removed: o.removed };
  const form = $<HTMLFormElement>('#form-sides');
  (form.elements.namedItem('sceneNumbers') as HTMLInputElement).checked = o.sceneNumbers;
  (form.elements.namedItem('revisions') as HTMLInputElement).checked = o.revisions;
  (form.elements.namedItem('colors') as HTMLInputElement).checked = o.colors;
  renderSides();
  openModal(dlg);
}

function sidesCheck(label: string, checked: boolean, data: Record<string, string>, hint?: string): HTMLLabelElement {
  const l = document.createElement('label');
  l.className = 'check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = checked;
  for (const [k, v] of Object.entries(data)) box.dataset[k] = v;
  l.append(box, ` ${label}`);
  if (hint) {
    const h = document.createElement('span');
    h.className = 'muted';
    h.textContent = ` ${hint}`;
    l.append(h);
  }
  return l;
}

/** Both lists and the summary from the current choice. */
function renderSides() {
  const { pick, chars, scenes } = sidesState;
  const chosen = pickedScenes(pick, chars, scenes);
  const charList = $('#sides-chars');
  const sceneList = $('#sides-scenes');
  const keepScroll = [charList.scrollTop, sceneList.scrollTop];
  charList.replaceChildren(
    ...(chars.length
      ? chars.map((c) => sidesCheck(c.name, pick.characters.includes(c.key), { char: c.key }, `(${c.sceneIds.length})`))
      : [Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Ve scénáři nejsou žádné postavy.' })]),
  );
  sceneList.replaceChildren(
    ...(scenes.length
      ? scenes.map((s) => sidesCheck(`${s.label}. ${s.heading}`, chosen.includes(s.id), { scene: s.id }))
      : [Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Scénář nemá žádné scény.' })]),
  );
  [charList.scrollTop, sceneList.scrollTop] = keepScroll;
  const go = $<HTMLFormElement>('#form-sides').querySelector<HTMLButtonElement>('button[value="print"]')!;
  const summary = $('#sides-summary');
  if (!chosen.length) {
    summary.textContent = 'Vyberte postavu nebo scénu.';
    go.disabled = true;
    return;
  }
  // Paged like the PDF: without conflict markers (D-063).
  const p = withoutMarkers(currentProject());
  const pag = pagesOf(p, p.blocks);
  const pages = sidesLayout(p.blocks, pag, new Set(chosen)).pages;
  summary.textContent = `Scén: ${chosen.length} · stran: ${pages.length} (str. ${pageRanges(pages, (n) => pageLabel(pag, n))})`;
  go.disabled = false;
}

$<HTMLFormElement>('#form-sides').addEventListener('change', (e) => {
  const box = e.target as HTMLInputElement;
  if (box.dataset.char) sidesState.pick = toggleCharacter(sidesState.pick, sidesState.chars, box.dataset.char, box.checked);
  else if (box.dataset.scene) sidesState.pick = toggleScene(sidesState.pick, sidesState.chars, box.dataset.scene, box.checked);
  else return;
  renderSides();
  // The re-rendered box keeps the keyboard focus.
  const sel = box.dataset.char ? `[data-char="${CSS.escape(box.dataset.char)}"]` : `[data-scene="${CSS.escape(box.dataset.scene!)}"]`;
  $('#dlg-sides').querySelector<HTMLInputElement>(sel)?.focus();
});

$<HTMLFormElement>('#form-sides').addEventListener('submit', (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter && submitter.value !== 'print') return;
  const form = e.target as HTMLFormElement;
  const { pick, chars, scenes } = sidesState;
  const chosen = pickedScenes(pick, chars, scenes);
  if (!chosen.length) {
    e.preventDefault();
    return;
  }
  const sceneNumbers = (form.elements.namedItem('sceneNumbers') as HTMLInputElement).checked;
  const revisions = (form.elements.namedItem('revisions') as HTMLInputElement).checked;
  const colors = (form.elements.namedItem('colors') as HTMLInputElement).checked;
  try {
    localStorage.setItem(SIDES_KEY, writeSidesPrefs(readSidesRaw(), sidesProject(), { ...pick, sceneNumbers, revisions, colors }));
  } catch {
    /* ignore */
  }
  const opts: PrintOptions = { titlePage: false, sceneNumbers, onlyRevised: false, revisions: revisions ? 'stripe' : 'off', notes: 'hide', colors, sources: false, alts: false, intro: false };
  // Let the dialog close before the system print dialog takes over.
  setTimeout(() => {
    const p = withoutMarkers(currentProject(), (m, a, b) => applyEdit(m as never, a, b, null));
    printProject(p, opts, {
      // All scenes (an omitted one on a page is crossed out with its number).
      labels: new Map(state.scenes.map((s) => [s.id, s.label])),
      scenes: state.scenes,
      blockOrder: editor.blockOrder(),
      colors: colors ? scriptColorMap(p.blocks) : undefined,
      sides: { sceneIds: new Set(chosen), label: sidesLabel(pick, chars, scenes) },
    });
  }, 50);
});

// ------------------------------------------------------------------ outline export (#252, D-141)

const OUTLINE_KEY = 'aidraft.outline';
/** The outline dialog's choices, remembered on this device (survive a restart). */
function loadOutlinePrefs(): OutlinePrefs {
  try {
    return readOutlinePrefs(localStorage.getItem(OUTLINE_KEY));
  } catch {
    return readOutlinePrefs(null);
  }
}

/** Opens the outline export (Beat Board „Osnova“, Ctrl+P there, File → Export); `format` preselects one. */
function cmdOutline(format?: 'pdf' | 'txt') {
  const dlg = $<HTMLDialogElement>('#dlg-outline');
  if (dlg.open) return;
  const o = loadOutlinePrefs();
  const form = $<HTMLFormElement>('#form-outline');
  const el = (n: string) => form.elements.namedItem(n);
  (el('format') as RadioNodeList).value = format ?? o.format;
  (el('lanes') as HTMLInputElement).checked = o.lanes;
  (el('notes') as HTMLInputElement).checked = o.notes;
  (el('tags') as HTMLInputElement).checked = o.tags;
  openModal(dlg);
}

$<HTMLFormElement>('#form-outline').addEventListener('submit', (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== 'export') return;
  const form = e.target as HTMLFormElement;
  const el = (n: string) => form.elements.namedItem(n);
  const prefs: OutlinePrefs = {
    format: (el('format') as RadioNodeList).value === 'txt' ? 'txt' : 'pdf',
    lanes: (el('lanes') as HTMLInputElement).checked,
    notes: (el('notes') as HTMLInputElement).checked,
    tags: (el('tags') as HTMLInputElement).checked,
  };
  try {
    localStorage.setItem(OUTLINE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
  void exportOutline(prefs);
});

async function exportOutline(prefs: OutlinePrefs) {
  try {
    refresh();
    const out = withoutMarkers(currentProject()); // exported without conflict markers (D-063)
    const outline = buildOutline(out, getScenes(out.blocks, out.sceneLock, out.beatBoard.lanes), prefs);
    // Citations of a deleted source are left out (D-194): said, the export goes on.
    if (outline.missing) showNotice(missingNotice(outline.missing), 0);
    if (prefs.format === 'txt') {
      const base = suggestName('json').replace(/\.json$/, '');
      await saveTextFile(`${base} – osnova.txt`, outlineText(outline), { name: 'Text (.txt)', extensions: ['txt'] });
      return;
    }
    // Let the dialog close before the system print dialog takes over.
    await new Promise((r) => setTimeout(r, 50));
    await printPages(outlineDocs(outline), {
      paper: out.pageSize === 'letter' ? 'letter' : 'a4',
      orientation: 'portrait',
      footer: `${outline.title} · Osnova`,
      created: new Date(),
    });
  } catch (err) {
    void notify(`Export se nezdařil.\n${errMsg(err)}`);
  }
}

// ------------------------------------------------------------------ treatment and bible export (#268)

const TREATMENT_KEY = 'aidraft.treatment';
const TREATMENT_FIELDS = ['beats', 'characters', 'places', 'lines', 'colors'] as const;
/** The treatment dialog's choices, remembered on this device (survive a restart). */
function loadTreatmentPrefs(): TreatmentPrefs {
  try {
    return readTreatmentPrefs(localStorage.getItem(TREATMENT_KEY));
  } catch {
    return readTreatmentPrefs(null);
  }
}

/** Opens the treatment export (Beat Board „Treatment“, Ctrl+P in its Treatment view, File → Export). */
function cmdTreatment(format?: 'pdf' | 'txt') {
  const dlg = $<HTMLDialogElement>('#dlg-treatment');
  if (dlg.open) return;
  const o = loadTreatmentPrefs();
  const form = $<HTMLFormElement>('#form-treatment');
  const el = (n: string) => form.elements.namedItem(n);
  (el('format') as RadioNodeList).value = format ?? o.format;
  for (const k of TREATMENT_FIELDS) (el(k) as HTMLInputElement).checked = o[k];
  syncTreatmentForm();
  openModal(dlg);
}

/** Colours only with the lines or the beats; nothing chosen = nothing to export. */
function syncTreatmentForm() {
  const form = $<HTMLFormElement>('#form-treatment');
  const box = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
  const prefs = { beats: box('beats').checked, characters: box('characters').checked, places: box('places').checked, lines: box('lines').checked, colors: box('colors').checked };
  box('colors').disabled = !prefs.beats && !prefs.lines;
  const go = form.querySelector<HTMLButtonElement>('button[value="export"]')!;
  go.disabled = !hasContent(prefs);
  go.title = go.disabled ? 'Zaškrtněte, co má export obsahovat' : '';
}
$<HTMLFormElement>('#form-treatment').addEventListener('change', syncTreatmentForm);

$<HTMLFormElement>('#form-treatment').addEventListener('submit', (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== 'export') return;
  const form = e.target as HTMLFormElement;
  const el = (n: string) => form.elements.namedItem(n);
  const prefs: TreatmentPrefs = { ...readTreatmentPrefs(null), format: (el('format') as RadioNodeList).value === 'txt' ? 'txt' : 'pdf' };
  for (const k of TREATMENT_FIELDS) prefs[k] = (el(k) as HTMLInputElement).checked;
  try {
    localStorage.setItem(TREATMENT_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
  if (hasContent(prefs)) void exportTreatment(prefs);
});

async function exportTreatment(prefs: TreatmentPrefs) {
  try {
    refresh();
    const out = withoutMarkers(currentProject()); // exported without conflict markers (D-063)
    const t = buildTreatment({
      title: out.meta.title,
      board: out.beatBoard,
      blocks: out.blocks,
      scenes: getScenes(out.blocks, out.sceneLock, out.beatBoard.lanes),
      entities: out.bible.entities,
      research: out,
    });
    // Citations of a deleted source are left out (D-194): said, the export goes on.
    const gone = missingNotice(treatmentMissing(t, prefs));
    if (gone) showNotice(gone, 0);
    if (prefs.format === 'txt') {
      const base = suggestName('json').replace(/\.json$/, '');
      await saveTextFile(`${base} – treatment.txt`, treatmentText(t, prefs), { name: 'Text (.txt)', extensions: ['txt'] });
      return;
    }
    // Let the dialog close before the system print dialog takes over.
    await new Promise((r) => setTimeout(r, 50));
    await printPages(treatmentDocs(t, prefs), {
      paper: out.pageSize === 'letter' ? 'letter' : 'a4',
      orientation: 'portrait',
      footer: `${t.title} · ${prefs.beats ? 'Treatment' : 'Bible příběhu'}`,
      created: new Date(),
    });
  } catch (err) {
    void notify(`Export se nezdařil.\n${errMsg(err)}`);
  }
}

/** Opens a scene in the editor with the caret at the end of its last block (not just the heading). */
function openSceneEnd(id: string) {
  showView('editor');
  focusSceneEnd(id);
}

/** Puts the caret at the end of a scene's last block (the editor must be visible). */
function focusSceneEnd(id: string) {
  const scene = state.scenes.find((s) => s.id === id);
  const blocks = editor.getBlocks();
  const lastId = scene ? blocks[scene.end - 1]?.id : null;
  editor.focusBlockEnd(lastId ?? id);
}

/** Inserts a new empty scene in front of scene `beforeId` (null = after the last one). */
function insertSceneBefore(beforeId: string | null) {
  if (refused()) return;
  const id = uid();
  const next = insertBefore(editor.getBlocks(), beforeId, [
    { id, type: 'scene', text: '' },
    { id: uid(), type: 'action', text: '' },
  ]);
  if (!next) return showNotice(SCENE_GONE, 0);
  editor.replaceBlocks(next);
  if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
  refresh();
  // The caret goes into the new heading, ready for "INT. …".
  editor.focusBlockEnd(id);
}

/** Moves a scene next to another one – both found by id in the script as it is now (#575). */
function moveSceneBy(id: string, targetId: string, after: boolean) {
  if (refused()) return;
  const blocks = editor.getBlocks();
  const caretId = blocks[state.caretIndex]?.id;
  const moved = moveSceneTo(blocks, id, targetId, after);
  if (!moved) return showNotice(SCENE_GONE, 0);
  if (moved === blocks) return;
  // The caret (and the sidebar's active scene) follows the same content to its new position.
  if (caretId) {
    const at = moved.findIndex((b) => b.id === caretId);
    if (at >= 0) state.caretIndex = at;
  }
  editor.replaceBlocks(moved);
  refresh();
  if (state.view === 'editor' && caretId) editor.focusBlockEnd(caretId);
}

async function removeSceneById(id: string) {
  if (refused()) return;
  const done = await removeScene(
    { project: () => state.project, blocks: () => editor.getBlocks(), marks: () => editor.getTextMarks(), readOnly: refused, replace: (b) => editor.replaceBlocks(b), say: (t) => showNotice(t, 0) },
    id,
  );
  if (!done) return;
  refresh();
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
  // A season's file has no script, schedule or budget (#361): its board instead.
  if (!seasonShows(state.project, v)) v = 'beats';
  if (state.project.season) state.split = false;
  // Before the script is hidden: „Jen piš dál“ ends with the caret's paragraph where it is (#794).
  if (layoutOf(v, state.split) !== 'editor') focusView.leave();
  const from = state.view;
  state.view = v;
  const layout = layoutOf(v, state.split);
  const split = layout === 'beats+script';
  document.body.dataset.view = v;
  $('.views').classList.toggle('split', split);
  for (const p of panesFor(layout)) $(`#${p.pane}`).hidden = !p.visible;
  // The scene panel belongs to the Editor, the Board and the Beat Board (D-081); the other
  // workspaces use the full height and keep their own lists.
  $('#sidebar').hidden = !sidebarOnScreen(layout);
  applyScenePanel(layout);
  applyWorkspaceTools(layout);
  $('#context-bar').scrollLeft = 0; // another workspace's tools start at the beginning
  updateWorkspaceStatus();
  bibleView.setVisible(v === 'bible');
  stripboard.setVisible(v === 'schedule');
  budgetView.setVisible(v === 'budget');
  shotView.setVisible(v === 'shots');
  researchView.setVisible(v === 'research');
  translationView.setVisible(v === 'translation');
  if (v !== 'editor' && !split && breakdown.isOpen) breakdown.open(false);
  if (v !== 'editor' && !split && scriptCheck.isOpen) scriptCheck.open(false);
  if (v !== 'editor' && !split && altsView.isOpen) altsView.open(false);
  if (v !== 'editor' && !split && stashView.isOpen) stashView.open(false);
  editor.hidePopup();
  // Čtená zkouška stops the moment the script leaves the screen, whichever workspace comes (#487).
  tableRead.repaint();
  if (v !== 'editor' && !split && scriptNotes.isOpen) scriptNotes.open(false);
  // The find bar's matches follow the script shown again (#340); hidden with it otherwise.
  findBar.refresh();
  if (v === 'board') refresh();
  // Coming to the Nástěnka / Natáčení: the scene of the editor's caret is shown there too (#193).
  const caretScene = state.scenes[sceneAt(state.caretIndex)]?.id;
  // Every time (also a project just opened): `follow` scrolls only to another scene than last time.
  if (v === 'board') board.follow(caretScene);
  if (v === 'schedule') stripboard.follow(caretScene);
  // Coming to the Beat Board: its playhead goes to the scene of the editor's caret (#162).
  if (v === 'beats' && from !== 'beats') beatBoard.followScene(state.scenes[sceneAt(state.caretIndex)]?.id);
  beatBoard.setVisible(v === 'beats');
  beatBoard.setSplit(state.split);
  cloud.setView(v);
  paper.soon();
}

/** The toolbar for the layout (issue #83, D-081): switcher state, tools shown / disabled, context bar. */
function applyWorkspaceTools(layout: Layout) {
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-workspace]'))) {
    b.setAttribute('aria-pressed', String(b.dataset.workspace === state.view));
  }
  applyTools(Array.from(document.querySelectorAll<HTMLElement>('[data-tool]')), layout);
  $('#context-bar').hidden = !barVisible('context', layout);
  // Focus on a tool that has just been hidden or disabled would fall to <body>: keep it in the switcher.
  const a = document.activeElement;
  if (a instanceof HTMLElement && a.closest('#toolbar, #statusbar') && (a.closest('[hidden]') || (a as HTMLButtonElement).disabled)) {
    document.querySelector<HTMLElement>(`[data-workspace="${state.view}"]`)?.focus({ preventScroll: true });
  }
}

/** A workspace chosen by the user (switcher, Alt+1–9, Ctrl+E): the Bible may ask first (D-088). */
const switchWorkspace = workspaceSwitcher({
  current: () => state.view,
  bible: bibleView,
  show: showView,
  restoreCaret: () => editor.restoreCaret(),
});

/**
 * "Ukázat v …" from any window (#193, navigate.ts): switches the workspace (the Bible may ask first,
 * D-088) and brings the scene, card or entry into view. A target that no longer exists is said so.
 */
async function revealIn(t: RevealTarget, place: View) {
  const gone =
    t.kind === 'scene' ? !state.scenes.some((s) => s.id === t.id)
    : t.kind === 'beat' ? !state.project.beatBoard.beats.some((b) => b.id === t.id)
    : t.kind === 'day' ? !state.project.schedule.days.some((d) => d.id === t.id)
    : t.kind === 'line' ? !state.project.beatBoard.lanes.some((l) => l.id === t.id)
    : !state.project.bible.entities.some((e) => e.id === t.id);
  if (gone) {
    const what: Record<RevealTarget['kind'], string> = { scene: 'Tato scéna už ve scénáři není.', beat: 'Tato kartička už na Beat Boardu není.', day: 'Tento natáčecí den už v plánu není.', entity: 'Tato položka už v Bibli není.', line: 'Tato linka už neexistuje.' };
    void notify(what[t.kind]);
    return;
  }
  if (!(await mayLeave(state.view, place, bibleView))) return;
  if (place === 'editor') {
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor');
    focusSceneEnd(t.id);
  } else if (place === 'board') {
    if (state.view !== 'board') showView('board');
    // A line: its name in the legend (the legend's id is the line's scene key).
    requestAnimationFrame(() => {
      const lane = t.kind === 'line' ? state.project.beatBoard.lanes.find((l) => l.id === t.id) : undefined;
      if (lane) board.revealLine(sceneKey(lane));
      else board.revealScene(t.id);
    });
  } else if (place === 'schedule') {
    if (state.view !== 'schedule') showView('schedule');
    requestAnimationFrame(() => (t.kind === 'day' ? stripboard.revealDays([t.id, ...(t.more ?? [])]) : stripboard.revealScene(t.id)));
  } else if (place === 'beats') {
    if (state.view !== 'beats') showView('beats');
    if (t.kind === 'scene') beatBoard.showScene(t.id);
    else if (t.kind === 'line') beatBoard.showLine(t.id);
    else beatBoard.revealBeat(t.id);
  } else if (place === 'bible') {
    void openBibleEntry(t.id);
  }
}

/** An entry of the Bible shown; unsaved edits of another one are asked about before the workspace changes (#655). */
async function openBibleEntry(id: string) {
  // (Deleted meanwhile: only the Bible is shown, nothing is left for it.)
  if (state.project.bible.entities.some((e) => e.id === id) && !(await bibleView.mayShow(id))) return;
  if (state.view !== 'bible') showView('bible');
  void bibleView.focus(id);
}
setRevealer((t, place) => void revealIn(t, place));
// A scene's menus also lead to its cards and Bible entries (#193).
// A card's: the Bible entries of its scenes (#193).
setRelated((t) => {
  const p = state.project;
  if (t.kind === 'scene') {
    const s = state.scenes.find((x) => x.id === t.id);
    return s ? sceneRelated(p.beatBoard, p.bible, s) : [];
  }
  if (t.kind === 'line') return lineRelated(p.beatBoard, state.scenes, t.id);
  if (t.kind === 'beat') {
    const b = p.beatBoard.beats.find((x) => x.id === t.id);
    return b ? beatRelated(p.beatBoard, p.bible, state.scenes, b) : [];
  }
  return [];
});

/** The scene panel as remembered for the workspace on this device (D-088). */
function applyScenePanel(layout: Layout) {
  const key = scenePanelSetting(layout);
  if (!key) return;
  document.body.classList.toggle('sidebar-hidden', scenePanelNarrow || getSetting(key) === 'closed');
  sidebar.shown();
}

/** The panel button and Ctrl+\: only where the workspace has the scene panel; remembered per workspace. */
function toggleScenePanel() {
  const key = scenePanelSetting(layoutOf(state.view, state.split));
  if (!key) return;
  const open = document.body.classList.toggle('sidebar-hidden') === false;
  scenePanelNarrow = false;
  setSetting(key, open ? 'open' : 'closed');
  sidebar.shown();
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

// Title page, intro pages, header and footer (#344, D-168): the dialog is titlepageview.ts; saving is one step of Zpět / Znovu.
/** The pages on the paper chosen in the dialog, of the script as last paged. */
let otherPaper: { of: Pagination | null; size: PageSize; pages: Pagination } | null = null;
const titleView = new TitlePageView($<HTMLDialogElement>('#dlg-title'), {
  project: () => state.project,
  locked: () => (isReadOnly() ? 'Projekt je jen pro čtení – titulní stranu ani záhlaví nejde měnit.' : null),
  // The script's language (#303) is a setting outside the step, stored only when changed (as before).
  save: (next, size, lang, closing) => {
    // (Not chosen here: another one a collaborator chose under the question stays.)
    const chosen = lang !== scriptLang(state.project);
    const done = <T extends boolean | 'changed'>(ok: T) => (ok === true && chosen && setProjectLang(lang), ok);
    const r = titleStep(next, size, closing);
    return typeof r === 'boolean' ? done(r) : r.then(done);
  },
  pages: (size) => {
    const p = state.project;
    if (state.pagination && size === p.pageSize) return state.pagination;
    // Another paper chosen in the dialog: paged once, not at every key.
    if (!otherPaper || otherPaper.of !== state.pagination || otherPaper.size !== size) otherPaper = { of: state.pagination, size, pages: pagesOf(p, p.blocks, pageGeometry(p), pageRules(p), size) };
    return otherPaper.pages;
  },
});

function openTitleDialog(tab?: TitleTab) {
  titleView.open(tab);
}

/** The title page / document changed: paged and drawn again, saved and sent. */
function titleChanged() {
  document.body.dataset.pageSize = state.project.pageSize;
  setDirty(true);
  refresh();
}

/**
 * Saving the dialog: applied now and recorded as one step of Zpět / Znovu (only its fields – D-140). Another
 * paper adding A-pages to locked pages (#345, D-169) is asked first: then the answer (a Promise), false = declined.
 */
function titleStep(next: MetaValues, size: PageSize, closing = false): boolean | Promise<boolean | 'changed'> {
  if (refused()) return false;
  const here = holds();
  refresh(); // typing not yet tracked goes into its own step first
  const s = metaStep(state.project, next, size);
  if (!s) return true;
  const q = lockedQuestion((t) => applyMetaStep(t, s, 'redo'));
  if (!q) return titleStepNow(s);
  if (closing) return titleStep(next, state.project.pageSize); // (no question when the project closes: the paper stays)
  return askLocked(q).then((ok) => ok && here() && (refresh(), titleStepNow(s) || 'changed'));
}

function titleStepNow(s: MetaStep): boolean {
  if (applyMetaStep(state.project, s, 'redo') !== 'applied') return false;
  const run = (dir: 'undo' | 'redo') => {
    if (applyMetaStep(state.project, s, dir) === 'skipped') showNotice(UNDO_SKIPPED_MSG, 0);
    else titleChanged();
  };
  editor.recordSide({ undo: () => run('undo'), redo: () => run('redo') });
  titleChanged();
  return true;
}

// Statistics (#181, D-124): the dialog and its numbers live in statsview.ts / scriptstats.ts.
const statsDialog = new StatsDialog($<HTMLDialogElement>('#dlg-stats'), {
  data: () => {
    refresh();
    const p = state.project;
    return { stats: scriptStats(p.blocks, state.scenes, p.pageSize, { pageCount: state.pagination!.pageCount, minutes: state.minutes }, pageGeometry(p), pageRules(p)), title: p.meta.title || projectName() };
  },
  save: async (name, text) => {
    try {
      await saveTextFile(name, text, { name: 'CSV (Excel)', extensions: ['csv'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${errText(e)}`);
    }
  },
  entity: (kind, name) => findByName(state.project.bible, kind, name)?.id ?? null,
});
function openStatsDialog() {
  statsDialog.open();
}

// ------------------------------------------------------------------ zoom

let zoom = 1;
function setZoom(z: number) {
  zoom = Math.min(2, Math.max(0.5, Math.round(z * 100) / 100));
  $('#paper-wrap').style.setProperty('--zoom', String(zoom));
  $('#zoom-label').textContent = `${Math.round(zoom * 100)} %`;
  paper.soon();
  try {
    localStorage.setItem(ZOOM_KEY, String(zoom));
  } catch {
    /* ignore */
  }
}
const stepZoom = (delta: number) => setZoom(Math.round((zoom + delta) * 10) / 10);

{
  const editorView = $('#editor-view');
  editorView.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(zoom * Math.exp(-e.deltaY * 0.004));
    },
    { passive: false },
  );

  let pinchDist = 0;
  let pinchZoom = 1;
  const touchDist = (t: TouchList) => Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);
  editorView.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        pinchDist = touchDist(e.touches);
        pinchZoom = zoom;
      } else {
        pinchDist = 0;
      }
    },
    { passive: true },
  );
  editorView.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length !== 2 || !pinchDist) return;
      e.preventDefault();
      setZoom(pinchZoom * (touchDist(e.touches) / pinchDist));
    },
    { passive: false },
  );
  const endPinch = (e: TouchEvent) => {
    if (e.touches.length < 2) pinchDist = 0;
  };
  editorView.addEventListener('touchend', endPinch, { passive: true });
  editorView.addEventListener('touchcancel', endPinch, { passive: true });
}

// ------------------------------------------------------------------ content zoom (D-089)

/**
 * Two fingers (or a touchpad pinch / Ctrl+wheel) zoom the content of the workspaces that have no zoom of
 * their own; the bars and panels keep their size. Remembered per workspace on the device.
 */
// A pinch / Ctrl+wheel nobody handled (the bars, Bible, Natáčení, Rozpočet, Export) must not zoom the
// whole page in a browser either (D-089: the page never zooms; Tauri has its zoom shortcuts off).
window.addEventListener(
  'wheel',
  (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.defaultPrevented) e.preventDefault();
  },
  { passive: false },
);
// Safari's own pinch on a trackpad / touch screen arrives as gesture events.
document.addEventListener('gesturestart', (e) => e.preventDefault());

/** The context bar scrolls on a narrow window: faded edges show where tools are hidden. */
{
  const bar = $('#context-bar');
  let raf = 0;
  const update = () => {
    raf = 0;
    const s = scrollEdges(bar.scrollLeft, bar.clientWidth, bar.scrollWidth);
    bar.classList.toggle('fade-start', s.start);
    bar.classList.toggle('fade-end', s.end);
  };
  const later = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  bar.addEventListener('scroll', later, { passive: true });
  // Its scroll bar is hidden: a mouse wheel over the bar scrolls it sideways, so no tool is out of reach
  // (#291). Never Ctrl + the wheel (zoom), nor a sideways wheel / touchpad (it scrolls on its own).
  bar.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || bar.scrollWidth <= bar.clientWidth) return;
      e.preventDefault();
      bar.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bar.clientWidth : 1);
    },
    { passive: false },
  );
  window.addEventListener('resize', later);
  new MutationObserver(later).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  later();
}

const CONTENT_ZOOM: { el: HTMLElement | null; key: SettingKey & `zoom${string}` }[] = [
  { el: document.querySelector<HTMLElement>('#board-view'), key: 'zoomBoard' },
  { el: document.querySelector<HTMLElement>('#beat-view .ab'), key: 'zoomActs' },
];
for (const { el, key } of CONTENT_ZOOM) {
  if (!el) continue;
  let current = getSetting(key);
  let store = 0;
  el.style.setProperty('zoom', String(current));
  attachPinch(el, {
    get: () => current,
    set: (z) => {
      current = z;
      el.style.setProperty('zoom', String(z));
      clearTimeout(store);
      store = window.setTimeout(() => setSetting(key, current), 300);
    },
    skip: (t) => !!t.closest('input, textarea, select'),
  });
}

// ------------------------------------------------------------------ wiring

/** Buttons that must not steal focus (and the caret) from the editor. */
function keepFocus(el: HTMLElement) {
  el.addEventListener('pointerdown', (e) => e.preventDefault());
  el.addEventListener('mousedown', (e) => e.preventDefault());
}

fitBar($('#global-bar'));

elButtons = elementBar(
  $('#el-buttons'),
  $('#context-bar'),
  (t) => {
    if (!scriptOnScreen(layoutOf(state.view, state.split))) showView('editor'); // never ends the split
    editor.setTypeAtCaret(t);
  },
  keepFocus,
);
dualUi = dualView($('#el-buttons'), editor, { keepFocus, readOnly: isReadOnly });

const actions: Record<string, () => void> = {
  focusMode: () => focusView.toggle(),
  fileMenu: () => {
    const b = $('#btn-file');
    const r = b.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, fileMenu(), { opener: b });
  },
  exportFountain: () => cmdExportFountain(),
  exportFdx: () => cmdExportFdx(),
  exportScript: () => cmdExport(),
  print: cmdPrint,
  sides: cmdSides,
  outlinePdf: () => cmdOutline('pdf'),
  outlineText: () => cmdOutline('txt'),
  treatmentPdf: () => cmdTreatment('pdf'),
  treatmentText: () => cmdTreatment('txt'),
  title: openTitleDialog,
  stats: openStatsDialog,
  viewEditor: () => switchWorkspace('editor'),
  viewBoard: () => switchWorkspace('board'),
  viewBeats: () => switchWorkspace('beats'),
  viewBible: () => switchWorkspace('bible'),
  viewSchedule: () => switchWorkspace('schedule'),
  viewBudget: () => switchWorkspace('budget'),
  viewShots: () => switchWorkspace('shots'),
  viewResearch: () => switchWorkspace('research'),
  viewTranslation: () => switchWorkspace('translation'),
  cite: () => citeMarks.insert(),
  alts: () => altsView.toggle(),
  stash: () => stashView.toggle(),
  branches: () => void branchView.open(),
  viewExport: () => switchWorkspace('export'),
  breakdown: () => breakdown.toggle(),
  check: () => scriptCheck.toggle(),
  spell: () => void checkFromAnywhere(() => spell.toggle()),
  colorsMenu: () => {
    const b = $('#btn-colors');
    const r = b.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, colorsMenu(), { opener: b });
  },
  notes: () => scriptNotes.toggle(),
  insertImage: () => void scriptImageUi.pick(),
  hub: () => hub.show(),
  revisions: () => revisionsView.open(),
  lockScenes: () => void toggleSceneLock(),
  sidebar: () => toggleScenePanel(),
  palette: () => openPalette(),
  zoomIn: () => stepZoom(0.1),
  zoomOut: () => stepZoom(-0.1),
  // ↶ / ↷ in the toolbar: the Beat Board has its own history (unless the script is shown next to it);
  // the Nástěnka uses the editor's (deleting / moving scenes); elsewhere nothing to undo (D-081).
  undo: () => {
    const owner = historyOwner(layoutOf(state.view, state.split));
    if (owner === 'beatBoard') beatBoard.undo();
    else if (owner === 'schedule') stripboard.undo();
    else if (owner === 'shots') shotView.undo();
    else if (owner === 'research') researchView.undo();
    else if (owner === 'translation') translationView.undo();
    else if (owner === 'editor') editor.undo();
  },
  redo: () => {
    const owner = historyOwner(layoutOf(state.view, state.split));
    if (owner === 'beatBoard') beatBoard.redo();
    else if (owner === 'schedule') stripboard.redo();
    else if (owner === 'shots') shotView.redo();
    else if (owner === 'research') researchView.redo();
    else if (owner === 'translation') translationView.redo();
    else if (owner === 'editor') editor.redo();
  },
};

for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-action]'))) {
  if (b.dataset.keepFocus !== undefined) keepFocus(b);
  b.addEventListener('click', () => actions[b.dataset.action!]?.());
}

// ------------------------------------------------------------------ commands and the palette (#302)
// The registry (commands.ts, D-151): commands that are no menu item; Soubor ▾ and the workspaces' own bars come in
// as sources (their items, hints and disabled states as they are). Another module adds its command with
// one registerCommand({ … }) call.
const SCRIPT_ONLY = { script: true } as const;
const SCRIPT_EDIT = { script: true, write: true } as const;
registerCommands([
  { id: 'help', label: 'Nápověda a klávesové zkratky', group: 'Nápověda', keywords: 'help zkratky klávesy', run: () => openPalette('help') },
  ...WORKSPACES.map((w): Command => ({ id: w.action, label: `Otevřít pracoviště ${w.label}`, group: 'Pracoviště', keys: `Alt+${altDigit(w)}`, run: () => switchWorkspace(w.id) })),
  { id: 'cycleView', label: 'Přepnout Editor / Nástěnka / Beat Board', group: 'Pracoviště', keys: 'Ctrl+E', run: () => switchWorkspace(state.view === 'editor' ? 'board' : state.view === 'board' ? 'beats' : 'editor') },
  { id: 'sidebar', label: 'Panel scén', group: 'Zobrazení', keys: 'Ctrl+\\', when: { views: ['editor', 'board', 'beats'] }, run: () => toggleScenePanel() },
  { id: 'undo', label: 'Zpět', group: 'Úpravy', keys: 'Ctrl+Z', keywords: 'undo vrátit', enabled: () => historyOwner(layoutOf(state.view, state.split)) !== null && !isReadOnly(), run: () => actions.undo() },
  { id: 'redo', label: 'Znovu', group: 'Úpravy', keys: 'Ctrl+Shift+Z', keywords: 'redo zopakovat', enabled: () => historyOwner(layoutOf(state.view, state.split)) !== null && !isReadOnly(), run: () => actions.redo() },
  ...ELEMENT_ORDER.map((t, i): Command => ({ id: `element:${t}`, label: `Typ prvku: ${ELEMENT_LABELS[t]}`, group: 'Scénář', keys: `Ctrl+${(i + 1) % 10}`, ...(t === 'note' ? { keywords: 'poznámka inline [[ ]]' } : {}), when: SCRIPT_EDIT, run: () => editor.setTypeAtCaret(t) })),
  { id: 'zoomIn', label: 'Přiblížit stránku', group: 'Zobrazení', keys: 'Ctrl+=', when: SCRIPT_ONLY, run: () => stepZoom(0.1) },
  { id: 'zoomOut', label: 'Oddálit stránku', group: 'Zobrazení', keys: 'Ctrl+−', when: SCRIPT_ONLY, run: () => stepZoom(-0.1) },
  { id: 'notes', label: 'ScriptNotes – panel poznámek', group: 'Scénář', when: SCRIPT_ONLY, run: () => scriptNotes.toggle() },
  { id: 'noteFromSelection', label: 'Přidat ScriptNote k označenému textu', group: 'Scénář', keys: 'Ctrl+Shift+M', keywords: 'poznámka komentář', when: SCRIPT_EDIT, run: () => scriptNotes.addFromSelection() },
  // Image paragraphs (#359, D-177): no shortcut of their own (Ctrl+Shift+I / P belong to the browser).
  { id: 'insertImage', label: 'Vložit obrázek…', group: 'Scénář', keywords: 'obrázek fotka image picture vložit', when: SCRIPT_EDIT, run: () => void scriptImageUi.pick() },
  ...IMAGE_SIZES.map((s): Command => ({ id: `image.size${s}`, label: `Obrázek: ${sizeLabel(s)}`, group: 'Scénář', keywords: 'obrázek velikost šířka', when: SCRIPT_EDIT, enabled: () => !!editor.imageAtCaret()?.img, run: () => scriptImageUi.setSize(s) })),
  { id: 'image.replace', label: 'Obrázek: vyměnit…', group: 'Scénář', keywords: 'obrázek nahradit', when: SCRIPT_EDIT, enabled: () => !!editor.imageAtCaret(), run: () => void scriptImageUi.replace() },
  { id: 'image.remove', label: 'Obrázek: odstranit', group: 'Scénář', keywords: 'obrázek smazat', when: SCRIPT_EDIT, enabled: () => !!editor.imageAtCaret(), run: () => scriptImageUi.remove() },
  { id: 'breakdown', label: 'Rozpis scény', group: 'Scénář', keywords: 'breakdown postavy lokace rekvizity', when: SCRIPT_ONLY, run: () => breakdown.toggle() },
  { id: 'breakdownMode', label: 'Režim rozpisu – označování textu kategoriemi', group: 'Scénář', keywords: 'breakdown tagování značky kategorie rekvizity kostýmy', when: SCRIPT_EDIT, run: () => bdMode.toggle() },
  { id: 'breakdownSuggest', label: 'Navrhnout značky rozpisu v celém scénáři', group: 'Scénář', keywords: 'breakdown automatické tagování návrhy', when: SCRIPT_EDIT, run: () => breakdown.suggestAll() },
  { id: 'breakdownPdf', label: 'List rozpisu scén (PDF)', group: 'Soubor', keywords: 'breakdown sheet tisk export', run: () => void exportBreakdownSheet('pdf', null) },
  { id: 'breakdownCsv', label: 'List rozpisu scén (CSV)', group: 'Soubor', keywords: 'breakdown sheet excel export', run: () => void exportBreakdownSheet('csv', null) },
  { id: 'revisions', label: 'Revizní režim…', group: 'Scénář', keywords: 'revize barvy', when: SCRIPT_ONLY, run: () => actions.revisions() },
  { id: 'markRevised', label: 'Označit jako revidované', group: 'Scénář', keys: MARK_REVISED_KEY, keywords: 'revize hvězdička barva', when: SCRIPT_EDIT, run: () => markRevised(true) },
  { id: 'unmarkRevised', label: 'Zrušit označení revize', group: 'Scénář', keywords: 'revize hvězdička odebrat', when: SCRIPT_EDIT, run: () => markRevised(false) },
  { id: 'lockPages', label: 'Zamknout strany', group: 'Scénář', keywords: 'revize stránky čísla 12A produkce', when: SCRIPT_ONLY, enabled: () => !state.project.pageLock && !isReadOnly(), run: () => lockPagesNow() },
  { id: 'unlockPages', label: 'Odemknout strany…', group: 'Scénář', keywords: 'revize stránky čísla produkce', when: SCRIPT_ONLY, enabled: () => !!state.project.pageLock && !isReadOnly(), run: () => void unlockPagesNow() },
  { id: 'lockScenes', label: 'Zamknout / odemknout čísla scén', group: 'Scénář', keywords: 'script lock', when: SCRIPT_EDIT, run: () => void toggleSceneLock() },
  { id: 'introPages', label: 'Úvodní strany…', group: 'Soubor', keywords: 'titulní strana motto intro pages', run: () => openTitleDialog('intro') },
  { id: 'headerFooter', label: 'Záhlaví a zápatí…', group: 'Soubor', keywords: 'hlavička patička číslo strany header footer', run: () => openTitleDialog('hf') },
  { id: 'stats', label: 'Statistiky scénáře', group: 'Scénář', keywords: 'počet slov stran', when: SCRIPT_ONLY, run: () => openStatsDialog() },
  { id: 'saveAsLocal', label: 'Uložit na lokální disk…', group: 'Soubor', keys: 'Ctrl+Shift+S', keywords: 'uložit jako', run: () => void cmdSaveAs('local') },
  { id: 'printHere', label: 'Tisk / PDF toho, co je na obrazovce', group: 'Soubor', keys: 'Ctrl+P', keywords: 'print export', enabled: () => printHere() !== null, run: () => cmdPrintHere() },
]);
// Translation mode (#360, D-181): the Překlad workspace's commands (its bar's buttons come in as a source too).
registerCommands([
  { id: 'translation.done', label: 'Překlad: odpovídá změněnému originálu (Hotovo)', group: 'Překlad', keys: TR_KEYS.done, keywords: 'translation hotovo změněný originál', when: { views: ['translation'], write: true }, run: () => translationView.run('done') },
  { id: 'translation.editor', label: 'Překlad: ukázat odstavec v Editoru', group: 'Překlad', keys: TR_KEYS.editor, keywords: 'translation originál editor', when: { views: ['translation'] }, run: () => translationView.run('editor') },
  { id: 'translation.mtSetup', label: 'Strojový překlad – služba a klíč…', group: 'Překlad', keywords: 'translation strojový překlad deepl google klíč api', run: () => void translationView.mtSetup() },
  { id: 'translation.export', label: 'Exportovat přeložený scénář…', group: 'Překlad', keywords: 'translation export tisk pdf fountain final draft překlad', run: () => translationView.run('export') },
  { id: 'translation.delete', label: 'Smazat překlad jazyka…', group: 'Překlad', keywords: 'translation smazat jazyk', when: { views: ['translation'], write: true }, run: () => void translationView.deleteLanguage() },
]);
// Spelling (#303, D-156): the same names as in Soubor ▾ › Pravopis (shown once), with words to find them by.
registerCommands([
  { id: 'spell.next', label: 'Projít pravopis…', group: 'Pravopis', keys: SPELL_KEYS.next, keywords: 'kontrola pravopisu překlepy chyby spellcheck spelling', run: () => void checkFromAnywhere(() => spell.start(1)) },
  { id: 'spell.prev', label: 'Předchozí chyba v pravopisu', group: 'Pravopis', keys: SPELL_KEYS.prev, keywords: 'kontrola pravopisu překlepy spellcheck', run: () => void checkFromAnywhere(() => spell.start(-1)) },
]);
registerCommandSource(() => menuCommands(fileMenu(), 'Soubor'));
// The account (D-183): sign in, verify the e-mail, Google Disk, password, sign out.
registerCommandSource(() => menuCommands([...cloud.accountMenuItems(), ...cloud.signOutItems()], 'Účet'));
// Smart typing's toggles (#299) under stable ids – their menu items (Soubor › Psaní scénáře) then show once.
registerSmartTypingCommands((msg) => showNotice(msg, 0));
registerCommandSource(() => {
  const w = WORKSPACES.find((x) => x.id === state.view);
  return w ? barCommands($('#context-bar').querySelector(`.ctx-slot:not([hidden])`), `${w.label} – lišta`, `bar:${w.id}`) : [];
});
// The Beat Board's tools that went into „Další ▾“ (#291) are not laid out in the bar – offered from its menu,
// in the same group; and the selected card's menu (#294, D-157).
registerCommandSource(() => (state.view === 'beats' ? menuCommands(beatBoard.overflowItems(), 'Beat Board – lišta', 'bar:beats') : []));
// Rešerše's tools in its „Další ▾“ (#520) likewise.
registerCommandSource(() => (state.view === 'research' ? menuCommands(researchView.overflowItems(), 'Rešerše – lišta', 'bar:research') : []));
registerCommand({ id: 'season.openLink', label: 'Otevřít propojenou kartičku (série ⇄ epizoda)', group: 'Beat Board', keys: 'Alt+Enter', keywords: 'série epizoda propojení TV', when: { views: ['beats'] }, enabled: () => !!seasonView.hooks.linkOf(beatBoard.selectedBeatId() ?? ''), run: () => void seasonView.openLink(beatBoard.selectedBeatId() ?? '') });
registerCommand({ id: 'beats.cardMenu', label: 'Menu kartičky', group: 'Beat Board', keys: 'Ctrl+Enter', keywords: 'kontextová nabídka Shift+F10 beat', when: { views: ['beats'] }, enabled: () => beatBoard.canCardMenu(), run: () => beatBoard.cardMenu() });
// Shortcuts in the tooltips of the bars' buttons (#302): a registered command's keys where the tooltip lacks
// them; a button without a tooltip whose name gives its key („Zpět (Ctrl+Z)“) shows that name.
for (const b of Array.from(document.querySelectorAll<HTMLElement>('[data-action]'))) {
  const base = b.title || b.getAttribute('aria-label') || '';
  const keys = registeredCommand(b.dataset.action!)?.keys ?? keysFromText(base);
  if (keys && base) b.title = withKeys(base, keys);
}

const macKeys = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
let palette: CommandPalette | null = null;
let paletteLoading: Promise<CommandPalette> | null = null;
/**
 * Where the focus goes back when the palette closes: the caret in the script, else the focused element with its
 * caret / selection (#535 – an Odkladiště item or a note's text got its caret at the start by focus() alone).
 */
let paletteReturn: { range: Range | null; el: FocusReturn | null } = { range: null, el: null };
function loadPalette(): Promise<CommandPalette> {
  paletteLoading ??= import('./palette')
    .then(
      ({ CommandPalette }) =>
        (palette = new CommandPalette({
        mac: macKeys,
        context: () => ({ view: state.view, scriptOnScreen: scriptOnScreen(layoutOf(state.view, state.split)), readOnly: isReadOnly() }),
        recent: () => getSetting('recentCommands'),
        setRecent: (ids) => void setSetting('recentCommands', ids),
        opened: () => {
          const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const sel = window.getSelection();
          const inScript = !!el?.closest('#script') && !!sel?.rangeCount;
          paletteReturn = { range: inScript ? editor.keepRange() : null, el: captureFocus() };
        },
        closed: () => {
          const { range, el } = paletteReturn;
          paletteReturn = { range: null, el: null };
          if (range && scriptOnScreen(layoutOf(state.view, state.split))) {
            releaseFocus();
            editor.restoreSelection(range);
          } else restoreFocus(el);
        },
        failed: (c, err) => void notify(`Příkaz „${c.label}“ se nepodařilo provést.\n${errMsg(err)}`),
      })),
    )
    .catch((err: unknown) => {
      paletteLoading = null; // a failed load (or set-up) may be tried again
      throw err;
    });
  return paletteLoading;
}
/** Ctrl/⌘+K, the bar's button, „Nápověda“: opens (or, open, closes) the palette; never under the hub, a dialog or a menu. */
function openPalette(mode: 'commands' | 'help' = 'commands') {
  if (palette?.isOpen) return palette.close();
  const c = keyContext(document, null);
  if (c.hubOpen || c.modalOpen) return;
  void loadPalette().then(
    (p) => p.open(mode),
    (err) => void notify(`Paletu příkazů se nepodařilo načíst.\n${errMsg(err)}`),
  );
}

// „Zrušit“ is not a submit button: Enter in a field submits with the primary action (#85), never cancels.
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-dialog-cancel]'))) {
  b.addEventListener('click', () => b.closest('dialog')?.close('cancel'));
}

for (const dlg of Array.from(document.querySelectorAll<HTMLDialogElement>('dialog'))) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close(); // tap on backdrop
  });
}

window.addEventListener('keydown', (e) => {
  // Esc in ScriptNotes or the Rozpis scény closes the panel (D-088; the Konflikty panel closes itself).
  if (e.key === 'Escape' && !e.defaultPrevented && e.target instanceof Element && !keyContext(document, null).modalOpen) {
    const panel = escPanel(e.target as Element & { type?: string; value?: string });
    if (panel) {
      e.preventDefault();
      if (panel === 'notes-panel') scriptNotes.open(false);
      else breakdown.open(false);
      if (scriptOnScreen(layoutOf(state.view, state.split))) editor.restoreCaret();
      return;
    }
  }
  if (focusView.esc(e)) return; // Esc ends the focus mode (#343) – after the panels, dialogs and menus
  // Alt+1–9 – workspaces (issue #83, D-081, D-087); never in fields, under the hub, a dialog or a menu.
  if (e.altKey && !e.defaultPrevented) {
    const ws = workspaceForKey(e, keyContext(document, e.target instanceof Element ? e.target : null));
    if (ws) {
      e.preventDefault();
      void switchWorkspace(ws);
      return;
    }
  }
  // Ctrl/⌘ + = / − zoom the paper only where it is on screen (D-088); elsewhere the key stays free.
  const zoomStep = zoomKeyStep(e, layoutOf(state.view, state.split));
  if (zoomStep !== null) {
    e.preventDefault();
    stepZoom(zoomStep);
    return;
  }
  // F8 / Shift+F8 – the next / previous finding of the Kontrola scénáře (#241); not under the hub, a dialog or a menu.
  if (e.key === 'F8' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.defaultPrevented) {
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen) {
      e.preventDefault();
      const dir = e.shiftKey ? -1 : 1;
      void checkFromAnywhere(() => scriptCheck.step(dir));
    }
    return;
  }
  // F7 / Shift+F7 – the next / previous misspelling, the panel „Pravopis“ (#303); not under the hub, a dialog or a menu.
  if (e.key === 'F7' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.defaultPrevented) {
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen) {
      e.preventDefault();
      const dir = e.shiftKey ? -1 : 1;
      void checkFromAnywhere(() => spell.start(dir));
    }
    return;
  }
  // A question with choices is open (chooseAction): no command starts under it, nor the browser's own (#655).
  if (document.querySelector('.choose-dialog[open]')) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['s', 'o', 'n', 'p', 'e', 'k'].includes(shortcutLetter(e) ?? '')) e.preventDefault();
    return;
  }
  if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target as HTMLElement).closest('input, textarea')) {
    e.preventDefault();
    // A colleague's project: never one hidden under the Projects page, nor over a dialog (#660).
    const c = keyContext(document, null);
    if (cloud.isGuest && (c.hubOpen || c.modalOpen)) return;
    void cmdRename();
    return;
  }
  // Ctrl+Z / Y no view took (the Nástěnka, the page focused): the toolbar's ↶ / ↷ (#195).
  const step = e.defaultPrevented || (e.target as HTMLElement).isContentEditable ? null : undoKey(e, keyContext(document, e.target instanceof Element ? e.target : null), layoutOf(state.view, state.split));
  if (step) {
    e.preventDefault();
    // The script's steps wait for each other while the key is held (#741), on the Nástěnka with its cards drawn.
    const moves = editor.historyMoves;
    if (historyOwner(layoutOf(state.view, state.split)) === 'editor') editor.stepByKey(step, e);
    else actions[step]();
    if (e.repeat && editor.historyMoves !== moves) refresh();
    return;
  }
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
  if (!mod) return;
  const map: Record<string, () => void> = {
    KeyS: () => void (e.shiftKey ? cmdSaveAs('local') : cmdSave()),
    KeyO: () => void cmdOpen(),
    KeyN: () => cmdNew(),
    KeyP: () => {
      // Not under a dialog, a menu or the hub (a second showModal() would throw).
      const c = keyContext(document, null);
      if (!c.hubOpen && !c.modalOpen) cmdPrintHere();
    },
    KeyE: () => void switchWorkspace(state.view === 'editor' ? 'board' : state.view === 'board' ? 'beats' : 'editor'),
    Backslash: () => toggleScenePanel(),
    Comma: () => openSettings(),
    // Ctrl/⌘+K – the command palette (#302); Ctrl/⌘+Shift+K is the citation (above).
    KeyK: () => openPalette(),
  };
  if (e.shiftKey && e.code === 'Space') {
    // Ctrl/⌘+Shift+Space – „Čtená zkouška“ (#336, D-163): play from the caret / pause / resume; where the
    // script is on screen, not under a dialog, a menu or the hub. A held key toggles once.
    e.preventDefault();
    if (e.repeat) return;
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen && scriptOnScreen(layoutOf(state.view, state.split))) tableRead.toggle();
    return;
  }
  // Letters by the letter the layout types (D-134), the rest (\ ,) by the physical key.
  const letter = shortcutLetter(e);
  if (e.shiftKey && letter === 'h') {
    // Ctrl/⌘+Shift+H – „Zvýraznit postavy“ (#278, D-147), where the script is on screen; not under another
    // dialog, a menu or the hub (in the colours' own dialogs it is shown right away).
    e.preventDefault();
    const c = keyContext(document, null);
    const own = colorsView.rulesDlg.open || colorsView.charsDlg.open;
    if (!c.hubOpen && (!c.modalOpen || own) && scriptOnScreen(layoutOf(state.view, state.split))) toggleCharHighlight();
    return;
  }
  if (e.shiftKey && letter === 'f') {
    // Ctrl/⌘+Shift+F – Režim soustředění (#343, D-167); not under a dialog, a menu or the hub.
    e.preventDefault();
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen) focusView.toggle();
    return;
  }
  if (e.shiftKey && letter === 'g') {
    // Ctrl/⌘+Shift+G – „Psací sprint“ (#300): start, pause, stop and the history; not under another dialog,
    // a menu or the hub.
    e.preventDefault();
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen) sprintView.open();
    return;
  }
  if (e.shiftKey && letter === 'k') {
    // Ctrl/⌘+Shift+K – a citation for the selected script text (#284, D-149); not under a dialog, menu or the hub.
    e.preventDefault();
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen && scriptOnScreen(layoutOf(state.view, state.split))) citeMarks.insert();
    return;
  }
  if (e.shiftKey && (letter === 'l' || e.code === 'Period' || e.code === 'Comma')) {
    // Ctrl/⌘+Shift+L / . / , – save the paragraph as an alternate, the next / previous one into the script
    // (#346, D-172); where the script is on screen, not under a dialog, a menu or the hub, nor in a text field.
    e.preventDefault();
    const c = keyContext(document, null);
    if (c.hubOpen || c.modalOpen || !scriptOnScreen(layoutOf(state.view, state.split))) return;
    if ((e.target as HTMLElement).closest?.('input, textarea, select')) return;
    if (letter === 'l') altsView.save();
    else altsView.cycle(e.code === 'Period' ? 1 : -1);
    return;
  }
  if (e.shiftKey && letter === 'e' && !e.repeat) {
    // Ctrl/⌘+Shift+E – the selection into the stash (#355, D-173); where the script is on screen, not under a
    // dialog, a menu or the hub, nor in a text field or an item's document.
    e.preventDefault();
    const c = keyContext(document, null);
    if (c.hubOpen || c.modalOpen || !scriptOnScreen(layoutOf(state.view, state.split))) return;
    if ((e.target as HTMLElement).closest?.('input, textarea, select, .stash-doc')) return;
    stashView.take();
    return;
  }
  if (e.shiftKey && letter === 'n' && desktopWindows) {
    // Ctrl/⌘+Shift+N – Nové okno (D-161), desktop only (in the browser the key is Nový projekt as before –
    // where the browser lets it through). Once per press: a held key opens no row of windows.
    e.preventDefault();
    if (!e.repeat) void cmdNewWindow();
    return;
  }
  if (e.shiftKey && letter === 'o') {
    // Ctrl/⌘+Shift+O – Importovat scénář… (#301); not under a dialog or a menu, not repeated by a held key (#521).
    e.preventDefault();
    if (!e.repeat && !keyContext(document, null).modalOpen) void scriptImport.pick();
    return;
  }
  if (e.shiftKey && letter === 'u') {
    // Ctrl/⌘+Shift+U – „Označit jako revidované“ (#345); not under a dialog, a menu or the hub.
    e.preventDefault();
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen && scriptOnScreen(layoutOf(state.view, state.split))) markRevised(true);
    return;
  }
  if (e.shiftKey && letter === 'd') {
    // Ctrl/⌘+Shift+D – „Dvojitý dialog“ (#350, D-170) where the script is on screen; not under a dialog or a menu.
    e.preventDefault();
    const c = keyContext(document, null);
    if (!c.hubOpen && !c.modalOpen && scriptOnScreen(layoutOf(state.view, state.split))) dualUi?.run();
    return;
  }
  if (e.shiftKey && letter === 'm') {
    // Ctrl/⌘+Shift+M – flag the selected text with a ScriptNote.
    e.preventDefault();
    if (scriptOnScreen(layoutOf(state.view, state.split))) scriptNotes.addFromSelection();
    return;
  }
  // A letter key that types no letter (a symbol, AltGr) is nothing; punctuation (\ ,) by its place.
  const fn = letter ? map[`Key${letter.toUpperCase()}`] : e.code.startsWith('Key') ? undefined : map[e.code];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

// Right-click on selected script text -> ScriptNote. Without a selection: on a misspelled word its
// suggestions (#303), on a breakdown mark its removal (#541), on a scene heading the scene's menu, as in the other windows (#193); elsewhere – and
// with Shift + right-click anywhere, also over a selection – the native menu stays (D-129). Shift + the right button
// leaves the caret and the selection as they are (#694).
keepSelectionOnShiftMenu($('#script'), () => void (editor.restoreCaret() || $('#script').focus({ preventScroll: true })));
$('#script').addEventListener('contextmenu', (e) => {
  if (e.shiftKey) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) {
    // On an image paragraph's picture (above its caption): the picture's menu, never the caption's spelling.
    const onPic = ((el) => {
      if (!el || !el.textContent) return el;
      const r = document.createRange();
      r.selectNodeContents(el);
      return e.clientY < r.getBoundingClientRect().top ? el : null;
    })((e.target as HTMLElement).closest<HTMLElement>('.el[data-type="image"]'));
    const at = onPic ? null : spell.placeAt(e.clientX, e.clientY);
    if (at && spell.missAt(at)) {
      e.preventDefault();
      const caret = editor.keepRange();
      const { clientX: x, clientY: y } = e;
      void spell.menuFor(at).then((items) => {
        if (items)
          showContextMenu(x, y, items, {
            label: 'Pravopis',
            restore: (reason) => reason !== 'item' && (caret ? editor.restoreSelection(caret) : editor.restoreCaret()),
          });
      });
      return;
    }
    // A breakdown mark drawn in the script (#541): removing it – as with the word selected.
    const bdId = at ? [...editor.blockOrder()].find(([, i]) => i === at.index)?.[0] : undefined;
    const bdItems = bdId && at ? bdMode.menuItemsAt(bdId, at.offset) : [];
    if (bdItems.length) {
      e.preventDefault();
      const caret = editor.keepRange();
      showContextMenu(e.clientX, e.clientY, bdItems, {
        label: 'Rozpis',
        restore: (reason) => reason !== 'item' && (caret ? editor.restoreSelection(caret) : editor.restoreCaret()),
      });
      return;
    }
    // An image paragraph (#359, D-177): its width, replace, remove – for the one clicked.
    const pic = (e.target as HTMLElement).closest<HTMLElement>('.el[data-type="image"]');
    if (pic?.dataset.id) {
      e.preventDefault();
      editor.focusBlock(pic.dataset.id, false);
      showContextMenu(e.clientX, e.clientY, scriptImageUi.menuItems(), { label: 'Obrázek', restore: (reason) => reason !== 'item' && editor.restoreCaret() });
      return;
    }
    // A footnote's mark (#359, D-177): its text, or the footnote removed.
    const fn = editor.footnoteAt(e.target as Node);
    if (fn) {
      e.preventDefault();
      const { id, text } = fn;
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Upravit poznámku pod čarou…', action: () => footnotes.open(id, text, false) },
        { label: 'Smazat poznámku pod čarou', disabled: isReadOnly(), action: () => void editor.removeFootnote(id) },
      ], { label: 'Poznámka pod čarou', restore: (reason) => reason !== 'item' && editor.restoreCaret() });
      return;
    }
    const head = (e.target as HTMLElement).closest<HTMLElement>('.el[data-type="scene"]');
    const s = state.scenes.find((x) => x.id === head?.dataset.id);
    if (!s) return;
    e.preventDefault();
    // Esc / Tab put the caret back into the script (D-099); a chosen item shows another window.
    const caret = editor.keepRange();
    showContextMenu(e.clientX, e.clientY, [...revealMenu({ kind: 'scene', id: s.id }, ['editor', state.view]), ...stashSceneMenu(s.id)], {
      label: `Scéna ${s.label}`,
      restore: (reason) => reason !== 'item' && (caret ? editor.restoreSelection(caret) : editor.restoreCaret()),
    });
    return;
  }
  const anchor = editor.selectionAnchor();
  if (!anchor) return;
  e.preventDefault();
  // Esc / a chosen item put the caret and the selection back (D-099) – before the item runs, so
  // „Kopírovat“ copies it and the note dialog returns the focus there. Not after an item on a touch
  // screen: a focused script would pop up the keyboard (the note dialog takes the focus itself).
  const range = editor.keepRange() ?? sel.getRangeAt(0).cloneRange();
  const dual = dualUi?.menuItem();
  // Opened by a finger / pen (long press) – the event's own pointer; older WebViews: the device.
  const pt = (e as Partial<PointerEvent>).pointerType;
  const touch = pt ? pt !== 'mouse' : (window.matchMedia?.('(pointer: coarse)').matches ?? false);
  showContextMenu(
    e.clientX,
    e.clientY,
    [
      { label: 'Přidat ScriptNote…', action: () => scriptNotes.addFromSelection(anchor) },
      { label: 'Vložit citaci…', hint: CITE_KEY, disabled: isReadOnly(), action: () => citeMarks.insert() },
      { label: 'Vložit poznámku pod čarou', disabled: isReadOnly(), action: () => (editor.restoreSelection(range), footnotes.insert()) },
      { label: 'Označit jako revidované', hint: MARK_REVISED_KEY, disabled: isReadOnly(), action: () => markRevised(true) },
      { label: 'Zrušit označení revize', disabled: isReadOnly(), action: () => markRevised(false) },
      { label: 'Uložit odstavec jako alternativu', hint: ALT_KEYS.save, disabled: isReadOnly(), action: () => altsView.save() },
      ...bdMode.menuItems(anchor),
      { label: 'Přesunout do odkladiště', hint: STASH_KEYS.take, disabled: isReadOnly(), action: () => (editor.restoreSelection(range), stashView.take()) },
      ...(dual ? [dual] : []),
      { label: 'Kopírovat', action: () => document.execCommand('copy') },
    ],
    { restore: (reason) => (reason === 'escape' || !touch) && editor.restoreSelection(range) },
  );
});

$('#editor-view').addEventListener('scroll', () => editor.hidePopup(), { passive: true });
// The script left (or entered again): an empty element the caret was in is reported now, or not (#245).
$('#script').addEventListener('focusout', () => scriptCheck.refresh());
$('#script').addEventListener('focusin', () => scriptCheck.refresh());
let layoutTimer = 0;
window.addEventListener('resize', () => {
  editor.hidePopup();
  clearTimeout(layoutTimer);
  layoutTimer = window.setTimeout(() => paper.soon(), 120);
});
const syncViewportHeight = () => {
  const vv = window.visualViewport;
  if (!vv) return;
  writeStyle($('#app'), '--app-h', `${vv.height}px`);
  if (window.scrollY) window.scrollTo(0, 0);
};
if (window.visualViewport) {
  syncViewportHeight();
  window.visualViewport.addEventListener('resize', syncViewportHeight);
  window.visualViewport.addEventListener('scroll', syncViewportHeight);
}
// The last words typed before the tab is hidden or closed (#720, D-256). The desktop's own closing is below.
if (!isTauri() || mobileApp) {
  installLastWords(window, document, {
    script: $('#script'),
    settle: () => {
      if (state.localEdit) refresh();
      cloud.sendNow();
    },
    finishForms: (stay) => {
      if (stay) return footnotes.keep();
      footnotes.close(true);
      titleView.finish();
      bibleView.finish();
    },
    atRisk: () => store.pending || state.dirty,
    // A colleague's project is also safe in the device's queue of edits.
    backup: () => writer.writeNow() || cloud.guestStored,
    save: () => store.saveNow(),
    // Also a project on Drive whose last save failed ("⚠ Neuloženo"). A colleague's project is in the device's queue.
    unsaved: () => (state.dirty && !cloud.guestStored) || bibleView.isDirty() || titleView.isDirty() || !!(store.pending && store.error) || cloud.signingOut || unsentTexts().length > 0 || store.placing,
    // An entry of the Bible finished on leaving: its fields write into a new draft.
    back: () => bibleView.discard(),
  });
}

// The desktop windows note when they are in front: the next start restores the last one of them in front (#629).
if (desktopWindows) {
  const cameInFront = frontWatcher({ held: heldUntilShown, hasFocus: () => document.hasFocus(), note: (at) => backups.inFront(at) });
  window.addEventListener('focus', cameInFront);
  // The first window has the focus from its beginning.
  setTimeout(cameInFront);
}

if (isTauri()) {
  const closing = new WindowClosing({
    signingOut: () => cloud.signingOut,
    unsent: unsentTexts,
    ask,
    leaveBible: () => bibleView.confirmLeave(),
    finish: () => {
      // What is written in the title page's dialog or a footnote's bubble goes into the project first (#688).
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // a field writes its text when left (#720)
      footnotes.close(true);
      titleView.finish();
      if (state.localEdit) refresh();
      cloud.sendNow(); // the shared project's last edits stay in the device (#742)
    },
    save: () => savedOrKept(store, () => writer.keepsGone()),
    placed: () => store.placed(),
    unsaved: () => unsavedQuestion({ dirty: () => state.dirty, shared: () => cloud.guestAtClose(state.localEdit), backup: () => writer.settle() }),
    busy: () => store.placing || store.pending || cloud.guestWaits(state.localEdit, () => !state.dirty || writer.settled),
    backup: () => writer.settle(),
    closing: async () => {
      // Closed by the user while another window runs: not restored at the next start (#369).
      await backups.closing().catch(() => undefined);
      // Its writing sprint is free for the next window started (#488) – not left to `pagehide`.
      sprintView.closing();
    },
    refused: closeRefused,
  });
  if (!mobileApp) guardReload(window, closing, () => bibleView.isDirty() || titleView.isDirty() || unsentTexts().length > 0 || store.placing);
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested((e) => closing.request(e)));
}

// ------------------------------------------------------------------ start

try {
  setZoom(Number(localStorage.getItem(ZOOM_KEY)) || 1);
} catch {
  setZoom(1);
}
try {
  state.split = localStorage.getItem(SPLIT_KEY) === '1';
} catch {
  /* ignore */
}

// Conflict copies other devices make from now on are told when first seen here (#29).
void startCopyLog();

showSample();
showView('editor');
updateTypeIndicator('scene');
// A sprint left running on this device: paused since the app was closed (or ended, its time over).
sprintView.init();
// Updates, „Co je nového“ after an update and errors since the last start (D-184).
startDesktopShell();
// Covered until it is decided what is opened (#602, D-214): the Projects page or a file, never the empty editor.
// A start that takes too long (a hung sign-in) or fails shows the Projects page.
const collabTest = new URLSearchParams(location.search).has('collab');
let startLate = false;
beginStart({
  desktop: desktopWindows,
  locks: desktopWindows ? lockApiFrom(window) : null,
  late: () => {
    if (collabTest) return;
    startLate = true;
    if (!hub.visible) void hub.show();
  },
});
void (async () => {
  // The signed-in account first: a restored Drive project is saved under it, never without one (D-080).
  // What this window was opened for (D-161): a further window restores only its own project after a
  // reload; a file it was started with is opened after the restore.
  // Asked alongside: the restore holds the writer from its first step (a project opened meanwhile is never
  // replaced by the backup) and takes the answer when it needs it.
  const planned = takeLaunch(desktopWindows).then((l) => {
    // This run of the app: a writing sprint of an earlier one was left by a crash – taken at once (#532).
    try {
      if (l.run) sprintView.setRun(l.run);
    } catch {
      /* the sprint never stops the start */
    }
    // (Also the one for a file the app was started with, opened beside a restored project – #629.)
    if (l.fresh && !l.backup) askFirst();
    return startPlan(l, IMPORT_ONLY);
  });
  const { r: restored, note, kept, stay, go, tell, unjoined: alone } = await opener.restoreLast(() => cloud.startAccount(), planned.then((p) => p.restore));
  const plan = await planned;
  // Set after loading (loading a project clears it).
  if (restored === true && note) restoredNote = { text: note, ...(kept ? { backup: kept } : {}), ...(stay ? { stay } : {}) };
  if (restored === true && tell) copiedTell = tell;
  if (restored === true && alone && cloud.pendingShared) unjoined = { pid: cloud.pendingShared, text: alone };
  // „Pokračovat v psaní“ chosen on the Projects page while it was being opened (D-242).
  if (restored === true && go && hub.visible) hub.goOn();
  const from = store.loc.kind === 'local' ? localLockKey(`${store.loc.dir}/${store.loc.file}`, '') : null;
  // A rename the last run ended in the middle of (#822): before the Projects page lists it and its live copy is joined.
  const finished = restored === true && store.maybeCutOff && await finishRename(() => !startLate || hub.visible);
  // The file the window was started with is that very project, under the name it had: shown, not opened again.
  const was = finished ? plan.open?.path : undefined;
  const here = !!was && localLockKey(was, '') === from;
  if (here) await noteRecent(await store.nowAt(was));
  // Nothing restored: the sample is unsaved by nature. A restored project keeps its own state (a
  // backup with unsaved work stays unsaved); one opened by the user meanwhile is left as it is (F8).
  if (restored === false) setDirty(false);
  // A backup left in the Hub because its project couldn't be opened (#117): said why.
  if (restored === false && note) void notify(note);
  await cloud.init();
  // The account was known before the project was restored: its live copy (own shared project) now.
  if (restored === true && !store.readOnly) void cloud.reconnect();
  // The user is already in a project they opened (a backup let go because the account changed while it
  // was being opened leaves the sample: the Hub is shown then).
  const next = afterRestore(plan, { restored, showingSample: writer.showingSample, collab: collabTest, keep: state.dirty || restoredNote !== null || unjoined !== null, here });
  const end = endOfStart(next, { restored, showingSample: writer.showingSample, late: startLate, hubVisible: hub.visible });
  // Start page (not in the two-window collaboration test mode)
  if (end.show === 'hub') void hub.show(end.focus);
  else if (end.show === 'project') {
    if (here) {
      hub.hide();
      showView(state.view);
    }
    if (!here || state.view === 'editor') editor.focusStart();
    showRestoredNote();
  }
  decided();
  if (end.uncover) endStart();
  // The file the window was started with: opening it here leaves the Hub; failed or cancelled – the Hub stays.
  if (next.open) await openLaunched(next.open, end.newWindow);
  // The other windows the last run ended with (#369, the first window of a start): each in a new window, behind this
  // one – and only after what the file asked (#629).
  // At most RESTORE_WINDOWS with this one and a window for the file it was started with (the rest wait in the Hub).
  if (desktopWindows) {
    const room = reopenRoom(end.newWindow);
    void backups.lastRunOthers(room).then((ids) => reopenWindows(ids, undefined, room));
  }
})().finally(() => {
  endStart();
  startOver();
  // Started (or failed to): a sprint's message is shown now, or when the start page is left (#532).
  sprintStarting = false;
  if (!hub.visible) sprintSayPending();
});

// Debug handle for development builds only (npm run dev).
if (import.meta.env.DEV) (window as unknown as { __aidraft: unknown }).__aidraft = { state, editor, cloud, store, spell };
