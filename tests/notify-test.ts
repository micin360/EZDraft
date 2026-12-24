// The notification centre (#357, D-182): notifications derived from the project (chat, notes and replies, comments,
// tasks) – kinds for me, the tabs, unread and the bell by the mute, „all read“; the read marks per project merged
// (a baseline never wins, read-up-to never goes back, the later mute), and their synchronisation with the account:
// read once, uploads gathered (at most one per 60 s, only real changes, read-merge-write), permission-denied = the
// device's only without errors, offline = waits.
import './offline-setup';
import { consentKey, memoKey, notifyKeys, placeKey, projectIds, voicesKey } from '../src/projectkey';
import { newMessage, sendMessage } from '../src/chat';
import { ACCOUNT_KEY, keyOf, MADE_BY_KEY, NOBODY, NotifyStore, OPENED_KEY, PENDING_KEY, PULL_AGAIN_MS, PUSH_DELAY_MS, RETRY_MS, STATE_KEY, type Clock, type NotifyBackend } from '../src/cloud/notifysync';
import {
  badgeCount,
  baseline,
  cleanState,
  isPersonal,
  isUnread,
  mergeProj,
  mergeStates,
  notificationsOf,
  readAll,
  readUpTo,
  sameSync,
  syncPart,
  toPopUp,
  type NotifyState,
} from '../src/notify';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const project = (): Project => normalizeProject(JSON.parse(JSON.stringify(newProject([B('s1', 'scene', 'INT. BYT – NOC'), B('a1', 'action', 'Petr vejde.')]))));
const me = { n: 'Jana', u: 'uJ' };
const petr = { n: 'Petr', u: 'uP' };
const iso = (ms: number) => new Date(ms).toISOString();

// ---- derived notifications
const p = project();
sendMessage(p, newMessage(me, 'Moje zpráva', 1000, 'c1')!);
sendMessage(p, newMessage(petr, 'Obecná zpráva', 2000, 'c2')!);
sendMessage(p, newMessage(petr, 'Souhlas', 3000, 'c3', { id: 'c1', a: 'Jana', t: 'Moje zpráva' })!);
sendMessage(p, newMessage(petr, 'Ahoj @Jana, podívej', 4000, 'c4')!);
sendMessage(p, newMessage({ n: 'Jana', u: 'jinyUcet' }, 'Jiná Jana (jiný účet)', 4500, 'c5')!);
sendMessage(p, newMessage(petr, 'smazaná', 4600, 'c6')!);
p.chat!.find((m) => m.id === 'c6')!.del = true;
p.notes.push(
  { id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: '', text: 'Moje poznámka', author: 'Jana', created: iso(5000), draft: '', resolved: false, replies: [{ id: 'r1', author: 'Petr', text: 'Odpověď', created: iso(6000) }] },
  { id: 'n2', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: '', text: 'Petrova', author: 'Petr', created: iso(7000), draft: '', resolved: false, replies: [{ id: 'r2', author: 'Eva', text: 'Komentář', created: iso(8000) }, { id: 'r3', author: 'Jana', text: 'Já', created: iso(8500) }, { id: 'r4', author: 'Eva', text: 'Další', created: iso(9000) }] },
);
p.beatBoard.beats.push({ id: 'b1', title: 'K', text: '', color: '', laneId: '', start: 0, length: 1, comments: [{ id: 'k1', author: 'Eva', text: 'Pro @Jana', created: iso(10000) }] });
p.work = { statuses: [], marks: {}, tasks: [{ id: 't1', text: 'Přepsat', a: { n: 'Jana', u: 'uJ' }, created: iso(11000), by: 'Petr' }, { id: 't2', text: 'Hotový', done: true, a: { n: 'Jana' }, created: iso(11500), by: 'Petr' }, { id: 't3', text: 'Svůj', a: { n: 'Jana' }, created: iso(11600), by: 'Jana' }] };
const list = notificationsOf(p, me);
eq('kinds (newest first): nothing of mine, deleted out, a tasks given to me', list.map((n) => `${n.id}:${n.kind}`), [
  't:t1:task',
  'b:b1:k1:mention',
  'r:n2:r4:reply',
  'r:n2:r2:comment',
  'n:n2:note',
  'r:n1:r1:reply',
  'c:c5:chat',
  'c:c4:mention',
  'c:c3:reply',
  'c:c2:chat',
]);
eq('the tab „Zmínky a odpovědi“', list.filter(isPersonal).map((n) => n.id), ['t:t1', 'b:b1:k1', 'r:n2:r4', 'r:n1:r1', 'c:c4', 'c:c3']);
eq('targets', [list[0].target, list[1].target, list[5].target, list[7].target], [{ k: 'task', id: 't1' }, { k: 'beat', id: 'b1' }, { k: 'note', id: 'n1' }, { k: 'chat', id: 'c4' }]);
eq('without a name of mine: no mentions or replies told apart', notificationsOf(p, null).filter(isPersonal).length, 0);

// ---- unread, the bell, pop-ups, all read
{
  const s = { r: 3500, m: 'all' as const, t: 1 };
  const opened = new Set(['c:c4']);
  eq('unread: after the mark, not opened here', list.filter((n) => isUnread(n, s, opened)).length, 7);
  eq('the bell: all', badgeCount(list, s, opened), 7);
  eq('the bell: only mentions and replies', badgeCount(list, { ...s, m: 'mine' }, opened), 4);
  eq('the bell: muted', badgeCount(list, { ...s, m: 'none' }, opened), 0);
  eq('no state yet: nothing unread', badgeCount(list, undefined, opened), 0);
  const known = new Set(list.map((n) => n.id).filter((id) => id !== 'c:c3' && id !== 'b:b1:k1'));
  eq('pop-ups: the new personal unread ones', toPopUp(list, s, opened, known).map((n) => n.id), ['b:b1:k1']);
  eq('pop-ups: none when muted', toPopUp(list, { ...s, m: 'none' }, opened, known), []);
  const all = readAll(s, 20000);
  eq('all read: up to now, a changed state', [all.r, all.t, badgeCount(list, all, new Set())], [20000, 20000, 0]);
  eq('all read never moves the mark back', readAll({ r: 99999, m: 'mine', t: 5 }, 20000), { r: 99999, m: 'mine', t: 20000 });
  // A colleague's clock ahead: all read now does not read what comes later (the mark never goes past now).
  const ahead = readAll(s, 5000);
  eq('all read stops at now', [ahead.r, list.filter((n) => isUnread(n, ahead, new Set())).map((n) => n.id).length > 0], [5000, true]);
  // Read one by one: the mark moves over them while nothing unread is before (the other devices learn it).
  eq('read up to: over the opened ones from the oldest', readUpTo(list, { r: 3500, m: 'all', t: 1 }, new Set(['c:c4', 'c:c5']), 20000), 4500);
  eq('… not past an unread one', readUpTo(list, { r: 3500, m: 'all', t: 1 }, new Set(['c:c5']), 20000), null);
  eq('… nor past now', readUpTo(list, { r: 3500, m: 'all', t: 1 }, new Set(['c:c4', 'c:c5']), 4200), 4000);
  eq('… no state, no move', readUpTo(list, undefined, new Set(['c:c4']), 20000), null);
}

// ---- states
{
  // The keys (#591, projectkey.ts): one place for all that is kept per project.
  const withPid = { ...p, meta: { ...p.meta, pid: 'pid12345' } } as Project;
  const owned = { ...withPid, share: { pid: 'S', owner: 'o' } } as Project;
  const all = (x: Project, loc: string | null, guest: string | null = null) => {
    const ids = projectIds(x, loc, guest);
    return [notifyKeys(ids), memoKey(ids), voicesKey(ids), consentKey(ids), placeKey(ids)];
  };
  eq('keys: a file without an id', all(p, 'local:C:/x.aidraft'), [['l:local:C:/x.aidraft'], 'local:C:/x.aidraft', null, 'local:C:/x.aidraft', 'local:C:/x.aidraft']);
  eq('keys: a Drive file with an id', all(withPid, 'drive:F'), [['p:pid12345', 'd:F'], 'pid12345', 'pid12345', 'drive:F', 'drive:F']);
  eq('keys: the owner of a shared project', all(owned, 'drive:F'), [['s:S', 'p:pid12345', 'd:F'], 'pid12345', 'pid12345', 'share:S', 'drive:F']);
  eq('keys: its guest – the same notifications\' key, with and without an id', [all(p, null, 'S'), all(withPid, null, 'S')], [[['s:S'], 'share:S', 'share:S', 'share:S', 'share:S'], [['s:S', 'p:pid12345'], 'pid12345', 'pid12345', 'share:S', 'share:S']]);
  eq('keys: not saved, not shared = none; the consent never by the id (a copy has the same)', [all(p, null), all(withPid, null)[3]], [[[], null, null, null, null], null]);
  const a = { r: 10, m: 'all' as const, t: 5 };
  const b = { r: 7, m: 'none' as const, t: 9 };
  eq('merge: the later read mark, the later change’s mute', mergeProj(a, b), { r: 10, m: 'none', t: 9 });
  eq('a baseline never wins over a real state', [mergeProj(baseline(999), a), mergeProj(a, baseline(999))], [a, a]);
  eq('two baselines: the later mark', mergeProj(baseline(5), baseline(8)), { r: 8, m: 'all', t: 0 });
  const dirty = { 'p:1': { r: 1, m: 'xx', t: 2 }, 'bad key': { r: 1, m: 'all', t: 1 }, 'p:2': { r: -1, m: 'all', t: 1 }, __proto__: { r: 1 } };
  eq('a stored or downloaded state cleaned', cleanState(dirty), { 'p:1': { r: 1, m: 'all', t: 2 } });
  const many: NotifyState = {};
  for (let i = 0; i < 510; i++) many[`p:${i}`] = { r: 1, m: 'all', t: i + 1 };
  const kept = cleanState(many);
  eq('at most 500 projects (the latest changes)', [Object.keys(kept).length, !!kept['p:509'], !!kept['p:5']], [500, true, false]);
  const st: NotifyState = { 'p:1': { r: 1, m: 'all', t: 2 }, 'l:x': { r: 1, m: 'all', t: 2 }, 'p:2': baseline(5) };
  eq('only shared keys and real changes go to the account', Object.keys(syncPart(st)), ['p:1']);
  eq('same synchronised part', [sameSync(st, { 'p:1': { r: 1, m: 'all', t: 2 } }), sameSync(st, {})], [true, false]);
  eq('merging two states', mergeStates({ 'p:1': a }, { 'p:1': b, 'p:3': a }), { 'p:1': { r: 10, m: 'none', t: 9 }, 'p:3': a });
}

// ---- the store and the account's document
void (async () => {
  const forget = () => {
    for (const k of [STATE_KEY, OPENED_KEY, PENDING_KEY]) for (const who of [NOBODY, 'u1', 'u2', 'u9']) localStorage.removeItem(keyOf(k, who));
    for (const k of [STATE_KEY, ACCOUNT_KEY, MADE_BY_KEY]) localStorage.removeItem(k);
  };
  forget();
  let now = 1_000_000;
  const timers: { at: number; fn: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    later: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    cancel: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const run = async (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };
  let remote: unknown = { 'p:other': { r: 50, m: 'mine', t: 60 } };
  let loads = 0;
  let saves = 0;
  let deny = false;
  let offline = false;
  let user: { uid: string } | null = null;
  const backend: NotifyBackend = {
    user: () => user,
    load: async () => {
      if (deny) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      if (offline) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      loads++;
      return remote;
    },
    save: async (_uid, s) => {
      if (offline) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      saves++;
      remote = JSON.parse(JSON.stringify(s));
    },
  };
  let changes = 0;
  const store = new NotifyStore(backend, () => changes++, clock);
  store.ensure('p:a', baseline(100));
  store.set('p:a', { r: 200, m: 'all', t: now });
  await store.tick();
  eq('signed out: nothing read or written, kept on the device', [loads, saves, JSON.parse(localStorage.getItem(keyOf(STATE_KEY, NOBODY))!)['p:a'].r, localStorage.getItem(keyOf(PENDING_KEY, NOBODY))], [0, 0, 200, '1']);
  user = { uid: 'u1' };
  await store.tick();
  eq('signed in: the account read once and merged in', [loads, store.get('p:other')?.m, changes], [1, 'mine', 1]);
  await store.tick();
  eq('… not read again soon', loads, 1);
  await run(PUSH_DELAY_MS);
  eq('the device’s change uploaded after the delay (read-merge-write)', [saves, Object.keys(remote as object).sort(), localStorage.getItem(keyOf(PENDING_KEY, 'u1'))], [1, ['p:a', 'p:other'], null]);
  store.set('p:a', { r: 300, m: 'all', t: now });
  store.set('p:a', { r: 400, m: 'all', t: now });
  store.set('p:a', { r: 500, m: 'none', t: now });
  await run(PUSH_DELAY_MS / 2);
  eq('several changes: nothing yet', saves, 1);
  await run(PUSH_DELAY_MS / 2);
  eq('… one upload for them', [saves, (remote as NotifyState)['p:a']], [2, { r: 500, m: 'none', t: now - PUSH_DELAY_MS }]);
  store.set('l:file', { r: 1, m: 'all', t: now });
  await run(PUSH_DELAY_MS);
  eq('a file of this device only: nothing uploaded', saves, 2);
  // Another device marked more meanwhile: merged, never overwritten.
  remote = { ...(remote as object), 'p:a': { r: 900, m: 'all', t: now + 1 } };
  store.set('p:b', { r: 5, m: 'all', t: now });
  await run(PUSH_DELAY_MS);
  eq('another device’s newer marks kept', [(remote as NotifyState)['p:a'].r, store.get('p:a')?.r, !!(remote as NotifyState)['p:b']], [900, 900, true]);
  // Offline: waits, uploaded once back.
  offline = true;
  store.set('p:c', { r: 7, m: 'all', t: now });
  await run(PUSH_DELAY_MS);
  eq('offline: not uploaded, still pending', [!!(remote as NotifyState)['p:c'], localStorage.getItem(keyOf(PENDING_KEY, 'u1'))], [false, '1']);
  offline = false;
  await run(PUSH_DELAY_MS);
  eq('… not tried again before RETRY_MS', !!(remote as NotifyState)['p:c'], false);
  const loadsWaiting = loads;
  await store.tick(true);
  eq('… not even when asked (a failed try waits RETRY_MS)', loads, loadsWaiting);
  await run(RETRY_MS);
  eq('… uploaded once back', !!(remote as NotifyState)['p:c'], true);
  // Zpět of „all read“: nothing uploaded while it may still lower the mark (a merge never lowers it).
  const savedBefore = saves;
  store.set('p:a', { r: 5000, m: 'all', t: now });
  store.hold(12_000);
  await store.flush();
  eq('held: the window hidden uploads nothing', saves, savedBefore);
  store.undoTo('p:a', { r: 900, m: 'all', t: now + 1 });
  await run(PUSH_DELAY_MS);
  eq('… Zpět lowered the mark, uploaded', [saves, (remote as NotifyState)['p:a'].r], [savedBefore + 1, 900]);
  // The rules not published yet: the device's only, no error, no more tries.
  const store2 = new NotifyStore({ ...backend, user: () => ({ uid: 'u2' }) }, () => undefined, clock);
  deny = true;
  await store2.tick();
  store2.set('p:z', { r: 1, m: 'all', t: now });
  const before = loads;
  await run(PUSH_DELAY_MS * 3);
  await store2.tick(true);
  eq('permission-denied: off for the run, the device keeps the state', [store2.disabled, loads, store2.get('p:z')?.r], [true, before, 1]);
  deny = false;
  // The session renewing (unauthenticated): tried again later, not off.
  const store5 = new NotifyStore({ ...backend, user: () => ({ uid: 'u1' }), load: async () => Promise.reject(Object.assign(new Error('x'), { code: 'unauthenticated' })) }, () => undefined, clock);
  await store5.tick();
  eq('unauthenticated: not off for the run', store5.disabled, false);
  // A hidden window reads nothing after the first read (Spark reads are the project's).
  forget();
  let shown = false;
  let loads6 = 0;
  const store6 = new NotifyStore({ ...backend, user: () => ({ uid: 'u1' }), load: async () => (loads6++, {}) }, () => undefined, clock, () => shown);
  await store6.tick();
  await run(PULL_AGAIN_MS * 4);
  await store6.tick();
  eq('hidden: the account read once only', loads6, 1);
  shown = true;
  await store6.tick();
  eq('… shown again after 15 min: read', loads6, 2);
  // Another account on this device: the previous one's marks never go to it.
  forget();
  const remotes: Record<string, unknown> = { u1: {}, u9: { 'p:mine9': { r: 1, m: 'all', t: 2 } } };
  let who = 'u1';
  const b7: NotifyBackend = { user: () => ({ uid: who }), load: async (u) => remotes[u], save: async (u, st) => void (remotes[u] = JSON.parse(JSON.stringify(st))) };
  const store7 = new NotifyStore(b7, () => undefined, clock);
  await store7.tick();
  store7.set('p:secretA', { r: 10, m: 'none', t: now });
  store7.set('l:here', { r: 3, m: 'all', t: now });
  await run(PUSH_DELAY_MS);
  eq('account A uploads its marks', Object.keys(remotes.u1 as object), ['p:secretA']);
  let saves7 = 0;
  const save7 = b7.save;
  b7.save = async (u, st) => (saves7++, save7(u, st));
  store7.set('p:secretA', { ...store7.get('p:secretA')! });
  await run(PUSH_DELAY_MS);
  eq('the same marks again: read, nothing written', saves7, 0);
  who = 'u9';
  await store7.tick();
  store7.set('p:mine9', { r: 5, m: 'all', t: now });
  await run(PUSH_DELAY_MS);
  eq('account B: A’s marks don’t apply and are never uploaded to B', [store7.get('p:secretA'), Object.keys(remotes.u9 as object), store7.get('l:here')?.r, localStorage.getItem(ACCOUNT_KEY)], [undefined, ['p:mine9'], 3, 'u9']);
  // carry (#591): the project's key changed.
  {
    forget();
    const st = new NotifyStore({ ...backend, user: () => null }, () => undefined, clock);
    st.ensure('d:F', baseline(50));
    st.carry('d:F', 'p:x', false);
    eq('carry: a baseline goes along (still not a change of the user)', st.get('p:x'), baseline(50));
    st.set('d:F', { r: 80, m: 'none', t: 5 });
    st.carry('d:F', 'p:x', false);
    eq('carry: a real state wins over a baseline', st.get('p:x'), { r: 80, m: 'none', t: 5 });
    st.set('d:F', { r: 99, m: 'all', t: 9 });
    st.carry('d:F', 'p:x', false);
    eq('carry: a real state stays (an older key)', st.get('p:x'), { r: 80, m: 'none', t: 5 });
    st.carry('d:F', 'p:x', true);
    eq('carry: the same project until now – merged', st.get('p:x'), { r: 99, m: 'all', t: 9 });
    st.carry('d:none', 'p:x', true);
    eq('carry: nothing to carry – nothing changed', [st.get('p:x')?.r, st.get('d:none')], [99, undefined]);
  }
  // Opened one by one: on the device only.
  store.markOpened('c:x');
  eq('opened on this device', new NotifyStore(backend, () => undefined, clock).opened.has('c:x'), true);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
