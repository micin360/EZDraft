/**
 * One live collaboration session: Yjs document + transport + presence, offline-first.
 *
 *  - the shared document of a project is kept in the local database (IndexedDB, key y:<pid>);
 *    it opens instantly and can be edited without a connection
 *  - every local change becomes a Yjs update in the `sync_queue` outbox; the background sync
 *    engine delivers it when the project is connected (transactional batch, then removed)
 *  - on (re)connection the server state is merged in (CRDT) and anything the server is missing is
 *    computed from state vectors and queued, so nothing is lost even if a queue entry was lost
 */
import * as Y from 'yjs';
import type { Alt, Block, ConflictPlace, Project } from '../types';
import type { Span } from '../textmarks';
import { CanvasCollection, docWriteLevel, LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine } from './engine';
import { ANC_DAYS, watchOverwrites, type AncestorRow, type Ancestors, type AncestorStore, type LeftAt } from './overwrites';
import { APP_LEVEL } from '../caps';
import { clientId, EarlierWriteArrived, NoAccessError, RoleChangedError, SharedGoneError, type Cursor, type Peer, type PresenceInfo, type Transport } from './transport';
import type { Role } from './firestore';
import { ancestorPrefix, copyKey, currentAccount, db, deleteDocs, deviceId, getDoc, goneKey, itemOwner, keysWithPrefix, legacyCopyKey, legacyShareKey, ownsLegacy, requestPersistence, shareKey, titleToldKey, updateDoc, type QueueItem } from '../local/db';
import { NotReady, syncQueue, type QueueHandler } from '../local/syncqueue';
import { connectivity } from '../local/connectivity';
import { lockApiFrom, lockBusFrom, lockName, type LockApi, type LockBus } from '../local/projectlock';
import { DOC_BYTES, UPDATE_BYTES } from './updatelog';
import { AccountChangedError } from './firestoreerrors';
import { writes } from './writes';
import { dropReplaced } from '../conflicts';
import { writingNow, writingOver } from '../writingplace';
import { beyond, deletedIn, reachOf, readHeld, toHeld, type Held, type Reach } from './heldstate';
import { dropTails, forgetTails, onTails, prefixOf, putTail, readTails, tailKey, type Tail } from './tails';

/**
 * IndexedDB key (table `docs`) of the mark "this own shared project's file was loaded without this
 * canvas collection" – kept on the device until the complete canvas was saved to the file (D-060 (1)).
 */
export const canvasMarkKey = (pid: string, col: CanvasCollection) => `canvas-unknown:${pid}:${col}`;

const PERSIST_ORIGIN = { persisted: true };
/** How long a session without access (link switched off) waits before trying again. */
const NO_ACCESS_RETRY_MS = 10 * 60_000;
/** The first retry after the access was lost while connected (#559). */
const NO_ACCESS_SOON_MS = 30_000;
const CHUNK_BYTES = 700_000;
/** A look so much later than planned (`lookLater`) = the computer slept: how long the connection has to come round. */
const LATE_LOOK_MS = 5_000;
const WAKE_MS = 15_000;

// ------------------------------------------------------------------ outbox delivery for 'yjs'

/**
 * A connected session of this window: its transport, its document, whether its role may write (a
 * viewer's session never delivers: the items stay queued for a session that may – issue #59) and its
 * account (only that account's items are delivered – issue #63).
 */
export type LiveSession = { t: Transport; doc: Y.Doc; canWrite: boolean; uid: string; /** A client whose edits are this device's. */ wrote?: (client: number) => void; /** Something left the queue. */ sent?: () => void };
/** The sessions of a window; its other windows see which projects it may write (a Web Lock held meanwhile, #672). */
export class LiveSessions extends Map<string, LiveSession> {
  private held = new Map<string, () => void>();
  constructor(
    private win: string,
    private locks: LockApi | null,
  ) {
    super();
  }
  override set(pid: string, l: LiveSession): this {
    this.free(pid);
    if (l.canWrite && this.locks) {
      let end: () => void = () => undefined;
      const over = new Promise<void>((r) => (end = r));
      this.held.set(pid, end);
      void this.locks.request(lockName.live(l.uid, pid, this.win), {}, () => over).catch(() => undefined);
    }
    return super.set(pid, l);
  }
  override delete(pid: string): boolean {
    this.free(pid);
    return super.delete(pid);
  }
  private free(pid: string) {
    this.held.get(pid)?.();
    this.held.delete(pid);
  }
}
/** Another window of this account has the project connected with the right to edit: it sends what waits. */
async function writtenElsewhere(locks: LockApi | null, uid: string | null, pid: string, win: string): Promise<boolean> {
  if (!locks || !uid) return false;
  const all = lockName.live(uid, pid, '');
  const { held } = await locks.query().catch(() => ({ held: [] as { name?: string }[] }));
  return (held ?? []).some((x) => !!x.name?.startsWith(all) && x.name !== all + win);
}
const locks = lockApiFrom(globalThis);
const live = new LiveSessions(clientId, locks);

/** How long another window has to send its own edits, and how soon after it left the project this one looks. */
const OTHERS_MS = 2_000;
const LEFT_MS = 200;
/** Longer than what is put right waits to be sent (controller.ts). */
const LEFT_SEEN_MS = 1_000;
/**
 * What another window queued and then left (the project closed, the window gone – #682): the queue wakes only for its own
 * window's edits, so an idle window with the same project open would never find out. It is told of them and lets its own
 * queue look once the one that wrote them has the project connected no more – told by its lock, freed also by a crash.
 * Never a second sender of the same rows: until then nothing is done here, afterwards the target's outbox lock decides
 * and the rows are read again under it, in their order (`exclusive`). Without Web Locks nobody would know, so nothing is
 * done (as before).
 */
export class OtherWindows {
  /** Per project: the windows that wrote, not known to have left yet, and when one last said so. */
  private wrote = new Map<string, { wins: Set<string>; at: number }>();
  private timer = 0;
  private at = 0;
  constructor(
    private live: Map<string, LiveSession>,
    private win: string,
    private locks: LockApi | null,
    private queue: Pick<typeof syncQueue, 'look'>,
    private bus: LockBus | null,
  ) {
    bus?.listen((m) => this.heard(m));
  }

  /** Who shows what the others queued, connected or not (#833). */
  private readers = new Set<(pid: string, uid: unknown) => void>();
  onNews(fn: (pid: string, uid: unknown) => void): () => void {
    this.readers.add(fn);
    return () => void this.readers.delete(fn);
  }

  /** This window queues an edit of `pid` now (told before: a crash right after is found out too) / has left `pid`. */
  tell(what: 'wrote' | 'left', pid: string, uid: string) {
    this.bus?.post({ t: 'edits', what, pid, uid, win: this.win });
  }

  private heard(m: unknown) {
    const { t, what, pid, uid, win } = (m ?? {}) as Record<string, unknown>;
    if (t !== 'edits' || typeof pid !== 'string' || typeof win !== 'string') return;
    for (const fn of [...this.readers]) fn(pid, uid);
    if (!this.locks || !this.sends(pid, uid)) return;
    const wins = this.wrote.get(pid)?.wins ?? new Set();
    this.wrote.set(pid, { wins: wins.add(win), at: Date.now() });
    this.soon(what === 'left' ? LEFT_MS : OTHERS_MS);
  }

  /** This window may send the project's edits of the account. */
  private sends(pid: string, uid: unknown): boolean {
    const l = this.live.get(pid);
    return !!l?.canWrite && l.uid === uid;
  }

  private soon(ms: number) {
    const at = Date.now() + ms;
    if (this.timer && this.at <= at) return;
    clearTimeout(this.timer);
    this.at = at;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      void this.check();
    }, ms);
  }

  private async check() {
    const held = await this.locks!.query().then((q) => new Set((q.held ?? []).map((x) => x.name)), () => null);
    for (const [pid, { wins, at }] of [...this.wrote]) {
      const uid = this.live.get(pid)?.uid;
      // Left here too, or no right to edit: whoever connects next looks at the queue by itself.
      if (!uid || !this.sends(pid, uid)) {
        this.wrote.delete(pid);
        continue;
      }
      // Only counted (offline, the other window's edits may wait here for hours); null = not known now.
      const waiting = await db.sync_queue.where('key').equals(pid).count().catch(() => null);
      // (Told a moment ago: its edit may be only being stored.)
      if (waiting === 0 && Date.now() - at >= OTHERS_MS && this.wrote.get(pid)?.at === at) this.wrote.delete(pid);
      if (!waiting || !held) continue;
      for (const w of [...wins]) if (!held.has(lockName.live(uid, pid, w))) wins.delete(w);
      if (wins.size) continue; // it sends them itself
      if (this.wrote.get(pid)?.at === at) this.wrote.delete(pid);
      this.queue.look(); // (a failure is tried again by the queue)
    }
    if (this.wrote.size) this.soon(OTHERS_MS);
  }
}

const randomHex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Outbox delivery of 'yjs' for one window (`live` = its connected sessions, `win` = its id; exported
 * for tests). The outbox is shared by all windows of the device, so:
 *  - every attempt gets its own document id (device + window + first seq + random): the update log
 *    only allows `create`, so a repeated id – a retry after an unconfirmed write, a crash before the
 *    items were removed, another window, a cleared database – would be rejected for ever and block the
 *    queue (issue #49). A duplicate document is harmless: Yjs updates are idempotent;
 *  - what was sent is applied to this window's document: items queued by another window would
 *    otherwise never show here (the transport skips the documents it sent itself);
 *  - a session without the right to write (viewer) never delivers: NotReady keeps the items (#59);
 *  - nor does a session of another account: an edit is sent only under the account that made it (#63);
 *  - nor into a document a newer app writes (#140, `f/rw` above this app's level): the items wait on the
 *    device until the app is updated (as Drive saves do, D-099).
 *    The queue hands over the items of one account at a time.
 */
export function yjsDelivery(live: Map<string, LiveSession>, win: string, locks: LockApi | null = null): QueueHandler {
  return async (items, ack) => {
    const l = live.get(items[0].key);
    const t = l?.t;
    if ((!l || !t?.sendBatch || !l.canWrite) && (await writtenElsewhere(locks, currentAccount(), items[0].key, win))) throw new NotReady('Projekt upravuje jiné okno – odešle změny to okno.', 'window');
    if (!l || !t?.sendBatch) throw new NotReady();
    // Never "delivered" by a viewer: the items would be removed without reaching the server (#59).
    if (!l.canWrite) throw new NotReady('Projekt je otevřený jen pro čtení – změny počkají na právo úprav.');
    if (items.some((i) => itemOwner(i) !== l.uid)) throw new NotReady('Změny jiného účtu – odešlou se, až se přihlásí.', 'account');
    if (docWriteLevel(l.doc) > APP_LEVEL) throw new NotReady('Sdílený projekt upravuje novější verze EZDraftu – změny se odešlou po aktualizaci EZDraftu.', 'update');
    const attempt = randomHex(4);
    const idOf = (seq: number) => `${deviceId}-${win}-${seq}-${attempt}`;
    const payloads = items.map((i) => i.payload as Uint8Array);
    const total = payloads.reduce((n, u) => n + u.length, 0);
    // (Another window of this device made some of them: this device's edits – known before `leanUpdate` applies them.)
    for (const c of clientsOf(payloads)) l.wrote?.(c);
    let out: { id: string; update: Uint8Array; seqs: number[] }[] = [];
    // Many versions of the same content (an entity with its images saved again and again) – sent as what
    // the document holds now, when that is smaller: the replaced versions are not sent at all (#30).
    if (total > DOC_BYTES && items.length > 1) {
      const lean = leanUpdate(l.doc, payloads);
      // Only when it saves at least half: otherwise the items go as they are, in commits the queue can
      // confirm one by one (a failure later in a large delivery retries only the rest). And only when it
      // goes whole, or some item would go in parts anyway: whole updates earlier versions read at once.
      const whole = (n: number) => n <= UPDATE_BYTES;
      if (lean && lean.length * 2 < total && (whole(lean.length) || !payloads.every((u) => whole(u.length)))) out =[{ id: idOf(items[0].seq!), update: lean, seqs: items.map((i) => i.seq!) }];
    }
    if (!out.length) {
      // Chronological order is kept; consecutive updates are merged into ≤ 700 kB chunks (a larger one
      // travels alone – the transport splits it into parts, D-083).
      let cur: QueueItem[] = [];
      let size = 0;
      const push = () => {
        if (!cur.length) return;
        const us = cur.map((i) => i.payload as Uint8Array);
        out.push({ id: idOf(cur[0].seq!), update: us.length === 1 ? us[0] : Y.mergeUpdates(us), seqs: cur.map((i) => i.seq!) });
        cur = [];
        size = 0;
      };
      for (const it of items) {
        const u = it.payload as Uint8Array;
        if (size + u.length > CHUNK_BYTES) push();
        cur.push(it);
        size += u.length;
      }
      push();
    }
    // What was sent goes into the session connected now (a reopened one too – a transport skips the
    // documents it sent itself); a no-op for this window's own edits.
    const applied = new Set<string>();
    const into = (ids: string[]) => {
      const now = live.get(items[0].key);
      for (const o of out) {
        if (!ids.includes(o.id) || applied.has(o.id)) continue;
        applied.add(o.id);
        if (!now) continue;
        // (Another window of this device made some of them: they are this device's edits.)
        for (const c of clientsOf([o.update])) now.wrote?.(c);
        Y.applyUpdate(now.doc, o.update, REMOTE_ORIGIN);
      }
      now?.sent?.();
    };
    // Each confirmed commit removes its items from the queue at once: a failure later in a large
    // delivery only retries the rest (#61).
    try {
      await t.sendBatch(
        out.map(({ id, update }) => ({ id, update })),
        async (ids) => {
          const now = out.filter((o) => ids.includes(o.id));
          const seqs = now.flatMap((o) => o.seqs);
          const noted = await noteSent(l.uid, items[0].key, now);
          if (seqs.length) await ack?.(seqs);
          if (!noted) await noteSent(l.uid, items[0].key, now); // (no room: there may be some now)
          into(ids);
        },
      );
    } catch (e) {
      // Not a failure: an earlier write arrived and removed some of these items – read the rest again.
      if (e instanceof EarlierWriteArrived) throw new NotReady('Dřívější zápis dorazil na server – zbytek se odešle znovu.', 'soon', true);
      if (e instanceof AccountChangedError) throw new NotReady('Přihlásil se jiný účet – změny počkají na svůj.', 'account');
      throw e;
    }
    await noteSent(l.uid, items[0].key, out.filter((o) => !applied.has(o.id)));
    into(out.map((o) => o.id));
  };
}

/**
 * The content of `payloads` as the document has it now: applied to it (they are this account's queued
 * edits), then encoded from the earliest clock they start at for each of their clients – deleted
 * versions travel as small GC records instead of their content. A superset of the payloads; null when
 * they can't be read (the caller sends them as they are).
 */
export function leanUpdate(doc: Y.Doc, payloads: Uint8Array[]): Uint8Array | null {
  try {
    const merged = Y.mergeUpdates(payloads);
    Y.applyUpdate(doc, merged, REMOTE_ORIGIN);
    const { from } = Y.parseUpdateMeta(merged);
    const sv = Y.decodeStateVector(Y.encodeStateVector(doc));
    for (const [client, clock] of from) sv.set(client, Math.min(clock, sv.get(client) ?? clock));
    return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(sv));
  } catch {
    return null;
  }
}

syncQueue.register('yjs', yjsDelivery(live, clientId, locks), { exclusive: true });
const others = new OtherWindows(live, clientId, locks, syncQueue, lockBusFrom('aidraft-edits'));
// Any write confirmed: the daily limit is not used up (#649).
writes.onSettled(() => syncQueue.limitOver());

/** How far the server has this account's edits, by client (info; `d` = when it got the last deletion): told before they leave the queue (#742). */
const sentKey = (uid: string, pid: string) => `ysent:${uid}:${pid}`;
const sentOf = (row: { info?: unknown } | undefined): Map<number, number> =>
  new Map(Object.entries(row?.info && typeof row.info === 'object' ? row.info : {}).flatMap(([c, n]) => (typeof n === 'number' && c !== 'd' ? [[Number(c), n] as const] : [])));
async function noteSent(uid: string, pid: string, sent: readonly { update: Uint8Array }[]): Promise<boolean> {
  if (!sent.length) return true;
  const to = new Map<number, number>();
  let deleted = false;
  for (const { update } of sent) {
    try {
      deleted ||= Y.decodeUpdate(update).ds.clients.size > 0;
      for (const [c, n] of Y.parseUpdateMeta(update).to) to.set(c, Math.max(n, to.get(c) ?? 0));
    } catch {
      /* unreadable */
    }
  }
  return updateDoc(sentKey(uid, pid), (old) => {
    const had = sentOf(old);
    for (const [c, n] of to) had.set(c, Math.max(n, had.get(c) ?? 0));
    const d = deleted ? Date.now() : (old?.info as { d?: unknown } | undefined)?.d;
    return { info: { ...Object.fromEntries(had), ...(d ? { d } : {}) } };
  });
}

/** The queue item is the account's (an earlier version's item: if the account owns that data). */
const mine = (i: QueueItem, uid: string) => itemOwner(i) === uid;

const payloadsOf = (items: readonly QueueItem[]) => items.map((i) => i.payload).filter((u): u is Uint8Array => u instanceof Uint8Array);
const lastOf = (items: readonly QueueItem[]) => items.reduce((n, i) => Math.max(n, i.seq ?? 0), 0);

// ------------------------------------------------------------------ session

/** The clients whose edits the updates bring. */
function clientsOf(updates: readonly unknown[]): Set<number> {
  const out = new Set<number>();
  for (const u of updates) {
    if (!(u instanceof Uint8Array)) continue;
    try {
      for (const c of Y.parseUpdateMeta(u).to.keys()) out.add(c);
    } catch {
      /* unreadable: the delivery sees to it */
    }
  }
  return out;
}

/** Where an update ends, by client. */
function endsOf(update: Uint8Array): Map<number, number> {
  try {
    return Y.parseUpdateMeta(update).to;
  } catch {
    return new Map(); // unreadable
  }
}

/** The updates, in order, have all that `update` has of these clients, without a gap. */
function covers(updates: readonly Uint8Array[], update: Uint8Array, clients: ReadonlySet<number>): boolean {
  const upTo = startsOf([update]);
  for (const u of updates) {
    const to = endsOf(u);
    for (const [c, n] of startsOf([u])) if (n <= (upTo.get(c) ?? 0)) upTo.set(c, Math.max(upTo.get(c) ?? 0, to.get(c) ?? 0));
  }
  return [...endsOf(update)].every(([c, n]) => !clients.has(c) || n <= (upTo.get(c) ?? 0));
}

/**
 * How far a document at `have` (by client) gets with the update; null = something it goes on from is missing there, so it
 * would not show whole – as `Y.applyUpdate` decides it, without a try on a copy of the document (#833). Throws when unreadable.
 */
export function reachWith(have: ReadonlyMap<number, number>, update: Uint8Array): Map<number, number> | null {
  const { structs, ds } = Y.decodeUpdate(update);
  const to = new Map(have);
  const at = (c: number) => to.get(c) ?? 0;
  for (const s of structs) {
    if (s instanceof Y.Skip) continue;
    const { client, clock } = s.id;
    if (clock > at(client)) return null;
    to.set(client, Math.max(at(client), clock + s.length));
  }
  for (const s of structs) if (s instanceof Y.Item) for (const id of [s.origin, s.rightOrigin, s.parent]) if (id instanceof Y.ID && id.clock >= at(id.client)) return null;
  for (const [c, list] of ds.clients) if (list.some((d) => d.clock + d.len > at(c))) return null;
  return to;
}

/** Where the updates begin, by client. */
function startsOf(updates: readonly Uint8Array[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const u of updates) {
    try {
      for (const [c, n] of Y.parseUpdateMeta(u).from) out.set(c, Math.min(n, out.get(c) ?? n));
    } catch {
      /* unreadable */
    }
  }
  return out;
}

/**
 * Queued edits in order, what one window made in a row together: applied as a whole it is one look for concurrent
 * edits, not tens of them, and two windows' edits are still compared (#742). A deletion alone names no
 * window: it stays with those before it.
 */
export function windowRuns(updates: readonly Uint8Array[]): Uint8Array[][] {
  const out: Uint8Array[][] = [];
  let by = '';
  for (const u of updates) {
    const who = [...clientsOf([u])].sort().join();
    if (out.length && (!who || !by || who === by)) out[out.length - 1].push(u);
    else out.push([u]);
    by = who || by;
  }
  return out;
}

/**
 * Applies queued edits; one that cannot be read is skipped – it never costs the others (#742). True = something new.
 * (In one transaction each run, never merged first: merging thousands of small updates is slow.)
 */
function applyQueued(doc: Y.Doc, updates: readonly Uint8Array[], origin?: unknown): boolean {
  let news = false;
  const on = () => (news = true);
  doc.on('update', on);
  for (const run of windowRuns(updates)) {
    Y.transact(
      doc,
      () => {
        for (const u of run) {
          try {
            Y.applyUpdate(doc, u, origin);
          } catch {
            /* skipped: it stays in the queue */
          }
        }
      },
      origin,
      false,
    );
  }
  doc.off('update', on);
  return news;
}

/** `doc` holds edits that wait for something it doesn't have yet (Yjs shows them once that arrives). */
const waitsForMore = (doc: Y.Doc) => !!doc.store.pendingStructs || !!doc.store.pendingDs;

/** Both documents hold the same edits and deletions. */
const sameState = (a: Y.Doc, b: Y.Doc) => !waitsForMore(a) && !waitsForMore(b) && Y.equalSnapshots(Y.snapshot(a), Y.snapshot(b));

/** While edits keep coming, the local copy is written at least this often (#742). */
export const PERSIST_MAX_MS = 3_000;
/** … a big one at least this often. */
const PERSIST_LONGEST_MS = 15_000;

/** When what another window left is looked for after it was told of: a hidden one may write it into the copy itself, a write to the database may come later (#788). */
const TAIL_LOOKS = [1_500, 3_000, 10_000];
/** … then this often while it can't be taken over. */
const TAIL_AGAIN_MS = 30_000;

/**
 * When the queue is read for what another window put there, after it said so (#833): it says it before the edit is stored,
 * and no more when it crashes. While it goes on writing, it is read at most once a second, only what came since.
 */
const QUEUE_LOOKS = [1_000, 3_000, 10_000];

/** The stored copy is read for what those edits go on from this often at most. */
const REST_MS = 2_000;

/** Edits of a closed window going on from the stored copy: a part of it, not another device's work. */
const TAIL_ORIGIN = { tail: true };

let ancestorsCleaned = false;
/** The kept versions of projects not opened any more: after ANC_DAYS too, once per start of the application. */
function cleanAncestors() {
  if (ancestorsCleaned) return;
  ancestorsCleaned = true;
  const old = Date.now() - ANC_DAYS * 86_400_000;
  // (Who wrote what, `c<client>`, stays with the project's local copy: a few characters each.)
  try {
    void db.docs
      .where('key')
      .startsWith('anc:')
      .filter((r) => r.updatedAt < old && !/^c\d+$/.test((r.info as AncestorRow | undefined)?.id ?? ''))
      .delete()
      .catch(() => undefined);
  } catch {
    /* storage unavailable */
  }
}

export interface SessionEvents {
  /** The shared document changed because of a collaborator (called once per frame at most). */
  remote(): void;
  peers(p: Peer[]): void;
  status(s: 'online' | 'offline' | 'error', message?: string): void;
  /** The shared copy no longer exists on the server (sharing ended). */
  gone?(): void;
  /** The owner changed this account's role since the session was opened: it is to be reopened. */
  roleChanged?(role: Role): void;
  /**
   * The account lost its access while the session was connected (#559: removed from the people, the link
   * switched off) – `message` says why; the session goes on with the local copy and its queue, tries again
   * rarely, and calls this with null once it is connected again.
   */
  access?(message: string | null): void;
  /** The account was made a Správce (or no longer is one) while connected (#560): the menu follows. */
  member?(m: 'admin' | 'editor' | 'viewer' | null): void;
  /** What closed windows of this device left, not taken over yet, may have changed (`tailsWaiting`, #788). */
  waits?(): void;
  /** Connected, and closed windows of this device wrote something nobody looked at since (`leftWritings`, #809). */
  leftOver?(): void;
  /** The shared title as the server had it at `asked` (when connected, when renamed – #660). */
  title?(t: string, asked: number): void;
}

export class CollabSession {
  readonly engine = new SyncEngine();
  private ready = false;
  private connected = false;
  private stopped = false;
  private scheduled = false;
  private persistTimer = 0;
  private lookTimer = 0;
  /** Its time came while not connected (`look`). */
  private lookDue = false;
  /** The server has answered since the connection began (its last word: not offline). */
  private heard = false;
  private me: Omit<PresenceInfo, 'cursor' | 'view'>;
  private cursor: Cursor | null = null;
  private view = 'editor';
  peers: Peer[] = [];
  /** The connections whose changes came since `takeSenders` ('' = not known whose). */
  private senders = new Set<string>();
  /** When the local copy was last written (Unix ms), 0 = no local copy. */
  persistedAt = 0;
  /** The document holds the local copy / the server state – only then may it be persisted. */
  private hasState = false;
  /**
   * Tag of the local copy this session wrote last holding nothing but its own document (another tag
   * there = another window wrote; null = merge on every write – after a merge the copy keeps what this
   * document doesn't have).
   */
  private rowTag: string | null = null;
  private writes = 0;
  /** The version of the write running (or the last one). */
  private writing: string | undefined;
  private readonly tagBase = `${clientId}:${randomHex(4)}`;
  /** The account: the local copy and the queued edits are its own (issue #63). */
  private readonly uid: string;
  /** The transport's last status (a reconnection flushes the outbox, #562). */
  private lastStatus: 'online' | 'offline' | 'error' | null = null;
  /** Why the account has no access now (lost while connected, #559); '' = it has. */
  noAccess = '';
  /** A change of the access reported while connecting: handled once connected. */
  private pendingAccess: Error | null = null;

  constructor(
    private transport: Transport,
    readonly role: Role,
    me: Omit<PresenceInfo, 'cursor' | 'view'>,
    private ev: SessionEvents,
    /** Firestore project id – enables the local copy and the outbox. */
    private pid: string | null = null,
  ) {
    this.me = me;
    this.uid = me.uid;
    if (pid) {
      const offs = [onTails((key) => this.tailNews(key)), others.onNews((p, u) => void (p === pid && u === this.uid && this.queueNews()))];
      this.offTails = () => offs.forEach((off) => off());
    }
    // A version replaced by a concurrent edit (another device's, one offline) becomes a conflict record (#562).
    // The versions its edits write over are kept on the device with the queue of edits (#571, D-199).
    // What is being written in stays there while it is written (#695, D-248).
    if (this.canWrite) this.watch = watchOverwrites(this.engine, [REMOTE_ORIGIN, PERSIST_ORIGIN], this.ancestorStore(), { writing: writingNow, over: writingOver });
    this.ancestors = this.watch?.ancestors ?? null;
    if (this.watch && pid) void locks?.request(lockName.client(this.uid, pid, this.engine.doc.clientID), {}, () => (this.stopped ? undefined : new Promise<void>((r) => (this.freeClient = r)))).catch(() => undefined);
    this.engine.doc.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.origin !== LOCAL_ORIGIN) this.deletedSince += deletedIn(tr.deleteSet);
    });
    this.engine.doc.on('update', (u: Uint8Array, origin: unknown) => {
      this.updates++;
      if (origin === LOCAL_ORIGIN) {
        this.ownAt = this.updates;
        if (this.queued) {
          if (this.canWrite) {
            this.queuedCount++;
            this.unstored.push(u);
            this.store();
          }
        } else this.transport.send(u);
      } else if (origin === REMOTE_ORIGIN) this.scheduleRemote();
      // Never after stop(): its final write is the last one (a copy deleted afterwards stays deleted).
      if (this.pid && origin !== PERSIST_ORIGIN && origin !== TAIL_ORIGIN && !this.onDisk && !this.stopped) this.schedulePersist();
    });
  }

  private watch: ReturnType<typeof watchOverwrites> | null = null;
  private ancestors: Ancestors | null = null;
  private freeClient: () => void = () => undefined;
  /** Clients of the windows still open: they look after what they write themselves (#809). */
  private running: ReadonlySet<string> = new Set();

  /** Connected: was something written last by a window that is closed now, not looked at since? (#809) */
  private async lookLeft() {
    if (!this.pid || !this.ancestors?.notLooked().some((c) => c !== String(this.engine.doc.clientID))) return;
    const all = lockName.client(this.uid, this.pid, '');
    const seen = locks ? await locks.query().catch(() => null) : { held: [] };
    if (!seen || this.stopped) return; // (not known now: the next opening looks)
    this.running = new Set((seen.held ?? []).flatMap((x) => (x.name?.startsWith(all) ? [x.name.slice(all.length)] : [])));
    if (this.ancestors.notLooked().some((c) => c !== String(this.engine.doc.clientID) && !this.running.has(c))) this.ev.leftOver?.();
  }
  /** What those windows wrote last (`Watch.left`). */
  leftWritings(): { clients: string[]; at: LeftAt[] } {
    return this.watch?.left(this.running) ?? { clients: [], at: [] };
  }
  /** All of it is there, or told – remembered once that is on its way, too. */
  leftSeen(clients: readonly string[]) {
    window.setTimeout(async () => {
      if (!this.stopped) await this.allStored();
      if (!this.stopped) this.watch?.looked(clients);
    }, LEFT_SEEN_MS);
  }
  /** Whether what is missing of a version was taken out by somebody who had it before them (`Watch.ordinary`). */
  takenOut(place: ConflictPlace, version: string, has: (value: string) => boolean): boolean {
    return this.watch?.ordinary(place, version, has) ?? false;
  }
  /** The user decided about the records of a place. */
  decidedAt(place: ConflictPlace) {
    if (this.pid) this.watch?.decided(place);
  }

  /** Where the versions this device's edits write over are stored (rows of the local database); none for a local session. */
  private ancestorStore(): AncestorStore | undefined {
    if (!this.pid) return undefined;
    const prefix = ancestorPrefix(this.uid, this.pid);
    // Storage unavailable: kept in memory only (a concurrent edit after a restart is then reported field by field).
    return {
      put: (rows) => void db.docs.bulkPut(rows.map((r) => ({ key: prefix + r.id, info: r, updatedAt: r.t }))).catch(() => undefined),
      del: (ids) => void deleteDocs(...ids.map((id) => prefix + id)),
    };
  }

  /** The stored versions of earlier sessions (and other windows) of this device, before anything is applied. */
  private async loadAncestors() {
    if (!this.pid || !this.ancestors) return;
    try {
      const rows = await db.docs.where('key').startsWith(ancestorPrefix(this.uid, this.pid)).toArray();
      this.ancestors.load(rows.map((r) => r.info as AncestorRow).filter((r) => !!r && typeof r.id === 'string' && typeof r.t === 'number'));
    } catch {
      this.ancestors.unknown = true;
    }
    cleanAncestors();
  }

  /** This account's edits still waiting to be sent, in order (also another window's and an earlier version's). */
  private async ownQueue(): Promise<Uint8Array[]> {
    return payloadsOf(await this.ownItems());
  }
  private async ownItems(): Promise<QueueItem[]> {
    return (await syncQueue.pendingFor('yjs', this.pid!)).filter((i) => mine(i, this.uid));
  }

  /** What was shown last (`read`) – with this session's own edits since, what the open project holds. */
  private shown: Map<number, number> | null = null;
  /** What others deleted since. */
  private deletedSince = 0;

  /** What the open project's content holds of the shared document (#742); null = nothing was read yet. */
  held(): Held | null {
    if (!this.pid || !this.shown) return null;
    const { doc } = this.engine;
    const { sv, del } = reachOf(doc);
    return toHeld(this.pid, { sv: new Map(this.shown).set(doc.clientID, sv.get(doc.clientID) ?? 0), del: Math.max(0, del - this.deletedSince) });
  }

  /** What the server is known to have of this account's edits (`noteSent`). */
  private sent = new Map<number, number>();
  /** A deletion was sent after the local copy was written: it may lack it. */
  private sentDeletion = false;

  /**
   * Content kept with `held` against the shared document here: 'level' = the very same; 'older' = all of it is here, and
   * more; 'newer' = it has the last edits of this device, which never got into the queue, and all that is here; 'server' =
   * only the server can tell (it may have them, or it has a collaborator's); 'apart' = each has something the other one
   * doesn't; null = not known.
   */
  relation(held: Held | null, asked: boolean): 'level' | 'older' | 'newer' | 'server' | 'apart' | null {
    const has = this.pid ? readHeld(held, this.pid) : null;
    if (!has) return null;
    const here = reachOf(this.engine.doc);
    const more = beyond(has.sv, here.sv);
    const onlyHere = beyond(here.sv, has.sv).length > 0 || here.del > has.del;
    if (!more.length && has.del <= here.del) return onlyHere ? 'older' : 'level';
    // (`more` is empty: only deletions of this device were lost.)
    const lost = !this.incomplete && !(this.sentDeletion && has.del > here.del) && more.every((c) => !!this.ancestors?.isMine(`${c}:0`) && (here.sv.get(c) ?? 0) >= (this.sent.get(c) ?? 0));
    if (!asked && !lost) return 'server';
    return onlyHere ? 'apart' : 'newer';
  }

  /** Some of this device's edits are only on the server: sent, while the copy here was not written any more (a crash). */
  private get behind(): boolean {
    return [...this.sent].some(([c, n]) => n > Y.getState(this.engine.doc.store, c));
  }

  /** Not all this device wrote is here before the server answers. */
  get lacks(): boolean {
    return this.incomplete || this.behind;
  }

  /** Whether the server has to be asked about content kept with `held`, or about edits that wait for it (cheap). */
  asks(held: readonly (Held | null | undefined)[]): boolean {
    return this.lacks || held.some((h) => !!h && this.relation(h, false) === 'server');
  }

  /** Some queued edits follow up on what only the server has: they show once it answers (#742). */
  get incomplete(): boolean {
    return waitsForMore(this.engine.doc);
  }

  /**
   * Edits met in the document while it was being opened and nothing was read yet: what was edited at once is told by
   * the first read. Until then the copy isn't written – the next opening would find the two merged and tell nothing
   * (#742; the queue and the stored copy have them all).
   */
  private unread = false;

  private get queued(): boolean {
    return !!this.pid && !!this.transport.queued;
  }

  get canWrite(): boolean {
    return this.role !== 'viewer';
  }

  get isConnected(): boolean {
    return this.connected;
  }

  // ------------------------------------------------------------------ local copy

  /**
   * Loads this account's local copy of the shared document (an earlier version's copy for the account
   * that owns that data – read only, the copy is then written under the account). True = there is one.
   * The account's edits still in the queue go into it (#742): the copy is written a moment after them, so the last
   * ones made before the window was closed may be only there. Without a copy they wait for the server's content (`start`).
   */
  async loadPersisted(): Promise<boolean> {
    if (!this.pid) return false;
    // (The queue before the copy: an edit sent meanwhile is in what was read here.)
    const [items] = await Promise.all([this.ownItems(), this.loadAncestors()]);
    const queued = payloadsOf(items);
    const sent = await getDoc(sentKey(this.uid, this.pid)); // (after the queue: told before edits leave it)
    this.sent = sentOf(sent);
    // (Before the copy too: a window removes its one once the copy has it.)
    const tails = await readTails(this.uid, this.pid);
    this.tails = tails.map(({ key, at }) => ({ key, at }));
    let row = await getDoc(copyKey(this.uid, this.pid));
    if (!row && ownsLegacy(this.uid)) {
      row = await getDoc(legacyCopyKey(this.pid));
      // Never "the same row": the account's copy is written for the first time (merged, see persist).
      if (row) row = { ...row, version: undefined };
    }
    if (this.ancestors) this.ancestors.opened(!!row?.state || tails.length > 0, new Set([...clientsOf(queued), ...tails.flatMap((t) => [t.client ?? [], t.mine ?? []].flat())]));
    if (this.stopped) return false; // stopped while reading: nothing is applied or written back
    this.hasState = true;
    if (row?.state) {
      // Two windows' work met in the copy (`persist`): one after the other, so what they edited at once is found (#571).
      const own = (row.info as { own?: unknown } | undefined)?.own;
      if (own instanceof Uint8Array) {
        this.unread = true;
        try {
          Y.applyUpdate(this.engine.doc, own, PERSIST_ORIGIN);
        } catch {
          /* the whole follows */
        }
      }
      Y.applyUpdate(this.engine.doc, row.state, PERSIST_ORIGIN);
      this.rowTag = row.version ?? null;
      this.persistedAt = row.updatedAt;
      this.sentDeletion = Number((sent?.info as { d?: unknown } | undefined)?.d ?? 0) > row.updatedAt;
      this.savedSv = Y.encodeStateVector(this.engine.doc);
      this.savedAt = this.updates;
    }
    // What a window closed since hadn't written into the copy yet (#742). Going on from this very copy it is as if it had;
    // when another window wrote the copy meanwhile, what the two edited at once is found.
    let first = true; // (of two windows' only one goes on from it, the other one was written at the same time)
    for (const tail of tails) {
      const goesOn = row?.state ? !!row.version && !(row.info as { own?: unknown } | undefined)?.own && tail.bases.includes(row.version) : true;
      if (applyQueued(this.engine.doc, [tail.state], goesOn && first ? TAIL_ORIGIN : PERSIST_ORIGIN) && !(goesOn && first)) this.unread = true;
      if (goesOn) first = false;
    }
    if (tails.length) this.schedulePersist();
    // (The copy gets it soon, the queue only once connected: closed before that, it is left again.)
    if (this.canWrite) this.lacking(tails.filter((t) => t.unqueued !== false).map((t) => t.state));
    // What was kept when this project's sharing looked ended (#60) goes back into it – the project is
    // reachable again; sent with what the server is missing at the next connection, then removed.
    if (this.canWrite && this.queued) {
      const kept = await getDoc(goneKey(this.uid, this.pid));
      if (this.stopped) return false;
      if (kept?.state) {
        try {
          Y.applyUpdate(this.engine.doc, kept.state, PERSIST_ORIGIN);
          this.adoptedRescue = kept.updatedAt;
          this.rowTag = null; // the stored copy lacks it: merged on the next write
          this.schedulePersist();
        } catch {
          /* unreadable: it stays kept (Hub) */
        }
      }
    }
    if (this.engine.isEmpty()) return false; // (never opened from the queue alone)
    if (applyQueued(this.engine.doc, queued, PERSIST_ORIGIN)) this.unread = true;
    this.queueSeen = lastOf(items);
    if (this.incomplete) this.queueNews(); // (what they go on from may be written into the copy in a moment)
    return true;
  }

  /** updatedAt of the kept version (gone:) taken back into this session; 0 = none (#60). */
  adoptedRescue = 0;

  /** The kept version reached the queue: removed – unless it was kept again meanwhile. */
  private async dropAdoptedRescue() {
    const at = this.adoptedRescue;
    if (!at || !this.pid) return;
    const key = goneKey(this.uid, this.pid);
    try {
      await db.transaction('rw', db.docs, async () => {
        const row = await db.docs.get(key);
        if (row && row.updatedAt === at) await db.docs.delete(key);
      });
      this.adoptedRescue = 0;
    } catch {
      /* stays kept: taken back again next time (Yjs merges it without duplicates) */
    }
  }

  /** Work with the local copy right away (before / without a connection). Never after stop(). */
  markReady() {
    if (!this.stopped) this.ready = true;
  }

  /** Those read or written here: removed once the copy has them. */
  private tails: Pick<Tail, 'key' | 'at'>[] = [];
  /** What the stored copy has for sure (a state vector). */
  private savedSv: Uint8Array | undefined;
  /** Updates of the document so far; at the last tail written, at the last write of the copy. */
  private updates = 0;
  /** … at the last edit made here. */
  private ownAt = 0;
  private savedAt = 0;
  private tailAt = -1;
  /** … at the last one that is there for sure. */
  private tailThere = -1;

  /**
   * The window is hidden or closing and the copy is behind: what it lacks – edits that didn't get into the queue, those
   * sent already, which are in it no more, and what collaborators wrote – is written beside it in this very step.
   * Also what the copy has and the queue doesn't: another window learns of it only from here (#788).
   */
  storeNow() {
    if (!this.pid || !this.hasState || this.stopped || this.unread || this.tailAt === this.updates || (this.savedAt === this.updates && !this.notQueued)) return;
    const key = tailKey(this.uid, this.pid, this.tagBase);
    const at = (this.tailTime = Math.max(Date.now(), this.tailTime + 1)); // (never two of one time, #807)
    const bases = [this.rowTag, this.persisting && this.writing].filter((v): v is string => !!v);
    const lacks = Y.encodeStateAsUpdate(this.engine.doc, this.savedSv);
    const from = this.savedSv ? Y.decodeStateVector(this.savedSv) : new Map<number, number>();
    for (const [c, n] of [...this.queueLacks, ...startsOf(this.unstored)]) from.set(c, Math.min(n, from.get(c) ?? 0));
    const state = this.notQueued ? Y.encodeStateAsUpdate(this.engine.doc, Y.encodeStateVector(from)) : lacks;
    const mine = [...clientsOf([state])].filter((c) => this.ancestors?.isMine(`${c}:0`));
    const put = putTail({ key, state, bases, at, client: this.engine.doc.clientID, mine, unqueued: this.notQueued }, this.savedAt === this.updates ? undefined : lacks);
    if (!put) return;
    this.tailAt = this.updates;
    if (put === 'there') this.tailThere = this.updates;
    this.tails = [...this.tails.filter((t) => t.key !== key), { key, at }];
  }

  // ------------------------------------------------------------------ what closed windows left (#788)

  private offTails: () => void = () => undefined;
  /** When the last one was left. */
  private tailTime = 0;
  private tailTimer = 0;
  private tailLooks = 0;

  /** Another window may have left something (`key`), or the user came back to this one (null). */
  private tailNews(key: string | null) {
    if (this.stopped) return this.offTails();
    if (key !== null && (!key.startsWith(prefixOf(this.uid, this.pid!)) || key === tailKey(this.uid, this.pid!, this.tagBase))) return;
    this.ev.waits?.();
    this.queueNews(key === null);
    if (!this.canWrite || (key === null && this.tailTimer)) return;
    this.tailLooks = key === null ? TAIL_LOOKS.length : 0;
    this.lookForTails(TAIL_LOOKS[0]);
  }

  private lookForTails(ms: number) {
    clearTimeout(this.tailTimer);
    const timer = (this.tailTimer = window.setTimeout(async () => {
      const left = await this.takeTails().catch(() => true);
      if (this.stopped) return;
      this.ev.waits?.();
      if (this.tailTimer !== timer) return; // (told again meanwhile)
      this.tailTimer = 0;
      const next = TAIL_LOOKS[++this.tailLooks] ?? (left ? TAIL_AGAIN_MS : 0);
      if (next) this.lookForTails(next);
    }, ms));
  }

  // ------------------------------------------------------------------ what other windows queued (#833)

  /** The last item of the queue looked at: all up to it is in the document, or waits in `unfit`. */
  private queueSeen = 0;
  /** Edits that go on from something the document doesn't have yet. */
  private unfit: Uint8Array[] = [];
  private queueTimer = 0;
  private queueLooks = 0;

  /** Another window of the account queues something in this project, or left it; `back`: the user came back to this window. */
  private queueNews(back = false) {
    if (this.stopped || !this.canWrite || !this.queued) return;
    if (back) {
      if (!this.queueTimer) this.queueLooks = QUEUE_LOOKS.length;
      return this.lookAtQueue(0);
    }
    if (this.queueTimer && !this.queueLooks) return; // (never put off while the other one writes on)
    this.queueLooks = 0;
    this.lookAtQueue(QUEUE_LOOKS[0]);
  }

  private lookAtQueue(ms: number) {
    clearTimeout(this.queueTimer);
    const timer = (this.queueTimer = window.setTimeout(async () => {
      const again = await this.showQueued().catch(() => true);
      if (this.stopped || this.queueTimer !== timer) return; // (told again meanwhile)
      this.queueTimer = 0;
      const next = QUEUE_LOOKS[++this.queueLooks] ?? (again ? QUEUE_LOOKS[QUEUE_LOOKS.length - 1] : 0);
      if (next) this.lookAtQueue(next);
    }, ms));
  }

  /**
   * What the account's other windows queued is shown here too, connected or not – only shown: it stays in the queue and is
   * sent from there as before, never queued again. They are this device's edits; what was written here meanwhile is
   * compared with them as with any other ones. What can't be shown whole waits. True = to be looked at again.
   */
  private async showQueued(): Promise<boolean> {
    // (Without access it is looked at when it is given back: connecting reads the whole queue.)
    if (!this.mayShow) return !this.noAccess;
    const got = await syncQueue.pendingSince('yjs', this.pid!, this.queueSeen);
    if (!got) return true;
    if (!this.mayShow) return !this.noAccess;
    this.queueSeen = Math.max(this.queueSeen, got.last);
    const items = got.items.filter((i) => mine(i, this.uid));
    if (this.hearing) this.taken = [];
    else this.taken.push(...items.map((item) => ({ item, at: Date.now() })));
    const own = this.engine.doc.clientID;
    const news = payloadsOf(items).filter((u) => {
      const by = clientsOf([u]);
      return by.size !== 1 || !by.has(own);
    });
    if (news.length || this.unfit.length) this.unfit = this.showWhole([...this.unfit, ...news]);
    if ((this.unfit.length || this.incomplete) && (await this.takeRest())) this.unfit = this.showWhole(this.unfit);
    return false;
  }
  private get mayShow(): boolean {
    return !this.stopped && this.ready && this.hasState && !this.unread && !this.noAccess && !this.joining;
  }

  /** Shows those of the updates that show whole now, in their order; returns the others. `theirs`: clients that aren't this device's. */
  private showWhole(updates: readonly Uint8Array[], theirs: ReadonlySet<number> = new Set()): Uint8Array[] {
    const { doc } = this.engine;
    let have: ReadonlyMap<number, number> = Y.decodeStateVector(Y.encodeStateVector(doc));
    const whole = new Set<Uint8Array>();
    let left = [...updates];
    // (One refused by the queue at first stands there after those that go on from it.)
    for (let n = -1; n !== left.length; ) {
      n = left.length;
      left = left.filter((u) => {
        try {
          const to = reachWith(have, u);
          if (!to) return true;
          have = to;
          whole.add(u);
        } catch {
          /* unreadable: the delivery sees to it */
        }
        return false;
      });
    }
    const list = updates.filter((u) => whole.has(u));
    for (const c of clientsOf(list)) if (!theirs.has(c)) this.ancestors?.wroteAs(c); // (this device's, known before they are applied, #571)
    this.onDisk = true;
    try {
      applyQueued(doc, list, REMOTE_ORIGIN);
    } finally {
      this.onDisk = false;
    }
    return left;
  }
  /**
   * What is being applied is in the queue or in the copy: the copy isn't written for it (the window written in would have
   * to merge it each time) – only with the next edit here, once it leaves the queue (`LiveSession.sent`), or at the end.
   */
  private onDisk = false;

  private restAt = 0;
  /**
   * What the stored copy has and this document doesn't is shown too: another window heard of it from the server before the
   * connection was lost, and its edits go on from it. Only when all this device wrote there was sent, or waits in the queue
   * or beside the copy – what is nowhere else is its window's to queue. True = something new.
   */
  private async takeRest(): Promise<boolean> {
    if (Date.now() - this.restAt < REST_MS) return false;
    this.restAt = Date.now();
    const [queue, tails] = [await this.ownQueue(), await this.othersTails()];
    const waiting = [...queue, ...tails.map((t) => t.state)];
    const safe = sentOf(await getDoc(sentKey(this.uid, this.pid!)));
    const row = await getDoc(copyKey(this.uid, this.pid!));
    if (!row?.state) return false;
    const have = Y.encodeStateVector(this.engine.doc);
    const update = Y.diffUpdate(row.state, have);
    const ends = endsOf(update);
    const clients = [...ends.keys()];
    const rows = await db.docs.bulkGet(clients.map((c) => `${ancestorPrefix(this.uid, this.pid!)}c${c}`));
    if (!this.mayShow) return false;
    // (What a window left has collaborators' words in it, too.)
    const inQueue = new Set([...clientsOf(queue), ...tails.flatMap((t) => [t.client ?? [], t.mine ?? []].flat())]);
    const own = clients.filter((c, i) => rows[i] || safe.has(c) || inQueue.has(c));
    for (const [c, n] of Y.decodeStateVector(have)) safe.set(c, Math.max(n, safe.get(c) ?? 0));
    // (Without a gap: one the queue refused is in the copy, with those after it in the queue.)
    for (let more = true; more; ) {
      more = false;
      for (const u of waiting) {
        const to = endsOf(u);
        for (const [c, n] of startsOf([u])) if (n <= (safe.get(c) ?? 0) && to.get(c)! > (safe.get(c) ?? 0)) (safe.set(c, to.get(c)!), (more = true));
      }
    }
    if (own.some((c) => ends.get(c)! > (safe.get(c) ?? 0))) return false;
    for (const c of own) this.fromCopy.add(c);
    const before = this.updates;
    this.showWhole([update], new Set(clients.filter((c) => !own.includes(c))));
    return this.updates !== before;
  }
  /** Clients of this device whose edits came from the copy: what their windows left is queued though it is in the document. */
  private fromCopy = new Set<number>();

  /** Those of other windows with edits that are nowhere else to be sent from, and aren't in this document yet. */
  private async othersTails(): Promise<Tail[]> {
    const own = tailKey(this.uid, this.pid!, this.tagBase);
    return (await readTails(this.uid, this.pid!)).filter((t) => t.key !== own && t.unqueued !== false && !this.tails.some((x) => x.key === t.key && x.at >= t.at));
  }

  /** How many of them wait to be taken over; one more for edits here the queue refused. */
  async tailsWaiting(): Promise<number> {
    if (!this.pid || this.stopped) return 0;
    const own = this.unqueued > 0 || (this.connected && !!this.queueLacksFrom);
    return (await this.othersTails()).filter((t) => !this.badTails.has(`${t.key} ${t.at}`)).length + +own;
  }

  /** One window after another: the next one finds nothing any more, and gets it as other edits of this device (`OtherWindows`). True = something is left. */
  private async takeTails(): Promise<boolean> {
    if (!(await this.othersTails()).length) return false;
    let left = true;
    const take = async () => {
      left = await this.takeTailsNow();
    };
    if (locks) await locks.request(lockName.tails(this.uid, this.pid!), {}, take);
    else await take();
    return left;
  }

  /**
   * What closed windows left goes into this document – compared with what was written here meanwhile, as other edits – and
   * into the queue; removed once the copy has it, too. Their window may only be hidden and go on: the same edits twice are
   * the same edits, and what it writes there later stays (`dropTails`). One that can't be shown whole (it goes on from what
   * is not here yet) or read stays where it is: looked at again later, else when the project is opened.
   */
  private async takeTailsNow(): Promise<boolean> {
    const may = () => !this.stopped && this.ready && this.hasState && !this.unread && !this.noAccess && this.queued && this.canWrite;
    const tails = await this.othersTails();
    if (!tails.length) return false;
    // (What the window did get into the queue comes before it.)
    const queued = await this.ownQueue();
    if (!may()) return true;
    const doc = this.engine.doc;
    // (Nothing new since it could not be taken over: not tried again.)
    const now = [this.updates, queued.length, ...tails.map((t) => `${t.key} ${t.at} ${t.state.length}`)].join();
    const withRest = async () => ((await this.takeRest()) ? this.takeTailsNow() : true);
    if (this.tailsTried === now) return withRest();
    // (What goes on from something that is nowhere here is seen without trying it.)
    const has = Y.decodeStateVector(Y.encodeStateVector(doc));
    const inQueue = new Map<number, number>();
    for (const u of queued) for (const [c, n] of endsOf(u)) inQueue.set(c, Math.max(n, inQueue.get(c) ?? 0));
    for (const [c, n] of inQueue) has.set(c, Math.max(n, has.get(c) ?? 0));
    const whole = (tail: Tail) => {
      if (tail.part || this.badTails.has(`${tail.key} ${tail.at}`)) return false;
      if ([...startsOf([tail.state])].some(([c, n]) => n > (has.get(c) ?? 0))) return false;
      const trial = new Y.Doc();
      try {
        Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
        applyQueued(trial, queued);
        Y.applyUpdate(trial, tail.state);
        return !waitsForMore(trial);
      } catch {
        this.badTails.add(`${tail.key} ${tail.at}`); // (nothing in it can be sent)
        return false;
      } finally {
        trial.destroy();
      }
    };
    const taken: Tail[] = [];
    for (const tail of tails) {
      if (!whole(tail)) continue;
      // (This device's edits – known before they are applied, #571.)
      const own = new Set([...(tail.client !== undefined ? [tail.client] : []), ...(tail.mine ?? [])]);
      for (const c of [...clientsOf(queued), ...own]) this.ancestors?.wroteAs(c);
      applyQueued(doc, queued, REMOTE_ORIGIN);
      const sv = Y.decodeStateVector(Y.encodeStateVector(doc));
      // (What collaborators wrote came from the server: never into the queue – all written in it is this device's.)
      const theirs = new Map([...clientsOf([tail.state])].flatMap((c) => (own.has(c) ? [] : [[c, Number.MAX_SAFE_INTEGER] as const])));
      for (const [c, n] of theirs) sv.set(c, n);
      const news = applyQueued(doc, [tail.state], REMOTE_ORIGIN);
      // (Shown from the copy before: what is in the document need not be in the queue, all of it goes there.)
      // (A deletion the queue refused can't be told from older ones: they all go, in one small edit.)
      const shown = [...own].some((c) => this.fromCopy.has(c)) && !this.tailsQueued.has(`${tail.key} ${tail.at}`);
      const all = shown && !covers(queued, tail.state, own);
      if (news || all || (shown && Y.decodeUpdate(tail.state).ds.clients.size)) this.toQueue.set(`${tail.key} ${tail.at}`, Y.diffUpdate(tail.state, Y.encodeStateVector(all ? theirs : sv)));
      // (Here already, from the copy: the queue may lack it till the next connection.)
      else if (!this.connected && !covers(queued, tail.state, own)) this.lacking([tail.state]);
      taken.push(tail);
    }
    if (!taken.length) {
      this.tailsTried = now;
      return withRest();
    }
    // Refused (no room): it stays beside the copy, and is tried again – it is in the document already.
    const parts = [...this.toQueue];
    if (parts.length) {
      others.tell('wrote', this.pid!, this.uid);
      if (!(await syncQueue.enqueueAll('yjs', this.pid!, parts.map(([, u]) => u), this.uid).catch(() => false))) return true;
      for (const [key] of parts) (this.toQueue.delete(key), this.tailsQueued.add(key));
    }
    if (this.stopped || !(await this.persist())) return true;
    await dropTails(taken);
    return taken.length < tails.length;
  }
  /** Those put into the queue: not again when the copy can't be written and they stay. */
  private tailsQueued = new Set<string>();
  /** What was taken over and isn't in the queue yet. */
  private toQueue = new Map<string, Uint8Array>();
  /** Those that can't be read. */
  private badTails = new Set<string>();
  /** What there was when nothing could be taken over. */
  private tailsTried = '';

  /** By when the copy is to be written though edits keep coming; 0 = nothing waits. */
  private persistBy = 0;
  private persisting: Promise<boolean> | null = null;
  /** How long putting the copy together took the last time (ms): a big one is written less often while typing. */
  private persistCost = 0;

  private schedulePersist() {
    clearTimeout(this.persistTimer);
    const now = Date.now();
    // (An edit the queue had no room for is only here: never put off.)
    this.persistBy ||= now + (this.unqueued ? PERSIST_MAX_MS : Math.min(PERSIST_LONGEST_MS, Math.max(PERSIST_MAX_MS, 100 * this.persistCost)));
    this.persistTimer = window.setTimeout(() => {
      if (this.persisting) return this.schedulePersist();
      void this.persist();
    }, this.persisting ? 400 : Math.max(0, Math.min(400, this.persistBy - now)));
  }

  /** Edits of this session the queue had no room for: only the local copy may keep them. */
  private unqueued = 0;
  /** From where on (by client) the document has edits the queue may lack till the next connection – another window may send them sooner (#788); null = none. */
  private queueLacksFrom: Map<number, number> | null = null;
  private get queueLacks(): ReadonlyMap<number, number> {
    return this.queueLacksFrom ?? new Map();
  }
  private lacking(updates: readonly Uint8Array[]) {
    if (!updates.length) return;
    this.queueLacksFrom ??= new Map();
    for (const [c, n] of startsOf(updates)) this.queueLacksFrom.set(c, Math.min(n, this.queueLacksFrom.get(c) ?? n));
  }
  /** Something isn't in the queue and won't be soon: on its way, refused, or the window leaves the project before it was connected. */
  private get queueRefuses(): boolean {
    return this.unstored.length > 0 || this.unqueued > 0 || (!!this.queueLacksFrom && (this.stopped || this.connected));
  }
  private againTimer = 0;
  /** The queue refused something: said, and tried again while the window is open – not only at the next connection. */
  private refused() {
    this.ev.waits?.();
    clearTimeout(this.againTimer);
    if (!this.stopped) this.againTimer = window.setTimeout(() => void this.queueAgain(), TAIL_AGAIN_MS);
  }
  private async queueAgain() {
    const from = this.queueLacksFrom;
    if (!from || !this.connected || !this.canWrite || this.stopped) return; // (the next connection sends it)
    await this.allStored();
    if (this.stopped) return;
    const failed = this.unqueued;
    const sv = Y.decodeStateVector(Y.encodeStateVector(this.engine.doc));
    for (const [c, n] of from) if (this.ancestors?.isMine(`${c}:0`) !== false) sv.set(c, Math.min(n, sv.get(c) ?? 0));
    others.tell('wrote', this.pid!, this.uid);
    const ok = await syncQueue.enqueueAll('yjs', this.pid!, [Y.encodeStateAsUpdate(this.engine.doc, Y.encodeStateVector(sv))], this.uid).catch(() => false);
    if (this.stopped) return;
    if (!ok || this.unqueued !== failed) return this.refused();
    this.queueLacksFrom = null;
    this.unqueued = 0;
    this.ev.waits?.();
    this.schedulePersist(); // (what lay beside the copy may go)
  }
  /** Some of the edits here aren't in the queue. */
  private get notQueued(): boolean {
    return !!this.queueLacksFrom || this.unstored.length > 0;
  }
  /** Edits on their way into the queue, in order; the first `storing` of them are being written now. */
  private unstored: Uint8Array[] = [];
  private storing = 0;
  /** How many edits this session has queued (sent meanwhile or not). */
  queuedCount = 0;
  private queueing: Promise<void> = Promise.resolve();

  /**
   * Edits go into the queue one write after another, each with all that came meanwhile (#742): on a busy computer a
   * write for every key fell seconds behind the typing, and what waited was lost with the window.
   */
  private store() {
    if (this.storing || !this.unstored.length) return;
    const now = this.unstored.slice();
    this.storing = now.length;
    others.tell('wrote', this.pid!, this.uid);
    this.queueing = syncQueue.enqueueAll('yjs', this.pid!, now, this.uid).then((ok) => ok, () => false).then((ok) => {
      this.unstored.splice(0, now.length);
      this.storing = 0;
      if (!ok) {
        this.unqueued += now.length;
        this.lacking(now);
        this.refused();
      }
      this.store();
      if (this.tails.length && !this.queueRefuses && !this.stopped) this.schedulePersist(); // (it waited for the queue)
    });
  }

  /** Every edit made so far is in the queue, or there is no room for it. */
  private async allStored() {
    while (this.unstored.length) await this.queueing;
  }

  /** Every edit made here is in the device's queue (#720): closed now, it is sent the next time. */
  get stored(): boolean {
    return this.queued && !this.unstored.length && !this.unqueued;
  }

  /** Once nothing is on its way into the queue: every edit here is in it – also those of a closed window or kept from an ended sharing (asked also after the session ended). */
  async allQueued(): Promise<boolean> {
    await this.allStored();
    return this.stored && !this.queueLacksFrom && !this.adoptedRescue;
  }

  /** Edits are on their way into the queue, or it had no room for one that is nowhere else on the device yet. */
  get storingEdits(): boolean {
    return this.unstored.length > 0 || (this.unqueued > 0 && this.savedAt < this.ownAt && this.tailThere < this.ownAt);
  }

  /**
   * The window closes (#787): once nothing is on its way – true = every edit made here is on the device and goes out the
   * next time: in the queue, or where it had no room for one, in the copy or beside it (`storeNow`).
   */
  async onDevice(): Promise<boolean> {
    for (;;) {
      await this.allStored();
      if (!this.unqueued || this.savedAt >= this.ownAt) return true; // (a collaborator's change since isn't lost with the window)
      if (!(await this.persistNow())) break;
    }
    this.storeNow();
    return this.tailThere >= this.ownAt;
  }

  /** Never two writes at once: the second would take the first one for another window's. */
  private persist(): Promise<boolean> {
    const run: Promise<boolean> = (this.persisting ? this.persisting.then(() => this.writeCopy()) : this.writeCopy())
      .catch(() => false)
      .finally(() => {
        if (this.persisting === run) this.persisting = null;
      });
    return (this.persisting = run);
  }

  private async writeCopy(): Promise<boolean> {
    // Only a session that read the local copy (or connected) writes it: one stopped before that has
    // an empty document and would overwrite the stored copy – with unsent offline edits – with it.
    if (!this.pid || !this.hasState) return false;
    this.persistBy = 0;
    if (this.unread) return false; // `read` sees to it
    const doc = this.engine.doc;
    const from = performance.now();
    const mine = Y.encodeStateAsUpdate(doc);
    const sv = Y.encodeStateVector(doc); // of the same moment as `mine`
    const at = this.updates;
    this.persistCost = performance.now() - from;
    const tag = (this.writing = `${this.tagBase}:${++this.writes}`);
    let merged = false;
    const write = (beside: boolean) => updateDoc(copyKey(this.uid, this.pid!), (old) => {
      // Written by another window since (issue #49): what only that copy has is kept – in the stored
      // bytes only, never applied to this document (a push from the editor would delete what it doesn't show).
      if (!old?.state || (this.rowTag !== null && old.version === this.rowTag)) return { state: mine, version: tag };
      try {
        const state = Y.mergeUpdates([mine, Y.diffUpdate(old.state, sv)]);
        merged = true;
        // (This window's own state beside: opened, the two are compared as two devices' edits – `loadPersisted`. No room
        // for both: nothing is written – merged alone, one of the two would be hidden without a word. The copy stored
        // stays and this window's edits come from the queue, compared then, #600. Not in the queue: merged alone after all.)
        return { state, version: tag, ...(beside ? { info: { own: mine } } : {}) };
      } catch {
        return { state: mine, version: tag }; // an unreadable stored copy never blocks writing
      }
    });
    let ok = await write(true);
    if (!ok && merged) {
      await this.allStored();
      if (this.unqueued) ok = await write(false);
    }
    if (ok) {
      this.rowTag = merged ? null : tag;
      this.savedSv = sv;
      this.savedAt = at;
      // (One written meanwhile has more than the copy: it stays for the next write. The own one also while the queue has no room for something, #788.)
      if (this.tails.length && this.tailAt <= at) {
        const own = this.queueRefuses ? tailKey(this.uid, this.pid, this.tagBase) : '';
        if (!own) this.tailAt = -1; // (hidden again with something the queue lacks, it is left again)
        const had = this.tails;
        this.tails = had.filter((t) => t.key === own);
        await dropTails(had.filter((t) => t.key !== own));
      }
    }
    return ok;
  }

  /** The local copy written now (F6b: before the file's content counts as synchronised); true = stored. */
  async persistNow(): Promise<boolean> {
    if (this.stopped) return false;
    clearTimeout(this.persistTimer);
    return this.persist();
  }

  /**
   * Sharing ended (guest, issue #60): what this device has of the account's shared document – the local
   * copy, the queued updates and what an earlier attempt kept – is stored as `gone:<uid>:<pid>` in ONE
   * transaction, before forget() removes the copy and the queue. Returns that state (null = there is
   * nothing); throws when it could not be read or stored – then nothing may be forgotten.
   */
  static async rescue(pid: string, uid: string, title: string, own = false): Promise<Uint8Array | null> {
    let state: Uint8Array | null = null;
    const legacy = ownsLegacy(uid);
    const tails = (await readTails(uid, pid)).map((t) => t.state);
    await db.transaction('rw', db.docs, db.sync_queue, async () => {
      const parts: Uint8Array[] = [];
      const kept = await db.docs.get(goneKey(uid, pid));
      if (kept?.state) parts.push(kept.state);
      const copy = await db.docs.get(copyKey(uid, pid));
      if (copy?.state) parts.push(copy.state);
      const old = legacy ? await db.docs.get(legacyCopyKey(pid)) : undefined;
      if (old?.state) parts.push(old.state);
      const queued = (await db.sync_queue.where('key').equals(pid).toArray()).filter((i) => i.kind === 'yjs' && mine(i, uid)).sort((a, b) => a.seq! - b.seq!);
      for (const it of queued) if (it.payload instanceof Uint8Array) parts.push(it.payload);
      parts.push(...tails);
      if (!parts.length) return;
      let merged: Uint8Array;
      try {
        merged = parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
      } catch {
        // One unreadable part never costs the others.
        const d = new Y.Doc();
        for (const p of parts) {
          try {
            Y.applyUpdate(d, p);
          } catch {
            /* skipped */
          }
        }
        merged = Y.encodeStateAsUpdate(d);
        d.destroy();
      }
      await db.docs.put({ key: goneKey(uid, pid), state: merged, info: { title, at: Date.now(), ...(own ? { own } : {}) }, updatedAt: Date.now() });
      state = merged;
    });
    // Kept only in this device now: the browser asked not to evict it (#115).
    if (state) requestPersistence();
    return state;
  }

  /**
   * Forgets the account's local copy, cached share info and queued edits (sharing ended) – with the
   * earlier versions' ones if they are the account's – and the project's "canvas unknown" marks. Another
   * account's data is never removed (it learns about the end itself, #63).
   */
  static async forget(pid: string, uid: string) {
    await syncQueue.discard('yjs', pid, (i) => mine(i, uid));
    const legacy = ownsLegacy(uid) ? [legacyCopyKey(pid), legacyShareKey(pid)] : [];
    await deleteDocs(...(await keysWithPrefix(ancestorPrefix(uid, pid)).catch(() => [])));
    await forgetTails(uid, pid);
    await deleteDocs(copyKey(uid, pid), sentKey(uid, pid), shareKey(uid, pid), ...legacy, `synced:${pid}`, `newercopy:${pid}`, canvasMarkKey(pid, 'bpos'), canvasMarkKey(pid, 'btype'), canvasMarkKey(pid, 'bedge'), canvasMarkKey(pid, 'bscn'), canvasMarkKey(pid, 'bchr'), canvasMarkKey(pid, 'bseq'), canvasMarkKey(pid, 'btag'), titleToldKey(uid, pid));
  }

  // ------------------------------------------------------------------ connection

  /** Whose changes are read now (#817). */
  takeSenders(): ReadonlySet<string> {
    const s = this.senders;
    this.senders = new Set();
    return s;
  }

  /** Connected, and the server answers: what the others sent is here. */
  get hearing(): boolean {
    return this.connected && this.lastStatus === 'online' && !this.stopped;
  }

  /** What other windows had queued when it was read here, and when that was – since the last connection. */
  private taken: { item: QueueItem; at: number }[] = [];
  /** What is missing on the server is being found out: nothing is shown from the queue in between. */
  private joining = false;
  /**
   * Those of `items` (in the queue at `at`) that another window has sent since: the server has them though its content
   * came before them – never queued again (#833). Only what is known to have been confirmed (`noteSent`).
   */
  private async sentSince(items: readonly { item: QueueItem; at: number }[], still: readonly QueueItem[]): Promise<Uint8Array[]> {
    const there = new Set(still.map((i) => i.seq));
    const gone = items.filter(({ item }) => !there.has(item.seq));
    if (!gone.length) return [];
    const row = await getDoc(sentKey(this.uid, this.pid!));
    const sent = sentOf(row);
    const deleted = Number((row?.info as { d?: unknown } | undefined)?.d ?? 0);
    return gone.flatMap(({ item, at }) => {
      const u = item.payload;
      try {
        return u instanceof Uint8Array && [...endsOf(u)].every(([c, n]) => n <= (sent.get(c) ?? 0)) && (!Y.decodeUpdate(u).ds.clients.size || deleted >= at) ? [u] : [];
      } catch {
        return [];
      }
    });
  }

  /** Connects; `seed` fills an empty shared document (the host of a local session). */
  async start(seed?: Project) {
    // A replica of what the server has, to find what it is missing afterwards.
    const server = this.queued ? new Y.Doc() : null;
    let serverRole: Role | null = null;
    this.heard = false;
    this.pendingAccess = null; // only what this connection reports
    this.joining = false;
    const at = Date.now();
    const before = server && this.pid ? this.ownItems().then((l) => l.map((item) => ({ item, at }))) : null;
    await this.transport.start(
      {
        role: (r) => {
          serverRole = r;
        },
        access: (e) => void this.accessChanged(e),
        reconnect: () => void this.listenAgain(),
        member: (m) => {
          if (!this.stopped) this.ev.member?.(m);
        },
        title: (t, asked) => {
          if (!this.stopped) this.ev.title?.(t, asked);
        },
        update: (u, from) => {
          this.senders.add(from ?? '');
          if (server) Y.applyUpdate(server, u);
          Y.applyUpdate(this.engine.doc, u, REMOTE_ORIGIN);
        },
        peers: (p) => {
          this.peers = p;
          this.ev.peers(p);
        },
        status: (s, m) => {
          if (this.stopped) return;
          // Down as long as this connection lives: Firestore itself finds out when the server is back (#675).
          connectivity.report(s !== 'offline', this, 'firebase');
          if (s === 'online' && this.lastStatus !== 'online') writes.resumed();
          // Connected again (#562): edits waiting in the outbox (made offline, or a delivery that failed while the
          // connection was coming back) go now – not after their backoff, while the status already says synchronised.
          if (s === 'online' && this.lastStatus !== 'online' && this.pid && live.has(this.pid)) syncQueue.flushSoon('firebase');
          this.lastStatus = s;
          this.heard = s !== 'offline';
          if (this.lookDue) this.look();
          this.ev.status(s, m);
        },
      },
      () => Y.encodeStateAsUpdate(this.engine.doc),
    );
    // Stopped while connecting (the project was switched, D-033): no listener, presence or queue
    // entry may stay behind.
    if (this.stopped) {
      server?.destroy();
      await this.transport.stop().catch(() => undefined);
      throw new Error('Relace byla ukončena.');
    }
    // Another role than the session was opened with (cached while offline): nothing is queued or sent
    // under the old one – the session is reopened (#63 follow-up).
    if (serverRole && serverRole !== this.role) {
      server?.destroy();
      await this.transport.stop().catch(() => undefined);
      throw new RoleChangedError(serverRole);
    }
    // The owner's version reads the split layout: phase 2 may convert items from now on (D-084).
    if (this.role === 'owner' && this.canWrite) this.engine.ownerReady();
    if (seed && this.engine.isEmpty()) this.engine.seed(seed);
    if (server && this.pid) {
      // The edits in the queue (#742): shown with what the server has – those this session doesn't have yet (no local
      // copy, another window's, or they waited for the server's content).
      await this.allStored();
      this.joining = true;
      const items = await this.ownItems();
      const queued = [...(await this.sentSince([...this.taken, ...(await before!)], items)), ...payloadsOf(items)];
      if (this.stopped) {
        server.destroy();
        await this.transport.stop().catch(() => undefined);
        throw new Error('Relace byla ukončena.');
      }
      // (Another window of this device made some of them: this device's edits – known before they are applied, #571.)
      for (const c of clientsOf(queued)) this.ancestors?.wroteAs(c);
      if (applyQueued(this.engine.doc, queued, REMOTE_ORIGIN) && !this.ready) this.unread = true;
      this.queueSeen = Math.max(this.queueSeen, lastOf(items));
      this.unfit = [];
      this.taken = [];
      this.joining = false;
      // Everything we have that neither the server nor the queue does (lost queue entries, a kept version …).
      applyQueued(server, queued);
      const missing = sameState(server, this.engine.doc) ? new Uint8Array() : Y.encodeStateAsUpdate(this.engine.doc, Y.encodeStateVector(server));
      server.destroy();
      let queuedAll = true;
      const failed = this.unqueued;
      if (this.canWrite && missing.length > 2) others.tell('wrote', this.pid, this.uid);
      if (this.canWrite && missing.length > 2) queuedAll = await syncQueue.enqueue('yjs', this.pid, missing, false, this.uid);
      if (!queuedAll) {
        // (The server doesn't have it: made on this device – tried again as such, `queueAgain`.)
        for (const c of clientsOf([missing])) this.ancestors?.wroteAs(c);
        this.lacking([missing]);
      } else if (this.unqueued === failed) this.queueLacksFrom = null;
      if (queuedAll) this.unqueued -= failed; // (they are in it now; one that failed meanwhile is not)
      // What was taken back from a kept version is in the queue now (or already on the server).
      if (queuedAll && this.adoptedRescue) await this.dropAdoptedRescue();
      // Stopped while queueing (D-033): stop the transport, never register as live.
      if (this.stopped) {
        await this.transport.stop().catch(() => undefined);
        throw new Error('Relace byla ukončena.');
      }
      live.set(this.pid, { t: this.transport, doc: this.engine.doc, canWrite: this.canWrite, uid: this.uid, wrote: (c) => this.ancestors?.wroteAs(c), sent: () => void (!this.stopped && this.savedAt !== this.updates && this.schedulePersist()) });
      this.hasState = true;
      syncQueue.flushSoon('firebase');
      void this.persist();
    }
    this.senders.clear(); // (all that was there: nobody's change now)
    this.connected = true;
    if (this.queueLacksFrom) this.refused();
    else this.ev.waits?.();
    this.ready = true;
    if (this.lookDue) this.look();
    void this.lookLeft();
    this.sendPresence();
    // A change reported while connecting (its own role is no change): handled now.
    const pending = this.pendingAccess as Error | null; // set by the handlers meanwhile
    this.pendingAccess = null;
    if (pending && !(pending instanceof RoleChangedError && pending.role === this.role)) return void this.accessChanged(pending);
    // Connected again after the access was lost (#559): the project may be edited again.
    if (this.noAccess) {
      this.noAccess = '';
      this.ev.access?.(null);
    }
  }

  /**
   * The server changed the account's access while connected (#559). Another role: reopened with it (the
   * controller; what was typed meanwhile stays in the queue). Sharing ended: as when connecting. No access
   * now: disconnected, the queued edits wait (never delivered without the right to write, never dropped)
   * and the local copy stays; tried again after half a minute (the end of sharing finishes in steps), then
   * rarely. Reported while still connecting: handled once connected (start).
   */
  /** The transport's listeners ended, the access unchanged (#566 b): connected again (as after a lost connection). */
  async listenAgain() {
    if (this.stopped || !this.connected) return;
    this.connected = false;
    await this.transport.stop().catch(() => undefined);
    if (this.stopped) return;
    void this.connectInBackground();
  }

  /** The access is lost: nothing is sent from here, other windows don't wait for this one (#672). */
  private stopWriting() {
    const l = this.pid ? live.get(this.pid) : undefined;
    if (l) live.set(this.pid!, { ...l, canWrite: false });
  }

  private async accessChanged(e: Error) {
    if (this.stopped) return;
    if (!this.connected) {
      this.pendingAccess = e;
      return;
    }
    if (e instanceof RoleChangedError) {
      if (e.role !== this.role) this.ev.roleChanged?.(e.role);
      return;
    }
    if (e instanceof SharedGoneError) return void this.ev.gone?.();
    this.connected = false;
    this.noAccess = e.message;
    this.stopWriting();
    await this.transport.stop().catch(() => undefined);
    connectivity.release(this); // asked again rarely now: the others don't wait for it
    if (this.stopped) return;
    this.ev.access?.(e.message);
    void this.connectInBackground(true);
  }

  /**
   * Keeps trying to connect (online event, then backoff) while working on the local copy – also when somebody else
   * reports a server down (#675): the first attempt at once, then at most a minute apart. `soon`: the access
   * was just lost (#559) – the first attempt comes after half a minute (or when the connection comes back),
   * not at once (the loss was just checked), then as after no access.
   */
  async connectInBackground(soon = false) {
    let delay = soon ? NO_ACCESS_SOON_MS : 2_000;
    let skip = soon;
    // The network back, also while an attempt runs (#682).
    let back = false;
    let wake: () => void = () => undefined;
    const off = connectivity.onChange('firebase', (on, sure) => on && sure && ((back = true), wake()));
    try {
      while (!this.stopped && !this.connected) {
        if (connectivity.mayAsk && !skip) {
          try {
            await this.start();
            return;
          } catch (e) {
            connectivity.release(this); // no listener is left: the next attempt asks
            if (this.stopped) return; // left meanwhile: its errors concern nobody any more
            // Only a project that no longer exists ends the session (#60); no access now (link switched
            // off) is shown and tried again later – nothing is forgotten.
            if (e instanceof SharedGoneError) {
              this.ev.gone?.();
              return;
            }
            if (e instanceof RoleChangedError) {
              this.ev.roleChanged?.(e.role);
              return;
            }
            if (e instanceof NoAccessError) {
              // Found when (re)connecting – e.g. opened offline from the local copy (#559): read-only and said
              // once, as when lost while connected; afterwards only the status.
              if (!this.noAccess) {
                this.noAccess = e.message;
                this.stopWriting();
                this.ev.access?.(e.message);
              }
              this.ev.status('error', e.message);
              // The owner switched the link off: tried again rarely (each check reads the visited
              // projects, G4 F3) – or right away when the connection comes back.
              delay = Math.max(delay, NO_ACCESS_RETRY_MS);
            } else this.ev.status('offline');
          }
        }
        skip = false;
        // The network is back: from the shortest gap again – not after the access was lost (each check costs reads).
        if (back && !this.noAccess) delay = 2_000;
        back = false;
        await new Promise<void>((res) => {
          const t = window.setTimeout(done, delay);
          wake = done;
          function done() {
            clearTimeout(t);
            wake = () => undefined;
            res();
          }
        });
        delay = Math.min(Math.max(60_000, delay), delay * 2);
      }
    } finally {
      off();
    }
  }

  read(base: Project): Project {
    const from = Date.now();
    try {
      const p = this.engine.read(base);
      this.shown = Y.decodeStateVector(Y.encodeStateVector(this.engine.doc));
      this.deletedSince = 0;
      if (this.unread) {
        this.unread = false;
        if (!this.stopped) this.schedulePersist();
      }
      return p;
    } finally {
      this.lookLater(from);
    }
  }

  /**
   * A text another device may still tell waits only for a while (`nextLook`): one more read when its time is over, as if
   * something had come – nobody may be writing any more (#703). Only for a time that was still to come at this read
   * (`from`): it had its say about the others, so nothing is ever read round and round.
   */
  private lookLater(from: number) {
    clearTimeout(this.lookTimer);
    const at = this.engine.concurrent?.paras.nextLook() ?? Infinity;
    if (this.stopped || this.engine.noWrites || at <= from || at === Infinity) return;
    // (A day at most: a longer one would go off at once – the clock was set back.)
    this.lookTimer = window.setTimeout(() => this.look(Date.now() - at > LATE_LOOK_MS), Math.min(86_400_000, Math.max(0, at - Date.now())));
  }

  /**
   * … not while nobody could be heard (offline, the access lost, the server not answered yet): what was told meanwhile
   * comes first. `slept`: the computer woke up long after its time – the connection may only be finding that out.
   */
  private look(slept = false) {
    if (slept) {
      this.lookTimer = window.setTimeout(() => this.look(), WAKE_MS);
      return;
    }
    this.lookDue = !this.connected || !this.heard;
    if (!this.lookDue) this.scheduleRemote();
  }

  /** The shared content now, without any effect on what is pushed next (see SyncEngine.peek). */
  peek(base: Project): Project {
    return this.engine.peek(base);
  }

  isEmpty() {
    return this.engine.isEmpty();
  }

  /** `marks`: the formatting by element (#353); without it the shared formatting stays as it is. */
  pushBlocks(blocks: Block[], marks?: ReadonlyMap<string, readonly Span[]>, alts?: () => readonly Alt[] | undefined) {
    if (this.ready && this.canWrite) this.engine.pushBlocks(blocks, marks, alts);
  }

  pushData(p: Project, keepCanvas?: ReadonlySet<CanvasCollection>, hold?: (k: string) => boolean) {
    if (!this.ready || !this.canWrite) return;
    this.engine.pushData(p, keepCanvas, hold);
    dropReplaced(p, this.watch?.replaced() ?? []);
  }

  /** Plot lines / dual marks set here whose line a collaborator joined or deleted meanwhile (#624); each told once. */
  notCarried() {
    return this.engine.concurrent?.paras.notCarried() ?? [];
  }

  /** Whether both who wrote the two texts of a record wrote over this device's `text` there knowing it (#800). */
  knew(record: string, place: ConflictPlace, text: string): boolean {
    return this.watch?.knew(record, place, text) ?? false;
  }

  /** The last read took images the shared document lacks from the local project: a push writes them back (D-084). */
  needsPush(): boolean {
    return this.canWrite && this.engine.hasRepairs();
  }

  setCursor(c: Cursor | null) {
    if (JSON.stringify(c) === JSON.stringify(this.cursor)) return;
    this.cursor = c;
    this.sendPresence();
  }

  setView(v: string) {
    if (v === this.view) return;
    this.view = v;
    this.sendPresence();
  }

  private sendPresence() {
    if (this.connected) this.transport.presence({ ...this.me, cursor: this.cursor, view: this.view });
  }

  private scheduleRemote() {
    if (!this.ready || this.scheduled) return;
    this.scheduled = true;
    // A timer, not requestAnimationFrame: rAF is paused while the window is in the background
    // or minimised, and collaborators' edits must still be applied.
    setTimeout(() => {
      this.scheduled = false;
      if (this.ready) this.ev.remote();
    }, 16);
  }

  /** Stopped with edits this device had no room for – neither in the queue, nor in its copy (#767). */
  lost = false;

  async stop() {
    if (this.stopped) return; // once – a second call must not persist / destroy again
    if (this.queueLacksFrom) this.storeNow(); // (what only the copy would have: another window learns of it, #788)
    clearTimeout(this.againTimer);
    this.stopped = true;
    this.ready = false;
    clearTimeout(this.persistTimer);
    clearTimeout(this.lookTimer);
    clearTimeout(this.tailTimer);
    clearTimeout(this.queueTimer);
    this.offTails();
    try {
      if (this.pid && !(await this.persist())) {
        await this.allStored();
        this.lost = this.unqueued > 0;
      }
    } finally {
      // Even if writing the local copy failed: no listener / presence may stay behind.
      if (this.pid) {
        live.delete(this.pid);
        this.freeClient();
        if (this.canWrite) others.tell('left', this.pid, this.uid); // what is still queued goes from another window (#682)
      }
      connectivity.release(this); // nobody would find out the server is back (#675)
      if (this.connected) await this.transport.stop();
      this.engine.doc.destroy();
    }
  }
}
