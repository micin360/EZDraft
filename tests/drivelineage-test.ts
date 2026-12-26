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
const { DriveError, DriveMoved, updateDriveProject } = await import('../src/cloud/drive');
const { connectivity } = await import('../src/local/connectivity');
const { copyConflictId, viewConflict, placeLabel, isOverwritten, copySentence, OVERWRITTEN_WHERE, stripMarkers } = await import('../src/conflicts');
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
      // 'answer' = ended at the first request after the upload's answer (all its rows written).
      if (what === (crash?.after === 'answer' ? 'upload' : crash?.after)) seenUpload = true;
    };
    const io = d.drive.io(gate);
    const upload = io.upload;
    // Ended right after Drive carried the upload out: nothing of the answer reaches the device.
    if (crash?.device === i && crash.after === 'upload')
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

/** The ended ones start again: what waits in the outbox is delivered, nothing is edited. */
async function restart(devices: Device[]) {
  for (const d of devices) {
    setCurrentAccount(d.uid);
    d.dead = false;
    await d.settle(d.drive.io());
  }
}
/** Every device looks at Drive once more, as at its next edit. */
async function nextLook(devices: Device[]) {
  await restart(devices);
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

async function scenario(n: number, order: number[], o: { rounds?: number; same?: boolean; crash?: { device: number; after: string }; hideBase?: boolean } = {}) {
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  if (o.hideBase) drive.hidden.add(drive.content);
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

/** … not counting the conflict markers: three versions of one sentence (or edited again at once) may name one in two of them (D-063). */
const twicePrinted = (words: string[], content: string) => words.filter((w) => stripMarkers(textOf(content)).split(w).length > 2);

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
    const left = await db.sync_queue.where('key').equals(devices[0].id).count();
    if (missing(words, drive.content).length || twice(words, drive.content).length || left) bad.push(`${o.join('')}: ${missing(words, drive.content)} / ${twice(words, drive.content)} / ${left}`);
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length || twicePrinted(words, d.cur).length) bad.push(`${o.join('')} ${d.uid}`);
  }
  eq('two devices, the same paragraph: both texts stay in every order, each once (a usual conflict)', [bad.slice(0, 5), marks > 0], [[], true]);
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
for (const after of ['upload', 'answer', 'revision']) {
  const bad: string[] = [];
  for (const o of orders(4, 4)) {
    for (const device of [0, 1]) {
      const { drive, devices, words, id } = await scenario(2, o, { crash: { device, after } });
      const left = await db.sync_queue.where('key').equals(id).and((i) => i.uid === `u${device}`).count();
      if (!left && devices[device].dead) bad.push(`${o.join('')}/${device}: nothing left in the outbox`);
      await restart(devices);
      if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(`${o.join('')}/${device} started: ${missing(words, drive.content)} / ${twice(words, drive.content)}`);
      await nextLook(devices);
      if (missing(words, drive.content).length || twice(words, drive.content).length) bad.push(`${o.join('')}/${device}: ${missing(words, drive.content)} / ${twice(words, drive.content)}`);
      for (const d of devices) if (missing(words, d.cur).length) bad.push(`${o.join('')}/${device} ${d.uid}`);
    }
  }
  eq(`a device ended after its ${after}: finished at its next start without an edit, nothing lost, nothing twice`, bad.slice(0, 5), []);
}
{
  const bad: string[] = [];
  for (let s = 1; s <= 60; s++) {
    const r = rnd(s + 500);
    const o = Array.from({ length: 30 }, () => Math.floor(r() * 3));
    const { drive, devices, words } = await scenario(3, o, { same: s % 2 === 0, crash: { device: s % 3, after: s % 4 < 2 ? 'upload' : 'answer' } });
    const again = s % 2 ? twice : twicePrinted;
    await restart(devices);
    if (missing(words, drive.content).length || again(words, drive.content).length) bad.push(`seed ${s} started: ${missing(words, drive.content)} / ${again(words, drive.content)}`);
    await nextLook(devices);
    for (const d of devices) if (missing(words, d.cur).length || again(words, d.cur).length) bad.push(`seed ${s} ${d.uid}: ${missing(words, d.cur)} / ${again(words, d.cur)}`);
  }
  eq('three devices, one of them ended, also all in the same paragraph: nothing lost, nothing twice', bad.slice(0, 5), []);
}
{
  // The version both come from is on the devices only (Drive doesn't list its revision).
  const bad: string[] = [];
  for (const o of orders(4, 4)) {
    const { drive, words } = await scenario(2, o, { hideBase: true });
    const copies = (normalizeProject(JSON.parse(drive.content)).mergeConflicts ?? []).filter((c) => c.kind === 'copy').length;
    if (missing(words, drive.content).length || twice(words, drive.content).length || copies) bad.push(`${o.join('')}: ${missing(words, drive.content)} / ${copies}`);
  }
  eq('the common version only kept on the device: merged against it, no conflict copy', bad.slice(0, 5), []);
}
{
  // The device refuses to keep earlier versions (storage full): the save itself is still recorded and delivered.
  const refuse = (key: string) => {
    if (/^(hist|hver):/.test(key)) throw new Error('QuotaExceededError');
  };
  const creating = (key: unknown) => refuse(String(key));
  db.docs.hook('creating', creating);
  const bad: string[] = [];
  for (const o of orders(4, 4)) {
    if (o[0]) continue;
    const { drive, devices, words, id } = await scenario(2, o);
    if (missing(words, drive.content).length || (await db.sync_queue.where('key').equals(id).count())) bad.push(o.join(''));
    if (await getDoc(H.historyKey('u0', id))) bad.push('history kept');
    for (const d of devices) if (missing([words[Number(d.uid.slice(1))]], (await getDoc(`base:drive:${d.uid}:${id}`))?.content).length) bad.push(`${o.join('')}: ${d.uid} base not stored`);
  }
  db.docs.hook('creating').unsubscribe(creating);
  eq('earlier versions can’t be kept on the device: still nothing lost', bad.slice(0, 5), []);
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
  eq('… and its record is resolved by itself, on Drive too', [drive.content, a.cur].map((c) => (normalizeProject(JSON.parse(c)).mergeConflicts ?? []).filter(isOverwritten).map((c2) => c2.state)), [['resolved'], ['resolved']]);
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

{
  // Found, but what it was made from is nowhere: kept whole as a copy.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  const upload = io.upload;
  let once = true;
  io.upload = async (i, c, p) => {
    if (once) {
      once = false;
      await writeOver(drive, edit(start, 'b4', 'NEZNAMY'), 'b3', 'CIZI');
    }
    return upload(i, c, p);
  };
  await a.settle(io);
  eq('overwritten, its ancestor unknown: kept whole as a conflict copy', [io.copies.length, textOf(io.copies[0]).includes('CIZI'), missing(['MOJE'], drive.content), await db.sync_queue.where('key').equals(id).count()], [1, true, [], 0]);
}
{
  // Another account signs in while the common version is being looked for: nothing written with its access.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  drive.hidden.add(drive.content);
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  await a.settle(drive.io());
  await writeOver(drive, start, 'b3', 'CIZI');
  await db.docs.delete(H.historyKey('u0', id));
  await a.type('DALSI');
  const io = drive.io();
  const revisions = io.revisions!;
  io.revisions = async (f) => {
    setCurrentAccount('jiny');
    return revisions(f);
  };
  const before = drive.revs.length;
  const ok = await a.deliver(io);
  eq('another account signed in during the search: no copy, no upload, the work waits', [ok, last instanceof NotReady, io.copies.length, drive.revs.length - before, await db.sync_queue.where('key').equals(id).count()], [false, true, 0, 0, 1]);
  setCurrentAccount('u0');
}
{
  // A version only kept on this device is no proof that the work contains it (a merge given up by the user).
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const [a, b] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3')];
  await a.open();
  await b.open();
  setCurrentAccount('u0');
  await a.type('PREPSANE');
  await a.settle(drive.io());
  const lost = { h: await L.contentId(drive.content), seen: {}, anc: [await L.contentId(start)], content: drive.content };
  // b goes over it and ends; the version is in its history, but not in its work.
  const seen = L.parseMarks(drive.props);
  await writeOver(drive, start, 'b4', 'TRETI');
  await putDoc({ key: `base:drive:u1:${id}`, content: drive.content, version: String(drive.version), info: { h: await L.contentId(drive.content), seen: { djinezz: { n: 1, h: (await L.contentId(drive.content)).slice(0, 3) } }, anc: [await L.contentId(start)] } });
  b.cur = drive.content;
  await db.transaction('rw', db.docs, () => H.pushHistory('u1', id, [lost]));
  setCurrentAccount('u1');
  await b.type('DAL');
  await b.settle(drive.io());
  eq('a version in the device’s history that the work doesn’t contain is still brought back', [seen.slots.length, missing(['PREPSANE', 'TRETI', 'DAL'], drive.content)], [1, []]);
}
{
  // The answer to the upload already shows another device's write over it.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  let once = true;
  io.upload = async (_i, c, p) => {
    drive.write(c, p);
    if (once) {
      once = false;
      await writeOver(drive, start, 'b3', 'HNED');
    }
    return drive.meta();
  };
  const ok = await a.settle(io);
  eq('the upload’s answer has a newer write over it: merged in the same delivery', [ok, missing(['MOJE', 'HNED'], drive.content), twice(['MOJE', 'HNED'], drive.content), missing(['HNED'], a.cur)], [true, [], [], []]);
}
{
  // An overwritten save made from another overwritten one: one merge brings both, nothing deleted comes back.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const [t, x, o] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3'), new Device('u2', drive, id, 'b3')];
  for (const d of [t, x]) await d.open();
  setCurrentAccount('u0');
  await t.type('POZDNI');
  const io = drive.io();
  const upload = io.upload;
  let late: () => void = () => undefined;
  io.upload = async (_i, c, p) => {
    late = () => drive.write(c, p);
    throw new Error('Google Disk neodpověděl do 60 s – zkusí se to znovu.');
  };
  await t.deliver(io);
  io.upload = upload;
  setCurrentAccount('u1');
  await x.type('SMAZANE');
  await x.settle(drive.io());
  // The third one reads it, deletes that paragraph and saves.
  await o.open();
  const p = normalizeProject(JSON.parse(drive.content));
  await putDoc({ key: `base:drive:u2:${id}`, content: drive.content, version: String(drive.version), info: { h: await L.contentId(drive.content), seen: L.parseMarks(drive.props).seen, anc: [await L.contentId(start)] } });
  p.blocks = p.blocks.filter((b) => b.id !== 'b3');
  o.cur = JSON.stringify(p);
  setCurrentAccount('u2');
  const o4 = new Device('u2', drive, id, 'b4');
  o4.cur = o.cur;
  await o4.type('TRETI');
  await o4.settle(drive.io());
  late();
  setCurrentAccount('u0');
  drive.calls = [];
  await t.settle(io);
  const end = normalizeProject(JSON.parse(drive.content));
  eq('an overwritten save made from another one: merged once, a deleted paragraph stays deleted', [missing(['POZDNI', 'TRETI'], drive.content), textOf(drive.content, 'b3'), end.mergeConflicts ?? []], [[], '', []]);
}
{
  // Overwritten, then somebody uploaded a file by hand over that: this device's text stays.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  await a.settle(drive.io());
  await writeOver(drive, start, 'b3', 'CIZI');
  drive.write(edit(drive.content, 'b4', 'RUCNE'));
  // Another paragraph: the one with the lost text is as it was saved.
  const next = new Device('u0', drive, id, 'b1');
  next.cur = a.cur;
  await next.type('DAL');
  await a.settle(drive.io());
  eq('a file uploaded by hand over the one that overwrote this device’s save: all texts stay', [missing(['MOJE', 'CIZI', 'RUCNE', 'DAL'], drive.content), twice(['MOJE', 'CIZI', 'RUCNE', 'DAL'], drive.content)], [[], []]);
}
{
  // The revisions can't be read at all: this device's work isn't held back for good.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  connectivity.report(true);
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  const upload = io.upload;
  let once = true;
  io.upload = async (i, c, p) => {
    if (once) {
      once = false;
      await writeOver(drive, start, 'b3', 'CIZI');
    }
    return upload(i, c, p);
  };
  io.revisions = async () => {
    throw new DriveError('Chyba serveru.', 500);
  };
  let tries = 0;
  const other = {};
  connectivity.report(false, other, 'firebase'); // (#682: says nothing about Drive)
  while (tries < 20 && !(await a.deliver(io))) tries++;
  connectivity.release(other);
  const v = await storeFor('u0', drive);
  eq('… the check keeps the file to be asked about after the next start', [await v.st.verifyDrive(id, 'u0'), !!(await getDoc(`verify:drive:u0:${id}`))], ['ok', true]);
  v.retire();
  const m = L.parseMarks(drive.props);
  eq('the history can’t be read again and again: delivered in the end, the other save stays marked', [tries, missing(['MOJE'], drive.content), L.overwritten(m, m.seen).map((s2) => s2.w)], [5, [], ['djinezz']]);
}
{
  // The common version isn't kept here and no revision can be read: a copy in the end, never stuck.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  await a.settle(drive.io());
  await writeOver(drive, start, 'b3', 'CIZI');
  await db.transaction('rw', db.docs, () => H.dropHistory('u0', id));
  await a.type('DAL');
  const io = drive.io();
  io.revision = async () => {
    throw new DriveError('Chyba serveru.', 500);
  };
  let tries = 0;
  while (tries < 20 && !(await a.deliver(io))) tries++;
  eq('no revision can be read for the common version: the other one kept as a copy in the end', [tries, io.copies.length, textOf(io.copies[0]).includes('CIZI'), missing(['MOJE', 'DAL'], drive.content)], [5, 1, true, []]);
}
{
  // Two overwritten saves, what they were made from can't be read: each kept as a copy once, then delivered.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  const upload = io.upload;
  let once = true;
  let forget = false;
  io.upload = async (i, c, p) => {
    if (once) {
      once = false;
      await writeOver(drive, start, 'b3', 'CIZI1', 'dcizi1z');
      await writeOver(drive, start, 'b3', 'CIZI2', 'dcizi2z');
    }
    const done = await upload(i, c, p);
    // The version all come from is not on the device by the time it is needed.
    forget = true;
    return done;
  };
  // The versions wanted are among the ones this device names, their revision fails every time.
  const revision = io.revision!;
  let fail = '';
  io.revision = async (f, r) => {
    const c = await revision(f, r);
    if (c === fail) throw new DriveError('Chyba serveru.', 500);
    return c;
  };
  fail = start;
  let tries = 0;
  const revisions = io.revisions!;
  io.revisions = async (f) => {
    if (forget) await db.transaction('rw', db.docs, () => H.dropHistory('u0', id));
    return revisions(f);
  };
  while (tries < 40 && !(await a.deliver(io))) tries++;
  eq('two overwritten saves without a common version: each a copy once, delivered in the end', [tries < 40, io.copies.length, ['CIZI1', 'CIZI2'].filter((w) => !io.copies.some((c) => textOf(c).includes(w))), missing(['MOJE'], drive.content)], [true, 2, [], []]);
}
{
  // Two own saves gone (a late write, then a file uploaded by hand); opened again: a version kept on the device
  // that the work doesn't contain is never what the other one is merged against.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const s1 = await storeFor('u16', drive);
  await s1.open(id);
  await s1.save('b2', 'PRVE');
  await s1.flush(id);
  await s1.save('b3', 'DRUHE');
  await s1.flush(id);
  s1.retire();
  await writeOver(drive, start, 'b4', 'POZDNI');
  drive.write(edit(drive.content, 'b4', 'RUCNE'));
  const s2 = await storeFor('u16', drive);
  await s2.open(id);
  await s2.flush(id);
  const there = [drive.content, ...s2.io.copies].map((c) => textOf(c)).join('\n');
  eq('two own saves gone under a file uploaded by hand: both texts are on Drive (or in a copy)', ['PRVE', 'DRUHE', 'POZDNI', 'RUCNE'].filter((w) => !there.includes(w)), []);
  s2.retire();
}
for (const saves of [1, 12]) {
  // The base is a file uploaded by hand, then overwritten by an upload that never saw it.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  await writeOver(drive, start, 'b4', 'PRED', 'dpredzz');
  const anc = [await L.contentId(drive.content), ...Array.from({ length: 9 }, (_x, i) => `starsi0${i}`)];
  const seen = L.parseMarks(drive.props).seen;
  const parent = drive.content;
  drive.hidden.add(parent);
  drive.write(edit(parent, 'b3', 'RUCNE'));
  const a = new Device('u0', drive, id, 'b2');
  await putDoc({ key: `base:drive:u0:${id}`, content: drive.content, version: String(drive.version), info: { h: await L.contentId(drive.content), seen, anc: [], raw: true } });
  const c = edit(parent, 'b4', 'CIZI');
  const h = await L.contentId(c);
  // As many versions named as fit: the list reaches before the file uploaded by hand.
  drive.write(c, L.writeMarks({ head: null, seen: {}, slots: [] }, 'dpredzz', { h, seen, anc: saves > 1 ? anc : anc.slice(0, 1), n: 2, size: new TextEncoder().encode(c).length }));
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  await a.settle(io);
  const there = [drive.content, ...io.copies].map((c) => textOf(c)).join('\n');
  eq(`a file uploaded by hand overwritten by an upload that never saw it (${saves} saves): nothing taken for deleted`, ['RUCNE', 'CIZI', 'MOJE'].filter((w) => !there.includes(w)), []);
}
{
  // An own overwritten save that can't be found any more: one stand-in writer, however many saves follow.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('ZTRACENE');
  await a.settle(drive.io());
  drive.hidden.add(drive.content);
  await writeOver(drive, start, 'b3', 'CIZI');
  // The device starts anew from what Drive has (its rows were cleared).
  await db.transaction('rw', db.docs, () => H.dropHistory('u0', id));
  await a.open();
  a.cur = drive.content;
  for (let i = 0; i < 20; i++) {
    await a.type(`t${i}`);
    await a.settle(drive.io());
  }
  const m = L.parseMarks(drive.props);
  eq('an own save not found any more: one more writer on the file, its mark stays', [m.slots.length, L.overwritten(m, m.seen).length, missing(['t0', 't19', 'CIZI'], drive.content)], [3, 1, []]);
}
{
  // One of the revisions can't be read any more: the search goes on.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  const io = drive.io();
  const upload = io.upload;
  let bad = '';
  io.upload = async (i, c, p) => {
    if (!bad) {
      await writeOver(drive, start, 'b3', 'CIZI');
      // The same size as the one looked for: asked first, gone.
      drive.write(drive.content.replace('CIZI', 'XXXX'));
      bad = drive.revs[drive.revs.length - 1].id;
    }
    return upload(i, c, p);
  };
  const revision = io.revision!;
  let refused = 0;
  io.revision = async (f, r) => {
    if (r !== bad) return revision(f, r);
    refused++;
    throw new DriveError('Revize není.', 404);
  };
  await a.settle(io);
  eq('one revision refused for good: the others are still looked through', [refused > 0, missing(['MOJE', 'CIZI'], drive.content)], [true, []]);
}
{
  // Sixteen writers known on the file, a new device's first save overwritten by one that never saw it.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  for (let i = 0; i < 16; i++) {
    const m = L.parseMarks(drive.props);
    const c = edit(drive.content, 'b4', `z${i}.`);
    const h = await L.contentId(c);
    drive.write(c, L.writeMarks(m, L.writerId(`z${i}`, 'z'), { h, seen: m.seen, anc: [await L.contentId(drive.content)], n: 1, size: c.length }));
  }
  const m = L.parseMarks(drive.props);
  const start = drive.content;
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('NOVE');
  await a.settle(drive.io());
  const c = edit(start, 'b3', 'PLNY');
  const h = await L.contentId(c);
  drive.write(c, L.writeMarks(m, m.head!.w, { h, seen: m.seen, anc: [await L.contentId(start)], n: 2, size: new TextEncoder().encode(c).length }));
  await a.type('DAL');
  await a.settle(drive.io());
  eq('a full list of writers never hides an overwritten save', [Object.keys(m.seen).length, missing(['NOVE', 'PLNY', 'DAL'], drive.content)], [16, []]);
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
function add(p: Project, block: string, text: string) {
  return normalizeProject(JSON.parse(edit(JSON.stringify(p), block, text)));
}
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
  // #672: while the overwritten texts are being brought back, the open project's changes never „wait until it is opened“.
  const { waitingText } = await import('../src/statuswords');
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const start = drive.content;
  const s = await storeFor('u15', drive);
  await s.open(id);
  await s.save('b2', 'MOJE');
  await s.flush(id);
  await writeOver(drive, start, 'b3', 'CIZI');
  const said: string[] = [];
  const off = s.queue.subscribe((q) => q.waiting && said.push(waitingText(q, [id], true)));
  // Something is typed and saved whenever Drive's version is being read, and another device writes once more.
  const read = s.io.read;
  let typed = 0;
  s.io.read = async (...a) => {
    const c = await read(...a);
    if (typed < 2) await s.save('b2', `MOJE A${++typed}`);
    return c;
  };
  await s.save('b2', 'MOJE A');
  await s.flush(id);
  off();
  eq('#672 a save overwritten at the same moment: what is said while it is repaired', [said.length > 0, said.filter((t) => !/^⏸ \d změn[ay]? ček(á|ají) – slučují se změny z jiného zařízení, odešl(e|ou) se za chvíli$/.test(t))], [true, []]);
  eq('#672 … and it is repaired', [missing(['MOJE A2', 'CIZI'], drive.content), missing(['MOJE A2', 'CIZI'], JSON.stringify(s.shown)), await db.sync_queue.where('key').equals(id).count()], [[], [], 0]);
  s.retire();
}
{
  // The first start after an update: the base has no line, others saved without and then with marks.
  for (const unsent of [false, true]) {
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    await putDoc({ key: `base:drive:u13:${id}`, content: drive.content, version: String(drive.version) });
    await putDoc({ key: `cache:drive:u13:${id}`, content: drive.content });
    await putDoc({ key: `verify:drive:u13:${id}`, content: 'AAAAAAAA' });
    drive.write(edit(drive.content, 'b3', 'V1'));
    drive.write(edit(drive.content, 'b3', 'V2'));
    const b = new Device('u14', drive, id, 'b4');
    await b.open();
    setCurrentAccount('u14');
    await b.type('V3');
    await b.settle(drive.io());
    const newest = drive.content;
    if (unsent) {
      const a = new Device('u13', drive, id, 'b2');
      a.cur = (await getDoc(`base:drive:u13:${id}`))!.content!;
      setCurrentAccount('u13');
      await a.type('MOJE');
      const io = drive.io();
      await a.settle(io);
      eq('after an update: own unsent work merged as before, no copy', [missing(['V1', 'V2', 'V3', 'MOJE'], drive.content), missing(['V1', 'V2', 'V3'], a.cur), io.copies.length], [[], [], 0]);
      continue;
    }
    const s = await storeFor('u13', drive);
    eq('after an update: the check of an old save queues nothing', await s.st.verifyDrive(id, 'u13'), 'ok');
    await s.open(id);
    await s.flush(id);
    eq('after an update: opening shows what Drive has, never the old version', [missing(['V1', 'V2', 'V3'], JSON.stringify(s.shown)), drive.content === newest, s.io.copies.length], [[], true, 0]);
    s.retire();
  }
}
{
  // Noted as sent by an app from before the marks, but it never got there (or was overwritten): not an ancestor.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const [a, b] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3')];
  await a.open();
  await b.open();
  setCurrentAccount('u1');
  await b.type('DRUHY');
  await b.settle(drive.io());
  setCurrentAccount('u0');
  await a.type('NEODESLANO');
  await putDoc({ key: `sent:drive:u0:${id}`, content: a.cur });
  const io = drive.io();
  await a.settle(io);
  eq('after an update: a snapshot only noted as sent is not taken for contained', [missing(['DRUHY', 'NEODESLANO'], drive.content), missing(['DRUHY', 'NEODESLANO'], a.cur), io.copies.length], [[], [], 0]);
}
{
  // The first save after an update: the base (saved by the old app over marked saves) is still what Drive has.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  await writeOver(drive, drive.content, 'b3', 'ZNACENE');
  drive.write(edit(drive.content, 'b4', 'STAROU'));
  const a = new Device('u0', drive, id, 'b2');
  await a.open();
  setCurrentAccount('u0');
  await a.type('MOJE');
  drive.calls = [];
  const io = drive.io();
  await a.settle(io);
  eq('after an update: saves already in the base are not looked for, no copy', [drive.calls, io.copies.length, missing(['ZNACENE', 'STAROU', 'MOJE'], drive.content)], [['state', 'state', 'upload'], 0, []]);
}
{
  // The storage is full of earlier versions: they make room for a save.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const s = await storeFor('u15', drive);
  await s.open(id);
  await s.save('b2', 'JEDNA');
  await s.flush(id);
  eq('earlier versions are kept', (await H.readHistory('u15', id)).length > 0, true);
  let full = true;
  const seen = async () => (full = (await db.docs.where('key').startsWith('hver:').count()) > 0);
  const refuse = (m: { key?: string }) => {
    if (full && /^cache:/.test(String(m.key))) throw new Error('QuotaExceededError');
  };
  const creating = (_k: unknown, o: unknown) => refuse(o as { key?: string });
  const updating = (_m: unknown, _k: unknown, o: unknown) => refuse(o as { key?: string });
  const deleting = (k: unknown) => {
    if (/^hver:/.test(String(k))) full = false;
  };
  db.docs.hook('creating', creating as never);
  db.docs.hook('updating', updating as never);
  db.docs.hook('deleting', deleting as never);
  await seen();
  await s.save('b2', 'PLNO');
  db.docs.hook('creating').unsubscribe(creating as never);
  db.docs.hook('updating').unsubscribe(updating as never);
  db.docs.hook('deleting').unsubscribe(deleting as never);
  eq('full storage: earlier versions make room, the save is stored', [full, missing(['PLNO'], (await getDoc(`cache:drive:u15:${id}`))?.content)], [false, []]);
  await s.flush(id);
  s.retire();
}
{
  // An earlier version put back by hand on drive.google.com: taken as it is, never undone by an opening.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const s1 = await storeFor('u10', drive);
  await s1.open(id);
  await s1.save('b2', 'STARSI');
  await s1.flush(id);
  s1.retire();
  const older = drive.content;
  const s2 = await storeFor('u11', drive);
  await s2.open(id);
  await s2.save('b3', 'ZRUSENE');
  await s2.flush(id);
  s2.retire();
  drive.write(older);
  const s3 = await storeFor('u11', drive);
  await s3.open(id);
  await s3.flush(id);
  eq('an earlier version put back by hand stays: shown, nothing uploaded over it', [drive.content === older, missing(['STARSI', 'ZRUSENE'], JSON.stringify(s3.shown)), await db.sync_queue.where('key').equals(id).count()], [true, ['ZRUSENE'], 0]);
  s3.retire();
}
{
  // The file is gone when asked after the start: asked once, not at every start again.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  await putDoc({ key: `verify:drive:u12:${id}`, content: 'AAAAAAAA' });
  const s = await storeFor('u12', drive, 20);
  s.io.state = async () => {
    throw new DriveError('Soubor není.', 404);
  };
  for (let i = 0; i < 100 && (await getDoc(`verify:drive:u12:${id}`)); i++) await wait(10);
  eq('the check of a file that is gone isn’t repeated', await getDoc(`verify:drive:u12:${id}`), undefined);
  s.retire();
}
{
  // #675: online may be only a guess (an outage's report taken back) – a check that failed for the network is asked again.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  await putDoc({ key: `verify:drive:u675:${id}`, content: 'AAAAAAAA' });
  const by = {};
  connectivity.report(false, by);
  const s = await storeFor('u675', drive, 20);
  let asked = 0;
  s.io.state = async () => {
    if (++asked === 1) throw new Error('error sending request');
    throw new DriveError('Soubor není.', 404);
  };
  await wait(150);
  eq('down: the check waits', asked, 0);
  connectivity.release(by);
  await wait(100);
  eq('the report taken back: asked, in vain', asked, 1);
  // (The suite's other stores asked too – theirs answered and the row was done.)
  await putDoc({ key: `verify:drive:u675:${id}`, content: 'AAAAAAAA' });
  connectivity.report(false, by); // (another queue of this suite may have had an answer already)
  connectivity.report(true);
  for (let i = 0; i < 100 && (await getDoc(`verify:drive:u675:${id}`)); i++) await wait(10);
  eq('… asked again when a server answered', [asked, await getDoc(`verify:drive:u675:${id}`)], [2, undefined]);
  s.retire();
}
{
  // #682: Firebase not answering says nothing about Drive: both checks go; Drive not answering: they wait for Drive only.
  const id = file(++fileN);
  const drive = new Drive(JSON.stringify(base0()));
  const row = `verify:drive:u682:${id}`;
  await putDoc({ key: row, content: 'AAAAAAAA' });
  const by = {};
  connectivity.report(false, by, 'firebase');
  const s = await storeFor('u682', drive, 60);
  const real = s.io.state;
  let asked = 0;
  s.io.state = async () => {
    asked++;
    throw new DriveError('Soubor není.', 404);
  };
  for (let i = 0; i < 100 && (await getDoc(row)); i++) await wait(10);
  // (By this store or another one of the suite: any of them would wait.)
  eq('#682 only Firebase down: the save left by an earlier run is asked about', [connectivity.up('firebase'), await getDoc(row)], [false, undefined]);
  s.io.state = real;
  await s.open(id);
  await s.save('b2', 'SLUZBY');
  await s.flush(id);
  drive.calls = [];
  connectivity.report(false, by, 'firebase'); // (saving here reported all of it up)
  for (let i = 0; i < 100 && !drive.calls.includes('state'); i++) await wait(10);
  eq('#682 … and the one just saved', [drive.calls, connectivity.up('firebase')], [['state'], false]);
  s.retire();
  connectivity.release(by);
  connectivity.report(false, by, 'drive');
  await putDoc({ key: row, content: 'AAAAAAAA' });
  const later = await storeFor('u682', drive, 20);
  asked = 0;
  later.io.state = async () => {
    asked++;
    throw new DriveError('Soubor není.', 404);
  };
  await wait(100);
  connectivity.report(false, by, 'firebase');
  connectivity.report(true, by, 'firebase');
  await wait(50);
  eq('#682 only Drive down: not asked, also after an answer of Firebase', [asked, !!(await getDoc(row))], [0, true]);
  connectivity.report(true, by, 'drive');
  for (let i = 0; i < 100 && (await getDoc(row)); i++) await wait(10);
  eq('#682 … asked once Drive answers', await getDoc(row), undefined);
  later.retire();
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
  // Another device's write between the two readings: nothing written over it.
  const read = s.io.read;
  s.io.read = async (i) => {
    const c = await read(i);
    await writeOver(drive, drive.content, 'b4', 'MEZI', 'dmezizz');
    return c;
  };
  const revs = drive.revs.length;
  const r3 = await s.st.rewriteAt(`drive:${id}`, (c) => edit(c, 'b2', 'NE'));
  s.io.read = read;
  eq('… written between reading and writing: left alone', [r3, drive.revs.length - revs], ['changed', 1]);
  s.io.upload = async (_i, c, p) => {
    const was = drive.content;
    drive.write(c, p);
    await writeOver(drive, was, 'b3', 'NAD', 'dnadzzz');
    return drive.meta();
  };
  const r4 = await s.st.rewriteAt(`drive:${id}`, (c) => edit(c, 'b2', 'POD'));
  s.io.upload = upload;
  eq('… the answer has another write over it: said', r4, 'raced');
  // #654: the file changed while the upload was interrupted
  const asked: (string | undefined)[] = [];
  s.io.upload = async (_i, _c, _p, pos) => {
    asked.push(pos);
    throw new DriveMoved();
  };
  const at = drive.meta().headRevisionId;
  const r5 = await s.st.rewriteAt(`drive:${id}`, (c) => edit(c, 'b2', 'POSUN'));
  s.io.upload = upload;
  eq('… changed during its interrupted upload: nothing written, said as changed', [r5, asked], ['changed', [at]]);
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

{
  const id8 = (c: string) => c.repeat(8);
  const full = Object.fromEntries(Array.from({ length: 16 }, (_x, i) => [L.writerId(`p${i}`, 'u'), { n: 5, h: 'AAA' }]));
  const at = (marked: string[]) => ({ h: id8('B'), seen: full, anc: [], trusted: true, marked });
  const x = { h: id8('C'), seen: { dnovyzz: { n: 1, h: 'CCC' } }, anc: [] };
  eq('full list: a writer not in it is long contained – unless its mark is on the file or it is this device', [L.contains(at([]), x), L.contains(at(['dnovyzz']), x), L.contains(at([]), x, 'dnovyzz')], [true, false, false]);
  eq('a version from before the marks is never said to be overwritten', [L.contains({ ...at([]), anc: [id8('D')] }, { h: id8('D'), seen: {}, anc: [], raw: true }), L.contains(at([]), { h: id8('D'), seen: {}, anc: [], raw: true })], [true, true]);
  const none = L.parseMarks({});
  eq('the next number is above one only noted on the device', [L.nextN('dnovyzz', none, { dnovyzz: { n: 7, h: 'CCC' } }), L.nextN('dnovyzz', none)], [8, 1]);
  const slot = (w: string, h: string, anc: string[]) => ({ w, n: 1, h: id8(h), size: 1, anc: anc.map(id8) });
  const two = { head: null, seen: {}, slots: [slot('dprvniz', 'E', []), slot('ddruhyz', 'F', ['E'])] };
  eq('an overwritten save another one was made from comes with it; that one not found = looked for itself', [L.overwritten(two, {}).map((s) => s.w), L.overwritten(two, {}, [], [id8('F')]).map((s) => s.w)], [['ddruhyz'], ['dprvniz']]);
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
  const bodies = () => db.docs.where('key').startsWith('hver:drive:u9:h1:').toArray();
  const total = JSON.stringify([(await getDoc(H.historyKey('u9', 'h1')))!.info, (await getDoc(H.historyImagesKey('u9', 'h1')))!.info, (await bodies()).map((r) => r.content)]).length;
  eq('history: contents of dropped versions are deleted', (await bodies()).length, 2);
  eq('history: limited with the pictures counted – fewer versions of a big project', [big.length, total < 16_000, (await big[0].content())?.includes('"n":101')], [2, true, true]);
  H.setHistoryCapForTests(1000);
  await push(await v(102, 'D'));
  eq('history: nothing fits – none kept, no pictures left', [(await H.readHistory('u9', 'h1')).length, await getDoc(H.historyImagesKey('u9', 'h1')), (await bodies()).length], [0, undefined, 0]);
  H.setHistoryCapForTests();
  await push(await v(103, 'E'));
  const other = await v(104, 'F');
  await db.transaction('rw', db.docs, () => H.pushHistory('u9', 'h2', [other]));
  await db.docs.update(H.historyKey('u9', 'h1'), { updatedAt: Date.now() - 1000 });
  await H.sweepHistory(Date.now(), 7000);
  eq('history: above the limit for all projects the oldest one’s go', [(await H.readHistory('u9', 'h1')).length, (await H.readHistory('u9', 'h2')).length], [0, 1]);
  await push(await v(103, 'E'));
  await H.sweepHistory(Date.now() + 31 * 24 * 3600_000);
  eq('history: dropped after 30 days without a save', [await getDoc(H.historyKey('u9', 'h1')), await getDoc(H.historyImagesKey('u9', 'h1')), (await bodies()).length], [undefined, undefined, 0]);
}

// #654: a delivery tried again after an interrupted upload
{
  const setup = async () => {
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    const devices = [0, 1].map((i) => new Device(`u${i}`, drive, id, `b${i + 2}`));
    for (const d of devices) await d.open();
    return { drive, a: devices[0], b: devices[1] };
  };
  const as = (d: Device) => setCurrentAccount(d.uid);
  const cut = () => {
    throw new TypeError('Failed to fetch');
  };

  // The same upload again = the same marks and place (so an unfinished session can go on)
  {
    const { drive, a, b } = await setup();
    const io = drive.io();
    const asked: string[] = [];
    let fail = true;
    const real = io.upload;
    io.upload = async (id, c, props, pos) => {
      asked.push(JSON.stringify([c, props, pos]));
      if (fail) cut();
      return real(id, c, props, pos);
    };
    as(a);
    await a.type('JEDNA');
    const r = [await a.deliver(io), await a.deliver(io), await a.deliver(io)];
    eq('#654 store: an interrupted upload tried again – exactly the same one (content, marks, place)', [r, asked.length, new Set(asked).size, JSON.parse(asked[0])[2]], [[false, false, false], 3, 1, 'r0']);
    // Another save: another upload, with the next number
    await a.type('DVA');
    await a.deliver(io);
    eq('#654 store: another content – other marks', [asked.length, asked[3] === asked[0], JSON.stringify(JSON.parse(asked[3])[1]) === JSON.stringify(JSON.parse(asked[0])[1])], [4, false, false]);
    // Another device wrote meanwhile: merged first, never the interrupted one again
    as(b);
    await b.type('CIZÍ');
    await b.settle(drive.io());
    as(a);
    fail = false;
    eq('#654 store: Drive changed meanwhile – merged, both texts', [await a.settle(io), asked.slice(4).some((x) => asked.slice(0, 4).includes(x)), ['JEDNA', 'DVA', 'CIZÍ'].map((w) => textOf(drive.content).split(w).length - 1)], [true, false, [1, 1, 1]]);
  }

  // Carried out, but the answer never came: the next delivery doesn't send it again
  {
    const { drive, a, b } = await setup();
    const io = drive.io();
    const real = io.upload;
    let lost = 1;
    io.upload = async (...x) => {
      const f = await real(...x);
      if (lost-- > 0) cut();
      return f;
    };
    as(a);
    await a.type('POZDĚ');
    const first = await a.deliver(io);
    eq('#654 store: an upload whose answer was lost – done by the next delivery, not sent again', [first, await a.deliver(io), drive.revs.length], [false, true, 2]);
    await a.type('DÁL');
    await a.settle(io);
    as(b);
    await b.type('DRUHÝ');
    await b.settle(drive.io());
    eq('… and what follows: every text once, nothing left', [['POZDĚ', 'DÁL', 'DRUHÝ'].map((w) => textOf(drive.content).split(w).length - 1), await db.sync_queue.where('key').equals(a.id).count()], [[1, 1, 1], 0]);
  }

  // The file changed while the upload was interrupted (DriveMoved): merged in the same delivery
  {
    const { drive, a, b } = await setup();
    const io = drive.io();
    const real = io.upload;
    let moved = 0;
    const places: (string | undefined)[] = [];
    io.upload = async (id, c, props, pos) => {
      places.push(pos);
      if (!moved++) {
        as(b);
        await b.type('MEZITÍM');
        await b.settle(drive.io());
        as(a);
        throw new DriveMoved();
      }
      return real(id, c, props, pos);
    };
    as(a);
    await a.type('MOJE');
    eq('#654 store: changed during the interrupted upload – both texts in one delivery', [await a.deliver(io), moved, places, ['MOJE', 'MEZITÍM'].map((w) => textOf(drive.content).split(w).length - 1)], [true, 2, ['r0', 'r1'], [1, 1]]);
  }
}

// #654: the whole way – the outbox's delivery with the real upload, the connection cut in the middle
{
  const id = file(++fileN);
  const p0 = base0();
  p0.blocks.push({ id: 'b9', type: 'action', text: 'ř'.repeat(700_000) } as (typeof p0.blocks)[number]);
  const drive = new Drive(JSON.stringify(p0));
  const a = new Device('u0', drive, id, 'b2');
  const b = new Device('u1', drive, id, 'b3');
  await a.open();
  await b.open();
  const tokens = localStorage.getItem('aidraft.google.tokens');
  const fetch0 = globalThis.fetch;
  const as = (d: Device) => {
    setCurrentAccount(d.uid);
    localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: `t-${d.uid}`, exp: Date.now() + 3_600_000, uid: d.uid }));
  };
  interface Up {
    props: Record<string, string | null>;
    got: Uint8Array;
  }
  const ups: Up[] = [];
  let parts: string[] = [];
  let cutAt = 0;
  let away = false;
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (away) throw new TypeError(`error sending request for url (${url})`);
    const u = new URL(url);
    const n = u.searchParams.get('upload_id');
    if (n) {
      const s = ups[Number(n)];
      const range = (init.headers as Record<string, string>)['Content-Range'];
      if (range?.startsWith('bytes */')) {
        parts.push('?');
        return new Response(null, { status: 308, headers: s.got.length ? { Range: `bytes=0-${s.got.length - 1}` } : {} });
      }
      const from = range ? Number(/bytes (\d+)-/.exec(range)![1]) : 0;
      parts.push(String(from));
      const body = init.body as Uint8Array;
      const part = cutAt ? body.slice(0, cutAt) : body;
      const got = new Uint8Array(from + part.length);
      got.set(s.got.slice(0, from));
      got.set(part, from);
      s.got = got;
      if (cutAt) {
        away = true;
        throw new TypeError(`error sending request for url (${url})`);
      }
      drive.write(new TextDecoder().decode(got), s.props);
      return answer({ id, name: id, modifiedTime: '', ...drive.meta() });
    }
    if (u.searchParams.get('uploadType') === 'resumable') {
      ups.push({ props: (JSON.parse(init.body as string) as { appProperties: Up['props'] }).appProperties, got: new Uint8Array(0) });
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=resumable&upload_id=${ups.length - 1}` } });
    }
    return answer({ id, ...drive.meta() });
  }) as typeof fetch;
  const io = drive.io();
  io.upload = (i, c, props, pos) => updateDriveProject(i, c, props, pos);

  as(a);
  await a.type('VELKÝ');
  cutAt = 800_000;
  const first = await a.deliver(io);
  const err = last as Error;
  cutAt = 0;
  away = false;
  parts = [];
  eq('#654 whole: cut – waits in the outbox, the error without the address', [first, err.message, /upload_id/.test(String(err.stack))], [false, 'error sending request for url (Google Disk)', false]);
  eq('… the next delivery sends only the rest, in one upload, one revision, nothing left', [await a.deliver(io), parts, ups.length, drive.revs.length, drive.content === a.cur, await db.sync_queue.where('key').equals(id).count()], [true, ['?', '800000'], 1, 2, true, 0]);

  // Another device saves during the outage: the interrupted upload is never finished, both texts are there
  await a.type('PŘERUŠENÝ');
  cutAt = 800_000;
  await a.deliver(io);
  cutAt = 0;
  away = false;
  as(b);
  await b.type('KOLEGA');
  await b.settle(drive.io());
  as(a);
  parts = [];
  eq('#654 whole: another device saved meanwhile – merged, a new upload from the start', [await a.settle(io), parts.includes('800000'), ['VELKÝ', 'PŘERUŠENÝ', 'KOLEGA'].map((w) => textOf(drive.content).split(w).length - 1)], [true, false, [1, 1, 1]]);
  globalThis.fetch = fetch0;
  if (tokens) localStorage.setItem('aidraft.google.tokens', tokens);
  else localStorage.removeItem('aidraft.google.tokens');
}

// ------------------------------------------------------------------ #693: the device's storage is (nearly) full
{
  /** What the device refuses to write while `on` (a row of the outbox or of the documents). */
  const full = { on: false, item: (_row: { key: string; uid?: string; payload?: unknown }) => false as boolean, doc: (_key: string) => false as boolean, clear: false };
  const adding = (_k: unknown, row: { key: string; uid?: string }) => {
    if (full.on && full.item(row)) throw new Error('QuotaExceededError');
  };
  const removing = () => {
    if (full.clear) throw new Error('QuotaExceededError');
  };
  const creatingDoc = (k: unknown) => {
    if (full.on && full.doc(String(k))) throw new Error('QuotaExceededError');
  };
  // (Emptying a row takes no room.)
  const updatingDoc = (m: unknown, k: unknown) => void ((m as { content?: unknown }).content !== '' && creatingDoc(k));
  db.sync_queue.hook('creating', adding as never);
  db.sync_queue.hook('deleting', removing as never);
  db.docs.hook('creating', creatingDoc as never);
  db.docs.hook('updating', updatingDoc as never);
  const old = copyConflictId('drive', 'f0', '1');
  const reset = () => Object.assign(full, { on: false, item: () => false, doc: () => false, clear: false });
  const as = (d: Device) => setCurrentAccount(d.uid);
  const newestOf = async (d: Device) => (await db.sync_queue.where('key').equals(d.id).and((i) => i.uid === d.uid).sortBy('seq')).pop()?.payload as string | undefined;
  /** A delivery that ends right after it: nothing of what the outbox does then happens (the app crashed). */
  const deliverThenCrash = async (d: Device, io: DriveIO) => {
    const at = await newestOf(d);
    if (at === undefined) return null;
    return deliverDriveSnapshot(d.id, at, io, undefined, { uid: d.uid, legacy: false }).then(() => null, (e: unknown) => e);
  };
  const lists = (c: string) => (normalizeProject(JSON.parse(c)).mergeConflicts ?? []).map((x) => x.id);
  const devicesOn = async () => {
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    const [a, b] = [new Device('u0', drive, id, 'b2'), new Device('u1', drive, id, 'b3')];
    await a.open();
    await b.open();
    return { id, drive, a, b };
  };

  {
    // The merge doesn't fit into the outbox, the app crashes right after the delivery
    const { drive, a, b } = await devicesOn();
    as(b);
    await b.type('DRUHY');
    await b.settle(drive.io());
    as(a);
    await a.type('PRVNI');
    const before = drive.content;
    full.item = (row) => row.uid === 'u0';
    full.on = true;
    const err = await deliverThenCrash(a, drive.io());
    eq('#693 the merge can’t be kept in the device: nothing sent, Drive keeps the newer version, a refusal that says why', [drive.content === before, (err as { code?: string } | null)?.code ?? null, textOf(await newestOf(a)).includes('PRVNI')], [true, 'device-full', true]);
    reset();
    await a.settle(drive.io());
    eq('#693 … after a crash and with room again: both texts, each once', [missing(['PRVNI', 'DRUHY'], drive.content), twice(['PRVNI', 'DRUHY'], drive.content)], [[], []]);
  }
  {
    // … and another device writes at the very moment of the upload
    const { drive, a, b } = await devicesOn();
    as(b);
    await b.type('DRUHY');
    await b.settle(drive.io());
    as(a);
    await a.type('PRVNI');
    full.item = (row) => row.uid === 'u0';
    full.on = true;
    const io = drive.io();
    const up = io.upload;
    let first = true;
    io.upload = async (...x) => {
      if (first) {
        first = false;
        as(b);
        await b.type('TRETI');
        await b.settle(drive.io());
        as(a);
      }
      return up(...x);
    };
    await deliverThenCrash(a, io);
    reset();
    await a.settle(io);
    as(b);
    await b.type('CTVRTY');
    await b.settle(drive.io());
    eq('#693 … another device writes during the upload: nothing lost', [missing(['PRVNI', 'DRUHY', 'TRETI', 'CTVRTY'], drive.content), twice(['PRVNI', 'DRUHY', 'TRETI', 'CTVRTY'], drive.content)], [[], []]);
  }
  /** Drive's version has records in its conflict list; the device has no base of the project. */
  const noBase = async () => {
    const x = await devicesOn();
    const r = normalizeProject(JSON.parse(x.drive.content));
    r.blocks.find((q) => q.id === 'b3')!.text += ' DRUHY';
    r.mergeConflicts = [{ id: old, state: 'open', kind: 'copy', copy: { file: 'Starší kopie', src: 'drive' }, at: '2026-12-20T10:00:00.000Z' }];
    x.drive.write(JSON.stringify(r));
    as(x.a);
    await db.docs.delete(`base:drive:u0:${x.id}`);
    return x;
  };
  {
    // A newer version saved while the conflict copy is being made
    const { id, drive, a } = await noBase();
    await a.type('PRVNI');
    const io = drive.io();
    const copy = io.copy!;
    let made = 0;
    io.copy = async (...x) => {
      if (!made++) await a.type('NOVEJSI');
      return copy(...x);
    };
    const err = await deliverThenCrash(a, io);
    // … kept on the device with the base, not only in memory
    const kept = (JSON.parse((await getDoc(`cnote:drive:${id}`))?.content ?? '[]') as unknown[]).length;
    await a.settle(io);
    const ids = lists(drive.content);
    eq('#693 no base, saved while the copy is made: Drive’s records stay in the list, one more for the copy', [(err as { why?: string } | null)?.why, kept, missing(['PRVNI', 'NOVEJSI'], drive.content), ids.includes(old), ids.length, io.copies.length], ['merge', 2, [], true, 2, 1]);
  }
  {
    // The list with the copy's record is sent, then a crash before the outbox is cleared
    const { drive, a } = await noBase();
    await a.type('PRVNI');
    const io = drive.io();
    full.clear = true;
    await deliverThenCrash(a, io);
    reset();
    const sent = lists(drive.content).length;
    a.cur = (await newestOf(a)) ?? a.cur; // started again: what the device has
    await a.settle(io);
    await a.type('POTOM');
    await a.settle(io);
    eq('#693 no base, a crash right after the upload: the records stay in the list', [sent, lists(drive.content).length, missing(['PRVNI', 'POTOM'], drive.content), io.copies.length], [2, 2, [], 1]);
  }
  {
    // The records can't be kept in the device: nothing sent over Drive's version yet, none of them lost later
    const { drive, a } = await noBase();
    await a.type('PRVNI');
    const io = drive.io();
    const before = drive.content;
    full.doc = (k) => k.startsWith('cnote:') || k.startsWith('base:');
    full.on = true;
    const err = await deliverThenCrash(a, io);
    eq('#693 no base, no room for the records: nothing sent, said why', [drive.content === before, (err as { code?: string } | null)?.code ?? null], [true, 'device-full']);
    reset();
    await a.settle(io);
    eq('#693 … with room again: all records in the list, one copy', [lists(drive.content).length, missing(['PRVNI'], drive.content), io.copies.length], [2, [], 1]);
  }
  {
    // No room at all: no copy is made on Drive, however many versions come there meanwhile
    const { drive, a } = await noBase();
    await a.type('PRVNI');
    const io = drive.io();
    full.doc = () => true;
    full.on = true;
    const codes: unknown[] = [];
    for (const w of ['X1', 'X2']) {
      drive.write(edit(drive.content, 'b4', w));
      codes.push(((await deliverThenCrash(a, io)) as { code?: string } | null)?.code);
    }
    eq('#693 no base, no room at all: no conflict copy made at every try', [codes, io.copies.length], [['device-full', 'device-full'], 0]);
    reset();
    await a.settle(io);
    eq('#693 … with room: one copy, all sent', [io.copies.length, missing(['X1', 'X2'], io.copies[0]), missing(['PRVNI'], drive.content)], [1, [], []]);
  }
  for (const noted of [true, false]) {
    // The base can't be written after the upload (nor, before it, the note of what is being sent): still in the
    // outbox, found on Drive by the next run
    const what = noted ? '' : ' (not even noted)';
    const { drive, a, b } = await devicesOn();
    as(b);
    await b.type('DRUHY');
    await b.settle(drive.io());
    as(a);
    await a.type('PRVNI');
    const io = drive.io();
    const up = io.upload;
    if (!noted) Object.assign(full, { on: true, doc: (k: string) => k.startsWith('sent:') });
    let ups = 0;
    io.upload = async (...x) => {
      ups++;
      const r = await up(...x);
      Object.assign(full, { on: true, doc: (k: string) => k.startsWith('base:') || (!noted && k.startsWith('sent:')) });
      return r;
    };
    const err = await deliverThenCrash(a, io);
    const left = await newestOf(a);
    eq(`#693 no room for the base after the upload${what}: the merge stays in the outbox, said that it is on Drive`, [(err as { code?: string } | null)?.code, /verze projektu je na Google Disku/.test(String(err)), missing(['PRVNI', 'DRUHY'], left), ups], ['device-full', true, [], 1]);
    const again = await deliverThenCrash(a, io);
    eq(`#693 … the next try${what}: neither sent twice nor taken for delivered`, [(again as { code?: string } | null)?.code, (await newestOf(a)) === left, ups], ['device-full', true, 1]);
    reset();
    a.cur = left!;
    const ok = await a.settle(io);
    eq(`#693 … with room${what}: done without another upload`, [ok, ups, await newestOf(a)], [true, 1, undefined]);
    io.upload = up;
    await a.type('POTOM');
    await a.settle(io);
    eq(`#693 … and nothing is lost or doubled${what}`, [missing(['PRVNI', 'DRUHY', 'POTOM'], drive.content), twice(['PRVNI', 'DRUHY', 'POTOM'], drive.content)], [[], []]);
  }
  {
    // … typed on before there is room, neither noted: this device's own upload is never merged in as another's
    const { drive, a, b } = await devicesOn();
    as(b);
    await b.type('DRUHY');
    await b.settle(drive.io());
    as(a);
    await a.type('PRVNI');
    const io = drive.io();
    const up = io.upload;
    Object.assign(full, { on: true, doc: (k: string) => k.startsWith('sent:') });
    io.upload = async (...x) => {
      const r = await up(...x);
      full.doc = (k) => k.startsWith('base:') || k.startsWith('sent:');
      return r;
    };
    await deliverThenCrash(a, io);
    a.cur = (await newestOf(a))!;
    await a.type('DALSI');
    reset();
    io.upload = up;
    await a.settle(io);
    eq('#693 no room for the note nor the base, typed on: each text once', [missing(['PRVNI', 'DRUHY', 'DALSI'], drive.content), twice(['PRVNI', 'DRUHY', 'DALSI'], drive.content), lists(drive.content).length], [[], [], 0]);
  }
  for (const withBase of [true, false]) {
    // Rows of an app before accounts: its newer copy never reached the outbox, Drive has the queued save already (that
    // app ended before clearing the outbox) – the copy is queued, never hidden by this account's first base
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    const start = drive.content;
    const queued = edit(start, 'b2', 'POSLANO');
    const newer = edit(queued, 'b2', 'NEZARAZENO');
    drive.write(queued);
    setCurrentAccount('u24');
    const acc = { uid: 'u24', legacy: true };
    await putDoc({ key: `legacy:drive:${id}`, content: 'u24' });
    if (withBase) await putDoc({ key: `base:drive:${id}`, content: start, version: '1' });
    await db.sync_queue.add({ kind: 'drive-save', key: id, payload: queued, timestamp: Date.now(), attempts: 0 });
    await wait(5);
    await putDoc({ key: `cache:drive:${id}`, content: newer });
    const io = drive.io();
    await deliverDriveSnapshot(id, queued, io, undefined, acc);
    const left = (await db.sync_queue.where('key').equals(id).sortBy('seq')).map((i) => i.payload === newer);
    await deliverDriveSnapshot(id, newer, io, undefined, acc);
    eq(`#693 an earlier version’s unsent copy${withBase ? '' : ' (no base)'} is queued, then sent`, [left, missing(['POSLANO', 'NEZARAZENO'], drive.content), await db.sync_queue.where('key').equals(id).count()], [[true], [], 0]);
  }
  {
    // The clock was set back: the copy of what the base has says it is newer – never sent over the later save
    const { id, drive, a } = await devicesOn();
    as(a);
    const now = drive.content;
    await a.type('PRVNI');
    await db.docs.put({ key: `cache:drive:u0:${id}`, content: now, updatedAt: Date.now() + 3_600_000 });
    await deliverThenCrash(a, drive.io());
    eq('#693 the clock set back: the version sent before isn’t queued again', [await newestOf(a), missing(['PRVNI'], drive.content), textOf((await getDoc(`cache:drive:u0:${id}`))?.content).includes('PRVNI')], [undefined, [], true]);
  }
  {
    // A newer copy without its mark (a save that never reached the outbox, an earlier version's): queued by the delivery
    const { id, drive, a } = await devicesOn();
    as(a);
    await a.type('PRVNI');
    await wait(5);
    const newer = edit(a.cur, 'b2', 'NEZARAZENO');
    await putDoc({ key: `cache:drive:u0:${id}`, content: newer });
    const io = drive.io();
    await deliverThenCrash(a, io);
    eq('#693 a newer copy that never reached the outbox is queued when the earlier save leaves it', [missing(['PRVNI'], drive.content), (await newestOf(a)) === newer], [[], true]);
    a.cur = newer;
    await a.settle(io);
    eq('#693 … and sent', missing(['PRVNI', 'NEZARAZENO'], drive.content), []);
  }
  {
    // An overwritten save not found, its record can't be kept; found later: merged, its record isn't left open
    const { drive, a, b } = await devicesOn();
    as(a);
    await a.type('PRVNI');
    as(b);
    await b.type('DRUHY');
    const lost = a.cur;
    drive.hidden.add(lost);
    const io = drive.io();
    const up = io.upload;
    let first = true;
    io.upload = async (...x) => {
      if (first) {
        first = false;
        as(a);
        await a.settle(drive.io());
        as(b);
      }
      return up(...x);
    };
    Object.assign(full, { on: true, doc: (k: string) => k.startsWith('cnote:') });
    last = undefined;
    const ok = await b.settle(io);
    eq('#693 an overwritten save not found and no room for its record: waits, said why', [ok, (last as { code?: string } | undefined)?.code], [false, 'device-full']);
    reset();
    drive.hidden.clear();
    await b.settle(io);
    const recs = (normalizeProject(JSON.parse(drive.content)).mergeConflicts ?? []).filter(isOverwritten);
    eq('#693 … found then: both texts, no record left open', [missing(['PRVNI', 'DRUHY'], drive.content), recs.filter((r) => r.state === 'open').length], [[], 0]);
  }
  {
    // A save that didn't fit into the outbox; the project opened again, the earlier save sent – offline it is still shown
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    const s1 = await storeFor('u22', drive);
    await s1.open(id);
    s1.io.upload = async () => {
      throw new Error('offline');
    };
    await s1.save('b2', 'JEDNA');
    full.item = (row) => String(row.payload).includes('DVE');
    full.on = true;
    await wait(5);
    await s1.save('b3', 'DVE');
    s1.retire();
    const s2 = await storeFor('u22', drive);
    await s2.open(id);
    const shown2 = missing(['JEDNA', 'DVE'], JSON.stringify(s2.shown));
    await s2.flush(id);
    const sent = missing(['JEDNA', 'DVE'], drive.content);
    s2.retire();
    reset();
    const s3 = await storeFor('u22', drive);
    const open = s3.io.open;
    s3.io.open = async () => {
      throw new Error('offline');
    };
    await s3.open(id);
    s3.io.open = open;
    const shown3 = missing(['JEDNA', 'DVE'], JSON.stringify(s3.shown));
    await s3.flush(id);
    eq('#693 a save that didn’t fit into the outbox is never hidden by an earlier one sent after it', [shown2, sent, shown3, missing(['JEDNA', 'DVE'], drive.content)], [[], ['DVE'], [], []]);
    s3.retire();
  }
  {
    // The other device's big image can't be kept on the device: the same refusal, said
    const id = file(++fileN);
    const p0 = base0();
    p0.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: p0.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
    const drive = new Drive(JSON.stringify(p0));
    const s = await storeFor('u23', drive);
    await s.open(id);
    s.shown.beatBoard.beats[0].image = 'data:image/png;base64,' + 'M'.repeat(300_000);
    await s.save('b2', 'MOJE');
    const theirs = normalizeProject(JSON.parse(edit(drive.content, 'b3', 'CIZI')));
    theirs.beatBoard.beats[0].image = 'data:image/png;base64,' + 'D'.repeat(300_000);
    drive.write(JSON.stringify(theirs));
    const before = drive.content;
    full.doc = (k) => k.startsWith('cimg:');
    full.on = true;
    told.length = 0;
    await s.flush(id);
    eq('#693 no room for the other device’s image: nothing sent, said why', [drive.content === before, s.queue.refusedAs('drive-save', id) ?? null, told.filter((t) => t.includes('plné')).length], [true, 'device-full', 1]);
    reset();
    s.queue.retryRefused(0);
    await s.flush(id);
    eq('#693 … with room: sent', missing(['MOJE', 'CIZI'], drive.content), []);
    s.retire();
  }
  {
    // The device copy could be written neither at the save nor after the upload: offline the base (newer) is shown
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    // (An earlier version's copy of it is there too: older still, never shown instead.)
    await putDoc({ key: `legacy:drive:${id}`, content: 'u20' });
    await putDoc({ key: `cache:drive:${id}`, content: drive.content });
    const s1 = await storeFor('u20', drive);
    await s1.open(id);
    await wait(5);
    full.doc = (k) => k.startsWith('cache:');
    full.on = true;
    await s1.save('b2', 'JEDNA');
    await s1.flush(id);
    reset();
    const sent = missing(['JEDNA'], drive.content);
    s1.retire();
    const s2 = await storeFor('u20', drive);
    const open = s2.io.open;
    s2.io.open = async () => {
      throw new Error('offline');
    };
    await s2.open(id);
    s2.io.open = open;
    const shown = missing(['JEDNA'], JSON.stringify(s2.shown));
    await s2.save('b3', 'DVE');
    await s2.flush(id);
    eq('#693 a device copy older than what was sent is never shown nor sent over it', [sent, shown, missing(['JEDNA', 'DVE'], drive.content)], [[], [], []]);
    s2.retire();
  }
  {
    // The open project: the user is told, once; sent as soon as there is room
    const id = file(++fileN);
    const drive = new Drive(JSON.stringify(base0()));
    const start = drive.content;
    const s = await storeFor('u21', drive);
    await s.open(id);
    await s.save('b2', 'MOJE');
    await writeOver(drive, start, 'b3', 'CIZI');
    const before = drive.content;
    full.item = (row) => row.uid === 'u21';
    full.on = true;
    told.length = 0;
    await s.flush(id);
    s.queue.retryRefused(0);
    await s.flush(id);
    const says = told.filter((t) => t.includes('zařízení'));
    eq('#693 the open project: told once why it waits, the other device’s text stays on Drive', [says.length, /plné/.test(says[0] ?? ''), s.queue.refusedAs('drive-save', id) ?? null, drive.content === before, missing(['MOJE'], JSON.stringify(s.shown))], [1, true, 'device-full', true, []]);
    reset();
    s.queue.retryRefused(0);
    await s.flush(id);
    eq('#693 … then sent with both texts', [missing(['MOJE', 'CIZI'], drive.content), twice(['MOJE', 'CIZI'], drive.content), missing(['MOJE', 'CIZI'], JSON.stringify(s.shown))], [[], [], []]);
    s.retire();
  }
  db.sync_queue.hook('creating').unsubscribe(adding as never);
  db.sync_queue.hook('deleting').unsubscribe(removing as never);
  db.docs.hook('creating').unsubscribe(creatingDoc as never);
  db.docs.hook('updating').unsubscribe(updatingDoc as never);
}

void currentAccount;
console.log(`${count} checks`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
