// What is written and not sent survives the window (#827, D-275): the real keeper and its storage (src/unsent.ts,
// src/local/unsent.ts) over the real fields – a comment to a note, a chat message with what it replies to, a new task, an
// item of the breakdown. A window that ends is a crash of its locks and empty fields; the next one is a new keeper.
import { settle } from './dom-setup';
import { readFileSync } from 'node:fs';
import { FakeLockHub } from './fakes/locks';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
const { ChatApp } = await import('../src/chatapp');
const { WorkApp } = await import('../src/workapp');
const { ScriptNotes } = await import('../src/scriptnotes');
const { SceneBreakdown } = await import('../src/breakdown');
const { clearDrafts, goneDrafts, renderThread } = await import('../src/thread');
const { setAuthor } = await import('../src/identity');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { sticky } = await import('../src/notices');
const { UnsentKeeper } = await import('../src/unsent');
const { UNSENT_KEEP_MS, UNSENT_PREFIX, unsentLock, UnsentStore } = await import('../src/local/unsent');
type Drafts = import('../src/local/unsent').Drafts;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (is: () => boolean) => {
  for (let i = 0; i < 200 && !is(); i++) await wait(5);
  return is();
};

// ---- the device
const data = new Map<string, string>();
let full = false;
const kv = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (full) throw new Error('QuotaExceededError');
    data.set(k, v);
  },
  removeItem: (k: string) => void data.delete(k),
  key: (i: number) => [...data.keys()][i] ?? null,
  get length() {
    return data.size;
  },
};
let clock = 1_800_000_000_000;
const now = () => ++clock;
const hub = new FakeLockHub();
const records = () => [...data.values()].map((v) => JSON.parse(v) as { project: string; owner: string | null; d: Drafts });
const texts = (d: Drafts) => Object.fromEntries(Object.entries(d).map(([k, x]) => [k, x.t]));

// ---- the app around it
setAuthor('Anna');
document.body.innerHTML = '<button id="btn-chat"></button><span id="chat-count" hidden></span><button id="btn-notify"></button><span id="notify-count" hidden></span><div id="paper"></div><div id="notes"></div><div id="bd"></div><div id="thread"></div>';
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const film = () => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr čeká.' },
    { id: 's2', type: 'scene', text: 'EXT. DVŮR - DEN' },
  ]);
  p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: '', text: 'Kdo je Petr?', author: 'Anna', created: '', draft: '', resolved: false, replies: [] });
  p.chat = [{ id: 'm1', a: 'Anna', t: 'Kdy točíme?', at: 1 }];
  return p;
};
let project = film();
const nothing = () => undefined;
let locked: string | null = null;
const chat = new ChatApp({ project: () => project, readOnly: () => locked, user: () => null, guest: () => false, peers: () => [], changed() {}, recordSide() {}, notice() {}, prompt: async () => null, ids: () => ({ pid: 'film12345', share: null, loc: 'local:C:/film' }), openNote() {}, openCard() {}, openTasks() {}, startSprint() {}, numbers: () => ({ pages: 1, scenes: 1, words: 10 }) });
const work = new WorkApp({ project: () => project, scenes: () => [], readOnly: () => null, uid: () => null, peers: () => [], recordSide() {}, undo() {}, redo() {}, changed() {}, notice() {}, prompt: async () => null, locKey: () => 'drive:F1', openScene() {}, openCard() {} });
const editor = new Proxy({ getBlocks: () => project.blocks, blockOrder: () => new Map(project.blocks.map((b, i) => [b.id, i])), blockEl: () => Object.assign(document.createElement('p'), { textContent: 'INT. BYT - DEN' }) } as Record<string, unknown>, { get: (o, k) => (k in o ? o[k as string] : nothing) });
const notes = new ScriptNotes({ editor: editor as never, paperWrap: $('#paper'), panel: $('#notes'), project: () => project, change() {}, showPanel() {}, count() {} });
const bd = new SceneBreakdown($('#bd'), { project: () => project, scenes: () => getScenes(project.blocks), currentScene: () => 0, step: (f: (p: unknown) => unknown) => f(project), openInBible() {}, showPanel() {}, readOnly: () => false, say() {}, modeActive: () => false, toggleMode() {}, tag() {}, exportSheet() {}, prompt: async () => null } as never);

const there = (kind: string, id: string) => (kind === 'item' ? project.blocks.some((b) => b.id === id && b.type === 'scene') : project.notes.some((n) => `note:${n.id}` === id));
let place: string | null | undefined = 'local:C:/Filmy/A.aidraft.json';
let account: string | null = 'anna';
let remote = new Set<string>();
let shared = false;
let own = true;
let file: string | null = null;
const said: string[] = [];
let keeper!: InstanceType<typeof UnsentKeeper>;
let win = '';
let n = 0;
/** A new window (its fields are empty), the project opened in it. */
const start = async (opened = true) => {
  win = `w${++n}`;
  keeper = new UnsentKeeper({
    store: new UnsentStore({ storage: kv, locks: hub.client(win), now }),
    place: () => place,
    file: () => file,
    own: () => own,
    account: () => account,
    there,
    counts: (key) => remote.has(key) || there('comment', key),
    waits: () => shared,
    views: { chat: () => chat.chat, work: () => work.view, breakdown: () => bd },
    offer: (g) => said.push(`offer ${g.field} ${g.text}`),
    unoffer: (f) => said.push(`unoffer ${f}`),
    waiting: (x) => said.push(`waiting ${x.join(', ')}`),
    putAway: (kept) => said.push(`away ${kept}`),
    times: { again: [10, 30], offer: 40 },
  });
  if (opened) await open();
};
const open = async () => {
  keeper.loaded();
  await wait(5);
};
const empty = () => {
  clearDrafts();
  chat.chat.reset();
  work.view.projectChanged(false);
  bd.projectChanged(false);
  bd.refresh();
};
/** The window ends in this very moment: nothing more is written, its locks go, its fields too. */
const crash = () => {
  hub.crash(win);
  const was = new Map(data);
  empty();
  data.clear();
  for (const [k, v] of was) data.set(k, v);
};
/** Another project takes its place in the window, as loadProject does. */
const swap = async (to: string) => {
  keeper.leave(true);
  place = to;
  project = film();
  empty();
  await open();
};
const write = (f: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  f.value = v;
  f.dispatchEvent(new Event('input', { bubbles: true }));
};
renderThread($('#thread'), { comments: [], onChange() {}, draftKey: 'note:n1' });
const comment = () => $<HTMLTextAreaElement>('#thread .thread-input');
chat.chat.open();
const message = () => $<HTMLTextAreaElement>('.chat-input');
work.view.open('tasks');
const task = () => work.view.dlg.querySelector<HTMLInputElement>('input[data-key="new-task"]')!;
bd.open(true);
const item = () => $<HTMLInputElement>('#bd .bd-add input');
const cat = () => $<HTMLSelectElement>('#bd .bd-add select');
const fields = () => [comment().value, message().value, task().value, item().value];
const NONE = ['', '', '', ''];
const ALL = ['Komentář', 'Zpráva', 'Úkol', 'Lampa'];

// ---- written, the window ends, opened again
await start();
eq('nothing written: nothing on the device', [data.size, keeper.safe()], [0, true]);
chat.chat.replyTo('m1');
eq('only a reply begun: nothing', data.size, 0);
const wardrobe = [...cat().options].map((o) => o.value).find((v) => v !== cat().value)!;
cat().value = wardrobe;
cat().dispatchEvent(new Event('change', { bubbles: true }));
const project0 = JSON.stringify(project);
const steps: number[] = [];
[comment(), message(), task(), item()].forEach((f, i) => (write(f, ALL[i]), steps.push(Object.keys(records()[0]?.d ?? {}).length)));
eq('each text is on the device in the step it is written in', steps, [1, 2, 3, 4]);
eq('… with its project and account, one record', records().map((r) => [r.project, r.owner, texts(r.d)]), [[place, 'anna', { 'comment:note:n1': 'Komentář', chat: 'Zpráva', task: 'Úkol', 'item:s1': 'Lampa' }]]);
eq('… never in the project', JSON.stringify(project), project0);
eq('… nothing to ask about, whether the window closes or another project comes', [keeper.safe(), keeper.safe(true)], [true, true]);
crash();
eq('(the window is gone)', [fields(), data.size], [NONE, 1]);
await start();
eq('opened again: every text is back in its field', fields(), ALL);
eq('… what the message replies to and the category of the item too', [$('.chat-quote-box').hidden, $('.chat-quote-box').textContent?.includes('Kdy točíme?'), cat().value === wardrobe], [false, true, true]);
eq('… taken over: one record', [records().length, Object.keys(records()[0].d).length], [1, 4]);
locked = 'Jen pro čtení';
chat.chat.refresh();
keeper.check();
const hidden = $('.chat-quote-box').hidden;
locked = null;
chat.chat.refresh();
eq('read-only for a while: what it replies to only waits', [hidden, $('.chat-quote-box').hidden, !!records()[0].d.chat.q], [true, false, true]);

// ---- another project and back
await swap('drive:B');
eq('another project: nothing of it, the texts wait', [fields(), records().length], [NONE, 1]);
write(message(), 'Do projektu B');
await swap('local:c:\\filmy\\a.aidraft.json');
await until(() => message().value === 'Zpráva');
eq('back (the same file written otherwise): its own texts', [fields(), records().map((r) => r.project).sort()], [ALL, ['drive:B', 'local:c:\\filmy\\a.aidraft.json']]);
await swap('drive:B');
await until(() => message().value !== '');
eq('… and the other one’s', fields(), ['', 'Do projektu B', '', '']);
write(message(), '');
eq('erased by the user: nothing of it stays', records().map((r) => r.project), ['local:c:\\filmy\\a.aidraft.json']);
await swap('local:C:/Filmy/A.aidraft.json');
await until(() => message().value !== '');

// ---- sent
project = film();
bd.projectChanged(true);
$('#thread').querySelector<HTMLButtonElement>('.thread-send')!.click();
eq('a comment sent: gone from the device', Object.keys(records()[0].d).sort(), ['chat', 'item:s1', 'task']);
$('#bd .bd-add').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
task().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
$('.chat-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
await settle();
await until(() => !message().value);
eq('an item and a task added, a message sent: nothing stays', [fields(), data.size], [NONE, 0]);

// ---- accounts
write(comment(), 'Anny');
write(item(), 'Annina lampa');
account = 'boris';
keeper.accountChanged();
await wait(5);
eq('another account: the text left the field, it waits for its account', [fields(), records().map((r) => [r.owner, texts(r.d)]), said.splice(0)], [NONE, [['anna', { 'comment:note:n1': 'Anny', 'item:s1': 'Annina lampa' }]], ['away true']]);
write(comment(), 'Borise');
crash();
await start();
eq('… also after a start', comment().value, 'Borise');
account = null;
keeper.accountChanged();
await wait(5);
eq('signed out: nobody’s text is shown', fields(), NONE);
write(task(), 'Bez účtu');
account = 'anna';
keeper.accountChanged();
await until(() => comment().value !== '');
eq('signed in: the account’s text is back, what was written signed out goes on with it', [fields(), records().map((r) => r.owner).sort()], [['Anny', '', 'Bez účtu', 'Annina lampa'], ['anna', 'boris']]);
empty();
account = 'boris';
keeper.accountChanged();
await until(() => comment().value !== '');
empty();
eq('(nothing left)', data.size, 0);
account = 'anna';
keeper.accountChanged();
said.length = 0;
account = null;
keeper.accountChanged();
write(message(), 'Před přihlášením');
crash();
account = 'anna';
await start();
eq('written signed out in a window that ended: there for who signs in', [message().value, records().map((r) => r.owner)], ['Před přihlášením', ['anna']]);
empty();

// ---- two windows with the same project
const other = new UnsentStore({ storage: kv, locks: hub.client('other'), now });
const theirs = other.slot(place!, 'anna');
theirs.save({ 'comment:note:n1': { t: 'Z druhého okna' }, task: { t: 'Jejich úkol' } });
crash();
await start();
await wait(60);
eq('a window still open keeps its texts', [fields(), records().length], [NONE, 1]);
write(comment(), 'Z prvního okna');
eq('… each has its own', records().map((r) => r.d['comment:note:n1'].t).sort(), ['Z druhého okna', 'Z prvního okna']);
crash();
theirs.leave();
await start();
eq('both closed: the last one written is in the field, the other’s free fields too', fields(), ['Z prvního okna', '', 'Jejich úkol', '']);
eq('… the other text waits, said', [records().map((r) => r.d['comment:note:n1'].t).sort(), said.splice(0)], [['Z druhého okna', 'Z prvního okna'], ['waiting neodeslaný komentář']]);
write(comment(), '');
write(task(), '');
await swap(place!);
await until(() => comment().value !== '');
eq('… back once the field is free and the project opened again', [fields()[0], records().length], ['Z druhého okna', 1]);
empty();
// The same words in both: one is enough
other.slot(place!, 'anna').save({ chat: { t: 'Totéž' } });
hub.crash('other');
write(message(), 'Totéž');
await swap(place!);
await until(() => records().length === 1);
eq('the same text in two records: one stays', [message().value, records().length, said.splice(0)], ['Totéž', 1, []]);
empty();
// The page loaded again: the old one lets go a moment later
const old = new UnsentStore({ storage: kv, locks: hub.client('old'), now }).slot(place!, 'anna');
old.save({ chat: { t: 'Před F5' } });
crash();
await start();
const atOnce = message().value;
old.leave();
eq('loaded again while the old page still holds it: taken a moment later', [atOnce, await until(() => message().value === 'Před F5'), records().length], ['', true, 1]);
// Two windows start at once: one of them gets it
crash();
{
  const a = new UnsentStore({ storage: kv, locks: hub.client('a'), now });
  const b = new UnsentStore({ storage: kv, locks: hub.client('b'), now });
  const got: string[] = [];
  const take = (s: InstanceType<typeof UnsentStore>, who: string) => {
    const mine: Drafts = {};
    return s.take(s.slot(place!, 'anna'), () => true, (d) => (got.push(who), Object.assign(mine, d), Object.keys(d)), () => mine);
  };
  await Promise.all([take(a, 'a'), take(b, 'b')]);
  eq('two windows started at once: one takes it', [got.length, records().length], [1, 1]);
  hub.crash('a');
  hub.crash('b');
  data.clear();
}

// ---- the note is gone
await start();
write(comment(), 'K poznámce');
write(item(), 'Lampa');
crash();
project.notes = [];
project.blocks = project.blocks.filter((b) => b.id !== 's1');
await start();
eq('the note and the scene are gone: both texts are offered', said.splice(0), ['offer comment:note:n1 K poznámce', 'offer item:s1 Lampa']);
eq('… counted and kept', [keeper.hasHomeless, Object.keys(records()[0].d).sort()], [true, ['comment:note:n1', 'item:s1']]);
crash();
await start();
eq('… and offered by the next window too', said.splice(0).length, 2);
keeper.settled('item:s1');
eq('… thrown away: gone from the device', Object.keys(records()[0].d), ['comment:note:n1']);
// Made a new note
let made = 0;
notes.addWritten('K poznámce', () => (made++, keeper.settled('comment:note:n1')));
const dlg = $<HTMLDialogElement>('dialog.sn-dialog[open]');
const given = dlg.querySelector('textarea')!.value;
const before = [made, data.size];
dlg.querySelector('form')!.dispatchEvent(Object.assign(new Event('submit', { cancelable: true }), { submitter: dlg.querySelector('button[value="save"]') }));
eq('… a new note with the text: the device lets it go only once the note is made', [given, before, made, project.notes.map((x) => x.text), data.size], ['K poznámce', [0, 1], 1, ['K poznámce'], 0]);
if (dlg.open) dlg.close();
// It comes with the shared version
project = film();
empty();
write(comment(), 'Přijde později');
crash();
const late = project.notes;
project.notes = [];
shared = true;
await start();
eq('a shared project: the note may still come, nothing is offered yet', said.splice(0), []);
project.notes = late;
keeper.check();
await wait(60);
eq('… it came: the text is in its field, never offered', [comment().value, keeper.hasHomeless, said.splice(0)], ['Přijde později', false, ['unoffer comment:note:n1']]);
// Deleted by a collaborator now
project.notes = [];
remote = new Set(['note:n1']);
keeper.check();
eq('a collaborator deleted it while written to: still counted', Object.keys(records()[0].d), ['comment:note:n1']);
keeper.gone(goneDrafts((k) => !remote.has(k)));
eq('… once left, offered and still kept', [comment().value, said.splice(0), texts(records()[0].d)], ['', ['offer comment:note:n1 Přijde později'], { 'comment:note:n1': 'Přijde později' }]);
keeper.settled('comment:note:n1');
project = film();
// Deleted by the user: given up with it
remote = new Set();
write(comment(), 'Zahozeno');
project.notes = [];
keeper.check();
eq('the user deleted the note with the comment: nothing stays', data.size, 0);
project = film();
keeper.check();
eq('… taken back: kept again', texts(records()[0].d), { 'comment:note:n1': 'Zahozeno' });
empty();
shared = false;
said.length = 0;
// Written again to what was offered already: both texts are kept
remote = new Set(['note:n1']);
project.notes = [];
write(comment(), 'První');
keeper.gone(goneDrafts((k) => !remote.has(k)));
write(comment(), 'Druhý');
eq('another comment to the deleted note while the first is offered: both on the device', texts(records()[0].d), { 'comment:note:n1': 'První\n\nDruhý' });
keeper.gone(goneDrafts((k) => !remote.has(k)));
eq('… left: both offered', said.splice(0), ['offer comment:note:n1 První', 'offer comment:note:n1 První\n\nDruhý']);
// The account leaves with it and comes back, the project stays open
account = 'boris';
keeper.accountChanged();
await wait(5);
account = 'anna';
said.length = 0;
keeper.accountChanged();
await until(() => said.some((x) => x.startsWith('offer')));
eq('signed out and in again: offered again', said.splice(0), ['offer comment:note:n1 První\n\nDruhý']);
keeper.settled('comment:note:n1');
remote = new Set();
project = film();
bd.projectChanged(true);
// The scene goes while an item is written to it
write(item(), 'Lampa');
const scenes = project.blocks;
project.blocks = scenes.filter((b) => b.id !== 's1');
keeper.check();
const early = said.length;
await wait(60);
eq('the scene deleted with an item written to it: offered a moment later, kept', [early, said.splice(0), texts(records()[0].d), bd.unsent], [0, ['offer item:s1 Lampa'], { 'item:s1': 'Lampa' }, false]);
project.blocks = scenes;
keeper.check();
eq('… the scene taken back: the item is in its field', [item().value, said.splice(0), keeper.hasHomeless], ['Lampa', ['unoffer item:s1'], false]);
item().focus();
project.blocks = scenes.filter((b) => b.id !== 's1');
keeper.check();
await wait(60);
const field = item();
write(field, 'Lampa a');
await wait(60);
const meanwhile = [said.length, records()[0].d['item:s1'].t];
field.blur();
await until(() => said.length > 0);
eq('… still written in when the scene goes: once it is left, the text once', [meanwhile, said.splice(0), texts(records()[0].d), field.value], [[0, 'Lampa a'], ['offer item:s1 Lampa a'], { 'item:s1': 'Lampa a' }, '']);
keeper.settled('item:s1');
project.blocks = scenes;
empty();

// ---- a full storage
full = true;
write(comment(), 'Nevejde se');
eq('no room: not safe, asked as before', [keeper.safe(), data.size], [false, 0]);
full = false;
eq('… room again: stored', [keeper.safe(), data.size], [true, 1]);
full = true;
write(comment(), '');
eq('… erased with the storage full: gone', [keeper.safe(), data.size], [true, 0]);
write(comment(), 'Ztratí se');
account = 'boris';
keeper.accountChanged();
eq('… the account changed meanwhile: said that it is lost', said.splice(0), ['away false']);
full = false;
account = 'anna';
keeper.accountChanged();
// Taking over with no room for both records at once
crash();
data.clear();
other.slot(place!, 'anna').save({ chat: { t: 'Přesun' } });
hub.crash('other');
const set = kv.setItem;
kv.setItem = (k, v) => {
  if (!data.has(k) && data.size) throw new Error('QuotaExceededError');
  data.set(k, v);
};
const fresh = new UnsentStore({ storage: kv, locks: null, now });
{
  const mine: Drafts = {};
  const slot = fresh.slot(place!, 'anna');
  await fresh.take(slot, () => true, (d) => (Object.assign(mine, d), Object.keys(d)), () => mine);
  eq('no room for two records: the old one makes it', [[...data.keys()], texts(records()[0].d)], [[UNSENT_PREFIX + slot.id], { chat: 'Přesun' }]);
}
kv.setItem = (k, v) => {
  if (!k.endsWith('puvodni')) throw new Error('QuotaExceededError');
  data.set(k, v);
};
data.clear();
data.set(`${UNSENT_PREFIX}puvodni`, JSON.stringify({ v: 1, project: place, owner: 'anna', at: clock, d: { chat: { t: 'Zůstane' } } }));
await fresh.take(fresh.slot(place!, 'anna'), () => true, (d) => Object.keys(d), () => ({ chat: { t: 'Zůstane' } }));
eq('… no room at all: it stays where it was', texts(records()[0].d), { chat: 'Zůstane' });
kv.setItem = set;
data.clear();

// ---- a project saved nowhere, its places
place = 'mem:novy';
await start();
write(task(), 'V neuloženém');
eq('a project saved nowhere: safe when the window closes (its backup), not when another project comes', [keeper.safe(), keeper.safe(true)], [true, false]);
place = 'mem:zaloha';
other.slot('mem:zaloha', 'anna').save({ chat: { t: 'Ze zálohy' } });
hub.crash('other');
keeper.check();
await until(() => message().value !== '');
eq('… known by its backup a moment later: what belongs to that is back', fields(), ['', 'Ze zálohy', 'V neuloženém', '']);
other.slot('mem:zaloha', 'boris').save({ task: { t: 'Borisův' } });
hub.crash('other');
place = undefined;
keeper.check();
eq('a place just changing: nothing moves', records().map((r) => r.project), ['mem:zaloha', 'mem:zaloha']);
other.slot('drive:S', 'anna').save({ 'comment:note:n1': { t: 'Cizí soubor' } });
hub.crash('other');
place = 'drive:S';
keeper.check();
await wait(5);
eq('saved as a file: the texts go along, what waits by that file is not pulled in', [fields(), records().map((r) => r.project)], [['', 'Ze zálohy', 'V neuloženém', ''], ['drive:S', 'drive:S', 'drive:S']]);
place = 'shared:P';
keeper.check();
eq('shared: also what waits goes along', records().map((r) => r.project), ['shared:P', 'shared:P', 'shared:P']);
place = 'drive:S';
keeper.check();
keeper.moved('drive:s', 'drive:X');
eq('another file moved: these stay', records().map((r) => r.project), ['drive:S', 'drive:S', 'drive:S']);
place = 'drive:T';
keeper.moved('drive:S', 'drive:T');
eq('renamed: all go along', records().map((r) => r.project), ['drive:T', 'drive:T', 'drive:T']);
await swap('mem:dalsi');
write(message(), 'Zahodit');
other.slot('mem:dalsi', 'boris').save({ task: { t: 'Borisův' } });
hub.crash('other');
const had = records().length;
await swap('drive:Z');
eq('another project in the place of an unsaved one (asked about): nothing stays by it', [had, records().some((r) => r.project.startsWith('mem:'))], [5, false]);
place = null;
keeper.leave(true);
empty();
await open();
write(message(), 'V ukázce');
eq('the sample: nowhere to come back to, asked', [keeper.safe(), records().some((r) => 'chat' in r.d && r.d.chat.t === 'V ukázce')], [false, false]);
account = 'boris';
keeper.accountChanged();
eq('… not shown to another account', [message().value, said.splice(0)], ['', ['away false']]);
account = 'anna';
keeper.accountChanged();

// ---- a collaborator's project left: what others wrote to it stays by it
data.clear();
own = false;
place = 'shared:Q';
await start();
write(message(), 'Hostův');
other.slot('shared:Q', 'boris').save({ chat: { t: 'Borisův' } });
const live = new UnsentStore({ storage: kv, locks: hub.client('druhe'), now }).slot('shared:Q', 'anna');
live.save({ task: { t: 'Z druhého okna' } });
place = 'mem:odpojeny';
keeper.check();
eq('left: only this window’s text goes with it', records().map((r) => [r.project, Object.values(r.d)[0].t]).sort(), [['mem:odpojeny', 'Hostův'], ['shared:Q', 'Borisův'], ['shared:Q', 'Z druhého okna']]);
await swap('drive:R');
eq('… another project in its place: theirs are left alone', records().map((r) => r.project), ['shared:Q', 'shared:Q']);
place = 'shared:Q';
await swap('shared:Q');
write(message(), 'Hostův');
place = 'local:C:/kopie';
keeper.check();
eq('… „Uložit jako“ the same', records().map((r) => r.project).sort(), ['local:C:/kopie', 'shared:Q', 'shared:Q']);
data.clear();
eq('its record erased under the window: written again', [keeper.safe(), records().length], [true, 1]);
// The place already another one when the window is told to leave
place = 'shared:Q';
await swap('shared:Q');
write(message(), 'Psáno ke Q');
keeper.leave(true);
place = 'mem:jiny';
keeper.check();
eq('the place changes before the project is replaced: the text stays by its own', records().filter((r) => r.d.chat?.t === 'Psáno ke Q').map((r) => r.project), ['shared:Q']);
empty();
hub.crash('druhe');
hub.crash(win);
data.clear();
// Sharing began, later ended on another device while the project was closed here
own = true;
other.slot('drive:F', 'anna').save({ chat: { t: 'K souboru' } });
hub.crash('other');
place = 'shared:F1';
file = 'drive:F';
await start();
eq('shared elsewhere meanwhile: found by its file', message().value, 'K souboru');
crash();
place = 'drive:F';
file = null;
await start();
eq('… sharing ended elsewhere: found too', [message().value, records().length], ['K souboru', 1]);
// Two texts of a file; sharing begins here and ends elsewhere
other.slot('drive:F', 'anna').save({ chat: { t: 'Čekající' } });
hub.crash('other');
await open();
await wait(5);
place = 'shared:F1';
file = 'drive:F';
keeper.check();
crash();
place = 'drive:F';
file = null;
await start();
const first = message().value;
write(message(), '');
await open();
await wait(5);
eq('two texts, shared here, ended elsewhere: both come back, one after the other', [first, message().value, records().length], ['K souboru', 'Čekající', 1]);
{
  const before = new Map(data);
  data.clear();
  const s = new UnsentStore({ storage: kv, locks: null, now });
  s.slot('drive:A1', 'boris').save({ chat: { t: 'Borisův' } });
  s.move('drive:A1', 'shared:S1');
  s.move('shared:S1', 'mem:okno');
  s.drop('mem:okno');
  eq('sharing of a project with a file ended in a window without it: the text goes back to the file', records().map((r) => r.project), ['drive:A1']);
  s.move('drive:A1', 'shared:S1');
  s.move('shared:S1', 'drive:A1');
  s.move('drive:A1', 'drive:G1');
  const got: string[] = [];
  const find = (at: string) => s.take(s.slot(at, 'boris'), () => true, () => (got.push(at), []), () => ({}));
  await find('drive:A1');
  await find('drive:G1');
  eq('… renamed after the sharing: found by the new place only', got, ['drive:G1']);
  data.clear();
  for (const [k, v] of before) data.set(k, v);
}
// An own project without a file: the copy takes only its own text, the end of the sharing all of them
place = 'shared:F2';
await swap('shared:F2');
write(message(), 'Vlastní');
other.slot('shared:F2', 'boris').save({ chat: { t: 'Borisův' } });
hub.crash('other');
place = 'mem:kopie';
keeper.check();
const copied = records().filter((r) => r.project === 'shared:F2').length;
place = 'shared:F2';
keeper.check();
place = 'mem:konec';
keeper.unshared('shared:F2');
eq('an own shared project without a file: made a copy, others’ texts stay; sharing ended, they go along', [copied, records().filter((r) => r.project === 'mem:konec').length], [1, 2]);
await swap('drive:F');
await until(() => message().value !== '');
empty();
for (const k of [...data.keys()]) data.delete(k);
await open();
await wait(5);
write(message(), 'K souboru');
said.length = 0;
// Opened again with the field free
other.slot('drive:F', 'anna').save({ chat: { t: 'Druhý' } });
hub.crash('other');
await open();
await wait(5);
await open();
await wait(5);
eq('what waits is told once, not with every return to the project', said.splice(0), ['waiting neodeslaná zpráva v chatu']);
write(message(), '');
await open();
eq('the same project opened again, its field free now: the waiting text is there', [message().value, records().length], ['Druhý', 1]);
empty();
said.length = 0;
// At start the account is only supposed
write(message(), 'Anny');
account = null;
keeper.check();
await wait(5);
eq('the supposed account is not signed in after all: its text is not shown', [message().value, records().map((r) => r.owner)], ['', ['anna']]);
account = 'anna';
keeper.check();
await until(() => message().value !== '');
empty();
said.length = 0;

// An item of another scene than the one shown
other.slot('drive:F', 'anna').save({ 'item:s2': { t: 'Sníh' } });
hub.crash('other');
await open();
await until(() => bd.unsent);
eq('an item of another scene: not in the field of the one shown, kept', [item().value, bd.drafts(), records().length], ['', [['s2', { t: 'Sníh' }]], 1]);
empty();

// ---- not forever, nothing broken taken
data.clear();
data.set('aidraft.other', 'x');
data.set(`${UNSENT_PREFIX}vadny`, '{"v":1');
other.slot('drive:stary', 'anna').save({ chat: { t: 'Starý' } });
clock += UNSENT_KEEP_MS - 1000;
other.slot('drive:novy', 'anna').save({ chat: { t: 'Nový' } });
keeper.sweep();
eq('before its time: only the broken one goes', [data.size, data.has(`${UNSENT_PREFIX}vadny`)], [3, false]);
clock += 2000;
keeper.sweep();
eq('half a year untouched: gone; the newer one and other data stay', [data.size, data.has('aidraft.other'), [...data.values()].some((v) => v.includes('Starý'))], [2, true, false]);
data.clear();
other.slot('drive:Z', 'anna').save({ chat: { t: 'Čeká' } });
hub.crash('other');
place = 'drive:Z';
await start();
empty();
write(message(), 'Moje');
other.slot('drive:Z', 'anna').save({ chat: { t: 'Čeká' } });
hub.crash('other');
clock += UNSENT_KEEP_MS - 1000;
await swap('drive:Z');
await wait(5);
clock += 2000;
keeper.sweep();
eq('the project opened meanwhile: what waits stays', records().map((r) => r.d.chat.t).sort(), ['Moje', 'Čeká'].sort());
eq('its lock is named by the record', unsentLock('x'), 'aidraft:unsent:x');

// main.ts can't run here
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const at = (from: string, len = 900) => main.slice(main.indexOf(from), main.indexOf(from) + len);
  const load = at('function loadProject(', 6000);
  eq('main.ts: wired', [
    at('const unsentTexts = (leaving = false)').includes('unsentKeeper?.safe(leaving) ? unsentNames({ comment: false, message: false, item: false, task: false, forms: writtenForms() }) : writtenTexts();'),
    main.includes('new Agreed(document, { unsent: () => unsentTexts(true), ask })'),
    load.indexOf('if (!same) unsentKeeper?.leave(true);') > 0 && load.indexOf('if (!same) unsentKeeper?.leave(true);') < load.indexOf('cloud.noteLoaded(p);'),
    load.includes('setTimeout(() => state.project === p && unsentKeeper?.loaded(), 0);'),
    /lostTexts = unsentTexts\(\)[^\n]*\n    unsentKeeper\?\.leave\(\);[^\n]*\n    finishEditing\(\);/.test(main),
    main.includes('  accountTold = true;\n  unsentKeeper?.accountChanged();'),
    at('function updateTitle()', 1800).includes('unsentKeeper?.check();'),
    at('async function movePlace(', 300).includes('if (to) unsentKeeper?.moved(from, to);'),
    main.includes('unsentKeeper?.sweep();'),
    at('function keepGoneDrafts()', 200).includes('unsentKeeper?.gone(goneDrafts((key) => !remoteGone.has(key) || draftItemThere(key)));'),
    at('unsentKeeper = new UnsentKeeper({').includes("const pid = state.project.share?.pid ?? (store.locKey ? null : cloud.shownGuestPid);\n    if (pid) return `shared:${pid}`;\n    return store.locKey ?? (writer.showingSample && !state.dirty ? null : `mem:${writer.id}`);"),
    at('unsentKeeper = new UnsentKeeper({').includes('if (attempts.midSwitch()) return undefined;'),
    main.includes("const g = notices.shown?.gone;\n  if (!g) return;\n  textSettled(g.field);"),
    main.includes('if (cloud.copyOwner || unsentKeeper?.safe()) return true;'),
    sticky({ text: '', conflicts: 0, copies: 0, gone: { field: 'chat', text: '', note: false } }),
  ], Array(15).fill(true));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
