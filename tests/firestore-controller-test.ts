// CloudController against the in-memory Firestore (tests/fakes/firebase.ts via tests/run.mjs):
// "Ukončit sdílení" deletes the live copy first, then drops the share of THAT project only – another
// project opened during the deletion keeps its own share (D-033, G4 C1) – and forgets the local data.
import './offline-setup';
import { fakeEl, fakePage } from './fakepage';
import * as Y from 'yjs';
import { commitHook, gates, store } from './fakes/firebase';
import { SyncEngine } from '../src/cloud/engine';
import { db, getDoc, putDoc } from '../src/local/db';
import { connectivity } from '../src/local/connectivity';
import { newProject, type Project } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const said = fakePage();
const alerts: string[] = [];
(globalThis as unknown as { alert: (m: unknown) => void }).alert = (m) => alerts.push(String(m));
(globalThis as unknown as { confirm: () => boolean }).confirm = () => true;

const { CloudController } = await import('../src/cloud/controller');

const pid = 'pStop0001';
const other = 'pOther0001';
const projectOf = (sharePid: string, title: string): Project => {
  const p = newProject();
  p.meta.title = title;
  p.share = { pid: sharePid, owner: 'u1' };
  return p;
};
let open: Project = projectOf(pid, 'Sdílený A');
const shares: unknown[] = [];
const host = {
  editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
  paperWrap: fakeEl(),
  project: () => open,
  loadShared() {},
  applyRemote() {},
  setReadOnly() {},
  stateChanged() {},
  setShare: (sh: unknown) => {
    shares.push(sh);
    if (sh) open.share = sh as Project['share'];
    else delete open.share;
  },
  openHub() {},
  keepUnsaved() {},
  saveConflictCopy: async () => true,
  locKey: () => null,
  currentFile: () => null,
  fileChanged() {},
  saveCurrent: async () => true,
};
const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
const priv = ctrl as unknown as { user: unknown; info: unknown; stopSharing(): Promise<void> };
priv.user = { uid: 'u1', name: 'Eva', email: '', photo: null };

// The live copy on the server and the local data of the project.
const S = new SyncEngine();
S.seed(open);
store.set(`projects/${pid}`, { owner: 'u1', ownerName: 'Eva', link: 'edit', visitors: [], title: 'Sdílený A', stateVersion: 'v0' });
store.set(`projects/${pid}/updates/u1`, { u: { toUint8Array: () => Y.encodeStateAsUpdate(S.doc) }, by: 'u1' });
await putDoc({ key: `y:u1:${pid}`, state: Y.encodeStateAsUpdate(S.doc) });
await putDoc({ key: `share:u1:${pid}`, info: { info: { id: pid }, role: 'owner' } });
await db.sync_queue.add({ kind: 'yjs', key: pid, payload: new Uint8Array([0, 0]), timestamp: Date.now(), attempts: 0, uid: 'u1' });
connectivity.report(true);

// The project document's deletion is held up; meanwhile the user opens another own shared project.
let release!: () => void;
gates.deleteDoc = new Promise<void>((r) => (release = r));
priv.info = { pid, title: 'Sdílený A', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
const stopping = priv.stopSharing();
await wait(30);
open = projectOf(other, 'Jiný sdílený B');
release();
await stopping;
gates.deleteDoc = null;

eq('stop: the live copy is deleted', [store.has(`projects/${pid}`), [...store.keys()].some((k) => k.startsWith(`projects/${pid}/`))], [false, false]);
eq('stop: the project opened meanwhile keeps its share', [open.share?.pid, shares.length], [other, 0]);
eq('stop: the local data of the ended project is forgotten', [!!(await getDoc(`y:u1:${pid}`)), !!(await getDoc(`share:u1:${pid}`)), await db.sync_queue.where('key').equals(pid).count()], [false, false, 0]);

// Without a switch: the share of the project is dropped.
const pid2 = 'pStop0002';
open = projectOf(pid2, 'Sdílený C');
store.set(`projects/${pid2}`, { owner: 'u1', ownerName: 'Eva', link: 'edit', visitors: [], title: 'Sdílený C', stateVersion: 'v0' });
priv.info = { pid: pid2, title: 'Sdílený C', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
await priv.stopSharing();
eq('stop: the share of the project is dropped', [open.share, shares], [undefined, [null]]);

// #566: shared under the project's name (as in the window title), not the title page's; renamed by the owner
// later – the shared title follows (invitations, colleagues' „Sdíleno se mnou“, the Sharing dialog).
{
  open = newProject();
  open.meta.title = 'Ukázkový scénář';
  (host as unknown as { projectName: () => string }).projectName = () => 'Můj film';
  priv.info = null;
  await ctrl.startSharing().catch(() => undefined);
  await wait(30);
  const mine = () => [...store.entries()].filter(([k, d]) => /^projects\/[^/]+$/.test(k) && ![`projects/${pid2}`].includes(k) && d.owner === 'u1');
  eq('#566: shared under the project’s name, not the title page’s', mine().map(([, d]) => d.title), ['Můj film']);
  const [key] = mine()[0] ?? [''];
  const pid3 = key.slice(9);
  priv.info = { pid: pid3, title: 'Můj film', role: 'owner', link: 'off', local: false, ownerName: 'Eva' };
  await ctrl.renamed('Film po přejmenování', 'Můj film');
  eq('#566: renamed by the owner – the shared title follows', [store.get(key)?.title, (priv.info as { title: string }).title], ['Film po přejmenování', 'Film po přejmenování']);
  // Said once the server has it, a moment later (the owner renamed only the file).
  for (let i = 0; i < 100 && !said.length; i++) await wait(20);
  eq('#660: … and it is said', said, ['Sdílený projekt se teď jmenuje „\u2068Film po přejmenování\u2069“.']);
  // #822: renamed before the project was joined (the app ended in the middle of it): it follows once it is
  const names = priv as unknown as { tellRenamed(): Promise<void>; loads: number };
  priv.info = null;
  said.length = 0;
  ctrl.renamedEarly('Film po pádu', 'Film po přejmenování');
  await names.tellRenamed();
  priv.info = { pid: pid3, title: 'Film po přejmenování', role: 'owner', link: 'off', local: false, ownerName: 'Eva' };
  (host as unknown as { projectName: () => string }).projectName = () => 'Film po pádu';
  await Promise.all([names.tellRenamed(), ctrl.projectShown(), ctrl.projectShown()]);
  await wait(30);
  for (let i = 0; i < 100 && !said.length; i++) await wait(20);
  eq('#822: a rename finished before the connection – the shared title follows after it', [store.get(key)?.title, said], ['Film po pádu', ['Sdílený projekt se teď jmenuje „\u2068Film po pádu\u2069“.']]);
  priv.info = null;
  ctrl.renamedEarly('Jiný projekt', 'Film po pádu');
  names.loads++;
  priv.info = { pid: pid3, title: 'Film po pádu', role: 'owner', link: 'off', local: false, ownerName: 'Eva' };
  await names.tellRenamed();
  eq('#822: … another project loaded meanwhile: nothing', store.get(key)?.title, 'Film po pádu');
  // … asked again while the title is just changing (the project shown): nothing is told
  let go!: () => void;
  const stub = ctrl as unknown as { renamed?: unknown };
  stub.renamed = () => new Promise<void>((r) => (go = r));
  (host as unknown as { projectName: () => string }).projectName = () => 'Právě teď';
  said.length = 0;
  ctrl.renamedEarly('Právě teď', 'Film po pádu'); // (joined already: at once)
  priv.info = null;
  ctrl.renamedEarly('Právě teď', 'Film po pádu');
  priv.info = { pid: pid3, title: 'Film po pádu', role: 'owner', link: 'off', local: false, ownerName: 'Eva' };
  const first = names.tellRenamed();
  await names.tellRenamed();
  await wait(50);
  const during = [...said];
  go();
  await first;
  delete stub.renamed;
  await names.tellRenamed();
  for (let i = 0; i < 100 && !said.length; i++) await wait(20);
  eq('#822: … asked again while it is changing: nothing is told, only after', [during, said.length], [[], 1]);
  priv.info = { pid: pid3, title: 'Film po přejmenování', role: 'editor', link: 'off', local: false, ownerName: 'Eva' };
  await ctrl.renamed('Cizí název', 'Film po přejmenování');
  eq('#566: a colleague never renames the shared title', store.get(key)?.title, 'Film po pádu');
}

// #581 (D-203): sharing is turned on only when no other window of this device edits the project
{
  const h = host as unknown as { claimShared?: () => Promise<boolean>; unclaimShared?: () => void };
  const projects = () => [...store.keys()].filter((k) => /^projects\/[^/]+$/.test(k)).length;
  open = newProject();
  priv.info = null;
  const before = projects();
  const set = shares.length;
  let unclaimed = 0;
  h.unclaimShared = () => void unclaimed++;
  h.claimShared = async () => false;
  await ctrl.startSharing();
  eq('#581: another window has it – not shared, no live copy left', [projects() - before, shares.length - set, open.share ?? null, unclaimed], [0, 0, null, 0]);
  h.claimShared = async () => {
    open = newProject(); // another project opened meanwhile
    return true;
  };
  await ctrl.startSharing();
  eq('#581: another project opened meanwhile – the lock given up, no live copy left', [projects() - before, shares.length - set, unclaimed], [0, 0, 1]);
  // Another window took the editing over while the live copy was being made
  const m = host as unknown as { mayOpenOwn?: () => boolean };
  let may = true;
  m.mayOpenOwn = () => may;
  h.claimShared = async () => true;
  open = newProject();
  unclaimed = 0;
  commitHook.fn = () => {
    may = false;
    return 'ok';
  };
  await ctrl.startSharing();
  commitHook.fn = null;
  await wait(30); // removed in the background (#597)
  eq('#581: editing taken over meanwhile – not shared, no live copy left', [may, projects() - before, shares.length - set, open.share ?? null, unclaimed], [false, 0, 0, null, 1]);
  // The live copy could not be made: the lock is given up
  may = true;
  unclaimed = 0;
  commitHook.fn = () => 'denied';
  await ctrl.startSharing();
  commitHook.fn = null;
  eq('#581: not made – the lock given up', [projects() - before, shares.length - set, unclaimed], [0, 0, 1]);
  // Turned on twice at once: one attempt only; offline: none
  let claims = 0;
  let go!: () => void;
  h.claimShared = () => (claims++, new Promise<boolean>((r) => (go = () => r(false))));
  const first = ctrl.startSharing();
  await ctrl.startSharing();
  go();
  await first;
  const net = connectivity as unknown as { browserOnline: boolean };
  net.browserOnline = false;
  await ctrl.startSharing();
  net.browserOnline = true;
  eq('#581: one attempt at a time, none offline', claims, 1);
  // A dialog the user opened while the live copy was being deleted stays (the sharing one is closed as the session ends)
  {
    const dl = ctrl as unknown as { dlg: unknown };
    const was = dl.dlg;
    let shut = 0;
    open = projectOf('pDialog581', 'Dialog');
    store.set('projects/pDialog581', { owner: 'u1', ownerName: 'Eva', link: 'edit', visitors: [], title: 'Dialog', stateVersion: 'v0' });
    priv.info = { pid: 'pDialog581', title: 'Dialog', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
    let gone!: () => void;
    gates.deleteDoc = new Promise<void>((r) => (gone = r));
    const stops = priv.stopSharing();
    await wait(30);
    dl.dlg = { open: true, close: () => void shut++ }; // opened by the user meanwhile
    gone();
    await stops;
    gates.deleteDoc = null;
    eq('#584: ended – a dialog opened meanwhile stays open', [store.has('projects/pDialog581'), shut], [false, 0]);
    dl.dlg = was;
    shares.length = set; // its own „null“ isn't counted below
    priv.info = null;
    open = newProject();
  }
  // The lock lost while the live copy was being made (given up, not read-only): not shared either
  const hs = host as unknown as { holdsShared?: () => boolean };
  h.claimShared = async () => true;
  hs.holdsShared = () => false;
  await ctrl.startSharing();
  await wait(30);
  eq('#581: the lock not held any more – not shared, no live copy left', [projects() - before, shares.length - set, open.share ?? null], [0, 0, null]);
  delete hs.holdsShared;
  // „Ukončit sdílení“ confirmed after another window took the editing over: refused, that window shares it on
  open = projectOf('pPrevzate581', 'Převzaté');
  store.set('projects/pPrevzate581', { owner: 'u1', ownerName: 'Eva', link: 'edit', visitors: [], title: 'Převzaté', stateVersion: 'v0' });
  priv.info = { pid: 'pPrevzate581', title: 'Převzaté', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
  may = false;
  await priv.stopSharing();
  eq('#581: not ended once the editing was handed over', [store.has('projects/pPrevzate581'), open.share?.pid], [true, 'pPrevzate581']);
  may = true;
  store.delete('projects/pPrevzate581');
  priv.info = null;
  // „Sdílet“ while the end of the previous sharing still deletes: waits for it, no second live copy
  open = projectOf('pKonec581', 'Končí sdílení');
  store.set('projects/pKonec581', { owner: 'u1', ownerName: 'Eva', link: 'edit', visitors: [], title: 'Končí sdílení', stateVersion: 'v0' });
  priv.info = { pid: 'pKonec581', title: 'Končí sdílení', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' };
  let deleted!: () => void;
  gates.deleteDoc = new Promise<void>((r) => (deleted = r));
  let asked = 0;
  h.claimShared = async () => (asked++, false);
  const ends = priv.stopSharing();
  await wait(30);
  priv.info = null; // the session has ended, its deletion runs
  await ctrl.startSharing();
  const during = asked;
  deleted();
  await ends;
  gates.deleteDoc = null;
  await ctrl.startSharing();
  eq('#581: turned on only once the end of the previous sharing is done', [during, asked, open.share ?? null], [0, 1, null]);
  // Refused after the live copy was made: nothing of it stays on the device either
  const at = host as unknown as { locKey: () => string | null };
  at.locKey = () => 'local:/P/Film/Film.aidraft.json';
  h.claimShared = async () => true;
  open = newProject();
  may = true;
  let stored = 0;
  const rows = async () => (await db.docs.toArray()).map((r) => r.key).filter((k) => /^(y:u1:|share:u1:|synced:)/.test(k)).length;
  const had = await rows();
  const put = db.docs.put.bind(db.docs);
  db.docs.put = ((r: { key: string }) => (/^(y:u1:|share:u1:|synced:)/.test(r.key) && stored++, put(r as never))) as typeof db.docs.put;
  m.mayOpenOwn = () => stored === 0;
  await ctrl.startSharing();
  db.docs.put = put as typeof db.docs.put;
  eq('#581: refused – the device keeps nothing of the live copy', [stored > 0, (await rows()) - had, open.share ?? null], [true, 0, null]);
  m.mayOpenOwn = () => true;
  // „Sdílet“ at a shared project whose live copy isn't open: another account meanwhile – nothing; its live copy gone – shared anew
  const pr = ctrl as unknown as { reconnect: () => Promise<void>; openShare: () => void; info: unknown; user: unknown };
  const eva = pr.user;
  let dialogs = 0;
  pr.openShare = () => void dialogs++;
  const live = (pid: string) => ({ pid, title: 'X', role: 'owner', link: 'edit', local: false, ownerName: 'Eva' });
  const count = projects();
  priv.info = null;
  open = projectOf('pUcet581', 'Účet');
  pr.reconnect = async () => {
    pr.user = { uid: 'u9', name: 'Jiný', email: '', photo: null };
    pr.info = live('pUcet581');
  };
  await ctrl.startSharing();
  eq('#581: another account meanwhile – no dialog, nothing shared', [dialogs, projects() - count], [0, 0]);
  pr.reconnect = async () => {
    pr.user = { ...(eva as object) }; // the same account again (its token renewed)
    pr.info = live('pUcet581');
  };
  pr.user = eva;
  pr.info = null;
  await ctrl.startSharing();
  eq('#581: the same account – its sharing is shown', [dialogs, projects() - count], [1, 0]);
  pr.reconnect = async () => void (pr.info = live('pJiny581'));
  pr.info = null;
  await ctrl.startSharing();
  eq('#581: another project’s live copy – its dialog isn’t shown', [dialogs, projects() - count], [1, 0]);
  pr.reconnect = async () => void delete open.share; // its live copy is gone
  pr.info = null;
  const anew = shares.length;
  await ctrl.startSharing();
  eq('#581: the live copy gone – shared anew', [projects() - count, shares.length > anew], [1, true]);
  delete m.mayOpenOwn;
  delete h.claimShared;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
