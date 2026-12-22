/**
 * Entry of auth.html – EZDraft's page for the links in Firebase's e-mails (D-183, src/cloud/authaction.ts).
 * Built on its own (`npm run build:auth` → dist-auth/, deployed to Firebase Hosting by the owner); only
 * Firebase Auth, none of the app. The action code is taken from the address and then removed from it (not
 * kept in the history; other sites get only the page's origin as a referrer – enough for an API key limited
 * to the site, never the code). Auth keeps nothing on the device (in memory only) and loads no sign-in
 * popup or redirect helper (none is used here; the page's CSP would block their frames anyway).
 */
import './styles/tokens.css';
import './styles/layout.css';
import './styles/dialogs.css';
import './styles/cloud.css';
import './styles/authpage.css';
import { cloudConfig } from './cloud/config';
import { AUTH_EMULATOR, emulatorOn } from './cloud/emulator';
import { renderAction, type ActionCalls } from './cloud/authaction';
import { passwordStrength } from './cloud/password';

const root = document.getElementById('auth')!;
const search = location.search;
history.replaceState(null, '', location.pathname);

if (!cloudConfig) {
  root.textContent = 'Stránka není nastavená (chybí konfigurace Firebase v buildu).';
} else {
  const config = cloudConfig;
  // Set up once: the password page calls Firebase twice (check the code, then set the password).
  let ready: Promise<{ a: import('firebase/auth').Auth; A: typeof import('firebase/auth') }> | null = null;
  const auth = () =>
    (ready ??= (async () => {
      const [{ initializeApp }, A] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
      const a = A.initializeAuth(initializeApp(config.firebase), { persistence: A.inMemoryPersistence });
      a.languageCode = 'cs';
      if (import.meta.env.DEV && emulatorOn(import.meta.env)) A.connectAuthEmulator(a, AUTH_EMULATOR, { disableWarnings: true });
      return { a, A };
    })());
  const calls: ActionCalls = {
    verifyEmail: async (code) => {
      const { a, A } = await auth();
      await A.applyActionCode(a, code);
    },
    checkReset: async (code) => {
      const { a, A } = await auth();
      return A.verifyPasswordResetCode(a, code);
    },
    confirmReset: async (code, password) => {
      const { a, A } = await auth();
      await A.confirmPasswordReset(a, code, password);
    },
    strength: passwordStrength,
  };
  void renderAction(root, search, calls);
}
