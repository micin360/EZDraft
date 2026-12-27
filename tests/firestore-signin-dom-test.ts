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

type User = { uid: string; displayName: null; email: string; photoURL: null; emailVerified: boolean; providerData: { providerId: string }[]; getIdTokenResult(): Promise<{ signInProvider: string }> };
const user = (name: string, verified = true, by = 'password'): User => ({ uid: `u-${name}`, displayName: null, email: `${name}@example.com`, photoURL: null, emailVerified: verified, providerData: [{ providerId: by }], getIdTokenResult: async () => ({ signInProvider: by }) });
const B = user('b');
let current: User | null = null;
Object.defineProperty(authInstance, 'currentUser', { configurable: true, get: () => current });
let log: string[] = [];
/** The accounts on the server: verified or not. */
let verified = new Set<string>();
/** What happens while the server answers. */
let during: () => unknown = () => undefined;
let offline = false;
let tell: (u: User | null) => void = () => undefined;
/** Google's window: open until this ends. */
let popup: Promise<void> | null = null;
/** … closed by the user, the answer coming after this. */
let givenUp: Promise<void> | null = null;
/** … told as closed while the answer is being judged. */
let slow = false;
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
    if (offline) throw new Error('offline');
    tell = cb;
    setTimeout(() => cb(current)); // as Firebase: told at once who is signed in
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
  signInWithPopup: async () => {
    if (slow) {
      // Its answer came, and before it was judged Firebase told that the window had been closed.
      slow = false;
      void signsIn(user('a', true, 'google.com')).catch(() => undefined);
      await wait(300);
      throw Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' });
    }
    if (givenUp) {
      // Closed by the user: a failure at once, its answer comes later all the same.
      const answered = givenUp;
      givenUp = null;
      void answered.then(() => signsIn(user('a', true, 'google.com'))).catch(() => undefined);
      throw Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' });
    }
    await popup;
    return signsIn(user('a', true, 'google.com'));
  },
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
  await wait(1);
  if (mode === 'signup') button('Nemáte účet? Vytvořit účet').click();
  type('email', email);
  type('password', password);
};
const who = () => [current?.uid ?? null, ctrl.user?.uid ?? null, log];
const tokens = () => (JSON.parse(localStorage.getItem(TOKENS) ?? 'null') as { uid: string } | null)?.uid ?? null;

const REPLACES = 'Mezitím se přihlásil účet b@example.com. Přihlášením ho nahradíte.';
const STOPPED = 'Přihlášení se zastavilo, aby účet přihlášený mezitím nenahradilo bez vašeho souhlasu.';

// ---- a window where nobody was signed in at its start: Firebase isn't asked before the dialog
{
  const quiet = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  const before = document.querySelector('#account')!.firstElementChild;
  await quiet.signInInteractive();
  await wait();
  eq('nobody signed in: the page under the dialog stays as it was', [!!before, document.querySelector('#account')!.firstElementChild === before], [true, true]);
  [...document.querySelectorAll<HTMLDialogElement>('dialog.cloud-dialog')].forEach((d) => d !== dlg && d.remove());
}
offline = true;
current = B;
const state = () => (ctrl as unknown as { status: string }).status;
const stateWas = state();
await ctrl.signInInteractive();
await wait();
eq('who is signed in can’t be found out: the dialog works, no error shown', [title(), ctrl.user, alerts, state()], ['Přihlásit se', null, [], stateWas]);
type('email', 'a@example.com');
type('password', 'spravne-heslo');
verified.add('a@example.com');
offline = false;
await submit();
await wait();
eq('… another account found when signing in: it stays, said, and the window knows of it', [title(), said('acc-who'), ...who()], ['Přihlásit se', REPLACES, 'u-b', 'u-b', []]);
type('password', 'spatne');
await submit();
type('password', 'spravne-heslo');
eq('… a wrong password next: still said', said('acc-who'), REPLACES);
await submit();
eq('… chosen: replaced', [title(), ...who()], [null, 'u-a', 'u-a', ['in u-a']]);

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
eq('… while the server answers: signed in, closed', [title(), ...who().slice(0, 2)], [null, 'u-a', 'u-a']);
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

await begin('signup');
elsewhere(B);
button('Pokračovat přes Google').click();
await wait(1400);
eq('Google chosen after the dialog said who is signed in: replaced', [...who(), alerts], ['u-a', 'u-a', ['in u-a'], []]);
{
  // Google's window left open: another sign-in of this window is not judged by it.
  await begin();
  let close: () => void = () => undefined;
  popup = new Promise((r) => (close = r));
  button('Pokračovat přes Google').click();
  await wait();
  await ctrl.signInInteractive();
  button('Nemáte účet? Vytvořit účet').click();
  type('email', 'novy@example.com');
  type('password', 'spravne-heslo');
  elsewhere(B);
  await submit();
  eq('an account created with Google’s window open: done', [title(), ...who()], ['Zkontrolujte e-mail', 'u-b', 'u-b', ['create novy@example.com', 'link novy@example.com']]);
  button('Přihlásit se').click();
  type('email', 'c@example.com');
  type('password', 'spravne-heslo');
  verified.add('c@example.com');
  log = [];
  await submit();
  eq('… signed in by e-mail', [title(), ...who()], [null, 'u-c', 'u-c', ['in u-c']]);
  close();
  popup = null;
  await wait(1400);
  eq('… Google finished then: the account signed in meanwhile stays, said', [...who(), alerts.length], ['u-c', 'u-c', ['in u-c'], 1]);
}
{
  // Google's window closed (told as failed), its answer comes after another account signed in.
  await begin();
  let answer: () => void = () => undefined;
  givenUp = new Promise((r) => (answer = r));
  button('Pokračovat přes Google').click();
  await wait();
  const told = alerts.length;
  elsewhere(B);
  answer();
  await wait(1400);
  eq('Google answered after it had failed: the other account stays', [told, ...who()], [1, 'u-b', 'u-b', []]);
}
{
  await begin();
  slow = true;
  button('Pokračovat přes Google').click();
  await wait(1500);
  eq('Google told as failed while its answer was being judged: nobody signed in', [alerts.length, ...who()], [1, null, null, []]);
}
{
  // A message stopped the window while the sign-in was being judged: Firebase stood still too.
  await begin();
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  const till = Date.now() + 1900;
  while (Date.now() < till);
  setTimeout(() => elsewhere(B), 800);
  await idle();
  eq('the window stopped while signing in: waited again, the other account stays', [title(), said('acc-who'), ...who()], ['Přihlásit se', REPLACES, 'u-b', 'u-b', []]);
}
{
  // Given up while the server answers.
  await begin();
  elsewhere(B);
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  eq('while signing in, Google can’t be chosen', button('Pokračovat přes Google').disabled, true);
  button('Zrušit').click();
  button('Zapomenuté heslo?').click();
  await wait(1400);
  eq('„Zrušit“ while signing in: nobody replaced, another dialog stays open', [title(), ...who()], ['Zapomenuté heslo', 'u-b', 'u-b', []]);
}

{
  // The first attempt hangs, given up; the next one with the same address is judged by itself.
  await begin();
  let answer: () => void = () => undefined;
  const hung = new Promise<void>((r) => (answer = r));
  during = () => hung;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  button('Zrušit').click();
  during = () => undefined;
  await ctrl.signInInteractive();
  type('email', 'a@example.com');
  type('password', 'spravne-heslo');
  await submit();
  eq('given up and tried again: signed in', [title(), ...who()], [null, 'u-a', 'u-a', ['in u-a']]);
  elsewhere(null);
  answer();
  await wait(1400);
  eq('… the first answered then: nobody signed in', who(), [null, null, ['in u-a']]);
}
{
  // … or through Google with the same address.
  await begin();
  let answer: () => void = () => undefined;
  const hung = new Promise<void>((r) => (answer = r));
  during = () => hung;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  button('Zrušit').click();
  during = () => undefined;
  await ctrl.signInInteractive();
  button('Pokračovat přes Google').click();
  await wait(1400);
  eq('given up, then Google with the same address: signed in', [...who(), alerts], ['u-a', 'u-a', ['in u-a'], []]);
  answer();
  await wait();
}
{
  // „Zrušit“, the dialog opened again: what the first one finds out never takes the place of what the new one tells.
  await begin();
  during = () => elsewhere(B);
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  button('Zrušit').click();
  await ctrl.signInInteractive();
  type('email', 'c@example.com');
  await wait(1400);
  const told = said('acc-who');
  elsewhere(null);
  eq('a dialog opened again tells of the account, and of its signing out', [told, said('acc-who')], [REPLACES, '']);
}
{
  // An account created slowly while a sign-in with another address is shown already.
  await begin('signup', 'novy@example.com');
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((r) => (answer = r));
  during = () => slow;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  button('Máte účet? Přihlásit se').click();
  type('email', 'a@example.com');
  type('password', 'spravne-heslo');
  during = () => undefined;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  answer();
  await wait(1);
  await idle();
  eq('created meanwhile: said, the sign-in goes on', [title(), ...who(), alerts], [null, 'u-a', 'u-a', ['create novy@example.com', 'link novy@example.com', 'in u-a'], ['Na adresu novy@example.com jsme poslali e-mail s odkazem. Otevřete ho (podívejte se i do složky se spamem) a pak se tady přihlaste.']]);
}
{
  // … or a sign-in with the same address (not verified yet).
  await begin('signup', 'novy@example.com');
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((r) => (answer = r));
  during = () => slow;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  button('Máte účet? Přihlásit se').click();
  type('password', 'spravne-heslo');
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  answer();
  await wait(1);
  await idle();
  eq('… with the same address: created, told, not signed in', [alerts.length, said('acc-error').startsWith('E-mail ještě není ověřený.'), ...who()], [1, true, null, null, ['create novy@example.com', 'link novy@example.com']]);
}
/** A creation that hangs; ends with the returned call. */
const hangs = async () => {
  await begin('signup', 'novy@example.com');
  let answer: () => void = () => undefined;
  const hung = new Promise<void>((r) => (answer = r));
  during = () => hung;
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  during = () => undefined;
  return answer;
};
{
  // The first creation hangs, given up; the next one with the same address is told as done.
  const answer = await hangs();
  button('Zrušit').click();
  await ctrl.signInInteractive();
  button('Nemáte účet? Vytvořit účet').click();
  type('email', 'novy@example.com');
  type('password', 'spravne-heslo');
  await submit();
  eq('created again while the first one hangs: done, nobody signed in', [title(), ...who()], ['Zkontrolujte e-mail', null, null, ['create novy@example.com', 'create novy@example.com', 'link novy@example.com']]);
  answer();
  await wait();
}
{
  // … or a sign-in and the link sent again.
  const answer = await hangs();
  button('Máte účet? Přihlásit se').click();
  type('password', 'spravne-heslo');
  await submit();
  const told = said('acc-error').startsWith('E-mail ještě není ověřený.');
  button('Poslat odkaz znovu').click();
  await wait();
  eq('the link sent again while the creation hangs: said as sent', [told, said('acc-error').startsWith('Odkaz jsme poslali'), ...who()], [true, true, null, null, ['create novy@example.com', 'link novy@example.com']]);
  answer();
  await wait();
}
{
  // The link asked for again hangs, the e-mail verified meanwhile; its answer is being judged by a sign-in that fails then.
  await begin('signin', 'novy@example.com');
  await submit();
  let answer: () => void = () => undefined;
  const hung = new Promise<void>((r) => (answer = r));
  during = () => hung;
  verified.add('novy@example.com');
  button('Poslat odkaz znovu').click();
  await wait();
  let fail: () => void = () => undefined;
  const failing = new Promise<void>((r) => (fail = r));
  during = () => failing;
  type('password', 'spatne-heslo');
  dlg.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
  answer();
  await wait();
  fail();
  await wait(1400);
  eq('a sign-in told as failed while another answer was being judged: nobody signed in', [said('acc-error') !== '', ...who()], [true, null, null, []]);
}

// ---- „Vytvořit účet“
await begin('signup', '');
elsewhere(B);
eq('create, nothing typed yet, another account signs in: the dialog stays, said', [title(), said('acc-who') !== ''], ['Vytvořit účet', true]);
await begin('signup', 'novy@example.com');
await submit();
eq('create: done, nobody signed in', [title(), dlg.textContent!.includes('jako bez přihlášení'), ...who()], ['Zkontrolujte e-mail', true, null, null, ['create novy@example.com', 'link novy@example.com']]);
await begin('signup', 'novy@example.com');
elsewhere(B);
eq('create, another account before it is sent: said', [title(), said('acc-who')], ['Vytvořit účet', 'Mezitím se přihlásil účet b@example.com. Založením nového účtu se neodhlásí, přihlášením přes Google ho nahradíte.']);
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

// ---- #672: a window started with nobody signed in takes over a sign-in from another window by itself
{
  dlg.close();
  const KEY = 'aidraft.cloud.signedIn';
  const listen = authApi.onAuthStateChanged as (a: unknown, cb: (u: User | null) => void) => () => void;
  let asked = 0;
  let mine: (u: User | null) => void = () => undefined;
  authApi.onAuthStateChanged = (a: unknown, cb: (u: User | null) => void) => {
    asked++;
    const off = listen(a, cb);
    mine = cb;
    return off;
  };
  const noted = async (key = KEY) => {
    window.dispatchEvent(Object.assign(new Event('storage'), { key }));
    await wait();
  };
  current = null;
  localStorage.removeItem(KEY);
  alerts.length = 0;
  const started = async () => {
    const w = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
    await w.init();
    await wait();
    return w;
  };
  const status = (w: unknown) => (w as { status: string }).status;
  const label = () => document.querySelector('#account')!.textContent;
  const w = await started();
  await noted('aidraft.settings');
  localStorage.setItem(KEY, '1');
  window.dispatchEvent(new Event('offline'));
  window.dispatchEvent(new Event('online'));
  localStorage.removeItem(KEY);
  await noted(); // (a sign-out: the note is gone)
  eq('#672 nobody signed in anywhere: Firebase isn’t asked', [asked, w.user, label()], [0, null, '☁ Přihlásit se']);
  // Firebase can't be loaded: quietly as before, the next note tries again.
  localStorage.setItem(KEY, '1');
  current = B;
  offline = true;
  const was = status(w);
  await noted();
  eq('#672 it can’t be found out who signed in: nothing said, still signed out', [asked, w.user, status(w) === was, alerts], [1, null, true, []]);
  offline = false;
  await noted('aidraft.settings');
  eq('#672 … nothing else in the storage makes it ask again', asked, 1);
  window.dispatchEvent(new Event('offline'));
  await wait();
  eq('#672 … nor the connection lost', asked, 1);
  window.dispatchEvent(new Event('online')); // the connection is back
  await wait();
  eq('#672 signed in in another window: taken over here', [asked, w.user?.uid, label()?.startsWith('b@example.com')], [2, 'u-b', true]);
  await noted();
  eq('#672 … asked once', asked, 2);
  mine((current = user('c')));
  eq('#672 … another account then: followed', w.user?.uid, 'u-c');
  mine((current = null));
  eq('#672 … signed out: followed', [w.user, label()], [null, '☁ Přihlásit se']);
  mine((current = B));
  eq('#672 … and signed in again', w.user?.uid, 'u-b');
  mine((current = null));
  // Signed out again before this window looked: nothing changes.
  const w2 = await started();
  const shown = document.querySelector('#account')!.firstElementChild;
  asked = 0;
  localStorage.setItem(KEY, '1');
  await noted();
  eq('#672 nobody any more: the page stays as it was', [asked, w2.user, document.querySelector('#account')!.firstElementChild === shown], [1, null, true]);
  // The dialog „Přihlásit se“ opened and closed before: the sign-in is taken over all the same, nobody is replaced.
  const w3 = await started();
  await w3.signInInteractive();
  await wait();
  const d3 = [...document.querySelectorAll<HTMLDialogElement>('dialog.cloud-dialog')].at(-1)!;
  d3.close();
  log = [];
  localStorage.setItem(KEY, '1');
  mine((current = B));
  await noted();
  eq('#672 the dialog closed before: taken over, it stays closed, nobody signed in or out by this window', [w3.user?.uid, d3.open, log], ['u-b', false, []]);

  // #706: Drive connected in another window only after the sign-in – Projekty and the account button follow by themselves
  let drawn = 0;
  w3.subscribe(() => drawn++);
  const tokens = async (next: string | null) => {
    const oldValue = localStorage.getItem(TOKENS);
    if (next) localStorage.setItem(TOKENS, next);
    else localStorage.removeItem(TOKENS);
    drawn = 0;
    window.dispatchEvent(Object.assign(new Event('storage'), { key: TOKENS, oldValue, newValue: next }));
    await wait();
    return [drawn, w3.hasDrive];
  };
  const access = (ms: number) => JSON.stringify({ access: 'x', exp: Date.now() + ms, uid: 'u-b' });
  await tokens(null);
  eq('#706 Drive connected in another window: told once, the access is known', await tokens(access(3_500_000)), [1, true]);
  eq('#706 … the token only renewed: nothing is read again', await tokens(access(3_600_000)), [0, true]);
  const account = () => document.querySelector<HTMLElement>('#account button');
  account()!.focus();
  eq('#706 … the access lost there: told', await tokens(null), [1, false]);
  eq('#706 … the focus stays on the account button', !!account() && document.activeElement === account(), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
