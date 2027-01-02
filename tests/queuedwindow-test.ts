// #833: what another window of the device has in the queue is shown in this one too, connected or not – closed, crashed or
// still open. Only shown: it is sent from the queue as before, never queued again, and everybody has it once.
import './offline-setup';
import * as Y from 'yjs';
import type { CollabSession as Session } from '../src/cloud/session';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { finish, CollabSession, REMOTE_ORIGIN, Server, SyncEngine, busy, copy, cut, db, eq, fire, first, getDoc, left, me, more, news, notes, opened, own, p0, putDoc, queued, real, seed, syncQueue, text, told, until, wait, waits, write } from './twowindows';

// ------------------------------------------------------------------ what the other window has in the queue (#833)
/** The other window says so, as `OtherWindows.tell` does (one process: its own channel never hears itself). */
const edits = new BroadcastChannel('aidraft-edits');
const wrote = (pid: string, uid = 'u1', what = 'wrote') => edits.postMessage({ t: 'edits', what, pid, uid, win: 'jine' });
/** How many edits are put into the queue meanwhile. */
async function adding(f: () => Promise<unknown>): Promise<number> {
  const one = syncQueue.enqueue;
  let n = 0;
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    n += x[2].length;
    return real.apply(this, x);
  } as typeof real;
  syncQueue.enqueue = function (this: typeof syncQueue, ...x: Parameters<typeof one>) {
    n++;
    return one.apply(this, x);
  } as typeof one;
  await f();
  syncQueue.enqueueAll = real;
  syncQueue.enqueue = one;
  return n;
}
const mineIn = (s: Session, client: number) => (s as unknown as { ancestors: { isMine(k: string): boolean } }).ancestors.isMine(`${client}:0`);
const seqs = async (pid: string) => (await db.sync_queue.where('key').equals(pid).primaryKeys()).join();
const put = (pid: string, u: Uint8Array, uid = 'u1') => db.sync_queue.add({ kind: 'yjs', key: pid, payload: u, timestamp: Date.now(), attempts: 0, uid });

for (const role of ['editor', 'owner'] as const) for (const how of ['closed', 'crashed', 'open'] as const) {
  const name = `in the queue, offline, ${role}, the other window ${how}`;
  const pid = `p833${role}${how}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server, role), await opened(pid, server, role)];
  write(a, more(' Jedno'));
  write(a, more(' slovo.'));
  await until(() => a.stored);
  if (how === 'closed') await a.stop();
  if (how === 'crashed') cut(a);
  const had = await seqs(pid);
  const n = await adding(async () => {
    wrote(pid, 'u1', how === 'closed' ? 'left' : 'wrote');
    eq(`${name}: shown`, [await until(() => text(b) === 'Petr jde. Jedno slovo.', 4_000), text(b), told(b)], [true, 'Petr jde. Jedno slovo.', []]);
    await wait(100);
  });
  eq(`${name}: only shown – not queued again, nothing sent or removed`, [n, (await seqs(pid)) === had, server.sent.length], [0, true, 0]);
  eq(`${name}: it is this device's own`, mineIn(b, a.engine.doc.clientID), true);
  const again = await adding(async () => {
    await (how === 'open' ? Promise.all([a.start(), b.start()]) : b.start());
    await until(async () => (await queued(pid)) === 0);
  });
  eq(`${name}: connected: sent once, everybody has it once`, [again, server.sent.length, server.shows.blocks[1].text, text(b), told(b), how === 'open' ? text(a) : text(b)], [0, 1, 'Petr jde. Jedno slovo.', 'Petr jde. Jedno slovo.', [], 'Petr jde. Jedno slovo.']);
  if (how === 'open') await a.stop();
  await b.stop();
  const c = await opened(pid, server, role);
  eq(`${name}: opened again: once`, [text(c), told(c)], ['Petr jde. Jedno slovo.', []]);
  await c.stop();
}
{
  // A part in the queue, the rest only beside the copy.
  const pid = 'p833half';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, more(' Fronta'));
  await until(() => a.stored);
  wrote(pid);
  eq('a part of it in the queue: shown before the rest is there', await until(() => text(b) === 'Petr jde. Fronta'), true);
  busy(() => {
    write(a, more(' a konec.'));
    a.storeNow();
    cut(a);
  });
  news(pid);
  eq('… the rest beside the copy: whole', [await until(() => text(b) === 'Petr jde. Fronta a konec.'), told(b), await until(() => !left(pid).length)], [true, [], true]);
  await b.start();
  eq('… everybody has it once', [await until(async () => (await queued(pid)) === 0), server.shows.blocks[1].text, text(b)], [true, 'Petr jde. Fronta a konec.', 'Petr jde. Fronta a konec.']);
  await b.stop();
}
{
  // Nobody says anything: found when the user comes back to the window, at once.
  const pid = 'p833focus';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  write(a, more(' Potichu.'));
  await until(() => a.stored);
  fire('focus');
  eq('back in the window: shown', await until(() => text(b) === 'Petr jde. Potichu.'), true);
  cut(a);
  cut(b);
}
{
  // Both open and written in: each shows the other's, the paragraph in progress keeps its words; then crashed in between.
  const pid = 'p833both';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(b, (p) => void (p.blocks[1].text = `Ráno ${p.blocks[1].text}`));
  write(a, more(' Konec.'));
  await until(() => a.stored && b.stored);
  wrote(pid);
  const all = 'Ráno Petr jde. Konec.';
  eq('both write into one paragraph: each shows both, no conflict', [await until(() => text(a) === all && text(b) === all), text(a), text(b), told(a), told(b)], [true, all, all, [], []]);
  write(a, (p) => (p.schedule.days[0].notes = 'První'));
  await until(() => a.stored);
  wrote(pid);
  await until(() => notes(b) === 'První');
  write(b, (p) => (p.schedule.days[0].notes = 'Druhá'));
  await until(() => b.stored);
  wrote(pid);
  eq('one field after the other: the later one, no conflict', [await until(() => notes(a) === 'Druhá'), notes(b), told(a), told(b)], [true, 'Druhá', [], []]);
  cut(b); // (between what it showed and the sending)
  const n = await adding(async () => {
    await a.start();
    await until(async () => (await queued(pid)) === 0);
  });
  eq('… one crashed, the other connected: all of it once, no conflict', [n, server.shows.blocks[1].text, server.shows.schedule.days[0].notes, server.shows.mergeConflicts?.length ?? 0, text(a)], [0, all, 'Druhá', 0, all]);
  await a.stop();
  const c = await opened(pid, server);
  eq('… the crashed one opened again', [text(c), notes(c), told(c)], [all, 'Druhá', []]);
  await c.stop();
}
{
  // The very same field at once, neither knowing of the other: one is shown, the other one told once – never lost silently.
  const pid = 'p833same';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, (p) => (p.schedule.days[0].notes = 'Okno A'));
  write(b, (p) => (p.schedule.days[0].notes = 'Okno B'));
  await until(() => a.stored && b.stored);
  wrote(pid);
  const both = (s: Session) => (s.read(p0), [notes(s), ...told(s)].sort().join());
  eq('the same field at the same moment: both versions are there, in both windows', [await until(() => both(a) === 'Okno A,Okno B' && both(b) === 'Okno A,Okno B'), notes(a) === notes(b)], [true, true]);
  await Promise.all([a.start(), b.start()]);
  await until(async () => (await queued(pid)) === 0);
  b.read(p0);
  eq('… still one record once connected', told(b).length, 1);
  await Promise.all([a.stop(), b.stop()]);
}
{
  // A collaborator changed another field of the same day meanwhile: both are there.
  const pid = 'p833jana';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, (p) => (p.schedule.days[0].notes = 'Moje'));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => notes(b) === 'Moje');
  server.edits((p) => (p.schedule.days[0].title = 'Jana'));
  await b.start();
  const day = b.read(p0).schedule.days[0];
  eq('a collaborator changed another field of it meanwhile: both are there, no conflict', [day.notes, day.title, told(b)], ['Moje', 'Jana', []]);
  await b.stop();
}
{
  // Only being opened: nothing is put into it under its hands, and nothing is missed.
  const pid = 'p833load';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  const b = new CollabSession(server.transport(), 'editor', me, { remote() {}, peers() {}, status() {} } as never, pid);
  await b.loadPersisted();
  write(a, more(' Mezitím.'));
  await until(() => a.stored);
  wrote(pid);
  await wait(1_400);
  eq('being opened: waits', text(b), 'Petr jde.');
  b.markReady();
  b.read(p0);
  eq('… opened: shown', await until(() => text(b) === 'Petr jde. Mezitím.'), true);
  cut(a);
  cut(b);
}
{
  // Whose it is, and who may take nothing.
  const pid = 'p833who';
  await copy(pid);
  await copy('p833elsewhere');
  const server = new Server();
  const [a, v, l, b] = [await opened(pid, server), await opened(pid, server, 'viewer'), await opened(pid, server), await opened(pid, server)];
  l.noAccess = 'pryč';
  const theirs = new SyncEngine();
  Y.applyUpdate(theirs.doc, seed);
  const p = theirs.read(p0);
  p.blocks[1].text = 'Cizí text.';
  theirs.pushBlocks(p.blocks);
  const foreign = Y.encodeStateAsUpdate(theirs.doc, Y.encodeStateVector(first.doc));
  await put(pid, foreign, 'u2');
  await put('p833elsewhere', foreign);
  wrote(pid, 'u2');
  wrote('p833elsewhere');
  write(a, more(' Moje.'));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => text(b) === 'Petr jde. Moje.');
  await wait(300);
  eq('another account\'s and another project\'s: never shown', [text(b), mineIn(b, theirs.doc.clientID)], ['Petr jde. Moje.', false]);
  eq('only to be read, without access: as before', [text(v), text(l)], ['Petr jde.', 'Petr jde.']);
  [v, l, b].forEach(cut);
  await db.sync_queue.clear();
}
for (const stored of [true, false]) {
  // The other window was connected a moment longer: what it wrote goes on from a collaborator's words.
  const pid = `p833more${stored}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const jana = server.edits(more(' Jana'));
  Y.applyUpdate(a.engine.doc, jana, REMOTE_ORIGIN);
  a.read(p0);
  write(a, more(' spí.'));
  await until(() => a.stored);
  await a.persistNow();
  cut(a);
  if (!stored) await db.docs.delete(`y:u1:${pid}`);
  wrote(pid);
  const n = await adding(async () => {
    if (stored) eq('it goes on from what isn\'t here yet, the copy has it: shown whole', [await until(() => text(b) === 'Petr jde. Jana spí.'), b.incomplete, told(b)], [true, false, []]);
    else {
      await wait(1_500);
      eq('… nowhere on the device: waits, nothing broken', [text(b), b.incomplete], ['Petr jde.', false]);
    }
    if (stored) eq('… the collaborator\'s words aren\'t taken for this device\'s', [mineIn(b, [...Y.parseUpdateMeta(jana).to.keys()][0]), mineIn(b, a.engine.doc.clientID)], [false, true]);
    await b.start();
    await until(async () => (await queued(pid)) === 0);
  });
  eq('… connected: everybody has it once, nothing queued again', [n, text(b), server.shows.blocks[1].text, server.sent.length], [0, 'Petr jde. Jana spí.', 'Petr jde. Jana spí.', 1]);
  await b.stop();
}
{
  // Refused at first, so the queue has it after the one that goes on from it.
  const pid = 'p833order';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  const made: Uint8Array[] = [];
  a.engine.doc.on('update', (u: Uint8Array) => void made.push(u));
  busy(() => {
    write(a, more(' Dřív'));
    write(a, more(' potom.'));
  });
  cut(a);
  for (const u of made.reverse()) await put(pid, u);
  await put(pid, new Uint8Array([9, 9, 9]));
  wrote(pid);
  eq('in another order, one unreadable: shown whole', [await until(() => text(b) === 'Petr jde. Dřív potom.'), b.incomplete], [true, false]);
  cut(b);
  await db.sync_queue.clear();
}
for (const confirmed of [true, false]) {
  // Both connect at once: the other window sends everything between the server's content and the look at the queue.
  const pid = `p833race${confirmed}`;
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  write(a, more(' Naráz.'));
  write(a, (p) => void (p.blocks[1].text = p.blocks[1].text.replace('Petr ', '')));
  await until(() => a.stored);
  cut(a);
  const b = await opened(pid, server); // (it has them from the queue)
  await until(() => text(b) === 'jde. Naráz.');
  const t = (b as unknown as { transport: Transport }).transport;
  const start = t.start.bind(t);
  t.start = (async (h: TransportHandlers, state: () => Uint8Array) => {
    await start(h, state);
    const rows = await db.sync_queue.where('key').equals(pid).toArray();
    // (Not known to have arrived: and it didn't.)
    if (confirmed) for (const r of rows) Y.applyUpdate(server.doc, r.payload as Uint8Array);
    if (confirmed) await putDoc({ key: `ysent:u1:${pid}`, info: { [a.engine.doc.clientID]: Y.getState(server.doc.store, a.engine.doc.clientID), d: Date.now() }, updatedAt: Date.now() } as never);
    await db.sync_queue.bulkDelete(rows.map((r) => r.seq!));
  }) as Transport['start'];
  const n = await adding(() => b.start());
  await until(() => server.shows.blocks[1].text === 'jde. Naráz.');
  eq(confirmed ? 'sent by the other one while this one was connecting: not queued again' : '… not known to have arrived: queued rather than lost', [n, text(b), server.shows.blocks[1].text], [confirmed ? 0 : 1, 'jde. Naráz.', 'jde. Naráz.']);
  await b.stop();
  await db.sync_queue.clear();
}
for (const gone of ['all', 'text'] as const) {
  // Sent by the other window before this one began to connect; the server's content comes from an older cache.
  const pid = `p833cache${gone}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, more(' Naráz.'));
  write(a, (p) => void (p.blocks[1].text = p.blocks[1].text.replace('Petr ', '')));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => text(b) === 'jde. Naráz.');
  const rows = await db.sync_queue.where('key').equals(pid).toArray();
  await putDoc({ key: `ysent:u1:${pid}`, info: { [a.engine.doc.clientID]: 1e9, ...(gone === 'all' ? { d: Date.now() } : {}) }, updatedAt: Date.now() } as never);
  await db.sync_queue.bulkDelete(rows.map((r) => r.seq!));
  const n = await adding(() => b.start());
  eq(gone === 'all' ? 'sent before this one connected, the server\'s content from a cache: not queued again' : '… its deletion not known to have arrived: queued', [n, text(b)], [gone === 'all' ? 0 : 1, 'jde. Naráz.']);
  await b.stop();
  await db.sync_queue.clear();
}
{
  // The other window wrote on from a collaborator's words; a part of it is beside the copy only.
  for (const queue of [true, false]) {
    const pid = `p833rest${queue}`;
    await copy(pid);
    const server = new Server();
    const [a, b] = [await opened(pid, server), await opened(pid, server)];
    Y.applyUpdate(a.engine.doc, server.edits(more(' Jana')), REMOTE_ORIGIN);
    a.read(p0);
    if (queue) {
      write(a, more(' spí'));
      await until(() => a.stored);
    }
    await a.persistNow();
    busy(() => {
      write(a, more(' dál.'));
      a.storeNow();
      cut(a);
    });
    wrote(pid);
    news(pid);
    const all = `Petr jde. Jana${queue ? ' spí' : ''} dál.`;
    eq(`on from a collaborator's words, ${queue ? 'a part' : 'nothing'} of it in the queue: shown whole`, [await until(() => text(b) === all), text(b), told(b), await until(() => !left(pid).length)], [true, all, [], true]);
    await b.start();
    eq('… everybody has it once', [await until(async () => (await queued(pid)) === 0 && server.shows.blocks[1].text === all), text(b)], [true, all]);
    await b.stop();
  }
}
{
  // Shown from the copy, queued from beside it, and the copy can't be written: queued once, however often it is looked at.
  const pid = 'p833once';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  Y.applyUpdate(a.engine.doc, server.edits((p) => void (p.blocks[1].text = 'Jana')), REMOTE_ORIGIN);
  a.read(p0);
  write(a, more(' spí'));
  await until(() => a.stored);
  await a.persistNow();
  wrote(pid);
  await until(() => text(b) === 'Jana spí');
  busy(() => {
    write(a, more(' dál.'));
    a.storeNow();
    cut(a);
  });
  const x = b as unknown as { persist(): Promise<boolean>; takeTails(): Promise<boolean> };
  const { persist } = x;
  Object.assign(b, { persist: async () => false });
  const n = await adding(async () => {
    for (let i = 0; i < 3; i++) await x.takeTails();
  });
  eq('the copy can\'t be written: what was left is queued once only', [n, text(b), left(pid).length], [1, 'Jana spí dál.', 1]);
  Object.assign(b, { persist });
  await x.takeTails();
  eq('… written: gone', left(pid).length, 0);
  cut(b);
  await db.sync_queue.clear();
}
{
  // A deletion the queue refused, shown from the copy by a connected window: queued once its window is closed.
  const pid = 'p833del';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const t = (b as unknown as { transport: Transport }).transport;
  const send = t.sendBatch!.bind(t);
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  t.sendBatch = async (...x) => (await gate, send(...x));
  await b.start();
  Y.applyUpdate(a.engine.doc, server.edits(more(' Jana')), REMOTE_ORIGIN);
  a.read(p0);
  write(a, more(' spí.'));
  await until(() => a.stored);
  syncQueue.enqueueAll = () => Promise.resolve(false);
  write(a, (p) => void (p.blocks[1].text = p.blocks[1].text.replace('Petr ', '')));
  await until(() => (a as unknown as { unqueued: number }).unqueued === 1);
  syncQueue.enqueueAll = real;
  await a.persistNow();
  wrote(pid);
  await until(() => text(b) === 'jde. Jana spí.');
  a.storeNow();
  cut(a);
  news(pid);
  await until(() => !left(pid).length);
  go();
  eq('a deletion the queue refused, shown from the copy: sent too', [text(b), await until(() => server.shows.blocks[1].text === 'jde. Jana spí.'), server.shows.blocks[1].text], ['jde. Jana spí.', true, 'jde. Jana spí.']);
  await b.stop();
}
{
  // One after another, each right after the last one looked at; the other window's copy never written.
  const pid = 'p833next';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  Object.assign(a, { persist: async () => false });
  const shown: boolean[] = [];
  let all = 'Petr jde.';
  for (const w of [' Jedna', ' dvě', ' tři']) {
    write(a, more(w));
    all += w;
    await until(() => a.stored);
    wrote(pid);
    shown.push(await until(() => text(b) === all));
  }
  eq('one after another: none is left out', shown, [true, true, true]);
  cut(a);
  cut(b);
  await db.sync_queue.clear();
}
{
  // The queue refused one edit and took the next one, the copy has both, this window is connected: neither is lost for the others.
  const pid = 'p833gap';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const t = (b as unknown as { transport: Transport }).transport;
  const send = t.sendBatch!.bind(t);
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  t.sendBatch = async (...x) => (await gate, send(...x));
  await b.start();
  syncQueue.enqueueAll = () => Promise.resolve(false);
  write(a, more(' První.'));
  await until(() => (a as unknown as { unqueued: number }).unqueued === 1);
  syncQueue.enqueueAll = real;
  write(a, more(' Druhá.'));
  await until(async () => (await queued(pid)) === 1);
  await a.persistNow();
  wrote(pid);
  await wait(1_500);
  eq('one refused, the next one in the queue: nothing shown that nobody would send', [text(b), b.incomplete], ['Petr jde.', false]);
  a.storeNow();
  cut(a);
  news(pid);
  eq('… the window closed: shown whole', await until(() => text(b) === 'Petr jde. První. Druhá.'), true);
  go();
  eq('… and sent', await until(() => server.shows.blocks[1].text === 'Petr jde. První. Druhá.'), true);
  await b.stop();
}
for (const how of ['beside', 'twice'] as const) {
  // What the closed window left has the collaborator's words, too: never taken for this device's.
  const pid = `p833words${how}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const jana = new SyncEngine();
  Y.applyUpdate(jana.doc, seed);
  const types = (t: string) => {
    const p = jana.read(p0);
    p.blocks[1].text += t;
    jana.pushBlocks(p.blocks);
    Y.applyUpdate(a.engine.doc, Y.encodeStateAsUpdate(jana.doc), REMOTE_ORIGIN);
    a.read(p0);
  };
  types(' Jana');
  if (how === 'beside') await a.persistNow();
  else {
    write(a, more(' a já'));
    await until(() => a.stored);
  }
  if (how === 'beside') types(' ještě');
  busy(() => {
    write(a, more(' spí.'));
    a.storeNow(); // (… while the copy is only being written)
  });
  if (how === 'twice') await a.persistNow();
  cut(a);
  const all = how === 'beside' ? 'Petr jde. Jana ještě spí.' : 'Petr jde. Jana a já spí.';
  wrote(pid);
  await wait(1_200);
  news(pid);
  eq(`left with a collaborator's words (${how}): shown whole, hers stay hers`, [await until(() => text(b) === all), text(b), mineIn(b, jana.doc.clientID), mineIn(b, a.engine.doc.clientID)], [true, all, false, true]);
  await until(() => !left(pid).length);
  const from = (await db.sync_queue.where('key').equals(pid).toArray()).flatMap((i) => [...Y.parseUpdateMeta(i.payload as Uint8Array).to.keys()]);
  eq('… hers not queued', from.includes(jana.doc.clientID), false);
  cut(b);
  await db.sync_queue.clear();
}
{
  // Shown from the queue, sent then from here: the copy gets it, its window wrote none.
  const pid = 'p833after';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const t = (b as unknown as { transport: Transport }).transport;
  const send = t.sendBatch!.bind(t);
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  t.sendBatch = async (...x) => (await gate, send(...x));
  await b.start();
  await until(async () => (await getDoc(`y:u1:${pid}`))!.version !== 'x');
  write(a, more(' Odesláno.'));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => text(b) === 'Petr jde. Odesláno.');
  go();
  await until(async () => (await queued(pid)) === 0);
  await wait(900);
  cut(b);
  const c = await opened(pid, new Server());
  eq('shown, sent from here, crashed: opened offline it is there', text(c), 'Petr jde. Odesláno.');
  cut(c);
}
{
  // Opened when the queue has what the copy will have only in a moment.
  const pid = 'p833early';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  Y.applyUpdate(a.engine.doc, server.edits(more(' Jana')), REMOTE_ORIGIN);
  a.read(p0);
  write(a, more(' spí.'));
  await until(() => a.stored);
  const b = await opened(pid, server);
  const was = text(b);
  await a.persistNow();
  cut(a);
  eq('opened before the copy has what the queue goes on from: shown a moment later', [was, await until(() => text(b) === 'Petr jde. Jana spí.'), b.incomplete], ['Petr jde.', true, false]);
  cut(b);
  await db.sync_queue.clear();
}
{
  // Only shown: the copy isn't written for it, nor is anything left beside it; the queue unreadable for a moment: later.
  const pid = 'p833copy';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  write(a, more(' Ukázat.'));
  await until(() => a.stored);
  cut(a);
  const get = db.sync_queue.bulkGet.bind(db.sync_queue);
  let refused = 0;
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = (k: number[]) => (refused++ ? get(k) : Promise.reject(new Error('teď ne')));
  wrote(pid);
  eq('the queue can\'t be read for a moment: shown later', [await until(() => text(b) === 'Petr jde. Ukázat.'), refused], [true, 2]);
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = get;
  await wait(700);
  eq('… the copy isn\'t written for it', (await getDoc(`y:u1:${pid}`))!.version, 'x');
  write(b, more(' A moje.'));
  await until(async () => (await getDoc(`y:u1:${pid}`))!.version !== 'x');
  cut(b);
  await db.sync_queue.clear();
  const c = await opened(pid, new Server());
  eq('… written here: it has both', text(c), 'Petr jde. Ukázat. A moje.');
  cut(c);
}
{
  // Written in the other window on and on: read at most once a second, each edit once, and never for its own typing.
  const pid = 'p833reads';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  const get = db.sync_queue.bulkGet.bind(db.sync_queue);
  const reads: number[] = [];
  (a as unknown as { offTails(): void }).offTails(); // (of one process: the messages would come to it, too)
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = (k: number[]) => (reads.push(k.length), get(k));
  write(b, more(' Sama'));
  await until(() => b.stored);
  await wait(1_200);
  eq('its own typing: the queue isn\'t read', reads.length, 0);
  const end = Date.now() + 2_500;
  let n = 0;
  while (Date.now() < end) {
    write(a, more('x'));
    n++;
    wrote(pid);
    await wait(20);
  }
  await until(() => a.stored);
  const during = reads.length;
  eq('the other one writes on and on: shown meanwhile, read once a second at most', [during >= 1 && during <= 3, (text(b) ?? '').includes('xx')], [true, true]);
  await until(() => (text(b) ?? '').split('x').length === n + 1);
  eq('… each edit read once', [(text(b) ?? '').split('x').length === n + 1, reads.reduce((x, y) => x + y, 0) <= n + 1], [true, true]);
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = get;
  cut(a);
  cut(b);
  await db.sync_queue.clear();
}
{
  // Whether an update shows whole is told without trying it – the same as Yjs does.
  const { reachWith } = await import('../src/cloud/session');
  const rnd = ((x) => () => (x = (x * 48271) % 2147483647) / 2147483647)(833);
  const docs = [1, 2, 3].map((id) => Object.assign(new Y.Doc(), { clientID: id }));
  const ups: Uint8Array[] = [];
  for (const d of docs) d.on('update', (u: Uint8Array, o: unknown) => void (o !== 'in' && ups.push(u)));
  for (let i = 0; i < 300; i++) {
    const d = docs[Math.floor(rnd() * 3)];
    const t = d.getText('t');
    const at = Math.floor(rnd() * (t.length + 1));
    if (rnd() < 0.25 && t.length > at) t.delete(at, 1);
    else if (rnd() < 0.2) d.getMap('m').set('k', new Y.Map([['v', i]]));
    else t.insert(at, 'ab');
    if (rnd() < 0.3) Y.applyUpdate(docs[Math.floor(rnd() * 3)], Y.encodeStateAsUpdate(d), 'in');
  }
  let same = 0;
  let whole = 0;
  for (let i = 0; i < 400; i++) {
    const d = new Y.Doc();
    for (const u of ups.slice(0, Math.floor(rnd() * ups.length))) if (rnd() < 0.995) Y.applyUpdate(d, u);
    const clean = new Y.Doc();
    Y.applyUpdate(clean, Y.encodeStateAsUpdate(docs[0], undefined));
    const base = rnd() < 0.5 && !d.store.pendingStructs && !d.store.pendingDs ? d : clean;
    const from = Math.floor(rnd() * ups.length);
    const u = rnd() < 0.5 ? ups[from] : Y.mergeUpdates(ups.slice(from, from + 1 + Math.floor(rnd() * 8)).filter(() => rnd() < 0.9).concat(ups[from]));
    const says = reachWith(Y.decodeStateVector(Y.encodeStateVector(base)), u);
    Y.applyUpdate(base, u);
    const is = !base.store.pendingStructs && !base.store.pendingDs;
    if (!!says === is) same++;
    if (is) whole++;
  }
  const [one, two] = [new Y.Doc(), new Y.Doc()];
  one.getText('t').insert(0, 'a');
  Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
  const sv = Y.encodeStateVector(two);
  two.getText('t').insert(1, 'b');
  const next = Y.encodeStateAsUpdate(two, sv);
  eq('the very next letter of the other one missing', [reachWith(new Map(), next), [...(reachWith(new Map([[one.clientID, 1]]), next) ?? [])].sort()], [null, [[one.clientID, 1], [two.clientID, 1]].sort()]);
  eq('whether an update shows whole: as Yjs decides', [same, whole > 50 && whole < 350], [400, true]);
}

finish();
