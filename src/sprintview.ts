/**
 * The „Psací sprint“ dialog and the sprint in the status bar (#300). The logic is in sprint.ts; this keeps
 * the running sprint and the history on this device (localStorage – never in a project, never synced),
 * ticks while a sprint runs, ends it by its time or words, and says the summary.
 *
 * Nothing here changes a project: there is no step of Zpět / Znovu to record. A sprint survives a restart
 * (stored on every change; the time the app was closed is a pause). A sprint belongs to the window it was
 * started in (#488): it counts only that window's project, its messages and state are shown only there, and
 * it is stored under that window's own key. A sprint whose window is gone (closed, not seen for minutes, or of an
 * earlier run of the desktop app – a crash) is
 * taken by a window started next: the one that opens its project (#532), else the first one after a while –
 * without counting that window's project; the history is one for the device (`storage` events keep it current).
 */
import { announce } from './announce';
import {
  activeMs,
  addRecord,
  clock,
  dateText,
  dueEnd,
  endText,
  finish,
  goalText,
  historyCsv,
  measure,
  pagesText,
  parseActive,
  parseHistory,
  parseLastGoal,
  parseMinutes,
  parseWords,
  pause,
  PRESETS,
  rebase,
  SLEEP_GAP_MS,
  remainingMs,
  resume,
  signed,
  SPRINT_KEY,
  sprintIn,
  startSprint,
  statusText,
  summaryText,
  totals,
  touch,
  wake,
  wordsWord,
  MINUTES_MAX,
  WORDS_MAX,
  type ActiveSprint,
  type Measure,
  type SprintEnd,
  type SprintGoal,
  type SprintRecord,
} from './sprint';
import { keyOf, personKey, personSlot } from './accountkeys';
import { openModal } from './focusreturn';
import { getSetting, onSetting, setSetting } from './settings';
import { registerCommands } from './commands';
import { pluralForm } from './workspacestatus';
import { RUN_RE } from './windows';

/** A running sprint of an older app version (one per device); now `ACTIVE_KEY:<window>`, `ACTIVE_KEY:free:<window>` (#488). */
export const ACTIVE_KEY = 'aidraft.sprint.active';
export const HISTORY_KEY = 'aidraft.sprint.history';
export const GOAL_KEY = 'aidraft.sprint.goal';
/** Rows of the history shown in the dialog (the CSV has all). */
const SHOWN = 30;
/** How often the running sprint's „seen“ is stored (the gap after a restart is a pause). */
const SEEN_EVERY_MS = 5000;
/** A window's sprint not seen for this long: its window is gone (a crash) – the next window started takes it. */
const ORPHAN_MS = SLEEP_GAP_MS;
/**
 * A started window takes a sprint left by a gone window only for that sprint's project (#532: the windows of
 * before are restored, each with its project); one whose project no window opened by then is taken after this.
 */
export const ADOPT_WAIT_MS = 20000;

export interface SprintHost {
  /** Takes typing not yet tracked into the project – `update` is called with the numbers. */
  flush(): void;
  /** A short message (the app's message bar); `stay` = until closed (the summary of a sprint). */
  /** `urgent`: work or its record would be lost. */
  say(msg: string, stay?: boolean, urgent?: boolean): void;
  /** Saves a text file (the CSV of the history). */
  save(name: string, text: string): Promise<void>;
  /** Asks before something is deleted; true = go on. */
  confirm(title: string, message: string, ok: string): Promise<boolean>;
  /** The window no longer holds its sprint (taken by, or ended in, another window – #555): its messages go. */
  gone?(): void;
  now?(): number;
}

const SESSION = Math.random().toString(36).slice(2, 10);
const keys = new WeakMap<object, string>();
let nextKey = 0;
/** A key of a project object for `Measure.key`: another object (another project opened) = another key. */
export function sprintKey(project: object): string {
  let k = keys.get(project);
  if (!k) keys.set(project, (k = `${SESSION}:${++nextKey}`));
  return k;
}

function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
/** Where the record of an ended sprint is: in the history of the person now, or of the account that began it (#645). */
const savedText = (ok: boolean, own: boolean) =>
  own
    ? `${ok ? '' : ' Historii nešlo v zařízení uložit (plné úložiště?).'} Historie: ${SPRINT_KEY}.`
    : ok
      ? ' Spustil ho jiný účet, zapsal se do jeho historie.'
      : ' Spustil ho jiný účet, do jeho historie ho ale nešlo v zařízení uložit (plné úložiště?).';

/** The ids of all sprints ended on this device, of every account (#606). */
function endedIds(): Set<string> {
  const out = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k === HISTORY_KEY || k?.startsWith(`${HISTORY_KEY}:`)) for (const r of parseHistory(readKey(k))) out.add(r.id);
    }
  } catch {
    /* no storage */
  }
  return out;
}
/** The keys of running sprints stored on this device (all windows'). */
function activeKeys(): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k === ACTIVE_KEY || k.startsWith(`${ACTIVE_KEY}:`))) out.push(k);
    }
  } catch {
    /* no storage: none */
  }
  return out;
}
function writeKey(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export class SprintView {
  readonly dlg: HTMLDialogElement;
  private active: ActiveSprint | null = null;
  private history: SprintRecord[] = [];
  /** The last sprint that ended here (shown in the status bar until the dialog is seen). */
  private result: SprintRecord | null = null;
  private timer = 0;
  private seenStored = 0;
  private ending = false;
  private storeFailed = false;
  private now: () => number;
  /** This window (#488): its sprint is stored under its own key, never another window's. */
  private readonly owner = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  /** Whose history and last sprint are shown. */
  private person = personKey(HISTORY_KEY);
  private readonly ownKey = `${ACTIVE_KEY}:${this.owner}`;
  private readonly freeKey = `${ACTIVE_KEY}:free:${this.owner}`;
  /** A sprint held here without its project (#532): the window that opens its project takes it from here. */
  private readonly foreignKey = `${ACTIVE_KEY}:foreign:${this.owner}`;
  /** Sprints of gone windows may wait for this window's project (from the start until ADOPT_WAIT_MS). */
  private waiting = false;
  private waitTimer = 0;
  /** Taken without its project open here (#532): another project's numbers are never counted into it. */
  private foreign = false;
  /**
   * Stored as held without its project (`foreignKey`): paused and not run here since, so the window that
   * opens its project takes it – also long after its start (#532). Run here: this window's own.
   */
  private held = false;
  /** Another window may hold a sprint without its project (its key seen): worth looking at in `report`. */
  private heldNear = false;
  /**
   * The run of the desktop app this window is in (`setRun`; '' = not known – the browser, an older app): a sprint
   * stored in an earlier run is gone at once (#532 – one instance: its windows can't be running any more).
   */
  private run = '';
  /** The window let its sprint go (`closing`): never stored under its own key again – unless shown again. */
  private released = false;

  constructor(
    private host: SprintHost,
    private chip: HTMLButtonElement,
    private statusbar: HTMLElement | null = null,
  ) {
    this.now = host.now ?? (() => Date.now());
    const d = document.createElement('dialog');
    d.className = 'sprint-dialog';
    d.setAttribute('aria-labelledby', 'sp-title');
    // Static markup only – numbers and project names go in through textContent / value.
    d.innerHTML = `
      <form method="dialog" class="sp-form">
        <h2 id="sp-title">Psací sprint</h2>
        <p class="sp-now"></p>
        <p class="sp-live"></p>
        <div class="sp-run">
          <button type="button" class="btn primary" data-act="pause"></button>
          <button type="button" class="btn" data-act="stop">Ukončit sprint</button>
        </div>
        <div class="sp-new">
          <div class="sp-row" role="group" aria-label="Sprint na čas">
            <span class="sp-k">Na čas</span>
            ${PRESETS.map((m) => `<button type="button" class="btn" data-act="preset" data-min="${m}">${m} min</button>`).join('')}
            <label class="sp-field">vlastní <input type="number" name="minutes" min="1" max="${MINUTES_MAX}" step="1" inputmode="numeric" aria-label="Vlastní délka sprintu v minutách" aria-describedby="sp-err"> min</label>
            <button type="button" class="btn" data-act="time">Spustit</button>
          </div>
          <div class="sp-row" role="group" aria-label="Sprint na počet slov">
            <span class="sp-k">Na počet slov</span>
            <label class="sp-field"><input type="number" name="words" min="1" max="${WORDS_MAX}" step="1" inputmode="numeric" aria-label="Cíl sprintu – počet slov" aria-describedby="sp-err"> slov</label>
            <button type="button" class="btn" data-act="words">Spustit</button>
          </div>
          <p id="sp-err" class="sp-err" hidden></p>
          <p class="muted small">Počítají se slova a strany přibylé ve scénáři od začátku sprintu (smazané se odečtou). Sprint a historie zůstávají jen v tomto zařízení, do projektu se neukládají.</p>
        </div>
        <label class="sp-pref"><input type="checkbox" name="liveWords"> Zobrazovat počet slov ve stavové liště</label>
        <h3 class="sp-h">Historie sprintů</h3>
        <p class="sp-totals"></p>
        <div class="sp-table-wrap"><table class="sp-table">
          <thead><tr><th scope="col">Začátek</th><th scope="col">Cíl</th><th scope="col">Čas psaní</th><th scope="col">Slova</th><th scope="col">Strany</th><th scope="col">Konec</th><th scope="col">Projekt</th></tr></thead>
          <tbody></tbody>
        </table></div>
        <div class="dlg-actions">
          <button type="button" class="btn" data-act="csv">Export historie (.csv)…</button>
          <button type="button" class="btn" data-act="clear">Vymazat historii…</button>
          <button class="btn primary" value="close">Zavřít</button>
        </div>
      </form>`;
    this.dlg = d;
    d.addEventListener('click', (e) => {
      if (e.target === d) return d.close();
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      const act = b?.dataset.act;
      if (act === 'preset') this.start({ kind: 'time', minutes: Number(b!.dataset.min) });
      else if (act === 'time') this.startTyped('time');
      else if (act === 'words') this.startTyped('words');
      else if (act === 'pause') this.togglePause();
      else if (act === 'stop') this.stop();
      else if (act === 'csv') void this.exportCsv();
      else if (act === 'clear') void this.clearHistory();
    });
    for (const name of ['minutes', 'words'] as const) {
      this.field(name).addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault(); // not the form's submit (it would close the dialog)
        this.startTyped(name === 'minutes' ? 'time' : 'words');
      });
    }
    this.pref.addEventListener('change', () => {
      if (!setSetting('statusWords', this.pref.checked ? 'on' : 'off')) this.host.say('Volbu nešlo v zařízení uložit – platí do zavření aplikace.');
    });
    d.addEventListener('close', () => {
      // The result was seen: the status bar shows „Sprint“ again.
      if (this.result && !this.active) {
        this.result = null;
        this.paint();
      }
    });
    document.body.append(d);

    chip.addEventListener('click', () => this.open());
    // The palette (D-151): „Psací sprint…“ comes from the File menu; the sprint's own actions are here.
    const running = () => !!this.active;
    registerCommands([
      ...PRESETS.map((m) => ({ id: `sprint.start${m}`, label: `Spustit psací sprint na ${m} min`, group: 'Psaní', keywords: 'sprint časovač pomodoro cíl', enabled: () => !this.active, run: () => this.start({ kind: 'time', minutes: m }) })),
      { id: 'sprint.pause', label: 'Pozastavit / pokračovat psací sprint', group: 'Psaní', keywords: 'sprint pauza', enabled: running, run: () => this.togglePause() },
      { id: 'sprint.stop', label: 'Ukončit psací sprint', group: 'Psaní', keywords: 'sprint souhrn konec', enabled: running, run: () => this.stop() },
      { id: 'sprint.liveWords', label: 'Počet slov ve stavové liště (zapnout / vypnout)', group: 'Psaní', keywords: 'slova statistika', run: () => void setSetting('statusWords', getSetting('statusWords') === 'on' ? 'off' : 'on') },
    ]);
    onSetting('statusWords', () => this.applyPref());
    this.applyPref();
    window.addEventListener('storage', (e) => {
      if (e.key === null || e.key === this.ownKey || e.key === this.foreignKey || e.key.startsWith(HISTORY_KEY)) this.reload();
      if (e.key === null || (e.key.startsWith(`${ACTIVE_KEY}:foreign:`) && e.key !== this.foreignKey)) this.heldNear = this.heldElsewhere();
    });
    // Stored when the app is closed / hidden: a restart pauses the sprint from here, never later. The window
    // closed: its sprint is free for the next window started (#488).
    window.addEventListener('pagehide', () => this.closing());
    window.addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) this.takeBack();
    });
    document.addEventListener('visibilitychange', () => this.storeSeen(true));
  }

  /** The history of the person now (an account of its own – #606). */
  private ownHistory(): SprintRecord[] {
    return parseHistory(readKey(personKey(HISTORY_KEY)));
  }

  /** Another account is signed in: its history. A sprint running goes to whoever began it (`who`). */
  accountChanged() {
    if (this.person !== personKey(HISTORY_KEY)) this.result = null;
    this.person = personKey(HISTORY_KEY);
    this.history = this.ownHistory();
    this.render();
  }

  /** At the start of the app: the sprint and the history of this device; a sprint left running is paused. */
  init() {
    this.history = this.ownHistory();
    this.look();
    this.heldNear = this.heldElsewhere();
    this.paint();
    this.schedule();
  }

  /**
   * The run of the desktop app this window is in (its native part, a moment after the start – #532): sprints of an
   * earlier run are gone now (the app crashed and was started again within minutes), so looked for again.
   */
  setRun(run: string) {
    if (this.run || !RUN_RE.test(run)) return;
    this.run = run;
    if (this.active) this.store();
    else this.look();
  }

  /** Sprints of gone windows at the start (`init`, `setRun`): ended when due, else waited for a while. */
  private look() {
    // Its time ran out (or its words were reached) before the app was closed: it ends now, in any window
    // (its words and project are counted already).
    // Each one once (one that can't be stored is left where it is).
    const tried = new Set<string>();
    const due = (s: ActiveSprint) => !tried.has(s.id) && !!dueEnd(wake(s, this.now()).sprint, this.now());
    for (let f = this.find(due); f && !this.active; f = this.find(due)) {
      tried.add(f.sprint.id);
      this.take(f, true);
    }
    // The others go to the window that opens their project (`report`), else to the first one after a while.
    if (this.active || this.find(() => true, true) === null) return;
    if (!this.waiting) {
      this.waiting = true;
      this.waitTimer = window.setTimeout(() => this.adoptAny(), ADOPT_WAIT_MS);
    }
    // The project shown now may be its one already (`report` takes it) – the next refresh may be far off.
    this.host.flush();
  }

  /**
   * A sprint of a gone window (or one held by a window without its project) becomes this window's: paused since
   * it was closed (or ended, its time over). `foreign` = its project is not open here (#532).
   */
  private take(f: { key: string; sprint: ActiveSprint }, foreign: boolean) {
    // Its window is closing: a sprint left is the next window's.
    if (this.released) return;
    this.foreign = foreign;
    this.held = foreign;
    // Stored under this window's key first: never lost between the two writes. Any other copy of it goes too
    // (one a closing window wrote back, say) – it would come back after the next start (#532).
    if (writeKey(this.myKey, JSON.stringify(this.record(f.sprint)))) {
      writeKey(f.key, null);
      for (const k of activeKeys()) if (k !== this.ownKey && k !== this.foreignKey && parseActive(readKey(k))?.id === f.sprint.id) writeKey(k, null);
    }
    const w = wake(f.sprint, this.now());
    this.active = this.record(w.sprint);
    this.stopWaiting();
    this.store();
    if (dueEnd(w.sprint, this.now())) {
      this.end(w.sprint.goal.kind === 'time' ? 'time' : 'words');
      this.schedule();
      return;
    }
    // Also one paused in the window that held it without its project (said there, maybe unseen).
    if (w.slept || (f.key.startsWith(`${ACTIVE_KEY}:foreign:`) && w.sprint.pausedAt !== null)) this.host.say(`Psací sprint je pozastavený od zavření aplikace (${statusText(w.sprint, this.now())}). Pokračovat můžete v dialogu sprintu (${SPRINT_KEY} nebo klik na sprint ve stavové liště).`);
    this.paint();
    this.schedule();
  }

  /** This window no longer takes a sprint of a gone window (it has one, or the while is over). */
  private stopWaiting() {
    this.waiting = false;
    window.clearTimeout(this.waitTimer);
    this.waitTimer = 0;
  }

  /** No window opened the project of a sprint left by a gone window: this one takes it (#532). */
  private adoptAny() {
    if (!this.waiting) return;
    this.stopWaiting();
    if (this.active) return;
    const f = this.find(() => true);
    if (f) this.take(f, true);
  }

  /** Another window has the sprint as its own (not free, not held without its project). */
  private takenElsewhere(id: string): boolean {
    return activeKeys().some(
      (k) => k !== this.ownKey && k !== ACTIVE_KEY && !k.startsWith(`${ACTIVE_KEY}:free:`) && !k.startsWith(`${ACTIVE_KEY}:foreign:`) && parseActive(readKey(k))?.id === id,
    );
  }

  /** Where this window's sprint is stored. */
  private get myKey(): string {
    return this.held ? this.foreignKey : this.ownKey;
  }

  /** The sprint held without its project becomes this window's own (its project opened, or run here). */
  private own() {
    if (!this.held || !this.active || this.released) return;
    this.held = false;
    if (writeKey(this.ownKey, JSON.stringify(this.record(this.active)))) writeKey(this.foreignKey, null);
  }

  /** Whether another window holds a sprint without its project now. */
  private heldElsewhere(): boolean {
    return activeKeys().some((k) => k.startsWith(`${ACTIVE_KEY}:foreign:`) && k !== this.foreignKey);
  }

  get running(): ActiveSprint | null {
    return this.active;
  }
  get records(): readonly SprintRecord[] {
    return this.history;
  }

  open() {
    this.err('');
    const last = parseLastGoal(readKey(GOAL_KEY));
    const minutes = this.field('minutes');
    const words = this.field('words');
    if (!minutes.value) minutes.value = String(last.kind === 'time' ? last.minutes : 25);
    if (!words.value) words.value = String(last.kind === 'words' ? last.words : 500);
    if (!this.dlg.open) openModal(this.dlg);
    this.render();
    const focus = this.active
      ? this.q('pause')
      : (this.dlg.querySelector<HTMLButtonElement>(`[data-act="preset"][data-min="${last.kind === 'time' ? last.minutes : ''}"]`) ?? (last.kind === 'words' ? words : this.dlg.querySelector<HTMLButtonElement>('[data-act="preset"]')!));
    focus.focus();
  }

  /** The numbers of the open project (from the app's refresh): counted into the running sprint. */
  update(m: Measure) {
    if (!this.active || this.ending) return;
    if (this.foreign) {
      // Another project's numbers: neither counted nor its base or name (#532) – until its own one is open here.
      if (!sprintIn(this.active, m)) return;
      this.foreign = false;
      this.own();
    }
    const skip = this.skipNext;
    this.skipNext = false;
    const next = skip ? rebase(this.active, m) : measure(this.active, m);
    if (next === this.active) return;
    this.active = next;
    this.store();
    if (this.active.pausedAt === null && dueEnd(this.active, this.now()) === 'words') this.end('words');
    else this.paint();
  }

  start(goal: SprintGoal) {
    if (this.active) return this.host.say('Sprint už běží – nejdřív ho ukončete.');
    this.stopWaiting(); // its own sprint: a gone window's one is left for another window
    this.released = false;
    this.foreign = false;
    this.held = false;
    this.err('');
    // The base is the script as it is now (typing not yet tracked is counted before the start).
    let at: Measure | null = null;
    this.measuring = (m) => (at = m);
    try {
      this.host.flush();
    } finally {
      this.measuring = null;
    }
    const now = this.now();
    this.active = { ...startSprint(goal, now, at, `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`), who: personSlot() };
    this.result = null;
    writeKey(GOAL_KEY, JSON.stringify(goal));
    this.store();
    this.seenStored = now;
    this.host.say(`Sprint začal: ${goalText(goal)}. Pozastavit nebo ukončit ho můžete v dialogu sprintu (${SPRINT_KEY} nebo klik na sprint ve stavové liště).`);
    this.schedule();
    this.render();
    if (this.dlg.open) this.dlg.close();
  }

  /** The next numbers are a collaborator's changes: taken as the base, not counted (`remote`). */
  private skipNext = false;

  /**
   * A collaborator's changes (or a merge, the shared document loaded) are about to be applied: what was
   * typed here until now is counted (`now` measures the script as it is shown), what comes is not.
   */
  remote(now: () => Measure) {
    if (!this.active || this.active.pausedAt !== null || this.ending) return;
    this.update(now());
    if (this.active) this.skipNext = true;
  }

  /** Set by `start` while it flushes: the numbers to start from. */
  private measuring: ((m: Measure) => void) | null = null;
  /** The app's refresh: always called with the numbers (also when no sprint runs – `start` needs them). */
  report(m: Measure) {
    if (this.measuring) return this.measuring(m);
    // The project of a sprint left by a gone window is open here (restored after a restart – #532): it is ours.
    if (this.waiting && !this.active) {
      const f = this.find((s) => sprintIn(s, m), true);
      if (f) this.take(f, false);
    } else if (this.heldNear && !this.active) {
      // Later (#532: a window after a restart begins on the start page – its project may be opened much later):
      // one held without its project by another window, paused there since, is taken by the window with it.
      const f = this.find((s) => sprintIn(s, m), true, true);
      if (f) this.take(f, false);
      else this.heldNear = this.heldElsewhere();
    }
    this.update(m);
  }

  togglePause() {
    if (!this.active) return;
    const now = this.now();
    // Its time ran out before the timer ticked: it ends (never paused after its end).
    if (this.active.pausedAt === null && dueEnd(this.active, now)) return this.end(this.active.goal.kind === 'time' ? 'time' : 'words');
    this.active = this.active.pausedAt === null ? pause(this.active, now) : resume(this.active, now);
    // Run in the window holding it without its project: this window's own from now on (never taken – #532).
    if (this.active.pausedAt === null) this.own();
    this.store();
    if (this.active.pausedAt === null && dueEnd(this.active, now)) return this.end(this.active.goal.kind === 'time' ? 'time' : 'words');
    this.schedule();
    this.render();
    this.host.say(this.active.pausedAt === null ? 'Sprint pokračuje.' : 'Sprint je pozastavený.');
  }

  /** „Ukončit sprint“: the summary in the dialog and the history. */
  stop() {
    if (!this.active) return;
    this.end('stopped');
    if (!this.dlg.open) this.open();
    // The pressed button is hidden now: the focus goes to „Zavřít“.
    this.dlg.querySelector<HTMLButtonElement>('button[value="close"]')!.focus();
  }

  private end(reason: SprintEnd) {
    if (!this.active || this.ending) return;
    // The last typing counts (it may reach a goal of words and end the sprint itself).
    this.host.flush();
    if (!this.active) return;
    this.ending = true;
    try {
      // Another window of the app may have ended (or replaced) this sprint meanwhile: taken from it.
      const stored = parseActive(readKey(this.myKey));
      if (stored && stored.id !== this.active.id) {
        this.active = stored;
        return;
      }
      // Another window ended it already (its storage event not here yet): its record is taken, said there.
      if (!stored && endedIds().has(this.active.id)) {
        this.history = this.ownHistory();
        this.active = null;
        return;
      }
      const r = finish(this.active, this.now(), reason === 'stopped' ? reason : dueEnd(this.active, this.now()) ?? reason);
      const mine = personKey(HISTORY_KEY);
      const key = this.active.who === undefined ? mine : keyOf(HISTORY_KEY, this.active.who);
      const list = addRecord(parseHistory(readKey(key)), r);
      const ok = writeKey(key, JSON.stringify(list));
      this.history = key === mine ? list : this.ownHistory();
      this.active = null;
      writeKey(this.myKey, null);
      this.foreign = false;
      this.held = false;
      this.result = r;
      this.host.say(
        `Sprint skončil (${endText(r.end)}): ${signed(r.words)} ${wordsWord(r.words)}, ${pagesText(r.eighths)} za ${clock(r.activeMs)}.${savedText(ok, key === mine)}`,
        true,
      );
    } finally {
      this.ending = false;
      this.schedule();
      this.render();
    }
  }

  /** Called every second while a sprint runs. Exported for tests through `tick()`. */
  tick() {
    if (!this.active) return;
    // Paused: only „seen“ is kept current – the window still has its sprint (never taken by another one).
    if (this.active.pausedAt !== null) return this.storeSeen(false);
    const now = this.now();
    if (this.slept(now)) return;
    if (this.active.pausedAt === null && dueEnd(this.active, now) === 'time') return this.end('time');
    this.active = touch(this.active, now);
    this.storeSeen(false);
    this.paint();
    if (this.dlg.open) this.renderNow();
  }

  /** The computer slept (no tick for minutes): that time is a pause, as when the app was closed. */
  private slept(now: number): boolean {
    if (!this.active) return false;
    const w = wake(this.active, now, SLEEP_GAP_MS);
    if (!w.slept) return false;
    this.active = w.sprint;
    this.store();
    this.schedule();
    this.render();
    this.host.say(`Psací sprint je pozastavený – počítač byl nečinný (${statusText(w.sprint, now)}). Pokračovat můžete v dialogu sprintu (${SPRINT_KEY}).`);
    return true;
  }

  private storeSeen(force: boolean) {
    if (!this.active || this.released) return;
    const now = this.now();
    if (this.active.pausedAt !== null) {
      if (force || now - this.seenStored >= SEEN_EVERY_MS) {
        this.active = touch(this.active, now);
        this.store();
      }
      return;
    }
    // Shown again after the computer slept: the gap is a pause, never stored over as time of writing.
    if (this.slept(now)) return;
    if (!force && now - this.seenStored < SEEN_EVERY_MS) return;
    this.active = touch(this.active, now);
    this.store();
  }

  /** As stored: with this window's run of the app (none when not known – never an earlier run's). */
  private record(s: ActiveSprint): ActiveSprint {
    const rest = { ...s };
    delete rest.run;
    return this.run ? { ...rest, run: this.run } : rest;
  }

  private store() {
    // Let go when its window closed (#532): it is free for the next window – never back under this one's key.
    if (!this.active || this.released) return;
    // Held without its project: taken meanwhile by the window that opened it (#532) – never written back.
    if (this.held && this.takenElsewhere(this.active.id)) {
      this.active = null;
      this.foreign = false;
      this.held = false;
      this.schedule();
      this.render();
      this.host.gone?.();
      return;
    }
    this.seenStored = this.active.seen;
    const ok = writeKey(this.myKey, JSON.stringify(this.record(this.active)));
    if (!ok && !this.storeFailed) this.host.say('Sprint nejde v zařízení uložit (plné nebo vypnuté úložiště) – po zavření aplikace se ztratí.', false, true);
    this.storeFailed = !ok;
  }

  /** Another window changed the history (or took this window's sprint – it was not seen for minutes). */
  private reload() {
    if (this.ending) return;
    this.history = this.ownHistory();
    const a = parseActive(readKey(this.myKey));
    const had = !!this.active;
    // The same sprint keeps this window's base (its project); gone from its key = taken by another window.
    this.active = a && this.active && a.id === this.active.id ? { ...a, base: this.active.base } : a;
    if (!this.active) this.foreign = this.held = false;
    this.schedule();
    this.render();
    if (had && !this.active) this.host.gone?.();
  }

  /**
   * A sprint whose window is gone, for this window to take (#488) – one closed (free), one of an older app
   * version, one not seen for minutes or one of an earlier run of the desktop app (its window crashed); `held` =
   * also one a window holds without its
   * project and has not run since (#532 – for the window with its project); `onlyHeld` = only such one. The most
   * recently seen one `which` accepts; a sprint of a window still running is never taken otherwise.
   */
  private find(which: (s: ActiveSprint) => boolean, held = false, onlyHeld = false): { key: string; sprint: ActiveSprint } | null {
    const now = this.now();
    const ended = endedIds();
    let best: { key: string; sprint: ActiveSprint } | null = null;
    for (const key of activeKeys()) {
      if (key === this.ownKey || key === this.foreignKey) continue;
      const sprint = parseActive(readKey(key));
      if (!sprint) continue;
      // Ended already (in the history): a copy left behind – never back (#532).
      if (ended.has(sprint.id)) {
        writeKey(key, null);
        continue;
      }
      const isHeld = held && key.startsWith(`${ACTIVE_KEY}:foreign:`) && sprint.pausedAt !== null;
      const crashed = !!this.run && !!sprint.run && sprint.run !== this.run;
      const gone = onlyHeld ? isHeld : key === ACTIVE_KEY || key.startsWith(`${ACTIVE_KEY}:free:`) || isHeld || crashed || now - sprint.seen > ORPHAN_MS;
      if (gone && which(sprint) && (!best || sprint.seen > best.sprint.seen)) best = { key, sprint };
    }
    return best;
  }

  /**
   * The window is closing (the desktop app's close, `pagehide`): its sprint is free for the next window started
   * (the time closed is a pause).
   */
  closing() {
    if (this.released) return;
    this.storeSeen(true);
    if (!this.active || this.ending) return;
    if (writeKey(this.freeKey, JSON.stringify(this.record(this.active)))) {
      writeKey(this.myKey, null);
      // Its window still runs a moment (hidden, saved): nothing writes the sprint back under its key (#532).
      this.released = true;
      this.schedule();
    }
  }

  /** The window shown again from the back-forward cache: its sprint is its own again, unless taken meanwhile. */
  private takeBack() {
    this.released = false;
    if (!this.active) return;
    const free = parseActive(readKey(this.freeKey));
    if (free && free.id === this.active.id) {
      writeKey(this.freeKey, null);
      this.store();
    } else if (!parseActive(readKey(this.myKey))) {
      this.active = null;
      this.host.gone?.();
    }
    this.schedule();
    this.render();
  }

  private schedule() {
    // Also while paused (#488): „seen“ says the window still has its sprint.
    const run = !!this.active && !this.released;
    if (run && !this.timer) this.timer = window.setInterval(() => this.tick(), 1000);
    if (!run && this.timer) {
      window.clearInterval(this.timer);
      this.timer = 0;
    }
  }

  private startTyped(kind: 'time' | 'words') {
    const input = this.field(kind === 'time' ? 'minutes' : 'words');
    const n = kind === 'time' ? parseMinutes(input.value) : parseWords(input.value);
    if (n === null) {
      input.setAttribute('aria-invalid', 'true');
      // Coming to the field, its description says why; already in it, nothing would.
      const there = document.activeElement === input;
      this.err(kind === 'time' ? `Zadejte celý počet minut od 1 do ${MINUTES_MAX}.` : `Zadejte celý počet slov od 1 do ${WORDS_MAX.toLocaleString('cs-CZ')}.`, there);
      return input.focus();
    }
    this.start(kind === 'time' ? { kind: 'time', minutes: n } : { kind: 'words', words: n });
  }

  private async exportCsv() {
    if (!this.history.length) return this.host.say('Historie sprintů je prázdná.');
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    await this.host.save(`sprinty-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.csv`, historyCsv(this.history));
  }

  private async clearHistory() {
    if (!this.history.length) return this.host.say('Historie sprintů je prázdná.');
    const n = this.history.length;
    const key = personKey(HISTORY_KEY);
    const ok = await this.host.confirm('Vymazat historii sprintů?', `${n === 1 ? 'Smaže se 1 záznam' : n <= 4 ? `Smažou se ${n} záznamy` : `Smaže se ${n} záznamů`} sprintů v tomto zařízení. Projekty ani scénář se nemění. Vymazání nejde vrátit – pro jistotu můžete historii nejdřív exportovat do .csv.`, 'Vymazat');
    if (!ok || key !== personKey(HISTORY_KEY)) return; // (another account signed in while asked: neither's goes)
    writeKey(key, null);
    this.history = this.ownHistory();
    this.render();
    this.host.say('Historie sprintů je vymazaná.');
  }

  // ---------------------------------------------------------------- drawing

  private applyPref() {
    const on = getSetting('statusWords') === 'on';
    this.statusbar?.classList.toggle('st-words-off', !on);
    this.pref.checked = on;
  }

  /** The status bar's sprint. */
  private paint() {
    const c = this.chip;
    const label = c.querySelector<HTMLElement>('.st-sprint-text') ?? c;
    const a = this.active;
    const now = this.now();
    c.classList.toggle('on', !!a && a.pausedAt === null);
    c.classList.toggle('paused', !!a && a.pausedAt !== null);
    c.classList.toggle('done', !a && !!this.result);
    let text: string;
    let title: string;
    if (a) {
      text = statusText(a, now);
      const rem = remainingMs(a, now);
      title = `Psací sprint (${goalText(a.goal)}) ${a.pausedAt !== null ? 'pozastavený' : 'běží'}: ${rem !== null ? `zbývá ${clock(rem)}` : `${clock(activeMs(a, now))}`}, ${signed(a.words)} ${wordsWord(a.words)}, ${pagesText(a.eighths)} – klikem otevřete dialog sprintu: pozastavit, ukončit (${SPRINT_KEY})`;
    } else if (this.result) {
      text = `✓ ${signed(this.result.words)} ${wordsWord(this.result.words)}`;
      title = `Poslední sprint: ${summaryText(this.result)} – historie sprintů (${SPRINT_KEY})`;
    } else {
      text = 'Sprint';
      title = `Psací sprint – časovač 15 / 25 / 45 min nebo cíl slov (${SPRINT_KEY})`;
    }
    if (label.textContent !== text) label.textContent = text;
    c.title = title;
    c.setAttribute('aria-label', title);
  }

  private renderNow() {
    const a = this.active;
    const now = this.now();
    const el = this.dlg.querySelector<HTMLElement>('.sp-now')!;
    let t: string;
    if (a) {
      const rem = remainingMs(a, now);
      const time = rem !== null ? `zbývá ${clock(rem)} z ${a.goal.kind === 'time' ? a.goal.minutes : 0} min` : `${clock(activeMs(a, now))} psaní`;
      const goal = a.goal.kind === 'words' ? ` z ${a.goal.words.toLocaleString('cs-CZ')}` : '';
      t = `${a.pausedAt !== null ? 'Pozastaveno' : 'Běží'}: ${time} · ${signed(a.words)}${goal} ${wordsWord(a.words)} · ${pagesText(a.eighths)}`;
    } else if (this.result) t = `Sprint skončil – ${summaryText(this.result)}.`;
    else t = 'Zvolte délku sprintu nebo cíl slov. Během sprintu se počítají napsaná slova a přidané strany.';
    if (el.textContent !== t) el.textContent = t;
  }

  /** The dialog as the sprint and the history are now. */
  render() {
    this.paint();
    if (!this.dlg.open) return;
    const a = this.active;
    this.renderNow();
    // Not a live region: every change of the state is said by host.say (once, #598).
    const live = this.dlg.querySelector<HTMLElement>('.sp-live')!;
    const state = a ? (a.pausedAt !== null ? 'Sprint je pozastavený.' : 'Sprint běží.') : this.result ? `Sprint skončil – ${summaryText(this.result)}.` : '';
    if (live.textContent !== state) live.textContent = state;
    this.dlg.querySelector<HTMLElement>('.sp-run')!.hidden = !a;
    this.dlg.querySelector<HTMLElement>('.sp-new')!.hidden = !!a;
    const p = this.q('pause');
    p.textContent = a?.pausedAt !== null ? 'Pokračovat' : 'Pozastavit';
    const t = totals(this.history);
    this.dlg.querySelector<HTMLElement>('.sp-totals')!.textContent = t.sprints
      ? `${t.sprints} ${t.sprints === 1 ? 'sprint' : t.sprints <= 4 ? 'sprinty' : 'sprintů'} · ${signed(t.words)} ${wordsWord(t.words)} · ${clock(t.activeMs)} psaní${t.perHour ? ` · ${t.perHour.toLocaleString('cs-CZ')} ${pluralForm(Math.abs(t.perHour), 'slovo', 'slova', 'slov')} za hodinu` : ''}${t.sprints > SHOWN ? ` · zobrazeno posledních ${SHOWN}` : ''}`
      : 'Zatím žádné sprinty v tomto zařízení.';
    const body = this.dlg.querySelector('tbody')!;
    body.replaceChildren(
      ...this.history.slice(0, SHOWN).map((r) => {
        const tr = document.createElement('tr');
        for (const v of [dateText(r.started), goalText(r.goal), clock(r.activeMs), `${signed(r.words)}`, pagesText(r.eighths), endText(r.end), r.title]) {
          const td = document.createElement('td');
          td.textContent = v;
          tr.append(td);
        }
        return tr;
      }),
    );
    this.dlg.querySelector<HTMLElement>('.sp-table-wrap')!.hidden = !this.history.length;
    this.q('csv').disabled = !this.history.length;
    this.q('clear').disabled = !this.history.length;
  }

  private err(msg: string, say = false) {
    const e = this.dlg.querySelector<HTMLElement>('.sp-err')!;
    e.textContent = msg;
    e.hidden = !msg;
    if (say) announce(msg);
    if (!msg) for (const n of ['minutes', 'words'] as const) this.field(n).removeAttribute('aria-invalid');
  }

  private field(name: 'minutes' | 'words') {
    return this.dlg.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  }
  private get pref() {
    return this.dlg.querySelector<HTMLInputElement>('input[name="liveWords"]')!;
  }
  private q(act: string) {
    return this.dlg.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
  }
}
