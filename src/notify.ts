/**
 * The notification centre (#357, D-182) – pure logic. Notifications are not stored anywhere: they are derived
 * from the open project's data (chat, ScriptNotes and their replies, comments on cards, tasks) – nothing is
 * written for them. Only in the app: no e-mail, push or system notifications (the owner's decision).
 *
 * What is stored is when a project was read up to (`r`), how it is muted (`m`) and when that was last changed
 * by the user (`t`) – per project, on the device and (signed in) on the account's own document in Firestore
 * (D-182 Q3, notifysync.ts). Merged per project: `r` never goes back (the later one), the mute of the later
 * change; a baseline (`t` 0 – the first time a device sees a project, everything before it counts as read)
 * never wins over a real state.
 */
import { chatOf, isMineMsg, mentionsMe } from './chat';
import type { ChatMessage } from './chatdata';
import type { Project } from './types';
import type { WorkPerson } from './workdata';
import { samePerson } from './work';

export type NotifyKind = 'chat' | 'mention' | 'reply' | 'note' | 'comment' | 'task';
export type NotifyTarget = { k: 'chat' | 'note' | 'beat' | 'task'; id: string };

export interface Notif {
  /** Stable: the same item gives the same id on every device. */
  id: string;
  kind: NotifyKind;
  /** When it happened (Unix ms). */
  at: number;
  who: string;
  /** The beginning of the text (one line). */
  text: string;
  target: NotifyTarget;
}

/** Mentions and replies (and tasks given to me): the tab „Zmínky a odpovědi“. */
export const isPersonal = (n: Pick<Notif, 'kind'>): boolean => n.kind === 'mention' || n.kind === 'reply' || n.kind === 'task';

/** What makes the bell count and a message pop up: all, only mentions and replies, nothing. */
export type MuteLevel = 'all' | 'mine' | 'none';
export const MUTE_LABELS: Record<MuteLevel, string> = { all: 'Na vše', mine: 'Jen zmínky a odpovědi', none: 'Ztlumeno' };

export const NOTIF_MAX = 300;
const LINE_MAX = 140;

const line = (s: string): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1)}…` : one;
};
const time = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
};
const byName = (n: string): WorkPerson => ({ n });

/** The notifications of a project for `me`, newest first (at most NOTIF_MAX). Nothing by me; without a name of mine, mentions can't be told. */
export function notificationsOf(p: Project, me: WorkPerson | null): Notif[] {
  const out: Notif[] = [];
  const mine = (n: string) => !!me && samePerson(byName(n), me);
  // The chat: mine quoted = a reply, a mention of me, else a message.
  const msgs = chatOf(p);
  const byId = new Map<string, ChatMessage>(msgs.map((m) => [m.id, m]));
  for (const m of msgs) {
    if (m.del || isMineMsg(m, me)) continue;
    const quoted = m.q ? byId.get(m.q.id) : undefined;
    const kind: NotifyKind = mentionsMe(m.t, me) ? 'mention' : quoted && isMineMsg(quoted, me) ? 'reply' : 'chat';
    out.push({ id: `c:${m.id}`, kind, at: m.at, who: m.a, text: line(m.t), target: { k: 'chat', id: m.id } });
  }
  // ScriptNotes and their replies: a reply in a thread I wrote in is a reply to me.
  for (const n of p.notes) {
    const by = (a: string) => !mine(a);
    if (by(n.author)) out.push({ id: `n:${n.id}`, kind: mentionsMe(n.text, me) ? 'mention' : 'note', at: time(n.created), who: n.author, text: line(n.text || n.quote), target: { k: 'note', id: n.id } });
    let inThread = mine(n.author);
    for (const r of n.replies) {
      if (mine(r.author)) {
        inThread = true;
        continue;
      }
      const kind: NotifyKind = mentionsMe(r.text, me) ? 'mention' : inThread ? 'reply' : 'comment';
      out.push({ id: `r:${n.id}:${r.id}`, kind, at: time(r.created), who: r.author, text: line(r.text), target: { k: 'note', id: n.id } });
    }
  }
  // Comments on Beat Board cards: as replies in a thread.
  for (const b of p.beatBoard.beats) {
    let inThread = false;
    for (const c of b.comments) {
      if (mine(c.author)) {
        inThread = true;
        continue;
      }
      const kind: NotifyKind = mentionsMe(c.text, me) ? 'mention' : inThread ? 'reply' : 'comment';
      out.push({ id: `b:${b.id}:${c.id}`, kind, at: time(c.created), who: c.author, text: line(c.text), target: { k: 'beat', id: b.id } });
    }
  }
  // Tasks given to me by someone else (D-174), open ones.
  for (const t of p.work?.tasks ?? []) {
    if (t.done || !me || !t.a || !samePerson(t.a, me) || (t.by && mine(t.by))) continue;
    out.push({ id: `t:${t.id}`, kind: 'task', at: time(t.created), who: t.by ?? '', text: line(t.text), target: { k: 'task', id: t.id } });
  }
  out.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return out.slice(0, NOTIF_MAX);
}

// ------------------------------------------------------------------ the state of a project

export interface ProjState {
  /** Read up to (Unix ms): everything at or before it is read. */
  r: number;
  m: MuteLevel;
  /** When the user last changed it (Unix ms); 0 = a baseline of this device (never synchronised, never wins). */
  t: number;
}
export type NotifyState = Record<string, ProjState>;

/** Projects remembered (the oldest changes dropped). */
export const STATE_MAX = 500;
const MAX_TIME = 8.64e15;
const MUTES: readonly MuteLevel[] = ['all', 'mine', 'none'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const okTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_TIME;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
/** A key of a project: `p:` its own id, `s:` a shared project, `d:` a Drive file, `l:` a file on this device. */
const KEY_RE = /^[psdl]:.{1,600}$/s;

/** A stored or downloaded state (anything may be there): the valid entries, at most STATE_MAX (the newest changes). */
export function cleanState(v: unknown): NotifyState {
  const out: NotifyState = {};
  if (!isObj(v)) return out;
  const list: [string, ProjState][] = [];
  for (const [k, x] of Object.entries(v)) {
    if (!KEY_RE.test(k) || UNSAFE.has(k) || !isObj(x) || !okTime(x.r) || !okTime(x.t)) continue;
    list.push([k, { r: Math.floor(x.r), m: MUTES.includes(x.m as MuteLevel) ? (x.m as MuteLevel) : 'all', t: Math.floor(x.t) }]);
  }
  list.sort((a, b) => b[1].t - a[1].t);
  for (const [k, x] of list.slice(0, STATE_MAX)) out[k] = x;
  return out;
}

/** One project's two states merged: a baseline loses; else read up to the later, muted as the later change. */
export function mergeProj(a: ProjState | undefined, b: ProjState | undefined): ProjState | undefined {
  if (!a || !b) return a ?? b;
  if (a.t === 0 && b.t > 0) return b;
  if (b.t === 0 && a.t > 0) return a;
  return { r: Math.max(a.r, b.r), m: b.t > a.t ? b.m : a.m, t: Math.max(a.t, b.t) };
}

export function mergeStates(a: NotifyState, b: NotifyState): NotifyState {
  const out: NotifyState = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const v = mergeProj(a[k], b[k]);
    if (v) out[k] = v;
  }
  return cleanState(out);
}

/** Whether a project's state goes to the account (its key is the same on another device; a baseline never goes). */
export const syncable = (key: string, s: ProjState): boolean => s.t > 0 && !key.startsWith('l:');

/** The part of a state that goes to the account. */
export function syncPart(s: NotifyState): NotifyState {
  const out: NotifyState = {};
  for (const [k, v] of Object.entries(s)) if (syncable(k, v)) out[k] = v;
  return out;
}

/** Whether two states have the same synchronised part (nothing to upload). */
export function sameSync(a: NotifyState, b: NotifyState): boolean {
  const x = syncPart(a);
  const y = syncPart(b);
  const kx = Object.keys(x);
  if (kx.length !== Object.keys(y).length) return false;
  return kx.every((k) => y[k] && y[k].r === x[k].r && y[k].m === x[k].m && y[k].t === x[k].t);
}

/** The key of a project: its own id (D-163), else the shared one, else where it is (a Drive file / this device's file); null = unsaved. */
export function projectKey(p: Pick<Project, 'meta' | 'share'>, pid: string | null, loc: string | null): string | null {
  if (pid) return `p:${pid}`;
  if (p.share?.pid) return `s:${p.share.pid}`;
  if (loc?.startsWith('drive:')) return `d:${loc.slice(6)}`;
  if (loc) return `l:${loc}`;
  return null;
}

/** Unread: after the read mark and not opened one by one on this device. */
export function isUnread(n: Notif, s: ProjState | undefined, opened: ReadonlySet<string>): boolean {
  return !!s && n.at > s.r && !opened.has(n.id);
}

/** What the bell counts: the unread ones the mute lets through. */
export function badgeCount(list: readonly Notif[], s: ProjState | undefined, opened: ReadonlySet<string>): number {
  if (!s || s.m === 'none') return 0;
  return list.filter((n) => isUnread(n, s, opened) && (s.m === 'all' || isPersonal(n))).length;
}

/** The newly arrived unread ones worth a message (personal, not muted): those not in `known`. */
export function toPopUp(list: readonly Notif[], s: ProjState | undefined, opened: ReadonlySet<string>, known: ReadonlySet<string>): Notif[] {
  if (!s || s.m === 'none') return [];
  return list.filter((n) => !known.has(n.id) && isPersonal(n) && isUnread(n, s, opened));
}

/**
 * All read: up to now – never later (a colleague's clock ahead must not mark the future read on every device;
 * such notifications are opened one by one instead). A changed state (`t` = now).
 */
export function readAll(s: ProjState | undefined, now: number): ProjState {
  return { r: Math.max(s?.r ?? 0, now), m: s?.m ?? 'all', t: now };
}

/**
 * How far everything is read (for the other devices): the read mark moved over the notifications opened one by
 * one on this device as long as none unread is before them (never past now). Null = no move.
 */
export function readUpTo(list: readonly Notif[], s: ProjState | undefined, opened: ReadonlySet<string>, now: number): number | null {
  if (!s) return null;
  let r = s.r;
  for (const n of list.filter((x) => x.at > s.r && x.at <= now).sort((a, b) => a.at - b.at)) {
    if (!opened.has(n.id)) break;
    r = n.at;
  }
  return r > s.r ? r : null;
}

/** The first time a device sees a project: everything before now read (no flood), a baseline. */
export const baseline = (now: number): ProjState => ({ r: now, m: 'all', t: 0 });

/** How a notification is said (Czech). */
export function kindText(n: Notif): string {
  switch (n.kind) {
    case 'mention':
      return 'vás zmínil(a)';
    case 'reply':
      return 'odpověděl(a)';
    case 'chat':
      return 'napsal(a) do chatu';
    case 'note':
      return 'přidal(a) poznámku';
    case 'comment':
      return 'přidal(a) komentář';
    case 'task':
      return 'vám přiřadil(a) úkol';
  }
}
