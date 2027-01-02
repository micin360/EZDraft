/**
 * Texts written and not sent yet (a comment, a chat message, a new task, an item of the breakdown), kept in this device
 * (#827, D-275) – never in the project's file, the window's backup or the cloud.
 *
 * One record in localStorage per window and project: `aidraft.unsent:<id>` = whose it is (the project's place, the
 * account; null = written signed out) and the texts by their fields. Written with every key, so nothing is left for the
 * closing; an empty one is removed. The window holds the Web Lock of its record while the project is shown there: a record
 * nobody holds was left by a closed, crashed or reloaded window and goes to the next one that opens the project.
 *
 * Storage and locks are passed in; this module never touches the page.
 */
import { sameProject, type KV } from './backup';
import type { LockApi } from './projectlock';

/** `q` = what a chat message replies to, `c` = the category of an item of the breakdown. */
export interface Draft {
  t: string;
  q?: unknown;
  c?: string;
}
/** By field: `comment:<beat|note>:<id>`, `chat`, `task`, `item:<scene>`. */
export type Drafts = Record<string, Draft>;

interface Rec {
  v: 1;
  project: string;
  /** The file of a shared project (`project` is the shared one): found by either, sharing may begin or end elsewhere. */
  file?: string;
  owner: string | null;
  /** When it was written last. */
  at: number;
  /** When its project was opened last and it had to wait on. */
  seen?: number;
  d: Drafts;
}

export const UNSENT_PREFIX = 'aidraft.unsent:';
/** Not opened nor written for this long (half a year): the project is most likely gone, the texts go too. */
export const UNSENT_KEEP_MS = 180 * 24 * 3600_000;
export const unsentLock = (id: string) => `aidraft:unsent:${id}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parse(raw: string | null): Rec | null {
  try {
    const r: unknown = JSON.parse(raw ?? '');
    if (!isObj(r) || r.v !== 1 || typeof r.project !== 'string' || typeof r.at !== 'number' || !isObj(r.d)) return null;
    if (r.owner !== null && typeof r.owner !== 'string') return null;
    const d: Drafts = {};
    for (const [k, x] of Object.entries(r.d)) if (isObj(x) && typeof x.t === 'string' && x.t.trim()) d[k] = { t: x.t, ...(x.q !== undefined ? { q: x.q } : {}), ...(typeof x.c === 'string' ? { c: x.c } : {}) };
    return { v: 1, project: r.project, ...(typeof r.file === 'string' ? { file: r.file } : {}), owner: r.owner, at: r.at, ...(typeof r.seen === 'number' ? { seen: r.seen } : {}), d };
  } catch {
    return null;
  }
}

/** The record of one window for the project it shows. */
export class UnsentSlot {
  /** The file of a shared project. */
  file: string | null = null;
  private last = '';
  private ok = true;
  private release: (() => void) | null = null;
  private over = false;

  constructor(
    readonly id: string,
    public project: string,
    public owner: string | null,
    private o: UnsentOptions,
  ) {
    o.locks
      ?.request(unsentLock(id), {}, () => (this.over ? undefined : new Promise<void>((r) => (this.release = r))))
      .catch(() => undefined);
  }

  /** True = all of it is on the device. */
  save(d: Drafts): boolean {
    const empty = !Object.keys(d).length;
    const now = empty ? '' : JSON.stringify([this.project, this.file, this.owner, d]);
    const { storage } = this.o;
    try {
      // (Still there: the browser's data may be erased under a running window.)
      if (this.ok && now === this.last && (empty || storage?.getItem(UNSENT_PREFIX + this.id))) return true;
      if (empty) storage?.removeItem(UNSENT_PREFIX + this.id);
      else {
        if (!storage) throw new Error('no storage');
        storage.setItem(UNSENT_PREFIX + this.id, JSON.stringify({ v: 1, project: this.project, ...(this.file ? { file: this.file } : {}), owner: this.owner, at: this.o.now(), d } satisfies Rec));
      }
      this.last = now;
      this.ok = true;
    } catch {
      this.ok = false;
    }
    return this.ok;
  }

  /** Shown here no more: the record waits for whoever opens the project next. */
  leave() {
    this.over = true;
    this.release?.();
  }
}

export interface UnsentOptions {
  storage: KV | null;
  /** null = no Web Locks: whose window still runs can't be told, a record goes to whoever opens the project. */
  locks: LockApi | null;
  now(): number;
}

export class UnsentStore {
  private o: UnsentOptions;
  constructor(o: Omit<UnsentOptions, 'now'> & { now?: () => number }) {
    this.o = { ...o, now: o.now ?? (() => Date.now()) };
  }

  slot(project: string, owner: string | null): UnsentSlot {
    return new UnsentSlot(Math.random().toString(36).slice(2, 10) + this.o.now().toString(36), project, owner, this.o);
  }

  private ids(): string[] {
    const { storage } = this.o;
    const out: string[] = [];
    try {
      for (let i = 0; i < (storage?.length ?? 0); i++) {
        const k = storage!.key(i);
        if (k?.startsWith(UNSENT_PREFIX)) out.push(k.slice(UNSENT_PREFIX.length));
      }
    } catch {
      /* not readable */
    }
    return out;
  }
  private read(id: string): Rec | null {
    try {
      return parse(this.o.storage!.getItem(UNSENT_PREFIX + id));
    } catch {
      return null;
    }
  }
  /** An empty one is removed. */
  private write(id: string, r: Rec) {
    try {
      if (Object.keys(r.d).length) this.o.storage!.setItem(UNSENT_PREFIX + id, JSON.stringify(r));
      else this.o.storage!.removeItem(UNSENT_PREFIX + id);
    } catch {
      /* stays as it was */
    }
  }

  /**
   * What closed windows left for the project and account of `slot` (written signed out: anybody's), the newest first.
   * `give` puts the texts into their fields and returns the fields that took theirs; `all` = everything written here now.
   * Taken out of the old record only once this window's own has it. `held` = another window still has some,
   * `left` = its field has another text already: it waits on.
   */
  async take(slot: UnsentSlot, still: () => boolean, give: (d: Drafts) => string[], all: () => Drafts): Promise<{ held: boolean; left: string[] }> {
    const at = [slot.project, slot.file].filter((x) => x !== null);
    const mine = (r: Rec | null): r is Rec => !!r && [r.project, r.file].some((x) => !!x && at.some((y) => sameProject(x, y))) && (r.owner === null || r.owner === slot.owner);
    const found = this.ids()
      .filter((id) => id !== slot.id)
      .map((id) => ({ id, r: this.read(id) }))
      .filter((x) => mine(x.r))
      .sort((a, b) => b.r!.at - a.r!.at);
    let held = false;
    const left: string[] = [];
    const one = (id: string) => {
      const r = this.read(id);
      if (!still() || !mine(r)) return;
      const took = give(r.d);
      const rest: Rec = { ...r, ...(slot.file && sameProject(r.project, slot.project) ? { file: slot.file } : {}), seen: this.o.now(), d: Object.fromEntries(Object.entries(r.d).filter(([k]) => !took.includes(k))) };
      left.push(...Object.keys(rest.d));
      if (!took.length) return this.write(id, rest);
      if (slot.save(all())) return this.write(id, rest);
      // No room for both: the old one makes it; else it stays where it was.
      this.write(id, rest);
      if (!slot.save(all())) this.write(id, r);
    };
    for (const { id } of found) {
      if (!still()) break;
      if (!this.o.locks) one(id);
      else await this.o.locks.request(unsentLock(id), { ifAvailable: true }, (lock) => (lock ? one(id) : void (held = true))).catch(() => (held = true));
    }
    return { held, left };
  }

  /**
   * The project's place changed (renamed, shared): its texts go with it. The file is known only of a shared one; what
   * belongs to a file goes back to it, never to a window's unsaved project (`mem:`).
   */
  move(from: string, to: string) {
    for (const id of this.ids()) {
      const r = this.read(id);
      if (r && sameProject(r.project, from)) {
        const { file, ...rest } = r;
        const f = file ?? (from.startsWith('mem:') ? undefined : from);
        if (to.startsWith('shared:')) this.write(id, { ...rest, project: to, ...(f ? { file: f } : {}) });
        else this.write(id, { ...rest, project: to.startsWith('mem:') && file ? file : to });
      }
      else if (r?.file && sameProject(r.file, from)) this.write(id, { ...r, file: to });
    }
  }

  /** The project is given up: whatever any account wrote to it. */
  drop(project: string) {
    for (const id of this.ids()) {
      const r = this.read(id);
      if (r && sameProject(r.project, project)) this.write(id, { ...r, d: {} });
    }
  }

  /** Nothing stays forever by a project that is no more. */
  sweep() {
    for (const id of this.ids()) {
      const r = this.read(id);
      if (!r || Math.abs(this.o.now() - Math.max(r.at, r.seen ?? 0)) > UNSENT_KEEP_MS) this.write(id, { v: 1, project: '', owner: null, at: 0, d: {} });
    }
  }
}
