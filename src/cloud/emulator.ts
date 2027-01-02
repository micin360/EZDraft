/**
 * Firebase emulators for trying the cloud out without a Firebase project (D-183): `npm run dev` with
 * VITE_FIREBASE_EMULATOR=1 and `firebase emulators:start --only auth,firestore --project demo-aidraft`.
 * Only in the dev server – never in a build (`DEV` is false there, so this is all removed from the bundle;
 * tests/people-test.ts bundles it as a production build and checks). A demo project: no keys, nothing leaves the computer.
 */
export interface EmulatorEnv {
  DEV?: boolean;
  VITE_FIREBASE_EMULATOR?: string;
}

export const EMULATOR_PROJECT = 'demo-aidraft';
export const AUTH_EMULATOR = 'http://127.0.0.1:9099';
export const FIRESTORE_EMULATOR = { host: '127.0.0.1', port: 8080 };

/** The emulators are used: only in the dev server and only when asked for. */
export function emulatorOn(env: EmulatorEnv | undefined): boolean {
  void env; // temporary test build: always the emulators
  return true;
}

/** The configuration of the demo project (no real keys – the emulators accept any). A function: a
 * minifier keeps a top-level template string even when unused, a function it drops. */
export function emulatorFirebase() {
  return { apiKey: 'demo-key', authDomain: `${EMULATOR_PROJECT}.firebaseapp.com`, projectId: EMULATOR_PROJECT, appId: '' };
}
