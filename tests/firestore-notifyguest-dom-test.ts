// #591: the notifications of a shared project for everyone in it – the real CloudController and ChatApp over the
// in-memory Firestore (tests/fakes/firebase.ts). A table: role (owner, admin, editor, viewer) × the project with
// and without its own id × the account's first and second device – the counts on the bell and on Chat, „Označit
// vše jako přečtené“, „Vrátit“ and the mute; an id the project gets later changes nothing. Then the own project's
// key changing (shared, sharing ended, an id made), a copy with the same id, and a project without any key.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { auth, bytes, firebase, rules, store as server } from './fakes/firebase';
import type { ProjectIds } from '../src/projectkey';
import type { NotifyState } from '../src/notify';
import type { Project } from '../src/types';

let fails = 0;
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// fake-indexeddb puts itself on `window` (the DOM's); Dexie looks for it on globalThis.
for (const k of ['indexedDB', 'IDBKeyRange']) (globalThis as unknown as Record<string, unknown>)[k] ??= (window as unknown as Record<string, unknown>)[k];
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true }); // Node's has none
window.alert = (m?: unknown) => {
  fails++;
  console.log(`FAIL ALERT ${String(m).replaceAll('\n', ' | ')}`);
};
const { CloudController } = await import('../src/cloud/controller');
const { ChatApp, NO_KEY } = await import('../src/chatapp');
const { SyncEngine } = await import('../src/cloud/engine');
const { keyOf, NOBODY, STATE_KEY } = await import('../src/cloud/notifysync');
const { newMessage, sendMessage } = await import('../src/chat');
const { setAuthor } = await import('../src/identity');
const { connectivity } = await import('../src/local/connectivity');
const { db } = await import('../src/local/db');
const { projectIds } = await import('../src/projectkey');
const { metaWithPid, newProject, normalizeProject } = await import('../src/types');

const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await wait(20);
  return f();
};
const { db: fdb, F } = await firebase();
connectivity.report(true);
rules.getMissing = true;

const EMAIL = 'a@example.com';
const petr = { n: 'Petr', u: 'uPetr' };
type Role = 'owner' | 'admin' | 'editor' | 'viewer';
type Internals = { store: InstanceType<typeof ChatApp>['store']; update(popUps: boolean): void };

/** One device of the account: an empty localStorage and IndexedDB, the top bar, the chat, the cloud. */
async function device(uid: string, role: Role, pid: string, own: Project) {
  localStorage.clear();
  await Promise.all(db.tables.map((t) => t.clear()));
  document.body.innerHTML =
    '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span><div id="account"></div><div id="presence"></div><div id="cloud-status"></div><div id="paper"></div>';
  setAuthor('Anna');
  auth.uid = uid;
  auth.email = role === 'owner' ? '' : EMAIL;
  let on = true;
  let open: Project = newProject();
  let app: InstanceType<typeof ChatApp> | undefined;
  const notices: string[] = [];
  const editor = new Proxy({ getBlocks: () => open.blocks, selectionInfo: () => null } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : () => undefined) });
  const loc = role === 'owner' ? `drive:F${pid}` : null;
  const host = {
    editor,
    paperWrap: document.getElementById('paper'),
    project: () => open,
    loadShared: (p: Project) => load(p),
    applyRemote: (p: Project) => {
      open.meta = p.meta;
      open.chat = p.chat;
      app?.remoteApplied();
    },
    setReadOnly() {},
    stateChanged: () => app?.keyChanged(),
    setShare() {},
    openHub() {},
    keepUnsaved() {},
    saveConflictCopy: async () => true,
    locKey: () => loc,
    currentFile: () => null,
    fileChanged() {},
    saveCurrent: async () => true,
  };
  const cloud = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  const load = (p: Project) => {
    cloud.noteLoaded(p);
    open = normalizeProject(JSON.parse(JSON.stringify(p)));
    app?.projectChanged();
  };
  cloud.user = { uid, name: 'Anna', email: role === 'owner' ? '' : EMAIL, photo: null, verified: true, password: true, google: false };
  app = new ChatApp({
    project: () => open,
    readOnly: () => null,
    user: () => (on ? { uid } : null),
    guest: () => cloud.isGuest,
    peers: () => [],
    changed() {},
    recordSide() {},
    notice: (t) => void notices.push(t),
    prompt: async () => null,
    ids: () => projectIds(open, loc, cloud.guestPidShown),
    openNote() {},
    openCard() {},
    openTasks() {},
    startSprint() {},
    numbers: () => ({ pages: 1, scenes: 1, words: 10 }),
  });
  if (role === 'owner') load(own);
  const opened = await cloud.openCloud(pid, role === 'owner');
  const inner = app as unknown as Internals;
  await until(() => !!inner.store.get(`s:${pid}`));
  const n = (id: string) => (document.getElementById(id)!.hidden ? 0 : Number(document.getElementById(id)!.textContent));
  const readBtn = document.querySelector<HTMLButtonElement>('.notify-read')!;
  const mute = document.querySelector<HTMLSelectElement>('.notify-mute select')!;
  return {
    opened,
    cloud,
    app,
    notices,
    readBtn,
    counts: () => [n('notify-count'), n('chat-count')],
    state: () => inner.store.get(`s:${pid}`),
    all: () => inner.store.state,
    chat: () => open.chat?.length ?? 0,
    meta: () => projectIds(open, null, null).pid,
    openCenter: () => app!.center.open(document.getElementById('btn-notify')!),
    setMute(v: string) {
      mute.value = v;
      mute.dispatchEvent(new Event('change'));
      return mute.value;
    },
    /** The window hidden (the 12 s kept for „Vrátit“ over): what was read goes to the account. */
    async upload() {
      (inner.store as unknown as { holdUntil: number }).holdUntil = 0;
      await inner.store.tick();
      await inner.store.flush();
    },
    pull: () => inner.store.tick(true),
    async close() {
      await wait(330); // the redraw that waits
      await cloud.leave();
      on = false;
    },
  };
}

let seq = 0;
for (const role of ['owner', 'admin', 'editor', 'viewer'] as Role[]) {
  for (const hasPid of [false, true]) {
    const name = `${role}, ${hasPid ? 'with' : 'without'} an id`;
    const pid = `pNotify${++seq}`;
    const uid = role === 'owner' ? `uOwner${seq}` : `uGuest${seq}`;
    const owner = role === 'owner' ? uid : `uOwner${seq}`;
    // The owner's project and its live copy; the colleague's replica writes into it.
    const own = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT – DEN' }]);
    if (hasPid) own.meta = metaWithPid(own.meta, `ownid${seq}xyz`);
    own.share = { pid, owner };
    const colleague = new SyncEngine();
    colleague.seed(own);
    server.set(`projects/${pid}`, { owner, ownerName: 'C', link: 'off', visitors: [], title: 'Film', stateVersion: 'v0' });
    server.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(Y.encodeStateAsUpdate(colleague.doc)) });
    server.set(`teams/${pid}`, role === 'owner' ? { people: [], roles: {}, joined: [], declined: [] } : { people: [EMAIL], roles: { [EMAIL]: role }, joined: [EMAIL], declined: [] });
    let live = colleague.read(own);
    let sent = 0;
    const write = async (change: (p: Project) => void) => {
      const before = Y.encodeStateVector(colleague.doc);
      change(live);
      colleague.pushData(live);
      await F.setDoc(F.doc(fdb, 'projects', pid, 'updates', `c${++sent}`), { u: bytes(Y.encodeStateAsUpdate(colleague.doc, before)), by: 'uPetr' });
      live = colleague.read(live);
    };
    const says = (text: string) => write((p) => void sendMessage(p, newMessage(petr, text, Date.now(), `m${seq}-${sent}`)!));

    // ---- the first device
    const a = await device(uid, role, pid, own);
    eq(`${name}: opened; the state is under the shared id`, [a.opened, a.cloud.session?.role, !!a.state(), a.counts()], [true, role === 'admin' ? 'editor' : role, true, [0, 0]]);
    await wait(5);
    await says('Ahoj');
    eq(`${name}: a message counted on the bell and on Chat`, [await until(() => a.counts()[0] === 1), a.counts()], [true, [1, 1]]);
    const before = a.state()!;
    a.openCenter();
    a.readBtn.click();
    eq(`${name}: all read, „Vrátit“ offered`, [a.counts(), a.readBtn.textContent, a.state()!.r > before.r], [[0, 0], 'Vrátit', true]);
    a.readBtn.click();
    eq(`${name}: „Vrátit“ takes it back`, [a.counts(), a.readBtn.textContent, a.state()!.r], [[1, 1], 'Označit vše jako přečtené', before.r]);
    a.readBtn.click();
    a.setMute('none');
    await wait(5);
    await says('Druhá');
    await until(() => a.chat() === 2);
    await wait(330);
    eq(`${name}: muted – a new message is not counted`, [a.counts(), a.state()!.m], [[0, 0], 'none']);
    // The project gets an id only now (an own one gets another): nothing is lost.
    const was = a.state();
    await write((p) => void (p.meta = metaWithPid(p.meta, `later${seq}abc`)));
    eq(`${name}: the later id arrived`, await until(() => a.meta() === `later${seq}abc`), true);
    await wait(330);
    eq(`${name}: … the read mark and the mute stay`, [a.state(), a.counts()], [was, [0, 0]]);
    await a.upload();
    const saved = (server.get(`notifyState/${uid}`) as { p?: NotifyState } | undefined)?.p ?? {};
    eq(`${name}: the account has it under the shared id`, saved[`s:${pid}`], was);
    if (role !== 'owner') {
      // „Označit vše“, disconnected, „Vrátit“: the shared project's mark goes back – nothing under the id of the copy.
      a.setMute('all');
      if (a.readBtn.textContent === 'Vrátit') a.readBtn.click();
      a.readBtn.click();
      const read = a.state()!.r;
      await a.cloud.leave();
      eq(`${name}: disconnected – no count, the shared key kept`, [await until(() => a.counts()[0] === 0), a.state()!.r], [true, read]);
      a.readBtn.click();
      eq(`${name}: „Vrátit“ after it – under the shared id only`, [a.state()!.r < read, a.all()[`p:later${seq}abc`]?.t ?? 0], [true, 0]);
    }
    await a.close();

    // ---- the account's second device
    const b = await device(uid, role, pid, { ...own, meta: live.meta });
    await b.pull();
    eq(`${name}, second device: read up to and muted as on the first`, [b.opened, b.state(), b.counts()], [true, was, [0, 0]]);
    b.openCenter();
    eq(`${name}, second device: the mute chosen`, b.setMute('all'), 'all');
    eq(`${name}, second device: only the message after the mark is unread`, b.counts(), [1, 1]);
    b.readBtn.click();
    eq(`${name}, second device: all read`, [b.counts(), b.readBtn.textContent], [[0, 0], 'Vrátit']);
    b.readBtn.click();
    eq(`${name}, second device: „Vrátit“`, b.counts(), [1, 1]);
    if (role !== 'owner') {
      await wait(330); // nothing waits to be redrawn: only the changed key redraws
      await b.cloud.leave();
      eq(`${name}, second device: disconnected – the count goes, the button is off`, [await until(() => b.counts()[0] === 0 && b.readBtn.disabled), b.readBtn.title], [true, NO_KEY]);
      b.setMute('none');
      eq(`${name}, second device: … nothing is kept for the project left`, [b.notices.at(-1), b.state()!.m, b.all()[`p:later${seq}abc`]], [NO_KEY, 'all', undefined]);
    }
    await b.close();
  }
}

// ---- the key changing under an own project, a copy, no key (the real ChatApp; the ids set by hand)
{
  localStorage.clear();
  document.body.innerHTML = '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span>';
  setAuthor('Anna');
  let p = newProject();
  let ids: ProjectIds = { pid: null, share: null, loc: 'drive:F' };
  let guest = false;
  const notices: string[] = [];
  const app = new ChatApp({
    project: () => p, readOnly: () => null, user: () => null, guest: () => guest, peers: () => [], changed() {}, recordSide() {},
    notice: (t) => void notices.push(t), prompt: async () => null, ids: () => ids,
    openNote() {}, openCard() {}, openTasks() {}, startSprint() {}, numbers: () => ({ pages: 1, scenes: 1, words: 10 }),
  });
  const st = () => (app as unknown as Internals).store;
  const draw = () => (app as unknown as Internals).update(false);
  const sel = document.querySelector<HTMLSelectElement>('.notify-mute select')!;
  const setMute = (v: string) => {
    sel.value = v;
    sel.dispatchEvent(new Event('change'));
  };
  const readBtn = document.querySelector<HTMLButtonElement>('.notify-read')!;
  draw();
  app.center.open(document.getElementById('btn-notify')!);
  setMute('mine');
  const real = st().get('d:F')!;
  ids = { ...ids, pid: 'ownid123' };
  draw();
  eq('own project: an id made later – the state goes along', st().get('p:ownid123'), real);
  ids = { ...ids, share: 'S1' };
  draw();
  eq('own project: shared – the state goes along', st().get('s:S1'), real);
  await wait(5);
  setMute('none');
  const shared = st().get('s:S1')!;
  ids = { ...ids, share: null };
  draw();
  eq('own project: sharing ended – the newer state goes back to its id', [shared.m, st().get('p:ownid123')], ['none', shared]);
  // „Vrátit“ after the project was shared meanwhile: the marks went to the new key.
  p.chat = [];
  sendMessage(p, newMessage(petr, 'Nová', Date.now() + 1, 'x1')!);
  setMute('all');
  await wait(10);
  draw();
  readBtn.click();
  ids = { ...ids, share: 'S2' };
  draw();
  eq('read, then shared: still read', document.getElementById('notify-count')!.hidden, true);
  readBtn.click();
  eq('… „Vrátit“ applies to the key it has now', document.getElementById('notify-count')!.textContent, '1');

  // A colleague's project with the same `meta.pid` as an own muted copy: two projects.
  const keep = JSON.stringify(st().get('p:ownid123'));
  st().set('p:ownid123', { ...st().get('p:ownid123')!, m: 'none' });
  const muted = JSON.stringify(st().get('p:ownid123'));
  p = newProject();
  guest = true;
  ids = { pid: 'ownid123', share: null, loc: null }; // its content loaded, the shared id known a moment later
  app.keyChanged();
  ids = { pid: 'ownid123', share: 'G1', loc: null };
  draw();
  eq('a guest: the own copy’s mute never applies', [keep !== muted, st().get('s:G1')?.m, st().get('s:G1')?.t], [true, 'all', 0]);
  await wait(5);
  setMute('mine');
  guest = false;
  ids = { pid: 'ownid123', share: null, loc: null };
  draw();
  eq('… and after leaving it the own copy’s state is untouched', JSON.stringify(st().get('p:ownid123')), muted);
  ids = { ...ids, loc: 'local:C:/copy' };
  draw();
  eq('… nor when it is saved as an own copy (the copy’s own state applies)', [JSON.stringify(st().get('p:ownid123')), sel.value], [muted, 'none']);

  // A guest reads all, saves an own copy within the 10 s and takes it back: only the shared project's mark goes back.
  p = newProject();
  guest = true;
  ids = { pid: 'ownid123', share: 'G2', loc: null };
  draw();
  await wait(5);
  sendMessage(p, newMessage(petr, 'Kolegovi', Date.now(), 'z1')!);
  await wait(5);
  draw();
  readBtn.click();
  const readTo = st().get('s:G2')!.r;
  guest = false;
  ids = { pid: 'ownid123', share: null, loc: 'local:C:/copy2' };
  draw();
  readBtn.click();
  eq('„Vrátit“ after saving an own copy: the shared key only', [st().get('s:G2')!.r < readTo, JSON.stringify(st().get('p:ownid123'))], [true, muted]);

  // An own shared project opened with a muted copy of the same id on the device: not muted (two projects).
  p = newProject();
  ids = { pid: 'ownid123', share: 'O1', loc: 'local:C:/o' };
  draw();
  eq('own shared project: a copy’s mute never applies', [st().get('s:O1')?.m, st().get('s:O1')?.t], ['all', 0]);
  await wait(5);
  setMute('mine');
  // Sharing found ended right after opening, before any redraw: the state is not lost.
  p = newProject();
  app.keyChanged();
  ids = { pid: null, share: null, loc: 'local:C:/o' };
  app.keyChanged();
  eq('sharing ended right after opening: the state goes along', st().get('l:local:C:/o')?.m, 'mine');
  // Renamed: the state goes along, a new project at the old place starts anew.
  ids = { ...ids, loc: 'local:C:/o2' };
  app.moved('local:C:/o');
  eq('renamed: along, nothing left at the old place', [st().get('l:local:C:/o2')?.m, st().get('l:local:C:/o')], ['mine', undefined]);

  // No key: not saved, not shared.
  p = newProject();
  sendMessage(p, newMessage(petr, 'Zpráva', Date.now(), 'y1')!);
  ids = { pid: null, share: null, loc: null };
  const states = JSON.stringify(st().state);
  draw();
  eq('no key: the button is off and says why', [readBtn.disabled, readBtn.title], [true, NO_KEY]);
  setMute('none');
  eq('no key: the mute says why and goes back', [notices.at(-1), sel.value], [NO_KEY, 'all']);
  (app.menu().find((m) => m.label.startsWith('Označit všechna')) as { action(): void }).action();
  eq('no key: the command says why too', [notices.length, notices.at(-1), JSON.stringify(st().state) === states], [2, NO_KEY, true]);
  const kept = (k: string) => Object.keys(JSON.parse(localStorage.getItem(k)!) as object);
  eq('the device keeps the states', [...new Set([...kept(STATE_KEY), ...kept(keyOf(STATE_KEY, NOBODY))])].sort(), ['d:F', 'l:local:C:/o2', 'p:ownid123', 's:G1', 's:G2', 's:O1', 's:S1', 's:S2']);
}

// ---- main.ts: every key from the one place, nothing written into a colleague's project
{
  const main = readFileSync('src/main.ts', 'utf8').replaceAll('\r\n', '\n');
  eq('main.ts: the ids know the guest’s shared project', main.includes('const openIds = () => projectIds(state.project, store.locKey, cloud.guestPidShown);'), true);
  eq('main.ts: research, translation, voices, sprint, sides, chat', ['projectKey: () => memoKey(openIds())', 'projectKey: () => consentKey(openIds())', 'projectKey: () => voicesKey(openIds())', 'const place = placeKey(openIds());', "const sidesProject = () => placeKey(openIds()) ?? 'memory';", 'ids: () => openIds(),'].filter((x) => !main.includes(x)), []);
  eq('main.ts: no key put together elsewhere', /share:\$\{|projectPid\(/.test(main), false);
  eq('main.ts: the voices never make an id in a colleague’s project', /const have = voicesKey\(openIds\(\)\);\n[^\n]*\n    if \(have \|\| cloud\.isGuest \|\| isReadOnly\(\)\) return have;/.test(main), true);
}
await settle();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
