// #660 (D-183): the shared title renamed by the owner and a Správce – the real controllers of everybody over the in-memory
// Firestore: who may, what the others see, the owner's file never renamed, two at once, no connection, the role lost.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { auth, bytes, rules, store, txBetween, txFail } from './fakes/firebase';
import type { Project } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** Without the marks that keep a name's direction. */
const plain = (m: unknown) => String(m).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
/** The dialogs (an answer the user must see). */
const alerts: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) t.alert = (m: unknown) => void alerts.push(plain(m));
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
const { SyncEngine } = await import('../src/cloud/engine');
const { connectivity } = await import('../src/local/connectivity');
const { getDoc, putDoc, shareKey, titleKey, titleToldKey, updateDoc } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController, TITLE_SEEN_MS } = await import('../src/cloud/controller');
const { renameCloudProject } = await import('../src/cloud/firestore');
const { NoticeQueue } = await import('../src/notices');

const person = (uid: string, name: string) => ({ uid, name, email: `${uid}@example.com`, photo: null, verified: true, password: true, google: false });
const OWNER = person('own', 'Alena');
const ADMIN = person('adm', 'Bohdan');
const EDITOR = person('edi', 'Cyril');
const VIEWER = person('vie', 'Dana');
const pid = 'pTitle660';
const TEAM = {
  people: [ADMIN, EDITOR, VIEWER].map((p) => p.email),
  roles: { [ADMIN.email]: 'admin', [EDITOR.email]: 'editor', [VIEWER.email]: 'viewer' } as Record<string, string>,
  joined: [ADMIN, EDITOR, VIEWER].map((p) => p.email),
  declined: [],
};
rules.getMissing = true;
const as = (p: typeof OWNER) => {
  auth.uid = p.uid;
  auth.email = p.email;
};
const base = newProject();
base.blocks = [{ id: 'b1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }];
base.share = { pid, owner: OWNER.uid };
const seed = new SyncEngine();
seed.seed(base);
store.set(`projects/${pid}`, { owner: OWNER.uid, ownerName: 'Alena', ownerEmail: OWNER.email, link: 'off', visitors: [], title: 'Film', stateVersion: 'v0' });
store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(Y.encodeStateAsUpdate(seed.doc)) });
store.set(`teams/${pid}`, { ...TEAM });
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
const net = async (on: boolean) => {
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  if (on) connectivity.report(true);
  await settle(8);
};
await net(true);

const team = (over: object = {}) => {
  const { F } = fire;
  return F.updateDoc(F.doc(fire.db, 'teams', pid), { ...TEAM, ...over });
};
const fire = await (await import('./fakes/firebase')).firebase();

type CloudControllerT = InstanceType<typeof CloudController>;
type Priv = { setUser(u: unknown): void; user: unknown; info: { title: string; member?: string | null } | null; accountTurn: number };
async function side(user: typeof OWNER) {
  as(user);
  for (const id of ['account', 'presence', 'cloud-status']) {
    document.getElementById(id)?.removeAttribute('id');
    const e = document.createElement('div');
    e.id = id;
    document.body.append(e);
  }
  let open: Project = JSON.parse(JSON.stringify(base)) as Project;
  const own = user === OWNER;
  if (!own) delete open.share;
  const bar = new NoticeQueue();
  const me = { user, own, bar, project: () => open, mine: true, file: 'Film', hub: false, said: [] as string[], files: [] as string[], drawn: 0 };
  const host = {
    editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
    paperWrap: document.createElement('div'),
    project: () => open,
    loadShared: (p: Project) => void (open = p),
    applyRemote() {},
    setReadOnly() {},
    stateChanged: () => {
      me.drawn++;
      (ctrl as CloudControllerT | undefined)?.titleCheck(); // as the app's window title
    },
    mayOpenOwn: () => me.mine,
    setShare() {},
    openHub() {},
    keepUnsaved() {},
    saveConflictCopy: async () => true,
    locKey: () => null,
    currentFile: () => null,
    fileChanged() {},
    saveCurrent: async () => true,
    hubShown: () => me.hub,
    projectName: () => (own ? me.file : 'nikdy'),
    asFileName: (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim(),
    renameFile: (n: string) => void me.files.push(n),
    say: (t: string, kind?: string) => {
      me.said.push(plain(t));
      bar.offer({ text: plain(t), conflicts: 0, copies: 0, stay: true, ...(kind ? { kind } : {}) });
    },
    unsay: (kind: string) => {
      const had = bar.has(kind);
      if (bar.unsay(kind, me.hub)) bar.close();
      return had;
    },
    saying: (kind: string) => bar.has(kind),
  };
  let ctrl: CloudControllerT | undefined = undefined as CloudControllerT | undefined;
  ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog.cloud-dialog');
  const priv = ctrl as unknown as Priv;
  priv.user = user;
  const opened = await ctrl.openCloud(pid, own);
  if (!opened) eq(`${user.name}: otevřeno`, [opened, alerts], [true, []]);
  await settle(5);
  return Object.assign(me, { ctrl, priv, dlg: dialogs[dialogs.length - 1] });
}
type Side = Awaited<ReturnType<typeof side>>;
const owner = await side(OWNER);
const admin = await side(ADMIN);
const editor = await side(EDITOR);
const viewer = await side(VIEWER);
const all = [owner, admin, editor, viewer];
const title = () => store.get(`projects/${pid}`)?.title;
const seen = () => all.map((s) => s.priv.info?.title);
const everywhere = (t: string) => [t, t, t, t];
const clear = () => {
  alerts.length = 0;
  all.forEach((s) => ((s.said.length = 0), (s.files.length = 0), s.bar.drop()));
};
const waits = async (s: Side) => !!(await getDoc(titleKey(s.user.uid, pid)));
/** „Přejmenovat…“ answered with `name` (`before` runs while the question is open). */
const rename = async (s: Side, name: string | null, before?: () => unknown) => {
  const done = s.ctrl.renameShared();
  await settle(3);
  const d = document.querySelector<HTMLDialogElement>('dialog.prompt-dialog[open]');
  if (!d) return void (await done);
  const offered = d.querySelector('input')!.value;
  await before?.();
  if (name !== null) {
    d.querySelector('input')!.value = name;
    d.querySelector('form')!.dispatchEvent(Object.assign(new Event('submit', { cancelable: true }), { submitter: d.querySelector('button.primary') }));
  }
  d.close();
  await done;
  await settle(8);
  return offered;
};
const buttons = (s: Side) => [...s.dlg.querySelectorAll<HTMLElement>('.share-name')].filter((e) => !e.hidden).flatMap((e) => [...e.querySelectorAll<HTMLElement>('.share-row')].filter((r) => !r.hidden).flatMap((r) => [...r.querySelectorAll('button')]));
const press = async (s: Side, text: string) => {
  buttons(s).find((b) => b.textContent === text)!.click();
  await settle(10);
};
/** Long enough to have seen the names in the dialog (a click in the moment they change does nothing, #678). */
const look = () => new Promise((r) => setTimeout(r, TITLE_SEEN_MS + 50));
const heading = (s: Side) => s.dlg.querySelector('h2')?.textContent;

// ---- who may
eq('only a Správce is offered it (the owner renames the file)', all.map((s) => s.ctrl.canRenameShared), [false, true, false, false]);
for (const s of [editor, viewer]) {
  as(s.user);
  eq(`${s.user.name}: not asked, nothing changed`, [await rename(s, 'Jejich'), title()], [undefined, 'Film']);
  eq(`${s.user.name}: refused also when sent`, await renameCloudProject(pid, 'Jejich', ['Film'], s.user).catch((e: Error) => e.name), 'NotManagerError');
}

// ---- a Správce renames: everybody sees it, the owner's file stays
editor.ctrl.openShare();
owner.ctrl.openShare();
await settle(5);
eq('the same names: the owner is offered nothing', buttons(owner).length, 0);
as(ADMIN);
eq('the question offers the name now', await rename(admin, '  Noční\u200b vlak '), 'Film');
eq('renamed for everybody', [title(), seen()], ['Noční vlak', everywhere('Noční vlak')]);
eq('… in the open dialogs', [heading(editor), heading(owner)], ['Sdílet „Noční vlak“', 'Sdílet „Noční vlak“']);
eq('#694 … named by the heading, so by the new name too; with fields in it no text is read', [owner.dlg.getAttribute('aria-labelledby') === owner.dlg.querySelector('h2')?.id, owner.dlg.hasAttribute('aria-label'), owner.dlg.hasAttribute('aria-describedby')], [true, false, false]);
eq('… remembered for opening without a connection', ((await getDoc(shareKey(VIEWER.uid, pid)))?.info as { info: { title: string } }).info.title, 'Noční vlak');
eq('… the owner is told, nobody else, the file is not renamed', [owner.said.length, owner.said[0]?.includes('„Noční vlak“') && owner.said[0].includes('„Film“'), admin.said, editor.said, owner.files], [1, true, [], [], []]);
eq('… and the owner chooses in the dialog', buttons(owner).map((b) => b.textContent), ['Převzít název', 'Vrátit můj název']);
eq('… an editor doesn’t', buttons(editor).length, 0);
as(OWNER);
await look();
await press(owner, 'Převzít název');
eq('taken over: the file gets the name, the dialog closes', [owner.files, owner.dlg.open], [['Noční vlak'], false]);
owner.file = 'Noční vlak';
await owner.ctrl.renamed('Noční vlak', 'Film');
eq('… nothing is sent for it', [title(), owner.said.length], ['Noční vlak', 1]);
clear();
as(ADMIN);
await rename(admin, 'Den: noc');
as(OWNER);
owner.ctrl.openShare();
await settle(5);
await press(owner, 'Vrátit můj název');
eq('given back: everybody has the owner’s name, nothing more is offered', [title(), seen(), buttons(owner).length], ['Noční vlak', everywhere('Noční vlak'), 0]);
eq('… the focus isn’t lost with the button', document.activeElement === owner.dlg.querySelector('h2'), true);
clear();
as(ADMIN);
await rename(admin, 'Den: noc');
as(OWNER);
eq('… the same name from a Správce again: the owner is told again', [owner.said.length, owner.said[0]?.includes('„Den: noc“')], [1, true]);
clear();
await net(false);
await look();
await press(owner, 'Vrátit můj název');
eq('given back offline: it waits, the focus isn’t lost', [buttons(owner).length, owner.dlg.querySelector('.share-name')!.textContent!.includes('čeká'), document.activeElement === owner.dlg.querySelector('h2')], [0, true, true]);
await net(true);
eq('… sent later', [title(), seen()], ['Noční vlak', everywhere('Noční vlak')]);
owner.dlg.close();
editor.dlg.close();

// ---- #678: only the last valid name is told, and only while it is true
{
  const inBar = (s: Side) => [s.bar.shown, ...(s.bar as unknown as { waiting: { text: string }[] }).waiting].flatMap((n) => (n ? [n.text] : []));
  const names = (s: Side) => inBar(s).map((t) => /„([^“]*)“/.exec(t)?.[1] ?? t);
  const other = (text: string) => owner.bar.offer({ text, conflicts: 1, copies: 0 });
  const give = async (name: string) => {
    as(ADMIN);
    await renameCloudProject(pid, name, [String(title())], ADMIN);
    await settle(10);
    as(OWNER);
  };
  const OWN = 'Noční vlak';
  clear();
  await give('n1');
  other('Konflikt');
  await give('n2');
  eq('#678 renamed twice: the newer name in the place of the older one', names(owner), ['n2', 'Konflikt']);
  owner.bar.close();
  await give('n3');
  other('Role');
  await give('n4');
  eq('… waiting behind another message: the last one only, the others in their order', names(owner), ['Konflikt', 'Role', 'n4']);
  await give(OWN);
  eq('… the owner’s name again: nothing about names left', names(owner), ['Konflikt', 'Role']);
  clear();
  await give('n5');
  other('Konflikt');
  owner.ctrl.openShare();
  await settle(5);
  await press(owner, 'Vrátit můj název');
  eq('… given back: the notice goes, the next one is shown', [title(), names(owner)], [OWN, ['Konflikt']]);
  owner.dlg.close();
  clear();
  await give('n6');
  await give('n7');
  owner.bar.close();
  owner.ctrl.projectShown();
  await settle(10);
  eq('… the last one closed: no older one comes', [names(owner), owner.said.length], [[], 2]);
  owner.file = 'Mimo';
  owner.ctrl.titleCheck();
  await settle(10);
  eq('… nor when the file gets yet another name', names(owner), []);
  owner.file = OWN;
  await give('n8');
  owner.file = 'Jinde';
  owner.ctrl.titleCheck(); // renamed in another window
  await settle(10);
  eq('the file renamed in another window: the notice has its name now', inBar(owner).map((t) => [t.includes('„n8“'), t.includes('„Jinde“')]), [[true, true]]);
  owner.file = 'n8';
  owner.ctrl.titleCheck();
  eq('… to the shared name: it goes', inBar(owner), []);
  owner.file = OWN;
  await give('n9');
  owner.file = 'Moje';
  await owner.ctrl.renamed('Moje', OWN);
  await settle(5);
  eq('the owner’s file renamed: said in the place of the older one', [inBar(owner).length, inBar(owner)[0]?.includes('jen u vás'), names(owner)], [1, true, ['n9']]);
  await give('n10');
  eq('… and that one replaced by the next name', [names(owner), inBar(owner)[0]?.includes('jen u vás')], [['n10'], false]);
  await owner.ctrl.renamed('Moje', 'Něco');
  await give('Moje');
  eq('… gone when the Správce gives the owner’s name', inBar(owner), []);

  // Buttons of the dialog: the names the user sees, never those of the last moment
  clear();
  await give('n11');
  owner.ctrl.openShare();
  await settle(5);
  await give('n12');
  await press(owner, 'Převzít název');
  eq('a click in the moment the name changes takes nothing, said', [owner.files, owner.dlg.open, owner.dlg.querySelector('.share-name')!.textContent!.includes('právě změnily'), heading(owner)], [[], true, true, 'Sdílet „n12“']);
  await press(owner, 'Vrátit můj název');
  eq('… nor gives back', title(), 'n12');
  await look();
  await press(owner, 'Převzít název');
  eq('… a click after it was seen does', [owner.files, owner.dlg.open], [['n12'], false]);

  // Under the Projects page
  clear();
  await give('n13');
  other('Konflikt');
  owner.hub = true;
  await give('n14');
  await give('n15');
  owner.hub = false;
  owner.ctrl.projectShown();
  await settle(10);
  eq('renamed under the Projects page: the last one, in its place', [names(owner), owner.bar.uncover()], [['n15', 'Konflikt'], false]);
  owner.hub = true;
  await give('n15b');
  eq('… not true under it any more: known at once, the next message isn’t shown there', [owner.bar.has(`title:${pid}`), owner.bar.shown?.text.includes('n15')], [false, true]);
  await give('Moje');
  eq('… but when it is left', [owner.bar.uncover(), owner.bar.close()?.text], [true, 'Konflikt']);
  owner.hub = false;

  // Two names in one moment: the older one is never told
  clear();
  const quick = owner.ctrl as unknown as { sharedTitle(t: string): void };
  quick.sharedTitle('q1');
  quick.sharedTitle('q2');
  await settle(10);
  eq('two names in one moment: only the last one is told', [names(owner), owner.said.length], [['q2'], 1]);
  quick.sharedTitle('Moje');
  await settle(10);

  /** `then` runs while the telling of a name is being recorded. */
  const during = async (name: string, then: () => void) => {
    let once = true;
    Object.defineProperty(owner, 'hub', { configurable: true, enumerable: true, get: () => (once && queueMicrotask(then), (once = false)) });
    quick.sharedTitle(name);
    await settle(10);
    Object.defineProperty(owner, 'hub', { configurable: true, enumerable: true, writable: true, value: false });
  };
  clear();
  await during('q3', () => quick.sharedTitle('q4'));
  eq('… also when the older one is being told', [names(owner), owner.said.length], [['q4'], 1]);
  clear();
  await during('Moje', () => undefined);
  store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'q5' });
  await during('q5', () => void owner.ctrl.leave());
  eq('the session ended while a name is being told: not told', names(owner), []);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… but when it is connected again', names(owner), ['q5']);
  clear();
  const late = owner.ctrl.renamed('Moje', 'Jiný dřív');
  void owner.ctrl.leave();
  await late;
  eq('the file renamed as the session ends: nothing said of that project', owner.said, []);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  await give('Moje');
  clear();
  await net(false);
  const own = owner.ctrl as unknown as { loads: number };
  const renaming = owner.ctrl.renamed('Moje 9', 'Moje');
  own.loads++; // another project is loaded at once
  await renaming;
  eq('renamed offline, another project open right after: not said over it, it waits', [names(owner), await waits(owner)], [[], true]);
  own.loads--;
  await net(true);
  await give('Moje');

  // „Vrátit můj název“ too late: the name in the notice is not the one now
  clear();
  await give('n15c');
  owner.ctrl.openShare();
  await settle(5);
  txBetween.fn = () => void store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'n15d' });
  await press(owner, 'Vrátit můj název');
  eq('given back too late: told in the dialog, the notice of the older name goes', [alerts.length, names(owner)], [1, []]);
  owner.file = 'Moje 2';
  owner.ctrl.titleCheck();
  await settle(5);
  eq('the file renamed elsewhere while the dialog is open: it shows that', owner.dlg.querySelector('.share-name')!.textContent!.includes('Moje 2'), true);
  await press(owner, 'Vrátit můj název');
  eq('… and a click at that moment does nothing', title(), 'n15d');
  owner.dlg.close();
  owner.file = 'Moje';

  // Another project loaded over a notice not read, and over a closed one
  for (const closed of [false, true]) {
    clear();
    await give(closed ? 'z1' : 'z2');
    if (closed) owner.bar.close();
    owner.ctrl.noticesDropped();
    owner.bar.drop();
    await owner.ctrl.leave();
    await owner.ctrl.openCloud(pid, true);
    await settle(10);
    eq(`another project and back, the notice ${closed ? 'closed: not told again' : 'not read: told again'}`, names(owner), closed ? [] : ['z2']);
  }
  clear();
  await give('z3');
  await owner.ctrl.leave();
  const { share } = owner.project();
  delete owner.project().share;
  owner.ctrl.titleCheck();
  await settle(2);
  eq('the sharing ended: it goes', names(owner), []);
  owner.project().share = share;
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  await owner.ctrl.leave();
  owner.file = 'Moje 3';
  owner.ctrl.titleCheck();
  eq('a project being loaded (its name is there first): the next message isn’t shown for a moment', names(owner), ['z3']);
  await settle(2);
  eq('the file renamed while not connected: it goes', names(owner), []);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… told with that name when connected', [names(owner), owner.bar.shown?.text.includes('Moje 3')], [['z3'], true]);
  owner.file = 'Moje';

  // The session ended and joined again; edited in another window; signed out
  clear();
  await give('n16');
  await owner.ctrl.leave();
  eq('not connected for a while: it stays', names(owner), ['n16']);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… connected again: once', [names(owner), owner.said.length], [['n16'], 1]);
  owner.mine = false;
  await owner.ctrl.leave();
  eq('edited in another window from now on: it goes', names(owner), []);
  owner.mine = true;
  await settle(5);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… not read, so told where the project is edited', names(owner), ['n16']);
  owner.bar.close();
  owner.mine = false;
  await owner.ctrl.leave();
  owner.mine = true;
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… read and closed: not told again', names(owner), []);
  await give('n17');
  owner.priv.setUser(null);
  eq('signed out: it goes at once', names(owner), []);
  await settle(10);
  owner.priv.setUser(OWNER);
  await owner.ctrl.openCloud(pid, true);
  await settle(10);
  eq('… signed in again: told, it was not read', names(owner), ['n17']);

  // Not sent yet
  clear();
  as(ADMIN);
  await net(false);
  await rename(admin, 'c1');
  admin.bar.offer({ text: 'Role', conflicts: 1, copies: 0 });
  await rename(admin, 'c2');
  eq('two names not sent: the last one is said', names(admin), ['c2', 'Role']);
  await net(true);
  eq('… sent: it goes', [title(), names(admin)], ['c2', ['Role']]);
  clear();
  txFail.code = 'unavailable';
  await rename(admin, 'c3');
  eq('no answer: said', names(admin), ['c3']);
  admin.bar.offer({ text: 'Role', conflicts: 1, copies: 0 });
  await rename(admin, 'c3b');
  eq('… chosen again: in its place', names(admin), ['c3b', 'Role']);
  txFail.code = 'permission-denied';
  await rename(admin, 'c3c');
  eq('… the next one refused: nothing says that the older one waits', [names(admin), alerts.length], [['Role'], 1]);
  clear();
  txFail.code = 'unavailable';
  await rename(admin, 'c3');
  txFail.code = null;
  store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'c0' });
  await renameCloudProject(pid, 'c3', ['c0'], ADMIN); // sent by another window
  await settle(10);
  eq('… sent by another window: it goes', names(admin), []);
  await net(false);
  await net(true);
  clear();
  txFail.code = 'unavailable';
  await rename(admin, 'c4');
  txFail.code = null;
  await renameCloudProject(pid, 'c5', ['c3'], ADMIN); // by somebody else
  await settle(20);
  eq('… another name meanwhile: refused at once, nothing says that it waits', [title(), names(admin), alerts.length, await waits(admin)], ['c5', [], 1, false]);
  clear();
  txFail.code = 'unavailable';
  await rename(admin, 'c5b');
  txFail.code = null;
  const { deleteDocs } = await import('../src/local/db');
  await deleteDocs(titleKey(ADMIN.uid, pid)); // refused in another window
  await renameCloudProject(pid, 'c5c', ['c5'], ADMIN);
  await settle(10);
  eq('… refused in another window: nothing says that it waits', names(admin), []);
  clear();
  const at = admin.ctrl as unknown as { loads: number };
  txBetween.fn = () => {
    at.loads++; // another project is loaded while the server is asked
    throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
  };
  await rename(admin, 'c5d');
  eq('not sent, another project open by then: not said over it, it waits', [names(admin), await waits(admin)], [[], true]);
  at.loads--;
  await deleteDocs(titleKey(ADMIN.uid, pid));
  clear();
  await net(false);
  await rename(admin, 'c6');
  admin.priv.setUser(null);
  eq('… signed out: it goes', names(admin), []);
  admin.priv.setUser(ADMIN);
  await deleteDocs(titleKey(ADMIN.uid, pid));
  await net(true);
  await admin.ctrl.openCloud(pid, false);
  await settle(10);

  // Back as before
  await give(OWN);
  owner.file = OWN;
  await owner.ctrl.renamed(OWN, 'Moje');
  await settle(10);
}

// ---- the owner renames the file
clear();
owner.file = 'Vlak';
await owner.ctrl.renamed('Vlak', 'Noční vlak');
await settle(8);
eq('the owner’s file renamed: the shared title follows', [title(), seen(), owner.said], ['Vlak', everywhere('Vlak'), []]);
as(ADMIN);
await rename(admin, 'A/B');
clear();
as(OWNER);
owner.file = 'Expres';
await owner.ctrl.renamed('Expres', 'Vlak');
await settle(8);
eq('… never over a Správce’s name: said', [title(), owner.said.length, owner.said[0]?.includes('„A/B“')], ['A/B', 1, true]);
owner.file = 'A B';
await owner.ctrl.renamed('A B', 'Expres');
eq('… a file can’t have some characters: still the same name', [title(), owner.said.length], ['A/B', 1]);
await owner.ctrl.renamed('A\u200b B', 'A B');
eq('… nor is an invisible one another name', [title(), owner.said.length], ['A/B', 1]);

// ---- two at once: one name for everybody, the other is told
clear();
as(ADMIN);
await rename(admin, 'Od správce', async () => {
  as(OWNER);
  owner.file = 'Od vlastníka';
  await owner.ctrl.renamed('Od vlastníka', 'A B');
  await settle(8);
  as(ADMIN);
});
eq('renamed while the question was open: that one stays, said', [title(), seen(), alerts, await waits(admin)], ['Od vlastníka', everywhere('Od vlastníka'), ['Sdílený projekt „A/B“ se nepřejmenoval na „Od správce“ – mezitím ho někdo přejmenoval na „Od vlastníka“.'], false]);
clear();
txBetween.fn = () => void store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'Dřív' });
await rename(admin, 'Později');
eq('renamed in the very moment of sending: the same', [title(), admin.priv.info?.title, alerts.length], ['Dřív', 'Dřív', 1]);
await rename(admin, 'Znovu');
eq('… chosen again: renamed for everybody', [title(), seen()], ['Znovu', everywhere('Znovu')]);

// The same name chosen by two: nothing to refuse
eq('… the name it has already: no refusal', await renameCloudProject(pid, 'Znovu', ['Dávno'], ADMIN).then(() => 'ok', (e: Error) => e.name), 'ok');
// Another window of the account chose again while this one was sending: its choice waits, and is sent next
clear();
txBetween.fn = () => void updateDoc(titleKey(ADMIN.uid, pid), () => ({ info: { title: 'Z druhého okna', from: ['Znovu', 'Z prvního'], id: 'jiné' } }));
await rename(admin, 'Z prvního');
eq('chosen again in another window while sending: that one still waits', [title(), await waits(admin)], ['Z prvního', true]);
await net(false);
await net(true);
eq('… and is sent next', [title(), await waits(admin), alerts], ['Z druhého okna', false, []]);
await rename(admin, 'x'.repeat(250));
eq('a name longer than an invitation can carry is cut', String(title()).length, 200);
await rename(admin, 'Znovu');

// ---- no connection
clear();
await net(false);
await rename(admin, 'Offline 1');
eq('offline: the name stays, said that it is sent later', [title(), admin.priv.info?.title, admin.said.length, await waits(admin)], ['Znovu', 'Znovu', 1, true]);
eq('… chosen again: the last one is offered', await rename(admin, 'Offline 2'), 'Offline 1');
admin.ctrl.openShare();
await settle(5);
eq('… said in the dialog', admin.dlg.querySelector('.share-name')!.textContent!.includes('Offline 2'), true);
admin.dlg.close();
clear();
await net(true);
eq('online: the last one is sent, for everybody', [title(), seen(), await waits(admin), admin.said, alerts], ['Offline 2', everywhere('Offline 2'), false, [], []]);

clear();
txFail.code = 'unavailable';
await rename(admin, 'Bez serveru');
eq('no answer: kept, said', [title(), admin.said.length, await waits(admin)], ['Offline 2', 1, true]);
// The first name may be on the server though its answer was lost
store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'Bez serveru' });
await rename(admin, 'Ještě jiný');
txFail.code = null;
clear();
await net(false);
await net(true);
eq('… its lost answer is no other’s name: the next one is sent', [title(), await waits(admin), admin.said, alerts], ['Ještě jiný', false, [], []]);

// ---- the owner without a connection, a Správce meanwhile
owner.file = 'Ještě jiný';
clear();
await net(false);
as(OWNER);
owner.file = 'Vlastníkův';
await owner.ctrl.renamed('Vlastníkův', 'Ještě jiný');
owner.file = 'Vlastníkův 2';
await owner.ctrl.renamed('Vlastníkův 2', 'Vlastníkův');
eq('the owner renames the file twice offline: both wait as one', [title(), ((await getDoc(titleKey(OWNER.uid, pid)))?.info as { title: string }).title], ['Ještě jiný', 'Vlastníkův 2']);
clear();
as(ADMIN);
await renameCloudProject(pid, 'Správcův', ['Ještě jiný'], ADMIN);
await settle(8);
as(OWNER);
await net(true);
eq('… the Správce’s name is not overwritten, the owner is told once', [title(), seen(), owner.said, alerts.length, alerts[0]?.includes('„Správcův“'), await waits(owner)], ['Správcův', everywhere('Správcův'), [], 1, true, false]);
owner.ctrl.projectShown();
await settle(10);
eq('… nor again when the project is shown', owner.said, []);

// ---- the role lost between the choice and the sending
for (const [what, why, lose] of [
  ['made an editor', 'už nejste jeho správce', () => team({ roles: { ...TEAM.roles, [ADMIN.email]: 'editor' } })],
  ['refused by the rules', 'už k tomu nemáte oprávnění', () => void (txFail.code = 'permission-denied')],
] as [string, string, () => unknown][]) {
  as(ADMIN);
  await team();
  await settle(8);
  clear();
  await net(false);
  await rename(admin, 'Po odebrání');
  const dialog = why.includes('oprávnění');
  if (dialog) admin.ctrl.openShare();
  await settle(5);
  clear();
  await lose();
  await net(true);
  eq(`${what} before it was sent: nothing changed, said`, [title(), alerts.length, alerts[0]?.includes('„Správcův“') && alerts[0].includes(why), await waits(admin)], ['Správcův', 1, true, false]);
  if (dialog) eq('… the open dialog says no more that it waits', [admin.dlg.open, admin.dlg.querySelector('.share-name')!.textContent!.includes('čeká')], [true, false]);
  admin.dlg.close();
  txFail.code = null;
}
await team();
await settle(8);
clear();
await rename(admin, 'Pozdě', () => team({ roles: { ...TEAM.roles, [ADMIN.email]: 'viewer' } }).then(() => settle(5)));
eq('… while the question was open: nothing changed, said', [title(), admin.said.length], ['Správcův', 1]);
await team();
await settle(20);
alerts.length = 0;

// ---- another account, two windows
const admin2 = await side(ADMIN);
as(ADMIN);
clear();
await net(false);
await rename(admin2, 'Čeká');
as(OWNER); // signed out, another account signed in
await net(true);
eq('another account signed in: not sent, it waits for its own', [title(), await waits(admin2)], ['Správcův', true]);
as(ADMIN);
await net(false);
store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'Cizí' });
const all2 = [admin2, admin];
alerts.length = 0;
await net(true);
await settle(20);
eq('two windows of the account: told once', [title(), alerts.length, await waits(admin2)], ['Cizí', 1, false]);
all2.forEach((s) => (s.said.length = 0));
await rename(admin2, 'Za jiného', () => void admin2.priv.accountTurn++);
eq('the account changed while the question was open: nothing changed, said', [title(), admin2.said.length], ['Cizí', 1]);

// ---- the owner away when it was renamed
as(OWNER);
await owner.ctrl.leave();
as(ADMIN);
await renameCloudProject(pid, 'Bez vlastníka', ['Cizí'], ADMIN);
as(OWNER);
clear();
await owner.ctrl.openCloud(pid, true);
await settle(10);
eq('renamed while the owner was away: told when opened', [owner.priv.info?.title, owner.said.length, owner.said[0]?.includes('„Bez vlastníka“')], ['Bez vlastníka', 1, true]);
await owner.ctrl.leave();
clear();
await owner.ctrl.openCloud(pid, true);
await settle(10);
eq('… once', owner.said, []);
// Over the Projects page nothing would be seen: told when the project is shown again.
clear();
owner.hub = true;
as(ADMIN);
await renameCloudProject(pid, 'Pod Projekty', ['Bez vlastníka'], ADMIN);
await settle(10);
eq('renamed while the Projects page is shown: not told under it', [owner.priv.info?.title, owner.said], ['Pod Projekty', []]);
owner.hub = false;
as(OWNER);
owner.ctrl.projectShown();
await settle(10);
eq('… but when the project is shown again', [owner.said.length, owner.said[0]?.includes('„Pod Projekty“')], [1, true]);
owner.ctrl.projectShown();
await settle(10);
eq('… once', owner.said.length, 1);

// ---- an own choice waits, and this device knows already that a Správce gave another name
clear();
owner.file = 'Pod Projekty';
await net(false);
await owner.ctrl.renamed('První volba', 'Pod Projekty');
owner.file = 'První volba';
owner.ctrl.openShare();
await settle(5);
eq('the own name waits: said in the dialog, nothing to choose', [owner.dlg.querySelector('.share-name')!.textContent!.includes('„⁨První volba⁩“ čeká'), buttons(owner).length], [true, 0]);
clear();
as(ADMIN);
await renameCloudProject(pid, 'Zase správcův', ['Pod Projekty'], ADMIN);
await settle(10);
as(OWNER);
owner.file = 'Druhá volba';
await owner.ctrl.renamed('Druhá volba', 'První volba');
eq('the file renamed again: a Správce’s name isn’t replaced, said', [owner.said.length, owner.said[0]?.includes('„Zase správcův“')], [1, true]);
await net(true);
eq('… nor by the one that waited', [title(), alerts.length, await waits(owner)], ['Zase správcův', 1, false]);
eq('… the open dialog says it no more and lets choose', [owner.dlg.querySelector('.share-name')!.textContent!.includes('čeká'), buttons(owner).map((b) => b.textContent)], [false, ['Převzít název', 'Vrátit můj název']]);
owner.dlg.close();

// ---- the file renamed again while its last name waited (no project connected then)
clear();
await net(false);
owner.ctrl.openShare();
await settle(5);
await press(owner, 'Vrátit můj název');
owner.dlg.close();
owner.file = 'Třetí volba';
clear();
await net(true);
eq('sent, but the file has another name by now: said once', [title(), owner.said.length, owner.said[0]?.includes('„Druhá volba“') && owner.said[0].includes('„Třetí volba“')], ['Druhá volba', 1, true]);

// ---- an invisible character in the file's name: the own name is known again
clear();
owner.file = 'Dru\u200bhý vlak';
await owner.ctrl.renamed(owner.file, 'Druhá volba');
eq('sent as everybody reads it', [title(), owner.priv.info?.title], ['Druhý vlak', 'Druhý vlak']);
const before = owner.file;
owner.file = 'Druhá volba';
await owner.ctrl.renamed('Druhá volba', before);
await settle(10);
eq('… renamed again: not taken for somebody else’s name', [title(), alerts, owner.said], ['Druhá volba', [], []]);

// ---- the same other name again: told again, also when the owner's own was back only for a while
const byAdmin = async (name: string, from: string) => {
  as(ADMIN);
  await renameCloudProject(pid, name, [from], ADMIN);
  await settle(10);
  as(OWNER);
};
await byAdmin('Jiná', 'Druhá volba');
await byAdmin('Druhá volba', 'Jiná');
await byAdmin('Jiná', 'Druhá volba');
eq('a Správce gave the owner’s name back and then the other one again: told both times', owner.said.length, 2);
await net(false);
owner.ctrl.openShare();
await settle(5);
await press(owner, 'Vrátit můj název');
owner.dlg.close();
await owner.ctrl.leave();
const other = owner.ctrl as unknown as { reconnect?: () => Promise<void> };
other.reconnect = async () => undefined; // another project is open: this one isn’t joined again by itself
await net(true);
eq('given back, sent with the project closed', [title(), await waits(owner)], ['Druhá volba', false]);
clear();
await byAdmin('Jiná', 'Druhá volba');
delete other.reconnect;
await owner.ctrl.openCloud(pid, true);
await settle(10);
eq('… the other name again meanwhile: told when opened', [owner.priv.info?.title, owner.said.length], ['Jiná', 1]);

// ---- refused because another account is signed in by now: no answer for this one (D-215)
as(ADMIN);
txBetween.fn = () => {
  as(OWNER);
  throw Object.assign(new Error('denied'), { code: 'permission-denied' });
};
eq('refused under another account: not taken for a refusal', await renameCloudProject(pid, 'Cizím účtem', ['Jiná'], ADMIN).then(() => 'ok', (e: { code?: string }) => e.code ?? 'jiný účet'), 'jiný účet');

// ---- another window has told of the name already while this one was still sending it
await net(false);
owner.ctrl.openShare();
await settle(5);
await press(owner, 'Vrátit můj název');
owner.dlg.close();
await owner.ctrl.leave();
await putDoc({ key: titleToldKey(OWNER.uid, pid), content: 'Druhá volba' });
other.reconnect = async () => undefined;
await net(true);
delete other.reconnect;
owner.file = 'Po druhém okně';
clear();
await owner.ctrl.openCloud(pid, true);
await settle(10);
eq('told by another window meanwhile: not again', [title(), owner.priv.info?.title, owner.said], ['Druhá volba', 'Druhá volba', []]);

// ---- the name taken over, then the file renamed without the project connected
owner.file = 'Druhá volba';
await owner.ctrl.renamed('Druhá volba', 'Po druhém okně');
await owner.ctrl.leave();
owner.file = 'Bez připojení';
await owner.ctrl.openCloud(pid, true);
await settle(10);
eq('taken over, then renamed while away: told of the same name again', [title(), owner.said.length], ['Druhá volba', 1]);

// ---- renamed between the two reads of a connection (the project, then its team)
await owner.ctrl.leave();
clear();
let gets = 0;
const { F } = fire;
const getDocWas = F.getDoc;
(F as { getDoc: unknown }).getDoc = async (r: { path: string }) => {
  // The last read of the team before the listeners: that of the connection itself.
  if (r.path === `teams/${pid}` && ++gets === 2) {
    store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'Mezi čteními', updatedAt: Date.now() + 5 });
    store.set(`teams/${pid}`, { ...store.get(`teams/${pid}`), updatedAt: Date.now() + 5 });
  }
  return getDocWas(r as never);
};
await owner.ctrl.openCloud(pid, true);
await settle(20);
(F as { getDoc: unknown }).getDoc = getDocWas;
eq('renamed between the two reads: the new name is shown', [gets >= 2, title(), owner.priv.info?.title], [true, 'Mezi čteními', 'Mezi čteními']);

// ---- signed out before it was sent
as(ADMIN);
store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: admin.priv.info!.title }); // the one this window shows
const shownNow = title();
await net(false);
await rename(admin, 'Po přihlášení');
admin2.priv.user = null;
admin.priv.setUser(null);
await net(true);
eq('signed out: not sent, kept', [title(), await waits(admin)], [shownNow, true]);
admin.priv.setUser(ADMIN);
await settle(20);
eq('… sent when the account is signed in again', [title(), await waits(admin)], ['Po přihlášení', false]);
admin2.priv.user = ADMIN;

// ---- the sharing ended meanwhile
as(ADMIN);
all2.forEach((s) => (s.said.length = 0));
await net(false);
await rename(admin2, 'Konec');
alerts.length = 0;
store.delete(`projects/${pid}`);
await net(true);
eq('the sharing ended: said, nothing waits', [alerts.filter((t) => t.includes('se nepřejmenoval na „Konec“ – jeho sdílení skončilo')).length, await waits(admin2)], [1, false]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
