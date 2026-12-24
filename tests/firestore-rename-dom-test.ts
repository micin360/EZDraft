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
const alerts: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) t.alert = (m: unknown) => void alerts.push(String(m));
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
const { SyncEngine } = await import('../src/cloud/engine');
const { connectivity } = await import('../src/local/connectivity');
const { getDoc, shareKey, titleKey } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');
const { renameCloudProject } = await import('../src/cloud/firestore');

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

type Priv = { user: unknown; info: { title: string; member?: string | null } | null; accountTurn: number };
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
  const me = { user, own, file: 'Film', said: [] as string[], files: [] as string[], drawn: 0 };
  const host = {
    editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
    paperWrap: document.createElement('div'),
    project: () => open,
    loadShared: (p: Project) => void (open = p),
    applyRemote() {},
    setReadOnly() {},
    stateChanged: () => void me.drawn++,
    setShare() {},
    openHub() {},
    keepUnsaved() {},
    saveConflictCopy: async () => true,
    locKey: () => null,
    currentFile: () => null,
    fileChanged() {},
    saveCurrent: async () => true,
    projectName: () => (own ? me.file : 'nikdy'),
    asFileName: (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim(),
    renameFile: (n: string) => void me.files.push(n),
    say: (t: string) => void me.said.push(t.replace(/[\u2066-\u2069]/g, '')),
  };
  const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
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
const clear = () => all.forEach((s) => ((s.said.length = 0), (s.files.length = 0)));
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
eq('… remembered for opening without a connection', ((await getDoc(shareKey(VIEWER.uid, pid)))?.info as { info: { title: string } }).info.title, 'Noční vlak');
eq('… the owner is told, nobody else, the file is not renamed', [owner.said.length, owner.said[0]?.includes('„Noční vlak“') && owner.said[0].includes('„Film“'), admin.said, editor.said, owner.files], [1, true, [], [], []]);
eq('… and the owner chooses in the dialog', buttons(owner).map((b) => b.textContent), ['Přejmenovat i můj soubor', 'Vrátit můj název']);
eq('… an editor doesn’t', buttons(editor).length, 0);
as(OWNER);
await press(owner, 'Přejmenovat i můj soubor');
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
owner.dlg.close();
editor.dlg.close();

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
eq('renamed while the question was open: that one stays, said', [title(), seen(), admin.said.length, admin.said[0]?.includes('„Od vlastníka“'), await waits(admin)], ['Od vlastníka', everywhere('Od vlastníka'), 1, true, false]);
clear();
txBetween.fn = () => void store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), title: 'Dřív' });
await rename(admin, 'Později');
eq('renamed in the very moment of sending: the same', [title(), admin.priv.info?.title, admin.said.length], ['Dřív', 'Dřív', 1]);
await rename(admin, 'Znovu');
eq('… chosen again: renamed for everybody', [title(), seen()], ['Znovu', everywhere('Znovu')]);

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
eq('online: the last one is sent, for everybody', [title(), seen(), await waits(admin), admin.said], ['Offline 2', everywhere('Offline 2'), false, []]);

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
eq('… its lost answer is no other’s name: the next one is sent', [title(), await waits(admin), admin.said], ['Ještě jiný', false, []]);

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
eq('… the Správce’s name is not overwritten, the owner is told once', [title(), seen(), owner.said.length, owner.said[0]?.includes('„Správcův“'), await waits(owner)], ['Správcův', everywhere('Správcův'), 1, true, false]);

// ---- the role lost between the choice and the sending
for (const [what, lose] of [
  ['made an editor', () => team({ roles: { ...TEAM.roles, [ADMIN.email]: 'editor' } })],
  ['refused by the rules', () => void (txFail.code = 'permission-denied')],
] as [string, () => unknown][]) {
  as(ADMIN);
  await team();
  await settle(8);
  clear();
  await net(false);
  await rename(admin, 'Po odebrání');
  clear();
  await lose();
  await net(true);
  eq(`${what} before it was sent: nothing changed, said`, [title(), admin.said.length, admin.said[0]?.includes('už nejste jeho správce'), await waits(admin)], ['Správcův', 1, true, false]);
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
all2.forEach((s) => (s.said.length = 0));
await net(true);
await settle(20);
eq('two windows of the account: told once', [title(), all2.reduce((n, s) => n + s.said.length, 0), await waits(admin2)], ['Cizí', 1, false]);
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

// ---- the sharing ended meanwhile
as(ADMIN);
all2.forEach((s) => (s.said.length = 0));
await net(false);
await rename(admin2, 'Konec');
all2.forEach((s) => (s.said.length = 0));
store.delete(`projects/${pid}`);
await net(true);
eq('the sharing ended: said, nothing waits', [admin2.said.concat(admin.said).filter((t) => t.includes('sdílení skončilo')).length, await waits(admin2)], [1, false]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
