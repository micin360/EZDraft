/**
 * Firestore data model
 *
 *  projects/{pid}                    { title, owner, ownerName, ownerEmail, link: 'off'|'view'|'edit',
 *                                      visitors: uid[], stateVersion, createdAt, updatedAt }
 *                                    ownerEmail = the owner's verified e-mail (rules), shown when a link is
 *                                    opened; a link gives access only after confirming = in visitors (D-191)
 *  teams/{pid}                       { people: email[], roles: { email: role }, joined: email[],
 *                                      declined: email[], updatedAt }   the people a project is shared with
 *                                    by e-mail (D-183, people.ts) – read only by the owner and the people
 *                                    who accepted (D-191), never by link holders or earlier visitors
 *  invites/{pid}~{email}             { pid, to, from, title, createdAt }   a waiting invitation (D-191):
 *                                    only the title and the inviter's verified e-mail (rules)
 *  projects/{pid}/updates/{auto}     { u: Bytes (Yjs update), by: uid, client, at }
 *  projects/{pid}/state/{version_i}  { v, i, n, data: Bytes }   compacted snapshot in ≤ 900 kB chunks
 *  projects/{pid}/state/yp-{g}-{i}   { y: 'part', group, part, parts, len, data: Bytes, by, client, at }
 *                                    a part of a Yjs update over 900 kB (no `v`: earlier versions
 *                                    neither read nor delete it – D-083, updatelog.ts)
 *  projects/{pid}/presence/{client}  { uid, name, photo, color, cursor, view, at }
 *
 * Yjs updates are commutative and idempotent, so every client simply applies all update
 * documents it sees (in any order). From time to time a writer compacts them into a snapshot.
 */
import * as Y from 'yjs';
import { firebase } from './firebase';
import type { CloudUser } from './auth';
import { clientId, EarlierWriteArrived, NO_ACCESS_INVITED, NO_ACCESS_PEOPLE, NoAccessError, Peer, PresenceInfo, readPresence, RoleChangedError, SharedGoneError, Transport, TransportHandlers } from './transport';
import { COMMIT_BYTES, commitTimeoutMs, deleteBatches, PartAssembler, planCommits, STALL_PROBE_BYTES } from './updatelog';
import { stripInvisible } from '../shorttext';
import { writes } from './writes';
import { ACCESS_LOST, AccountChangedError, firestoreErrText } from './firestoreerrors';
import { abandon, abandoned, goneFromServer } from './abandoned';
import { answered, askLists, SERVER_WAIT_MS, type Docs, type ListEar } from './serverwait';
import { inviteId, invitesGone, inviteTitle, memberRole, newlyInvited, normEmail, peopleFields, readPeople, statusOf, verifiedEmail, type Person, type PersonRole } from './people';

export type LinkAccess = 'off' | 'view' | 'edit';
export type Role = 'owner' | 'editor' | 'viewer';

export interface CloudProjectInfo {
  id: string;
  title: string;
  owner: string;
  ownerName: string;
  /** The owner's verified e-mail (D-191; '' = not known – a project shared by an earlier version). */
  ownerEmail: string;
  link: LinkAccess;
  updatedAt: number;
  /** The people it is shared with by e-mail (D-183). */
  people: Person[];
  /** The account's own role among them (null = not listed or e-mail not verified). */
  member: PersonRole | null;
  /** The owner has it in a file, on any device or on Drive (#831); missing = not known (shared by an earlier version). */
  filed?: boolean;
  /** Own, changes made here wait to be sent – only opening it sends them (#831; never from the server). */
  waits?: boolean;
  /** `filed` as this device knows it; the server doesn't yet (#831; on this device only). */
  untold?: boolean;
  /** Own, its sharing is over: this device still has a copy (#831; never in the cloud). */
  ended?: boolean;
}

/** Shown in the Hub, the status bar and the window title (written by the owner or an editor): D-120. */
const titleOf = (v: unknown): string => stripInvisible(String(v ?? 'Bez názvu')).trim() || 'Bez názvu';

/** The project's info from its document (and its team, when the account may read it) as `user` sees it. */
function infoOf(id: string, x: Record<string, unknown>, user: CloudUser, team: Record<string, unknown> = {}): CloudProjectInfo {
  return {
    id,
    title: titleOf(x.title),
    owner: String(x.owner ?? ''),
    ownerName: stripInvisible(String(x.ownerName ?? '')).trim(),
    ownerEmail: typeof x.ownerEmail === 'string' ? normEmail(x.ownerEmail) : '',
    link: (x.link ?? 'off') as LinkAccess,
    updatedAt: tsToMs(x.updatedAt),
    people: readPeople(team),
    member: memberRole(team, user),
    ...(typeof x.filed === 'boolean' ? { filed: x.filed } : {}),
  };
}

const CHUNK = 900_000;
/** A refused write checks the access again only this long after a check that found nothing changed (#559). */
const RECHECK_QUIET_MS = 10 * 60_000;
/** A check that could not be made (offline) is made again after this, when nothing else would tell (#559). */
const RECHECK_RETRY_MS = 60_000;
/** A colleague's access refused (a listener, a write, the link switched off, the team deleted): checked this
 *  long after – ending sharing switches the link off and deletes the team first and the project right after,
 *  and then the end is told, not a switched-off link or a removal (#566 3). */
const LINK_OFF_SETTLE_MS = 5_000;
/** Reconnections asked because a listener ended while the access stayed (#566 b): at most this many … */
const RECONNECTS_MAX = 3;
/** … per this long. */
const RECONNECTS_MS = 10 * 60_000;
/** The whole content of a project read before its deletion. */
const CONTENT_WAIT_MS = 120_000;
/** A tidying write nobody needs the result of is not waited for longer. */
const LEFT_OVER_MS = 2_000;
/** The server's answer to a new listener comes this soon after what the device remembers. */
const CACHE_FIRST_MS = 3_000;
const COMPACT_AFTER = 150;
const PRESENCE_TTL = 45_000;
/** The own announcement is written again this often while somebody else is here … */
const PRESENCE_BEAT_MS = 15_000;
/** … and this often alone (well within the TTL: whoever comes sees who is here). */
const PRESENCE_ALONE_MS = 30_000;
/** A new position is written at most this often (D-233). */
const PRESENCE_GAP_MS = 1_000;
/** A position waits this long for the text typed with it (the queue sends it after 150 ms) and goes with it. */
const PRESENCE_GRACE_MS = 250;
/** The project's `updatedAt` (the order of the lists only) goes with the text at most this often (#649). */
const TOUCH_MS = 10_000;
/** Monotonic: a corrected clock never stops the announcements. */
const ticks = () => performance.now();

const tsToMs = (v: unknown): number =>
  v && typeof (v as { toMillis?: () => number }).toMillis === 'function' ? (v as { toMillis: () => number }).toMillis() : Number(v) || 0;

// ------------------------------------------------------------------ projects

/**
 * An operation of several requests belongs to the account that started it (D-215): the returned check fails once
 * another one (or none) is signed in, so the rest is never sent – nor a refusal taken for an answer – under that one.
 */
async function sameAccount(uid?: string): Promise<() => void> {
  const { auth } = await firebase();
  const was = uid ?? auth.currentUser?.uid;
  const check = () => {
    if (auth.currentUser?.uid !== was) throw new AccountChangedError();
  };
  check();
  return check;
}

/**
 * Writes now or not at all (#597, D-208): a transaction – never the device's queue, from which a write the user was
 * told had failed could go through much later. Not confirmed within `ms`: an error, and it isn't tried again (only the
 * request already on its way may still arrive).
 */
async function writeNow(fill: (tx: import('firebase/firestore').Transaction) => unknown, ms = SERVER_WAIT_MS, same?: () => void): Promise<void> {
  const { db, F } = await firebase();
  same ??= await sameAccount();
  let over = false;
  let runs = 0;
  try {
    await answered(
      F.runTransaction(db, async (tx) => {
        runs++;
        same!();
        await fill(tx);
        same!();
        if (over) throw new Error('network timeout – given up');
      }),
      ms,
    );
  } catch (e) {
    // Sent again by the SDK after a lost answer: a refusal then may only mean the first one was written.
    // (Lost again and again: the same.)
    const code = errCode(e);
    if (runs > 1 && ['permission-denied', 'not-found', 'unavailable', 'deadline-exceeded'].includes(code as string)) throw Object.assign(new Error('network timeout – maybe written already'), { last: code });
    throw e;
  } finally {
    over = true;
  }
}

/**
 * Creates the temporary live copy of a project the owner is sharing (the master copy stays on their Drive). A failure
 * leaves nothing behind: what may still have been written is remembered and removed (`sweepAbandoned`), and
 * no other copy is made before that.
 */
export async function createCloudProject(user: CloudUser, title: string, state: Uint8Array, filed = false): Promise<string> {
  const { db, F } = await firebase();
  const same = await sameAccount(user.uid);
  await sweepAbandoned(user.uid);
  const ref = F.doc(F.collection(db, 'projects'));
  const version = 'v' + Date.now().toString(36);
  // The version is set only once every chunk is written (a snapshot may take several commits): until
  // then the project has no snapshot – never one that points at missing chunks (#61).
  try {
    await writeNow(async (tx) => {
      // +1 read: sent again after a lost answer, it never goes over what was made meanwhile. (Rules older than D-191
      // deny reading a project that does not exist.)
      const there = await tx.get(ref).then((d) => d.exists(), (e: unknown) => {
        if (errCode(e) !== 'permission-denied') throw e;
        return false;
      });
      if (there) return;
      tx.set(ref, {
        title,
        owner: user.uid,
        ownerName: user.name,
        // The rules accept only the account's own verified e-mail (D-191).
        ownerEmail: verifiedEmail(user),
        link: 'off',
        visitors: [],
        stateVersion: '',
        // Marks a copy being created (only the owner may change it): nothing else is ever taken for unfinished.
        creating: true,
        // Without a file it is offered on its owner's Projects page (#831).
        filed,
        createdAt: F.serverTimestamp(),
        updatedAt: F.serverTimestamp(),
      });
    }, SERVER_WAIT_MS, same);
    for (const c of snapshotCommits(F, db, ref.id, version, state)) await writeNow((tx) => c.docs.forEach((d) => tx.set(d.ref, d.data)), commitTimeoutMs(c.bytes), same);
    // An update: never written once the copy was removed.
    await writeNow((tx) => tx.update(ref, { stateVersion: version, creating: false, updatedAt: F.serverTimestamp() }), SERVER_WAIT_MS, same);
  } catch (e) {
    dropCloudProject(user.uid, ref.id);
    throw e;
  }
  return ref.id;
}

/** The owner has the shared project in a file now, or not any more (#831). One write, nothing is read. */
export async function markFiled(uid: string, pid: string, filed: boolean): Promise<void> {
  const { db, F } = await firebase();
  await sameAccount(uid);
  await writes.follow(F.updateDoc(F.doc(db, 'projects', pid), { filed }));
}

/** A live copy nobody was given (its making failed, or nobody wants it any more): removed now or later, never left behind (#597). */
export function dropCloudProject(uid: string, pid: string) {
  abandon(uid, pid);
  void sweepAbandoned(uid).catch(() => undefined);
}

const sweeps = new Map<string, Promise<void>>();

/** Removes the account's abandoned live copies from the server; fails when the server didn't confirm it. One at a time. */
export function sweepAbandoned(uid: string): Promise<void> {
  const running = sweeps.get(uid);
  if (running) return running.catch(() => undefined).then(() => sweepAbandoned(uid));
  const run = (async () => {
    const same = await sameAccount(uid);
    for (const pid of abandoned(uid).keys()) {
      same();
      await deleteCloudProject(pid, uid);
      goneFromServer(uid, pid);
    }
  })().finally(() => sweeps.delete(uid));
  sweeps.set(uid, run);
  return run;
}

/**
 * Writes a snapshot's chunks in commits of ≤ COMMIT_BYTES (one commit is limited to 10 MiB). Readers
 * only use the chunks of `stateVersion`, which is switched after this returned – so a snapshot written
 * over several commits is never seen half written.
 */
async function writeSnapshot(pid: string, version: string, state: Uint8Array) {
  const { db, F } = await firebase();
  for (const c of snapshotCommits(F, db, pid, version, state)) {
    const batch = F.writeBatch(db);
    for (const d of c.docs) batch.set(d.ref, d.data);
    await writes.follow(batch.commit(), c.bytes);
  }
}

type Fb = Awaited<ReturnType<typeof firebase>>;

function* snapshotCommits(F: Fb['F'], db: Fb['db'], pid: string, version: string, state: Uint8Array) {
  const n = Math.max(1, Math.ceil(state.length / CHUNK));
  const perCommit = Math.max(1, Math.floor(COMMIT_BYTES / CHUNK));
  for (let first = 0; first < n; first += perCommit) {
    const docs = [];
    for (let i = first; i < Math.min(n, first + perCommit); i++) {
      docs.push({
        ref: F.doc(db, 'projects', pid, 'state', `${version}_${i}`),
        data: { v: version, i, n, data: F.Bytes.fromUint8Array(state.subarray(i * CHUNK, (i + 1) * CHUNK)) },
      });
    }
    yield { docs, bytes: Math.min(state.length, (first + perCommit) * CHUNK) - first * CHUNK };
  }
}

/** How long an unfinished share may still be being written (createCloudProject of a large project). */
export const UNFINISHED_AFTER_MS = 3_600_000;

/**
 * The account's own project whose creation never finished: still marked `creating` (set and cleared by
 * the owner only – an editor can empty `stateVersion`, never this), no snapshot version, link still off
 * and no visitors (nobody was given it), created long enough ago. Earlier versions never mark a project.
 */
export function unfinished(x: Record<string, unknown>, uid: string, now = Date.now()): boolean {
  const created = tsToMs(x.createdAt);
  const visitors = Array.isArray(x.visitors) ? x.visitors.length : 0;
  return x.owner === uid && x.creating === true && x.stateVersion === '' && x.link === 'off' && !visitors && created > 0 && now - created > UNFINISHED_AFTER_MS;
}

/**
 * Removes an unfinished share – only after the SERVER confirmed it still is one (the list may come from
 * the device's cache, and another device of the owner may have finished it since; offline this fails
 * and nothing is queued; G4b C5).
 */
async function removeUnfinished(pid: string, uid: string) {
  const { db, F } = await firebase();
  const now = await answered(F.getDocFromServer(F.doc(db, 'projects', pid)));
  if (!now.exists() || !unfinished(now.data() ?? {}, uid)) return;
  await deleteCloudProject(pid);
}

/** The account's projects and the ones shared with it. With `ear` also what the device remembers, said as such (askLists). */
export async function listCloudProjects(user: CloudUser, ear?: ListEar<CloudProjectInfo>): Promise<CloudProjectInfo[]> {
  const { db, F } = await firebase();
  const col = F.collection(db, 'projects');
  const email = verifiedEmail(user);
  return askLists(
    F,
    [
      { q: F.query(col, F.where('owner', '==', user.uid)) },
      { q: F.query(col, F.where('visitors', 'array-contains', user.uid)) },
      // The teams the account's verified e-mail accepted (D-183, D-191) – also before it was ever opened.
      // Other rules refuse this query: then only these are missing (the rest as before).
      ...(email ? [{ q: F.query(F.collection(db, 'teams'), F.where('joined', 'array-contains', email)), deniedIsNone: true }] : []),
    ],
    (docs, fresh) => projectList(user, docs, fresh, !!ear),
    ear,
  );
}

/**
 * `fresh`: the documents are the server's – otherwise nothing more is asked of it, and nothing removed. `patient`:
 * the caller shows what is known meanwhile (askLists), so the rest of the answer has no time limit.
 */
async function projectList(user: CloudUser, [own, shared, teams = []]: Docs[], fresh: boolean, patient: boolean): Promise<CloudProjectInfo[]> {
  const { db, F } = await firebase();
  const team = new Map(teams.map((t) => [t.id, t.data() as Record<string, unknown>]));
  const docs = new Map([...own, ...shared].map((d) => [d.id, d.data() as Record<string, unknown>]));
  // A project shared by e-mail and never opened: its document read one by one (a team without a project –
  // sharing ended meanwhile – is left out).
  await Promise.all(
    [...team.keys()].filter((id) => !docs.has(id)).map(async (id) => {
      const ref = F.doc(db, 'projects', id);
      const d = await (!fresh ? F.getDocFromCache(ref) : patient ? F.getDoc(ref) : answered(F.getDoc(ref))).catch((e: unknown) => {
        if (fresh && errCode(e) !== 'permission-denied') throw e; // the list would silently lack it
        return null;
      });
      if (d?.exists()) docs.set(id, d.data() as Record<string, unknown>);
    }),
  );
  const out: CloudProjectInfo[] = [];
  const dropped = abandoned(user.uid);
  if (fresh) {
    if ([...dropped.keys()].some((id) => docs.has(id))) void sweepAbandoned(user.uid).catch(() => undefined);
    for (const id of dropped.keys()) if (!docs.has(id)) goneFromServer(user.uid, id);
  }
  for (const [id, x] of docs) {
    if (dropped.has(id)) continue;
    if (unfinished(x, user.uid)) {
      // Sharing failed halfway (the app closed while the snapshot was written): only an incomplete copy
      // nobody else knows – never listed, removed (best effort; the master copy is the owner's).
      if (fresh) void removeUnfinished(id, user.uid).catch(() => undefined);
      continue;
    }
    out.push(infoOf(id, x, user, team.get(id)));
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * The team of a project (D-183): {} when there is none or the account may not read it (not the owner and
 * not in it, or rules older than D-183). Another error (no connection) is thrown. `server`: never the
 * device's cache (what the people are now – the sharing dialog, an access check, #560). `strict`: a refused
 * read is thrown too (never taken for „nobody“ – the sharing dialog of a Správce removed meanwhile, #560).
 */
export async function readTeam(pid: string, server = false, strict = false): Promise<Record<string, unknown>> {
  const { db, F } = await firebase();
  try {
    const ref = F.doc(db, 'teams', pid);
    const t = await answered(server ? F.getDocFromServer(ref) : F.getDoc(ref));
    return t.exists() ? ((t.data() ?? {}) as Record<string, unknown>) : {};
  } catch (e) {
    if (errCode(e) === 'permission-denied' && !strict) return {};
    throw e;
  }
}

/**
 * The account's role from the project document (the one rule for opening and for connecting); null = none.
 * The link and the account's place among the people (verified e-mail, D-183) – the higher one counts; a
 * Správce edits like an editor (managing people is `canManage`, people.ts).
 */
export function roleOf(d: { owner?: unknown; link?: unknown; visitors?: unknown; people?: unknown; roles?: unknown; joined?: unknown; declined?: unknown }, user: { uid: string; email?: string; verified?: boolean }): Role | null {
  if (d.owner === user.uid) return 'owner';
  const member = memberRole(d, user);
  // The link counts only for an account that confirmed opening it – it is among the visitors (D-191, as the rules).
  const link = Array.isArray(d.visitors) && d.visitors.includes(user.uid) ? d.link : 'off';
  if (link === 'edit' || member === 'admin' || member === 'editor') return 'editor';
  if (link === 'view' || member === 'viewer') return 'viewer';
  return null;
}

const errCode = (e: unknown) => (e as { code?: unknown } | null)?.code;

/** `p`'s value, or false when it did not settle within `ms` (a rejection of `p` is passed on). */
async function raceTimeout<T>(p: Promise<T>, ms: number): Promise<T | false> {
  let timer = 0;
  try {
    return await Promise.race([p, new Promise<false>((res) => (timer = window.setTimeout(() => res(false), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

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
    const visited = await answered(F.getDocsFromServer(F.query(F.collection(db, 'projects'), F.where('visitors', 'array-contains', user.uid))));
    if (visited.docs.some((d) => d.id === pid)) return new NoAccessError();
    // Not among the visited projects (an accepted person never is, D-191): the rules published since let a
    // project that does not exist be read – then a deleted one would not have been denied, so the account
    // was removed from the people (or sharing is ending). Which rules apply is seen on an id nobody uses (+1 read).
    try {
      await answered(F.getDocFromServer(F.doc(db, 'projects', `zz${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`)));
      return await peopleReason(user, pid);
    } catch (e) {
      if (errCode(e) === 'permission-denied') return new SharedGoneError(); // the earlier rules: as before
      throw e;
    }
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Why an account that is not among the visitors has no access (#560): removed and invited again (its new
 * invitation waits – +1 read), otherwise removed (or left) or sharing ended. Never „the link was switched off“.
 */
async function peopleReason(user: CloudUser, pid: string): Promise<NoAccessError> {
  const email = verifiedEmail(user);
  if (email) {
    try {
      const { db, F } = await firebase();
      if ((await answered(F.getDocFromServer(F.doc(db, 'invites', inviteId(pid, email))))).exists()) return new NoAccessError(NO_ACCESS_INVITED);
    } catch {
      /* not readable (none): removed */
    }
  }
  return new NoAccessError(NO_ACCESS_PEOPLE);
}

/** What the account is asked before a project is opened through a link for the first time (D-191). */
export interface LinkQuestion {
  /** The project's title – plain text. */
  title: string;
  /** The owner's verified e-mail. */
  ownerEmail: string;
}

/** The account did not confirm opening a project through its link (D-191): nothing was opened or written. */
export class OpenCancelledError extends Error {
  constructor() {
    super('Otevření projektu z odkazu jste zrušili.');
    this.name = 'OpenCancelledError';
  }
}

/**
 * Opens a project (own or via shared link) and returns the user's role. SharedGoneError = it no longer
 * exists, NoAccessError = it exists but may not be opened now; any other error = not reachable now.
 * Through a link for the first time (not the owner, not an accepted person, not a visitor yet – D-191) the
 * account is asked first with the title and the owner's verified e-mail (`confirm`); without it, without
 * that e-mail, or when declined (OpenCancelledError), nothing is opened and nothing written. `ms`: how long the
 * server may take to say what the project is.
 */
export async function joinCloudProject(user: CloudUser, pid: string, confirm?: (q: LinkQuestion) => Promise<boolean>, ms = SERVER_WAIT_MS): Promise<{ info: CloudProjectInfo; role: Role }> {
  const { db, F } = await firebase();
  const ref = F.doc(db, 'projects', pid);
  let snap;
  try {
    snap = await answered(F.getDoc(ref), ms);
  } catch (e) {
    if (errCode(e) === 'permission-denied') throw await deniedReason(user, pid);
    throw e;
  }
  if (!snap.exists()) throw new SharedGoneError();
  const x = snap.data();
  const team = await answered(readTeam(pid), ms);
  const info = infoOf(pid, x, user, team);
  const visited = Array.isArray(x.visitors) && x.visitors.includes(user.uid);
  // The people only from the team (never fields the owner wrote into the project document); the link counts
  // for a visitor, and for one who is asked below as it will once confirmed – never for an accepted person
  // who never confirmed it (the rules would refuse its writes).
  const role = roleOf({ owner: x.owner, link: x.link, visitors: visited || !info.member ? [user.uid] : [], ...team }, user);
  if (!role) throw await peopleReason(user, pid);
  if (role === 'owner') {
    // The owner's verified e-mail shown to link holders (D-191): written once, or after the address changed.
    const email = verifiedEmail(user);
    // Not waited for: offline the write would wait for the connection (persistent cache) and hold the opening.
    if (email && info.ownerEmail !== email) void writes.follow(F.updateDoc(ref, { ownerEmail: email })).catch(() => undefined);
  } else if (!info.member && !visited) {
    // Only the link: asked first (D-191) – the rules give the content only after this account added itself.
    if (!info.ownerEmail) throw new NoAccessError('Projekt z odkazu teď otevřít nejde: chybí ověřený e-mail jeho vlastníka. Požádejte vlastníka, aby projekt jednou otevřel v aktuální verzi EZDraftu.');
    if (!confirm) throw new NoAccessError('Projekt z odkazu jde otevřít jen po potvrzení – otevřete odkaz přes Soubor → „Otevřít sdílený odkaz…“.');
    if (!(await confirm({ title: info.title, ownerEmail: info.ownerEmail }))) throw new OpenCancelledError();
    await writeNow((tx) => tx.update(ref, { visitors: F.arrayUnion(user.uid) }));
  }
  // An accepted person is never added to the visitors (D-191): „Sdíleno se mnou“ finds it through the team, and
  // once removed from the people it has no access left through a link it never confirmed.
  return { info, role };
}

/**
 * Ending sharing failed (deleteCloudProject). `accessEnded`: the colleagues' access had ended already – the
 * link was switched off and the people (with their invitations) removed – only the rest of the live copy
 * was not deleted; running it again finishes it. Otherwise the people still have access (D-191).
 */
export class StopSharingError extends Error {
  constructor(
    readonly accessEnded: boolean,
    readonly reason: unknown,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'StopSharingError';
  }
}

/**
 * Ends sharing: deletes the temporary live copy (updates, snapshot, presence, project doc). Owner only.
 * Access ends first – the link switched off, the waiting invitations deleted (nothing left to accept), then
 * the people – and only then is the rest deleted (D-191). Safe to run again: it finishes what is left. A
 * failure is a StopSharingError that says whether the colleagues' access had ended already.
 */
export async function deleteCloudProject(pid: string, uid?: string) {
  const { db, F } = await firebase();
  let accessEnded = false;
  try {
    const go = await sameAccount(uid); // `uid`: whose it is – Firebase may know of another account before the app does
    const write = (fill: Parameters<typeof writeNow>[0]) => writeNow(fill, SERVER_WAIT_MS, go);
    // Gone already (an earlier run finished, its answer lost): nothing left to do. From the server only.
    const now = await answered(F.getDocFromServer(F.doc(db, 'projects', pid))).catch((e: unknown) => {
      go(); // refused to another account: says nothing
      if (errCode(e) === 'permission-denied') return null; // earlier rules deny a project that does not exist
      throw e;
    });
    if (!now?.exists()) return;
    // The link off: nobody opens it through the link any more (a project already gone is fine).
    await write((tx) => tx.update(F.doc(db, 'projects', pid), { link: 'off' })).catch((e: unknown) => {
      if (errCode(e) !== 'not-found') throw e;
    });
    // The waiting invitations (D-191): their rules ask the project and the team who may remove them.
    // From the server (#588): a team as this device remembers it could miss who waits, or say there is none.
    const team = await readTeam(pid, true);
    go();
    // No team any more (an earlier run removed it) and the link off: nobody has access already.
    if (!Object.keys(team).length) accessEnded = true;
    const waiting = readPeople(team).filter((p) => statusOf(p) === 'pending');
    for (let i = 0; i < waiting.length; i += 400) {
      await write((tx) => waiting.slice(i, i + 400).forEach((p) => tx.delete(F.doc(db, 'invites', inviteId(pid, p.email)))));
    }
    // Then the team: its rules ask the project who the owner is (none = may not be removed any more).
    await write((tx) => tx.delete(F.doc(db, 'teams', pid))).catch((e: unknown) => {
      go();
      if (errCode(e) !== 'permission-denied') throw e; // rules older than D-183: there is no team
    });
    accessEnded = true;
    for (const sub of ['updates', 'state', 'presence']) {
      // From the server: the device's cache may hold only some (the rest would be left behind for good).
      const docs = (await answered(F.getDocsFromServer(F.collection(db, 'projects', pid, sub)), CONTENT_WAIT_MS)).docs;
      for (let i = 0; i < docs.length; i += 400) await write((tx) => docs.slice(i, i + 400).forEach((d) => tx.delete(d.ref)));
    }
    await write((tx) => tx.delete(F.doc(db, 'projects', pid)));
  } catch (e) {
    throw new StopSharingError(accessEnded, e);
  }
}

/** The number of the last choice made in this window per project: an older one is never written after it. */
const linkChoice = new Map<string, number>();

/**
 * A choice of what the link allows, numbered when it is made (#588); the returned function writes it and resolves
 * only once the SERVER has it. A transaction, never the device's write queue: offline it fails (said) instead of
 * waiting unseen and being sent some time later. Never written over something newer: a newer choice of this
 * window replaces it (resolves to false – that one says how it ended), one given up after the time limit isn't tried
 * again, and the link is only switched on (or changed) if the server still has one of `expected` – what the user
 * saw. Somebody else's „Nikdo“ in between stays. „Nikdo“ itself is always written. +1 read.
 */
export function chooseLink(pid: string, link: LinkAccess): (expected?: readonly LinkAccess[]) => Promise<boolean> {
  const n = (linkChoice.get(pid) ?? 0) + 1;
  linkChoice.set(pid, n);
  const replaced = () => linkChoice.get(pid) !== n;
  const chosenBy = sameAccount(); // a choice waiting for the one before it is still this account's
  chosenBy.catch(() => undefined);
  return async (expected) => {
    let over = false;
    try {
      const { db, F } = await firebase();
      const same = await chosenBy;
      const ref = F.doc(db, 'projects', pid);
      // Run again by the SDK when the project changed before the commit: everything is asked anew.
      const done = F.runTransaction(db, async (tx) => {
        same();
        const p = await tx.get(ref);
        same();
        if (over || replaced()) throw new Error('Volbu odkazu nahradila novější.');
        if (!p.exists()) throw new SharedGoneError();
        const now = linkOf(p.data()?.link);
        if (link !== 'off' && expected && now !== link && !expected.includes(now)) throw new Error('Mezitím ho změnil někdo jiný – podívejte se, co je zvolené teď.');
        tx.update(ref, { link, updatedAt: F.serverTimestamp() });
        return true;
      });
      if (!(await raceTimeout(done, SERVER_WAIT_MS))) throw new Error('Server změnu včas nepotvrdil – ověřte v dialogu Sdílení, jak je odkaz nastavený.');
      return true;
    } catch (e) {
      over = true;
      if (!replaced()) throw e;
      return false;
    }
  };
}

/** Anything else than the two known values gives nobody access (the rules). */
const linkOf = (v: unknown): LinkAccess => (v === 'view' || v === 'edit' ? v : 'off');

/** Sets what the link allows, whatever it was (chooseLink). */
export const setLinkAccess = (pid: string, link: LinkAccess): Promise<boolean> => chooseLink(pid, link)();

/** Why a part of the sharing's state can't be read now: `offline` = only the device's memory answers. */
export type SharingUnread = 'offline' | 'denied' | 'gone' | 'error';

/**
 * The link and the people of a shared project as the server has them, now and after every change (#588) – while
 * the sharing dialog is open. Only what the server confirmed is told, never the device's memory. Returns the
 * stop. Reads: one per document when it starts, one per change of it (the project document changes with every
 * delivery of edits too). `link` missing: only the people are followed.
 */
export function watchSharing(
  pid: string,
  h: { link?(now: LinkAccess): void; team(now: Record<string, unknown>): void; unread(part: 'link' | 'team', why: SharingUnread): void },
): () => void {
  let stopped = false;
  const unsubs: (() => void)[] = [];
  const follow = (F: Awaited<ReturnType<typeof firebase>>['F'], ref: import('firebase/firestore').DocumentReference, part: 'link' | 'team', tell: (d: Record<string, unknown> | null) => void) => {
    let answered = false;
    unsubs.push(
      F.onSnapshot(
        ref,
        // Metadata too: the server confirming what the device remembers is a change of the metadata only.
        { includeMetadataChanges: true },
        (snap) => {
          if (stopped) return;
          if (snap.metadata.fromCache) {
            // Before the first answer it is just still loading; after it, the connection is lost.
            if (answered) h.unread(part, 'offline');
            return;
          }
          answered = true;
          tell(snap.exists() ? ((snap.data() ?? {}) as Record<string, unknown>) : null);
        },
        (e) => {
          if (!stopped) h.unread(part, errCode(e) === 'permission-denied' ? 'denied' : 'error');
        },
      ),
    );
  };
  void firebase().then(
    ({ db, F }) => {
      if (stopped) return;
      if (h.link) {
        follow(F, F.doc(db, 'projects', pid), 'link', (d) => {
          if (!d) h.unread('link', 'gone');
          else h.link!(linkOf(d.link));
        });
      }
      follow(F, F.doc(db, 'teams', pid), 'team', (d) => h.team(d ?? {}));
    },
    () => {
      if (stopped) return;
      if (h.link) h.unread('link', 'error');
      h.unread('team', 'error');
    },
  );
  return () => {
    stopped = true;
    for (const u of unsubs) u();
  };
}

/**
 * Changes the people of a shared project (owner or Správce, D-183): `change` gets the list as the server has
 * it now (another Správce may have changed it meanwhile) and returns the new one. In a transaction – needs
 * a connection. Returns the list written. A person newly invited gets their invitation in the same
 * transaction, one removed (or no longer waiting) loses theirs (D-191); `from` = the inviter's verified
 * e-mail (`resend`: an invited person whose invitation is missing gets it again).
 */
export async function updatePeople(pid: string, change: (now: Person[]) => Person[], from = '', resend: readonly string[] = []): Promise<Person[]> {
  const { db, F } = await firebase();
  const proj = F.doc(db, 'projects', pid);
  const ref = F.doc(db, 'teams', pid);
  const inv = (email: string) => F.doc(db, 'invites', inviteId(pid, email));
  let over = false;
  const same = await sameAccount();
  const done = F.runTransaction(db, async (tx) => {
    same();
    const p = await tx.get(proj);
    if (!p.exists()) throw new SharedGoneError();
    const snap = await tx.get(ref);
    const now = snap.exists() ? readPeople(snap.data() ?? {}) : [];
    const next = change(now);
    const waiting = new Set(next.filter((q) => statusOf(q) === 'pending').map((q) => q.email));
    const invite = [...new Set([...newlyInvited(now, next), ...resend.map(normEmail).filter((e) => waiting.has(e))])];
    // Every read before the writes (a transaction's rule): which invitations exist already.
    const missing: string[] = [];
    for (const e of invite) if (!(await tx.get(inv(e))).exists()) missing.push(e);
    if (over) throw new Error('network timeout – given up'); // said as failed already: nothing is written
    const gone = invitesGone(now, next);
    same();
    const unchanged = JSON.stringify(peopleFields(next)) === JSON.stringify(peopleFields(now));
    // Nothing changed (e.g. someone else did the same meanwhile): nothing written.
    if (unchanged && !missing.length) return next;
    if (missing.length && !from) throw new Error('Pozvat může jen účet s ověřeným e-mailem.');
    if (!unchanged) tx.set(ref, { ...peopleFields(next), updatedAt: F.serverTimestamp() });
    const title = inviteTitle((p.data() as Record<string, unknown> | undefined)?.title);
    for (const e of missing) tx.set(inv(e), { pid, to: e, from: normEmail(from), title, createdAt: F.serverTimestamp() });
    for (const e of gone) tx.delete(inv(e));
    return next;
  });
  return answered(done).finally(() => (over = true));
}

// ------------------------------------------------------------------ invitations (D-191)

/** A waiting invitation as the invited account sees it: only the title and the inviter's verified e-mail. */
export interface Invitation {
  pid: string;
  title: string;
  from: string;
  at: number;
}

/** The invitation was revoked, or the sharing ended, before the answer reached the server. */
export class InviteGoneError extends Error {
  constructor() {
    super('Pozvánka už neplatí – vlastník ji mezitím odvolal nebo ukončil sdílení, nebo jste na ni už odpověděli jinde.');
    this.name = 'InviteGoneError';
  }
}

/** The invitations waiting for the account's verified e-mail (none without one; rules refusing it = none). */
export async function listInvites(user: CloudUser, ear?: ListEar<Invitation>): Promise<Invitation[]> {
  const email = verifiedEmail(user);
  if (!email) {
    ear?.told([], null);
    return [];
  }
  const { db, F } = await firebase();
  // At most 50 (the rules ask for it): invitations from strangers never cost more per look.
  const q = F.query(F.collection(db, 'invites'), F.where('to', '==', email), F.limit(INVITES_MAX));
  return askLists(F, [{ q, deniedIsNone: true }], async ([docs]) => invitesOf(email, docs), ear);
}

function invitesOf(email: string, docs: Docs): Invitation[] {
  const out: Invitation[] = [];
  for (const d of docs) {
    const x = (d.data() ?? {}) as Record<string, unknown>;
    const pid = typeof x.pid === 'string' ? x.pid : '';
    // Only a well-formed one (its id the rules checked): never anything else shown as an invitation.
    if (!SHARED_PID.test(pid) || d.id !== inviteId(pid, email) || typeof x.from !== 'string' || !x.from) continue;
    out.push({ pid, title: inviteTitle(x.title), from: normEmail(x.from), at: tsToMs(x.createdAt) });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The most invitations read at once (the rules allow no more). */
const INVITES_MAX = 50;

/** A shared project's id (a Firestore auto id). */
const SHARED_PID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Accepts (`joined`) or declines (`declined`) an invitation: the own e-mail added to the team and the
 * invitation deleted in one write, confirmed by the server (needs a connection). InviteGoneError = it no
 * longer waits (revoked, sharing ended) – the invitation left over is removed then (best effort).
 * `trusted`: false once another account was signed in meanwhile – a refusal may be about that one, nothing is concluded (D-215).
 */
export async function answerInvite(user: CloudUser, pid: string, answer: 'joined' | 'declined', trusted: () => boolean = () => true): Promise<void> {
  const email = verifiedEmail(user);
  if (!email) throw new Error('Pozvánku přijme jen účet s ověřeným e-mailem.');
  const { db, F } = await firebase();
  const inv = F.doc(db, 'invites', inviteId(pid, email));
  const same = await sameAccount(user.uid);
  try {
    await writeNow((tx) => {
      tx.update(F.doc(db, 'teams', pid), { [answer]: F.arrayUnion(email) });
      tx.delete(inv);
    }, SERVER_WAIT_MS, same);
  } catch (e) {
    same();
    if (!trusted()) throw new AccountChangedError();
    const code = errCode(e);
    if (code !== 'permission-denied' && code !== 'not-found') throw e;
    // Not waiting any more: the rules let the invited account remove what is left of it.
    await writeNow((tx) => tx.delete(inv), LEFT_OVER_MS).catch(() => undefined);
    throw new InviteGoneError();
  }
}

/** „Opustit projekt“ (D-191): an accepted person removes themselves from the project's people. */
export async function leaveProject(user: CloudUser, pid: string): Promise<void> {
  const email = verifiedEmail(user);
  if (!email) throw new Error('Projekt opustí jen účet s ověřeným e-mailem.');
  const { db, F } = await firebase();
  const ref = F.doc(db, 'teams', pid);
  const same = await sameAccount(user.uid);
  // First out of the visited projects (an accepted person who opened it was added there): if the rest fails,
  // nothing is left half done that keeps access – it is in „Sdíleno se mnou“ through the team only.
  await writeNow((tx) => tx.update(F.doc(db, 'projects', pid), { visitors: F.arrayRemove(user.uid) }), SERVER_WAIT_MS, same).catch((e: unknown) => {
    same();
    // (`last`: refused when sent again – either way there is nothing more to do there.)
    const code = errCode(e) ?? (e as { last?: unknown } | null)?.last;
    if (code !== 'not-found' && code !== 'permission-denied') throw e;
  });
  await writeNow(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const list = readPeople(snap.data() ?? {});
    if (!list.some((p) => p.email === email && statusOf(p) === 'joined')) return;
    const f = peopleFields(list.filter((p) => p.email !== email));
    // Only the own e-mail goes (the rules check it): people, roles and joined – `declined` untouched.
    tx.update(ref, { people: f.people, roles: f.roles, joined: f.joined, updatedAt: F.serverTimestamp() });
  }, SERVER_WAIT_MS, same);
}

/** The shared project was renamed by somebody else meanwhile: `title` = its name now. */
export class TitleTakenError extends Error {
  constructor(readonly title: string) {
    super('Projekt mezitím přejmenoval někdo jiný.');
    this.name = 'TitleTakenError';
  }
}

/** Only the owner and a Správce rename a shared project (D-183). */
export class NotManagerError extends Error {
  constructor() {
    super('Sdílený projekt může přejmenovat jen vlastník a správce.');
    this.name = 'NotManagerError';
  }
}

/**
 * The shared title (D-183, #660) – by the owner or a Správce as the server has them now, and only over one of `from`,
 * the names `user` knew of: another one given meanwhile stays (TitleTakenError). The team is touched too: those who
 * listen to it (the project document changes while people write) read the new title.
 */
export async function renameCloudProject(pid: string, title: string, from: readonly string[], user: CloudUser): Promise<void> {
  const { db, F } = await firebase();
  const same = await sameAccount(user.uid);
  const proj = F.doc(db, 'projects', pid);
  const team = F.doc(db, 'teams', pid);
  const done = writeNow(
    async (tx) => {
      const p = await tx.get(proj);
      if (!p.exists()) throw new SharedGoneError();
      const x = (p.data() ?? {}) as Record<string, unknown>;
      const t = await tx.get(team);
      if (x.owner !== user.uid && memberRole((t.data() ?? {}) as Record<string, unknown>, user) !== 'admin') throw new NotManagerError();
      const now = titleOf(x.title);
      if (now === title) return;
      if (!from.includes(now)) throw new TitleTakenError(now);
      tx.update(proj, { title, updatedAt: F.serverTimestamp() });
      if (t.exists()) tx.update(team, { updatedAt: F.serverTimestamp() });
    },
    SERVER_WAIT_MS,
    same,
  );
  await done.catch((e) => {
    same(); // refused because of another account now: not an answer (D-215)
    throw e;
  });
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
  /** What was last written of the presence (without its time), and when. */
  private sent = '';
  private sentAt = -Infinity;
  /** A position not written yet waits since (0 = none). */
  private newSince = 0;
  /** A presence write of its own is on its way: the next one, with the newest position, only after it (#649). */
  private presenceBusy = false;
  /** Text commits on their way, and when the last one ended: a position never goes before a text, only with it. */
  private texts = 0;
  private textAt = -Infinity;
  /** The server refused a text with the presence in it, but took it without. */
  private noCarry = false;
  /** The page may be closing: nothing written within a second of taking the presence away. */
  private leftAt = -Infinity;
  /** The others' presence as last read: `at` by their clock, `seen` when it last changed here (their clock may be wrong). */
  private others = new Map<string, { peer: Peer; seen: number }>();
  private shown = '';
  private touchedAt = -Infinity;
  /** Documents already applied or sent by this transport – one set per collection: an id in one never
   *  skips a document of the other (a part named like an update must not hide it from a compaction). */
  private seenUpdates = new Set<string>();
  private seenParts = new Set<string>();
  /** Parts of large updates read so far (D-083). */
  private asm = new PartAssembler();
  /** A document could not be applied: shown as an error; compaction keeps it (a newer version may read it). */
  private unreadable = false;
  /**
   * The last commit that was not confirmed in time: the SDK keeps sending it (persistent cache), so the
   * next one waits for it first rather than queueing another copy of megabytes (#61) – as long as its
   * own size allows (a small write after a large one waits for the large one's time, not its own).
   */
  private inflight: { done: Promise<boolean>; ms: number; quotaAt: number } | null = null;

  constructor(
    private pid: string,
    private user: CloudUser,
    private canWrite: boolean,
    /** The owner the project was opened with: another owner = the id was created anew by someone else. */
    private owner?: string,
  ) {}

  async start(h: TransportHandlers, currentState: () => Uint8Array) {
    this.dead = false;
    try {
      await this.connect(h, currentState);
    } catch (e) {
      // A failed attempt leaves nothing running (the session retries later).
      this.h = null;
      this.teamLive = false;
      this.projLive = false;
      clearTimeout(this.settleTimer);
      this.settleTimer = 0;
      for (const u of this.unsubs) u();
      this.unsubs = [];
      throw e;
    }
  }

  private async connect(h: TransportHandlers, currentState: () => Uint8Array) {
    const { db, F } = await firebase();
    // What an earlier run left unsent goes first (#649).
    if (writes.of(this.user.uid)) writes.before(F.waitForPendingWrites(db));
    this.noCarry = false;
    // From the server: the project may have been deleted (sharing ended) while we were away.
    const asked = Date.now();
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
    // None (removed, left, or only a link never confirmed – D-191): no access, said as such (not „offline“).
    const team = await readTeam(this.pid);
    const roleNow = roleOf({ owner: pd.owner, link: pd.link, visitors: pd.visitors, ...team }, this.user);
    if (!roleNow) throw await peopleReason(this.user, this.pid);
    h.role?.(roleNow);
    this.h = h;
    this.role = roleNow;
    // Made a Správce or no longer one while not connected (#566 b), or since the share info this device
    // remembers (opened offline, #588): always told – also that the account is not among the people any more.
    const member = memberRole(team, this.user);
    if (roleNow !== 'owner') h.member?.(member);
    this.member = member;
    // (Renamed between the two reads – both are written at once: read again below.)
    const late = tsToMs((team as Record<string, unknown>).updatedAt) > tsToMs(pd.updatedAt);
    if (!late) h.title?.(titleOf(pd.title), asked);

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

    // 2. incremental updates and the parts of large ones (the first snapshots deliver all existing ones)
    /** One document that can't be applied never stops the others nor the connection (#61). */
    /** Update documents that could not be applied: a compaction never deletes them (G4). */
    const unreadableIds = this.unreadableIds;
    const apply = (u: unknown, client: unknown, docId?: string): boolean => {
      try {
        h.update((u as import('firebase/firestore').Bytes).toUint8Array(), typeof client === 'string' ? client : undefined);
        return true;
      } catch {
        this.unreadable = true;
        if (docId) unreadableIds.add(docId);
        return false;
      }
    };
    // Offline wins: a damaged document never hides that this device is offline (it shows again online).
    const say = (fromCache: boolean) =>
      !fromCache && (this.unreadable || this.asm.hasBad())
        ? h.status('error', 'Některou změnu sdíleného projektu nejde přečíst – ostatní se používají dál.')
        : h.status(fromCache ? 'offline' : 'online');
    // The server answered just now and the first documents come from the device's cache, its answer right behind them:
    // an outage only when that doesn't come (#682).
    let sayCached = 0;
    const heard = () => {
      clearTimeout(sayCached);
      sayCached = 0;
    };
    this.unsubs.push(heard);
    const report = (fromCache: boolean) => {
      if (fromCache && !serverUpdates) return void (sayCached ||= window.setTimeout(() => say(true), CACHE_FIRST_MS));
      heard();
      say(fromCache);
    };
    let updateIds: string[] = [];
    let firstUpdates = true;
    let firstParts = true;
    // Compaction decides on what the SERVER has – never on the device's cache, which may hold only some
    // parts of a group finished meanwhile (it would be taken for abandoned and deleted; G4b C3).
    let serverUpdates = false;
    let serverParts = false;
    let compactTried = false;
    await new Promise<void>((resolve, reject) => {
      const bothRead = () => {
        if (firstUpdates || firstParts) return;
        resolve();
      };
      const maybeCompact = () => {
        if (compactTried || !serverUpdates || !serverParts) return;
        compactTried = true;
        // Never under a role the server no longer gives (the session is reopened with the new one), never
        // with a damaged base. Only what is in the current state goes: update documents applied now and
        // complete groups. A document it could not read stays (a newer version may read it) – and never
        // stops compaction for good (D-083, G4); an incomplete group's parts stay too.
        // Abandoned incomplete groups go with it (they are in no state: nothing of them was applied).
        // Age by the server's clock too (the project's last write): a device whose clock runs ahead never
        // takes a group still being written for abandoned (security G4b).
        const serverNow = Math.min(Date.now(), tsToMs(pd.updatedAt));
        const groups = [...this.asm.completedGroups(), ...this.asm.staleGroups(serverNow)];
        const ids = updateIds.filter((id) => !unreadableIds.has(id));
        const count = ids.length + groups.reduce((n, g) => n + g.length, 0);
        if (this.canWrite && roleNow !== 'viewer' && complete && count > COMPACT_AFTER) {
          void this.compact(currentState(), ids, groups, version);
        }
      };
      const onErr = (first: () => boolean) => (err: Error) => {
        heard(); // refused is an answer too
        h.status('error', errCode(err) === 'permission-denied' ? ACCESS_LOST : (firestoreErrText(err) ?? err.message));
        if (first()) return reject(err);
        this.dead = true; // the listener has ended (#566 b: started again when the access is unchanged)
        // Refused while connected: the access may have changed (#559) – checked a moment later (#566 3).
        if (errCode(err) === 'permission-denied') this.settle();
      };
      this.unsubs.push(
        F.onSnapshot(
          F.collection(db, 'projects', this.pid, 'updates'),
          // Metadata changes too: the switch from the cache to the server's answer may carry no document.
          { includeMetadataChanges: true },
          (snap) => {
            for (const ch of snap.docChanges()) {
              if (ch.type !== 'added' || this.seenUpdates.has(ch.doc.id)) continue;
              this.seenUpdates.add(ch.doc.id);
              // Only the documents this transport sent are skipped (`seenUpdates`, sendBatch) – never by the
              // page-wide clientId: an earlier session of this page may have sent what this one's
              // document lacks, and compaction would delete it without it in the snapshot (#62).
              apply(ch.doc.data().u, ch.doc.data().client, ch.doc.id);
            }
            report(snap.metadata.fromCache);
            if (!snap.metadata.fromCache && !serverUpdates) {
              serverUpdates = true;
              updateIds = snap.docs.map((d) => d.id);
            }
            if (firstUpdates) {
              firstUpdates = false;
              bothRead();
            }
            maybeCompact();
          },
          onErr(() => firstUpdates),
        ),
      );
      this.unsubs.push(
        F.onSnapshot(
          F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('y', '==', 'part')),
          { includeMetadataChanges: true },
          (snap) => {
            for (const ch of snap.docChanges()) {
              if (ch.type !== 'added' || this.seenParts.has(ch.doc.id)) continue;
              this.seenParts.add(ch.doc.id);
              let whole: Uint8Array | null = null;
              try {
                whole = this.asm.add(ch.doc.id, ch.doc.data());
              } catch {
                this.asm.reject(ch.doc.id); // never stops the other documents nor the connection
              }
              if (whole && !apply({ toUint8Array: () => whole }, ch.doc.data().client)) this.asm.reject(ch.doc.id);
            }
            if (this.unreadable || this.asm.hasBad()) report(snap.metadata.fromCache);
            if (!snap.metadata.fromCache) serverParts = true;
            if (firstParts) {
              firstParts = false;
              bothRead();
            }
            maybeCompact();
          },
          onErr(() => firstParts),
        ),
      );
    });

    // 3. presence
    this.unsubs.push(
      F.onSnapshot(F.collection(db, 'projects', this.pid, 'presence'), (snap) => {
        const next = new Map<string, { peer: Peer; seen: number }>();
        for (const d of snap.docs) {
          if (d.id === clientId) continue;
          const peer = readPresence(d.id, d.data());
          if (!peer) continue;
          const was = this.others.get(d.id);
          next.set(d.id, { peer, seen: !was ? -Infinity : was.peer.at !== peer.at ? ticks() : was.seen });
        }
        this.others = next;
        this.tellPeers(h);
        this.planPresence(); // the first one here: the position goes now
      }, () => void (this.dead = true)),
    );
    // Renamed (#660): the team is written with the title, so whoever listens to it reads the project once. `updatedAt`
    // as read above – a rename since then is seen too.
    let teamAt = tsToMs((team as Record<string, unknown>).updatedAt);
    let titleRead = 0;
    const readTitle = () => {
      const n = ++titleRead; // only the last one asked counts
      const at = Date.now();
      const now = () => this.h === h && n === titleRead;
      F.getDocFromServer(F.doc(db, 'projects', this.pid)).then(
        (d) => now() && d.exists() && h.title?.(titleOf(d.data()?.title), at),
        () => window.setTimeout(() => now() && readTitle(), RECHECK_RETRY_MS),
      );
    };
    const renamed = (t: Record<string, unknown>) => {
      const at = tsToMs(t.updatedAt);
      if (at === teamAt) return;
      teamAt = at;
      readTitle();
    };
    if (late) readTitle();
    // The owner: only for that (one read when it starts, one per change of the people or the title).
    if (roleNow === 'owner') {
      this.unsubs.push(F.onSnapshot(F.doc(db, 'teams', this.pid), (snap) => !snap.metadata.fromCache && snap.exists() && renamed((snap.data() ?? {}) as Record<string, unknown>), () => undefined));
    }
    // 4. the account's place among the people (#559): a changed role, a removal or the end of sharing is seen
    // at once, not only at the next opening. Only an accepted person (the team is theirs to read); one read
    // when it starts, then one per change of the people. A change that differs from the role the session has
    // is checked on the server first (the link may give a role too).
    if (roleNow !== 'owner' && this.member) {
      this.teamLive = true;
      this.unsubs.push(
        F.onSnapshot(
          F.doc(db, 'teams', this.pid),
          (snap) => {
            if (snap.metadata.fromCache) return;
            // The team deleted: the sharing is ending (the project goes right after) – checked a moment later.
            if (!snap.exists()) return this.settle();
            const t = (snap.data() ?? {}) as Record<string, unknown>;
            renamed(t);
            // Made a Správce or no longer one (the same role to the rules): only the menu changes, no read.
            const m = memberRole(t, this.user);
            const changed = !!m && m !== this.member;
            if (changed) {
              this.member = m;
              h.member?.(m);
            }
            // The link as it was when connecting (`pd`) may be changed since: a new place among the people that
            // alone gives another role is always checked (#588).
            if ((changed && roleOf({ owner: pd.owner, ...t }, this.user) !== this.role) || roleOf({ owner: pd.owner, link: pd.link, visitors: pd.visitors, ...t }, this.user) !== this.role) this.checkNow();
          },
          // Denied (removed, the team deleted when sharing ended): the listener has ended – checked why, a moment later.
          () => {
            this.teamLive = false;
            this.dead = true;
            this.settle();
          },
        ),
      );
    }
    // 5. a guest through the link only (#566 3): no team tells it the link was switched off, changed or the
    // sharing ended – the project document does (one read when it starts, then one per change of it).
    if (roleNow !== 'owner' && !this.member) {
      this.projLive = true;
      this.unsubs.push(
        F.onSnapshot(
          F.doc(db, 'projects', this.pid),
          (snap) => {
            if (snap.metadata.fromCache) return;
            if (!snap.exists()) return this.checkNow();
            const d = (snap.data() ?? {}) as Record<string, unknown>;
            if (d.owner === pd.owner) h.title?.(titleOf(d.title), Date.now());
            if (roleOf({ owner: d.owner, link: d.link, visitors: d.visitors }, this.user) === this.role) return;
            if (d.link === 'off') this.settle();
            else this.checkNow();
          },
          // Denied (the link switched off – or the sharing is ending): the listener has ended – checked a moment later.
          () => {
            this.projLive = false;
            this.dead = true;
            this.settle();
          },
        ),
      );
    }
    // Somebody whose app ended without a word is gone after the TTL, even when nothing else changes here.
    this.heartbeat = window.setInterval(() => {
      if (this.herePeers().map((p) => p.id).join() !== this.shown) this.tellPeers(h);
      // Now, not by another timer: a hidden window gets one a minute.
      if (this.presenceIn() <= 0 && this.graceLeft() <= 0 && !this.texts) void this.writePresence();
      else this.planPresence();
    }, PRESENCE_BEAT_MS);
    window.addEventListener('beforeunload', this.onUnload);
  }

  /** The handlers of the connection running now (null = not connected). */
  private h: TransportHandlers | null = null;
  /** The account's role this connection was made with (then the last one reported). */
  private role: Role | null = null;
  /** The account's place among the people as last seen (a Správce, #560). */
  private member: PersonRole | null = null;
  /** The listener of the team is running (an accepted person's connection, until it is refused). */
  private teamLive = false;
  /** The listener of the project document is running (a guest through the link only, #566 3). */
  private projLive = false;
  private settleTimer = 0;
  private settleWrite = false;
  /** A listener of this connection ended (refused, failed): started again when a check finds the access unchanged. */
  private dead = false;
  private reconnects: number[] = [];
  /** Update documents that could not be applied – kept over reconnections: a compaction never deletes them (G4). */
  private unreadableIds = new Set<string>();
  private checking = false;
  /** A reason to check came while one was running: checked once more after it. */
  private again = false;
  /** When a check last found nothing changed: a refused write checks again only after RECHECK_QUIET_MS. */
  private quietAt = 0;
  private retryTimer = 0;

  /**
   * The server may have changed the account's access while connected (#559): the people changed, a read or a
   * write was refused (`write` – at most once per RECHECK_QUIET_MS when nothing changed: a write refused for
   * another reason never costs reads at the queue's pace). Asked on the server (the project, its team – 2
   * reads; a refused read as at connecting); a change is reported once through `access`. When it can't be
   * asked now (offline) and nothing else would tell any more (no listener of the team), asked again later.
   */
  /**
   * A refusal (#566 3): a colleague's access is checked LINK_OFF_SETTLE_MS later, once for all the refusals
   * meanwhile (a full check if any of them was not a write); the owner's at once.
   */
  private settle(write = false) {
    const h = this.h;
    if (!h) return;
    if (this.role === 'owner') return void this.recheck(write);
    this.settleWrite = this.settleTimer ? this.settleWrite && write : write;
    if (this.settleTimer) return;
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0;
      if (this.h === h) void this.recheck(this.settleWrite);
    }, LINK_OFF_SETTLE_MS);
  }

  /** A change that gives another role: checked at once (a check waiting for a refusal is made now). */
  private checkNow() {
    clearTimeout(this.settleTimer);
    this.settleTimer = 0;
    void this.recheck();
  }

  /** At most RECONNECTS_MAX times per RECONNECTS_MS (a listener refused for good never costs reads in a loop). */
  private askReconnect(h: TransportHandlers) {
    const now = Date.now();
    this.reconnects = this.reconnects.filter((t) => now - t < RECONNECTS_MS);
    if (this.reconnects.length >= RECONNECTS_MAX || !h.reconnect) return;
    this.reconnects.push(now);
    this.dead = false;
    h.reconnect();
  }

  private async recheck(write = false) {
    const h = this.h;
    if (!h || (write && Date.now() - this.quietAt < RECHECK_QUIET_MS)) return;
    if (this.checking) {
      this.again = true;
      return;
    }
    this.checking = true;
    let e: Error | null | undefined;
    try {
      do {
        this.again = false;
        e = await this.accessNow();
      } while (this.again && e === null && this.h === h);
    } finally {
      this.checking = false;
    }
    if (this.h !== h) return;
    if (e === null) {
      this.quietAt = Date.now();
      // The access unchanged, but a listener ended meanwhile (the link switched off and on again, #566 b): the
      // session connects again (its own stop and start) – without the listeners nothing more would be heard.
      if (this.dead) this.askReconnect(h);
    } else if (e === undefined) {
      if ((this.dead || (!this.teamLive && !this.projLive)) && !this.retryTimer)
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = 0;
          if (this.h === h) void this.recheck();
        }, RECHECK_RETRY_MS);
    } else {
      // Reported once: the same role is not reported again on the next change of the people.
      if (e instanceof RoleChangedError) this.role = e.role;
      h.access?.(e);
    }
  }

  /** The account's access now: an error = changed, null = unchanged, undefined = can't be asked now (offline). */
  private async accessNow(): Promise<Error | null | undefined> {
    const { db, F } = await firebase();
    let proj;
    try {
      proj = await F.getDocFromServer(F.doc(db, 'projects', this.pid));
    } catch (e) {
      if (errCode(e) !== 'permission-denied') return undefined;
      const why = await deniedReason(this.user, this.pid);
      return why instanceof NoAccessError || why instanceof SharedGoneError ? why : undefined;
    }
    if (!proj.exists()) return new SharedGoneError();
    const pd = proj.data() ?? {};
    if (this.owner && pd.owner !== this.owner) return new SharedGoneError();
    let team;
    try {
      team = await readTeam(this.pid, true);
    } catch {
      return undefined;
    }
    const role = roleOf({ owner: pd.owner, link: pd.link, visitors: pd.visitors, ...team }, this.user);
    if (!role) return peopleReason(this.user, this.pid);
    return role !== this.role ? new RoleChangedError(role) : null;
  }

  /** Outgoing updates go through the local sync queue (see session.ts), not directly. */
  readonly queued = true;

  send() {
    /* delivered by sendBatch from the sync queue */
  }

  /**
   * Writes queued updates within Firestore's size limits (D-083): an update over 900 kB as parts in
   * `state`, documents packed into commits of ≤ 4 MiB (updatelog.ts). Document ids are unique per attempt
   * (device + window + queue sequence + random, session.ts): the rules only allow `create`, so a retry
   * after an unconfirmed write may leave a duplicate document – harmless for Yjs, removed by compaction
   * (#49). `onCommitted` gets the ids of the items complete with each confirmed commit (the queue removes
   * them at once). Resolves only when the server confirmed every commit (times out when offline).
   */
  async sendBatch(items: { id: string; update: Uint8Array }[], onCommitted?: (ids: string[]) => Promise<void> | void) {
    // A viewer never "delivers": resolving would let the queue remove items the server never got (#59).
    if (!this.canWrite) throw new Error('Projekt máte jen pro čtení – změny nelze odeslat.');
    if (!items.length) return;
    const { db, F } = await firebase();
    /** The commit each item's first document went with: an item spread over several commits. */
    const startedIn = new Map<string, number>();
    const plan = planCommits(items);
    for (let k = 0; k < plan.length; k++) {
      const c = plan[k];
      for (const d of c.docs) if (d.kind === 'part' && !startedIn.has(d.group)) startedIn.set(d.group, k);
      // An earlier commit not confirmed yet is still being sent by the SDK: wait for it rather than
      // adding another copy (its outcome does not matter here – a retry has its own ids).
      if (this.inflight) {
        const f = this.inflight;
        const end = await this.confirmation(f.done, f.ms, f.quotaAt === writes.settled ? 'sure' : 'unsure');
        if (end === 'account') throw new AccountChangedError();
        if (end !== 'ok') {
          // Still the write the server would not take: still the quota, never "offline" (G4b C8).
          if (end === 'quota') {
            f.quotaAt = writes.settled;
            throw Object.assign(new Error('the server still does not confirm writes'), { code: 'resource-exhausted' });
          }
          throw new Error('network timeout – an earlier write is still being sent');
        }
        this.inflight = null;
        // It arrived after all: its items were acknowledged then, and these may repeat them.
        if (await f.done) throw new EarlierWriteArrived();
      }
      for (const d of c.docs) (d.kind === 'update' ? this.seenUpdates : this.seenParts).add(d.id);
      const touch = ticks() - this.touchedAt >= TOUCH_MS;
      const send = (me: ReturnType<FirestoreTransport['takePresence']> | null) => {
        const batch = F.writeBatch(db);
        for (const d of c.docs) {
          if (d.kind === 'update') {
            batch.set(F.doc(db, 'projects', this.pid, 'updates', d.id), {
              u: F.Bytes.fromUint8Array(d.u),
              by: this.user.uid,
              client: clientId,
              at: F.serverTimestamp(),
            });
          } else {
            batch.set(F.doc(db, 'projects', this.pid, 'state', d.id), {
              y: 'part',
              group: d.group,
              part: d.part,
              parts: d.parts,
              len: d.len,
              data: F.Bytes.fromUint8Array(d.data),
              by: this.user.uid,
              client: clientId,
              at: F.serverTimestamp(),
            });
          }
        }
        if (touch) batch.update(F.doc(db, 'projects', this.pid), { updatedAt: F.serverTimestamp() });
        if (me) batch.set(F.doc(db, 'projects', this.pid, 'presence', clientId), me);
        return writes.follow(batch.commit(), c.bytes);
      };
      // Something of this app still on its way goes before this commit: its waiting says nothing about the limit yet.
      const behind = writes.pending > 0;
      const me = !this.noCarry && this.presenceIn() <= 0 ? this.takePresence() : null;
      const commit = !me
        ? send(null)
        : send(me).catch((e: unknown) => {
            // The text never depends on the presence: refused together, it goes alone.
            if (errCode(e) !== 'permission-denied') throw e;
            return send(null).then((r) => {
              this.noCarry = true;
              this.sent = '';
              return r;
            });
          });
      this.texts++;
      clearTimeout(this.presenceTimer);
      const ended = (ok: boolean) => {
        this.texts--;
        if (!ok) this.sent = ''; // (a position that went with it is written again)
        this.textAt = ticks();
        if (ok && touch) this.touchedAt = this.textAt;
        this.planPresence();
      };
      commit.then(
        () => ended(true),
        () => ended(false),
      );
      const end = await this.confirmation(commit, commitTimeoutMs(c.bytes), behind || c.bytes > STALL_PROBE_BYTES ? 'unsure' : 'sure').catch((e: unknown) => {
        // Refused: the account's access may have changed since it connected (#559) – checked, reported once.
        if (errCode(e) === 'permission-denied') this.settle(true);
        throw e;
      });
      if (end !== 'ok') {
        // Confirmed later (a slow link): its items are acknowledged then, never sent again (G4 C1).
        // Only items wholly in this commit: one spread over several may have lost its earlier parts
        // meanwhile (a compaction took the group for abandoned) – it is sent again (G4b C4).
        const late = c.completes.filter((id) => (startedIn.get(id) ?? k) === k);
        const done = commit.then(
          async () => {
            if (late.length) await Promise.resolve(onCommitted?.(late)).catch(() => undefined);
            return true;
          },
          () => false,
        );
        this.inflight = { done, ms: commitTimeoutMs(c.bytes), quotaAt: end === 'quota' ? writes.settled : -1 };
        if (end === 'account') throw new AccountChangedError();
        if (end === 'quota') throw Object.assign(new Error('the server answers but does not confirm writes'), { code: 'resource-exhausted' });
        throw new Error('network timeout – server did not confirm the write');
      }
      if (c.completes.length) await onCommitted?.(c.completes);
    }
  }

  /**
   * Waits until the server confirms `write` (a refused one rejects). As long as it confirms any write of this app the
   * line moves: it is waited for further, however slow. Nothing confirmed for the whole `ms`:
   *  - 'quota' = it is refusing writes (the daily limit, repeated by the SDK in silence – D-083, G4), as it answers a
   *    read meanwhile. Not while a large write (a snapshot, an image) may still be going, and `unsure` (a large one
   *    itself, other writes before it, the connection may have just come back) only after one more such wait (#649);
   *  - 'timeout' = no connection;
   *  - 'account' = another account is signed in: the SDK never tells how this one's write ended.
   */
  private async confirmation(write: Promise<unknown>, ms: number, now: 'sure' | 'unsure'): Promise<'ok' | 'quota' | 'timeout' | 'account'> {
    const { auth } = await firebase();
    let slept = false;
    for (;;) {
      const was = writes.settled;
      const from = ticks();
      if (await raceTimeout(write.then(() => true), ms)) return 'ok';
      if (auth.currentUser?.uid !== this.user.uid) return 'account';
      // The device slept: the connection is only coming back. (Once – never because a hidden window's timers are late.)
      if (!slept && ticks() - from > ms + 5_000) {
        slept = true;
        writes.resumed();
      }
      if (writes.resumedAt >= from) now = 'unsure'; // the connection came back during this wait
      if (writes.settled === was) {
        if (!(await this.serverAnswers())) {
          writes.resumed(); // nothing goes now: a large write needs its time again
          return 'timeout';
        }
        const moving = writes.large || (now !== 'unsure' && (await writes.movingElsewhere(ms)));
        // (Settled while asking – also this write, refused: found out at once in the next turn.)
        if (writes.settled === was && !moving) {
          if (now !== 'unsure') return 'quota';
          now = 'sure';
          continue;
        }
      }
      now = 'unsure';
    }
  }

  /** The server answers a read of the project now (or refuses it for an exhausted quota). */
  private async serverAnswers(): Promise<boolean> {
    try {
      const { db, F } = await firebase();
      return (await raceTimeout(F.getDocFromServer(F.doc(db, 'projects', this.pid)).then(() => true), 20_000)) === true;
    } catch (e) {
      return ['resource-exhausted', 'permission-denied'].includes(String(errCode(e))); // (refused is an answer too)
    }
  }

  presence(p: PresenceInfo) {
    this.me = p;
    if (!this.newSince && JSON.stringify(p) !== this.sent) this.newSince = ticks();
    this.planPresence();
  }

  /** The others here, by the time they wrote. */
  private herePeers(): Peer[] {
    const now = Date.now();
    return [...this.others.values()].map((o) => o.peer).filter((p) => now - p.at <= PRESENCE_TTL);
  }

  private tellPeers(h: TransportHandlers) {
    const peers = this.herePeers();
    this.shown = peers.map((p) => p.id).join();
    h.peers(peers);
  }

  /** Somebody else is here – also one whose clock is wrong, once their presence changes. */
  private near(): boolean {
    return this.herePeers().length > 0 || [...this.others.values()].some((o) => ticks() - o.seen <= PRESENCE_TTL);
  }

  /** In how many ms the presence is to be written (≤ 0 = now): alone only the announcement, never the positions. */
  private presenceIn(): number {
    if (!this.me || this.presenceBusy) return Infinity;
    const near = this.near();
    let at = this.sentAt + (near ? PRESENCE_BEAT_MS : PRESENCE_ALONE_MS);
    if (near && JSON.stringify(this.me) !== this.sent) at = Math.min(at, this.sentAt + PRESENCE_GAP_MS);
    return Math.max(at, this.leftAt + PRESENCE_GAP_MS) - ticks();
  }

  /** The presence as it is written now. */
  private takePresence() {
    const me = this.me!;
    this.sent = JSON.stringify(me);
    this.sentAt = ticks();
    this.newSince = 0;
    return { ...me, at: Date.now() };
  }

  /**
   * One write on its way at most, and never before a text: while a text is on its way nothing is written (the next
   * text takes the presence with it, or it is planned again when the text ends).
   */
  private planPresence() {
    clearTimeout(this.presenceTimer);
    const due = this.presenceIn();
    if (this.texts || due === Infinity) return;
    this.presenceTimer = window.setTimeout(() => void this.writePresence(), Math.max(0, due, this.graceLeft()));
  }

  /** How long a position still waits for its text. */
  private graceLeft(): number {
    return PRESENCE_GRACE_MS + Math.max(this.newSince || -Infinity, this.noCarry ? -Infinity : this.textAt) - ticks();
  }

  private async writePresence() {
    if (this.presenceIn() > 0) return this.planPresence(); // (the colleague left meanwhile, a timer a bit early)
    this.presenceBusy = true;
    try {
      const { db, F } = await firebase();
      // Stopped, or a text went meanwhile: nothing may come after the presence was taken away, nor before the text.
      if (this.me && !this.texts) await writes.follow(F.setDoc(F.doc(db, 'projects', this.pid, 'presence', clientId), this.takePresence()));
    } catch {
      this.sentAt = ticks(); // tried again with the next position or announcement
    } finally {
      this.presenceBusy = false;
      this.planPresence();
    }
  }

  /**
   * Writes the full state as a new snapshot and deletes the update documents and complete part groups
   * it contains. The new snapshot replaces `base` (the one this session read) only if no other writer
   * replaced it meanwhile (transaction, +1 read); otherwise – or when writing it failed – its own chunks
   * are deleted and nothing else is touched.
   */
  private async compact(state: Uint8Array, ids: string[], groups: string[][], base: string) {
    try {
      const { db, F } = await firebase();
      const version = 'v' + Date.now().toString(36);
      const dropMine = async () => {
        const mine = (await F.getDocs(F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('v', '==', version)))).docs;
        for (const part of deleteBatches(mine.map((d) => d.ref), [])) {
          const batch = F.writeBatch(db);
          for (const r of part) batch.delete(r);
          await writes.follow(batch.commit());
        }
      };
      try {
        await writeSnapshot(this.pid, version, state);
      } catch (e) {
        await dropMine().catch(() => undefined); // a half-written snapshot never stays behind
        throw e;
      }
      const ref = F.doc(db, 'projects', this.pid);
      const won = await F.runTransaction(db, async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists() || String(cur.data()?.stateVersion ?? '') !== base) return false;
        tx.update(ref, { stateVersion: version, updatedAt: F.serverTimestamp() });
        return true;
      });
      if (!won) {
        await dropMine();
        return;
      }
      // All parts of a group in the same batch: a reader never finds half a group deleted.
      const upd = ids.map((id) => F.doc(db, 'projects', this.pid, 'updates', id));
      const parts = groups.map((g) => g.map((id) => F.doc(db, 'projects', this.pid, 'state', id)));
      for (const del of deleteBatches(upd, parts)) {
        const batch = F.writeBatch(db);
        for (const r of del) batch.delete(r);
        await writes.follow(batch.commit());
      }
      // Only the chunks of the snapshot this one replaced: any other may be another writer's, still being
      // written or already current (its transaction decides) – never decided by the clocks (G4 C3).
      const old = (await F.getDocs(F.query(F.collection(db, 'projects', this.pid, 'state'), F.where('v', '==', base)))).docs;
      if (old.length) {
        const batch = F.writeBatch(db);
        for (const d of old.slice(0, 400)) batch.delete(d.ref);
        await writes.follow(batch.commit());
      }
    } catch {
      /* another writer may be compacting at the same time – harmless */
    }
  }

  private onUnload = () => {
    // The page may stay (the closing cancelled): announced again a second later.
    this.sentAt = -Infinity;
    this.leftAt = ticks();
    this.planPresence();
    void this.removePresence();
  };

  private async removePresence() {
    const { db, F } = await firebase();
    // After every write sent before it, so the presence never comes back.
    await writes.follow(F.deleteDoc(F.doc(db, 'projects', this.pid, 'presence', clientId))).catch(() => undefined);
  }

  async stop() {
    this.h = null;
    this.teamLive = false;
    this.projLive = false;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    clearTimeout(this.settleTimer);
    this.settleTimer = 0;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    clearInterval(this.heartbeat);
    clearTimeout(this.presenceTimer);
    this.me = null; // nothing is written any more, until the next connection
    this.sent = '';
    this.sentAt = -Infinity;
    this.newSince = 0;
    this.others.clear();
    window.removeEventListener('beforeunload', this.onUnload);
    // Not waited for longer (#597): without the server's answer the project could never be left.
    await raceTimeout(this.removePresence(), LEFT_OVER_MS);
  }
}
