/** Lazily loaded Firebase (the SDK is only downloaded/parsed once the cloud is actually used). */
import { cloudConfig } from './config';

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
    let db: import('firebase/firestore').Firestore;
    try {
      // Offline cache: edits made without connection are sent when it comes back.
      db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
    } catch {
      db = F.getFirestore(app);
    }
    return { auth, db, A, F };
  })();
  return pending;
}
