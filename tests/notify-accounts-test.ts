// #594 (D-210): accounts taking turns on one device – each has its own read marks, mutes and notifications opened
// one by one. A table: who is signed in (nobody, A, B, A again) × the network (there, none, back later) × what A did
// (read all, opened one, muted) × one or two windows; no mark of one account ever gets into the other's document.
// Then what the table does not have: no account yet, signed out, a request running over the change of accounts, a
// refused account, a file of this device, the marks kept by the version before.
import './offline-setup';
import { ACCOUNT_KEY, keyOf, MADE_BY_KEY, NOBODY, NOTIFY_PREFIX, NotifyStore, OPENED_KEY, PENDING_KEY, PUSH_DELAY_MS, RETRY_MS, STATE_KEY, type Clock } from '../src/cloud/notifysync';
import { baseline, isUnread, type Notif, type NotifyState, type ProjState } from '../src/notify';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const mem = new Map<string, string>();
/** The room in the storage (characters). */
let quota = Infinity;
(globalThis as unknown as Record<string, unknown>).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    const size = [...mem].reduce((n, [a, b]) => n + (a === k ? 0 : a.length + b.length), k.length + v.length);
    if (size > quota) throw new Error('QuotaExceededError');
    mem.set(k, String(v));
  },
  removeItem: (k: string) => void mem.delete(k) };
const turn0 = () => new Promise((r) => setTimeout(r, 0));

/** A device: its windows (each its own store and account), the clock, the server, the `storage` events. */
class Device {
  now = 1_000_000;
  timers: { at: number; fn: () => void; w: number }[] = [];
  online = true;
  denied = new Set<string>();
  docs: Record<string, NotifyState> = {};
  users: (string | null)[] = [];
  stores: NotifyStore[] = [];
  drawn: number[] = [];
  /** Requests wait for these. */
  gate: Promise<void> | null = null;
  saveGate: Promise<void> | null = null;
  constructor() {
    mem.clear();
  }
  open(uid: string | null): number {
    const w = this.stores.length;
    this.users.push(uid);
    this.drawn.push(0);
    const clock: Clock = {
      now: () => this.now,
      later: (fn, ms) => {
        const t = { at: this.now + ms, fn, w };
        this.timers.push(t);
        return t;
      },
      cancel: (h) => void (this.timers = this.timers.filter((t) => t !== h)),
    };
    const answer = (uid: string) => {
      if (this.denied.has(uid)) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      if (!this.online) throw Object.assign(new Error('offline'), { code: 'unavailable' });
    };
    this.stores.push(
      new NotifyStore(
        {
          user: () => (this.users[w] ? { uid: this.users[w]! } : null),
          load: async (u) => {
            await this.gate;
            answer(u);
            return JSON.parse(JSON.stringify(this.docs[u] ?? null));
          },
          save: async (u, p) => {
            const copy = JSON.parse(JSON.stringify(p)) as NotifyState;
            await this.saveGate;
            answer(u);
            this.docs[u] = copy;
          },
        },
        () => void this.drawn[w]++,
        clock,
      ),
    );
    return w;
  }
  /** The window does something; the others get its `storage` events after it. */
  async in(w: number, f: (s: NotifyStore) => unknown) {
    const was = new Map(mem);
    await f(this.stores[w]);
    await turn0();
    const is = new Map(mem);
    for (const k of new Set([...was.keys(), ...is.keys()])) if (was.get(k) !== is.get(k) && k.startsWith(NOTIFY_PREFIX)) this.stores.forEach((s, i) => i !== w && s.reloadLocal(k));
  }
  /** Minutes go by in every window: the timers, the minute's tick. */
  async pass(ms: number) {
    for (const end = this.now + ms; this.now < end; ) {
      this.now += 60_000;
      const due = this.timers.filter((t) => t.at <= this.now);
      this.timers = this.timers.filter((t) => t.at > this.now);
      for (let w = 0; w < this.stores.length; w++)
        await this.in(w, async (s) => {
          for (const t of due.filter((x) => x.w === w)) t.fn();
          await s.tick();
        });
    }
  }
}

const K = 'p:film';
const notif = (id: string, at: number) => ({ id, at, kind: 'chat', who: 'Petr', text: id, target: { k: 'chat', id } }) as unknown as Notif;
const msgs = [notif('c:1', 200), notif('c:2', 300)];
/** What the person at the window sees: how many are unread, the mute. */
const sees = (s: NotifyStore) => [msgs.filter((n) => isUnread(n, s.get(K), s.opened)).length, s.get(K)?.m];
const NEW = [2, 'all'];
const real = (r: number, m: ProjState['m'], t: number): ProjState => ({ r, m, t });

const did = {
  'read all': { act: (s: NotifyStore, t: number) => s.set(K, real(400, 'all', t)), seen: [0, 'all'], doc: { r: 400, m: 'all' } },
  'opened one': { act: (s: NotifyStore) => s.markOpened('c:2'), seen: [1, 'all'], doc: null },
  muted: { act: (s: NotifyStore, t: number) => s.set(K, real(100, 'none', t)), seen: [2, 'none'], doc: { r: 100, m: 'none' } },
} as const;

for (const [what, a] of Object.entries(did))
  for (const net of ['there', 'none', 'back later'] as const)
    for (const windows of [1, 2]) {
      const name = `A ${what}, network ${net}, ${windows} window${windows > 1 ? 's' : ''}`;
      const d = new Device();
      const all = Array.from({ length: windows }, () => d.open('A'));
      d.online = net === 'there';
      await d.in(0, (s) => s.ensure(K, baseline(100)));
      eq(`${name}: A sees both new`, all.map((w) => sees(d.stores[w])), all.map(() => NEW));
      await d.in(0, (s) => a.act(s, d.now));
      eq(`${name}: … then what A did, in every window`, all.map((w) => sees(d.stores[w])), all.map(() => a.seen));
      if (net === 'there') await d.pass(3 * PUSH_DELAY_MS);
      // Signed out: as with one account until now.
      for (const w of all) d.users[w] = null;
      eq(`${name}: signed out – unchanged`, all.map((w) => sees(d.stores[w])), all.map(() => a.seen));
      // B signs in; the second window learns it a moment later and A still does something there.
      if (windows > 1) d.users[1] = 'A';
      d.users[0] = 'B';
      eq(`${name}: B at once – nothing of A`, [sees(d.stores[0]), d.stores[0].opened.size, Object.keys(d.stores[0].state)], [NEW, 0, [K]]);
      if (windows > 1) {
        await d.in(1, (s) => s.set('p:late', real(1, 'mine', d.now)));
        await d.in(1, (s) => s.markOpened('c:late'));
        eq(`${name}: A’s window meanwhile – A’s own, B’s without it`, [sees(d.stores[1]), d.stores[0].get('p:late'), d.stores[0].opened.size], [a.seen, undefined, 0]);
        d.users[1] = 'B';
        eq(`${name}: … then B there too`, [sees(d.stores[1]), d.stores[1].get('p:late')], [NEW, undefined]);
      }
      await d.in(0, (s) => s.set('p:ofB', real(5, 'mine', d.now)));
      await d.in(0, (s) => s.markOpened('c:1'));
      await d.pass(3 * PUSH_DELAY_MS);
      eq(`${name}: B after a while – only B’s own`, all.map((w) => [sees(d.stores[w]), d.stores[w].get('p:ofB')?.m]), all.map(() => [[1, 'all'], 'mine']));
      if (net === 'back later') d.online = true;
      await d.pass(RETRY_MS + 3 * PUSH_DELAY_MS);
      eq(`${name}: B’s document`, Object.keys(d.docs.B ?? {}), net === 'none' ? [] : ['p:ofB']);
      // The app restarted under B: the same.
      const again = d.open('B');
      eq(`${name}: B after a restart`, [sees(d.stores[again]), d.stores[again].get('p:ofB')?.m], [[1, 'all'], 'mine']);
      // A comes back.
      d.users = d.users.map(() => 'A');
      eq(`${name}: A again – everything as A left it, nothing of B`, d.stores.map((s) => [sees(s), s.opened.has('c:1'), s.get('p:ofB')]), d.stores.map(() => [a.seen, false, undefined]));
      await d.pass(RETRY_MS + 3 * PUSH_DELAY_MS);
      const doc = d.docs.A?.[K];
      eq(`${name}: A’s document`, [doc ? { r: doc.r, m: doc.m } : null, d.docs.A?.['p:late']?.m, d.docs.A?.['p:ofB']], net === 'none' ? [null, undefined, undefined] : [a.doc, windows > 1 ? 'mine' : undefined, undefined]);
      eq(`${name}: B’s document still only B’s`, Object.keys(d.docs.B ?? {}), net === 'none' ? [] : ['p:ofB']);
      if (net === 'none') {
        // Nothing not uploaded was lost: the network at last.
        d.online = true;
        await d.pass(RETRY_MS + 3 * PUSH_DELAY_MS);
        const late = d.docs.A?.[K];
        eq(`${name}: … uploaded once the network is there`, late ? { r: late.r, m: late.m } : null, a.doc);
      }
    }

// ---- no account yet: kept on the device, then the first account's; the second one's never
{
  const d = new Device();
  const w = d.open(null);
  const s = d.stores[w];
  s.set(K, real(400, 'none', d.now));
  s.markOpened('c:9');
  s.hold(12_000);
  const turn = s.turn;
  d.users[w] = 'A';
  eq('nobody, then A: A’s from now on, the same reader', [s.get(K)?.m, s.opened.has('c:9'), s.turn === turn, localStorage.getItem(keyOf(STATE_KEY, NOBODY)), localStorage.getItem(ACCOUNT_KEY)], ['none', true, true, null, 'A']);
  await s.flush();
  eq('… nothing uploaded within the time for „Vrátit“', d.docs.A, undefined);
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… uploaded', d.docs.A?.[K]?.m, 'none');
  d.users[w] = 'B';
  eq('… then B: another reader, nothing of it', [s.turn === turn, s.get(K), s.opened.size], [false, undefined, 0]);
  // Two windows without an account: A signs in in one, the other goes with it.
  const e = new Device();
  e.open(null);
  e.open(null);
  await e.in(1, (x) => x.set(K, real(400, 'mine', e.now)));
  await e.in(0, (x) => ((e.users[0] = 'A'), x.settle()));
  eq('nobody in two windows: A signs in in one', [e.stores[0].get(K)?.m, e.stores[1].get(K)?.m], ['mine', 'mine']);
  await e.in(0, (x) => ((e.users[0] = 'B'), x.settle()));
  eq('… then B: the signed-out window goes with it', [e.stores[1].get(K), e.drawn[1] > 0], [undefined, true]);
  await e.in(1, (x) => x.set('p:out', real(1, 'none', e.now)));
  await e.pass(3 * PUSH_DELAY_MS);
  eq('… nothing of A or nobody in B’s document but what was done after B', Object.keys(e.docs.B ?? {}), ['p:out']);
}

// ---- signed out after A: a change waits for A
{
  const d = new Device();
  const w = d.open('A');
  const s = d.stores[w];
  await d.pass(PUSH_DELAY_MS);
  d.users[w] = null;
  s.set(K, real(400, 'none', d.now));
  await d.pass(3 * PUSH_DELAY_MS);
  d.users[w] = 'B';
  await d.pass(3 * PUSH_DELAY_MS);
  eq('changed after A signed out: not B’s', [s.get(K), d.docs.B], [undefined, undefined]);
  d.users[w] = 'A';
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… A’s once A is back', [s.get(K)?.m, d.docs.A?.[K]?.m], ['none', 'none']);
}

// ---- a request running while the account changes
for (const when of ['reading', 'uploading', 'saving'] as const)
  for (const next of ['B', null]) {
    const name = `${when} A’s document while ${next ?? 'nobody'} takes over`;
    const d = new Device();
    d.docs.A = { 'p:server': real(9, 'mine', 9) };
    const w = d.open('A');
    const s = d.stores[w];
    if (when !== 'reading') {
      await d.pass(PUSH_DELAY_MS);
      s.set(K, real(400, 'none', d.now));
      d.now += PUSH_DELAY_MS;
    }
    let go = () => undefined as void;
    d[when === 'saving' ? 'saveGate' : 'gate'] = new Promise<void>((r) => (go = r));
    const running = s.tick();
    if (when === 'saving') await turn0();
    d.users[w] = next;
    s.settle();
    go();
    d.gate = d.saveGate = null;
    await running;
    await turn0();
    if (next) eq(`${name}: B has nothing of it`, [s.get('p:server'), s.get(K), localStorage.getItem(keyOf(PENDING_KEY, 'B'))], [undefined, undefined, null]);
    await d.pass(3 * PUSH_DELAY_MS);
    eq(`${name}: B’s document`, d.docs.B, undefined);
    eq(`${name}: A’s change still waits`, localStorage.getItem(keyOf(PENDING_KEY, 'A')), when === 'reading' ? null : '1');
    d.users[w] = 'A';
    await d.pass(3 * PUSH_DELAY_MS);
    eq(`${name}: A again`, [s.get('p:server')?.m, d.docs.A[K]?.m], ['mine', when === 'reading' ? undefined : 'none']);
  }

// A refusal after the account left says nothing about the one signed in now, nor about its return.
{
  const d = new Device();
  const w = d.open('A');
  const s = d.stores[w];
  d.denied.add('A');
  await s.tick();
  eq('A refused: off', s.disabled, true);
  d.users[w] = 'B';
  s.set(K, real(400, 'all', d.now));
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… B is synchronised', [s.disabled, d.docs.B?.[K]?.r], [false, 400]);
  d.denied.clear();
  d.users[w] = 'A';
  await d.pass(PUSH_DELAY_MS);
  let go = () => undefined as void;
  d.gate = new Promise<void>((r) => (go = r));
  d.denied.add('A');
  const running = s.tick(true).then(() => s.flush());
  d.users[w] = null;
  go();
  d.gate = null;
  await running;
  eq('refused because signed out meanwhile: not off', s.disabled, false);
}

// ---- a file of this device: its state is the device's, a mark never goes into another account's document
{
  const d = new Device();
  const w = d.open('A');
  const s = d.stores[w];
  s.set('l:here', real(400, 'none', 50));
  d.users[w] = 'B';
  eq('a file of this device: B sees the device’s state', s.get('l:here')?.m, 'none');
  s.carry('l:here', 'p:id', false);
  s.carry('l:here', 's:shared', true);
  eq('… it gets an id or is shared under B: A’s mark stays at the file', [s.get('p:id'), s.get('s:shared')], [undefined, undefined]);
  s.carry('l:here', 'l:there', true);
  s.carry('l:there', 'p:id', false);
  eq('… also after it was renamed', [s.get('l:there')?.m, s.get('p:id')], ['none', undefined]);
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… nothing in B’s document', d.docs.B, undefined);
  s.set('l:here', { ...s.get('l:here')!, m: 'mine', t: 60 });
  s.carry('l:here', 'p:id', false);
  eq('… B only muted it: A’s reading still never goes to B’s document', [s.get('l:here')?.m, s.get('p:id')], ['mine', undefined]);
  s.set('l:ofB', real(500, 'mine', 60));
  s.carry('l:ofB', 'p:ofB', false);
  eq('… a file only B marked goes along', s.get('p:ofB')?.m, 'mine');
  s.drop('l:there');
  s.ensure('l:there', baseline(70));
  s.carry('l:there', 'p:new', false);
  eq('a new project at the place of the old one: its baseline goes along', s.get('p:new'), baseline(70));
  d.users[w] = 'A';
  s.carry('l:here', 'p:id', false);
  s.carry('l:ofB', 'p:id', false);
  eq('… and B’s choice never to A', s.get('p:id'), undefined);
}
// A's file renamed by B to a place where a mark of B's is left: one mark of both – nobody's document.
{
  const d = new Device();
  const w = d.open('B');
  const s = d.stores[w];
  s.set('l:new', real(9, 'none', 60));
  d.users[w] = 'A';
  s.set('l:old', real(400, 'all', 50));
  d.users[w] = 'B';
  s.carry('l:old', 'l:new', true);
  s.carry('l:new', 'p:id', false);
  d.users[w] = 'A';
  s.carry('l:new', 'p:id', false);
  eq('a mark merged of A’s and B’s: in neither’s document', [s.get('l:new'), s.get('p:id')], [real(400, 'none', 60), undefined]);
}
// Marked before any account: the first account's, as the other marks.
{
  const d = new Device();
  const w = d.open(null);
  const s = d.stores[w];
  s.set('l:x', real(400, 'none', 50));
  d.users[w] = 'A';
  s.settle();
  d.users[w] = 'B';
  s.carry('l:x', 'p:id', false);
  eq('a file marked by nobody, then A, then B: not B’s', s.get('p:id'), undefined);
  d.users[w] = 'A';
  s.carry('l:x', 'p:id', false);
  eq('… A’s', s.get('p:id')?.m, 'none');
}

// ---- what is the device's never holds an account's marks (the next start would give them to the last account)
{
  const d = new Device();
  const s = d.stores[d.open('A')];
  s.set(K, real(400, 'none', d.now));
  s.ensure('p:next', baseline(5));
  s.set('l:x', real(1, 'all', 5));
  d.users[0] = 'B';
  s.settle();
  const again = d.stores[d.open('B')];
  await d.pass(3 * PUSH_DELAY_MS);
  eq('A marked, opened another project; B after a restart', [Object.keys(JSON.parse(localStorage.getItem(STATE_KEY)!) as object).sort(), again.get(K), d.docs.B], [['l:x', 'p:next'], undefined, undefined]);
}

// ---- the same project marked by both, B's document from another device, the network back later
{
  const d = new Device();
  d.docs.B = { [K]: real(50, 'mine', 9) };
  const w = d.open('A');
  const s = d.stores[w];
  s.set(K, real(400, 'none', d.now));
  d.online = false;
  d.users[w] = 'B';
  s.ensure(K, baseline(100));
  await d.pass(PUSH_DELAY_MS);
  eq('B offline, marks only on the server: the baseline', s.get(K), baseline(100));
  d.online = true;
  await d.pass(RETRY_MS);
  eq('… B’s own once there', [s.get(K), d.docs.B[K]], [real(50, 'mine', 9), real(50, 'mine', 9)]);
  s.set(K, real(200, 'all', d.now));
  await d.pass(3 * PUSH_DELAY_MS);
  d.users[w] = 'A';
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… each its own of the same project', [s.get(K)?.r, d.docs.A[K].r, d.docs.A[K].m, d.docs.B[K].r, d.docs.B[K].m], [400, 400, 'none', 200, 'all']);
}

// ---- a window asleep since before any account; meanwhile A, then B signed in elsewhere
{
  const d = new Device();
  d.open(null);
  d.open(null);
  await d.in(1, (x) => x.set(K, real(400, 'none', d.now)));
  d.users[0] = 'A';
  d.stores[0].settle();
  d.users[0] = 'B';
  d.stores[0].settle();
  d.stores[1].reloadLocal(ACCOUNT_KEY);
  d.users[1] = 'B';
  await d.pass(3 * PUSH_DELAY_MS);
  eq('a window asleep over A and B: the marks went to A, never to B', [d.stores[1].get(K), d.docs.B, JSON.parse(localStorage.getItem(keyOf(STATE_KEY, 'A')) ?? '{}')[K]?.m], [undefined, undefined, 'none']);
}

// ---- the storage full: until the app closes nothing is lost, also over a change of accounts
{
  const d = new Device();
  const w = d.open('A');
  const s = d.stores[w];
  s.ensure(K, baseline(100));
  quota = 0;
  s.set(K, real(400, 'none', d.now));
  s.markOpened('c:1');
  d.users[w] = 'B';
  eq('full storage: B has nothing of A', [sees(s), s.opened.size], [NEW, 0]);
  d.users[w] = 'A';
  eq('… A’s still there after B', [s.get(K)?.m, s.opened.has('c:1')], ['none', true]);
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… and uploaded', d.docs.A?.[K]?.m, 'none');
  // Room again: another window stores its own – both are kept.
  quota = Infinity;
  const key = keyOf(OPENED_KEY, 'A');
  mem.set(key, '["c:other"]');
  s.reloadLocal(key);
  eq('… room again: with what another window stored', [[...s.opened].sort(), JSON.parse(mem.get(key)!).sort()], [['c:1', 'c:other'], ['c:1', 'c:other']]);
  mem.set(STATE_KEY, JSON.stringify({ 'p:x': baseline(3) }));
  mem.set(keyOf(STATE_KEY, 'A'), JSON.stringify({ 'p:y': real(1, 'all', 3) }));
  s.reloadLocal(keyOf(STATE_KEY, 'A'));
  eq('… the marks too', Object.keys(JSON.parse(mem.get(keyOf(STATE_KEY, 'A'))!) as object).sort(), [K, 'p:y']);
  s.set(K, real(500, 'none', d.now));
  s.markOpened('c:2');
  s.set('l:x', real(1, 'all', 5));
  d.users[w] = 'B';
  s.settle();
  d.users[w] = null;
  s.settle();
}

// ---- whose a file's mark is, refused by a full storage: written with what another window stored
{
  const d = new Device();
  const w = d.open('A');
  const s = d.stores[w];
  s.settle();
  quota = 0;
  s.set('l:x', real(400, 'none', 50));
  s.set('l:both', real(400, 'none', 50));
  quota = Infinity;
  mem.set(STATE_KEY, JSON.stringify({ 'l:y': real(1, 'none', 60), 'l:both': real(1, 'none', 60) }));
  mem.set(MADE_BY_KEY, JSON.stringify({ 'l:y': 'A', 'l:both': 'B' }));
  s.reloadLocal(STATE_KEY);
  s.reloadLocal(MADE_BY_KEY);
  eq('a refused write: all authors stored', Object.entries(JSON.parse(mem.get(MADE_BY_KEY)!) as object).sort(), [['l:both', '*'], ['l:x', 'A'], ['l:y', 'A']]);
  d.users[w] = 'B';
  for (const k of ['l:x', 'l:y', 'l:both']) s.carry(k, `p:${k.slice(2)}`, false);
  eq('… nothing of A for B’s document', ['p:x', 'p:y', 'p:both'].map((k) => s.get(k)), [undefined, undefined, undefined]);
}

// The author of one file's mark was never stored (refused, the app closed): nobody's document.
{
  const d = new Device();
  mem.set(ACCOUNT_KEY, 'B');
  mem.set(STATE_KEY, JSON.stringify({ 'l:x': real(400, 'none', 50), 'l:y': real(1, 'none', 60) }));
  mem.set(MADE_BY_KEY, JSON.stringify({ 'l:y': 'B' }));
  const s = d.stores[d.open('B')];
  s.carry('l:x', 'p:x', false);
  s.carry('l:y', 'p:y', false);
  eq('an unknown author: the state stays at the file, never in a document', [s.get('l:x')?.m, s.get('p:x'), s.get('p:y')?.m], ['none', undefined, 'none']);
}

// ---- the marks kept by the version before: the last account's
{
  const old = (uid: string | null, room = Infinity) => {
    const d = new Device();
    localStorage.setItem(STATE_KEY, JSON.stringify({ [K]: real(400, 'none', 5), 'l:x': real(1, 'mine', 5), 'p:seen': baseline(7) }));
    localStorage.setItem(OPENED_KEY, '["c:1"]');
    localStorage.setItem(PENDING_KEY, '1');
    if (uid) localStorage.setItem(ACCOUNT_KEY, uid);
    quota = [...mem].reduce((n, [a, b]) => n + a.length + b.length, 0) + room;
    return d;
  };
  let d = old('A');
  let s = d.stores[d.open('B')];
  eq('kept by the version before, B signs in first: nothing of A', [s.get(K), s.opened.size, s.get('l:x')?.m, s.get('p:seen')?.r], [undefined, 0, 'mine', 7]);
  s.carry('l:x', 'p:id', false);
  eq('… nor from a file of this device', s.get('p:id'), undefined);
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… B’s document', d.docs.B, undefined);
  d.users[0] = 'A';
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… A has them, uploaded', [s.get(K)?.m, s.opened.has('c:1'), d.docs.A?.[K]?.m], ['none', true, 'none']);
  eq('… the old keys are gone', [localStorage.getItem(OPENED_KEY), localStorage.getItem(PENDING_KEY), Object.keys(JSON.parse(localStorage.getItem(STATE_KEY)!) as object).sort()], [null, null, ['l:x', 'p:seen']]);
  d = old(null);
  s = d.stores[d.open(null)];
  eq('… by no account: still there, then the first account’s', [s.get(K)?.m, ((d.users[0] = 'A'), s.get(K)?.m), localStorage.getItem(MADE_BY_KEY)], ['none', 'none', '{"l:x":"A"}']);
  // Only a file of this device was marked (nothing for the account's document).
  d = new Device();
  localStorage.setItem(STATE_KEY, JSON.stringify({ 'l:x': real(400, 'none', 5) }));
  localStorage.setItem(ACCOUNT_KEY, 'A');
  s = d.stores[d.open('B')];
  s.carry('l:x', 'p:id', false);
  await d.pass(3 * PUSH_DELAY_MS);
  eq('… only a file was marked: nothing of it in B’s document', [s.get('l:x')?.m, s.get('p:id'), d.docs.B], ['none', undefined, undefined]);
  d.users[0] = 'A';
  s.carry('l:x', 'p:id', false);
  eq('… A’s goes along', s.get('p:id')?.m, 'none');
  // Hardly any room left: the marks take the place of the old ones (written twice, they would not fit).
  d = old('A', 90);
  d.open('A');
  s = d.stores[d.open('A')];
  eq('… in an almost full storage: nothing lost', [s.get(K)?.m, s.opened.has('c:1'), !!mem.get(keyOf(STATE_KEY, 'A')), mem.get(keyOf(PENDING_KEY, 'A'))], ['none', true, true, '1']);
  quota = Infinity;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
