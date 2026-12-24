// #606 (D-213): accounts taking turns on one device – each signs with its own name: a chat message, a ScriptNote,
// a reply, an assignment; there and back, without the network; with one account nothing changes. The settings show
// and change the name of the account signed in. The writing progress, the sprints and the statuses seen likewise.
import { settle } from './dom-setup';
import { readFileSync } from 'node:fs';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { FIRST_KEY, lastAccount, nameOfAccount, personKey, setAccountSource } = await import('../src/accountkeys');
const { authorTag, getAuthor, noteAccount, setAuthor } = await import('../src/identity');
const { ChatApp } = await import('../src/chatapp');
const { WorkApp } = await import('../src/workapp');
const { assignItems } = await import('../src/workmenus');
const { ScriptNotes } = await import('../src/scriptnotes');
const { renderThread } = await import('../src/thread');
const { openSettings, settingsAccountChanged } = await import('../src/settingsview');
const { getSetting, setSetting, storageChanged } = await import('../src/settings');
const { hubStatusNames, statusesOf } = await import('../src/hubstatus');
const { personSlot } = await import('../src/accountkeys');
const { SprintView, HISTORY_KEY, sprintKey } = await import('../src/sprintview');
const { DAILY_KEY, SNAP_KEY } = await import('../src/progress');
const { setCurrentAccount } = await import('../src/local/db');
const { addStatus, ensureWork, setWorkMark } = await import('../src/work');
const { newProject } = await import('../src/types');
type WorkPerson = import('../src/workdata').WorkPerson;
type Comment = import('../src/types').Comment;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

type User = { uid: string; name: string };
const A: User = { uid: 'uA', name: 'Anna z Googlu' };
const B: User = { uid: 'uB', name: 'Bob' };
/** An account without a name: the app shows its e-mail. */
const C: User = { uid: 'uC', name: 'c@example.com' };
let user: User | null = null;
let project = newProject();
let asked: string[] = [];
let answer: string | null = null;
let changes: () => void = () => undefined;
/** What happens while a name is asked for. */
let during: () => void = () => undefined;
/** The account stayed signed in, its sign-in is not restored yet. */
let restoring = false;
const prompt = async (title: string) => {
  asked.push(title);
  const a = answer;
  during();
  return a;
};
const start = () => setAccountSource(() => (user ? { uid: user.uid, name: nameOfAccount(user) } : restoring ? lastAccount() : null));
/** As the app does it (main.ts – checked below). */
const signIn = (u: User | null) => {
  user = u;
  setCurrentAccount(u?.uid ?? null);
  try {
    if (u) localStorage.setItem('aidraft.notify.uid', u.uid); // (cloud/notifysync.ts – the last account)
  } catch {
    /* full */
  }
  noteAccount();
  settingsAccountChanged();
  changes();
};

localStorage.clear();
document.body.innerHTML = '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span><div id="paper"></div><div id="panel"></div>';
localStorage.setItem('aidraft.author', 'Anna');
storageChanged('aidraft.author');
start();
const chat = new ChatApp({
  project: () => project,
  readOnly: () => null,
  user: () => user,
  guest: () => false,
  peers: () => [],
  changed() {},
  recordSide() {},
  notice() {},
  prompt,
  ids: () => ({ pid: 'film12345', share: null, loc: 'local:C:/film' }),
  openNote() {},
  openCard() {},
  openTasks() {},
  startSprint() {},
  numbers: () => ({ pages: 1, scenes: 1, words: 10 }),
});
const work = new WorkApp({
  project: () => project,
  scenes: () => [],
  readOnly: () => null,
  uid: () => user?.uid ?? null,
  peers: () => [],
  recordSide() {},
  undo() {},
  redo() {},
  changed() {},
  notice() {},
  prompt,
  locKey: () => 'drive:F1',
  openScene() {},
  openCard() {},
});
const editor = new Proxy({ getBlocks: () => project.blocks } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : () => undefined) });
const notes = new ScriptNotes({ editor: editor as never, paperWrap: document.getElementById('paper')!, panel: document.getElementById('panel')!, project: () => project, change() {}, showPanel() {}, count() {} });
(notes as unknown as { refresh(): void }).refresh = () => undefined; // (the panel needs the whole editor – not the matter here)
const dlg = () => document.querySelector<HTMLDialogElement>('.sn-dialog')!;
const openNote = () => {
  (notes as unknown as { openNoteDialog(n: null, a: unknown): void }).openNoteDialog(null, { blockId: 'b1', start: 0, end: 1, quote: 'x' });
  dlg().querySelector<HTMLTextAreaElement>('textarea')!.value = 'Poznámka';
};
const openNoteOf = (i: number) => {
  (notes as unknown as { openNoteDialog(n: unknown): void }).openNoteDialog(project.notes[i]);
  dlg().querySelector<HTMLTextAreaElement>('textarea')!.value = 'Upravená';
};
/** „Uložit“; true = the dialog closes. */
const saveNote = () => {
  let kept = false;
  dlg().querySelector('form')!.onsubmit!({ submitter: { value: 'save' }, preventDefault: () => (kept = true) } as never);
  if (!kept) dlg().removeAttribute('open');
  return !kept;
};
const thread = document.createElement('div');
document.body.append(thread);
const comments: Comment[] = [];
const openThread = () => renderThread(thread, { comments, onChange() {} });
const reply = (name?: string) => {
  if (name !== undefined) thread.querySelector<HTMLInputElement>('.thread-name')!.value = name;
  thread.querySelector<HTMLTextAreaElement>('.thread-input')!.value = 'Odpověď';
  thread.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
};
const say = (t = 'Ahoj') => (chat as unknown as { send(t: string, q: null): Promise<boolean> }).send(t, null);
/** Everything a person signs: [message, its account, note, reply, assignment, its account, conflicts]. */
const signs = async () => {
  await say();
  const m = project.chat!.at(-1)!;
  openNote();
  saveNote();
  openThread();
  reply();
  let to: WorkPerson | null = null;
  assignItems(work.ui, undefined, (x) => (to = x))[0].action!();
  await settle();
  const w = to as WorkPerson | null;
  return [m.a, m.u ?? null, project.notes.at(-1)!.author, comments.at(-1)!.author, w?.n, w?.u ?? null, authorTag()];
};
const all = (n: string, u: string | null) => [n, u, n, n, n, u, n];

// ---- one account: as before
eq('no account: the device’s name', await signs(), all('Anna', null));
signIn(A);
eq('the first account takes the name the device has (not the one of its account)', await signs(), all('Anna', 'uA'));
setAuthor('Anna Nová');
eq('… changed: stored where it was', [localStorage.getItem('aidraft.author'), localStorage.getItem('aidraft.author:uA')], ['Anna Nová', null]);
signIn(null);
eq('… and signed out it is the same', await signs(), all('Anna Nová', null));
setAuthor('Anna');
signIn(A);
eq('… also changed signed out', await signs(), all('Anna', 'uA'));

// ---- another account: its own name, there and back
signIn(null);
signIn(B);
eq('B: the name of its account, never A’s', await signs(), all('Bob', 'uB'));
setAuthor('Bob Druhý');
eq('… changed', await signs(), all('Bob Druhý', 'uB'));
signIn(A);
eq('A again: A’s', await signs(), all('Anna', 'uA'));
signIn(B);
eq('B again: B’s', await signs(), all('Bob Druhý', 'uB'));
signIn(null);
eq('signed out: the device’s', await signs(), all('Anna', null));
setAuthor('Kdokoli');
signIn(A);
eq('the device’s name changed signed out: A’s stays', await signs(), all('Anna', 'uA'));
setAuthor('Anna A.');
signIn(null);
eq('… and A’s change stays A’s', getAuthor(), 'Kdokoli');
eq('the older messages, notes and replies are unchanged', [project.chat![0].a, project.notes[0].author, comments[0].author], ['Anna', 'Anna', 'Anna']);

// ---- an account without a name: asked, never offered another's or its e-mail
asked = [];
signIn(C);
eq('C has no name', [getAuthor(), authorTag() ?? null], ['', null]);
answer = null;
eq('… a message is not sent without one', [await say(), asked.length], [false, 1]);
openNote();
const row = () => dlg().querySelector<HTMLElement>('.sn-dlg-author')!;
eq('… a note asks, with an empty field', [row().hidden, row().querySelector('input')!.value], [false, '']);
dlg().removeAttribute('open');
openThread();
eq('… a reply asks, with an empty field', thread.querySelector<HTMLInputElement>('.thread-name')?.value, '');
eq('… an assignment asks', assignItems(work.ui, undefined, () => undefined)[0].label, 'Já… (nastavit své jméno)');
answer = 'Cyril';
await say();
eq('… given once, used everywhere', await signs(), all('Cyril', 'uC'));
eq('names an account does not have', [nameOfAccount({ name: 'c@example.com' }), nameOfAccount({ name: 'Uživatel' }), nameOfAccount({ name: ' Eva ' })], ['', '', 'Eva']);

// ---- something open while the account changes
const D: User = { uid: 'uD', name: 'Uživatel' };
signIn(A);
openNote();
openThread();
signIn(D);
const n = project.notes.length;
const c = comments.length;
eq('opened under A, saved under D without a name: a note asks and keeps the text', [saveNote(), project.notes.length === n, row().hidden, row().querySelector('input')!.value, dlg().querySelector('textarea')!.value], [false, true, false, '', 'Poznámka']);
reply();
eq('… a reply too', [comments.length === c, thread.querySelector<HTMLInputElement>('.thread-name')?.value, thread.querySelector('textarea')!.value], [true, '', 'Odpověď']);
signIn(B);
row().querySelector('input')!.value = 'Dana';
thread.querySelector<HTMLInputElement>('.thread-name')!.value = 'Dana';
saveNote();
reply('Dana');
eq('… a name given for D never becomes B’s', [getAuthor(), project.notes.at(-1)!.author, comments.at(-1)!.author], ['Bob Druhý', 'Bob Druhý', 'Bob Druhý']);

{
  // A comment being written is kept over a redraw (#572) – the name filled in only for the same account.
  const E: User = { uid: 'uE', name: 'Uživatel' };
  const F: User = { uid: 'uF', name: 'Uživatel' };
  const draw = () => renderThread(thread, { comments, onChange() {}, draftKey: 'note:x' });
  const shown = () => [thread.querySelector<HTMLInputElement>('.thread-name')?.value, thread.querySelector('textarea')!.value];
  signIn(E);
  draw();
  const [name, ta] = [thread.querySelector<HTMLInputElement>('.thread-name')!, thread.querySelector('textarea')!];
  ta.value = 'Rozepsané';
  name.value = 'Emil';
  name.dispatchEvent(new Event('input'));
  draw();
  eq('a comment being written: its name kept for E', shown(), ['Emil', 'Rozepsané']);
  signIn(F);
  draw();
  eq('… never offered to F', shown(), ['', 'Rozepsané']);
  signIn(B);
}

// ---- a name asked for one account, another one without a name signs in meanwhile: asked itself
{
  const nameless = (uid: string): User => ({ uid, name: 'Uživatel' });
  const [J, K] = [nameless('uJ'), nameless('uK')];
  signIn(J);
  openNote();
  row().querySelector('input')!.value = 'Jana';
  openThread();
  signIn(K);
  eq('a note: K is asked, J’s name is not K’s', [saveNote(), row().querySelector('input')!.value, getAuthor()], [false, '', '']);
  const c = comments.length;
  reply('Jana');
  eq('… a reply', [comments.length === c, thread.querySelector<HTMLInputElement>('.thread-name')!.value, thread.querySelector('textarea')!.value, getAuthor()], [true, '', 'Odpověď', '']);
  const turn = () => {
    signIn(J);
    asked = [];
    answer = 'Jana';
    during = () => {
      during = () => undefined;
      answer = null;
      signIn(K);
    };
  };
  turn();
  eq('… a message: K asked too', [await say(), asked.length, getAuthor()], [false, 2, '']);
  turn();
  let to: unknown = 'nobody';
  assignItems(work.ui, undefined, (x) => (to = x))[0].action!();
  await settle();
  eq('… an assignment: nothing done', [to, getAuthor()], ['nobody', '']);
  openNoteOf(0);
  eq('an old note edited: no name asked, its author stays', [saveNote(), project.notes[0].text, project.notes[0].author], [true, 'Upravená', 'Anna']);
  openThread();
  signIn(B);
  const before = comments.length;
  reply('');
  eq('a name asked for, B has one: signed by B', [comments.length - before, comments.at(-1)!.author], [1, 'Bob Druhý']);
  signIn(K);
  openThread();
  setAuthor('Klára');
  reply('Jiné');
  eq('a name known meanwhile stays', [getAuthor(), comments.at(-1)!.author], ['Klára', 'Klára']);
  setAuthor('');
  answer = 'Karel';
  assignItems(work.ui, undefined, (x) => (to = x))[0].action!();
  await settle();
  eq('a name given with an assignment', [(to as WorkPerson).n, getAuthor()], ['Karel', 'Karel']);
}

// ---- the sign-in not restored yet (a network that does not answer): the account that stayed signed in
{
  const G: User = { uid: 'uG', name: 'Gita' };
  const last = (u: User) => (signIn(u), signIn(null));
  last(B);
  restoring = true;
  eq('B stayed signed in: B’s name, never the device’s', await signs(), all('Bob Druhý', null));
  last(G);
  eq('… the name of its account', getAuthor(), 'Gita');
  last(D);
  eq('… D has none: asked', getAuthor(), '');
  last(A);
  eq('… A’s', getAuthor(), 'Anna A.');
  restoring = false;
  eq('signed out: the device’s', getAuthor(), 'Kdokoli');
  user = { uid: 'uH', name: 'x'.repeat(150) };
  eq('a long name of an account is cut', getAuthor().length, 100);
  signIn(B);
}

// ---- the settings
openSettings();
const field = document.querySelector<HTMLInputElement>('.settings-dialog input[name="author"]')!;
const close = () => {
  const d = document.querySelector<HTMLDialogElement>('.settings-dialog')!;
  d.removeAttribute('open');
  d.dispatchEvent(new Event('close'));
};
eq('the settings show B’s name', field.value, 'Bob Druhý');
signIn(A);
eq('… A’s once A is signed in', field.value, 'Anna A.');
field.value = 'Anna Třetí';
close();
eq('… and change A’s only', [getAuthor(), localStorage.getItem('aidraft.author:uB'), localStorage.getItem('aidraft.author')], ['Anna Třetí', 'Bob Druhý', 'Kdokoli']);
signIn(B);
signIn(null);
restoring = true;
openSettings();
const pending = field.value;
restoring = false;
settingsAccountChanged();
eq('the sign-in being restored: B’s name; nobody answered: the device’s', [pending, field.value], ['Bob Druhý', 'Kdokoli']);
close();
signIn(A);
openSettings();
user = B; // (not told yet)
close();
eq('… a field filled for A is never stored for B', getAuthor(), 'Bob Druhý');
signIn(B);

// ---- the storage full: the name applies until the app closes, over the change of accounts
{
  const set = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  eq('not stored: said', setAuthor('Bob Neuložený'), false);
  signIn(A);
  eq('… A’s meanwhile', getAuthor(), 'Anna Třetí');
  signIn(B);
  eq('… B’s applies', getAuthor(), 'Bob Neuložený');
  localStorage.setItem = set;
  eq('… stored with the next change', [setAuthor('Bob'), localStorage.getItem('aidraft.author:uB')], [true, 'Bob']);
}

// ---- the words written, per person
{
  const words = (k: string) => Object.values((JSON.parse(localStorage.getItem(k) ?? '{"days":{}}') as { days: Record<string, number> }).days);
  const type = (w: number) => chat.measure({ key: 'p', words: w });
  signIn(A);
  type(100);
  type(130);
  signIn(B);
  type(130);
  eq('A’s words are stored when B comes, under the key as before', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`)], [[30], []]);
  type(135);
  signIn(A);
  type(135);
  eq('B’s five are B’s', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`)], [[30], [5]]);
  type(136);
  signIn(null);
  type(140);
  signIn(B);
  type(140);
  eq('signed out after A: still A’s', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`)], [[35], [5]]);
  signIn(null);
  type(147);
  signIn(A);
  type(147);
  eq('signed out after B: still B’s', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`), personSlot()], [[35], [12], '']);
  signIn(B);
  signIn(null);
  eq('… whose keys apply', personSlot(), 'uB');
  signIn(B);
  type(150);
  type(151);
  await new Promise((r) => setTimeout(r, 2100));
  eq('stored after a while too', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`)], [[35], [13]]);
  signIn(A);
  type(200);
  type(210);
  const set = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  signIn(B);
  type(210);
  localStorage.setItem = set;
  signIn(A);
  type(210);
  type(211);
  signIn(B);
  type(211);
  eq('the storage full when B came: A’s words are not lost', [words(DAILY_KEY), words(`${DAILY_KEY}:uB`)], [[46], [13]]);
  localStorage.removeItem(SNAP_KEY);
  (chat as unknown as { snapNow(): void }).snapNow();
  eq('the numbers of the last report are B’s', [localStorage.getItem(SNAP_KEY), !!localStorage.getItem(`${SNAP_KEY}:uB`)], [null, true]);
}

// ---- the sprints, per person
{
  const bar = document.createElement('footer');
  const chip = document.createElement('button');
  chip.innerHTML = '<span class="st-sprint-text">Sprint</span>';
  bar.append(chip);
  document.body.append(bar);
  let w = 100;
  let confirming: () => void = () => undefined;
  const said: string[] = [];
  const view = () => {
    const x: InstanceType<typeof SprintView> = new SprintView({ flush: () => x.report({ key: sprintKey(project), title: 'Film', words: w, eighths: 8 }), say: (t) => void said.push(t), save: async () => undefined, confirm: async () => (confirming(), true) }, chip, bar);
    return x;
  };
  let v = view();
  changes = () => v.accountChanged();
  signIn(A);
  v.init();
  const sprint = (n: number) => {
    v.start({ kind: 'time', minutes: 15 });
    w += n;
    v.stop();
  };
  sprint(10);
  signIn(B);
  eq('B does not see A’s sprints', v.records.length, 0);
  sprint(20);
  eq('#645 one’s own: in the history', said.at(-1)!.endsWith(' Historie: Ctrl+Shift+G.'), true);
  eq('each has its own', [v.records.map((r) => r.words), (JSON.parse(localStorage.getItem(HISTORY_KEY)!) as { words: number }[]).map((r) => r.words)], [[20], [10]]);
  signIn(A);
  v.start({ kind: 'time', minutes: 15 });
  w += 5;
  signIn(B);
  v.stop();
  const words5 = 'Sprint skončil (ukončeno): +5 slov, 0 stran za 0:00.';
  eq('#645 begun by A, ended under B: said whose it is, no history where it is not', said.at(-1), `${words5} Spustil ho jiný účet, zapsal se do jeho historie.`);
  eq('begun by A, ended under B: A’s', v.records.map((r) => r.words), [20]);
  signIn(A);
  eq('… A has it', v.records.map((r) => r.words), [5, 10]);
  signIn(B);
  await (v as unknown as { clearHistory(): Promise<void> }).clearHistory();
  signIn(A);
  confirming = () => signIn(B);
  await (v as unknown as { clearHistory(): Promise<void> }).clearHistory();
  confirming = () => undefined;
  signIn(A);
  eq('B deletes only B’s history (nor A’s, asked before B signed in)', [localStorage.getItem(`${HISTORY_KEY}:uB`), v.records.length], [null, 2]);
  // Another window: the same sprint ended there, its history changed there.
  signIn(B);
  v.start({ kind: 'time', minutes: 15 });
  w += 7;
  const active = () => (v as unknown as { active: { id: string } | null }).active;
  const ownKey = (v as unknown as { ownKey: string }).ownKey;
  localStorage.setItem(`${HISTORY_KEY}:uB`, JSON.stringify([{ id: active()!.id, goal: { kind: 'time', minutes: 15 }, started: 1, ended: 2, activeMs: 1, words: 77, eighths: 0, end: 'stopped', title: 'Film' }]));
  localStorage.removeItem(ownKey);
  Object.assign(v, { store: () => undefined }); // (its storage event not here yet: nothing stored meanwhile)
  v.stop();
  delete (v as unknown as { store?: unknown }).store;
  eq('ended in another window: its record there stays', v.records.map((r) => r.words), [77]);
  localStorage.removeItem(`${HISTORY_KEY}:uB`);
  window.dispatchEvent(Object.assign(new Event('storage'), { key: `${HISTORY_KEY}:uB` }));
  eq('B’s history changed in another window', v.records.length, 0);
  // The device is full: said, for one's own and for another account's.
  {
    const real = localStorage.getItem(HISTORY_KEY);
    const set = localStorage.setItem;
    const full = (on: boolean) => {
      localStorage.setItem = on
        ? (k: string, x: string) => {
            if (k.startsWith(HISTORY_KEY)) throw new Error('full');
            set(k, x);
          }
        : set;
    };
    signIn(A);
    v.start({ kind: 'time', minutes: 15 });
    signIn(B);
    full(true);
    v.stop();
    const other = said.at(-1)!;
    sprint(1);
    full(false);
    eq('#645 the history not stored', [other.replace(/^.*?0:00\./, ''), said.at(-1)!.replace(/^.*?0:00\./, ''), localStorage.getItem(HISTORY_KEY) === real], [' Spustil ho jiný účet, do jeho historie ho ale nešlo v zařízení uložit (plné úložiště?).', ' Historii nešlo v zařízení uložit (plné úložiště?). Historie: Ctrl+Shift+G.', true]);
    localStorage.removeItem(`${HISTORY_KEY}:uB`);
    window.dispatchEvent(Object.assign(new Event('storage'), { key: `${HISTORY_KEY}:uB` }));
  }
  // The last sprint is said to the person who saw it end.
  sprint(4);
  const result = () => (v as unknown as { result: unknown }).result;
  const had = !!result();
  signIn(A);
  eq('the result of B’s last sprint is not shown to A', [had, result()], [true, null]);
  // Begun by A, B signed in, the app started again: still A’s.
  v.start({ kind: 'time', minutes: 15 });
  w += 6;
  v.report({ key: sprintKey(project), title: 'Film', words: w, eighths: 8 });
  signIn(B);
  (v as unknown as { closing(): void }).closing();
  v = view();
  v.init();
  if (!active()) (v as unknown as { adoptAny(): void }).adoptAny();
  eq('taken by the next start', !!active(), true);
  v.stop();
  eq('… ended under B: A’s', [v.records.map((r) => r.words), (JSON.parse(localStorage.getItem(HISTORY_KEY)!) as { words: number }[])[0].words], [[4], 6]);
  const report = () => (chat as unknown as { reportFor(a: number, b: number, mine: boolean): string }).reportFor(0, Date.now() + 1000, true);
  const [ofB, histB] = [report(), localStorage.getItem(`${HISTORY_KEY}:uB`)!];
  localStorage.removeItem(`${HISTORY_KEY}:uB`);
  eq('the report counts B’s sprints', [report() !== ofB, (localStorage.setItem(`${HISTORY_KEY}:uB`, histB), report() === ofB)], [true, true]);
  changes = () => undefined;
}

// ---- the statuses seen in the Hub, per person
{
  const names = () => hubStatusNames(statusesOf(getSetting('hubStatus'), personSlot()));
  const w = ensureWork(project);
  const a = addStatus(w, 'Tajný stav A', '#2e7d32');
  const b = addStatus(w, 'Stav B', '#2e7d32');
  setSetting('hubStatus', { ...getSetting('hubStatus'), 'local:C:/x': { n: 'Místní', c: '#2e7d32' } });
  signIn(A);
  setWorkMark(w, 'p', { s: a });
  work.remember();
  eq('A: as before', [names(), getSetting('hubStatus')['drive:F1']?.n], [['Místní', 'Tajný stav A'], 'Tajný stav A']);
  signIn(B);
  eq('B: only the files of this device', names(), ['Místní']);
  setWorkMark(w, 'p', { s: b });
  work.remember();
  eq('… and what B opened', names(), ['Místní', 'Stav B']);
  signIn(A);
  eq('A again: A’s', names(), ['Místní', 'Tajný stav A']);
  project.share = { pid: 'pA', owner: 'uA' };
  signIn(B);
  work.remember();
  signIn(A);
  work.remember();
  eq('A’s shared project still open under B: not among B’s', [!!getSetting('hubStatus')['uB|share:pA'], !!getSetting('hubStatus')['share:pA']], [false, true]);
  delete project.share;
}

// ---- a device used before this version: the last account is the first one, whoever signs in next
{
  signIn(null);
  localStorage.clear();
  localStorage.setItem('aidraft.author', 'Anna');
  localStorage.setItem('aidraft.notify.uid', 'uA');
  storageChanged(null);
  eq('before the first account is decided: the keys as before', personSlot(), '');
  start();
  user = B;
  noteAccount();
  eq('used by A before, B signs in first: B’s own name and keys', [localStorage.getItem(FIRST_KEY), getAuthor(), personKey('k')], ['uA', 'Bob', 'k:uB']);
  user = A;
  eq('… A keeps the name and the keys', [getAuthor(), personKey('k')], ['Anna', 'k']);
  user = null;
}

// ---- the only account, restored while its name is being written
{
  localStorage.clear();
  localStorage.setItem('aidraft.author', 'Anna');
  storageChanged(null);
  start();
  signIn(A);
  signIn(null);
  openSettings();
  field.value = 'Anna Píše';
  openThread();
  signIn(A);
  eq('one account: what is being written in the settings stays', field.value, 'Anna Píše');
  close();
  eq('… and is stored', [getAuthor(), localStorage.getItem('aidraft.author')], ['Anna Píše', 'Anna Píše']);
  signIn(null);
}

// ---- main.ts does the same as this test
{
  const main = readFileSync('src/main.ts', 'utf8').replaceAll('\r\n', '\n');
  eq('main.ts: the signed-in account, its name', main.includes('setAccountSource(() => (cloud.user ? { uid: cloud.user.uid, name: nameOfAccount(cloud.user) } : wasSignedIn() ? lastAccount() : null));'), true);
  eq('main.ts: another account’s Drive project gives no status', main.includes('locKey: () => (store.accountLocked ? null : locKeyOf(store.loc)),'), true);
  eq('main.ts: the settings follow the answer „nobody“ too', main.includes('cloud.subscribe(() => settingsAccountChanged());'), true);
  eq('hub.ts: the statuses of the person now', readFileSync('src/hub.ts', 'utf8').includes("statusesOf(getSetting('hubStatus'), personSlot())"), true);
  eq('main.ts: told when the account changes', /onAccountChange\(\(\) => \{\n  noteAccount\(\);[^\n]*\n  settingsAccountChanged\(\);\n  sprintView\.accountChanged\(\);/.test(main), true);
}
await settle();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
