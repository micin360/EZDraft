// #632 (D-225): a question about the account (signing out, a new password, Google Drive) counts only for the account it was
// asked of. Another one signed in from another window meanwhile is never signed out, nor is anything of it changed.
import './dom-setup';
import 'fake-indexeddb/auto';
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
/** What happens while the question is open; then it is agreed to. */
let during: () => void = () => undefined;
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) {
  t.alert = (m: unknown) => void alerts.push(String(m));
  t.confirm = (m: unknown) => {
    asks.push(String(m));
    during();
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
const c = ctrl as unknown as { accountTold(u: unknown): void; doSignOut(uid?: string): Promise<void>; doConnectGoogle(): Promise<void>; guestOwner: string | null };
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
const state = () => [log, ctrl.user?.uid ?? null, tokens(), alerts.splice(0)];
const SAID = ['Účet se mezitím změnil, proto se nikdo neodhlásil. Chcete-li odhlásit současný účet, zvolte Odhlásit znovu.'];

// ---- signing out
await begin(false);
await c.doSignOut();
eq('sign out, nothing unsent: signed out without a question', [asks.length, ...state()], [0, ['out uA'], null, null, []]);
await begin();
await c.doSignOut();
eq('sign out, unsent changes: asked, signed out', [asks.length, ...state()], [1, ['out uA'], null, null, []]);
await begin();
during = () => sign(B);
await c.doSignOut();
eq('agreed to after another account signed in: it stays, with its Drive access – said', [asks.length, ...state()], [1, [], 'uB', 'uB', SAID]);
await begin();
during = () => inFirebase(B);
await c.doSignOut();
eq('… also when Firebase knows of it before the app', [asks.length, ...state()], [1, [], 'uA', 'uB', SAID]);
await begin();
during = () => sign(null);
await c.doSignOut();
eq('signed out meanwhile: nothing to do, nothing said', state(), [[], null, null, []]);
await begin();
during = () => {
  sign(B);
  sign(A);
};
await c.doSignOut();
eq('the same account back: signed out', state(), [['out uA'], null, null, []]);
await begin();
const early = c.doSignOut();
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
  await c.doSignOut();
  authApi.signOut = real;
  eq('another account signed in right after: it stays', state(), [['out uA'], 'uB', 'uB', []]);
}
{
  // The question about a colleague's project that can't be stored.
  await begin(false);
  c.guestOwner = A.uid;
  host.mayCloseShared = async () => {
    sign(B);
    return true;
  };
  await c.doSignOut();
  delete host.mayCloseShared;
  c.guestOwner = null;
  eq('closing a colleague’s project agreed to after the change: the other account stays', state(), [[], 'uB', 'uB', SAID]);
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
await wait();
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
inFirebase(B);
await submit(form);
eq('new password, Firebase knows of it first: said in the dialog, nothing changed', [log, dlg.querySelector('.acc-error')?.textContent], [[], 'Účet se mezitím změnil – heslo se nezměnilo.']);
dlg.close();
eq('… the call itself refuses another account', await changePassword('a', 'b', A.uid).then(() => '', (e: Error) => e.message), 'Účet se mezitím změnil – heslo se nezměnilo.');
// Another dialog (here the sign-in) is not closed by a change of the account.
await begin(false);
sign(null);
await ctrl.signInInteractive();
sign(B);
eq('the sign-in dialog stays as it was before', dlg.open, true);
dlg.close();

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
eq('… the call itself', await connectGoogle().then(() => '', (e: Error) => e.message), 'Mezitím se změnil přihlášený účet. Zkuste to znovu.');
await begin(false);
localStorage.removeItem(TOKENS);
c.accountTold(A);
const drive = item(/Google Disk/);
sign(B);
let started = 0;
ctrl.connectDrive = async () => void started++;
drive.click();
eq('„Připojit Google Disk“ from a menu of before: not started for the other account', started, 0);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
