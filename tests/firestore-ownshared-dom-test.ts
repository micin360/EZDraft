// #831 (D-274): the account's own shared projects without a file – listed from the answer the Projects page reads anyway,
// opened as the owner's, gone once there is a file (on any device) – over the real CloudController and the in-memory Firestore.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { asked, auth, bytes, firebase, reads, rules, store } from './fakes/firebase';
import type { Project } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const alerts: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) {
  t.alert = (m: unknown) => void alerts.push(String(m));
  t.confirm = () => true;
}
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
for (const id of ['account', 'presence', 'cloud-status']) {
  const e = document.createElement('div');
  e.id = id;
  document.body.append(e);
}
const { SyncEngine } = await import('../src/cloud/engine');
const { connectivity } = await import('../src/local/connectivity');
const { copyKey, db, getDoc, putDoc, shareKey } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');
await firebase();

const ME = { uid: 'uA', name: 'Alena', email: 'a@example.com', photo: null, verified: true };
const OTHER = { uid: 'uB', name: 'Bohdan', email: 'b@example.com', photo: null, verified: true };
auth.uid = ME.uid;
auth.email = ME.email;
rules.getMissing = true;
const network = (on: boolean) => {
  Object.defineProperty(globalThis.navigator, 'onLine', { value: on, configurable: true });
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
  connectivity.report(on);
};
network(true);

const content = (title: string) => {
  const p = newProject();
  p.meta.title = title;
  p.blocks = [{ id: 'b1', type: 'scene', text: `INT. ${title}` }];
  const s = new SyncEngine();
  s.seed(p);
  return Y.encodeStateAsUpdate(s.doc);
};
const onServer = (pid: string, title: string, more: Record<string, unknown> = {}, owner = ME.uid) => {
  store.set(`projects/${pid}`, { owner, ownerName: 'Alena', ownerEmail: ME.email, link: 'edit', visitors: [], title, stateVersion: 'v0', ...more });
  store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(content(title)) });
};

let open: Project = newProject();
let loc: string | null = null;
let written: string | null = null;
const onDisk = new Set<string>();
let denied = false;
let endWith: boolean | 'none' = true;
const asks: string[] = [];
const kept: string[] = [];
const host = {
  editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
  paperWrap: document.createElement('div'),
  project: () => open,
  loadShared: (p: Project) => {
    open = p;
    loc = p.share ? `backup:${p.share.pid}:w1` : null;
    ctrl.noteLoaded(p);
  },
  applyRemote: (p: Project) => void Object.assign(open, p),
  setReadOnly() {},
  stateChanged() {},
  setShare: (s: Project['share'] | null) => {
    if (s) open.share = s;
    else delete open.share;
  },
  openHub() {},
  keepUnsaved: (p: Project, title: string) => {
    open = p;
    loc = null;
    kept.push(title);
    ctrl.noteLoaded(p);
  },
  saveConflictCopy: async () => true,
  locKey: () => loc,
  currentFile: () => (written && loc ? { loc, content: written } : null),
  localFile: async (l: string) => {
    if (denied) throw new Error('forbidden path');
    return onDisk.has(l);
  },
  fileChanged() {},
  saveCurrent: async () => true,
  endWithoutFile: async () => {
    asks.push('end');
    return endWith === true;
  },
};
const ctrl: InstanceType<typeof CloudController> = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
const priv = ctrl as unknown as { user: unknown; setUser(u: unknown): void };
priv.setUser(ME);
await settle(5);
const list = async () => (await ctrl.listShared()).map((p) => [p.id, p.title, !!p.ended]);
const doc = (pid: string) => store.get(`projects/${pid}`) as { filed?: boolean } | undefined;
const another = async () => {
  await ctrl.leave();
  open = newProject();
  loc = null;
  ctrl.noteLoaded(open);
  await settle(5);
};

// ---- the list
onServer('pBez', 'Bez souboru', { filed: false });
onServer('pJinde', 'Soubor na jiném zařízení', { filed: true });
onServer('pCizi', 'Cizí', { visitors: [ME.uid] }, OTHER.uid);
{
  const [n, g] = [asked.n, reads.get];
  const l = await list();
  eq('without a file listed, one with a file on another device not, a colleague’s as before', l, [['pCizi', 'Cizí', false], ['pBez', 'Bez souboru', false]]);
  eq('no reading of its own: the list’s queries once, no document', [asked.n - n <= 3, reads.get - g], [true, 0]);
}

// ---- opened as the own one
{
  eq('opened from the card', [await ctrl.openCloud('pBez', false, false, true), alerts.splice(0)], [true, []]);
  eq('… as the owner’s: its sharing is in the project, no guest, the account’s only', [open.share, ctrl.isGuest, ctrl.info?.role, ctrl.copyOwner, open.blocks[0].text], [{ pid: 'pBez', owner: 'uA' }, false, 'owner', 'uA', 'INT. Bez souboru']);
  eq('… the canvas isn’t locked, another project may be opened over it, closing asks nothing', [ctrl.canvasLock(), await ctrl.ownKept(false), await ctrl.guestAtClose(false)], [null, true, 'stored']);
  await settle(20);
  eq('… it still has no file', [doc('pBez')?.filed, (await list()).some(([id]) => id === 'pBez')], [false, true]);
}

// ---- offline, another account, signed out
{
  await another();
  network(false);
  eq('offline: from this device', (await list()).filter(([id]) => id === 'pBez'), [['pBez', 'Bez souboru', false]]);
  eq('offline: opened too', [await ctrl.openCloud('pBez', false, false, true), open.share?.pid, alerts.splice(0)], [true, 'pBez', []]);
  await another();
  priv.setUser(OTHER);
  eq('another account: neither the card nor the name', (await list()).filter(([, t]) => t === 'Bez souboru'), []);
  priv.setUser(null);
  eq('signed out: nothing', await list(), []);
  network(true);
  auth.uid = OTHER.uid;
  auth.email = OTHER.email;
  priv.setUser(OTHER);
  eq('another account, connected: nothing', (await list()).filter(([, t]) => t === 'Bez souboru'), []);
  auth.uid = ME.uid;
  auth.email = ME.email;
  priv.setUser(ME);
  await settle(5);
}

// ---- signed out with it open: closed, never left for another account
{
  const closed: unknown[] = [];
  const h = host as unknown as Record<string, unknown>;
  h.keepForAccount = async (uid: string, pid: string | null) => (closed.push([uid, pid]), true);
  h.closeShared = () => {
    open = newProject();
    loc = null;
    ctrl.noteLoaded(open);
  };
  h.sharedClosed = (joined: boolean, own: boolean) => closed.push([joined, own]);
  await ctrl.openCloud('pBez', false, false, true);
  priv.setUser(null);
  await settle(50);
  eq('signed out: the project is closed and kept for its account, told as the own one', [open.share, open.blocks.some((b) => b.text.includes('Bez')), closed], [undefined, false, [['uA', null], [false, true]]]);
  delete h.keepForAccount;
  delete h.closeShared;
  delete h.sharedClosed;
  priv.setUser(ME);
  await settle(5);
}

// ---- saved
{
  await ctrl.openCloud('pBez', false, false, true);
  loc = 'local:C:/P/Film/Film.aidraft.json'; // „Uložit jako“, nothing written after it
  ctrl.inFile();
  eq('saved: the account’s only no more', [ctrl.copyOwner, ctrl.ownCopy], [null, false]);
  await settle(20);
  eq('saved: the server is told by the saving itself', doc('pBez')?.filed, true);
  ctrl.noteFile(loc, JSON.stringify(open)); // the next save
  await ctrl.synced();
  await settle(20);
  eq('saved: the server knows it has a file, the card is gone', [doc('pBez')?.filed, (await list()).map(([id]) => id)], [true, ['pCizi']]);
  await another();
  network(false);
  eq('… offline too', (await list()).some(([id]) => id === 'pBez'), false);
  network(true);
  // The Drive file into the trash
  await putDoc({ key: 'synced:pBez', content: 'x', version: 'drive:f1' });
  await ctrl.fileGone('drive:jiny');
  eq('another file into the trash: nothing changes', doc('pBez')?.filed, true);
  await ctrl.fileGone('drive:f1');
  eq('its file into the trash: the card is back', [doc('pBez')?.filed, (await list()).some(([id]) => id === 'pBez')], [false, true]);
}

// ---- the file of another device: known here from the list, then without the network and after the end
{
  onServer('pPC', 'Na PC', { filed: false });
  await ctrl.openCloud('pPC', false, false, true);
  await settle(20);
  await another();
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: true });
  const seen = async () => (await list()).some(([id]) => id === 'pPC');
  const online = await seen();
  await settle(20);
  network(false);
  const offline = await seen();
  network(true);
  const was = store.get('projects/pPC')!;
  store.delete('projects/pPC');
  const ended = await seen();
  store.set('projects/pPC', was);
  eq('saved on another device: no card here, offline neither, nor once its sharing ended', [online, offline, ended], [false, false, false]);
  // Written here without the network, saved on the other device meanwhile: only this device has the changes
  network(false);
  await ctrl.openCloud('pPC', false, false, true);
  open.blocks[0].text = 'INT. JEN TADY';
  ctrl.localEdit();
  await settle(400);
  await another();
  store.set('projects/pPC', { ...was, filed: true });
  network(true);
  const waits = (await ctrl.listShared()).find((p) => p.id === 'pPC')?.waits;
  await settle(20);
  store.delete('projects/pPC');
  const after = (await ctrl.listShared()).find((p) => p.id === 'pPC');
  store.set('projects/pPC', was);
  eq('unsent changes here: the card stays, also once the sharing ended', [waits, after?.waits, after?.ended], [true, true, true]);
  await ctrl.openCloud('pPC', false, false, true);
  await settle(400);
  eq('… opened: they are in it and are sent, the card is gone', [open.blocks[0].text, await another(), await seen()], ['INT. JEN TADY', undefined, false]);
  // Opened without the file (a link, a backup whose file is gone): no card would lead back to it – asked as before
  await ctrl.openCloud('pPC', false, false, true);
  eq('… opened here without it: never closed as if it had its card', [await ctrl.ownKept(false), await ctrl.guestAtClose(false)], [false, 'apart']);
  await another();
  // Put into the trash on a device that never opened it
  await ctrl.fileGone('drive:nezname', async () => ({ pid: 'pPC', owner: 'uA' }));
  eq('… its file into the trash, not known here: by what it carries', [doc('pPC')?.filed, await seen()], [false, true]);
  // Saved elsewhere since: the older file on Drive into the trash
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: true });
  await putDoc({ key: 'synced:pPC', content: 'x', version: 'local:C:/P/PC/PC.aidraft.json' });
  await ctrl.listShared();
  await settle(20);
  await ctrl.fileGone('drive:stary', async () => ({ pid: 'pPC', owner: 'uA' }));
  eq('… its older file into the trash: it still has one', [doc('pPC')?.filed, await seen()], [true, false]);
  await ctrl.fileGone('local:C:/P/PC/PC.aidraft.json');
  eq('… this one deleted too: the card', [doc('pPC')?.filed, await seen()], [false, true]);
  // „Uložit jako“ from a file on Drive, nothing written after it, the old file into the trash; then on another device
  await putDoc({ key: 'synced:pPC', content: 'x', version: 'drive:stary' });
  await ctrl.openCloud('pPC', false, false, true);
  await settle(20);
  loc = 'local:C:/P/PC/PC.aidraft.json';
  written = JSON.stringify(open);
  ctrl.inFile();
  await ctrl.fileGone('drive:stary');
  await ctrl.synced();
  await settle(20);
  const openNow = doc('pPC')?.filed;
  const place = (await getDoc('synced:pPC'))?.version;
  await another();
  written = null;
  eq('saved elsewhere, the old file into the trash: it still has one, its place is known', [openNow, place, await ctrl.fileGone('drive:stary'), await seen()], [true, 'local:C:/P/PC/PC.aidraft.json', false, false]);
  onDisk.add('local:C:/P/PC/PC.aidraft.json');
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: false }); // (the other device knew only the old file)
  const still = await seen();
  await settle(30);
  eq('… the old file into the trash on another device: told again that it has one', [still, doc('pPC')?.filed, await seen()], [false, true, false]);
  // … its folder not allowed in this run: nothing is judged; then allowed
  denied = true;
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: false });
  const blind = [await seen(), (await settle(30), await seen()), doc('pPC')?.filed];
  denied = false;
  await seen();
  await settle(30);
  eq('… can’t be looked at now: no card, told once it can', [blind, doc('pPC')?.filed], [[false, false, false], true]);
  // … what this device knew came from an earlier version
  const old = (await getDoc(shareKey('uA', 'pPC')))!;
  const { filed: _f, untold: _u, ...bare } = (old.info as { info: Record<string, unknown> }).info;
  await putDoc({ ...old, info: { info: bare, role: 'owner' } });
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: false });
  const first = await seen();
  await settle(30);
  eq('… also when this device never noted it', [first, doc('pPC')?.filed, await seen()], [false, true, false]);
  // … the file here is gone as well
  onDisk.clear();
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: false });
  await seen();
  await settle(30);
  eq('… no file here either: the card', [doc('pPC')?.filed, await seen()], [false, true]);
  // Never opened here, the server doesn't answer: told with the next list
  onServer('pNikdy', 'Nikdy tady', { filed: true });
  await ctrl.listShared();
  await settle(20);
  network(false);
  await ctrl.fileGone('drive:nikdy', async () => ({ pid: 'pNikdy', owner: 'uA' }));
  network(true);
  const late = (await list()).some(([id]) => id === 'pNikdy');
  await settle(30);
  eq('the file of a project never opened here, the server not answering: the card, told later', [late, doc('pNikdy')?.filed], [true, false]);
  store.delete('projects/pNikdy');
  await db.docs.delete(shareKey('uA', 'pNikdy'));
  // The server not told (its limit): the card is there at once, told with the next list
  await ctrl.openCloud('pPC', false, false, true);
  await another();
  store.set('projects/pPC', { ...store.get('projects/pPC'), filed: true });
  const row = (await getDoc(shareKey('uA', 'pPC')))!;
  const info = row.info as { info: object; role: string };
  await putDoc({ ...row, info: { ...info, info: { ...info.info, filed: false, untold: true } } });
  const card = await seen();
  await settle(30);
  eq('… not told then: the card at once, the server told again', [card, doc('pPC')?.filed], [true, false]);
  // Saved without the network and closed: no card, the server told once the list is read with it
  network(false);
  await ctrl.openCloud('pPC', false, false, true);
  loc = 'local:C:/P/PC/PC.aidraft.json';
  ctrl.inFile();
  await settle(20);
  await another();
  const off = [await seen(), doc('pPC')?.filed];
  network(true);
  const on = await seen();
  await settle(30);
  eq('saved offline: no card at once nor later, the server told when connected', [off, on, doc('pPC')?.filed, await seen()], [[false, false], false, true, false]);
}

// ---- shared by an earlier version: nothing says whether it has a file
{
  onServer('pStary', 'Starší');
  eq('not known: listed', (await list()).some(([id]) => id === 'pStary'), true);
  const info = { id: 'pStary', title: 'Starší', owner: 'uA', ownerName: 'Alena', ownerEmail: '', link: 'edit', updatedAt: 1, people: [], member: null };
  await putDoc({ key: shareKey('uA', 'pStary'), info: { info, role: 'owner' } });
  await putDoc({ key: 'synced:pStary', content: 'x', version: 'local:C:/P/S/S.aidraft.json' });
  eq('… this device has written it into a file: never twice', (await list()).some(([id]) => id === 'pStary'), false);
  open = { ...newProject(), share: { pid: 'pStary', owner: 'uA' } };
  loc = 'local:C:/P/S/S.aidraft.json';
  ctrl.noteLoaded(open);
  await ctrl.openCloud('pStary', true);
  await settle(20);
  eq('… opened from the file: told to the other devices', [doc('pStary')?.filed, alerts.splice(0)], [true, []]);
  await another();
}

// ---- shared from a file / without one
{
  for (const [at, filed] of [['local:C:/P/N/N.aidraft.json', true], [null, false]] as const) {
    open = newProject();
    open.meta.title = `Nový ${filed}`;
    loc = at;
    ctrl.noteLoaded(open);
    await ctrl.startSharing();
    await settle(20);
    const pid = (open as Project).share?.pid ?? '';
    eq(`sharing turned on ${filed ? 'from a file' : 'without a file'}`, [doc(pid)?.filed, (await list()).some(([id]) => id === pid)], [filed, !filed]);
    document.querySelectorAll('dialog').forEach((d) => d.open && d.close());
    await another();
  }
}

// ---- the end of the sharing
{
  await ctrl.openCloud('pBez', false, false, true);
  endWith = 'none';
  await ctrl.stopSharing();
  eq('ended without a file: saving offered first; cancelled – shared on', [asks.splice(0), !!doc('pBez'), open.share?.pid], [['end'], true, 'pBez']);
  endWith = true;
  await ctrl.stopSharing();
  await settle(20);
  eq('… saved (or agreed to): ended, the card is gone', [asks.splice(0), !!doc('pBez'), open.share, (await list()).some(([id]) => id === 'pBez')], [['end'], false, undefined, false]);
  alerts.length = 0;
  // Ended on another device
  onServer('pKonec', 'Konec', { filed: false });
  await ctrl.openCloud('pKonec', false, false, true);
  await settle(20);
  await another();
  store.delete('projects/pKonec');
  store.delete('projects/pKonec/state/v0_0');
  eq('ended elsewhere, only this device has it: the card stays and says so', (await list()).filter(([id]) => id === 'pKonec'), [['pKonec', 'Konec', true]]);
  await ctrl.openCloud('pKonec', false, false, true);
  await settle(20);
  eq('… opened as an unsaved project to be saved, the account’s only', [kept, ctrl.copyOwner, alerts.length, /skončilo\. Vaše verze[\s\S]*Uložit jako/.test(alerts.join()), alerts.join().includes('vlastník')], [['Konec'], 'uA', 1, true, false]);
  eq('… then the card is gone, the kept version is among the rescued', [(await list()).some(([id]) => id === 'pKonec'), (await ctrl.listRescued()).map((r) => r.pid), !!(await getDoc(copyKey('uA', 'pKonec')))], [false, ['pKonec'], false]);
  alerts.length = 0;
  // Ended elsewhere while open here without a file
  onServer('pOtevreny', 'Otevřený', { filed: false });
  await ctrl.openCloud('pOtevreny', false, false, true);
  await settle(20);
  store.delete('projects/pOtevreny');
  (ctrl as unknown as { session: { ev: { gone(): void } } }).session.ev.gone(); // (a refused write says so)
  await settle(50);
  eq('ended while open: it stays, saving is offered', [open.share, open.blocks[0].text, alerts.some((a) => a.includes('není otevřený ze souboru'))], [undefined, 'INT. Otevřený', true]);
}

// ---- an older backup of it restored after the sharing ended: the newer copy of this device is never lost
{
  alerts.length = 0;
  onServer('pZaloha', 'Záloha', { filed: false });
  await ctrl.openCloud('pZaloha', false, false, true);
  await settle(20);
  const old = JSON.parse(JSON.stringify(open)) as Project;
  open.blocks[0].text = 'INT. NOVĚJŠÍ';
  ctrl.localEdit();
  await settle(300);
  await another();
  store.delete('projects/pZaloha');
  open = old;
  loc = 'backup:pZaloha:w0';
  ctrl.noteLoaded(open);
  ctrl.setCopyOwner('uA', true);
  await ctrl.openCloud('pZaloha', true);
  await settle(50);
  const r = await ctrl.rescuedProject('pZaloha');
  eq('the newer copy is among the rescued, and it is said', [open.blocks[0].text, r?.project.blocks[0].text, r?.own, alerts.some((a) => a.includes('Zachráněné ze sdílení'))], ['INT. Záloha', 'INT. NOVĚJŠÍ', true, true]);
  eq('still the own one after its sharing', [open.share, ctrl.copyOwner, ctrl.ownCopy], [undefined, 'uA', true]);
}

// ---- the application's side (main.ts can't be loaded here)
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  eq('„Uložit jako“ tells it', main.includes('ownFile: () => cloud.inFile(),'), true);
  eq('the open own project isn’t opened again over itself – except when its merging failed', /state\.project\.share\.owner === uid && !\(cloud\.applyFailed && store\.loc\.kind === 'memory'\)\) return hub\.goOn\(\);/.test(main), true);
  eq('„Uložit jako…“ of the card saves only the project of the card', /if \(state\.project\.share\?\.pid === pid && store\.loc\.kind === 'memory'\) await saveSomewhere\(/.test(main), true);
  eq('saved only when the saving says so', /await cmdSaveAs\(to as 'local' \| 'drive', \(\) => \(saved = true\)\);\n  return saved \|\| null;/.test(main), true);
}

await db.docs.clear();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
