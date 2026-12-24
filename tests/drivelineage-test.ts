// #641 (D-230): two or three devices saving a Drive project at nearly the same time – whatever the order of their
// reads and writes, both texts are on Drive and on every device in the end; also when a device ends right after
// its upload. A simulated Drive (as the real one was seen to behave: content and marks applied together, marks
// not named kept, the answer has everybody's earlier marks, versions grow by more than one, the revisions in no
// order) and the real delivery code, each device with its own rows.
import './offline-setup';
import { newProject, normalizeProject, type Project } from '../src/types';
import type { DriveIO } from '../src/store';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { currentAccount, db, getDoc, putDoc, setCurrentAccount } = await import('../src/local/db');
const { SyncQueue, syncQueue, NotReady } = await import('../src/local/syncqueue');
const { deliverDriveSnapshot, ProjectStore } = await import('../src/store');
const L = await import('../src/local/drivelineage');
const H = await import('../src/local/drivehistory');
const { connectivity } = await import('../src/local/connectivity');
const { viewConflict, placeLabel, isOverwritten, copySentence, OVERWRITTEN_WHERE } = await import('../src/conflicts');
void viewConflict;

let fails = 0;
let count = 0;
const eq = (name: string, a: unknown, b: unknown, quiet = false) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  count++;
  if (!ok) fails++;
  if (!ok || !quiet) console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
syncQueue.register('drive-save', async () => {
  throw new NotReady('test');
});

/** What the user was told (a dialog without the app around the store). */
const told: string[] = [];
(globalThis as unknown as { window: { alert: (m: string) => void } }).window.alert = (m) => void told.push(m);

// ------------------------------------------------------------------ the simulated Drive

interface Rev {
  id: string;
  content: string;
}
class Drive {
  props: Record<string, string> = {};
  revs: Rev[] = [];
  version = 10;
  calls: string[] = [];
  /** Revisions Drive doesn't list (purged, or not yet). */
  hidden = new Set<string>();
  constructor(content: string) {
    this.revs.push({ id: 'r0', content });
  }
  get content() {
    return this.revs[this.revs.length - 1].content;
  }
  write(content: string, props?: Record<string, string | null>) {
    this.revs.push({ id: `r${this.revs.length}`, content });
    this.version += 1 + (this.revs.length % 4);
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === null) delete this.props[k];
      else {
        if (new TextEncoder().encode(k + v).length > 124) throw new Error(`property too long: ${k}`);
        this.props[k] = v;
      }
    }
    if (Object.keys(this.props).length > 30) throw new Error('too many properties');
  }
  meta() {
    return { version: String(this.version), headRevisionId: this.revs[this.revs.length - 1].id, appProperties: { ...this.props } };
  }
  /** `gate` runs around every request (a scheduler, a crash). */
  io(gate: (what: string) => Promise<void> = async () => undefined): DriveIO & { copies: string[] } {
    const copies: string[] = [];
    const at = async <T>(what: string, fn: () => T): Promise<T> => {
      await gate(what);
      this.calls.push(what);
      return fn();
    };
    return {
      copies,
      version: () => at('version', () => String(this.version)),
      state: () => at('state', () => ({ version: String(this.version), rev: this.revs[this.revs.length - 1].id, props: { ...this.props } })),
      read: () => at('read', () => this.content),
      upload: (_id, c, props) =>
        at('upload', () => {
          this.write(c, props);
          return this.meta();
        }),
      revisions: () =>
        at('revisions', () =>
          this.revs
            .filter((r) => !this.hidden.has(r.content))
            .map((r) => ({ id: r.id, size: String(new TextEncoder().encode(r.content).length), modifiedTime: '2026-12-24T10:00:00.000Z' }))
            .reverse(),
        ),
      revision: (_id, rev) => at('revision', () => this.revs.find((r) => r.id === rev)!.content),
      open: () => at('open', () => ({ file: { name: 'P.aidraft.json', modifiedTime: '2026-12-24T10:00:00.000Z', ...this.meta() }, content: this.content, folderId: null })),
      copy: async (_n, c) => {
        copies.push(c);
        return { name: _n };
      },
    };
  }
}

// ------------------------------------------------------------------ devices

const file = (n: number) => `f641x${n}`;
let fileN = 0;
const base0 = (): Project => {
  const p = newProject([
    { id: 'b1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'b2', type: 'action', text: 'První věta.' },
    { id: 'b3', type: 'action', text: 'Druhá věta.' },
    { id: 'b4', type: 'action', text: 'Třetí věta.' },
  ]);
  p.meta.title = 'Souběh';
  return p;
};
let stamp = 1;
/** An edit: text added to an element; its own revision stamp, as a save makes it. */
const edit = (content: string, block: string, text: string) => {
  const p = normalizeProject(JSON.parse(content));
  const b = p.blocks.find((x) => x.id === block)!;
  b.text = `${b.text} ${text}`;
  p.rev = { ...(p.rev ?? {}), updatedAt: 1_700_000_000_000 + stamp++, version: (p.rev?.version ?? 0) + 1 };
  return JSON.stringify(p);
};
const textOf = (content: string | undefined, block?: string) => (content ? normalizeProject(JSON.parse(content)).blocks.filter((b) => !block || b.id === block).map((b) => b.text).join('\n') : '');

/**
 * A device = an account here: every row is per account (and so is the writer of the marks), which is what tells
 * two devices apart; the account signed in is switched to the device's right before its steps run.
 */
class Device {
  cur: string;
  dead = false;
  constructor(
    readonly uid: string,
    readonly drive: Drive,
    readonly id: string,
    readonly block: string,
  ) {
    this.cur = drive.content;
  }
  async open() {
    const s = { version: String(this.drive.version), content: this.drive.content };
    await putDoc({ key: `base:drive:${this.uid}:${this.id}`, content: s.content, version: s.version });
    await putDoc({ key: `cache:drive:${this.uid}:${this.id}`, content: s.content });
  }
  /** Types and saves: the device copy and the outbox, as the store does. */
  async type(text: string) {
    this.cur = edit(this.cur, this.block, text);
    await db.sync_queue.where('key').equals(this.id).and((i) => i.uid === this.uid).delete();
    await putDoc({ key: `cache:drive:${this.uid}:${this.id}`, content: this.cur });
    await db.sync_queue.add({ kind: 'drive-save', key: this.id, payload: this.cur, uid: this.uid, timestamp: Date.now(), attempts: 0 });
  }
  /** One delivery of the newest snapshot; false = to be tried again. */
  async deliver(io: DriveIO): Promise<boolean> {
    const mine = () => db.sync_queue.where('key').equals(this.id).and((i) => i.uid === this.uid).sortBy('seq');
    const items = await mine();
    const newest = items[items.length - 1];
    if (!newest) return true;
    try {
      await deliverDriveSnapshot(this.id, newest.payload as string, io, (_s, merged) => void (this.cur = JSON.stringify(merged)), { uid: this.uid, legacy: false });
      await db.sync_queue.bulkDelete(items.map((i) => i.seq!));
      return !(await mine()).length;
    } catch (e) {
      if (e instanceof Crash) throw e;
      last = e;
      return false;
    }
  }
  async settle(io: DriveIO) {
    for (let i = 0; i < 12; i++) if (await this.deliver(io)) return true;
    return false;
  }
}
let last: unknown;
class Crash extends Error {}

/**
 * Runs the devices' deliveries with their requests in the given order: every request waits until the schedule
 * names its device (when that one has none waiting, the next one in turn goes). One runs at a time, so the
 * account signed in is always the running device's.
 */
async function interleave(devices: Device[], order: number[], crash?: { device: number; after: string }): Promise<void> {
  const waiting: (null | (() => void))[] = devices.map(() => null);
  const done = devices.map(() => false);
  let pump: () => void = () => undefined;
  const turn = () => new Promise<void>((r) => (pump = r));
  const jobs = devices.map(async (d, i) => {
    let seenUpload = false;
    const gate = async (what: string) => {
      if (crash?.device === i && seenUpload) {
        d.dead = true;
        throw new Crash();
      }
      await new Promise<void>((r) => {
        waiting[i] = r;
        pump();
      });
      setCurrentAccount(d.uid);
      if (what === crash?.after) seenUpload = true;
    };
    const io = d.drive.io(gate);
    const upload = io.upload;
    // Ended right after Drive carried the upload out: nothing of the answer reaches the device.
    if (crash?.device === i)
      io.upload = async (...a) => {
        await upload(...a);
        d.dead = true;
        throw new Crash();
      };
    await gate('start');
    try {
      await d.settle(io);
    } catch (e) {
      if (!(e instanceof Crash)) throw e;
    }
    done[i] = true;
    pump();
  });
  let k = 0;
  while (done.some((x) => !x)) {
    if (!devices.every((_d, i) => done[i] || waiting[i])) {
      const t = turn();
      if (!devices.every((_d, i) => done[i] || waiting[i])) await t;
      continue;
    }
    const want = order[k++] ?? k % devices.length;
    let i = want;
    while (!waiting[i]) i = (i + 1) % devices.length;
    const go = waiting[i]!;
    waiting[i] = null;
    setCurrentAccount(devices[i].uid);
    go();
  }
  await Promise.all(jobs);
}

/** Every device looks at Drive once more, as at its next edit, and the ended ones start again. */
async function nextLook(devices: Device[]) {
  for (const d of devices) {
    setCurrentAccount(d.uid);
    d.dead = false;
    await d.settle(d.drive.io());
  }
  for (const [i, d] of devices.entries()) {
    setCurrentAccount(d.uid);
    await d.type(`po${i}`);
    await d.settle(d.drive.io());
  }
  for (const [i, d] of devices.entries()) {
    setCurrentAccount(d.uid);
    await d.type(`konec${i}`);
    await d.settle(d.drive.io());
  }
}

async function scenario(n: number, order: number[], o: { rounds?: number; same?: boolean; crash?: { device: number; after: string } } = {}) {
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const devices = Array.from({ length: n }, (_x, i) => new Device(`u${i}`, drive, id, o.same ? 'b2' : `b${i + 2}`));
  for (const d of devices) await d.open();
  const words: string[] = [];
  for (let r = 0; r < (o.rounds ?? 1); r++) {
    for (const [i, d] of devices.entries()) {
      const w = `SLOVO${i}${r}`;
      words.push(w);
      setCurrentAccount(d.uid);
      await d.type(w);
    }
    await interleave(devices, order, r ? undefined : o.crash);
  }
  return { drive, devices, words, id };
}
/** Words missing in a content (never = lost) and words there more than once. */
const missing = (words: string[], content: string | undefined) => words.filter((w) => !textOf(content).includes(w));
const twice = (words: string[], content: string) => words.filter((w) => textOf(content).split(w).length > 2);

// ------------------------------------------------------------------ all orders of two devices

/** Every order of `a` steps of the first and `b` of the second device. */
function* orders(a: number, b: number): Generator<number[]> {
  if (!a && !b) return yield [];
  if (a) for (const r of orders(a - 1, b)) yield [0, ...r];
  if (b) for (const r of orders(a, b - 1)) yield [1, ...r];
}
{
  // start, state, state, upload = one delivery with nothing else going on; the rest in turn.
  let runs = 0;
  let collided = 0;
  const bad: string[] = [];
  for (const o of orders(4, 4)) {
    const { drive, devices, words } = await scenario(2, o);
    runs++;
    if (drive.calls.includes('revision')) collided++;
    const queued = await db.sync_queue.where('key').equals(devices[0].id).count();
    // Right after both deliveries, without any further edit:
    if (missing(words, drive.content).length || twice(words, drive.content).length || queued) bad.push(`${o.join('')}: drive ${missing(words, drive.content)} twice ${twice(words, drive.content)} queued ${queued} ${String(last)}`);
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length || twice(words, d.cur).length) bad.push(`${o.join('')}: ${d.uid} lacks ${missing(words, d.cur)}`);
    if (missing(words, drive.content).length) bad.push(`${o.join('')}: later lost`);
  }
  eq('two devices, different paragraphs: every order of their requests – both texts on Drive and on both devices', bad.slice(0, 5), []);
  eq('… all orders ran, some of them did overwrite each other', [runs, collided > 5], [70, true]);
}
{
  const bad: string[] = [];
  let marks = 0;
  for (const o of orders(4, 4)) {
    const { drive, devices, words } = await scenario(2, o, { same: true });
    const p = normalizeProject(JSON.parse(drive.content));
    if (p.mergeConflicts?.length) marks++;
    if (missing(words, drive.content).length) bad.push(o.join(''));
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length) bad.push(`${o.join('')} ${d.uid}`);
  }
  eq('two devices, the same paragraph: both texts stay in every order (a usual conflict)', [bad, marks > 0], [[], true]);
}
{
  // Several saves in a row, each time overlapping otherwise.
  const bad: string[] = [];
  let i = 0;
  for (const o of orders(4, 4)) {
    if (i++ % 7) continue;
    const { drive, devices, words } = await scenario(2, o, { rounds: 4 });
    if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(o.join(''));
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length || twice(words, d.cur).length) bad.push(`${o.join('')} ${d.uid}`);
  }
  eq('two devices, four saves in a row each: nothing lost, nothing twice', bad, []);
}

// ------------------------------------------------------------------ three devices
/** A small repeatable random generator. */
function rnd(seed: number) {
  return () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
}
{
  const bad: string[] = [];
  let collided = 0;
  for (let s = 1; s <= 120; s++) {
    const r = rnd(s);
    const o = Array.from({ length: 30 }, () => Math.floor(r() * 3));
    const { drive, devices, words } = await scenario(3, o, { rounds: s % 3 ? 1 : 2 });
    if (drive.calls.includes('revision')) collided++;
    if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(`seed ${s}: ${missing(words, drive.content)} / ${twice(words, drive.content)}`);
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length) bad.push(`seed ${s} ${d.uid}: ${missing(words, d.cur)}`);
  }
  eq('three devices, 120 orders: all three texts on Drive and on every device', bad.slice(0, 5), []);
  eq('… many of them overwrote each other', collided > 20, true);
}
{
  // All three read, then all three upload: the worst case, in every order of the uploads.
  const bad: string[] = [];
  for (const u of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const { drive, words } = await scenario(3, [0, 1, 2, 0, 1, 2, 0, 1, 2, ...u]);
    if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(u.join(''));
  }
  eq('three devices read the same version and upload one after another: all texts, each once', bad, []);
}

// ------------------------------------------------------------------ ended between the upload and the check
{
  const bad: string[] = [];
  for (const o of orders(4, 4)) {
    for (const device of [0, 1]) {
      const { drive, devices, words, id } = await scenario(2, o, { crash: { device, after: 'upload' } });
      const left = await db.sync_queue.where('key').equals(id).and((i) => i.uid === `u${device}`).count();
      if (!left) bad.push(`${o.join('')}/${device}: nothing left in the outbox`);
      await nextLook(devices);
      if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(`${o.join('')}/${device}: ${missing(words, drive.content)} / ${twice(words, drive.content)}`);
      for (const d of devices) if (missing(words, d.cur).length) bad.push(`${o.join('')}/${device} ${d.uid}`);
    }
  }
  eq('a device ended right after its upload: finished at its next start, nothing lost, nothing twice', bad.slice(0, 5), []);
}

/** The first two devices overlap: 0 uploads, then 1 goes over it. */
const OVER = [0, 1, 0, 1, 0, 1, 0, 1];

// ------------------------------------------------------------------ the revision is missing
{
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const [a, b] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3')];
  await a.open();
  await b.open();
  setCurrentAccount('u0');
  await a.type('PRVNI');
  setCurrentAccount('u1');
  await b.type('DRUHE');
  const firstText = a.cur;
  drive.hidden.add(firstText);
  // b read before a's upload
  const states: (() => void)[] = [];
  let held = 0;
  const io = drive.io(async (w) => {
    if (w === 'upload' && !held++) await new Promise<void>((r) => states.push(r));
  });
  const job = b.settle(io);
  while (!states.length) await wait(1);
  setCurrentAccount('u0');
  await a.settle(drive.io());
  setCurrentAccount('u1');
  states[0]();
  await job;
  const p = normalizeProject(JSON.parse(drive.content));
  const rec = (p.mergeConflicts ?? []).filter(isOverwritten);
  eq('revision missing: looked for three times, then told – a record in the list, uploaded, the outbox empty', [
    drive.calls.filter((c) => c === 'revisions').length, rec.length, rec[0]?.state, placeLabel(p, rec[0]).startsWith('Přepsané uložení projektu „'), await db.sync_queue.where('key').equals(id).and((i) => i.uid === 'u1').count(),
  ], [3, 1, 'open', true, 0]);
  eq('… and said at once, once', told.filter((t) => t.includes(OVERWRITTEN_WHERE)).length, 1);
  eq('… it says where the text is; never as a conflict copy that doesn’t exist', [copySentence(rec).includes(OVERWRITTEN_WHERE), copySentence(rec).includes('samostatný projekt')], [true, false]);
  const n = drive.calls.filter((c) => c === 'revisions').length;
  setCurrentAccount('u1');
  await b.type('dál');
  await b.settle(drive.io());
  eq('… the next saves don’t look for it again', drive.calls.filter((c) => c === 'revisions').length, n);
  setCurrentAccount('u0');
  await a.type('znovu');
  await a.settle(drive.io());
  eq('… the device that wrote it brings it back at its next save', [missing(['PRVNI', 'DRUHE', 'dál', 'znovu'], drive.content), twice(['PRVNI', 'DRUHE'], drive.content), missing(['PRVNI', 'DRUHE'], a.cur)], [[], [], []]);
}

// ------------------------------------------------------------------ the common ancestor is missing: a conflict copy
{
  const { drive, devices, id } = await scenario(2, OVER.slice(0, 0));
  void drive;
  const d2 = new Drive(devices[0].drive.content);
  const [a, b] = [new Device('u0', d2, `${id}c`, 'b2'), new Device('u1', d2, `${id}c`, 'b3')];
  await a.open();
  await b.open();
  setCurrentAccount('u0');
  await a.type('PREDEK');
  await a.settle(d2.io());
  // Its last save overwritten by a device that never saw it, and the versions before it are gone here.
  const over = edit(textFrom(base0()), 'b3', 'CIZI');
  const h = await L.contentId(over);
  const w = 'dcizizz';
  d2.write(over, L.writeMarks(L.parseMarks(d2.props), w, { h, seen: {}, anc: [], n: 1, size: over.length }));
  await db.docs.bulkDelete([H.historyKey('u0', a.id)]);
  await a.type('dalsi');
  const io = d2.io();
  await a.settle(io);
  // The base (made from nothing known) doesn't tell: kept whole, this device's version uploaded.
  eq('no common version left: the other version is kept whole as a conflict copy, nothing silently dropped', [io.copies.length, textOf(io.copies[0]).includes('CIZI'), missing(['PREDEK', 'dalsi'], d2.content)], [1, true, []]);
  function textFrom(p: Project) {
    return JSON.stringify(p);
  }
}

// ------------------------------------------------------------------ the cost of a usual save; a file changed outside
{
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  for (let i = 0; i < 3; i++) {
    drive.calls = [];
    await a.type(`x${i}`);
    await a.settle(drive.io());
    eq(`one device: save ${i + 1} costs two small requests and the upload, as before`, drive.calls, ['state', 'state', 'upload']);
    // Drive's version grows by itself sometimes (seen on the real one): no download for it.
    drive.version += 2;
  }
  // A file uploaded by hand: the marks stay, the content isn't theirs – merged as before.
  const other = edit(drive.content, 'b4', 'RUCNE');
  drive.write(other);
  await a.type('potom');
  await a.settle(drive.io());
  eq('a version uploaded by hand on drive.google.com is merged', missing(['x0', 'x1', 'x2', 'RUCNE', 'potom'], drive.content), []);
  const removed = normalizeProject(JSON.parse(drive.content));
  removed.blocks = removed.blocks.filter((x) => x.id !== 'b4');
  drive.write(JSON.stringify({ ...removed, rev: { ...removed.rev, updatedAt: 1_800_000_000_000, version: 99 } }));
  await a.type('zase');
  await a.settle(drive.io());
  eq('… what it deleted stays deleted', [textOf(drive.content, 'b4'), missing(['x0', 'zase'], drive.content)], ['', []]);
}

// ------------------------------------------------------------------ an upload cancelled here, carried out by Drive later
{
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const [a, b] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3')];
  await a.open();
  await b.open();
  setCurrentAccount('u0');
  await a.type('POZDE');
  const io = drive.io();
  let late: (() => void) | null = null;
  const upload = io.upload;
  io.upload = async (_i, c, props) => {
    late = () => drive.write(c, props);
    throw new Error('Google Disk neodpověděl do 60 s – zkusí se to znovu.');
  };
  await a.deliver(io);
  io.upload = upload;
  await a.type('DALSI');
  await a.settle(io);
  setCurrentAccount('u1');
  await b.type('DRUHY');
  await b.settle(drive.io());
  // The cancelled one is written now, over both.
  late!();
  setCurrentAccount('u1');
  await b.type('B2');
  await b.settle(drive.io());
  setCurrentAccount('u0');
  await a.type('A3');
  await a.settle(io);
  const words = ['POZDE', 'DALSI', 'DRUHY', 'B2', 'A3'];
  eq('a cancelled upload carried out later, over newer saves: nothing lost, nothing twice, no conflict', [missing(words, drive.content), twice(words, drive.content), normalizeProject(JSON.parse(drive.content)).mergeConflicts ?? []], [[], [], []]);
}

// ------------------------------------------------------------------ opening, the later check, a branch's file (ProjectStore)
const add = (p: Project, block: string, text: string) => normalizeProject(JSON.parse(edit(JSON.stringify(p), block, text)));
async function storeFor(uid: string, drive: Drive, verifyMs = 1_000_000) {
  setCurrentAccount(uid);
  const queue = new SyncQueue({ locks: null, busyMs: () => 5 });
  const io = drive.io();
  let shown = newProject();
  const st = new ProjectStore(
    {
      project: () => shown,
      changed() {},
      setRev(rev) {
        shown.rev = rev;
      },
      applyMerged(_s, merged) {
        shown = merged;
      },
    },
    io,
    { queue, verifyMs },
  );
  return {
    st,
    io,
    queue,
    get shown() {
      return shown;
    },
    async open(id: string) {
      await st.openDrive(id, '', undefined, (c) => void (shown = normalizeProject(JSON.parse(c))));
    },
    async save(block: string, text: string) {
      shown = add(shown, block, text);
      st.changed();
      await st.save();
    },
    async flush(id: string) {
      connectivity.report(true);
      for (let i = 0; i < 10 && (await queue.pendingFor('drive-save', id, uid)).length; i++) {
        await queue.flush();
        await wait(5);
      }
    },
    retire() {
      queue.register('drive-save', async () => {
        throw new NotReady('test');
      });
      st.set({ kind: 'memory' }, 'x');
    },
  };
}
/** Another device's save made from `from`, going over what is on Drive now; it never looks again. */
async function writeOver(drive: Drive, from: string, block: string, text: string, w = 'djinezz') {
  const c = edit(from, block, text);
  const h = await L.contentId(c);
  drive.write(c, L.writeMarks({ head: null, seen: {}, slots: [] }, w, { h, seen: { [w]: { n: 1, h } }, anc: [await L.contentId(from)], n: 1, size: new TextEncoder().encode(c).length }));
}
{
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const s1 = await storeFor('u5', drive);
  await s1.open(id);
  await s1.save('b2', 'MOJE');
  await s1.flush(id);
  eq('store: saved to Drive', missing(['MOJE'], drive.content), []);
  s1.retire();
  await writeOver(drive, start, 'b3', 'CIZI');
  eq('store: overwritten by a device that ended', missing(['MOJE'], drive.content), ['MOJE']);
  const s2 = await storeFor('u5', drive);
  await s2.open(id);
  eq('opened again: the own overwritten save is shown, never dropped for what Drive has', missing(['MOJE'], JSON.stringify(s2.shown)), []);
  await s2.flush(id);
  eq('… and both are on Drive and shown', [missing(['MOJE', 'CIZI'], drive.content), missing(['MOJE', 'CIZI'], JSON.stringify(s2.shown)), await db.sync_queue.where('key').equals(id).count()], [[], [], 0]);
  s2.retire();

  // A third device that only opens the project brings back what it finds overwritten.
  await writeOver(drive, start, 'b4', 'TRETI', 'dtretiz');
  const s3 = await storeFor('u6', drive);
  await s3.open(id);
  await s3.flush(id);
  eq('a device that never edited opens it: the overwritten saves are brought back', [missing(['MOJE', 'CIZI', 'TRETI'], drive.content), missing(['MOJE', 'CIZI', 'TRETI'], JSON.stringify(s3.shown))], [[], []]);
  s3.retire();
}
{
  // The check a while after the last save: one request; overwritten = brought back without any edit.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const s = await storeFor('u7', drive, 60);
  await s.open(id);
  await s.save('b2', 'TICHO');
  await s.flush(id);
  drive.calls = [];
  await wait(200);
  eq('the check after a save: one small request, never repeated', [drive.calls, await getDoc(`verify:drive:u7:${id}`)], [['state'], undefined]);
  await s.save('b2', 'DVA');
  await s.flush(id);
  await writeOver(drive, start, 'b3', 'PRES');
  for (let i = 0; i < 100 && missing(['DVA'], drive.content).length; i++) await wait(10);
  for (let i = 0; i < 100 && (await db.sync_queue.where('key').equals(id).count()); i++) await wait(10);
  eq('overwritten after its save: the check brings it back and shows the other text', [missing(['TICHO', 'DVA', 'PRES'], drive.content), missing(['PRES', 'DVA'], JSON.stringify(s.shown))], [[], []]);
  // Something typed meanwhile: not asked (its own save finds it out).
  await s.save('b2', 'TRI');
  await s.flush(id);
  drive.calls = [];
  s.st.changed(1_000_000);
  await wait(200);
  eq('with an unsaved change the check doesn’t ask', drive.calls, []);
  s.retire();

  // Ended before the check: asked once after the next start, also when the project isn't opened.
  await writeOver(drive, start, 'b4', 'START', 'dstartz');
  eq('the save waits to be checked', !!(await getDoc(`verify:drive:u7:${id}`)), true);
  const s2 = await storeFor('u7', drive, 20);
  for (let i = 0; i < 200 && missing(['TRI'], drive.content).length; i++) await wait(10);
  await s2.flush(id);
  eq('started again: the overwritten save is found and brought back', missing(['TICHO', 'DVA', 'TRI', 'PRES', 'START'], drive.content), []);
  s2.retire();
}
{
  // rewriteAt: a branch's file – another device's save at the very moment comes back.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const s = await storeFor('u8', drive);
  const upload = s.io.upload;
  let once = true;
  s.io.upload = async (i, c, p) => {
    if (once) {
      once = false;
      await writeOver(drive, start, 'b3', 'SOUBEZNE');
    }
    return upload(i, c, p);
  };
  const r = await s.st.rewriteAt(`drive:${id}`, (c) => edit(c, 'b2', 'VETEV'));
  eq('a branch’s file rewritten while another device saves it: both are there', [r, missing(['VETEV', 'SOUBEZNE'], drive.content)], ['written', []]);
  once = true;
  drive.hidden.add('x');
  const io2 = s.io.revisions;
  s.io.revisions = async () => [];
  const now = drive.content;
  s.io.upload = async (i, c, p) => {
    if (once) {
      once = false;
      await writeOver(drive, now, 'b4', 'NENAJDE', 'dnenajz');
    }
    return upload(i, c, p);
  };
  const r2 = await s.st.rewriteAt(`drive:${id}`, (c) => edit(c, 'b2', 'ZNOVU'));
  s.io.revisions = io2;
  eq('… not found now: said', r2, 'raced');
  await s.open(id);
  await s.flush(id);
  eq('… the next opening brings it back', missing(['VETEV', 'SOUBEZNE', 'ZNOVU', 'NENAJDE'], drive.content), []);
  s.retire();
}

// ------------------------------------------------------------------ the marks
{
  const h = (n: number) => `${n}`.padStart(8, 'A');
  let props: Record<string, string> = {};
  const put = (x: Record<string, string | null>) => {
    for (const [k, v] of Object.entries(x)) {
      if (v === null) delete props[k];
      else props[k] = v;
    }
  };
  // Forty writers one after another: within Drive's limits, the last ones kept.
  for (let i = 0; i < 40; i++) {
    const m = L.parseMarks(props);
    put(L.writeMarks(m, L.writerId(`zařízení ${i}`, 'u'), { h: h(i), seen: m.seen, anc: Array.from({ length: 12 }, (_x, k) => h(100 + k)), n: 46_000, size: 200 * 1024 * 1024 }));
    const long = Object.entries(props).filter(([k, v]) => new TextEncoder().encode(k + v).length > 124);
    if (long.length || Object.keys(props).length > 28) eq(`marks within Drive's limits (${i})`, [long, Object.keys(props).length], []);
  }
  const m = L.parseMarks(props);
  eq('marks: 16 writers kept, the last one is the head and contains the others', [m.slots.length, Object.keys(m.seen).length, m.head?.h, L.overwritten(m, m.seen).length, m.slots.every((s) => s.anc.length === 10)], [16, 16, h(39), 0, true]);
  eq('marks: a writer’s id tells nothing of the device or the account', [/^d[0-9a-z]{6}$/.test(L.writerId('muj-pocitac', 'ja@example.com')), JSON.stringify(props).includes('zařízení')], [true, false]);
  eq('marks: anything damaged is left out', L.parseMarks({ aidraftH: 'x', aidraftS0: '__proto__.1.abc,d123456.zz', aidraftW_dabcdef: '!', aidraftW_x: '1.AAAAAAAA.1.' }), { head: null, seen: {}, slots: [] });
  // An overwritten writer's mark is never removed, whatever the number of writers.
  props = {};
  put(L.writeMarks(L.parseMarks(props), 'dztrata', { h: h(1), seen: {}, anc: [], n: 1, size: 1 }));
  for (let i = 0; i < 30; i++) {
    const w = L.writerId(`x${i}`, 'u');
    const seen = Object.fromEntries(Object.entries(L.parseMarks(props).seen).filter(([k]) => k !== 'dztrata'));
    put(L.writeMarks(L.parseMarks(props), w, { h: h(200 + i), seen, anc: [], n: 1, size: 1 }));
  }
  const m2 = L.parseMarks(props);
  eq('marks: an overwritten save stays marked after 30 other writers', L.overwritten(m2, m2.seen).map((s) => s.w), ['dztrata']);
}

// ------------------------------------------------------------------ the versions kept on the device
{
  const url = (c: string, n: number) => `data:image/png;base64,${c.repeat(n)}`;
  const v = async (n: number, img: string) => {
    const content = JSON.stringify({ n, a: url(img, 6000), b: 'text' });
    return { h: await L.contentId(content), seen: {}, anc: [], content };
  };
  const push = (...x: Awaited<ReturnType<typeof v>>[]) => db.transaction('rw', db.docs, () => H.pushHistory('u9', 'h1', x));
  const all: Awaited<ReturnType<typeof v>>[] = [];
  for (let i = 0; i < 15; i++) {
    const x = await v(i, 'A');
    all.unshift(x);
    await push(x);
  }
  const got = await H.readHistory('u9', 'h1');
  eq('history: the last 12, the newest first, put together exactly', [got.length, (await Promise.all(got.map((g) => g.content()))).every((c, i) => c === all[i].content)], [12, true]);
  const images = Object.keys(((await getDoc(H.historyImagesKey('u9', 'h1')))!.info as { images: object }).images).length;
  eq('history: a picture in all of them is kept once', images, 1);
  H.setHistoryCapForTests(15_000);
  await push(await v(100, 'B'));
  await push(await v(101, 'C'));
  const big = await H.readHistory('u9', 'h1');
  const total = JSON.stringify([(await getDoc(H.historyKey('u9', 'h1')))!.info, (await getDoc(H.historyImagesKey('u9', 'h1')))!.info]).length;
  eq('history: limited with the pictures counted – fewer versions of a big project', [big.length, total < 16_000, (await big[0].content())?.includes('"n":101')], [2, true, true]);
  H.setHistoryCapForTests(1000);
  await push(await v(102, 'D'));
  eq('history: nothing fits – none kept, no pictures left', [(await H.readHistory('u9', 'h1')).length, await getDoc(H.historyImagesKey('u9', 'h1'))], [0, undefined]);
  H.setHistoryCapForTests();
  await push(await v(103, 'E'));
  await H.sweepHistory('u9', Date.now() + 31 * 24 * 3600_000);
  eq('history: dropped after 30 days without a save', [await getDoc(H.historyKey('u9', 'h1')), await getDoc(H.historyImagesKey('u9', 'h1'))], [undefined, undefined]);
}

void currentAccount;
console.log(fails ? `\n${fails} of ${count} FAILED` : `\nAll ${count} OK`);
process.exit(fails ? 1 : 0);
