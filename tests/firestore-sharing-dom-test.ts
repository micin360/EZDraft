// #588: the sharing dialog of the real CloudController over the in-memory Firestore, in a browser DOM: the
// link and the people as the server has them, whoever changes them (another Správce, another device of the same
// account), with the dialog open or closed; offline; the last access; no English error in the status bar.
import { holdLongTimers, settle } from './dom-setup';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { auth, bytes, cache, denyRead, docListened, docListening, firebase, reads, rules, store, tellDocs, txBetween, txFail, txGate } from './fakes/firebase';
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
// fake-indexeddb gives it to the window only; Dexie takes the global one when it is loaded (so the app only now).
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
const { SyncEngine } = await import('../src/cloud/engine');
const { connectivity } = await import('../src/local/connectivity');
const { putDoc, shareKey } = await import('../src/local/db');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');
const { deleteCloudProject, setLinkAccess } = await import('../src/cloud/firestore');
const { db, F } = await firebase();

const OWNER = { uid: 'uA', name: 'Alena', email: 'a@example.com', photo: null, verified: true };
const ADMIN = { uid: 'uB', name: 'Bohdan', email: 'b@example.com', photo: null, verified: true };
const pid = 'pShare588';
// The rules are asked as the owner: what each side may do is tested by the rules' own tests.
auth.uid = OWNER.uid;
auth.email = OWNER.email;
rules.getMissing = true;

const base = newProject();
base.meta.title = 'Film';
base.blocks = [{ id: 'b1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }];
base.share = { pid, owner: OWNER.uid };
const seed = new SyncEngine();
seed.seed(base);
const team = () => F.doc(db, 'teams', pid);
const reset = (link: string) => {
  store.set(`projects/${pid}`, { owner: OWNER.uid, ownerName: 'Alena', ownerEmail: OWNER.email, link, visitors: [], title: 'Film', stateVersion: 'v0' });
  store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(Y.encodeStateAsUpdate(seed.doc)) });
  store.set(`teams/${pid}`, { people: ['b@example.com'], roles: { 'b@example.com': 'admin' }, joined: ['b@example.com'], declined: [] });
};
reset('off');
// The window starts without a network (Node has no navigator.onLine).
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
window.dispatchEvent(new Event('online'));
connectivity.report(true);

interface Side {
  name: string;
  ctrl: InstanceType<typeof CloudController>;
  dlg: HTMLDialogElement;
  status: HTMLElement;
  /** Every text the status bar showed. */
  said: string[];
}
async function side(name: string, user: typeof OWNER): Promise<Side> {
  for (const id of ['account', 'presence', 'cloud-status']) {
    document.getElementById(id)?.removeAttribute('id');
    const e = document.createElement('div');
    e.id = id;
    document.body.append(e);
  }
  let open: Project = JSON.parse(JSON.stringify(base)) as Project;
  const own = user === OWNER;
  if (!own) delete open.share;
  const paperWrap = document.createElement('div');
  const host = {
    editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
    paperWrap,
    project: () => open,
    loadShared: (p: Project) => void (open = p),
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
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog.cloud-dialog');
  const status = document.getElementById('cloud-status')!;
  const said: string[] = [];
  const priv = ctrl as unknown as { user: unknown; renderStatus(): void };
  const render = priv.renderStatus.bind(ctrl);
  priv.renderStatus = () => {
    render();
    said.push(`${status.textContent}|${status.title}`);
  };
  priv.user = user;
  eq(`${name}: the project opened`, [await ctrl.openCloud(pid, own), alerts.splice(0)], [true, []]);
  return { name, ctrl, dlg: dialogs[dialogs.length - 1], status, said };
}
const sides = [await side('vlastník', OWNER), await side('správce', ADMIN), await side('druhé zařízení vlastníka', OWNER), await side('druhé zařízení správce', ADMIN)];
const [owner, admin] = sides;

const radios = (s: Side) => [...s.dlg.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
/** The link as the dialog shows it; '?' = not known (nothing checked, nothing to choose). */
const shows = (s: Side) => (radios(s).every((r) => r.disabled && !r.checked) ? '?' : radios(s).filter((r) => r.checked && !r.disabled).map((r) => r.value).join());
const pick = (s: Side, v: string) => radios(s).find((r) => r.value === v)!.click();
const close = (s: Side) => s.dlg.close();
const link = () => store.get(`projects/${pid}`)?.link;
const emails = (s: Side) => [...s.dlg.querySelectorAll('.people-email')].map((e) => e.textContent);
const say = (s: Side) => s.dlg.textContent ?? '';
await settle(5);
const idle = docListening();

// Who changes it × who has the dialog × how the link was × changed to × the dialog open meanwhile or opened after.
const LINKS = ['off', 'view', 'edit'];
for (const by of sides) {
  for (const who of sides) {
    if (by === who) continue;
    for (const was of LINKS) {
      const bad: string[] = [];
      let n = 0;
      for (const to of LINKS.filter((x) => x !== was)) {
        for (const opened of [true, false]) {
          n++;
          const at = `${was} → ${to}, dialog ${opened ? 'otevřený' : 'zavřený'}`;
          await setLinkAccess(pid, was as 'off');
          if (opened) {
            who.ctrl.openShare();
            await settle();
            if (shows(who) !== was) bad.push(`${at}: na začátku ${shows(who)}`);
          }
          by.ctrl.openShare();
          await settle();
          pick(by, to);
          await settle();
          close(by);
          if (link() !== to) bad.push(`${at}: na serveru ${String(link())}`);
          if (!opened) {
            who.ctrl.openShare();
            await settle();
          }
          if (shows(who) !== to) bad.push(`${at}: ukazuje ${shows(who)}`);
          // … and switching it off there really switches it off, whatever it was.
          // (Also when the dialog says „Nikdo“ and the server has something else it wasn't told of yet.)
          if (to === 'off') store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), link: 'edit' });
          pick(who, 'off');
          await settle();
          if (link() !== 'off') bad.push(`${at}: nejde vypnout`);
          close(who);
        }
      }
      eq(`odkaz mění ${by.name}, dialog má ${who.name}, výchozí ${was}: všechny kombinace`, [n, bad], [4, []]);
    }
  }
}
await settle(5);
eq('dialogs closed: nothing is followed any more', docListening(), idle);

// The people change in the open dialog; what is being typed, the role and the focus stay.
{
  const from = docListened.length;
  owner.ctrl.openShare();
  eq('not read yet: the link not claimed, the people neither', [shows(owner), say(owner).includes('Zjišťuji, jak je odkaz'), say(owner).includes('Zatím s nikým')], ['?', true, false]);
  await settle();
  eq('the open dialog: two documents followed (2 reads)', docListened.slice(from).sort(), [`projects/${pid}`, `teams/${pid}`]);
  const input = owner.dlg.querySelector<HTMLInputElement>('.people-input')!;
  const role = owner.dlg.querySelector<HTMLSelectElement>('.people-add select')!;
  input.value = 'rozepsany@';
  role.value = 'viewer';
  input.focus();
  admin.ctrl.openShare();
  await settle();
  admin.dlg.querySelector<HTMLInputElement>('.people-input')!.value = 'c@example.com';
  admin.dlg.querySelector<HTMLButtonElement>('.people-add button')!.click();
  await settle();
  input.focus();
  pick(admin, 'edit');
  await settle();
  eq('added by the Správce: seen in the owner’s open dialog', [emails(owner), shows(owner)], [['b@example.com', 'c@example.com'], 'edit']);
  eq('… the e-mail being typed and the chosen role stay', [input.isConnected, input.value, role.value], [true, 'rozepsany@', 'viewer']);
  [...admin.dlg.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Odvolat pozvánku c@example.com')!.click();
  await settle();
  eq('removed by the Správce: gone from the owner’s open dialog', emails(owner), ['b@example.com']);
  close(admin);
  close(owner);
}
{
  owner.ctrl.openShare();
  await settle();
  const input = owner.dlg.querySelector<HTMLInputElement>('.people-input')!;
  input.focus();
  await setLinkAccess(pid, 'view');
  await F.updateDoc(team(), { people: ['b@example.com', 'd@example.com'], roles: { 'b@example.com': 'admin', 'd@example.com': 'viewer' } });
  await settle();
  eq('a change from elsewhere: the focus stays in the e-mail field', [document.activeElement === input, shows(owner), emails(owner).length], [true, 'view', 2]);
  close(owner);
}

// Offline: never „Nikdo“; back online by itself. The link can't be „changed“ unseen.
{
  cache.on = true;
  connectivity.report(false);
  owner.ctrl.openShare();
  await settle();
  eq('opened offline: not known, said', [shows(owner), say(owner).includes('Teď nejde zjistit, jak je odkaz nastavený'), say(owner).includes('Zatím s nikým')], ['?', true, false]);
  cache.on = false;
  connectivity.report(true);
  await settle();
  eq('back online: the server’s state', [shows(owner), emails(owner).length], ['view', 2]);
  cache.on = true;
  tellDocs();
  eq('the connection lost while open: not known again', shows(owner), '?');
  cache.on = false;
  tellDocs();
  eq('… and back', shows(owner), 'view');
  txFail.code = 'unavailable';
  pick(owner, 'off');
  await settle();
  txFail.code = null;
  eq('switching off fails: the server’s state shown, said in Czech', [shows(owner), link(), say(owner).includes('Nastavení odkazu se nepodařilo uložit'), /Failed to/.test(say(owner))], ['view', 'view', true, false]);
  connectivity.report(false);
  eq('the device offline while the dialog is open: not known', shows(owner), '?');
  connectivity.report(true);
  await settle();
  eq('… and back online', shows(owner), 'view');
  denyRead.add(`teams/${pid}`);
  tellDocs();
  denyRead.delete(`teams/${pid}`);
  eq('the people refused: said', say(owner).includes('Seznam lidí už nemůžete zobrazit'), true);
  close(owner);
}

// A slow network: the server doesn't answer; a write given up, replaced or failed after closing.
{
  const timers = holdLongTimers(9_000);
  cache.on = true;
  owner.ctrl.openShare();
  await settle();
  eq('no answer yet: still loading', say(owner).includes('Zjišťuji, jak je odkaz'), true);
  timers.runHeld();
  eq('no answer for long: said', [shows(owner), say(owner).includes('Teď nejde zjistit, jak je odkaz nastavený')], ['?', true]);
  cache.on = false;
  tellDocs();
  eq('answered after all: shown', shows(owner), 'view');
  const gate = () => {
    let open!: () => void;
    txGate.p = new Promise((r) => (open = r));
    return () => {
      txGate.p = null;
      open();
    };
  };
  let release = gate();
  pick(owner, 'edit');
  await settle();
  timers.runHeld();
  await settle();
  eq('a write not confirmed in time: said', [shows(owner), say(owner).includes('Nastavení odkazu se nepodařilo uložit')], ['view', true]);
  txGate.p = null;
  pick(owner, 'off');
  await settle();
  release();
  await settle();
  eq('… its late attempt never switches the link on again', [link(), shows(owner)], ['off', 'off']);
  release = gate();
  pick(owner, 'edit');
  await settle();
  txGate.p = null;
  close(owner);
  owner.ctrl.openShare();
  await settle();
  pick(owner, 'off');
  await settle();
  release();
  await settle();
  eq('replaced by a choice in the dialog opened again: never written, nothing said', [link(), shows(owner), alerts.splice(0)], ['off', 'off', []]);
  // Two choices wait in the dialog closed meanwhile: the second is older than „Nikdo“ of the new one too.
  release = gate();
  pick(owner, 'edit');
  await settle();
  pick(owner, 'view');
  close(owner);
  owner.ctrl.openShare();
  await settle();
  pick(owner, 'off');
  await settle();
  release();
  await settle();
  eq('a waiting choice of the closed dialog: never written after a newer one', [link(), shows(owner), alerts.splice(0)], ['off', 'off', []]);
  // Somebody else's „Nikdo“ between this one's read and commit: the SDK tries again – it stays off, said.
  await setLinkAccess(pid, 'view');
  await settle();
  txBetween.fn = () => void F.updateDoc(F.doc(db, 'projects', pid), { link: 'off' });
  pick(owner, 'edit');
  await settle(250);
  eq('switched off elsewhere meanwhile: not switched on again, said', [link(), shows(owner), say(owner).includes('Mezitím ho změnil někdo jiný')], ['off', 'off', true]);
  // … nor by a choice made before it was shown here (it came while the previous one was being written).
  await setLinkAccess(pid, 'view');
  await settle();
  release = gate();
  pick(owner, 'edit');
  await settle();
  await F.updateDoc(F.doc(db, 'projects', pid), { link: 'off' });
  pick(owner, 'view');
  release();
  await settle(250);
  eq('switched off elsewhere, not shown yet: a waiting choice doesn’t switch it on', [link(), shows(owner), say(owner).includes('Mezitím ho změnil někdo jiný')], ['off', 'off', true]);
  // Two choices one after the other are no change of somebody else.
  release = gate();
  pick(owner, 'edit');
  await settle();
  pick(owner, 'view');
  release();
  await settle(250);
  eq('two quick choices: the last one is written, no refusal', [link(), shows(owner), say(owner).includes('Mezitím')], ['view', 'view', false]);
  txBetween.fn = () => void F.updateDoc(F.doc(db, 'projects', pid), { link: 'edit' });
  pick(owner, 'off');
  await settle(250);
  eq('„Nikdo“ is written whatever changed meanwhile', [link(), shows(owner)], ['off', 'off']);
  await setLinkAccess(pid, 'view');
  release = gate();
  pick(owner, 'off');
  await settle();
  close(owner);
  timers.runHeld();
  await settle();
  eq('failed after the dialog was closed: said in a message', [alerts.length, alerts.splice(0).join().includes('Nastavení odkazu se nepodařilo uložit')], [1, true]);
  release();
  await settle();
}

// The Správce's right to manage goes with the dialog open; the menu follows, also when removed.
{
  const items = () => admin.ctrl.shareMenuItems().map((i) => i.label).includes('Sdílení…');
  admin.ctrl.openShare();
  await settle();
  eq('Správce: manages', [items(), radios(admin).length], [true, 3]);
  await F.updateDoc(team(), { roles: { 'b@example.com': 'editor', 'd@example.com': 'viewer' } });
  await settle();
  eq('no longer a Správce: nothing to change in the dialog nor in the menu', [items(), radios(admin).length, !!admin.dlg.querySelector('.people-input')], [false, 0, false]);
  eq('… said, the focus on the heading', [say(admin).includes('Už nejste správce'), document.activeElement === admin.dlg.querySelector('h2')], [true, true]);
  await F.updateDoc(team(), { roles: { 'b@example.com': 'admin', 'd@example.com': 'viewer' } });
  await settle();
  eq('a Správce again: both back', [items(), radios(admin).length, shows(admin)], [true, 3, 'view']);
  close(admin);
}

// Open through the link, then invited and accepted in Projects: the role is the new one without opening it again.
// And opened offline as a Správce the device remembers, who isn't one any more.
{
  const who = sides[3];
  await who.ctrl.leave();
  auth.uid = ADMIN.uid;
  auth.email = ADMIN.email;
  store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), link: 'edit', visitors: [ADMIN.uid] });
  store.set(`teams/${pid}`, { people: ['b@example.com'], roles: { 'b@example.com': 'admin' }, joined: [], declined: [] });
  store.set(`invites/${pid}~b@example.com`, { pid, to: 'b@example.com', from: OWNER.email, title: 'Film' });
  const offered = () => who.ctrl.shareMenuItems().some((i) => i.label === 'Sdílení…');
  await who.ctrl.openCloud(pid);
  await settle(20); // connected (the local copy is shown first)
  eq('through the link: no „Sdílení…“', offered(), false);
  await who.ctrl.answerInvite(pid, 'joined');
  await settle(20);
  eq('the invitation accepted: „Sdílení…“ is there', offered(), true);
  await who.ctrl.leave();
  store.set(`teams/${pid}`, { people: [], roles: {}, joined: [], declined: [] });
  connectivity.report(false);
  await putDoc({ key: shareKey(ADMIN.uid, pid), info: { info: { id: pid, title: 'Film', owner: OWNER.uid, ownerName: 'Alena', link: 'edit', updatedAt: 0, people: [], member: 'admin' }, role: 'editor' } });
  const opened = await who.ctrl.openCloud(pid);
  eq('opened offline, remembered as a Správce', [opened, offered(), alerts.splice(0)], [true, true, []]);
  connectivity.report(true);
  await settle(20);
  eq('remembered as a Správce, the server says none: „Sdílení…“ goes', offered(), false);
  await who.ctrl.leave();
  auth.uid = OWNER.uid;
  auth.email = OWNER.email;
  store.set(`teams/${pid}`, { people: ['b@example.com'], roles: { 'b@example.com': 'admin' }, joined: ['b@example.com'], declined: [] });
  store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`), visitors: [] });
}

// Removed while connected: the refused listeners never show the SDK's English text (now with the rules of B).
{
  await setLinkAccess(pid, 'off');
  for (const s of sides) if (s !== admin) await s.ctrl.leave();
  await settle(5);
  admin.said.length = 0;
  auth.uid = ADMIN.uid;
  auth.email = ADMIN.email;
  admin.ctrl.openShare();
  await settle();
  await F.updateDoc(team(), { people: [], roles: {}, joined: [] });
  await settle();
  eq('removed: said in Czech at once', admin.status.textContent!.includes('K projektu teď nemáte přístup – zjišťuji proč'), true);
  await new Promise((r) => setTimeout(r, 5_300));
  eq('… then why', admin.status.textContent!.includes('vás odebral z lidí projektu'), true);
  eq('… never in English', admin.said.filter((x) => /Missing|insufficient|permission/i.test(x)), []);
  eq('… „Sdílení…“ is not offered any more', admin.ctrl.shareMenuItems().some((i) => i.label === 'Sdílení…'), false);
  await admin.ctrl.leave();
  await settle(5);
  eq('left: the sharing dialog closed, nothing followed', [admin.dlg.open, docListening()], [false, 0]);
}

// Ending the sharing asks the server who still waits – never the device's memory.
{
  auth.uid = OWNER.uid;
  auth.email = OWNER.email;
  store.set(`teams/${pid}`, { people: ['w@example.com'], roles: { 'w@example.com': 'viewer' }, joined: [], declined: [] });
  store.set(`invites/${pid}~w@example.com`, { pid, to: 'w@example.com', from: OWNER.email, title: 'Film' });
  const n = reads.get;
  await deleteCloudProject(pid);
  eq('sharing ended: nothing read from the device, the waiting invitation gone too', [reads.get - n, [...store.keys()].filter((k) => k.includes(pid))], [0, []]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
