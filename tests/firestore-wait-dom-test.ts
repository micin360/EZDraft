// #597 (D-208): the server refuses (the daily limit), is silent, answers after 15 s, or the device is offline – the
// real Projects page and CloudController over the in-memory Firestore. Every action ends or says what it waits
// for; what „failed“ never goes through later. The suite moves the clock itself (./clock): no time depends on the machine.
import './dom-setup';
import { startClock } from './clock';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { afterTxGet, answer, asked, asking, docGate, auth, bytes, commitHook, held, memory, net, reads, rules, store, unavailable } from './fakes/firebase';
import type { Project } from '../src/types';
import type { HubHost } from '../src/hub';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clock = startClock();
const { go } = clock;
const alerts: string[] = [];
/** The questions asked (each answered yes). */
const asks: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) {
  t.alert = (m: unknown) => void alerts.push(String(m));
  t.confirm = (m: unknown) => (asks.push(String(m)), true);
}
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
/** `s` seconds of the app. */
const secs = (s: number) => clock.advance(s * 1000);
const until = async (f: () => unknown, s = 60) => {
  for (let i = 0; i < s * 2 && !f(); i++) await secs(0.5);
  return !!f();
};

const { SyncEngine } = await import('../src/cloud/engine');
const { claimLegacy, db, putDoc, shareKey } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');
const { ProjectsHub } = await import('../src/hub');
const { abandon, abandoned } = await import('../src/cloud/abandoned');
const { sweepAbandoned } = await import('../src/cloud/firestore');
const { NO_ACCESS_LINK, NO_ACCESS_NEVER, NO_ACCESS_PEOPLE } = await import('../src/cloud/transport');

const ME = { uid: 'uM', name: 'Marie', email: 'm@example.com', photo: null, verified: true };
auth.uid = ME.uid;
auth.email = ME.email;
rules.getMissing = true;
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
const network = (on: boolean) => window.dispatchEvent(new Event(on ? 'online' : 'offline'));
network(true);

const seed = new SyncEngine();
const base = newProject([{ id: 'b1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]);
seed.seed(base);
const state = Y.encodeStateAsUpdate(seed.doc);
const theirs = (pid: string, title: string) => {
  store.set(`projects/${pid}`, { owner: 'uX', ownerName: 'Ota', ownerEmail: 'ota@example.com', link: 'edit', visitors: [ME.uid], title, stateVersion: 'v0', updatedAt: 5 });
  store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(state) });
};
const LINKED = 'pLinked59700';
const BY_MAIL = 'pByMail59700';
const INVITED = 'pInvited5970';
const reset = () => {
  store.clear();
  memory.clear();
  net.how = 'ok';
  commitHook.fn = null;
  localStorage.clear();
  alerts.length = 0;
  theirs(LINKED, 'Přes odkaz');
  theirs(BY_MAIL, 'Podle e-mailu');
  store.set(`projects/${BY_MAIL}`, { ...store.get(`projects/${BY_MAIL}`), visitors: [], link: 'off' });
  store.set(`teams/${BY_MAIL}`, { people: [ME.email], roles: { [ME.email]: 'editor' }, joined: [ME.email], declined: [] });
  theirs(INVITED, 'Pozvání');
  store.set(`projects/${INVITED}`, { ...store.get(`projects/${INVITED}`), visitors: [], link: 'off' });
  store.set(`teams/${INVITED}`, { people: [ME.email], roles: { [ME.email]: 'editor' }, joined: [], declined: [] });
  store.set(`invites/${INVITED}~${ME.email}`, { pid: INVITED, to: ME.email, from: 'ota@example.com', title: 'Pozvání', createdAt: 5 });
};
/** The device remembers what the server has now. */
const remember = () => {
  for (const [k, d] of store) if (/^(projects|teams|invites)\/[^/]+$/.test(k)) memory.set(k, d);
};

// ------------------------------------------------------------------ the app
for (const id of ['account', 'presence', 'cloud-status']) {
  const e = document.createElement('div');
  e.id = id;
  document.body.append(e);
}
let open: Project = newProject();
let locked = false;
const host = {
  editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
  paperWrap: document.createElement('div'),
  project: () => open,
  loadShared: (p: Project) => void (open = p),
  applyRemote() {},
  setReadOnly: (on: boolean) => void (locked = on),
  stateChanged() {},
  setShare: (s: Project['share'] | null) => {
    if (s) open.share = s;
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
(ctrl as unknown as { user: unknown }).user = ME;
const dlg = document.querySelector<HTMLDialogElement>('dialog.cloud-dialog')!;
const none = async () => null;
const empty = async () => [];
/** The shared projects the Projects page was asked to open. */
const opened: string[] = [];
const hub = new ProjectsHub({
  cloud: ctrl, store: { listLocal: empty, loc: { kind: 'none' } }, current: () => null, continueCurrent() {}, openSettings() {}, newProject: none, openFile: none, openLocal: none, openDrive: none,
  openShared: async (pid: string) => (opened.push(pid), null), trashDrive: async () => false, openRecent: none, recent: () => [], forgetRecent() {}, isDesktop: () => false, backups: empty, restoreBackup: none, downloadBackup: none, discardBackup: none,
  openRescued: none, unsentDamaged: empty, openUnsent: none, downloadUnsent: none, discardUnsent: none, droppedVersions: empty, openDropped: none, downloadDropped: none, deleteDropped: none, deviceCopies: empty,
  readDeviceCopy: none, openDeviceCopy: none, deleteDeviceCopy: none,
} as unknown as HubHost);
const cards = () => [...document.querySelectorAll('.hub-card.shared .hub-title, .hub-invite .hub-title')].map((e) => e.textContent).sort();
const note = () => document.querySelector('.hub-cloud-note:not([hidden]) p')?.textContent ?? '';
const again = () => document.querySelector<HTMLButtonElement>('.hub-cloud-note button');
const says = () => document.querySelector('.cloud-wait')?.textContent ?? '';
const LIMIT = /denní limit/;
const ALL = ['Podle e-mailu', 'Pozvání', 'Přes odkaz'];

// ------------------------------------------------------------------ the Projects page
{
  reset();
  await go(hub.show());
  eq('page: the server answers – everything, nothing said', [cards(), note(), asking.size], [ALL, '', 0]);
  hub.hide();
  const n = reads.list;
  await go(hub.show());
  eq('page: four questions per look (three for the projects, one for the invitations)', reads.list - n, 4);
  hub.hide();
}
for (const full of [false, true]) {
  const mem = full ? 'plná paměť' : 'prázdná paměť';
  const known = full ? ALL : [];
  const said = (why: RegExp) => [why.test(note()), /uložené v tomto zařízení/.test(note()), /nic z nich uložené není/.test(note())];
  // Refused: said at once; asked again only on „Zkusit znovu“.
  reset();
  if (full) remember();
  net.how = 'refuse';
  let n = reads.list;
  void hub.show();
  await secs(3);
  eq(`page, refused, ${mem}: said within 3 s, what the device remembers shown`, [cards(), ...said(/požadavky nepřijímá.*denní limit/), /Doplní se/.test(note())], [known, true, full, !full, false]);
  let tries = asked.n;
  await secs(120);
  eq(`page, refused, ${mem}: never asked again by itself`, [asked.n - tries, asking.size, cards()], [0, 0, known]);
  again()!.focus();
  again()!.click();
  await secs(1);
  await until(() => !/Načítám/.test(note()));
  eq(`page, refused, ${mem}: „Zkusit znovu“ refused again – said again, the focus stays`, [...said(/denní limit/), document.activeElement === again()], [true, full, !full, true]);
  eq(`page, refused, ${mem}: one more round of questions only`, asked.n - tries, 4);
  net.how = 'ok';
  again()!.click();
  await secs(1);
  await until(() => !note());
  eq(`page, refused, ${mem}: „Zkusit znovu“ gone – the focus goes to the search`, document.activeElement?.classList.contains('hub-search'), true);
  eq(`page, refused, ${mem}: „Zkusit znovu“ once it answers – everything, the note gone`, [cards(), note(), reads.list - n], [ALL, '', 4]);
  hub.hide();
  // Silent: said after 4 s, filled by itself when the answer comes (after 15 s), read only once.
  reset();
  if (full) remember();
  net.how = 'silent';
  n = reads.list;
  void hub.show();
  await secs(6);
  eq(`page, silent, ${mem}: said within 6 s, what the device remembers shown`, [cards(), ...said(/zatím neodpověděl.*Doplní se/)], [known, true, full, !full]);
  tries = asked.n;
  await secs(9);
  answer();
  await secs(1);
  eq(`page, answers after 15 s, ${mem}: filled by itself, the note gone, read once`, [cards(), note(), reads.list - n, asking.size, asked.n - tries], [ALL, '', 4, 0, 0]);
  hub.hide();
  // Left while it waits: nothing goes on.
  net.how = 'silent';
  void hub.show();
  await secs(6);
  hub.hide();
  n = reads.list;
  answer();
  await secs(1);
  eq(`page left while waiting, ${mem}: nothing asked any more`, [asking.size, reads.list - n], [0, 0]);
  // Offline: nothing asked; back online asked by itself.
  reset();
  if (full) await go(putDoc({ key: shareKey(ME.uid, LINKED), info: { info: { id: LINKED, title: 'Přes odkaz', owner: 'uX', ownerName: 'Ota', ownerEmail: '', link: 'edit', updatedAt: 1, people: [], member: null }, role: 'editor' } }));
  network(false);
  n = reads.list;
  void hub.show();
  await secs(1);
  eq(`page, offline, ${mem}: said at once, nothing asked`, [cards(), ...said(/offline/), reads.list - n], [full ? ['Přes odkaz'] : [], true, full, !full, 0]);
  network(true);
  await secs(2);
  eq(`page, back online, ${mem}: filled by itself`, [cards(), note()], [ALL, '']);
  hub.hide();
  await go(db.docs.clear());
}
// The project of an accepted invitation can't be read after the lists were: never silently missing.
{
  reset();
  unavailable.add(`projects/${BY_MAIL}`);
  void hub.show();
  await secs(3);
  eq('page: a part of the answer not read – said, nothing promised', [/nepodařilo dokončit/.test(note()), /Doplní se/.test(note())], [true, false]);
  unavailable.clear();
  again()!.click();
  await secs(1);
  eq('page: … all of it after „Zkusit znovu“', [cards(), note()], [ALL, '']);
  hub.hide();
}

// ------------------------------------------------------------------ actions
type How = 'refuse' | 'silent' | 'late' | 'offline';
/** Runs `act` with the server so; how long until something was said (`soon`: 2 s at most), what was said at the end. */
async function run(how: How, act: () => Promise<unknown>) {
  alerts.length = 0;
  net.how = how === 'refuse' ? 'refuse' : how === 'offline' ? 'ok' : 'silent';
  if (how === 'offline') network(false);
  const t0 = clock.now();
  let first = -1;
  let ended = false;
  let error = '';
  let shown = '';
  const p = act().then(() => undefined, (e: unknown) => void (error = e instanceof Error ? e.message : String(e))).then(() => (ended = true));
  const later = how === 'late' ? setTimeout(answer, 15_000) : undefined;
  const look = () => {
    if (first < 0 && (says() || alerts.length)) first = clock.now() - t0;
    shown ||= says();
  };
  await go(p, look, 300_000).catch((e: Error) => void (error = e.message)); // never ended: `ended` stays false
  clearTimeout(later);
  const took = (clock.now() - t0) / 1000;
  if (how === 'offline') network(true);
  return { ended, took, shown, said: error || alerts.join('\n'), left: says(), soon: (first < 0 ? took : first / 1000) <= 2 };
}

const mine = () => [...store].filter(([k, d]) => /^projects\/[^/]+$/.test(k) && d.owner === ME.uid);
for (const how of ['refuse', 'silent', 'late', 'offline'] as How[]) {
  reset();
  open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
  const r = await run(how, () => ctrl.startSharing());
  if (how === 'late') {
    eq('sharing on, answers after 15 s: turned on, said meanwhile', [r.shown, r.said, !!open.share, mine().length, mine()[0]?.[1].creating, r.left], ['Zapínám sdílení – čekám na server…', '', true, 1, false, '']);
  } else {
    eq(`sharing on, ${how}: ended with why, not shared`, [r.ended, /zůstává nesdílený|jen s připojením/.test(r.said), how === 'offline' || LIMIT.test(r.said), open.share ?? null, r.soon, r.took < 25, r.left], [true, true, true, null, true, true, '']);
    answer();
    await secs(25);
    eq(`sharing on, ${how}: nothing of it on the server or in the device, also once it answers`, [[...store.keys()].filter((k) => mine().some(([m]) => k.startsWith(m))), await go(db.docs.count())], [[], 0]);
    await go(ctrl.startSharing());
    eq(`sharing on, ${how}: the next try makes one copy`, [mine().length, mine()[0]?.[0] === `projects/${open.share?.pid}`], [1, true]);
  }
  await go(ctrl.stopSharing());
  eq(`sharing on, ${how}: ended again`, [mine().length, open.share ?? null], [0, null]);
}
// Silent from each of the three writes on, answering only after the clean-up gave up too: the late write goes through.
for (const at of [1, 2, 3]) {
  for (const next of ['page', 'share'] as const) {
    reset();
    open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
    const was = abandoned(ME.uid).size; // this window's memory outlives the cleared storage
    // The write n is on its way when the server goes silent.
    let n = 0;
    commitHook.fn = () => {
      if (++n !== at) return 'ok';
      net.how = 'silent';
      return 'hang';
    };
    const r = await run('silent', () => {
      net.how = 'ok';
      return ctrl.startSharing();
    });
    eq(`late write ${at}: said it failed, remembered`, [/zůstává nesdílený/.test(r.said), open.share ?? null, abandoned(ME.uid).size - was], [true, null, 1]);
    await secs(45); // the clean-up gave up as well
    commitHook.fn = null;
    held.release(); // written now
    await secs(1);
    const there = mine().length;
    answer();
    if (next === 'page') {
      void hub.show();
      await until(() => !mine().length);
      eq(`late write ${at}: written after all (${there}) – the Projects page removes it`, [there, mine().length, [...store.keys()].some((k) => /\/state\//.test(k) && !k.includes('597'))], [1, 0, false]);
      hub.hide();
    } else {
      await go(ctrl.startSharing());
      eq(`late write ${at}: written after all (${there}) – the next try leaves just its own copy`, [there, mine().length, mine()[0]?.[0] === `projects/${open.share?.pid}`], [1, 1, true]);
      await go(ctrl.stopSharing());
    }
  }
}

// Opening a shared project
for (const how of ['refuse', 'silent', 'late', 'offline'] as How[]) {
  for (const copy of [false, true]) {
    reset();
    await go(db.docs.clear());
    open = newProject();
    if (copy) {
      await go(ctrl.openCloud(LINKED));
      await go(ctrl.leave());
      open = newProject();
    }
    const r = await run(how, () => ctrl.openCloud(LINKED));
    const opened = open.blocks.some((b) => b.text === 'INT. KAVÁRNA - DEN');
    if (copy) eq(`open, ${how}, a copy in the device: opened from it`, [opened, r.said, r.took < 9, r.left], [true, '', true, '']);
    else if (how === 'late') eq('open, answers after 15 s: opened, said meanwhile', [opened, r.said, r.shown], [true, '', 'Otevírám sdílený projekt – čekám na server…']);
    else eq(`open, ${how}: ended with why`, [r.ended, opened, how === 'offline' ? /Jste offline/.test(r.said) : LIMIT.test(r.said) && /zatím v zařízení/.test(r.said), r.soon, r.took < 25, r.left], [true, false, true, true, true, '']);
    answer();
    await go(ctrl.leave());
  }
}
// Leaving an open one never waits for the server.
{
  reset();
  await go(db.docs.clear());
  await go(ctrl.openCloud(LINKED));
  const r = await run('silent', () => ctrl.leave());
  eq('leaving the open project, silent: ends', [r.ended, r.took < 5], [true, true]);
  answer();
  // Another one opened from it: the time of leaving it counts too.
  await go(db.docs.clear());
  open = newProject();
  await go(ctrl.openCloud(LINKED));
  const o = await run('silent', () => ctrl.openCloud(BY_MAIL));
  eq('another project opened from an open one, silent: said within 2 s, ended with why', [o.soon, o.shown, o.ended, LIMIT.test(o.said), o.took < 25, o.left], [true, 'Otevírám sdílený projekt – čekám na server…', true, true, true, '']);
  answer();
  await go(ctrl.leave());
}

// Invitations, leaving a project, ending sharing, people
const answers: [string, () => Promise<unknown>, () => boolean][] = [
  ['invitation accepted', () => ctrl.answerInvite(INVITED, 'joined'), () => (store.get(`teams/${INVITED}`)!.joined as string[]).length === 1],
  ['invitation declined', () => ctrl.answerInvite(INVITED, 'declined'), () => (store.get(`teams/${INVITED}`)!.declined as string[]).length === 1],
  ['project left', () => ctrl.leaveShared(BY_MAIL), () => (store.get(`teams/${BY_MAIL}`)!.joined as string[]).length === 0],
];
for (const [name, act, done] of answers) {
  for (const how of ['refuse', 'silent', 'late', 'offline'] as How[]) {
    reset();
    const r = await run(how, act);
    if (how === 'late') eq(`${name}, answers after 15 s: done, said meanwhile`, [done(), r.said, /čekám na server/.test(r.shown)], [true, '', true]);
    else eq(`${name}, ${how}: ended with why`, [r.ended, how === 'offline' ? /Jste offline/.test(r.said) : (how === 'silent' ? /včas nepotvrdil/ : LIMIT).test(r.said), done(), r.soon, r.took < 25, r.left], [true, true, false, true, true, '']);
    answer();
    await secs(1);
  }
}
for (const how of ['refuse', 'silent', 'late', 'offline'] as How[]) {
  reset();
  await go(db.docs.clear());
  open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
  await go(ctrl.startSharing());
  const r = await run(how, () => ctrl.stopSharing());
  if (how === 'late') eq('sharing off, answers after 15 s: ended, said meanwhile', [r.ended, r.left, mine().length, open.share ?? null, /Ukončuji/.test(r.shown)], [true, '', 0, null, true]);
  else {
    eq(`sharing off, ${how}: ended with why, still shared`, [r.ended, how === 'offline' ? /jen s připojením/.test(r.said) : LIMIT.test(r.said), !!open.share, r.soon, r.took < 25], [true, true, true, true, true]);
    answer();
    await secs(5);
    await go(ctrl.stopSharing());
    eq(`sharing off, ${how}: ended once it answers`, [mine().length, open.share ?? null], [0, null]);
  }
}
for (const how of ['refuse', 'silent', 'late'] as How[]) {
  reset();
  await go(db.docs.clear());
  open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
  await go(ctrl.startSharing());
  await until(() => !/Zjišťuji/.test(dlg.textContent ?? ''));
  const add = async (label: string, email?: string) => {
    if (email) dlg.querySelector<HTMLInputElement>('.people-input')!.value = email;
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === label)!.click();
  };
  const err = () => [...dlg.querySelectorAll('.people .acc-error')].map((e) => e.textContent).join('');
  const waits = () => dlg.querySelector('.people .share-state')!.textContent;
  net.how = how === 'refuse' ? 'refuse' : 'silent';
  await add('Přidat', 'nova@example.com');
  await secs(4);
  const said = [how === 'refuse' ? LIMIT.test(err()) : waits() === 'Ukládám – čekám na server…'];
  if (how === 'late') {
    await secs(11);
    answer();
    await secs(3);
    eq('person added, answers after 15 s: added, said meanwhile', [said, dlg.querySelector('.people-email')?.textContent, err(), waits()], [[true], 'nova@example.com', '', '']);
  } else {
    await secs(20);
    eq(`person added, ${how}: said why, not added`, [said, (how === 'refuse' ? LIMIT : /včas nepotvrdil/).test(err()), waits(), dlg.querySelectorAll('.people-email').length], [[true], true, '', 0]);
    answer();
    await secs(2);
    eq(`person added, ${how}: not added later either`, store.has(`teams/${open.share?.pid}`), false);
    net.how = how as 'refuse' | 'silent';
    await add('Přidat lidi z jiného projektu…');
    await secs(25);
    eq(`people of another project, ${how}: said why`, [/Seznam projektů se nepodařilo načíst\./.test(err()), LIMIT.test(err())], [true, true]);
    // The link (#588)
    const view = dlg.querySelector<HTMLInputElement>('input[value="view"]')!;
    view.click();
    await secs(3);
    const fs = dlg.querySelector('fieldset')!;
    const now = fs.textContent ?? '';
    await secs(25);
    eq(`link, ${how}: said what it waits for or why`, [how === 'refuse' ? LIMIT.test(now) : /Ukládám – čekám na server/.test(now), (how === 'refuse' ? LIMIT : /včas nepotvrdil/).test(fs.querySelector('.acc-error')!.textContent ?? '')], [true, true]);
    answer();
    await secs(2);
    eq(`link, ${how}: not switched on later`, mine()[0]?.[1].link, 'off');
  }
  await go(ctrl.stopSharing());
}

// Found by the independent check (G4)
const card = (t: string) => [...document.querySelectorAll<HTMLButtonElement>('.hub-open')].find((b) => b.querySelector('.hub-title')!.textContent === t)!;
{
  // The answer comes while the focus is on a card (or a question is open in one): the note at once, the lists once it is left.
  reset();
  remember();
  memory.delete(`invites/${INVITED}~${ME.email}`);
  net.how = 'silent';
  void hub.show();
  await secs(6);
  card('Přes odkaz').focus();
  const held1 = document.activeElement;
  answer();
  await secs(1);
  const note1 = document.querySelector<HTMLElement>('.hub-cloud-note')!.hidden;
  const before = [cards().includes('Pozvání'), document.activeElement === held1];
  document.querySelector<HTMLElement>('.hub-search')!.focus();
  await secs(1);
  eq('page: answered with the focus on a card – the note stays with the lists, both follow once it is left', [note1, before, cards(), note()], [false, [false, true], ALL, '']);
  hub.hide();
  // Back online while the lists are still being read: asked after it.
  reset();
  network(false);
  const lists = (hub as unknown as { host: { backups: () => Promise<unknown[]> } }).host;
  let go!: () => void;
  lists.backups = () => new Promise((r) => (go = () => r([])));
  void hub.show();
  await secs(1);
  network(true);
  await secs(1);
  go();
  lists.backups = empty;
  await secs(3);
  eq('page: the network back while the lists are read – filled by itself', [cards(), note()], [ALL, '']);
  hub.hide();
  // Left at once: nothing is asked.
  const n = asked.n;
  void hub.show();
  hub.hide();
  await secs(3);
  eq('page: left at once – nothing asked', [asked.n - n, asking.size], [0, 0]);
}
{
  // An answer given up isn't sent again by the SDK's next run.
  reset();
  commitHook.fn = () => 'again';
  const r = await run('silent', () => {
    net.how = 'ok';
    return ctrl.answerInvite(INVITED, 'joined');
  });
  commitHook.fn = null;
  held.release();
  await secs(1);
  eq('invitation, the connection lost after it was given up: not sent again', [/včas nepotvrdil/.test(r.said), (store.get(`teams/${INVITED}`)!.joined as string[]).length], [true, 0]);
  // The answer lost, the SDK sends it again and the rules refuse the second one: not said as a failure.
  reset();
  let k = 0;
  commitHook.fn = () => (++k === 1 ? 'again' : 'denied');
  const p = ctrl.answerInvite(INVITED, 'joined').then(() => '', (e: Error) => e.message);
  await secs(1);
  held.release();
  eq('invitation, sent twice and refused then: not confirmed, never „už neplatí“', /včas nepotvrdil/.test(await go(p)), true);
  commitHook.fn = null;
}
{
  // A colleague's open project that could not be left: it stays as it is on the screen, said that it isn't connected.
  reset();
  await go(db.docs.clear());
  for (const how of ['refuse', 'silent'] as const) {
    await go(ctrl.openCloud(BY_MAIL));
    const r = await run(how, () => {
      setTimeout(() => open.blocks.push({ id: 'typed', type: 'action', text: 'Psáno mezitím.' }), 3000);
      return ctrl.leaveShared(BY_MAIL);
    });
    await secs(3); // refused: it ended before
    answer();
    await secs(30);
    eq(`open project not left, ${how}: said why and that it isn't connected, what was typed stays`, [(how === 'refuse' ? LIMIT : /včas nepotvrdil/).test(r.said), /odpojený/.test(r.said), open.blocks.some((b) => b.id === 'typed'), locked, ctrl.active], [true, true, true, false, false]);
  }
  // Something else opened meanwhile: that stays.
  await go(ctrl.openCloud(BY_MAIL));
  net.how = 'silent';
  const end = ctrl.leaveShared(BY_MAIL).catch(() => undefined);
  await secs(3);
  const other = ctrl.openCloud(LINKED);
  await secs(10);
  net.how = 'ok';
  answer();
  await go(other);
  await go(end);
  await secs(5);
  eq('project being left, another one opened meanwhile: that one stays', [ctrl.active, ctrl.info?.pid, locked], [true, LINKED, false]);
  await go(ctrl.leave());
  // Left: what is shown can be edited (and saved as an own copy).
  reset();
  await go(db.docs.clear());
  await go(ctrl.openCloud(BY_MAIL));
  await go(ctrl.leaveShared(BY_MAIL));
  eq('project left: not locked', [locked, ctrl.active], [false, false]);
  // The connection lost after each of its two writes: refused when sent again.
  for (const at of [1, 2]) {
    reset();
    let k = 0;
    if (at === 1) commitHook.fn = () => (++k === 1 ? 'again' : k === 2 ? 'denied' : 'ok');
    else
      afterTxGet.fn = (path) => {
        if (++k > 1) throw Object.assign(new Error('x'), { code: 'permission-denied' });
        store.set(path, { ...store.get(path) }); // changed meanwhile: run again
      };
    const p = ctrl.leaveShared(BY_MAIL).then(() => '', (e: Error) => e.message);
    await secs(1);
    if (at === 1) held.release();
    const said = await go(p);
    commitHook.fn = null;
    afterTxGet.fn = null;
    if (at === 1) eq('leaving, the first write sent twice: goes on, left', [said, (store.get(`teams/${BY_MAIL}`)!.joined as string[]).includes(ME.email)], ['', false]);
    else eq('leaving, the second write sent twice: not confirmed, never „no access“', /včas nepotvrdil/.test(said), true);
  }
}
{
  // The lists answered, a project shared by e-mail (read one by one) only much later: the rest shown, then filled.
  reset();
  let go!: () => void;
  docGate.p = new Promise((r) => (go = r));
  const n = asked.n;
  void hub.show();
  await secs(8);
  const first = [cards(), /zatím neodpověděl.*Doplní se/.test(note())];
  await secs(20);
  go();
  docGate.p = null;
  await until(() => !note());
  eq('page: a document of the list answered after 25 s – said, filled by itself, not asked again', [first, cards(), note(), asked.n - n], [[['Pozvání', 'Přes odkaz'], true], ALL, '', 4]);
  hub.hide();
  // The focus in a card before the server is given up on: said all the same.
  reset();
  net.how = 'silent';
  void hub.show();
  await secs(1);
  const b = document.createElement('button');
  document.querySelector('.hub-lists')!.append(b);
  b.focus();
  await secs(6);
  eq('page: silent with the focus on a card – said at once', [/zatím neodpověděl/.test(note()), document.activeElement === b], [true, true]);
  answer();
  hub.hide();
  // Pressed when the answer comes: the card stays under the pointer until it is released.
  reset();
  remember();
  memory.delete(`invites/${INVITED}~${ME.email}`);
  net.how = 'silent';
  void hub.show();
  await secs(6);
  const pressed = card('Přes odkaz');
  pressed.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  answer();
  await secs(1);
  const kept = pressed.isConnected && !!note();
  window.dispatchEvent(new Event('pointerup'));
  await until(() => !pressed.isConnected);
  eq('page: answered during a press – drawn after it', [kept, cards()], [true, ALL]);
  hub.hide();
}
{
  // The device's storage full: the unfinished copy is removed all the same.
  reset();
  await go(db.docs.clear());
  open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
  const set = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  let k = 0;
  commitHook.fn = () => (++k === 3 ? 'denied' : 'ok');
  await go(ctrl.startSharing());
  commitHook.fn = null;
  eq('sharing failed with the storage full: nothing left on the server', [open.share ?? null, await until(() => !mine().length)], [null, true]);
  localStorage.setItem = set;
  // Remembered while a write could still come, forgotten after it.
  reset();
  commitHook.fn = () => 'denied';
  await go(ctrl.startSharing());
  commitHook.fn = null;
  await secs(2);
  const kept = abandoned(ME.uid).size > 0;
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  await go(hub.show());
  hub.hide();
  Date.now = now;
  eq('a failed sharing: remembered for ten minutes, then forgotten', [kept, abandoned(ME.uid).size], [true, 0]);
}
{
  // People: the server silent only from the second read on; the dialog closed meanwhile.
  reset();
  await go(db.docs.clear());
  alerts.length = 0;
  open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
  await go(ctrl.startSharing());
  await until(() => !/Zjišťuji/.test(dlg.textContent ?? ''));
  afterTxGet.fn = () => {
    afterTxGet.fn = null;
    net.how = 'silent';
  };
  dlg.querySelector<HTMLInputElement>('.people-input')!.value = 'nova@example.com';
  [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Přidat')!.click();
  await secs(3);
  dlg.close();
  await secs(20);
  answer();
  await secs(2);
  eq('person added, silent from the second read: said though the dialog is closed, never written later', [/včas nepotvrdil/.test(alerts.join()), store.has(`teams/${open.share?.pid}`)], [true, false]);
  await go(ctrl.stopSharing());
}
{
  // The SDK busy with something else: what the device remembers comes only after the first word.
  const { askLists } = await import('../src/cloud/serverwait');
  let on!: (s: unknown) => void;
  let err!: (e: unknown) => void;
  let stopped = 0;
  const F = { onSnapshot: (_q: unknown, _o: unknown, a: typeof on, b: typeof err) => ((on = a), (err = b), () => void stopped++) };
  const told: unknown[] = [];
  const end = new AbortController();
  const list = askLists(F as never, [{ q: {} as never }], async ([d]) => d as unknown[], { signal: end.signal, told: (l, why) => void told.push([l.length, why]) });
  await go(list);
  on({ docs: [1], metadata: { fromCache: true } });
  await secs(1);
  on({ docs: [1, 2], metadata: { fromCache: false } });
  await secs(1);
  eq('list: silent, then the device’s memory, then the server', [told, stopped], [[[0, 'silent'], [1, 'silent'], [2, null]], 1]);
  told.length = 0;
  const other = askLists(F as never, [{ q: {} as never }], async ([d]) => d as unknown[], { signal: end.signal, told: (l, why) => void told.push([l.length, why]) });
  err(Object.assign(new Error('x'), { code: 'internal' }));
  await go(other);
  eq('list: another failure – not taken for the limit nor waited for', [told, stopped], [[[0, 'failed']], 2]);
}

// Another account while the server is silent (D-204): the answer for the previous one is never shown.
{
  reset();
  remember();
  net.how = 'silent';
  void hub.show();
  await secs(6);
  const before = [cards().length > 0, !!note()];
  const c = ctrl as unknown as { user: unknown; emit(): void };
  c.user = { ...ME, uid: 'uJiny', email: 'jiny@example.com', name: 'Jiný' };
  c.emit();
  const at = [cards(), note()];
  answer();
  await secs(1);
  await until(() => !note());
  eq('page: another account while waiting – nothing of the previous one', [before, at, cards(), note()], [[true, true], [[], ''], [], '']);
  c.user = ME;
  c.emit();
  await until(() => cards().length === 3);
  eq('page: … back again – its own lists', [cards(), note()], [ALL, '']);
  // The invitations being read again (the window came back) when the account changes: answered before the new one's.
  const real1 = ctrl.listInvites;
  let old!: () => void;
  let asks = 0;
  ctrl.listInvites = function (ear) {
    if (ear) return new Promise(() => undefined); // the new account's own answer never comes
    asks++;
    return new Promise((r) => (old = () => r([{ pid: 'pCizi', title: 'Cizí pozvánka', from: 'a@example.com', at: 1 }])));
  };
  (hub as unknown as { invitesReadAt: number }).invitesReadAt = 0;
  window.dispatchEvent(new Event('focus'));
  await secs(1);
  net.how = 'silent';
  c.user = { ...ME, uid: 'uJiny', email: 'jiny@example.com', name: 'Jiný' };
  c.emit();
  await secs(2);
  old();
  await secs(1);
  eq('page: invitations of the previous account answered late – never shown', [asks, cards()], [1, []]);
  ctrl.listInvites = real1;
  answer();
  c.user = ME;
  c.emit();
  await until(() => cards().length === 3);
  hub.hide();
}

// ------------------------------------------------------------------ another account while an action waits (#616, D-215)
{
  const JINY = { uid: 'uJiny', name: 'Jiný', email: 'jiny@example.com', photo: null, verified: true };
  const FOR_B = 'pForOther616';
  const c = ctrl as unknown as { accountTold(u: unknown): void; emit(): void };
  /** Signed in as another account (null = signed out), as Firebase tells it. */
  const sign = (u: typeof ME | null) => {
    auth.uid = u?.uid ?? '';
    auth.email = u?.email ?? '';
    c.accountTold(u);
    c.emit();
  };
  /** The question asked now is agreed to only after another account signed in (from the n-th one on). */
  const agreedLate = async (act: () => Promise<unknown>, from = 1) => {
    const g = globalThis as unknown as Record<string, unknown>;
    const yes = window.confirm;
    let n = 0;
    g.confirm = window.confirm = () => {
      if (++n >= from) sign(JINY);
      return true;
    };
    await act();
    await secs(3);
    g.confirm = window.confirm = yes;
    return n;
  };
  const CHANGED = 'Účet se mezitím změnil. Zkontrolujte výsledek a případně to zkuste znovu.';
  const titles = () => ['.hub-invite', '.hub-card.shared'].map((s) => [...document.querySelectorAll(`${s} .hub-title`)].map((e) => e.textContent).sort());
  /** Nothing of the first account on the screen or in a message: its projects, who invited it, its people. */
  const PRIVATE = /Pozvání|Podle e-mailu|Přes odkaz|ota@example|m@example|nova@example|Tajný/;
  const shownText = () => {
    const page = document.body.cloneNode(true) as HTMLElement;
    for (const e of page.querySelectorAll('[hidden], dialog:not([open])')) e.remove();
    return page.textContent ?? '';
  };
  const quiet = () => [alerts.splice(0), PRIVATE.test(shownText()) || asks.some((q) => PRIVATE.test(q)), says()];
  const QUIET = [[], false, ''];
  const button = (text: string, inside: ParentNode = document) => [...inside.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const joined = (pid: string) => (store.get(`teams/${pid}`)?.joined as string[] | undefined) ?? [];
  const begin = async (project = false) => {
    reset();
    open = newProject([{ id: 'm1', type: 'action', text: 'Moje.' }]);
    sign(ME);
    await go(db.docs.clear());
    alerts.length = 0;
    if (project) {
      open.meta.title = 'Tajný film';
      await go(ctrl.startSharing());
      await until(() => !/Zjišťuji/.test(dlg.textContent ?? ''));
    }
    asks.length = 0;
  };

  // On the Projects page: an invitation answered, a project left.
  const invitation = (label: string) => [...document.querySelectorAll('.hub-invite')].find((e) => /Pozvání/.test(e.textContent ?? ''))!.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
  // (Back again: what waits and what is shared as the server has it. A project is left by two requests: the second one isn't sent.)
  const page: [string, () => void | Promise<void>, () => boolean, boolean, string[][]][] = [
    ['invitation accepted', () => invitation('Přijmout').click(), () => joined(INVITED).length === 1, true, [[], ALL]],
    ['invitation declined', async () => {
      invitation('Odmítnout').click();
      await secs(0);
      button('Odmítnout', document.querySelector('.hub-backup-confirm')!).click();
    }, () => (store.get(`teams/${INVITED}`)!.declined as string[]).length === 1, true, [[], ['Podle e-mailu', 'Přes odkaz']]],
    ['project left', async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Další akce – Podle e-mailu"]')!.click();
      [...document.querySelectorAll<HTMLElement>('.ctx-item')].find((b) => /Opustit projekt/.test(b.textContent ?? ''))!.click();
      await secs(0);
      asks.length = 0; // asked while it was still the first account
    }, () => !joined(BY_MAIL).includes(ME.email), false, [['Pozvání'], ['Podle e-mailu', 'Přes odkaz']]],
  ];
  for (const [name, act, done, written, after] of page) {
    for (const [who, next] of [['another account', JINY], ['signed out', null]] as const) {
      for (const late of [true, false]) {
        await begin();
        store.set(`projects/${FOR_B}`, { owner: 'uX', ownerName: 'Ota', link: 'off', visitors: [], title: 'Pro jiného', stateVersion: 'v0', updatedAt: 5 });
        store.set(`teams/${FOR_B}`, { people: [JINY.email], roles: { [JINY.email]: 'editor' }, joined: [], declined: [] });
        store.set(`invites/${FOR_B}~${JINY.email}`, { pid: FOR_B, to: JINY.email, from: 'jina@example.com', title: 'Pro jiného', createdAt: 5 });
        await go(hub.show());
        net.how = 'silent';
        await act();
        await secs(3);
        const waited = /čekám na server/.test(says());
        net.how = 'ok'; // what is asked from now on is answered; the action's own request only with answer()
        sign(next);
        const at = quiet();
        await secs(1);
        const own = next ? [cards(), document.querySelector<HTMLButtonElement>('.hub-invite .hub-answer')?.disabled] : [cards(), false];
        if (next) document.querySelector<HTMLButtonElement>('.hub-invite .hub-answer')!.click(); // its own, answered at once
        await secs(1);
        eq(`${name}, then ${who}: its own invitation answered meanwhile`, joined(FOR_B), next ? [JINY.email] : []);
        if (late) answer();
        await secs(late ? 3 : 25);
        eq(`${name}, then ${who}, ${late ? 'answered' : 'never answered'}: nothing of it shown, its own page usable`, [waited, at, own, quiet(), cards()], [true, QUIET, next ? [['Pro jiného'], false] : [[], false], QUIET, next ? ['Pro jiného'] : []]);
        answer();
        sign(ME);
        await secs(3);
        eq(`${name}, then ${who}, ${late ? 'answered' : 'never answered'}: back again – shown as it is on the server`, [done(), titles(), alerts.splice(0)], [written, after, []]);
        hub.hide();
      }
    }
  }
  {
    // Refused because of the account signed in meanwhile: never „the invitation no longer waits“, whoever is there then.
    await begin();
    await go(hub.show());
    commitHook.fn = () => 'again';
    invitation('Přijmout').click();
    await secs(3);
    sign(JINY);
    await secs(1);
    sign(ME);
    await secs(1);
    commitHook.fn = () => 'denied';
    held.release();
    await secs(3);
    commitHook.fn = null;
    eq('invitation, refused for the account in between: said so, it still waits', [document.querySelector('.hub-invite-msg')?.textContent, cards(), store.has(`invites/${INVITED}~${ME.email}`)], [CHANGED, ALL, true]);
    hub.hide();
    // The same when the first request itself is refused.
    await begin();
    await go(hub.show());
    net.how = 'silent';
    invitation('Přijmout').click();
    await secs(3);
    sign(JINY);
    sign(ME);
    let sent = 0;
    commitHook.fn = () => (++sent === 1 ? 'denied' : 'ok');
    answer();
    await secs(3);
    commitHook.fn = null;
    eq('invitation, its first request refused then: the same', [document.querySelector('.hub-invite-msg')?.textContent, store.has(`invites/${INVITED}~${ME.email}`)], [CHANGED, true]);
    hub.hide();
  }

  // Sharing turned on: the project stays unshared, nothing is left on the server.
  for (const late of [true, false]) {
    await begin();
    open.meta.title = 'Tajný film';
    net.how = 'silent';
    const p = ctrl.startSharing();
    await secs(3);
    sign(JINY);
    const at = quiet();
    if (late) answer();
    await go(p);
    await secs(late ? 3 : 45);
    eq(`sharing on, then another account, ${late ? 'answered' : 'never answered'}: nothing said, not shared`, [at, quiet(), open.share ?? null, ctrl.active], [QUIET, QUIET, null, false]);
    answer();
    sign(ME);
    await go(hub.show());
    await until(() => !mine().length);
    hub.hide();
    await go(ctrl.startSharing());
    eq('… back again: the next try makes one copy', [mine().length, mine()[0]?.[0] === `projects/${open.share?.pid}`], [1, true]);
    await go(ctrl.stopSharing());
  }

  // Sharing ended: while the project is being left (nothing sent yet), and while its copy is being deleted.
  // (`seen`: the other account may open the project too, so the server refuses it only the writes.)
  for (const [when, at, seen] of [['while leaving', 1, true], ['while deleting', 3, false], ['while deleting, refused', 3, true], ['before its deletion is confirmed', 4, false]] as const) {
    await begin(true);
    const pid = open.share!.pid;
    if (seen) store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), link: 'view' });
    const gone = at === 4; // the last request was sent under the first account: it goes through
    if (!gone) net.how = 'silent';
    let n = 0;
    commitHook.fn = (_n, paths) => (gone && paths.includes(`projects/${pid}`) && ++n === 2 ? 'hang' : at === 3 && seen && auth.uid !== ME.uid ? 'denied' : 'ok');
    const p = ctrl.stopSharing();
    await secs(at);
    sign(JINY);
    const now = quiet();
    answer();
    if (gone) held.release();
    await go(p);
    await secs(3);
    commitHook.fn = null;
    eq(`sharing off, another account ${when}: nothing said, the project keeps its share`, [now, quiet(), open.share?.pid === pid, store.has(`projects/${pid}`)], [QUIET, QUIET, true, !gone]);
    sign(ME);
    await secs(3);
    eq(`sharing off, another account ${when}: back again – as it is on the server`, [open.share?.pid ?? null, ctrl.active, alerts.splice(0)], gone ? [null, false, ['Sdílení projektu skončilo a projekt tu není otevřený ze souboru. Zůstává otevřený – uložte si ho přes Soubor → Uložit jako.']] : [pid, true, []]);
    if (!gone) await go(ctrl.stopSharing());
  }

  // The dialog: the link, a person added, removed, another role.
  const NOVA = 'nova@example.com';
  const dialog: [string, () => void, () => unknown, unknown, unknown, RegExp][] = [
    ['link changed', () => dlg.querySelector<HTMLInputElement>('input[value="view"]')!.click(), () => mine()[0]?.[1].link, 'off', 'view', /^projects/],
    ['person added', () => {
      dlg.querySelector<HTMLInputElement>('.people-input')!.value = 'dalsi@example.com';
      button('Přidat', dlg).click();
    }, () => (store.get(`teams/${open.share!.pid}`)!.people as string[]).length, 1, 2, /^invites/],
    ['role changed', () => {
      const s = dlg.querySelector<HTMLSelectElement>('.people-row .people-role')!;
      s.value = 'viewer';
      s.dispatchEvent(new Event('change'));
    }, () => (store.get(`teams/${open.share!.pid}`)!.roles as Record<string, string>)[NOVA], 'editor', 'viewer', /^teams/],
    ['person removed', () => dlg.querySelector<HTMLButtonElement>(`button[aria-label$="${NOVA}"].btn:last-of-type`)!.click(), () => ((store.get(`teams/${open.share!.pid}`)?.people as string[]) ?? []).length, 1, 0, /^teams/],
  ];
  for (const [name, act, state, before, written, last] of dialog) {
    for (const how of ['answered', 'answered after it was sent', 'never answered'] as const) {
      const late = how !== 'never answered';
      const sent = how === 'answered after it was sent'; // only the confirmation waits: written
      await begin(true);
      dlg.querySelector<HTMLInputElement>('.people-input')!.value = NOVA;
      button('Přidat', dlg).click();
      await until(() => dlg.querySelector('.people-email'));
      if (sent) afterTxGet.fn = (p) => void (last.test(p) && (net.how = 'silent'));
      else net.how = 'silent';
      act();
      await secs(3);
      afterTxGet.fn = null;
      sign(JINY);
      const at = [dlg.open, ...quiet()];
      if (late) answer();
      await secs(late ? 3 : 25);
      eq(`${name}, then another account, ${how}: the dialog closed, nothing said`, [at, dlg.open, ...quiet()], [[false, [], false, ''], false, [], false, '']);
      answer();
      sign(ME);
      await secs(3);
      eq(`${name}, then another account, ${how}: back again – as it is on the server`, [state(), alerts.splice(0)], [sent ? written : before, []]);
      await go(ctrl.stopSharing());
    }
  }

  {
    // Back before the server refused or gave up: the reason may be the other account's.
    await begin(true);
    net.how = 'silent';
    dialog[0][1]();
    await secs(3);
    sign(JINY);
    sign(ME);
    await secs(25);
    eq('link changed, another account in between, not confirmed: not said to have failed', alerts.splice(0), [CHANGED]);
    answer();
    await secs(3);
    await go(ctrl.stopSharing());
  }

  // A link opened for the first time (its title and owner are asked about), a project left for it, its content downloaded.
  for (const [name, ready, at] of [
    ['link opened', async () => void store.set(`projects/${LINKED}`, { ...store.get(`projects/${LINKED}`), visitors: [] }), 3],
    ['another project opened, the first one being left', async () => void (await go(ctrl.openCloud(BY_MAIL))), 1],
    ['project downloaded', async () => {
      const slow = (_k: unknown, row: { key: string }) => {
        if (row.key.startsWith('share:')) net.how = 'silent'; // joined, its content only now
      };
      db.docs.hook('creating', slow as never);
      await secs(0);
      setTimeout(() => db.docs.hook('creating').unsubscribe(slow as never), 2000);
    }, 3],
  ] as [string, () => Promise<void>, number][]) {
    await begin();
    await ready();
    const shown = open;
    asks.length = 0;
    if (name !== 'project downloaded') net.how = 'silent';
    const p = ctrl.openCloud(LINKED);
    await secs(at);
    sign(JINY);
    const now = [alerts.splice(0), asks.length, says()];
    answer();
    const opened = await go(p);
    await secs(3);
    eq(`${name}, then another account: not opened, not asked, nothing said`, [now, opened, open === shown, ctrl.active, asks.length, alerts.splice(0), says()], [[[], 0, ''], false, true, false, 0, [], '']);
    sign(ME);
    eq(`${name}, then another account: back again – it opens`, [await go(ctrl.openCloud(LINKED)), open.blocks.some((b) => b.text === 'INT. KAVÁRNA - DEN')], [true, true]);
    await go(ctrl.leave());
  }
  {
    // Asked while the first account is there, answered after the change (a native question can't be closed): it doesn't count.
    await begin(true);
    const pid = open.share!.pid;
    await agreedLate(() => go(ctrl.stopSharing()));
    eq('sharing off, agreed to after the account changed: nothing ended', [store.has(`projects/${pid}`), open.share?.pid === pid, alerts.splice(0)], [true, true, []]);
    sign(ME);
    await secs(3);
    // The rest of the copy not deleted: „Zopakovat úklid?“ agreed to under another account.
    let n = 0;
    commitHook.fn = (_n, paths) => {
      if (!paths.includes(`projects/${pid}`) || ++n < 2) return 'ok';
      store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), link: 'view' }); // the other account could read it
      return 'denied';
    };
    const questions = await agreedLate(() => go(ctrl.stopSharing()), 2);
    commitHook.fn = null;
    eq('sharing off, the tidying agreed to after the account changed: nothing more sent', [questions, n, open.share?.pid === pid, store.has(`projects/${pid}`), alerts.splice(0)], [2, 2, true, true, []]);
    sign(ME);
    await secs(3);
    await go(ctrl.stopSharing());
  }
  {
    // Turned on / off, another account in between, the first one back before the server answers (or never answers).
    for (const late of [true, false]) {
      await begin();
      net.how = 'silent';
      const p = ctrl.startSharing();
      await secs(3);
      sign(JINY);
      sign(ME);
      if (late) answer();
      await go(p);
      await secs(3);
      eq(`sharing on, another account in between, ${late ? 'answered' : 'never answered'}: said, not shared`, [alerts.splice(0), open.share ?? null, ctrl.active], [['Sdílení se nezapnulo – účet se mezitím změnil. Zapněte ho znovu.'], null, false]);
      answer();
      await secs(45);

      await begin(true);
      const pid = open.share!.pid;
      net.how = 'silent';
      const q = ctrl.stopSharing();
      await secs(3);
      sign(JINY);
      sign(ME);
      if (late) answer();
      await go(q);
      answer();
      await secs(5);
      eq(`sharing off, another account in between, ${late ? 'answered' : 'never answered'}: as it is on the server`, [store.has(`projects/${pid}`), open.share?.pid ?? null, ctrl.active, alerts.splice(0)], late ? [false, null, false, ['Sdílení projektu skončilo a projekt tu není otevřený ze souboru. Zůstává otevřený – uložte si ho přes Soubor → Uložit jako.']] : [true, pid, true, []]);
      if (!late) await go(ctrl.stopSharing());
    }
    // The other account is among the people (an editor may delete the content): the rest is never deleted under it.
    await begin(true);
    const pid = open.share!.pid;
    store.set(`teams/${pid}`, { people: [JINY.email], roles: { [JINY.email]: 'editor' }, joined: [JINY.email], declined: [] });
    commitHook.fn = (_n, paths) => (paths.includes(`projects/${pid}`) ? 'hang' : 'ok');
    const p = ctrl.stopSharing();
    await secs(4);
    sign(JINY);
    held.release();
    await go(p);
    await secs(3);
    commitHook.fn = null;
    eq('sharing off, then one of its people signed in: its content and people stay', [store.get(`projects/${pid}`)?.link, store.has(`teams/${pid}`), [...store.keys()].some((k) => k.startsWith(`projects/${pid}/state/`)), alerts.splice(0)], ['off', true, true, []]);
    sign(ME);
    await secs(3);
    await go(ctrl.stopSharing());
    // An abandoned copy being removed: a refusal to the other account doesn't mean it is gone.
    await begin();
    const LEFT = 'pLeftOver6160';
    store.set(`projects/${LEFT}`, { owner: ME.uid, link: 'off', visitors: [], title: 'Tajný film', stateVersion: '', updatedAt: 5 });
    abandon(ME.uid, LEFT);
    await secs(700); // later than a late write could come
    net.how = 'silent';
    const sweep = sweepAbandoned(ME.uid).then(() => 'done', (e: Error) => e.message);
    await secs(1);
    sign(JINY);
    answer();
    eq('an abandoned copy, another account while it is removed: remembered further', [await go(sweep), abandoned(ME.uid).has(LEFT)], [CHANGED, true]);
    eq('… nor started under it', [await go(sweepAbandoned(ME.uid).then(() => 'done', (e: Error) => e.message)), abandoned(ME.uid).has(LEFT)], [CHANGED, true]);
    sign(ME);
    await go(sweepAbandoned(ME.uid));
    eq('… removed once its account is back', [abandoned(ME.uid).has(LEFT), store.has(`projects/${LEFT}`)], [false, false]);
  }
  {
    // The server already takes the requests as another account's, the app is told a moment later: nothing said.
    for (const what of ['off', 'on'] as const) {
      await begin(what === 'off');
      net.how = 'silent';
      const p = what === 'off' ? ctrl.stopSharing() : ctrl.startSharing();
      await secs(3);
      auth.uid = JINY.uid;
      auth.email = JINY.email;
      answer();
      await go(p);
      await secs(1);
      eq(`sharing ${what}, the change of the account found out by a request: nothing said`, [alerts.splice(0), says(), !!open.share], [[], '', what === 'off']);
      sign(JINY);
      sign(ME);
      await secs(3);
      if (what === 'on') continue;
      eq('… back again: connected', [!!open.share, ctrl.active], [true, true]);
      // Firebase knows of the other account already when the first request is to be sent (the app doesn't yet).
      const pid = open.share!.pid;
      net.how = 'silent';
      const q = ctrl.stopSharing();
      await secs(1);
      auth.uid = JINY.uid;
      auth.email = JINY.email;
      answer();
      await go(q);
      eq('sharing off, another account before the first request: a refusal is not taken for deleted', [open.share?.pid === pid, store.has(`projects/${pid}`), alerts.splice(0)], [true, true, []]);
      sign(JINY);
      sign(ME);
      await secs(3);
      await go(ctrl.stopSharing());
    }
    // Told of the account twice (the sign-in and Firebase): its project connects once.
    await begin(true);
    sign(null);
    await secs(3);
    const real = ctrl.openCloud.bind(ctrl);
    let times = 0;
    ctrl.openCloud = (...a) => (times++, real(...a));
    const h = ctrl as unknown as { watching: boolean; accountHost(): { signedIn(u: unknown): Promise<void> } };
    h.watching = true;
    auth.uid = ME.uid;
    auth.email = ME.email;
    const signing = h.accountHost().signedIn(ME);
    sign(ME);
    await go(signing);
    sign(ME);
    await secs(3);
    ctrl.openCloud = real;
    eq('signed in again: the own shared project connects by itself, once', [times, ctrl.active], [1, true]);
    // Back while its live copy is still being deleted: not connected to it meanwhile.
    net.how = 'silent';
    const p = ctrl.stopSharing();
    await secs(3);
    sign(JINY);
    ctrl.openCloud = (...a) => (times++, real(...a));
    sign(ME);
    await secs(3);
    const meanwhile = times;
    answer();
    await go(p);
    await secs(3);
    ctrl.openCloud = real;
    eq('sharing off, back while it is being deleted: connected only after it ended', [meanwhile, open.share ?? null, ctrl.active], [1, null, false]);
  }
  {
    // Questions agreed to only after another account signed in.
    await begin();
    store.set(`teams/${BY_MAIL}`, { people: [ME.email, JINY.email], roles: { [ME.email]: 'editor', [JINY.email]: 'editor' }, joined: [ME.email, JINY.email], declined: [] });
    await go(hub.show());
    const menu = (item: RegExp) => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Další akce – Podle e-mailu"]')!.click();
      return [...document.querySelectorAll<HTMLElement>('.ctx-item')].find((b) => item.test(b.textContent ?? ''))!;
    };
    await agreedLate(async () => menu(/Opustit projekt/).click());
    eq('project left, agreed to after the account changed: neither of them leaves', joined(BY_MAIL), [ME.email, JINY.email]);
    sign(ME);
    await secs(3);
    const item = menu(/Otevřít/);
    opened.length = 0;
    sign(JINY);
    item.click();
    await secs(1);
    eq('a menu opened by the previous account opens nothing', opened, []);
    hub.hide();
    await begin();
    store.set(`projects/${LINKED}`, { ...store.get(`projects/${LINKED}`), visitors: [] });
    let got: unknown;
    await agreedLate(async () => void (got = await go(ctrl.openCloud(LINKED))));
    eq('link opened, agreed to after the account changed: nobody joins', [got, store.get(`projects/${LINKED}`)?.visitors, says(), alerts.splice(0)], [false, [], '', []]);
  }
  {
    // A link that doesn't open: said as it is in this device.
    const FAILED = 'Sdílený projekt se nepodařilo otevřít.\n';
    await begin();
    const off = (visitors: string[]) => store.set(`projects/${LINKED}`, { ...store.get(`projects/${LINKED}`), link: 'off', visitors });
    off([]);
    await go(ctrl.openCloud(LINKED));
    eq('link switched off, never opened here: neither a removal nor a local copy', alerts.splice(0), [FAILED + NO_ACCESS_NEVER]);
    off([ME.uid]);
    await go(ctrl.openCloud(LINKED));
    eq('link switched off, opened in another device: no local copy promised', alerts.splice(0), [FAILED + NO_ACCESS_LINK.replace(/ Vaše místní kopie.*/, '')]);
    theirs(LINKED, 'Přes odkaz');
    await go(ctrl.openCloud(LINKED));
    await go(ctrl.leave());
    off([ME.uid]);
    await go(ctrl.openCloud(LINKED));
    eq('link switched off, a copy in this device: said that it stays', alerts.splice(0), [FAILED + NO_ACCESS_LINK]);
    // The same with the copy an earlier version kept (its keys without the account).
    for (const k of ['y', 'share']) {
      const row = (await go(db.docs.toArray())).find((r) => r.key.startsWith(`${k}:`) && r.key.endsWith(LINKED))!;
      await go(db.docs.delete(row.key));
      await go(db.docs.put({ ...row, key: `${k}:${LINKED}` }));
    }
    claimLegacy(ME.uid);
    off([]);
    await go(ctrl.openCloud(LINKED));
    eq('… also a copy kept by an earlier version', alerts.splice(0), [FAILED + NO_ACCESS_PEOPLE]);
    await go(db.docs.delete(`y:${LINKED}`));
    await go(ctrl.openCloud(LINKED));
    eq('… opened here before, its copy gone: the removal, no copy promised', alerts.splice(0), [FAILED + NO_ACCESS_PEOPLE.replace(/ Vaše místní kopie.*/, '')]);
    await go(ctrl.leave());
  }
  {
    // Leaving a project that is open: another account before its session ended – nothing is sent.
    await begin();
    await go(ctrl.openCloud(BY_MAIL));
    net.how = 'silent';
    const p = ctrl.leaveShared(BY_MAIL).then(() => '', (e: Error) => e.message);
    await secs(1);
    sign(JINY);
    answer();
    eq('open project left, another account while it closes: nothing sent', [/Účet se mezitím změnil/.test(await go(p)), joined(BY_MAIL)], [true, [ME.email]]);
    // The same when Firebase knows of the other account before the app does.
    await begin();
    store.set(`projects/${BY_MAIL}`, { ...store.get(`projects/${BY_MAIL}`), visitors: [ME.uid] });
    await go(ctrl.openCloud(BY_MAIL));
    net.how = 'silent';
    const early = ctrl.leaveShared(BY_MAIL).then(() => '', (e: Error) => e.message);
    await secs(1);
    auth.uid = JINY.uid;
    auth.email = JINY.email;
    answer();
    eq('open project left, another account before the first request: nothing sent', [(await go(early)).startsWith(CHANGED), store.get(`projects/${BY_MAIL}`)?.visitors, joined(BY_MAIL)], [true, [ME.uid], [ME.email]]);
    sign(JINY);
    // Asked on the Projects page only while the account is the one that chose it.
    await begin();
    await go(hub.show());
    document.querySelector<HTMLButtonElement>('button[aria-label="Další akce – Podle e-mailu"]')!.click();
    [...document.querySelectorAll<HTMLElement>('.ctx-item')].find((b) => /Opustit projekt/.test(b.textContent ?? ''))!.click();
    sign(JINY);
    await secs(3);
    eq('project left, another account before the question: never asked', [asks.length, joined(BY_MAIL)], [0, [ME.email]]);
    hub.hide();
    // Another project opened from a shared one: which one to come back to is nothing to the other account.
    await begin();
    await go(ctrl.openCloud(LINKED));
    net.how = 'silent';
    const s = ctrl.leaveForSwitch();
    await secs(1);
    sign(JINY);
    answer();
    await go(s);
    eq('switched from a shared project, another account meanwhile: not offered to it', ctrl.pendingShared, null);
    // Not to be opened after all (the project shown is not shared any more): nothing left said.
    await begin();
    const not = await go(ctrl.openCloud(LINKED, true));
    await secs(5);
    eq('opening given up before it starts: nothing left said', [not, says()], [false, '']);
  }
  // An opening replaced by a newer one while the project open before is being left: its line doesn't stay (#597).
  await begin();
  store.set(`teams/${INVITED}`, { ...store.get(`teams/${INVITED}`), joined: [ME.email] });
  await go(ctrl.openCloud(BY_MAIL));
  net.how = 'silent';
  const older = ctrl.openCloud(LINKED);
  await secs(1);
  const newer = ctrl.openCloud(INVITED);
  const early: number[] = [];
  const lines: number[] = [];
  const t0 = clock.now();
  // Looked at after every timer: not even for a moment.
  await go(new Promise<void>((r) => void setTimeout(r, 5000)), () => (clock.now() - t0 < 2000 ? early : lines).push(document.querySelectorAll('.cloud-wait > *').length));
  answer();
  const got = [await go(older), await go(newer)];
  await secs(5);
  eq('an opening replaced by a newer one: only the newer one says what it waits for, after its own 2 s', [early.length > 0, Math.max(...early), Math.max(...lines), lines.at(-1)], [true, 0, 1, 1]);
  eq('… and only the newer one opens, nothing left said', [got, (ctrl as unknown as { info: { pid: string } | null }).info?.pid, says()], [[false, true], INVITED, '']);
  await go(ctrl.leave());
}
{
  // „Načítám…“ while a question open in a card holds the lists: gone once they are read.
  reset();
  remember();
  net.how = 'silent';
  void hub.show();
  await secs(6);
  document.querySelector<HTMLButtonElement>('.hub-invite button[aria-label^="Odmítnout"]')!.click();
  await secs(0);
  again()!.focus();
  again()!.click();
  await secs(0);
  const loading = /Načítám/.test(note());
  await secs(1);
  answer();
  await secs(1);
  eq('page: read again with a question open – „Načítám…“ gone, the question and the focus stay', [loading, note(), document.activeElement?.closest('.hub-backup-confirm') ? document.activeElement.textContent : null], [true, '', 'Zpět']);
  hub.hide();
}

// Parts of the app loaded at their first use, offline (4)
{
  const { errText } = await import('../src/local/access');
  const { firestoreErrText } = await import('../src/cloud/firestoreerrors');
  const { authErrorText } = await import('../src/cloud/autherrors');
  for (const m of ['Failed to fetch dynamically imported module: https://x.example/assets/palette-1.js', 'error loading dynamically imported module: https://x.example/a.js', 'Importing a module script failed.', 'Unable to preload CSS for /assets/a.css']) {
    const e = new TypeError(m);
    const all = [errText(e), firestoreErrText(e), authErrorText(e)];
    eq(`part not downloaded: in Czech, no address (${m.slice(0, 20)}…)`, all.map((t) => /^Tuhle část aplikace se nepodařilo stáhnout\. Připojte se/.test(t ?? '') && !/example|assets/.test(t ?? '')), [true, true, true]);
  }
  eq('another error stays as it is', errText(new Error('Něco jiného')), 'Něco jiného');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
