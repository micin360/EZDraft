/** Lazily loaded Firebase (the SDK is only downloaded/parsed once the cloud is actually used). */
import { cloudConfig } from './config';
import { AUTH_EMULATOR, emulatorOn, FIRESTORE_EMULATOR } from './emulator';

type AppMod = typeof import('firebase/app');
type AuthMod = typeof import('firebase/auth');
type FsMod = typeof import('firebase/firestore');

export interface FirebaseBundle {
  auth: import('firebase/auth').Auth;
  db: import('firebase/firestore').Firestore;
  A: AuthMod;
  F: FsMod;
}

let pending: Promise<FirebaseBundle> | null = null;

/**
 * Set at sign-out: the Firestore cache of the device (documents of the account that signed out) is
 * cleared at the next start, before Firestore is used (#63 follow-up). Kept until it succeeded – with
 * another window of the app open it can't be cleared and is tried again at the next start.
 */
export const CLEAR_CACHE_KEY = 'aidraft.cloud.clearCache';

function clearRequested(): boolean {
  try {
    return localStorage.getItem(CLEAR_CACHE_KEY) === '1';
  } catch {
    return false;
  }
}

/** Held (shared) by every window that uses Firestore – the cache is cleared only when no other one does. */
const APP_LOCK = 'aidraft:firestore-window';
type Locks = { request(n: string, o: { mode: 'shared' }, cb: () => Promise<void>): Promise<void>; query?(): Promise<{ held?: { name?: string }[] }> };

/**
 * True when no other window of the app uses Firestore now: clearing the cache would terminate
 * Firestore in such a window (G4 C2). This window registers itself first. Without Web Locks: false.
 */
async function onlyFirestoreWindow(): Promise<boolean> {
  const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
  if (!locks?.query) return false;
  try {
    await new Promise<void>((granted) => {
      void locks.request(APP_LOCK, { mode: 'shared' }, () => {
        granted();
        return new Promise<void>(() => undefined); // held while the window lives
      });
    });
    const q = await locks.query();
    return (q.held ?? []).filter((l) => l.name === APP_LOCK).length === 1;
  } catch {
    return false;
  }
}

export function requestCacheClear() {
  try {
    localStorage.setItem(CLEAR_CACHE_KEY, '1');
  } catch {
    /* storage unavailable: the cache stays (as before) */
  }
}

export function firebase(): Promise<FirebaseBundle> {
  if (!cloudConfig) return Promise.reject(new Error('Cloud není nastavený (chybí .env.local s konfigurací Firebase).'));
  pending ??= (async () => {
    const [appMod, A, F]: [AppMod, AuthMod, FsMod] = await Promise.all([
      import('firebase/app'),
      import('firebase/auth'),
      import('firebase/firestore'),
    ]);
    const app = appMod.initializeApp(cloudConfig!.firebase);
    const auth = A.getAuth(app);
    // Dev server with the emulators only (D-183) – `import.meta.env.DEV` is false in a build, so this goes;
    // the condition is written out in each `if` (a minifier drops `if (false && …)`, not `if (flag)`).
    if (import.meta.env.DEV && emulatorOn(import.meta.env)) A.connectAuthEmulator(auth, AUTH_EMULATOR, { disableWarnings: true });
    let db: import('firebase/firestore').Firestore;
    try {
      // Offline cache: edits made without connection are sent when it comes back.
      db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch {
      db = F.getFirestore(app);
    }
    if (import.meta.env.DEV && emulatorOn(import.meta.env)) F.connectFirestoreEmulator(db, FIRESTORE_EMULATOR.host, FIRESTORE_EMULATOR.port);
    // Signed out last time: the cache is cleared before Firestore is used (only allowed then), and only
    // when no other window uses Firestore – it would be terminated there (tried again next start).
    const only = await onlyFirestoreWindow();
    if (clearRequested() && only) {
      try {
        await F.clearIndexedDbPersistence(db);
        localStorage.removeItem(CLEAR_CACHE_KEY);
      } catch {
        /* another window uses it: tried again at the next start */
      }
    }
    return { auth, db, A, F };
  })();
  // Not downloaded (the web version offline): tried again next time.
  pending.catch(() => (pending = null));
  return pending;
}
