/**
 * What the local copy of a shared document lacked when a window was hidden or closed (#742, D-264), for an account, a
 * project and a window. In localStorage: only that is surely written in the last step of a page – a reload cancels a write
 * to the database asked for in it, too. What is too big for it goes to the database at least.
 */
import { db, putDocNow } from '../local/db';
import { lockBusFrom } from '../local/projectlock';

export interface Tail {
  key: string;
  state: Uint8Array;
  /** The stored copies it goes on from: the one last known, and the one being written then. */
  bases: string[];
  at: number;
  /** The document's client in that window: its edits are this device's. */
  client?: number;
  /** Other clients in it that are this device's too (windows it took over from, #788). */
  mine?: number[];
  /** Some of it is not in the queue: only such a one is taken over by a running window. Not told (an earlier version's) = it may be. */
  unqueued?: boolean;
  /** Only what the copy lacks: the whole was too big, and may not have got into the database (`putTail`). */
  part?: boolean;
}
/** What is kept beside its state. */
const infoOf = ({ bases, client, mine, unqueued, part }: Tail) => ({ bases, client, mine, unqueued, part });

export const prefixOf = (uid: string, pid: string) => `ytail:${uid}:${pid}:`;
export const tailKey = (uid: string, pid: string, win: string) => prefixOf(uid, pid) + win;
/** The key in localStorage. */
const LS = 'aidraft.';
/**
 * Each one there has the time in its key (#807): localStorage has no transactions – another window may write a newer one
 * between the read and the removal of `dropTails`, and that one can't be removed by the key of the one read.
 */
const sureKey = (key: string, at: number) => `${LS}${key}@${at}`;
/** The window's key of one in localStorage (`stored`); an earlier version's has no time in it. */
const plain = (k: string) => k.replace(/@\d+$/, '');
/** Longer (characters) only in the database: localStorage holds the windows' backups too. */
export const TAIL_MAX = 300_000;

/** Who wants to know that another window may have left one (#788): its key; null = the user came back to this window. */
const listeners = new Set<(key: string | null) => void>();
export function onTails(fn: (key: string | null) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
const tell = (key: string | null) => [...listeners].forEach((fn) => fn(key));
// (No event tells of one in the database, and one from localStorage may be missed: the window says so itself, too.)
const bus = lockBusFrom('aidraft-tails');
bus?.listen((m) => typeof m === 'string' && tell(m));
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => e.key?.startsWith(`${LS}ytail:`) && tell(plain(e.key.slice(LS.length))));
  window.addEventListener('focus', () => tell(null));
}

/**
 * Written in this very step; false = nowhere, 'asked' = the database was only asked for it (it may fail yet).
 * `less`: what the copy lacks alone – kept where it surely stays when the whole is too big for that (the rest is in
 * the copy; only the other windows need it).
 */
export function putTail(t: Tail, less?: Uint8Array): 'there' | 'asked' | false {
  const sure = keepSure(t);
  const part = !sure && !!less && keepSure({ ...t, state: less, part: true });
  const asked = !sure && putDocNow({ key: t.key, state: t.state, info: infoOf(t), updatedAt: t.at });
  try {
    if (sure || asked) bus?.post(t.key);
  } catch {
    /* found when the user comes to the other window */
  }
  return sure || part ? 'there' : asked && 'asked';
}

function keepSure(t: Tail): boolean {
  try {
    // (An older one stays until this one is there: the newest is read.)
    if (t.state.length * 1.34 < TAIL_MAX) {
      let s = '';
      for (let i = 0; i < t.state.length; i += 8192) s += String.fromCharCode(...t.state.subarray(i, i + 8192));
      const value = JSON.stringify({ state: btoa(s), at: t.at, ...infoOf(t) });
      const older = stored(t.key).filter((k) => plain(k) === t.key && k !== `${t.key}@${t.at}`);
      try {
        localStorage.setItem(sureKey(t.key, t.at), value);
      } catch (e) {
        // (No room for both: in the place of the older one.)
        if (!older.length) throw e;
        localStorage.setItem(LS + older.pop()!, value);
      }
      for (const k of older) localStorage.removeItem(LS + k);
      return true;
    }
  } catch {
    /* no room */
  }
  return false;
}

function stored(prefix: string): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => k.startsWith(LS + prefix)).map((k) => k.slice(LS.length));
  } catch {
    return [];
  }
}

/** Those of the account's windows, the oldest first. Read before the copy: a window removes its own once the copy has it. */
export async function readTails(uid: string, pid: string): Promise<Tail[]> {
  const prefix = prefixOf(uid, pid);
  const out = new Map<string, Tail>();
  for (const k of stored(prefix)) {
    try {
      const key = plain(k);
      const v = JSON.parse(localStorage.getItem(LS + k)!) as Omit<Tail, 'state'> & { state: string };
      if ((out.get(key)?.at ?? -1) <= v.at) out.set(key, { ...infoOf(v as never), key, state: Uint8Array.from(atob(v.state), (c) => c.charCodeAt(0)), at: v.at });
    } catch {
      /* unreadable */
    }
  }
  for (const r of await db.docs.where('key').startsWith(prefix).toArray().catch(() => [])) {
    const had = out.get(r.key);
    const info = r.info as Partial<Tail> | undefined;
    // (Of the same moment: the one here is the whole, `putTail`.)
    if (r.state && !(had && had.at > r.updatedAt)) out.set(r.key, { ...infoOf({ bases: [], ...info } as never), key: r.key, state: r.state, at: r.updatedAt });
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

/** Those the copy has – never what their window (still running) has written there since. */
export async function dropTails(tails: readonly Pick<Tail, 'key' | 'at'>[]) {
  for (const { key, at } of tails) {
    for (const k of stored(key).filter((x) => plain(x) === key)) {
      try {
        const v = localStorage.getItem(LS + k);
        if (v && !((JSON.parse(v) as { at: number }).at > at)) localStorage.removeItem(LS + k);
      } catch {
        /* not available, unreadable */
      }
    }
  }
  await db
    .transaction('rw', db.docs, async () => {
      for (const { key, at } of tails) if (((await db.docs.get(key))?.updatedAt ?? Infinity) <= at) await db.docs.delete(key);
    })
    .catch(() => undefined);
}

/** All of the account's for the project (the sharing ended, the copy is dropped). */
export async function forgetTails(uid: string, pid: string) {
  const prefix = prefixOf(uid, pid);
  const keys = [...stored(prefix).map(plain), ...((await db.docs.where('key').startsWith(prefix).primaryKeys().catch(() => [])) as string[])];
  await dropTails(keys.map((key) => ({ key, at: Infinity })));
}
