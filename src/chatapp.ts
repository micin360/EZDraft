/**
 * Chat and notifications in the app (#357, D-182): the wiring between the project, the chat panel, the
 * notification centre, the account's read marks (notifysync.ts), the progress report, the weekly report into
 * the chat and the writing reminder. main.ts gives what it owns (the project, read-only, the account, the
 * editor's history for the project option, opening places); everything else is here.
 */
import { announce } from './announce';
import type { StepSide } from './editor';
import { authorSlot, getAuthor, giveAuthor } from './identity';
import { registerCommands } from './commands';
import type { MenuItem } from './contextmenu';
import { notifyKeys, type ProjectIds } from './projectkey';
import { uid, type Project } from './types';
import { holdsHere } from './askdelete';
import { sameProjectStill } from './projectturn';
import type { WorkPerson } from './workdata';
import { knownPeople, personOf } from './work';
import type { ChatQuote } from './chatdata';
import { canDelete, ChatHistory, chatOf, deleteMessage, EVERYONE, isMineMsg, newMessage, ownsProject, reportId, sendMessage, weekStart, weeklyDue, isoWeek } from './chat';
import { ChatView, CHAT_KEYS } from './chatview';
import { badgeCount, baseline, isUnread, kindText, notificationsOf, readAll, readUpTo, toPopUp, type MuteLevel, type Notif, type ProjState } from './notify';
import { NotifyView } from './notifyview';
import { firestoreBackend, NOTIFY_PREFIX, NotifyStore, OPENED_KEY } from './cloud/notifysync';
import { personKey, readOwn, writeOwn } from './accountkeys';
import { onAccountChange } from './local/db';
import {
  DAILY_KEY,
  measureDaily,
  parseDaily,
  parseReminder,
  parseReminderState,
  parseSnaps,
  rebaseDaily,
  REMINDER_KEY,
  REMINDER_STATE_KEY,
  reminderDue,
  reminderShown,
  reminderSnoozed,
  reminderText,
  reportText,
  SNAP_KEY,
  wordsToday,
  type DailyLog,
  type ReminderPrefs,
  type Snap,
} from './progress';
import { ProgressView } from './progressview';
import { HISTORY_KEY } from './sprintview';
import { parseHistory } from './sprint';

export interface ChatAppHost {
  /** This build has no cloud (#668). */
  noCloud?: boolean;
  project(): Project;
  /** Why nothing may be changed now (read-only, a reader of a shared project …), else null. */
  readOnly(): string | null;
  /** The account signed in now. */
  user(): { uid: string } | null;
  /** A colleague's shared project is open (this account is not its owner – #563). */
  guest?(): boolean;
  /** People connected to the shared project now. */
  peers(): WorkPerson[];
  /** The project's data changed: saved, sent. */
  changed(): void;
  /** Records a step of the editor's Zpět / Znovu (the project option of the weekly report). */
  recordSide(side: StepSide): void;
  notice(text: string): void;
  prompt(title: string, label: string, value: string, ok: string): Promise<string | null>;
  /** What the open project is known by (projectkey.ts). */
  ids(): ProjectIds;
  openNote(id: string): void;
  openCard(id: string): void;
  openTasks(): void;
  startSprint(): void;
  /** The script's numbers now. */
  numbers(): { pages: number; scenes: number; words: number };
}

/** How long „Označit vše jako přečtené“ waits before uploading (its Zpět is offered 10 s). */
export const UNDO_READ_MS = 12_000;
/** Nothing to mark or mute: the project has no key (not saved, not shared). */
export const NO_KEY = 'Projekt ještě není uložený – oznámení půjde označit a ztlumit po uložení.';
/** A shared project with no colleague's change since opening: the weekly report waits at most this long. */
export const SHARED_WAIT_MS = 120_000;
export const UNDO_SKIPPED = 'Zprávu mezitím změnil kolega (nebo ji z historie vytlačily novější) – zůstala beze změny.';

function readJson(k: string): unknown {
  try {
    const raw = readOwn(k);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
/** Storage full or unavailable: applies until the app closes. */
const writeJson = (k: string, v: unknown): boolean => writeOwn(k, JSON.stringify(v));

export class ChatApp {
  readonly chat: ChatView;
  readonly center: NotifyView;
  readonly progress: ProgressView;
  readonly store: NotifyStore;
  /** Whose marks are shown (`store.turn`). */
  private shownFor = 0;
  readonly history = new ChatHistory();
  private list: Notif[] = [];
  private known = new Set<string>();
  private listFor: Project | null = null;
  /** The key the open project had until now (`guest` = as a colleague's project), for whose marks (`store.turn`). */
  private keyed: { p: Project; k: string; guest: boolean; turn: number } | null = null;
  private timer = 0;
  private openedTimer = 0;
  /** The words written per day, of the person now (`dailyKey`) – read through `daily`. */
  private dailyLog: DailyLog;
  private dailyKey: string;
  private dailyTimer = 0;
  /** The shared project's state has been shown since it was opened (the weekly report waits for it). */
  private sharedShown = false;
  private openedAt = Date.now();
  private reminderBar: HTMLElement | null = null;

  constructor(private host: ChatAppHost) {
    this.dailyKey = personKey(DAILY_KEY);
    this.dailyLog = parseDaily(readJson(this.dailyKey));
    this.store = new NotifyStore(firestoreBackend(() => host.user()), () => (this.accountChanged() ? undefined : this.update(true)));
    this.chat = new ChatView({
      messages: () => chatOf(host.project()),
      writeBlocked: () => this.blocked(),
      mine: (m) => isMineMsg(m, this.me()),
      canDelete: (m) => canDelete(m, this.me(), this.isOwner()),
      names: () => this.names(),
      send: (t, q) => this.send(t, q),
      remove: (id) => this.remove(id),
      undo: () => this.undo(),
      redo: () => this.redo(),
      seen: () => this.seenChat(),
      closed: () => this.paintBadges(),
    });
    this.center = new NotifyView({
      noCloud: host.noCloud,
      list: () => this.list,
      unread: (n) => isUnread(n, this.state(), this.store.opened),
      mute: () => this.state()?.m ?? 'all',
      setMute: (m) => this.setMute(m),
      blocked: () => (this.key() ? null : NO_KEY),
      readAll: () => this.readAll(),
      open: (n) => this.openNotif(n),
      progress: () => this.progress.open(),
    });
    this.progress = new ProgressView({
      report: (from, to) => this.reportFor(from, to, true),
      reported: () => this.snapNow(),
      copy: async (t) => {
        try {
          await navigator.clipboard.writeText(t);
          return true;
        } catch {
          return false;
        }
      },
      sendToChat: (t) => this.send(t, null),
      chatBlocked: () => this.blocked(),
      weekly: () => !!host.project().chatOpts?.weekly,
      setWeekly: (on) => this.setWeekly(on),
      reminder: () => parseReminder(readJson(REMINDER_KEY)),
      setReminder: (r) => writeJson(REMINDER_KEY, parseReminder(r)),
      wordsToday: () => wordsToday(this.daily, Date.now()),
      say: (t) => host.notice(t),
    });
    document.getElementById('btn-chat')?.addEventListener('click', () => this.chat.toggle());
    const bell = document.getElementById('btn-notify');
    if (bell) bell.addEventListener('click', () => this.center.toggle(bell));
    window.addEventListener('storage', (e) => {
      const key = e.key;
      if (!key?.startsWith(NOTIFY_PREFIX)) return;
      if (!key.startsWith(OPENED_KEY)) return this.store.reloadLocal(key);
      // Opened one by one, maybe hundreds in a row (the chat shown there): taken over at once.
      window.clearTimeout(this.openedTimer);
      this.openedTimer = window.setTimeout(() => this.store.reloadLocal(key), 100);
    });
    onAccountChange(() => void this.accountChanged());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.store.flush();
      else void this.store.tick();
    });
    window.addEventListener('pagehide', () => void this.store.flush());
    window.setInterval(() => this.tick(), 60_000);
    window.setTimeout(() => this.tick(), 5000);
    this.registerCommands();
  }

  // ------------------------------------------------------------------ who

  /** Me: the author's name and, when signed in, the account (as the assignments – D-174). */
  me(): WorkPerson | null {
    return personOf(getAuthor(), this.host.user()?.uid ?? null);
  }

  /** The project's owner (moderates the chat – D-182 Q2): the account that shares it; a project not shared is the user's own. */
  isOwner(): boolean {
    return ownsProject(this.host.project().share, this.host.user()?.uid ?? null, !!this.host.guest?.());
  }

  private names(): string[] {
    const p = this.host.project();
    const me = this.me();
    // The authors of the newest 200 messages (enough to mention; the whole history would make each redraw slow).
    const authors = chatOf(p)
      .slice(-200)
      .map((m) => ({ n: m.a, ...(m.u ? { u: m.u } : {}) }));
    const people = knownPeople(p, me, [this.host.peers(), authors]);
    const mine = me?.n.toLocaleLowerCase('cs');
    // @všichni last: everyone (D-182).
    return [...new Set([...people.map((x) => x.n).filter((n) => n && n.toLocaleLowerCase('cs') !== mine), EVERYONE[0]])];
  }

  /** Why the chat can't be written now (D-182 Q1: the owner and whoever may edit; a reader only reads), else null. */
  blocked(): string | null {
    return this.host.readOnly();
  }

  private async ensureMe(): Promise<WorkPerson | null> {
    const me = this.me();
    if (me) return me;
    const who = authorSlot();
    const n = await this.host.prompt('Vaše jméno (uvidí ho tým u zpráv)', 'Jméno', '', 'Použít');
    if (!n) return null;
    if (who !== authorSlot()) return this.ensureMe(); // another account signed in while asked: its own name
    if (!giveAuthor(n)) this.host.notice('Jméno se na tomto zařízení nepodařilo uložit – platí do zavření aplikace.');
    return this.me();
  }

  // ------------------------------------------------------------------ the chat

  private async send(text: string, quote: ChatQuote | null, kind?: 'report', id = uid()): Promise<boolean> {
    const why = this.blocked();
    if (why) {
      this.host.notice(why);
      return false;
    }
    const here = holdsHere((t) => this.host.notice(t));
    const me = await this.ensureMe();
    // (the name was asked for: another project opened meanwhile gets nothing of this one)
    if (!me || !here()) return false;
    const now = this.blocked(); // (the same project loaded again meanwhile, read-only – #767)
    if (now) {
      this.host.notice(now);
      return false;
    }
    const m = newMessage(me, text, Date.now(), id, quote, kind);
    if (!m) return false;
    const step = sendMessage(this.host.project(), m);
    if (!kind) this.history.record(step);
    this.changedChat();
    return true;
  }

  private remove(id: string) {
    const why = this.blocked();
    if (why) return this.host.notice(why);
    const p = this.host.project();
    const m = chatOf(p).find((x) => x.id === id);
    if (!m || !canDelete(m, this.me(), this.isOwner())) return;
    const step = deleteMessage(p, id);
    if (!step) return;
    this.history.record(step);
    this.changedChat();
    this.host.notice(`Zpráva smazána – vrátíte ji ${CHAT_KEYS.undo} v chatu.`);
  }

  undo() {
    if (this.blocked()) return this.host.notice(this.blocked()!);
    const r = this.history.undo(this.host.project());
    if (r === null) return this.host.notice('V chatu není co vrátit.');
    if (r === 'skipped') this.host.notice(UNDO_SKIPPED);
    else this.changedChat();
  }

  redo() {
    if (this.blocked()) return this.host.notice(this.blocked()!);
    const r = this.history.redo(this.host.project());
    if (r === null) return this.host.notice('V chatu není co zopakovat.');
    if (r === 'skipped') this.host.notice(UNDO_SKIPPED);
    else this.changedChat();
  }

  private changedChat() {
    this.host.changed();
    this.chat.refresh();
    this.update(true);
  }

  /** The weekly report switched on / off: a project option, one step of the editor's Zpět / Znovu. */
  private setWeekly(on: boolean) {
    const why = this.blocked();
    if (why) return this.host.notice(why);
    const p = this.host.project();
    const was = !!p.chatOpts?.weekly;
    if (was === on) return;
    const apply = (v: boolean) => {
      const q = this.host.project();
      if (v) q.chatOpts = { weekly: true };
      else delete q.chatOpts;
      this.host.changed();
      this.progress.refresh();
    };
    apply(on);
    this.host.recordSide({ undo: () => apply(was), redo: () => apply(on) });
    this.host.notice(on ? 'Přehled se bude jednou týdně posílat do chatu (vrátí Zpět v Editoru).' : 'Týdenní přehled do chatu je vypnutý.');
    this.weekly();
  }

  // ------------------------------------------------------------------ notifications

  private key(): string | null {
    const ids = this.host.ids();
    // A colleague's project left (disconnected, not saved as an own copy): none – its `meta.pid` may be an own copy's.
    if (!ids.share && !ids.loc && this.keyed?.guest && this.keyed.p === this.host.project()) return null;
    return notifyKeys(ids)[0] ?? null;
  }

  /**
   * The key now, with the state brought along when the own project's key changed (shared, sharing ended, an id
   * made, its file moved – #591). A colleague's project has one key, its shared id: nothing goes into it or
   * out of it (an own copy may carry the same `meta.pid` – another project).
   */
  private settledKey(): string | null {
    const p = this.host.project();
    const ids = this.host.ids();
    // Shared: never the state kept by `meta.pid` (a copy without the sharing has the same one) – what the project
    // had before it was shared here comes along as `from`, another device's through the account.
    const [k, ...older] = notifyKeys(ids.share ? { ...ids, pid: null } : ids);
    if (!k || !this.key()) return null;
    const was = this.keyed?.p === p ? this.keyed : null;
    // (While it is only being opened, the project shown is still the one before.)
    const guest = !!this.host.guest?.() && !!ids.share;
    // (Another account's marks now: what it has under the older keys comes along too – #594.)
    const turn = this.store.turn;
    if (was?.k === k && was.guest === guest && was.turn === turn) return k;
    this.keyed = { p, k, guest, turn };
    if (guest) return k;
    const from = was && !was.guest && was.k !== k ? was.k : null;
    if (from) this.store.carry(from, k, true);
    for (const x of older) this.store.carry(x, k, false);
    // The numbers of the last report too (what changed since it).
    const snaps = parseSnaps(readJson(personKey(SNAP_KEY)));
    const old = [from, ...older].find((x) => x && snaps[x]);
    if (old && !snaps[k]) writeJson(personKey(SNAP_KEY), parseSnaps({ ...snaps, [k]: snaps[old] }));
    return k;
  }

  /** The project may be known by another key now (shared, sharing ended, a colleague's project shown): the state goes along, redrawn. */
  keyChanged() {
    const was = this.keyed?.p === this.host.project() ? this.keyed.k : null;
    if (this.settledKey() !== was) this.refresh();
  }

  /** The open project's file moved from `loc` (renamed): the state went along – a new project there starts anew. */
  moved(loc: string) {
    this.settledKey();
    const old = notifyKeys({ pid: null, share: null, loc })[0];
    if (old.startsWith('l:') && !notifyKeys(this.host.ids()).includes(old)) this.store.drop(old);
  }

  /**
   * Another account's marks apply now (#594): the counts at once, „Vrátit“ of the previous account's reading goes,
   * and nothing pops up as new (it only wasn't theirs until now). false = the same account's as shown.
   */
  private accountChanged(): boolean {
    const now = this.store.turn;
    if (now === this.shownFor) return false;
    this.shownFor = now;
    this.center.forgetUndo();
    this.listFor = null;
    this.list = notificationsOf(this.host.project(), this.me()); // (the own messages are another person's now)
    this.paintBadges();
    this.center.refresh();
    this.refresh();
    return true;
  }

  private state(): ProjState | undefined {
    const k = this.key();
    return k ? this.store.get(k) : undefined;
  }

  private setMute(m: MuteLevel) {
    const k = this.settledKey();
    if (!k) {
      this.host.notice(NO_KEY);
      return this.center.refresh(); // the choice goes back to what applies
    }
    const s = this.store.get(k) ?? baseline(Date.now());
    this.store.set(k, { ...s, m, t: Date.now() });
    this.update(false);
  }

  private readAll(): (() => void) | null {
    const still = sameProjectStill();
    const k = this.settledKey();
    if (!k) return null;
    const turn = this.store.turn;
    const before = this.store.get(k);
    const guest = !!this.host.guest?.();
    if (!this.list.some((n) => isUnread(n, before, this.store.opened))) return null;
    const now = Date.now();
    // Notifications from a clock ahead: opened one by one (the read mark never goes past now).
    for (const n of this.list) if (n.at > now) this.store.markOpened(n.id);
    this.store.set(k, readAll(before, now));
    // Not uploaded while Zpět may still lower the mark (a merge never lowers it).
    this.store.hold(UNDO_READ_MS);
    this.update(false);
    return () => {
      // Another account signed in meanwhile: not its reading to take back (#594).
      if (this.store.turn !== turn) return this.update(false);
      // The own project may have got another key meanwhile (it was just shared): the marks went there. Never from
      // or into a colleague's project (left meanwhile: its marks stay under its own key).
      const own = still() && !guest && !this.host.guest?.();
      const to = (own ? this.settledKey() : null) ?? k;
      if (before) this.store.undoTo(to, { ...before, t: Date.now() });
      this.update(false);
    };
  }

  /** The command (menu, palette): what happened is said – also why nothing can be marked. */
  private readAllSaid() {
    this.host.notice(!this.key() ? NO_KEY : this.readAll() ? 'Oznámení jsou přečtená.' : 'Žádná nepřečtená oznámení.');
  }

  private openNotif(n: Notif) {
    this.store.markOpened(n.id);
    this.advanceRead();
    this.update(false);
    if (n.target.k === 'chat') this.chat.reveal(n.target.id);
    else if (n.target.k === 'note') this.host.openNote(n.target.id);
    else if (n.target.k === 'beat') this.host.openCard(n.target.id);
    else this.host.openTasks();
  }

  /** The chat panel shows the messages: the chat's notifications are read (on this device, one by one). */
  private seenChat() {
    const s = this.state();
    for (const n of this.list) if (n.target.k === 'chat' && isUnread(n, s, this.store.opened)) this.store.markOpened(n.id);
    this.advanceRead();
    this.paintBadges();
    this.center.refresh();
  }

  /** What is read one by one, with nothing unread before it, moves the read mark – so the other devices know too. */
  private advanceRead() {
    const k = this.settledKey();
    const s = this.state();
    if (!k || !s) return;
    const now = Date.now();
    const r = readUpTo(this.list, s, this.store.opened, now);
    if (r !== null) this.store.set(k, { ...s, r, t: now });
  }

  /** The project's data changed (an edit, a collaborator's change, another project): redrawn soon (at most every 300 ms). */
  refresh() {
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.update(true);
      this.chat.refresh();
      this.progress.refresh();
    }, 300);
  }

  /** A project was opened: its chat, history and notifications start fresh. `same` = the same one again: the message being written stays. */
  projectChanged(same = false) {
    this.history.clear();
    if (!same) this.chat.reset();
    this.sharedShown = false;
    this.openedAt = Date.now();
    this.listFor = null;
    this.refresh();
  }

  /** The shared project's state was shown (a collaborator's change, the first read). */
  remoteApplied() {
    this.sharedShown = true;
    this.refresh();
  }

  private update(popUps: boolean) {
    const p = this.host.project();
    const list = notificationsOf(p, this.me());
    const k = this.settledKey();
    if (k) this.store.ensure(k, baseline(Date.now()));
    const s = k ? this.store.get(k) : undefined;
    // New ones (not when the project was just opened – those were there before): a message for the personal ones.
    if (popUps && this.listFor === p) {
      const fresh = toPopUp(list, s, this.store.opened, this.known);
      const show = fresh.filter((n) => !(n.target.k === 'chat' && this.chat.isOpen && document.hasFocus()));
      if (show.length === 1) this.host.notice(`${show[0].who || 'Někdo'} ${kindText(show[0])}: „${show[0].text}“`);
      else if (show.length > 1) this.host.notice(`Nová oznámení: ${show.length} (zvoneček v horní liště).`);
    }
    this.listFor = p;
    this.known = new Set(list.map((n) => n.id));
    this.list = list;
    if (this.chat.isOpen && document.hasFocus()) {
      for (const n of list) if (n.target.k === 'chat' && isUnread(n, s, this.store.opened)) this.store.markOpened(n.id);
      this.advanceRead();
    }
    this.paintBadges();
    this.center.refresh();
  }

  private paintBadges() {
    const s = this.state();
    const n = badgeCount(this.list, s, this.store.opened);
    const chatN = badgeCount(this.list.filter((x) => x.target.k === 'chat'), s, this.store.opened);
    const paint = (btnId: string, countId: string, count: number, label: string) => {
      const b = document.getElementById(btnId);
      const c = document.getElementById(countId);
      if (c) {
        c.hidden = !count;
        c.textContent = count > 99 ? '99+' : String(count);
      }
      b?.setAttribute('aria-label', count ? `${label} – nepřečtené: ${count}` : label);
    };
    paint('btn-notify', 'notify-count', n, 'Oznámení');
    paint('btn-chat', 'chat-count', chatN, 'Chat projektu');
    document.getElementById('btn-chat')?.setAttribute('aria-pressed', String(this.chat.isOpen));
  }

  // ------------------------------------------------------------------ progress, the weekly report, the reminder

  private snapNow(): void {
    const k = this.settledKey();
    if (!k) return;
    const snaps = parseSnaps(readJson(personKey(SNAP_KEY)));
    snaps[k] = this.snap();
    writeJson(personKey(SNAP_KEY), parseSnaps(snaps));
  }

  private snap(): Snap {
    const n = this.host.numbers();
    return { at: Date.now(), pages: n.pages, scenes: n.scenes, words: n.words, open: this.host.project().notes.filter((x) => !x.resolved).length };
  }

  private reportFor(from: number, to: number, mine: boolean): string {
    const p = this.host.project();
    const k = this.settledKey();
    const prev = mine && k ? parseSnaps(readJson(personKey(SNAP_KEY)))[k] : undefined;
    return reportText({
      title: p.meta.title,
      from,
      to,
      now: this.snap(),
      ...(prev ? { prev } : {}),
      ...(mine ? { mine: { daily: this.daily, sprints: parseHistory(readOwn(personKey(HISTORY_KEY))) } } : {}),
      project: p,
    });
  }

  /** Another person's words from now on (#606): what the previous one wrote is stored under them first. */
  private get daily(): DailyLog {
    const key = personKey(DAILY_KEY);
    if (key !== this.dailyKey) {
      window.clearTimeout(this.dailyTimer);
      if (this.dailyTimer) writeJson(this.dailyKey, { days: this.dailyLog.days });
      this.dailyTimer = 0;
      this.dailyKey = key;
      this.dailyLog = parseDaily(readJson(key));
    }
    return this.dailyLog;
  }

  private set daily(log: DailyLog) {
    this.dailyLog = log;
  }

  /** The numbers of the open project (the app's refresh): counted into today's words. */
  measure(m: { key: string; words: number }) {
    const next = measureDaily(this.daily, m, Date.now());
    if (next === this.daily) return;
    this.daily = next;
    if (!this.dailyTimer) {
      this.dailyTimer = window.setTimeout(() => {
        this.dailyTimer = 0;
        writeJson(this.dailyKey, { days: this.dailyLog.days });
      }, 2000);
    }
  }

  /** A collaborator's changes (a merge, a version) are about to be applied: not counted as my writing. */
  remote() {
    this.daily = rebaseDaily(this.daily);
  }

  private tick() {
    void this.store.tick();
    this.weekly();
    this.reminder();
  }

  /** This week's report into the chat, when the team switched it on and nobody sent it yet (D-182 Q4). */
  private weekly() {
    const p = this.host.project();
    const id = weeklyDue(p, Date.now());
    if (!id || this.blocked() || !this.me()) return;
    // A shared project: once its shared state is shown (someone may have sent – or deleted – it already); when no
    // colleague's change comes, after SHARED_WAIT_MS (the fixed id keeps it one message anyway).
    if (this.host.ids().share && !this.sharedShown && Date.now() - this.openedAt < SHARED_WAIT_MS) return;
    if (Date.now() - this.openedAt < 10_000) return;
    const start = weekStart(Date.now());
    const text = `Týdenní přehled (${isoWeek(start - 86400000).replace('-W', ', týden ')})\n${this.reportFor(start - 7 * 86400000, start - 1, false)}`;
    void this.send(text, null, 'report', reportId(isoWeek(Date.now())));
  }

  private reminder() {
    const prefs: ReminderPrefs = parseReminder(readJson(REMINDER_KEY));
    if (!prefs.on) return;
    const now = Date.now();
    const state = parseReminderState(readJson(REMINDER_STATE_KEY));
    const written = wordsToday(this.daily, now);
    if (!reminderDue(now, prefs, state, written)) return;
    writeJson(REMINDER_STATE_KEY, reminderShown(now));
    this.showReminder(reminderText(written, prefs.goal));
  }

  private showReminder(text: string) {
    this.reminderBar?.remove();
    const bar = (this.reminderBar = document.createElement('div'));
    bar.className = 'reminder-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Připomínka psaní');
    const p = document.createElement('span');
    p.textContent = text;
    const btn = (label: string, fn: () => void, cls = 'btn') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', () => {
        bar.remove();
        this.reminderBar = null;
        fn();
      });
      return b;
    };
    bar.append(
      p,
      btn('Spustit sprint', () => this.host.startSprint(), 'btn primary'),
      btn('Odložit o hodinu', () => writeJson(REMINDER_STATE_KEY, reminderSnoozed(Date.now()))),
      btn('Zavřít', () => undefined),
    );
    document.body.append(bar);
    announce(text);
  }

  // ------------------------------------------------------------------ menus and the palette

  /** Soubor › Chat a oznámení. */
  menu(): MenuItem[] {
    return [
      { label: 'Chat', action: () => this.chat.open() },
      { label: 'Oznámení', action: () => this.openCenter() },
      { label: 'Označit všechna oznámení jako přečtená', action: () => this.readAllSaid() },
      { label: 'Přehled postupu a připomínky psaní…', action: () => this.progress.open() },
    ];
  }

  private openCenter() {
    const bell = document.getElementById('btn-notify');
    if (bell && bell.offsetParent) this.center.open(bell);
  }

  private registerCommands() {
    registerCommands([
      { id: 'chat.open', label: 'Chat projektu', group: 'Spolupráce', keywords: 'zprávy konverzace message chat tým', run: () => this.chat.open() },
      { id: 'notify.open', label: 'Oznámení', group: 'Spolupráce', keywords: 'zvoneček notifikace zmínky odpovědi notifications', run: () => this.openCenter() },
      { id: 'notify.readAll', label: 'Označit všechna oznámení jako přečtená', group: 'Spolupráce', keywords: 'přečteno notifikace', run: () => this.readAllSaid() },
      { id: 'progress.open', label: 'Přehled postupu a připomínky psaní', group: 'Spolupráce', keywords: 'report pokrok statistika připomínka reminder', run: () => this.progress.open() },
      { id: 'chat.reply', label: 'Chat: odpovědět na vybranou zprávu', group: 'Spolupráce', keys: CHAT_KEYS.reply, keywords: 'citovat reply', enabled: () => !this.blocked(), run: () => this.chat.replyCurrent() },
      { id: 'chat.delete', label: 'Chat: smazat vybranou zprávu', group: 'Spolupráce', keys: CHAT_KEYS.del, keywords: 'odstranit delete', enabled: () => !this.blocked(), run: () => this.chat.deleteCurrent() },
      { id: 'chat.undo', label: 'Chat: Zpět', group: 'Spolupráce', keys: `${CHAT_KEYS.undo} (v chatu)`, keywords: 'vrátit undo', enabled: () => this.history.canUndo, run: () => this.undo() },
      { id: 'chat.redo', label: 'Chat: Znovu', group: 'Spolupráce', keys: `${CHAT_KEYS.redo} (v chatu)`, keywords: 'zopakovat redo', enabled: () => this.history.canRedo, run: () => this.redo() },
    ]);
  }
}
