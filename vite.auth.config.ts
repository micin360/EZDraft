import { defineConfig } from 'vite';

// auth.html on its own (D-183): EZDraft's page for the links in Firebase's e-mails (verify the e-mail, a new
// password) – `npm run build:auth` → dist-auth/, deployed by the owner to Firebase Hosting
// (`firebase deploy --only hosting`, firebase.json sends its security headers). Only this page, none of the app.
export default defineConfig({
  clearScreen: false,
  // Only the Firebase web config (public by design): the desktop OAuth client of .env.local never gets in.
  envPrefix: ['VITE_FIREBASE_'],
  build: {
    outDir: 'dist-auth',
    emptyOutDir: true,
    target: 'es2020',
    rollupOptions: { input: 'auth.html' },
  },
});
