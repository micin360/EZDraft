/**
 * Firestore data model
 *
 *  projects/{pid}                    { title, owner, ownerName, link: 'off'|'view'|'edit',
 *                                      visitors: uid[], stateVersion, createdAt, updatedAt }
 *  projects/{pid}/updates/{auto}     { u: Bytes (Yjs update), by: uid, client, at }
 *  projects/{pid}/state/{version_i}  { v, i, n, data: Bytes }   compacted snapshot in ≤ 900 kB chunks
 *  projects/{pid}/presence/{client}  { uid, name, photo, color, cursor, view, at }
 *
 * Yjs updates are commutative and idempotent, so every client simply applies all update
 * documents it sees (in any order). From time to time a writer compacts them into a snapshot.
 */
import * as Y from 'yjs';
import { firebase } from './firebase';
import type { CloudUser } from './auth';
import { clientId, NoAccessError, Peer, PresenceInfo, SharedGoneError, Transport, TransportHandlers } from './transport';

export type LinkAccess = 'off' | 'view' | 'edit';
export type Role = 'owner' | 'editor' | 'viewer';

export interface CloudProjectInfo {
  id: string;
  title: string;
  owner: string;
  ownerName: string;
  link: LinkAccess;
  updatedAt: number;
}

const CHUNK = 900_000;
const COMPACT_AFTER = 150;
const PRESENCE_TTL = 45_000;

const tsToMs = (v: unknown): number =>
  v && typeof (v as { toMillis?: () => number }).toMillis === 'function' ? (v as { toMillis: () => number }).toMillis() : Number(v) || 0;

// ------------------------------------------------------------------ projects

/** Creates the temporary live copy of a project the owner is sharing (the master copy stays on their Drive). */
export async function createCloudProject(user: CloudUser, title: string, state: Uint8Array): Promise<string> {
  const { db, F } = await firebase();
  const ref = F.doc(F.collection(db, 'projects'));
  const version = 'v' + Date.now().toString(36);
  await F.setDoc(ref, {
    title,
    owner: user.uid,
    ownerName: user.name,
    link: 'off',
    visitors: [],
    stateVersion: version,
    createdAt: F.serverTimestamp(),
    updatedAt: F.serverTimestamp(),
  });
  await writeSnapshot(ref.id, version, state);
  return ref.id;
}

async function writeSnapshot(pid: string, version: string, state: Uint8Array) {
  const { db, F } = await firebase();
  const n = Math.max(1, Math.ceil(state.length / CHUNK));
  const batch = F.writeBatch(db);
  for (let i = 0; i < n; i++) {
    batch.set(F.doc(db, 'projects', pid, 'state', `${version}_${i}`), {
      v: version,
      i,
      n,
      data: F.Bytes.fromUint8Array(state.subarray(i * CHUNK, (i + 1) * CHUNK)),
    });
  }
  await batch.commit();
}

export async function listCloudProjects(user: CloudUser): Promise<CloudProjectInfo[]> {
  const { db, F } = await firebase();
  const col = F.collection(db, 'projects');
  const [own, shared] = await Promise.all([
    F.getDocs(F.query(col, F.where('owner', '==', user.uid))),
    F.getDocs(F.query(col, F.where('visitors', 'array-contains', user.uid))),
  ]);
  const map = new Map<string, CloudProjectInfo>();
  for (const d of [...own.docs, ...shared.docs]) {
    const x = d.data();
    map.set(d.id, {
      id: d.id,
      title: String(x.title ?? 'Bez názvu'),
      owner: String(x.owner ?? ''),
      ownerName: String(x.ownerName ?? ''),
      link: (x.link ?? 'off') as LinkAccess,
      updatedAt: tsToMs(x.updatedAt),
    });
  }
  return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The account's role from the project document (the one rule for opening and for connecting); null = none. */
export function roleOf(d: { owner?: unknown; link?: unknown }, uid: string): Role | null {
  if (d.owner === uid) return 'owner';
  if (d.link === 'edit') return 'editor';
  if (d.link === 'view') return 'viewer';
  return null;
}

const errCode = (e: unknown) => (e as { code?: unknown } | null)?.code;

/**
 * A read of the project document was denied. The rules deny it for a deleted project and for one whose
 * link is switched off alike (they read `resource.data`); the owner may always read an existing one. So
 * the projects the account visited decide – one query, from the server only (never the local cache, G4
 * F4), only after such an error: listed = the project exists -> NoAccessError, otherwise SharedGoneError.
 * A failed check is returned as it is (handled like a lost connection – nothing is forgotten). Issue #60.
 */
async function deniedReason(user: CloudUser, pid: string): Promise<Error> {
  try {
    const { db, F } = await firebase();
    const visited = await F.getDocsFromServer(F.query(F.collection(db, 'projects'), F.where('visitors', 'array-contains', user.uid)));
    if (visited.docs.some((d) => d.id === pid)) return new NoAccessError();
    // Not among the visited projects (adding the account to `visitors` may have failed once): the rules
    // published since let a project that does not exist be read – then a deleted one would not have been
    // denied, so the link is switched off. Which rules apply is seen on an id nobody uses (+1 read).
    try {
      await F.getDocFromServer(F.doc(db, 'projects', `zz${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`));
      return new NoAccessError();
    } catch (e) {
      if (errCode(e) === 'permission-denied') return new SharedGoneError(); // the earlier rules: as before
      throw e;
    }
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Opens a project (own or via shared link) and returns the user's role. SharedGoneError = it no longer
 * exists, NoAccessError = it exists but may not be opened now; any other error = not reachable now.
 */
export async function joinCloudProject(user: CloudUser, pid: string): Promise<{ info: CloudProjectInfo; role: Role }> {
  const { db, F } = await firebase();
  const ref = F.doc(db, 'projects', pid);
  let snap;
  try {
    snap = await F.getDoc(ref);
  } catch (e) {
    if (errCode(e) === 'permission-denied') throw await deniedReason(user, pid);
    throw e;
  }
  if (!snap.exists()) throw new SharedGoneError();
  const x = snap.data();
  const info: CloudProjectInfo = {
    id: pid,
    title: String(x.title ?? 'Bez názvu'),
    owner: String(x.owner ?? ''),
    ownerName: String(x.ownerName ?? ''),
    link: (x.link ?? 'off') as LinkAccess,
    updatedAt: tsToMs(x.updatedAt),
  };
  const role = roleOf(x, user.uid);
  if (!role) throw new NoAccessError();
  if (role !== 'owner' && !(x.visitors ?? []).includes(user.uid)) {
    // Remember the project in "my projects" of the visitor.
    await F.updateDoc(ref, { visitors: F.arrayUnion(user.uid) }).catch(() => undefined);
  }
  return { info, role };
}

/** Ends sharing: deletes the temporary live copy (updates, snapshot, presence, project doc). Owner only. */
export async function deleteCloudProject(pid: string) {
  const { db, F } = await firebase();
  for (const sub of ['updates', 'state', 'presence']) {
    const docs = (await F.getDocs(F.collection(db, 'projects', pid, sub))).docs;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = F.writeBatch(db);
      for (const d of docs.slice(i, i + 400)) batch.delete(d.ref);
      await batch.commit();
    }
  }
  await F.deleteDoc(F.doc(db, 'projects', pid));
}

export async function setLinkAccess(pid: string, link: LinkAccess) {
  const { db, F } = await firebase();
  await F.updateDoc(F.doc(db, 'projects', pid), { link, updatedAt: F.serverTimestamp() });
}

export async function renameCloudProject(pid: string, title: string) {
  const { db, F } = await firebase();
  await F.updateDoc(F.doc(db, 'projects', pid), { title, updatedAt: F.serverTimestamp() });
}

export const shareLink = (pid: string) => `aidraft://project/${pid}`;

export function parseShareLink(text: string): string | null {
  const t = text.trim();
  const m = /project\/([A-Za-z0-9]{10,40})/.exec(t) ?? /^([A-Za-z0-9]{10,40})$/.exec(t);
  return m ? m[1] : null;
}

// ------------------------------------------------------------------ transport

export class FirestoreTransport implements Transport {
  private unsubs: (() => void)[] = [];
  private presenceTimer = 0;
  private heartbeat = 0;
  private me: PresenceInfo | null = null;
  private seen = new Set<string>();
  private lastPresenceWrite = 0;

  constructor(
    private pid: string,
    private user: CloudUser,
    private canWrite: boolean,
    /** The owner the project was opened with: another owner = the id was created anew by someone else. */
    private owner?: string,
  ) {}

  async start(h: TransportHandlers, currentState: () => Uint8Array) {
    try {
      await this.connect(h, currentState);
    } catch (e) {
      // A failed attempt leaves nothing running (the session retries later).
      for (const u of this.unsubs) u();
      this.unsubs = [];
      throw e;
    }
  }

  private async connect(h: TransportHandlers, currentState: () => Uint8Array) {
    const { db, F } = await firebase();
    // From the server: the project may have been deleted (sharing ended) while we were away.
    let proj;
    try {
      proj = await F.getDocFromServer(F.doc(db, 'projects', this.pid));
    } catch (e) {
      if (errCode(e) === 'permission-denied') throw await deniedReason(this.user, this.pid);
      throw e;
    }
    if (!proj.exists()) throw new SharedGoneError();
    const pd = proj.data() ?? {};
    // The project this session belongs to was deleted and its id created again by another account:
    // sharing ended – nothing is sent into the other account's project (G4 Z1).
    if (this.owner && pd.owner !== this.owner) throw new SharedGoneError();
    const version = String(pd.stateVersion ?? '');
    // The role as the server has it now (the owner may have changed the link since it was cached).
    const roleNow = roleOf(pd, this.user.uid) ?? 'viewer';
    h.role?.(roleNow);

    // 1. compacted snapshot
    const chunks = (await F.getDocs(F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('v', '==', version)))).docs
      .map((d) => d.data())
      .sort((a, b) => a.i - b.i);
    // A snapshot replaced (and its chunks deleted) by another writer while it was read: read again.
    // Still incomplete with the same version (damaged by an earlier version's compaction): the session
    // goes on without it – the local copies send what the server lacks (`missing`) – but never compacts,
    // which would turn the missing base into lost content (G4 C3).
    const complete = !version || (chunks.length > 0 && chunks.length === chunks[0].n && chunks.every((c, i) => c.i === i));
    if (!complete) {
      const again = await F.getDocFromServer(F.doc(db, 'projects', this.pid));
      if (String(again.data()?.stateVersion ?? '') !== version) throw new Error('Snímek sdíleného projektu se právě mění – zkusím to znovu.');
    }
    if (complete && chunks.length) {
      const parts = chunks.map((c) => (c.data as import('firebase/firestore').Bytes).toUint8Array());
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) {
        all.set(p, o);
        o += p.length;
      }
      h.update(all);
    }

    // 2. incremental updates (first snapshot delivers all existing ones)
    let first = true;
    await new Promise<void>((resolve, reject) => {
      const unsub = F.onSnapshot(
        F.collection(db, 'projects', this.pid, 'updates'),
        { includeMetadataChanges: false },
        (snap) => {
          for (const ch of snap.docChanges()) {
            if (ch.type !== 'added' || this.seen.has(ch.doc.id)) continue;
            this.seen.add(ch.doc.id);
            const d = ch.doc.data();
            // Only the documents this transport sent are skipped (`seen`, sendBatch) – never by the
            // page-wide clientId: an earlier session of this page may have sent what this one's
            // document lacks, and compaction would delete it without it in the snapshot (#62).
            h.update((d.u as import('firebase/firestore').Bytes).toUint8Array());
          }
          h.status(snap.metadata.fromCache ? 'offline' : 'online');
          if (first) {
            first = false;
            resolve();
            // Never under a role the server no longer gives (the session is reopened with the new one).
            if (this.canWrite && roleNow !== 'viewer' && complete && snap.size > COMPACT_AFTER) void this.compact(currentState(), snap.docs.map((d) => d.id), version);
          }
        },
        (err) => {
          h.status('error', err.message);
          if (first) reject(err);
        },
      );
      this.unsubs.push(unsub);
    });

    // 3. presence
    this.unsubs.push(
      F.onSnapshot(F.collection(db, 'projects', this.pid, 'presence'), (snap) => {
        const now = Date.now();
        const peers: Peer[] = [];
        for (const d of snap.docs) {
          if (d.id === clientId) continue;
          const x = d.data() as PresenceInfo & { at: number };
          if (now - (x.at ?? 0) > PRESENCE_TTL) continue;
          peers.push({ ...x, id: d.id, at: x.at });
        }
        h.peers(peers);
      }),
    );
    this.heartbeat = window.setInterval(() => this.me && void this.writePresence(), 15_000);
    window.addEventListener('beforeunload', this.onUnload);
  }

  /** Outgoing updates go through the local sync queue (see session.ts), not directly. */
  readonly queued = true;

  send() {
    /* delivered by sendBatch from the sync queue */
  }

  /**
   * Writes queued updates as ONE transactional batch. Document ids are unique per attempt (device +
   * window + queue sequence + random, session.ts): the rules only allow `create`, so a retry after an
   * unconfirmed write may leave a duplicate document – harmless for Yjs, removed by compaction (#49).
   * Resolves only when the server confirmed the batch (times out when offline -> retried later).
   */
  async sendBatch(items: { id: string; update: Uint8Array }[]) {
    // A viewer never "delivers": resolving would let the queue remove items the server never got (#59).
    if (!this.canWrite) throw new Error('Projekt máte jen pro čtení – změny nelze odeslat.');
    if (!items.length) return;
    const { db, F } = await firebase();
    const batch = F.writeBatch(db);
    for (const it of items) {
      this.seen.add(it.id);
      batch.set(F.doc(db, 'projects', this.pid, 'updates', it.id), {
        u: F.Bytes.fromUint8Array(it.update),
        by: this.user.uid,
        client: clientId,
        at: F.serverTimestamp(),
      });
    }
    batch.update(F.doc(db, 'projects', this.pid), { updatedAt: F.serverTimestamp() });
    let timer = 0;
    try {
      await Promise.race([
        batch.commit(),
        new Promise((_, rej) => {
          timer = window.setTimeout(() => rej(new Error('network timeout – server did not confirm the write')), 20_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  presence(p: PresenceInfo) {
    this.me = p;
    const wait = Math.max(0, 300 - (Date.now() - this.lastPresenceWrite));
    clearTimeout(this.presenceTimer);
    this.presenceTimer = window.setTimeout(() => void this.writePresence(), wait);
  }

  private async writePresence() {
    if (!this.me) return;
    this.lastPresenceWrite = Date.now();
    const { db, F } = await firebase();
    await F.setDoc(F.doc(db, 'projects', this.pid, 'presence', clientId), { ...this.me, at: Date.now() }).catch(() => undefined);
  }

  /**
   * Writes the full state as a new snapshot and deletes the update documents it contains. The new
   * snapshot replaces `base` (the one this session read) only if no other writer replaced it meanwhile
   * (transaction, +1 read); otherwise its own chunks are deleted and nothing else is touched.
   */
  private async compact(state: Uint8Array, ids: string[], base: string) {
    try {
      const { db, F } = await firebase();
      const version = 'v' + Date.now().toString(36);
      await writeSnapshot(this.pid, version, state);
      const ref = F.doc(db, 'projects', this.pid);
      const won = await F.runTransaction(db, async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists() || String(cur.data()?.stateVersion ?? '') !== base) return false;
        tx.update(ref, { stateVersion: version, updatedAt: F.serverTimestamp() });
        return true;
      });
      if (!won) {
        const mine = (await F.getDocs(F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('v', '==', version)))).docs;
        const batch = F.writeBatch(db);
        for (const d of mine) batch.delete(d.ref);
        await batch.commit();
        return;
      }
      for (let i = 0; i < ids.length; i += 400) {
        const batch = F.writeBatch(db);
        for (const id of ids.slice(i, i + 400)) batch.delete(F.doc(db, 'projects', this.pid, 'updates', id));
        await batch.commit();
      }
      // Only the chunks of the snapshot this one replaced: any other may be another writer's, still being
      // written or already current (its transaction decides) – never decided by the clocks (G4 C3).
      const old = (await F.getDocs(F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('v', '==', base)))).docs;
      if (old.length) {
        const batch = F.writeBatch(db);
        for (const d of old.slice(0, 400)) batch.delete(d.ref);
        await batch.commit();
      }
    } catch {
      /* another writer may be compacting at the same time – harmless */
    }
  }

  private onUnload = () => {
    void this.removePresence();
  };

  private async removePresence() {
    const { db, F } = await firebase();
    await F.deleteDoc(F.doc(db, 'projects', this.pid, 'presence', clientId)).catch(() => undefined);
  }

  async stop() {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    clearInterval(this.heartbeat);
    clearTimeout(this.presenceTimer);
    window.removeEventListener('beforeunload', this.onUnload);
    await this.removePresence();
  }
}
