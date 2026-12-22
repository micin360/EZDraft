/**
 * Cloud configuration, read from `.env.local` (see `.env.example` and the README).
 * Without it AIDraft works fully offline; the cloud features explain how to set it up.
 */
import { emulatorFirebase, emulatorOn } from './emulator';

const env = import.meta.env;

export interface CloudConfig {
  firebase: { apiKey: string; authDomain: string; projectId: string; appId: string };
  /** OAuth client of type "Desktop app" (Google Cloud console), used by the Tauri app. */
  desktopClientId: string;
  /** Desktop OAuth clients have a non-confidential secret that Google requires for the token exchange. */
  desktopClientSecret: string;
}

export const cloudConfig: CloudConfig | null =
  // Dev server with the Firebase emulators (D-183): a demo project, never in a build.
  import.meta.env.DEV && emulatorOn(env)
    ? { firebase: emulatorFirebase(), desktopClientId: '', desktopClientSecret: '' }
    : env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_PROJECT_ID
    ? {
        firebase: {
          apiKey: env.VITE_FIREBASE_API_KEY,
          authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
          projectId: env.VITE_FIREBASE_PROJECT_ID,
          appId: env.VITE_FIREBASE_APP_ID ?? '',
        },
        desktopClientId: env.VITE_GOOGLE_DESKTOP_CLIENT_ID ?? '',
        desktopClientSecret: env.VITE_GOOGLE_DESKTOP_CLIENT_SECRET ?? '',
      }
    : null;
