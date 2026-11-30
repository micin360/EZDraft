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
import type { Block, Project } from '../types';
import { CanvasCollection, LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine } from './engine';
import type { Cursor, Peer, PresenceInfo, Transport } from './transport';
import type { Role } from './firestore';
import { deleteDocs, deviceId, getDoc, putDoc } from '../local/db';
import { NotReady, syncQueue } from '../local/syncqueue';
import { connectivity } from '../local/connectivity';

/**
 * IndexedDB key (table `docs`) of the mark "this own shared project's file was loaded without this
 * canvas collection" – kept on the device until the complete canvas was saved to the file (D-060 (1)).
 */
export const canvasMarkKey = (pid: string, col: CanvasCollection) => `canvas-unknown:${pid}:${col}`;

const PERSIST_ORIGIN = { persisted: true };
const CHUNK_BYTES = 700_000;

// ------------------------------------------------------------------ outbox delivery for 'yjs'

const live = new Map<string, Transport>();

syncQueue.register('yjs', async (items) => {
  const t = live.get(items[0].key);
  if (!t?.sendBatch) throw new NotReady();
  // Chronological order is kept; consecutive updates are merged into ≤ 700 kB chunks.
  const out: { id: string; update: Uint8Array }[] = [];
  let cur: Uint8Array[] = [];
  let size = 0;
  let firstSeq = items[0].seq!;
  const push = () => {
    if (!cur.length) return;
    out.push({ id: `${deviceId}-${firstSeq}`, update: cur.length === 1 ? cur[0] : Y.mergeUpdates(cur) });
    cur = [];
    size = 0;
  };
  for (const it of items) {
    const u = it.payload as Uint8Array;
    if (size + u.length > CHUNK_BYTES) push();
    if (!cur.length) firstSeq = it.seq!;
    cur.push(u);
    size += u.length;
  }
  push();
  for (let i = 0; i < out.length; i += 400) await t.sendBatch(out.slice(i, i + 400));
});

// ------------------------------------------------------------------ session

export interface SessionEvents {
  /** The shared document changed because of a collaborator (called once per frame at most). */
  remote(): void;
  peers(p: Peer[]): void;
  status(s: 'online' | 'offline' | 'error', message?: string): void;
  /** The shared copy no longer exists on the server (sharing ended). */
  gone?(): void;
}

export class CollabSession {
  readonly engine = new SyncEngine();
  private ready = false;
  private connected = false;
  private stopped = false;
  private scheduled = false;
  private persistTimer = 0;
  private me: Omit<PresenceInfo, 'cursor' | 'view'>;
  private cursor: Cursor | null = null;
  private view = 'editor';
  peers: Peer[] = [];
  /** When the local copy was last written (Unix ms), 0 = no local copy. */
  persistedAt = 0;
  /** The document holds the local copy / the server state – only then may it be persisted. */
  private hasState = false;

  constructor(
    private transport: Transport,
    readonly role: Role,
    me: Omit<PresenceInfo, 'cursor' | 'view'>,
    private ev: SessionEvents,
    /** Firestore project id – enables the local copy and the outbox. */
    private pid: string | null = null,
  ) {
    this.me = me;
    this.engine.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === LOCAL_ORIGIN) {
        if (this.queued) {
          if (this.canWrite) void syncQueue.enqueue('yjs', this.pid!, u);
        } else this.transport.send(u);
      } else if (origin === REMOTE_ORIGIN) this.scheduleRemote();
      if (this.pid && origin !== PERSIST_ORIGIN) this.schedulePersist();
    });
  }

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

  /** Loads the local copy of the shared document. Returns true when there is one. */
  async loadPersisted(): Promise<boolean> {
    if (!this.pid) return false;
    const row = await getDoc(`y:${this.pid}`);
    if (this.stopped) return false; // stopped while reading: nothing is applied or written back
    this.hasState = true;
    if (!row?.state) return false;
    Y.applyUpdate(this.engine.doc, row.state, PERSIST_ORIGIN);
    this.persistedAt = row.updatedAt;
    return !this.engine.isEmpty();
  }

  /** Work with the local copy right away (before / without a connection). Never after stop(). */
  markReady() {
    if (!this.stopped) this.ready = true;
  }

  private schedulePersist() {
    clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => void this.persist(), 400);
  }

  private async persist(): Promise<boolean> {
    // Only a session that read the local copy (or connected) writes it: one stopped before that has
    // an empty document and would overwrite the stored copy – with unsent offline edits – with it.
    if (!this.pid || !this.hasState) return false;
    return putDoc({ key: `y:${this.pid}`, state: Y.encodeStateAsUpdate(this.engine.doc) });
  }

  /** The local copy written now (F6b: before the file's content counts as synchronised); true = stored. */
  async persistNow(): Promise<boolean> {
    if (this.stopped) return false;
    clearTimeout(this.persistTimer);
    return this.persist();
  }

  /** Forgets the local copy (sharing ended) – and the "canvas unknown" marks of the project. */
  static async forget(pid: string) {
    await syncQueue.discard('yjs', pid);
    await deleteDocs(`y:${pid}`, `share:${pid}`, `synced:${pid}`, canvasMarkKey(pid, 'bpos'), canvasMarkKey(pid, 'btype'));
  }

  // ------------------------------------------------------------------ connection

  /** Connects; `seed` fills an empty shared document (the host of a local session). */
  async start(seed?: Project) {
    // A replica of what the server has, to find what it is missing afterwards.
    const server = this.queued ? new Y.Doc() : null;
    await this.transport.start(
      {
        update: (u) => {
          if (server) Y.applyUpdate(server, u);
          Y.applyUpdate(this.engine.doc, u, REMOTE_ORIGIN);
        },
        peers: (p) => {
          this.peers = p;
          this.ev.peers(p);
        },
        status: (s, m) => {
          if (this.stopped) return;
          connectivity.report(s !== 'offline');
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
    if (seed && this.engine.isEmpty()) this.engine.seed(seed);
    if (server && this.pid) {
      // Everything we have that the server doesn't (offline edits, lost queue entries …).
      const missing = Y.encodeStateAsUpdate(this.engine.doc, Y.encodeStateVector(server));
      server.destroy();
      if (this.canWrite && missing.length > 2) await syncQueue.enqueue('yjs', this.pid, missing);
      // Stopped while queueing (D-033): stop the transport, never register as live.
      if (this.stopped) {
        await this.transport.stop().catch(() => undefined);
        throw new Error('Relace byla ukončena.');
      }
      live.set(this.pid, this.transport);
      this.hasState = true;
      syncQueue.flushSoon();
      void this.persist();
    }
    this.connected = true;
    this.ready = true;
    this.sendPresence();
  }

  /** Keeps trying to connect (online event, then backoff) while working on the local copy. */
  async connectInBackground() {
    let delay = 2_000;
    while (!this.stopped && !this.connected) {
      if (connectivity.online) {
        try {
          await this.start();
          return;
        } catch (e) {
          if (this.stopped) return; // left meanwhile: its errors concern nobody any more
          if (/neexistuje|smazán/.test(e instanceof Error ? e.message : String(e))) {
            this.ev.gone?.();
            return;
          }
          this.ev.status('offline');
        }
      }
      await new Promise<void>((res) => {
        const t = window.setTimeout(done, delay);
        const off = connectivity.onChange((on) => on && done());
        function done() {
          clearTimeout(t);
          off();
          res();
        }
      });
      delay = Math.min(60_000, delay * 2);
    }
  }

  read(base: Project): Project {
    return this.engine.read(base);
  }

  /** The shared content now, without any effect on what is pushed next (see SyncEngine.peek). */
  peek(base: Project): Project {
    return this.engine.peek(base);
  }

  isEmpty() {
    return this.engine.isEmpty();
  }

  pushBlocks(blocks: Block[]) {
    if (this.ready && this.canWrite) this.engine.pushBlocks(blocks);
  }

  pushData(p: Project, keepCanvas?: ReadonlySet<CanvasCollection>) {
    if (this.ready && this.canWrite) this.engine.pushData(p, keepCanvas);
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

  async stop() {
    if (this.stopped) return; // once – a second call must not persist / destroy again
    this.stopped = true;
    this.ready = false;
    clearTimeout(this.persistTimer);
    try {
      if (this.pid) await this.persist();
    } finally {
      // Even if writing the local copy failed: no listener / presence may stay behind.
      if (this.pid) live.delete(this.pid);
      if (this.connected) await this.transport.stop();
      this.engine.doc.destroy();
    }
  }
}
