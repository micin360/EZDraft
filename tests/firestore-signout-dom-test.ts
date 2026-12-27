// #632 (D-225): a question about the account (signing out, a new password, Google Drive) counts only for the account it was
// asked of. Another one signed in from another window meanwhile is never signed out, nor is anything of it changed.
import './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { auth, authApi, authInstance } from './fakes/firebase';

(import.meta as unknown as { env?: Record<string, string> }).env = { VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p' };
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const alerts: string[] = [];
const asks: string[] = [];
/** What happens while the question is open; then it is agreed to (when still open). */
let during: () => void = () => undefined;
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) {
  t.alert = (m: unknown) => void alerts.push(String(m));
  // Never used for these questions: in the browser it stops the window, which then can't learn of another account.
  t.confirm = (m: unknown) => {
    asks.push(`native: ${String(m)}`);
    return true;
  };
}
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
for (const id of ['account', 'presence', 'cloud-status']) {
  const e = document.createElement('div');
  e.id = id;
  document.body.append(e);
}

const { db } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');
const { changePassword } = await import('../src/cloud/account');
const { connectGoogle } = await import('../src/cloud/auth');

const person = (uid: string, name: string) => ({ uid, name, email: `${uid}@example.com`, photo: null, verified: true, password: true, google: false });
const A = person('uA', 'Alena');
const B = person('uB', 'Bedřich');
type User = typeof A;
/** Firebase's own user objects. */
let reload: () => void = () => undefined;
let google = false;
const fbUser = (u: User) => ({ uid: u.uid, displayName: u.name, email: u.email, photoURL: null, emailVerified: true, providerData: [{ providerId: 'password' }, ...(google ? [{ providerId: 'google.com' }] : [])], reload: async () => reload() });
let current: ReturnType<typeof fbUser> | null = null;
Object.defineProperty(authInstance, 'currentUser', { configurable: true, get: () => current });

let log: string[] = [];
let reauth: () => void = () => undefined;
Object.assign(authApi, {
  signOut: async () => {
    log.push(`out ${current?.uid}`);
    current = null;
  },
  EmailAuthProvider: { credential: (e: string, p: string) => `${e}/${p}` },
  reauthenticateWithCredential: async (u: { uid: string }) => {
    log.push(`reauth ${u.uid}`);
    reauth();
  },
  updatePassword: async (u: { uid: string }) => void log.push(`password ${u.uid}`),
  GoogleAuthProvider: Object.assign(
    class {
      addScope() {}
      setCustomParameters() {}
    },
    { credentialFromResult: () => ({ accessToken: 'token-A' }) },
  ),
  linkWithPopup: async (u: unknown) => {
    google = true;
    current = fbUser(A); // read again with Google among its providers
    return { user: u };
  },
});

const open = newProject();
const host: Record<string, unknown> = {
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
const c = ctrl as unknown as { accountTold(u: unknown): void; doSignOut(uid?: string): Promise<void>; doConnectGoogle(): Promise<void>; doSignIn(same?: string): Promise<void>; guestOwner: string | null };
const dlg = document.querySelector<HTMLDialogElement>('dialog.cloud-dialog')!;
const TOKENS = 'aidraft.google.tokens';
const tokens = () => (JSON.parse(localStorage.getItem(TOKENS) ?? 'null') as { uid: string } | null)?.uid ?? null;
/** Firebase has the account (its Drive access stored by the window it signed in from). */
const inFirebase = (u: User | null) => {
  auth.uid = u?.uid ?? '';
  current = u && fbUser(u);
  if (u) localStorage.setItem(TOKENS, JSON.stringify({ access: 'x', exp: Date.now() + 3_600_000, uid: u.uid }));
  else localStorage.removeItem(TOKENS);
};
const sign = (u: User | null) => {
  inFirebase(u);
  c.accountTold(u);
};
const begin = async (unsent = true) => {
  during = reauth = reload = () => undefined;
  google = false;
  sign(null);
  sign(A);
  await wait();
  await db.sync_queue.clear();
  if (unsent) await db.sync_queue.add({ kind: 'yjs', key: 'pZkouska', uid: A.uid, createdAt: 1 } as never);
  alerts.length = asks.length = 0;
  log = [];
};
/** Signs out as from the menu: the question answered with `answer` („Odhlásit se“, „Zrušit“). */
const signOut = async (answer = 'Odhlásit se') => {
  let ended = false;
  const p = c.doSignOut().then(() => (ended = true));
  const question = () => document.querySelector<HTMLDialogElement>('.choose-dialog');
  for (let i = 0; i < 50 && !question() && !ended; i++) await wait(10);
  const d = question();
  if (d) {
    asks.push(d.textContent ?? '');
    during();
    if (d.isConnected) [...d.querySelectorAll('button')].find((b) => b.textContent === answer)!.click();
  }
  await p;
};
const state = () => [log, ctrl.user?.uid ?? null, tokens(), alerts.splice(0)];
const SAID = ['Účet se mezitím změnil, proto nebyl nikdo odhlášen. Chcete-li odhlásit současný účet, zvolte Odhlásit znovu.'];

// ---- signing out
await begin(false);
await signOut();
eq('sign out, nothing unsent: signed out without a question', [asks.length, ...state()], [0, ['out uA'], null, null, []]);
await begin();
await signOut();
eq('sign out, unsent changes: asked, signed out', [asks.length, /1 změnu, která se ještě neodeslala/.test(asks[0]), ...state()], [1, true, ['out uA'], null, null, []]);
const rest = () => asks[0].match(/Zůstan.*přihlásíte\./)?.[0];
eq('… one change: spoken of in the singular (#726)', rest(), 'Zůstane v tomto zařízení a odešle se, až se tímto účtem znovu přihlásíte.');
await begin();
await db.sync_queue.add({ kind: 'drive-version', key: 'v1', uid: A.uid, createdAt: 2 } as never);
await signOut('Zrušit');
eq('… a change and a version are two', rest(), 'Zůstanou v tomto zařízení a odešlou se, až se tímto účtem znovu přihlásíte.');
await begin(false);
await db.sync_queue.add({ kind: 'drive-version', key: 'v1', uid: A.uid, createdAt: 2 } as never);
await signOut('Zrušit');
eq('… one version alone', rest(), 'Zůstane v tomto zařízení a odešle se, až se tímto účtem znovu přihlásíte.');
await begin();
await signOut('Zrušit');
eq('… „Zrušit“: nothing', [asks.length, ...state()], [1, [], 'uA', 'uA', []]);
{
  // As between two browser windows: the other one stores its account at once, this one's Firebase finds it 0.8 s later.
  await begin();
  let left = 0;
  const leave = ctrl.leave.bind(ctrl);
  during = () => {
    localStorage.setItem(TOKENS, JSON.stringify({ access: 'y', exp: Date.now() + 3_600_000, uid: B.uid }));
    setTimeout(() => {
      sign(B);
      ctrl.leave = async () => void left++; // a project of the new account is not left
    }, 800);
  };
  await signOut();
  ctrl.leave = leave;
  eq('agreed to before this window knows of the other account: it stays, with its Drive access – said', [asks.length, left, ...state()], [1, 0, [], 'uB', 'uB', SAID]);
  await begin(false);
  during = () => undefined;
  setTimeout(() => sign(B), 800);
  await signOut();
  eq('… the same without a question', [asks.length, ...state()], [0, [], 'uB', 'uB', SAID]);
  // Firebase fails to sign out: the app does (as before).
  await begin(false);
  const works = authApi.signOut;
  authApi.signOut = async () => {
    throw new Error('storage');
  };
  await signOut();
  authApi.signOut = works;
  eq('Firebase fails: signed out in the app', state(), [[], null, null, []]);
}
await begin();
during = () => sign(B);
await signOut();
eq('agreed to after another account signed in: it stays, with its Drive access – said', [asks.length, ...state()], [1, [], 'uB', 'uB', SAID]);
await begin();
during = () => inFirebase(B);
await signOut();
eq('… also when Firebase knows of it before the app', [asks.length, ...state()], [1, [], 'uA', 'uB', SAID]);
await begin();
during = () => sign(null);
await signOut();
eq('signed out meanwhile: nothing to do, nothing said', state(), [[], null, null, []]);
await begin();
during = () => {
  sign(B);
  sign(A);
};
await signOut();
eq('the account changed and came back: the question closed with the change, nobody is signed out', [document.querySelectorAll('.choose-dialog').length, ...state()], [0, [], 'uA', 'uA', []]);
await begin();
const early = signOut();
sign(B);
await early;
eq('another account before the question: not asked, it stays', [asks.length, ...state()], [0, [], 'uB', 'uB', SAID]);
{
  // Another account right after Firebase signed the first one out.
  await begin(false);
  const real = authApi.signOut as () => Promise<void>;
  authApi.signOut = async () => {
    await real();
    sign(B);
  };
  await signOut();
  authApi.signOut = real;
  eq('another account signed in right after: it stays', state(), [['out uA'], 'uB', 'uB', []]);
}
{
  // A project on its way to a new place (#765): asked before anything is left; refused, or the account changed meanwhile
  const h = host as unknown as { beforeSignOut?: () => Promise<boolean> };
  const got: unknown[] = [];
  const during: boolean[] = [];
  for (const step of [async () => (during.push(ctrl.signingOut), false), async () => (sign(B), true), async () => true]) {
    await begin(false);
    h.beforeSignOut = step;
    await signOut();
    got.push(state());
  }
  delete h.beforeSignOut;
  eq('a save to a new place: refused = signed in; another account meanwhile stays; else signed out', got, [[[], 'uA', 'uA', []], [[], 'uB', 'uB', SAID], [['out uA'], null, null, []]]);
  eq('… the window is not closed meanwhile (D-225), after it it may be', [during, ctrl.signingOut], [[true], false]);
}
{
  // The question about a colleague's project that can't be stored.
  await begin(false);
  c.guestOwner = A.uid;
  host.mayCloseShared = async () => {
    sign(B);
    return true;
  };
  await signOut();
  eq('closing a colleague’s project agreed to after the change: the other account stays', state(), [[], 'uB', 'uB', SAID]);
  // The Bible's question is the browser's own: it stops the window, the other account is found out after it.
  await begin(false);
  c.guestOwner = A.uid;
  const seen: boolean[] = [];
  host.mayCloseShared = async (_uid: string, _stored: unknown, still: () => Promise<boolean>) => {
    const till = Date.now() + 350;
    while (Date.now() < till);
    setTimeout(() => sign(B), 800);
    seen.push(await still());
    return seen[0];
  };
  await signOut();
  delete host.mayCloseShared;
  c.guestOwner = null;
  eq('… also when the question stopped the window', [seen, ...state()], [[false], [], 'uB', 'uB', SAID]);
  await begin(false);
  c.guestOwner = A.uid;
  host.mayCloseShared = async () => (sign(B), false);
  await signOut();
  eq('… also when the question closed with the change', state(), [[], 'uB', 'uB', SAID]);
  await begin(false);
  c.guestOwner = A.uid;
  host.mayCloseShared = async () => false;
  await signOut();
  delete host.mayCloseShared;
  c.guestOwner = null;
  eq('… refused by the user: stays signed in, nothing said', state(), [[], 'uA', 'uA', []]);
}
{
  // While it waits, nothing can be done in the window.
  const busy = () => document.querySelector<HTMLDialogElement>('.cloud-busy');
  await begin(false);
  const p = signOut();
  await wait(300);
  const esc = new Event('cancel', { cancelable: true });
  busy()?.dispatchEvent(esc);
  let keys = 0;
  const heard = () => void keys++;
  window.addEventListener('keydown', heard);
  busy()?.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
  window.removeEventListener('keydown', heard);
  const seen = [busy()?.open, busy()?.textContent, esc.defaultPrevented, ctrl.signingOut, keys];
  busy()?.close();
  await wait();
  seen.push(busy()?.open);
  await p;
  eq('„Odhlašuji…“ covers the window, Esc does not close it; then it is gone', [seen, busy(), ctrl.signingOut, ...state()], [[true, 'Odhlašuji…', true, true, 0, true], null, false, ['out uA'], null, null, []]);
  // The project is left slowly (offline): covered until Firebase has signed out.
  await begin(false);
  const leaves = ctrl.leave;
  const works = authApi.signOut as () => Promise<void>;
  const at: unknown[] = [];
  const look = () => void at.push([busy()?.open, ctrl.signingOut]);
  ctrl.leave = async () => {
    await wait(50);
    look();
  };
  authApi.signOut = async () => {
    look();
    await works();
  };
  await signOut();
  authApi.signOut = works;
  eq('… until the account is signed out', [at, busy(), ctrl.signingOut, ...state()], [[[true, true], [true, true]], null, false, ['out uA'], null, null, []]);
  await begin(false);
  ctrl.leave = async () => {
    throw new Error('leave');
  };
  const failed = await signOut().then(() => '', (e: Error) => e.message);
  ctrl.leave = leaves;
  eq('… never left covered by an error', [failed, busy(), ctrl.signingOut], ['leave', null, false]);
  // The app itself (main.ts can't run here): asks again after the Bible's question, the window isn't closed meanwhile.
  const main = readFileSync('src/main.ts', 'utf8');
  eq('main.ts: the account checked right after the Bible’s question', /if \(!\(await bibleView\.confirmLeave\(\)\) \|\| !\(await seen\(\)\)\) return false;/.test(main), true);
  eq('main.ts: the window is not closed while signing out', [/installLastWords\(window, document, \{[\s\S]{0,1200}unsaved: \(\) => [^\n]*\|\| cloud\.signingOut\b/.test(main), /new WindowClosing\(\{\s*signingOut: \(\) => cloud\.signingOut,/.test(main)], [true, true]);
  // A message stopped the window while it waited: Firebase stood still too.
  await begin(false);
  const q = signOut();
  await wait(100);
  const till = Date.now() + 1900;
  while (Date.now() < till);
  setTimeout(() => sign(B), 800);
  await q;
  eq('the window stopped while waiting: waited again, the other account stays', state(), [[], 'uB', 'uB', SAID]);
}

// ---- the account menu opened before the change
const item = (text: RegExp) => {
  document.querySelector<HTMLButtonElement>('.account-btn')!.click();
  return [...document.querySelectorAll<HTMLElement>('.ctx-item')].find((b) => text.test(b.textContent ?? ''))!;
};
await begin();
const out = item(/^Odhlásit \(uA/);
const paletteOut = ctrl.signOutItems()[0].action!;
sign(B);
out.click();
paletteOut();
await wait(1400);
eq('„Odhlásit (A)“ from a menu and the palette of before: the other account stays', [asks.length, ...state()], [0, [], 'uB', 'uB', [...SAID, ...SAID]]);

// ---- a new password
const fill = (name: string, v: string) => void (dlg.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = v);
const password = async () => {
  await begin(false);
  item(/^Změnit heslo/).click();
  fill('current', 'stare-heslo');
  fill('next', 'nove-dlouhe-heslo-123');
  return dlg.querySelector('form')!;
};
const submit = async (f: HTMLFormElement) => {
  f.dispatchEvent(new Event('submit', { cancelable: true }));
  await wait();
};
await submit(await password());
eq('new password: changed, said', [log, dlg.open, dlg.querySelector('h2')?.textContent], [['reauth uA', 'password uA'], true, 'Heslo je změněné']);
dlg.close();
let form = await password();
sign(B);
eq('new password, another account signed in: the dialog closes', dlg.open, false);
await submit(form);
eq('… and sent all the same (the form is gone): nothing changed, nothing shown', [log, dlg.open], [[], false]);
form = await password();
reauth = () => sign(B);
await submit(form);
eq('new password, another account while the current one is checked: nothing changed or shown', [log, dlg.open], [['reauth uA'], false]);
form = await password();
const update = authApi.updatePassword;
authApi.updatePassword = async (u: { uid: string }) => {
  log.push(`password ${u.uid}`);
  sign(B);
};
await submit(form);
authApi.updatePassword = update;
eq('new password, another account just after it was changed: nothing shown to it', [log, dlg.open], [['reauth uA', 'password uA'], false]);
form = await password();
inFirebase(B);
await submit(form);
eq('new password, Firebase knows of it first: said in the dialog, nothing changed', [log, dlg.querySelector('.acc-error')?.textContent], [[], 'Účet se mezitím změnil – heslo se nezměnilo.']);
dlg.close();
eq('… the call itself refuses another account', await changePassword('a', 'b', A.uid).then(() => '', (e: Error) => e.message), 'Účet se mezitím změnil – heslo se nezměnilo.');

// ---- Google Drive
await begin(false);
await c.doConnectGoogle();
eq('Drive connected: the account stays signed in, its access stored', [ctrl.user?.uid, (ctrl.user as User | null)?.google, tokens(), alerts.splice(0)], ['uA', true, 'uA', []]);
await begin(false);
reload = () => inFirebase(null);
await c.doConnectGoogle();
eq('Drive connected, the account signed out just before the end: said, never taken for signed in', alerts.splice(0), ['Google Disk se nepodařilo připojit.\nMezitím se změnil přihlášený účet. Zkuste to znovu.']);
reload = () => undefined;
await begin(false);
reload = () => sign(B);
await c.doConnectGoogle();
eq('Drive connected, another account just before the end: nothing said to it', [ctrl.user?.uid, tokens(), alerts.splice(0)], ['uB', 'uB', []]);
await begin(false);
reload = () => sign(B);
eq('… the call itself', await connectGoogle().then(() => '', (e: Error) => e.message), 'Mezitím se změnil přihlášený účet. Zkuste to znovu.');
await begin(false);
localStorage.removeItem(TOKENS);
c.accountTold(A);
let started = 0;
ctrl.connectDrive = async () => void started++;
item(/Google Disk/).click();
eq('„Připojit Google Disk“ from the menu: started', started, 1);
const drive = item(/Google Disk/);
sign(B);
started = 0;
drive.click();
eq('„Připojit Google Disk“ from a menu of before: not started for the other account, said', [started, alerts.splice(0)], [0, ['Účet se mezitím změnil. Otevřete nabídku účtu znovu.']]);
await begin(false);
const pw = item(/^Změnit heslo/);
sign(B);
pw.click();
eq('„Změnit heslo“ from a menu of before: said, no dialog', [dlg.open, alerts.splice(0)], [false, ['Účet se mezitím změnil. Otevřete nabídku účtu znovu.']]);
// Drive access of a Google account = signing in again.
await begin(false);
authApi.signInWithPopup = async () => {
  throw new Error('zavřeno');
};
await c.doSignIn(A.uid);
eq('Drive access given again fails: said', alerts.splice(0).length, 1);
authApi.signInWithPopup = async () => {
  sign(B);
  throw new Error('zavřeno');
};
await c.doSignIn(A.uid);
eq('… not to another account', [ctrl.user?.uid, alerts.splice(0)], ['uB', []]);

// A shared project opened by its link goes the way of its card: the app asks and leaves the open one first (#761)
{
  const pid = 'abcdefghijKLMNOPQRST';
  const went: string[] = [];
  const real = ctrl.openCloud;
  ctrl.openCloud = async (p: string) => (went.push(`at once ${p}`), true);
  host.openShared = async (p: string) => void went.push(p);
  ctrl.openSharedPrompt();
  const input = dlg.querySelector('input')!;
  input.value = `aidraft://project/${pid}`;
  [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Otevřít')!.click();
  await wait();
  delete host.openShared;
  ctrl.openCloud = real;
  eq('#761 the link of a shared project: the open project is left as by its card', went, [pid]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
