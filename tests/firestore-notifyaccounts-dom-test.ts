// #594 (D-210): two accounts taking turns in the app – the real CloudController (its account change), ChatApp, the
// bell, the button and the mute, over the in-memory Firestore (tests/fakes/firebase.ts). A reads all, opens one,
// mutes; signs out; B signs in without the network: B's own counts and mute at once. A comes back to A's own.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import { auth, store as server, unavailable } from './fakes/firebase';
import type { NotifyState } from '../src/notify';

let fails = 0;
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// fake-indexeddb puts itself on `window` (the DOM's); Dexie looks for it on globalThis.
for (const k of ['indexedDB', 'IDBKeyRange']) (globalThis as unknown as Record<string, unknown>)[k] ??= (window as unknown as Record<string, unknown>)[k];
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true }); // Node's has none
const { CloudController } = await import('../src/cloud/controller');
const { ChatApp } = await import('../src/chatapp');
const { ACCOUNT_KEY, keyOf, OPENED_KEY, RETRY_MS, STATE_KEY } = await import('../src/cloud/notifysync');
const { newMessage, sendMessage } = await import('../src/chat');
const { setAuthor } = await import('../src/identity');
const { projectIds } = await import('../src/projectkey');
const { metaWithPid, newProject } = await import('../src/types');

const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

localStorage.clear();
document.body.innerHTML =
  '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span><div id="account"></div><div id="presence"></div><div id="cloud-status"></div><div id="paper"></div>';
setAuthor('Anna');
const p = newProject();
p.meta = metaWithPid(p.meta, 'filmid123');
const K = 'p:filmid123';
const notices: string[] = [];
const editor = new Proxy({ getBlocks: () => p.blocks, selectionInfo: () => null } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : () => undefined) });
const host = {
  editor,
  paperWrap: document.getElementById('paper'),
  project: () => p,
  loadShared() {},
  applyRemote() {},
  setReadOnly() {},
  stateChanged: () => app?.keyChanged(),
  setShare() {},
  openHub() {},
  keepUnsaved() {},
  saveConflictCopy: async () => true,
  locKey: () => 'local:C:/film',
  currentFile: () => null,
  fileChanged() {},
  saveCurrent: async () => true,
};
const cloud = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
let app: InstanceType<typeof ChatApp> | undefined;
let ids = () => projectIds(p, 'local:C:/film', cloud.guestPidShown);
app = new ChatApp({
  project: () => p,
  readOnly: () => null,
  user: () => cloud.user,
  guest: () => cloud.isGuest,
  peers: () => [],
  changed() {},
  recordSide() {},
  notice: (t) => void notices.push(t),
  prompt: async () => null,
  ids: () => ids(),
  openNote() {},
  openCard() {},
  openTasks() {},
  startSprint() {},
  numbers: () => ({ pages: 1, scenes: 1, words: 10 }),
});
type Store = InstanceType<typeof ChatApp>['store'];
const st = (app as unknown as { store: Store }).store;
/** Firebase tells the app who is signed in. */
const signIn = (uid: string | null) => {
  auth.uid = uid ?? '';
  (cloud as unknown as { setUser(u: unknown): void }).setUser(uid ? { uid, name: 'Anna', email: '', photo: null, verified: true, password: true, google: false } : null);
};
const count = (id: string) => (document.getElementById(id)!.hidden ? 0 : Number(document.getElementById(id)!.textContent));
const counts = () => [count('notify-count'), count('chat-count')];
const readBtn = document.querySelector<HTMLButtonElement>('.notify-read')!;
const sel = document.querySelector<HTMLSelectElement>('.notify-mute select')!;
const setMute = (v: string) => {
  sel.value = v;
  sel.dispatchEvent(new Event('change'));
};
const net = (on: boolean) => {
  for (const u of ['uA', 'uB']) on ? unavailable.delete(`notifyState/${u}`) : unavailable.add(`notifyState/${u}`);
};
const doc = (uid: string) => (server.get(`notifyState/${uid}`) as { p?: NotifyState } | undefined)?.p;
/** What waits goes out now (the 12 s for „Vrátit“ and the wait after a failure over). */
const upload = async () => {
  Object.assign(st, { holdUntil: 0, failedAt: -RETRY_MS });
  await st.tick();
  await st.flush();
};
const says = (id: string) => {
  sendMessage(p, newMessage({ n: 'Petr', u: 'uPetr' }, `Zpráva ${id}`, Date.now(), id)!);
  app!.refresh();
  return wait(330);
};

signIn('uA');
app.refresh();
await wait(330);
await says('m1');
await says('m2');
app.center.open(document.getElementById('btn-notify')!);
eq('A: two new messages', [counts(), sel.value], [[2, 2], 'all']);

// ---- opened one by one, the network there
await upload();
document.querySelectorAll<HTMLButtonElement>('.notify-item')[0].click();
app.chat.close();
app.center.open(document.getElementById('btn-notify')!);
await wait(330);
const afterOne = counts();
eq('A opened a message (the chat it opened showed both)', [afterOne, st.opened.size > 0], [[0, 0], true]);
await upload();
net(false);
signIn(null);
eq('signed out: unchanged', counts(), afterOne);
notices.length = 0;
signIn('uB');
eq('B at once, no network: both are new, nothing opened', [counts(), st.opened.size], [[2, 2], 0]);
await wait(330);
eq('… also after the redraw, and nothing pops up', [counts(), notices], [[2, 2], []]);
await upload();
eq('… and after a failed read', counts(), [2, 2]);
signIn('uA');
eq('A again: read as A left it', counts(), afterOne);
net(true);
await upload();

// ---- read all and muted, not uploaded yet
await wait(5);
await says('m3');
eq('A: a new message', counts(), [1, 1]);
readBtn.click();
setMute('none');
const ofA = st.get(K)!;
eq('A read all and muted', [counts(), sel.value, readBtn.textContent], [[0, 0], 'none', 'Vrátit']);
net(false);
signIn(null);
eq('signed out: „Vrátit“ still there, the state unchanged', [readBtn.textContent, st.get(K)], ['Vrátit', ofA]);
signIn('uB');
eq('B at once: all three new, not muted, no „Vrátit“ of A’s', [counts(), sel.value, readBtn.textContent], [[3, 3], 'all', 'Označit vše jako přečtené']);
await wait(330);
setMute('mine');
eq('B chooses the own mute', [st.get(K)?.m, counts()], ['mine', [0, 0]]);
net(true);
await upload();
await upload();
eq('B’s document: B’s only', [Object.keys(doc('uB') ?? {}), doc('uB')?.[K]?.m, (doc('uB')?.[K]?.r ?? 0) < ofA.r], [[K], 'mine', true]);
eq('A’s document meanwhile: without what was not uploaded', doc('uA')?.[K]?.m === 'none', false);
signIn('uA');
eq('A again: A’s reading and mute', [counts(), sel.value, st.get(K)], [[0, 0], 'none', ofA]);
await upload();
await upload();
eq('… uploaded now', doc('uA')?.[K], ofA);
eq('B’s document unchanged', doc('uB')?.[K]?.m, 'mine');

// ---- straight from A to B while „Vrátit“ is offered
setMute('all');
await wait(5);
await says('m4');
readBtn.click();
const undo = (app.center as unknown as { undoRead: () => void }).undoRead;
signIn('uB');
const ofB = st.get(K);
undo();
eq('„Vrátit“ of A’s reading never touches B’s', st.get(K), ofB);

// ---- the own messages: B's list, not A's, from the first moment; nothing pops up as new
signIn('uA');
await wait(330);
await wait(5);
sendMessage(p, newMessage({ n: 'Karel', u: 'uA' }, 'Od A @všichni', Date.now(), 'ofA')!);
app.refresh();
await wait(330);
const countA = counts()[0];
notices.length = 0;
signIn('uB');
const atOnce = counts();
await wait(330);
eq('a message A wrote is new for B at once, without a pop-up', [atOnce, counts(), notices], [[1, 1], [1, 1], []]);
eq('… and was never counted for A', countA, 0);

// ---- „Vrátit“ with the panel closed
signIn('uA');
await wait(5);
await says('m5');
app.center.open(document.getElementById('btn-notify')!);
readBtn.click();
app.center.close();
signIn('uB');
app.center.open(document.getElementById('btn-notify')!);
eq('„Vrátit“ of A’s is gone also when the panel was closed', readBtn.textContent, 'Označit vše jako přečtené');

// ---- another window of B's: the real `storage` events
const other = (key: string, v: string) => {
  localStorage.setItem(key, v);
  window.dispatchEvent(Object.assign(new Event('storage'), { key }));
};
other(keyOf(STATE_KEY, 'uA'), JSON.stringify({ [K]: { r: Date.now(), m: 'none', t: Date.now() } }));
eq('another window of A: nothing changes for B', [counts()[0] > 0, sel.value], [true, 'mine']);
other(keyOf(STATE_KEY, 'uB'), JSON.stringify({ [K]: { ...st.get(K)!, m: 'none', t: Date.now() + 5 } }));
eq('B muted in another window: here too', [counts(), sel.value], [[0, 0], 'none']);
other(keyOf(OPENED_KEY, 'uB'), JSON.stringify(['c:m5']));
await wait(150);
eq('… opened there', st.opened.has('c:m5'), true);
signIn(null);
other(ACCOUNT_KEY, 'uA');
eq('signed out here, A signed in in another window: A’s', st.opened.has('c:m5'), false);

// ---- the project got another key while the other account was signed in: the first one's marks come along on its return
ids = () => ({ pid: null, share: null, loc: 'drive:F1' });
signIn('uA');
app.keyChanged();
await wait(330);
setMute('mine');
const before = st.get('d:F1');
signIn('uB');
await wait(330);
ids = () => ({ pid: 'laterid1', share: null, loc: 'drive:F1' });
app.keyChanged();
await wait(330);
eq('B: the new key starts anew', st.get('p:laterid1')?.t, 0);
signIn('uA');
await wait(330);
eq('A again: the own mute under the new key', [before?.m, st.get('p:laterid1')], ['mine', before]);
signIn(null);
await settle();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
