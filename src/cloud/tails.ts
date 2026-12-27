/**
 * What the local copy of a shared document lacked when a window was hidden or closed (#742, D-264), for an account, a
 * project and a window. In localStorage: only that is surely written in the last step of a page – a reload cancels a write
 * to the database asked for in it, too. What is too big for it goes to the database at least.
 */
import { db, deleteDocs, putDocNow } from '../local/db';

export interface Tail {
  key: string;
  state: Uint8Array;
  /** The stored copies it goes on from: the one last known, and the one being written then. */
  bases: string[];
  at: number;
}

const prefixOf = (uid: string, pid: string) => `ytail:${uid}:${pid}:`;
export const tailKey = (uid: string, pid: string, win: string) => prefixOf(uid, pid) + win;
/** The key in localStorage. */
const LS = 'aidraft.';
/** Longer (characters) only in the database: localStorage holds the windows' backups too. */
export const TAIL_MAX = 300_000;

/** Written in this very step; false = nowhere. */
export function putTail(t: Tail): boolean {
  let there = false;
  try {
    // (An older one never stays instead of a newer one.)
    localStorage.removeItem(LS + t.key);
    if (t.state.length * 1.34 < TAIL_MAX) {
      let s = '';
      for (let i = 0; i < t.state.length; i += 8192) s += String.fromCharCode(...t.state.subarray(i, i + 8192));
      localStorage.setItem(LS + t.key, JSON.stringify({ state: btoa(s), bases: t.bases, at: t.at }));
      there = true;
    }
  } catch {
    /* no room */
  }
  return there || putDocNow({ key: t.key, state: t.state, info: { bases: t.bases }, updatedAt: t.at });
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
  for (const key of stored(prefix)) {
    try {
      const v = JSON.parse(localStorage.getItem(LS + key)!) as { state: string; bases: string[]; at: number };
      out.set(key, { key, state: Uint8Array.from(atob(v.state), (c) => c.charCodeAt(0)), bases: v.bases, at: v.at });
    } catch {
      /* unreadable */
    }
  }
  for (const r of await db.docs.where('key').startsWith(prefix).toArray().catch(() => [])) {
    const had = out.get(r.key);
    if (r.state && !(had && had.at >= r.updatedAt)) out.set(r.key, { key: r.key, state: r.state, bases: (r.info as { bases?: string[] } | undefined)?.bases ?? [], at: r.updatedAt });
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

export async function dropTails(keys: readonly string[]) {
  for (const k of keys) {
    try {
      localStorage.removeItem(LS + k);
    } catch {
      /* not available */
    }
  }
  await deleteDocs(...keys);
}

/** All of the account's for the project (the sharing ended, the copy is dropped). */
export async function forgetTails(uid: string, pid: string) {
  const prefix = prefixOf(uid, pid);
  await dropTails([...stored(prefix), ...((await db.docs.where('key').startsWith(prefix).primaryKeys().catch(() => [])) as string[])]);
}
