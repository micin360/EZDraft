/**
 * Waiting for Firestore's server (#597, D-208): nothing waits without an end or a word. The SDK itself says
 * nothing when the server refuses (the daily limit) or is silent – a read quietly gives the device's memory, a
 * plain write waits in the device's queue (and may go through much later).
 */
type Fs = typeof import('firebase/firestore');
type Query = import('firebase/firestore').Query;
export type Docs = import('firebase/firestore').QueryDocumentSnapshot[];

/** How long one request of an action may take. */
export const SERVER_WAIT_MS = 20_000;
/** A project this device has a copy of: opened from it when the server doesn't answer within this. */
export const CACHED_WAIT_MS = 6_000;
/** The lists of the Projects page are shown from the device's memory (and said so) after this. */
export const LIST_WAIT_MS = 4_000;

/** `p`, or an error when it didn't settle within `ms` („network timeout“: firestoreErrText, isNetworkError). */
export async function answered<T>(p: Promise<T>, ms = SERVER_WAIT_MS): Promise<T> {
  let timer = 0;
  try {
    return await Promise.race([p, new Promise<never>((_, no) => (timer = window.setTimeout(() => no(new Error('network timeout – the server did not answer')), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** Why a list is not the server's: no network, no answer yet (still waited for), refused (the daily limit), or another failure. */
export type ListWhy = 'offline' | 'silent' | 'refused' | 'failed';

/** Follows a list until the server answers or `signal` ends it: `told` first with what is known, then again when it is the server's (`why` null). */
export interface ListEar<T> {
  signal: AbortSignal;
  told(list: T[], why: ListWhy | null): void;
}

/** What the device remembers comes within this. */
const MEMORY_MS = 300;

const errCode = (e: unknown) => (e as { code?: unknown } | null)?.code;
const whyOf = (e: unknown): ListWhy => (errCode(e) === 'resource-exhausted' ? 'refused' : 'failed');

/**
 * Asks the server the queries and builds one list of their documents. With `ear`: never fails – after
 * LIST_WAIT_MS (or a refusal) it is what the device remembers, with the reason; the same question then waits on (it is not
 * asked again: the reads are paid once, when it is answered). Without: only the server's answer, or an error.
 * Each query is a listener ended by its first answer from the server – the same reads as getDocs.
 */
export async function askLists<T>(F: Fs, asks: { q: Query; deniedIsNone?: boolean }[], build: (docs: Docs[], fresh: boolean) => Promise<T[]>, ear?: ListEar<T>): Promise<T[]> {
  return new Promise<T[]>((resolve, reject) => {
    const docs: Docs[] = asks.map(() => []);
    const fresh = asks.map(() => false);
    const unsubs: (() => void)[] = [];
    let ended = false;
    let complete = false;
    let timer = 0;
    let turn = 0;
    let last: T[] = [];
    const stop = () => {
      ended = true;
      clearTimeout(timer);
      for (const u of unsubs) u();
    };
    const tell = async (why: ListWhy | null, error?: unknown): Promise<void> => {
      const n = ++turn;
      if (why && !ear) return reject(error);
      let list: T[] = [];
      try {
        list = await build([...docs], !why);
      } catch (e) {
        // The rest of the server's answer could not be read: not the whole list.
        if (!why && n === turn) {
          clearTimeout(timer);
          return tell(whyOf(e), e);
        }
      }
      if (n !== turn || ear?.signal.aborted) return;
      if (!why) {
        complete = true;
        clearTimeout(timer);
      }
      last = list;
      ear?.told(list, why);
      resolve(list);
    };
    let refused = false;
    let said = false;
    const failed = (e: unknown) => {
      if (ended || refused) return;
      refused = true;
      clearTimeout(timer);
      // The other lists have a moment to come from the device's memory.
      timer = window.setTimeout(() => {
        stop();
        void tell(whyOf(e), e);
      }, MEMORY_MS);
    };
    const got = (i: number, d: Docs, server: boolean) => {
      if (ended) return;
      docs[i] = d;
      fresh[i] ||= server;
      // Said already without it (the SDK was busy): shown as soon as the device remembers it.
      if (!fresh.every(Boolean)) return void (said && tell('silent'));
      ended = true;
      for (const u of unsubs) u();
      // With `ear` the timer runs on: `build` may still read something of the server.
      if (!ear) clearTimeout(timer);
      void tell(null);
    };
    if (ear?.signal.aborted) return resolve([]);
    ear?.signal.addEventListener('abort', () => {
      stop();
      resolve(last);
    });
    timer = window.setTimeout(() => {
      if (!ear) stop();
      else if (ended) {
        // The lists are here, a document of them isn't yet: what is known is shown, the same answer waited for.
        const n = turn;
        void build([...docs], false).then((list) => {
          if (n !== turn || complete || ear.signal.aborted) return;
          last = list;
          ear.told(list, 'silent');
          resolve(list);
        }, () => undefined);
        return;
      }
      said = true;
      void tell('silent', new Error('network timeout – the server did not answer'));
    }, ear ? LIST_WAIT_MS : SERVER_WAIT_MS);
    asks.forEach(({ q, deniedIsNone }, i) => {
      const u = F.onSnapshot(
        q,
        // Metadata too: the server confirming what the device remembers is a change of the metadata only.
        { includeMetadataChanges: true },
        (s) => got(i, s.docs, !s.metadata.fromCache),
        (e) => (deniedIsNone && errCode(e) === 'permission-denied' ? got(i, [], true) : failed(e)),
      );
      if (ended) u();
      else unsubs.push(u);
    });
  });
}
