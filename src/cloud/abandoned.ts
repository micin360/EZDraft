/**
 * Live copies whose making failed (#597, D-208): the last write may still have reached the server after the
 * wait for it ended. Remembered in the device until the server confirmed – well after any such write – that
 * nothing is there; nobody else knows their ids, so deleting them takes nothing from anyone.
 */
const PREFIX = 'aidraft.cloud.abandoned.';
/** No request of a failed attempt is still on its way after this. */
export const LATE_WRITE_MS = 10 * 60_000;

export function abandon(uid: string, pid: string) {
  try {
    localStorage.setItem(`${PREFIX}${uid}.${pid}`, String(Date.now()));
  } catch {
    /* no storage: only the removal right after the failure */
  }
}

/** The account's abandoned copies: id -> when its making failed. */
export function abandoned(uid: string): Map<string, number> {
  const out = new Map<string, number>();
  const mine = `${PREFIX}${uid}.`;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(mine)) out.set(k.slice(mine.length), Number(localStorage.getItem(k)) || 0);
    }
  } catch {
    /* no storage */
  }
  return out;
}

/** The server has nothing of it now: forgotten, unless a late write could still come. */
export function goneFromServer(uid: string, pid: string) {
  try {
    const k = `${PREFIX}${uid}.${pid}`;
    if (Date.now() - (Number(localStorage.getItem(k)) || 0) > LATE_WRITE_MS) localStorage.removeItem(k);
  } catch {
    /* no storage */
  }
}
