/** Transport = how Yjs updates and presence travel between collaborators. */

import { isWorkspaceId } from '../workspaces';
import { cleanShortText } from '../shorttext';

export interface Cursor {
  blockId: string;
  start: number;
  end: number;
}

export interface PresenceInfo {
  uid: string;
  name: string;
  photo: string | null;
  color: string;
  cursor: Cursor | null;
  /** 'editor' | 'board' | 'beats' – what the collaborator is looking at */
  view: string;
}

export interface Peer extends PresenceInfo {
  /** Connection id (one person can be connected twice) */
  id: string;
  at: number;
}

export interface TransportHandlers {
  /** `from` = the connection that sent it (`Peer.id`), when it is known. */
  update(u: Uint8Array, from?: string): void;
  /** The account's role as the server has it now (reported while connecting; optional). */
  role?(r: 'owner' | 'editor' | 'viewer'): void;
  /**
   * After connecting, the server changed the account's access (#559): RoleChangedError = another role now,
   * NoAccessError = none now (removed from the people, link switched off), SharedGoneError = sharing ended.
   */
  access?(e: Error): void;
  /** The account's place among the people: when connected, and when it changes (made a Správce or no longer one, #560); null = none. */
  member?(m: 'admin' | 'editor' | 'viewer' | null): void;
  /** The project's title as the server had it at `asked` (ms): when connected, and when it is renamed (#660). */
  title?(t: string, asked: number): void;
  /** The connection's listeners ended while the access stayed (#566 b): the session connects again. */
  reconnect?(): void;
  peers(p: Peer[]): void;
  status(s: 'online' | 'offline' | 'error', message?: string): void;
}

export interface Transport {
  /** Connects and delivers the existing document state through handlers.update before resolving. */
  start(h: TransportHandlers, currentState: () => Uint8Array): Promise<void>;
  send(update: Uint8Array): void;
  presence(p: PresenceInfo): void;
  stop(): Promise<void>;
  /**
   * Outbox transports: local updates go to the sync queue, which delivers them with sendBatch. A transport
   * that writes in several steps reports the ids complete with each confirmed step (`onCommitted`).
   */
  readonly queued?: boolean;
  sendBatch?(items: { id: string; update: Uint8Array }[], onCommitted?: (ids: string[]) => Promise<void> | void): Promise<void>;
}

/**
 * The shared copy no longer exists on the server (sharing ended). Only this error lets a session
 * forget the local copy and queue of a project (#60) – never a denied read, which may mean that the
 * owner just switched the link off for a while, nor a lost connection.
 */
/**
 * A write that timed out reached the server later and its items were acknowledged then: the delivery
 * holding them again stops before sending a copy – the queue reads what is left (G4 C1).
 */
export class EarlierWriteArrived extends Error {
  constructor() {
    super('Dřívější zápis mezitím dorazil na server – zbytek se odešle znovu.');
    this.name = 'EarlierWriteArrived';
  }
}

export class SharedGoneError extends Error {
  constructor(msg = 'Sdílený projekt neexistuje nebo byl smazán (sdílení skončilo).') {
    super(msg);
    this.name = 'SharedGoneError';
  }
}

/** The owner changed this account's role since the session was opened (cached role): reopen with it. */
export class RoleChangedError extends Error {
  constructor(readonly role: 'owner' | 'editor' | 'viewer') {
    super('Vlastník změnil vaše oprávnění k projektu.');
    this.name = 'RoleChangedError';
  }
}

const COPY_STAYS = ' Vaše místní kopie zůstává v zařízení.';
/** No access through the link any more (the owner or a Správce switched it off). */
export const NO_ACCESS_LINK = 'K projektu teď nemáte přístup – vlastník sdílení odkazem vypnul.' + COPY_STAYS;
/** No access among the people any more (#560): removed (or left), or sharing ended – never said to be the link. */
export const NO_ACCESS_PEOPLE = 'K projektu teď nemáte přístup – vlastník (nebo správce) vás odebral z lidí projektu, nebo sdílení ukončil.' + COPY_STAYS;
/** Never opened in this device (#616): nobody knows whether it ever could be. */
export const NO_ACCESS_NEVER = 'K tomuto projektu nemáte přístup – odkaz je vypnutý nebo neplatný a mezi lidmi projektu nejste. Požádejte vlastníka o pozvánku, nebo ať sdílení odkazem zapne.';
/** Why it couldn't be opened, as it is in this device: `known` = opened here before, `copy` = its local copy is here. */
export const noAccessHere = (msg: string, known: boolean, copy: boolean): string => (copy ? msg : msg === NO_ACCESS_PEOPLE && !known ? NO_ACCESS_NEVER : msg.replace(COPY_STAYS, ''));
/** Removed and invited again (#560): the project opens once the new invitation is accepted. */
export const NO_ACCESS_INVITED = 'K projektu teď nemáte přístup – čeká na vás nová pozvánka. Přijměte ji v Projektech v části „Pozvánky“, pak projekt otevřete znovu.';

/** The project exists, but this account may not open it now (link switched off, removed). Nothing is forgotten. */
export class NoAccessError extends Error {
  constructor(msg = NO_ACCESS_LINK) {
    super(msg);
    this.name = 'NoAccessError';
  }
}

export const PEER_COLORS = ['#e5484d', '#3e8ef7', '#30a46c', '#d6409f', '#f5a524', '#8e4ec6', '#12a594', '#e5734d'];

export function colorFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PEER_COLORS[h % PEER_COLORS.length];
}

const PHOTO = /^https:\/\/lh[3-6]\.googleusercontent\.com\/[^\s"'()\\<>]*$/i;
const nonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * A collaborator's presence document as this page may use it – written by anyone in the project, so
 * nothing is taken as it is: a photo only from Google's profile picture host (never a URL that would
 * tell another server who opened the project), a colour only from the palette (it goes into CSS), a
 * name as short text, a cursor only with sane positions. Null: not a presence (no account id).
 */
export function readPresence(id: string, x: unknown): Peer | null {
  if (!x || typeof x !== 'object') return null;
  const d = x as Record<string, unknown>;
  if (typeof d.uid !== 'string' || !d.uid || d.uid.length > 128) return null;
  // Shown next to the cursor and in the list of who is here: no invisible characters (D-120), 80 characters.
  const name = typeof d.name === 'string' ? cleanShortText(d.name, 80) : '';
  const c = d.cursor as Record<string, unknown> | null | undefined;
  const cursor =
    c && typeof c === 'object' && typeof c.blockId === 'string' && c.blockId.length <= 200 && nonNegInt(c.start) && nonNegInt(c.end) && c.end >= c.start
      ? { blockId: c.blockId, start: c.start, end: c.end }
      : null;
  return {
    id,
    uid: d.uid,
    name: name || 'Spolupracovník',
    photo: typeof d.photo === 'string' && d.photo.length <= 2_000 && PHOTO.test(d.photo) ? d.photo : null,
    color: typeof d.color === 'string' && PEER_COLORS.includes(d.color) ? d.color : colorFor(d.uid + id),
    cursor,
    // Any workspace (D-087); an unknown one (a newer client) is shown as the Editor.
    view: isWorkspaceId(d.view) ? d.view : 'editor',
    // A time in the future would keep a presence that never expires: taken as none.
    at: typeof d.at === 'number' && Number.isFinite(d.at) && d.at <= Date.now() + 60_000 ? d.at : 0,
  };
}

export const clientId = (() => {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
})();

const toB64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

type Msg =
  | { t: 'hello'; from: string }
  | { t: 'state'; from: string; to: string; u: string }
  | { t: 'update'; from: string; u: string }
  | { t: 'presence'; from: string; p: PresenceInfo; at: number }
  | { t: 'bye'; from: string };

/** How long a window opening a local room (`?collab=`, without `&host`) waits for another window's document (#381). */
export const LOCAL_ANSWER_WAIT_MS = 3000;
/** How long the hosting window (`&host`) waits: it has its own document, another window's is only merged in. */
export const LOCAL_HOST_ANSWER_WAIT_MS = 400;

/**
 * Collaboration between windows of the same browser (BroadcastChannel). Used to try out and test
 * real-time editing, presence and cursors without a cloud project: open the app twice with
 * ?collab=<room> (the first window hosts its document).
 */
export class LocalTransport implements Transport {
  private ch: BroadcastChannel;
  private h: TransportHandlers | null = null;
  private peers = new Map<string, Peer>();
  private me: PresenceInfo | null = null;
  private timer = 0;
  private answerWaitMs: number;
  private stopped = false;
  /** Ends the wait for the first answer (while start waits). */
  private answered: (() => void) | null = null;

  /** `answerWaitMs`: the longest wait for the first answer to 'hello' (it goes on at once when one comes). */
  constructor(room: string, opts: { answerWaitMs?: number } = {}) {
    this.ch = new BroadcastChannel(`aidraft-collab-${room}`);
    this.answerWaitMs = opts.answerWaitMs ?? LOCAL_ANSWER_WAIT_MS;
  }

  async start(h: TransportHandlers, currentState: () => Uint8Array) {
    this.h = h;
    let connecting = true;
    const answer = new Promise<void>((r) => (this.answered = () => r()));
    this.ch.onmessage = (e: MessageEvent<Msg>) => {
      const m = e.data;
      if (m.from === clientId) return;
      switch (m.t) {
        case 'hello':
          // A window still waiting for the room's document has none to give: an empty answer would be taken as
          // the room's (only the first is taken) and hide the host's (#381).
          if (connecting) break;
          this.post({ t: 'state', from: clientId, to: m.from, u: toB64(currentState()) });
          if (this.me) this.post({ t: 'presence', from: clientId, p: this.me, at: Date.now() });
          break;
        case 'state':
          // Only the first full state is accepted, while connecting; later ones could come from another
          // independent copy of the room and would duplicate the document.
          if (m.to === clientId && connecting) {
            h.update(fromB64(m.u));
            connecting = false;
            this.answered?.();
          }
          break;
        case 'update':
          h.update(fromB64(m.u), m.from);
          break;
        case 'presence':
          this.peers.set(m.from, { ...m.p, id: m.from, at: Date.now() });
          this.emitPeers();
          break;
        case 'bye':
          this.peers.delete(m.from);
          this.emitPeers();
          break;
      }
    };
    this.post({ t: 'hello', from: clientId });
    // Another window's document is awaited – going on as soon as it comes, at the latest after the limit (#381:
    // a fixed 400 ms on a busy machine reported an empty room while its host was there).
    let limit: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([answer, new Promise<void>((r) => (limit = setTimeout(r, this.answerWaitMs)))]);
    clearTimeout(limit);
    connecting = false;
    this.answered = null;
    if (this.stopped) return; // stopped while waiting: no presence timer, not online
    this.timer = window.setInterval(() => {
      if (this.me) this.post({ t: 'presence', from: clientId, p: this.me, at: Date.now() });
      const now = Date.now();
      let changed = false;
      for (const [id, p] of this.peers) if (now - p.at > 8000) changed = this.peers.delete(id) || changed;
      if (changed) this.emitPeers();
    }, 2000);
    h.status('online');
  }

  send(update: Uint8Array) {
    this.post({ t: 'update', from: clientId, u: toB64(update) });
  }

  presence(p: PresenceInfo) {
    this.me = p;
    this.post({ t: 'presence', from: clientId, p, at: Date.now() });
  }

  async stop() {
    this.stopped = true;
    this.answered?.();
    clearInterval(this.timer);
    this.post({ t: 'bye', from: clientId });
    this.ch.close();
  }

  private post(m: Msg) {
    this.ch.postMessage(m);
  }

  private emitPeers() {
    this.h?.peers([...this.peers.values()]);
  }
}
