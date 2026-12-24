// #646 (D-232): the dialogs „Přihlásit se“, „Vytvořit účet“ and „Poslat odkaz znovu“ while another account signs in from
// another window: it is never replaced or signed out without the user's new choice, and what was done on the server
// (an account created, a link sent) is told as done. The real controller, dialogs and account calls, a fake Firebase.
import './dom-setup';
import 'fake-indexeddb/auto';
import { auth, authApi, authInstance, becomes } from './fakes/firebase';

(import.meta as unknown as { env?: Record<string, string> }).env = { VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p' };
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const alerts: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) t.alert = (m: unknown) => void alerts.push(String(m));
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
for (const id of ['account', 'presence', 'cloud-status']) {
  const e = document.createElement('div');
  e.id = id;
  document.body.append(e);
}
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');

type User = { uid: string; displayName: null; email: string; photoURL: null; emailVerified: boolean; providerData: { providerId: string }[] };
const user = (name: string, verified = true): User => ({ uid: `u-${name}`, displayName: null, email: `${name}@example.com`, photoURL: null, emailVerified: verified, providerData: [{ providerId: 'password' }] });
const B = user('b');
let current: User | null = null;
Object.defineProperty(authInstance, 'currentUser', { configurable: true, get: () => current });
let log: string[] = [];
/** The accounts on the server: verified or not. */
let verified = new Set<string>();
/** What happens while the server answers. */
let during: () => unknown = () => undefined;
let tell: (u: User | null) => void = () => undefined;
const signsIn = async (u: User) => {
  await during();
  await becomes(u);
  log.push(`in ${u.uid}`);
  current = u;
  tell(u);
  return { user: u };
};
Object.assign(authApi, {
  onAuthStateChanged: (_a: unknown, cb: (u: User | null) => void) => {
    tell = cb;
    return () => undefined;
  },
  signInWithEmailAndPassword: async (_a: unknown, e: string, p: string) => {
    if (p !== 'spravne-heslo') {
      await during();
      throw Object.assign(new Error(), { code: 'auth/invalid-credential' });
    }
    return signsIn(user(e.split('@')[0], verified.has(e)));
  },
  createUserWithEmailAndPassword: (_a: unknown, e: string) => (log.push(`create ${e}`), signsIn(user(e.split('@')[0], false))),
  updateProfile: async () => undefined,
  sendEmailVerification: async (u: User) => {
    await during();
    log.push(`link ${u.email}`);
  },
  signOut: async () => {
    log.push(`out ${current?.uid}`);
    current = null;
    tell(null);
  },
  GoogleAuthProvider: Object.assign(
    class {
      addScope() {}
      setCustomParameters() {}
    },
    { credentialFromResult: () => ({ accessToken: 'google' }) },
  ),
  signInWithPopup: () => signsIn(user('a')),
});

const open = newProject();
const host = {
  editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
  paperWrap: document.createElement('div'),
  project: () => open,
  loadShared() {},
  applyRemote() {},
  setReadOnly() {},
  stateChanged() {},
  setShare() {},
  openHub() {},
  keepUnsaved() {},
  saveConflictCopy: async () => true,
  locKey: () => null,
  currentFile: () => null,
  fileChanged() {},
  saveCurrent: async () => true,
};
const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
await (ctrl as unknown as { watch(): Promise<void> }).watch();
const dlg = document.querySelector<HTMLDialogElement>('dialog.cloud-dialog')!;
const TOKENS = 'aidraft.google.tokens';
/** The account signed in in another window: in the browser's storage and, at once, in this window. */
const elsewhere = (u: User | null) => {
  auth.uid = u?.uid ?? '';
  current = u;
  if (u) localStorage.setItem(TOKENS, JSON.stringify({ access: 'x', exp: Date.now() + 3_600_000, uid: u.uid }));
  else localStorage.removeItem(TOKENS);
  tell(u);
};
const button = (text: string) => [...dlg.querySelectorAll('button')].find((b) => b.textContent === text)!;
const type = (name: string, v: string) => void (dlg.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = v);
const title = () => (dlg.open ? dlg.querySelector('h2')!.textContent : null);
const said = (cls: string) => dlg.querySelector(`.${cls}`)?.textContent ?? '';
const idle = async () => {
  for (let i = 0; i < 300 && dlg.querySelector('form[aria-busy]'); i++) await wait(10);
  await wait();
};
const submit = async () => {
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait(1);
  await idle();
};
const begin = async (mode: 'signin' | 'signup' = 'signin', email = 'a@example.com', password = 'spravne-heslo') => {
  during = () => undefined;
  dlg.close();
  elsewhere(null);
  verified = new Set(['a@example.com']);
  log = [];
  alerts.length = 0;
  await ctrl.signInInteractive();
  if (mode === 'signup') button('Nemáte účet? Vytvořit účet').click();
  type('email', email);
  type('password', password);
};
const who = () => [current?.uid ?? null, ctrl.user?.uid ?? null, log];
const tokens = () => (JSON.parse(localStorage.getItem(TOKENS) ?? 'null') as { uid: string } | null)?.uid ?? null;
const REPLACES = 'Mezitím se přihlásil účet b@example.com. Přihlášením ho nahradíte.';
const STOPPED = 'Přihlášení se zastavilo, aby účet přihlášený mezitím nenahradilo bez vašeho souhlasu.';

// ---- „Přihlásit se“
await begin();
await submit();
eq('sign in, nothing meanwhile: signed in, closed', [...who(), title()], ['u-a', 'u-a', ['in u-a'], null]);
await begin();
elsewhere(B);
eq('another account before it is sent: said, the dialog stays', [title(), said('acc-who'), ...who()], ['Přihlásit se', REPLACES, 'u-b', 'u-b', []]);
await submit();
eq('… chosen then: replaced, closed', [title(), ...who()], [null, 'u-a', 'u-a', ['in u-a']]);
await begin();
elsewhere(B);
elsewhere(null);
eq('… signed out again: nothing said any more', said('acc-who'), '');
await begin();
during = () => elsewhere(B);
await submit();
eq('another account while the server answers: it stays with its Drive access, said', [title(), said('acc-who'), said('acc-error'), ...who(), tokens()], ['Přihlásit se', REPLACES, STOPPED, 'u-b', 'u-b', [], 'u-b']);
during = () => undefined;
await submit();
eq('… chosen again: signed in', [title(), ...who()], [null, 'u-a', 'u-a', ['in u-a']]);
await begin();
during = () => void setTimeout(() => elsewhere(B), 800);
await submit();
eq('… found out only 0.8 s later: it stays', [title(), said('acc-who'), ...who()], ['Přihlásit se', REPLACES, 'u-b', 'u-b', []]);
await begin('signin', 'a@example.com', 'spatne');
during = () => elsewhere(B);
await submit();
eq('… and the password was wrong: both said', [said('acc-who'), said('acc-error'), ...who()], [REPLACES, 'Nesprávný e-mail nebo heslo.', 'u-b', 'u-b', []]);
// The same dialog in two windows, the same account in both.
await begin();
elsewhere(user('a'));
eq('the very account of the dialog signed in elsewhere: closed, nothing said', [title(), alerts, ...who()], [null, [], 'u-a', 'u-a', []]);
await begin();
during = () => elsewhere(user('a'));
await submit();
eq('… while the server answers: signed in, closed', [title(), current?.uid, ctrl.user?.uid], [null, 'u-a', 'u-a']);
await begin('signin', '', '');
elsewhere(B);
eq('nothing typed yet: closed', [title(), ...who()], [null, 'u-b', 'u-b', []]);

// ---- Google
await begin();
button('Pokračovat přes Google').click();
await wait(1400);
eq('Google, nothing meanwhile: signed in', [...who(), tokens(), alerts], ['u-a', 'u-a', ['in u-a'], 'u-a', []]);
await begin();
during = () => elsewhere(B);
button('Pokračovat přes Google').click();
await wait(1400);
eq('Google, another account while its window is open: it stays with its Drive access, said', [...who(), tokens(), alerts], ['u-b', 'u-b', [], 'u-b', ['Mezitím se přihlásil účet b@example.com a zůstal přihlášený. Chcete-li použít jiný účet, nejdřív se odhlaste a pak se přihlaste znovu.']]);

// ---- „Vytvořit účet“
await begin('signup', 'novy@example.com');
await submit();
eq('create: done, nobody signed in', [title(), dlg.textContent!.includes('jako bez přihlášení'), ...who()], ['Zkontrolujte e-mail', true, null, null, ['create novy@example.com', 'link novy@example.com']]);
await begin('signup', 'novy@example.com');
elsewhere(B);
eq('create, another account before it is sent: said', [title(), said('acc-who')], ['Vytvořit účet', 'Mezitím se přihlásil účet b@example.com. Založením nového účtu se neodhlásí.']);
await submit();
eq('… sent: done, the other account stays', [title(), dlg.textContent!.includes('jako bez přihlášení'), ...who()], ['Zkontrolujte e-mail', false, 'u-b', 'u-b', ['create novy@example.com', 'link novy@example.com']]);
button('Přihlásit se').click();
eq('… „Přihlásit se“ from there says who is signed in', [title(), said('acc-who')], ['Přihlásit se', 'Teď je přihlášený účet b@example.com. Přihlášením ho nahradíte.']);
await begin('signup', 'novy@example.com');
during = () => elsewhere(B);
await submit();
eq('create, another account while the server answers: done, it stays', [title(), ...who(), tokens()], ['Zkontrolujte e-mail', 'u-b', 'u-b', ['create novy@example.com', 'link novy@example.com'], 'u-b']);

// ---- „Poslat odkaz znovu“
const unverified = async () => {
  await begin('signin', 'novy@example.com');
  await submit();
};
const SENT = 'Odkaz jsme poslali znovu na novy@example.com.';
await unverified();
eq('unverified: refused, nobody signed in, the link offered', [!!button('Poslat odkaz znovu'), ...who()], [true, null, null, []]);
elsewhere(B);
eq('… another account signs in: said, the link still offered', [said('acc-who'), !!button('Poslat odkaz znovu')], [REPLACES, true]);
button('Poslat odkaz znovu').click();
await wait();
eq('… sent: done, the other account stays', [said('acc-error').startsWith(SENT), ...who()], [true, 'u-b', 'u-b', ['link novy@example.com']]);
await unverified();
during = () => elsewhere(B);
button('Poslat odkaz znovu').click();
await wait();
eq('… another account while it is being sent: done, it stays, said', [said('acc-error').startsWith(SENT), said('acc-who'), ...who()], [true, REPLACES, 'u-b', 'u-b', ['link novy@example.com']]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
