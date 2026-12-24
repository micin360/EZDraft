/**
 * A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200).
 * The script is a shared text: characters written at once merge. But a paragraph that is deleted takes the characters
 * nobody had seen with it, and a move (in the script, to the stash, joined to its neighbour) is a deletion and a copy
 * made without them; an alternate taken into the script replaces the whole text in the same way.
 *
 * - **The deletion says what it knew** (map `pd` of the document, written in its transaction): the text, the ids of its
 *   characters, how far it had seen every writer, the other values of the paragraph. So what it did not know is never
 *   guessed – neither from the texts nor from the shape of an update.
 * - **The device that wrote the edit handles it** (only it has the text; the others get it without content): from the
 *   ids it puts together the text as it would have been had the paragraph stayed – exactly as Yjs merges characters.
 * - **On the engine's next read** that edit is merged (three-way, as a file merge) into the paragraph's copy, wherever it
 *   went; a paragraph really deleted stays deleted and its text goes into the conflict list. Its copy may come a moment
 *   later (the stash is written after the script), or the deletion is taken back: the record then gives way to the edit.
 *
 * The same for an edit written here into a paragraph whose deletion is not read yet, and for a paragraph deleted here
 * over a collaborator's edit not read yet (`lost`).
 */
import * as Y from 'yjs';
import { conflictId, deletedRecord, valueHash } from '../conflicts';
import { mergeMarked, hunks, tokens } from '../local/mergetext';
import { cleanSpans, fromRuns, joinSpans, mergeSpans, shiftMany, sliceSpans, spansRecord, tidy, toRuns, type Format, type Run, type Span } from '../textmarks';
import { stableStringify, type SyncEngine } from './engine';
import type { Ancestors } from './overwrites';
import { conflictRecord } from './overwrites';
import { attrsFormat, insertRuns, pushFormat, readSpans } from './textfmt';

/** The document's map of what the deletions of paragraphs knew. */
export const GONE_PARAS = 'pd';
/**
 * Kept at most: deletions with their text, characters of them all, deletions at all, days. The oldest go first: they lose
 * their text (what they had seen stays, so an edit they had not is still found), then they go whole.
 */
const KEEP = { n: 300, chars: 200_000, all: 4000, days: 90 };
const DAY_MS = 86_400_000;
/** How long a copy of a paragraph (or its deletion taken back) may come after the deletion. */
const LATER_MS = 600_000;
/** The values of a paragraph beside its text. */
const KEYS = ['type', 'synopsis', 'color', 'dual', 'img'] as const;
type Key = (typeof KEYS)[number];

/** What a deletion knew (stored as JSON). */
interface Entry {
  /** The paragraph's id and the day (UTC) it was deleted. */
  i: string;
  d: number;
  /** Its text, the ids of the characters (client, clock, how many) and the formatting; undefined = too old, put aside. */
  t?: string;
  r?: [number, number, number][];
  f?: Span[];
  /** How far the writers of the paragraph were seen: client -> its next clock. */
  k: Record<string, number>;
  m: Partial<Record<Key, string>>;
  /** The heading of its scene. */
  s?: string;
  /** Joined to this paragraph. */
  j?: string;
  /** Not deleted: its text was swapped for an alternate, this one put away as one. */
  a?: 1;
}

interface Edit {
  base: string;
  text: string;
  baseFm: Span[];
  /** The formatting of `text`; undefined = nothing known of it (as the text around). */
  fm?: Span[];
  /** Something was written (not only taken away). */
  wrote: boolean;
}
interface Pending {
  id: string;
  edits: Edit[];
  /** Values changed there: from -> to; `was` null = the deleting side changed it too. */
  keys: Partial<Record<Key, { was: string | null; now: string }>>;
  type: string;
  scene: string;
  joined?: string;
  /** Of a swapped text: the paragraph and the characters that do not belong into the version taken in. */
  swap?: { map: Y.Map<unknown>; chars: Set<string>; t: string };
  /** Records told already (the copy may come later). */
  told: string[];
  since: number;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const obj = (raw: unknown): Record<string, unknown> | null => {
  try {
    const x: unknown = typeof raw === 'string' ? JSON.parse(raw) : null;
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** An entry from the document (another device's word): null = not a valid one. */
function entryOf(raw: unknown): Entry | null {
  const x = obj(raw);
  if (!x || typeof x.i !== 'string' || !x.i || !count(x.d)) return null;
  let text: Pick<Entry, 't' | 'r' | 'f'> = {};
  if (x.t !== undefined || x.r !== undefined) {
    if (typeof x.t !== 'string' || x.t.length > KEEP.chars || !Array.isArray(x.r)) return null;
    const r = x.r as unknown[];
    if (!r.every((p): p is [number, number, number] => Array.isArray(p) && p.length === 3 && p.every(count))) return null;
    if (r.reduce((n, p) => n + p[2], 0) !== x.t.length) return null;
    text = { t: x.t, r, f: cleanSpans(x.f, x.t.length) };
  }
  const k = x.k && typeof x.k === 'object' && !Array.isArray(x.k) ? Object.entries(x.k) : null;
  if (!k || !k.every(([, v]) => count(v))) return null;
  const m: Entry['m'] = {};
  if (x.m && typeof x.m === 'object') for (const key of KEYS) if (typeof (x.m as Record<string, unknown>)[key] === 'string') m[key] = (x.m as Record<string, string>)[key];
  return {
    i: x.i,
    d: x.d,
    ...text,
    k: Object.fromEntries(k) as Record<string, number>,
    m,
    ...(typeof x.s === 'string' ? { s: x.s } : {}),
    ...(typeof x.j === 'string' ? { j: x.j } : {}),
    ...(x.a === 1 ? { a: 1 as const } : {}),
  };
}

const lastOf = (it: Y.Item): unknown => {
  if (it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
};
const itemsOf = (t: Y.AbstractType<unknown>): Y.Item[] => {
  const out: Y.Item[] = [];
  for (let it = t._start; it; it = it.right) out.push(it);
  return out;
};
const plain = (yt: Y.Text) => yt as unknown as Y.AbstractType<unknown>;
const formats = (text: string, spans: readonly Span[]): Format[] => toRuns(text, spans).flatMap((r) => Array.from({ length: r.t.length }, () => r.f));

/** The edit `base` -> `text` put into `there` (a copy that may have changed since). */
function putInto(e: Edit, there: string, spans: readonly Span[]): { text: string; spans: Span[]; found: { kept: string; other: string }[] } {
  const fm = e.fm ?? shiftMany(e.baseFm, e.base, e.text);
  if (there === e.text && e.text !== e.base && !e.fm) return { text: there, spans: [...spans], found: [] };
  if (there === e.base && !e.baseFm.length && !spans.length) return { text: e.text, spans: [...fm], found: [] };
  const m = e.text === e.base ? { text: there, found: [] } : there === e.base ? { text: e.text, found: [] } : mergeMarked(e.base, there, e.text, undefined, { narrow: true });
  const to = (x: readonly Span[], from: string) => (from === m.text ? [...x] : shiftMany(x, from, m.text));
  return { text: m.text, spans: tidy(mergeSpans(to(e.baseFm, e.base), to(spans, there), to(fm, e.text), m.text), m.text.length), found: m.found };
}

/** An entry without its text: what the deletion had seen, no more. */
const slim = (e: Entry): Entry => ({ i: e.i, d: e.d, k: e.k, m: {}, ...(e.j ? { j: e.j } : {}), ...(e.a ? { a: e.a } : {}) });

export function watchParagraphs(engine: SyncEngine, anc: Ancestors, origins: readonly unknown[]) {
  const doc = engine.doc;
  const pd = () => doc.getMap<string>(GONE_PARAS);
  let pending = new Map<string, Pending>();
  /** Told as deleted: their copy may still come. */
  const told = new Map<string, Pending>();

  // ---------------------------------------------------------------- the deleting side

  /** What the map holds, counted once in a transaction (a whole script may be deleted in one). */
  let held: { tr: unknown; n: number; full: number; chars: number } | null = null;
  const size = () => {
    if (!held || !doc._transaction || held.tr !== doc._transaction) {
      held = { tr: doc._transaction, n: 0, full: 0, chars: 0 };
      for (const raw of pd().values()) grown(held, raw);
    }
    return held;
  };
  const grown = (h: { n: number; full: number; chars: number }, raw: unknown) => {
    h.n++;
    if (typeof raw !== 'string' || !raw.includes('"t":')) return;
    h.full++;
    h.chars += raw.length;
  };
  /** Over a limit by a tenth: down to it (not at every step). */
  const trim = (today: number) => {
    const h = size();
    if (h.n <= KEEP.all * 1.1 && h.full <= KEEP.n * 1.1 && h.chars <= KEEP.chars * 1.1) return;
    // (Two of one day: in the order they were written, which the map keeps.)
    const list = [...pd().entries()].map(([key, raw]) => ({ key, raw, e: entryOf(raw) })).sort((a, b) => (b.e?.d ?? 0) - (a.e?.d ?? 0) || order(b.key) - order(a.key));
    let [n, full, chars] = [0, 0, 0];
    for (const x of list) {
      if (!x.e || n >= KEEP.all || x.e.d < today - KEEP.days) {
        pd().delete(x.key);
        continue;
      }
      n++;
      if (x.e.t === undefined) continue;
      if (full < KEEP.n && chars + str(x.raw).length <= KEEP.chars) {
        full++;
        chars += str(x.raw).length;
      } else pd().set(x.key, stableStringify(slim(x.e)));
    }
    held = null;
  };
  /** The clock the entry was written at (its place in time among one device's entries). */
  const order = (key: string): number => (pd() as unknown as { _map: Map<string, Y.Item> })._map.get(key)?.id.clock ?? 0;

  /** Called in the transaction, before the paragraph `m` is deleted (`swap`: before its text is replaced by an alternate). */
  const gone = (m: Y.Map<unknown>, id: string, about: { scene?: string; joined?: string; swap?: boolean } = {}) => {
    const yt = m.get('text');
    if (!m._item || !(yt instanceof Y.Text)) return;
    const seen: Entry['k'] = {};
    const saw = (client: number) => (seen[client] ??= Y.getState(doc.store, client));
    const r: Entry['r'] = [];
    let t = '';
    for (const it of itemsOf(plain(yt))) {
      saw(it.id.client);
      if (it.deleted || !(it.content instanceof Y.ContentString)) continue;
      t += it.content.str;
      const last = r[r.length - 1];
      if (last && last[0] === it.id.client && last[1] + last[2] === it.id.clock) last[2] += it.length;
      else r.push([it.id.client, it.id.clock, it.length]);
    }
    for (const it of m._map.values()) saw(it.id.client);
    const values: Entry['m'] = {};
    for (const key of KEYS) if (str(m.get(key))) values[key] = str(m.get(key));
    const f = readSpans(yt);
    const today = Math.floor(Date.now() / DAY_MS);
    const e: Entry = { i: id, d: today, t, r, ...(f.length ? { f } : {}), k: seen, m: values, ...(about.scene ? { s: about.scene.slice(0, 80) } : {}), ...(about.joined ? { j: about.joined } : {}), ...(about.swap ? { a: 1 } : {}) };
    const h = size();
    const raw = stableStringify(e);
    grown(h, raw);
    pd().set(`${m._item.id.client}:${m._item.id.clock}|${doc.clientID}${about.swap ? `|${Y.getState(doc.store, doc.clientID)}` : ''}`, raw);
    trim(today);
  };

  // ---------------------------------------------------------------- the writing side

  const add = (p: Omit<Pending, 'told' | 'since'>) => {
    const had = pending.get(p.id) ?? told.get(p.id);
    const key = p.swap ? `${p.id}|swap` : p.id;
    if (had && !p.swap) pending.set(key, { ...had, ...p, edits: [...had.edits, ...p.edits], keys: { ...had.keys, ...p.keys }, since: Date.now() });
    else pending.set(key, { ...p, told: [], since: Date.now() });
    if (!p.swap) told.delete(p.id);
  };

  /** What the deletion `d` of the paragraph `m` did not know, as the document was before the transaction. */
  const unseen = (d: Entry, m: Y.Map<unknown>, tr: Y.Transaction) => {
    let e = d as Entry & Required<Pick<Entry, 't' | 'r'>>;
    const before = (it: Y.Item) => it.id.clock < (tr.beforeState.get(it.id.client) ?? 0);
    const visible = (it: Y.Item) => before(it) && (!it.deleted || Y.isDeleted(tr.deleteSet, it.id));
    const own = (client: number, clock: number) => clock >= (d.k[client] ?? 0) && anc.isMine(`${client}:${clock}`);
    /** The place of a character in the text the deletion knew. */
    const place = (client: number, clock: number): number => {
      let at = 0;
      for (const [c, from, len] of e.r) {
        if (c === client && clock >= from && clock < from + len) return at + clock - from;
        at += len;
      }
      return -1;
    };
    const keys: Pending['keys'] = {};
    for (const key of KEYS) {
      const last = m._map.get(key);
      let mine: Y.Item | null = null;
      for (let it: Y.Item | null = last ?? null; it && !mine; it = it.left) if (visible(it) && own(it.id.client, it.id.clock)) mine = it;
      const was = e.m[key] ?? '';
      if (mine) {
        const now = str(lastOf(mine));
        // (The deletion's text put aside, its values with it: what this side wrote is a change.)
        if (now !== was || d.t === undefined) keys[key] = { was: mine === last ? was : null, now };
      } else if (was && last && before(last) && !visible(last)) keys[key] = { was, now: '' };
    }
    const yt = m._map.get('text');
    const text = yt ? lastOf(yt) : undefined;
    if (!(text instanceof Y.Text)) return { keys, edit: null, chars: new Set<string>() };
    if (d.t === undefined) {
      // The deletion's text was put aside: the paragraph as it is here, without what the deletion had not seen.
      let t = '';
      const r: [number, number, number][] = [];
      for (const it of itemsOf(plain(text))) {
        if (!visible(it) || !(it.content instanceof Y.ContentString)) continue;
        for (let j = 0; j < it.length; j++) {
          if (own(it.id.client, it.id.clock + j)) continue;
          t += it.content.str[j];
          r.push([it.id.client, it.id.clock + j, 1]);
        }
      }
      e = { ...d, t, r };
    }
    const cut = new Set<number>();
    const put = new Map<number, { c: string; f: Format }[]>();
    const chars = new Set<string>();
    const format = formats(e.t, e.f ?? []);
    const active: Record<string, unknown> = {};
    const mineFmt = new Map<number, Format>();
    let ownFmt = false;
    let at = -1;
    for (const it of itemsOf(plain(text))) {
      if (it.content instanceof Y.ContentFormat) {
        if (!visible(it)) continue;
        const { key, value } = it.content as unknown as { key: string; value: unknown };
        if (value === null) delete active[key];
        else active[key] = value;
        if (own(it.id.client, it.id.clock)) ownFmt = true;
        continue;
      }
      if (!it.countable && !(it.content instanceof Y.ContentDeleted)) continue;
      const s = it.content instanceof Y.ContentString ? it.content.str : null;
      const now = visible(it);
      for (let j = 0; j < it.length; j++) {
        const clock = it.id.clock + j;
        const p = place(it.id.client, clock);
        if (p >= 0) {
          at = p;
          if (before(it) && !now) cut.add(p);
          else if (now) mineFmt.set(p, attrsFormat({ ...active }));
        } else if (now && s !== null && own(it.id.client, clock)) {
          put.set(at, [...(put.get(at) ?? []), { c: s[j], f: attrsFormat({ ...active }) }]);
          chars.add(`${it.id.client}:${clock}`);
        }
      }
    }
    if (!cut.size && !put.size && !ownFmt) return { keys, edit: null, chars };
    const runs: Run[] = [];
    const out = (c: string, f: Format) => runs.push({ t: c, f });
    for (let p = -1; p < e.t.length; p++) {
      if (p >= 0 && !cut.has(p)) out(e.t[p], ownFmt ? mineFmt.get(p) ?? format[p] : format[p]);
      for (const x of put.get(p) ?? []) out(x.c, x.f);
    }
    const now = runs.map((r) => r.t).join('');
    const edit: Edit = { base: e.t, text: now, baseFm: e.f ?? [], fm: tidy(fromRuns(runs), now.length), wrote: [...put.values()].some((l) => l.some((x) => x.c.trim())) };
    return { keys, edit, chars };
  };

  const look = (tr: Y.Transaction) => {
    if (tr.local || !origins.includes(tr.origin)) return;
    const changed = tr.changed.get(pd() as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>);
    for (const key of changed ?? []) {
      const e = key === null ? null : entryOf(pd().get(key));
      const id = /^(\d{1,16}):(\d{1,16})\|/.exec(key ?? '');
      if (!e || !id) continue;
      let it: unknown;
      try {
        it = Y.getItem(doc.store, Y.createID(Number(id[1]), Number(id[2])));
      } catch {
        continue; // never here
      }
      const m = it instanceof Y.Item && it.content instanceof Y.ContentType ? it.content.type : null;
      if (!(m instanceof Y.Map) || m.parent !== engine.blocks) continue;
      // (Told once: a deletion known here before this step.)
      const live = !(it as Y.Item).deleted;
      if (e.a ? !live : live || !Y.isDeleted(tr.deleteSet, (it as Y.Item).id)) continue;
      const { keys, edit, chars } = unseen(e, m as Y.Map<unknown>, tr);
      if (e.a) {
        if (edit && edit.text !== edit.base) add({ id: e.i, edits: [edit], keys: {}, type: e.m.type ?? '', scene: e.s ?? '', swap: { map: m as Y.Map<unknown>, chars, t: edit.base } });
      } else if (edit || Object.keys(keys).length) add({ id: e.i, edits: edit ? [edit] : [], keys, type: e.m.type ?? str(lastOf((m as Y.Map<unknown>)._map.get('type') ?? (it as Y.Item))), scene: e.s ?? '', ...(e.j ? { joined: e.j } : {}) });
    }
  };

  /**
   * An edit (`base` -> `text`) of the paragraph `id` that is gone from the document: written here into one whose deletion
   * is not read yet, or a collaborator's one, not read yet, of a paragraph deleted here.
   */
  const lost = (id: string, type: string, scene: string, base: string, text: string, joined?: string) => {
    const had = pending.get(id) ?? told.get(id);
    const last = had?.edits[had.edits.length - 1];
    if (had && last && last.text === base) {
      last.text = text;
      last.fm = undefined;
      last.wrote = true;
      add({ ...had, edits: [], keys: {} });
    } else add({ id, edits: [{ base, text, baseFm: [], wrote: text.trim() !== '' }], keys: {}, type, scene, ...(joined ? { joined } : {}) });
  };

  // ---------------------------------------------------------------- on the next read

  /** Writes `now` over `was` word by word (a collaborator's edit at the same time stays), with its formatting. */
  const write = (yt: Y.Text, now: string, spans: readonly Span[]) => {
    const was = yt.toString();
    if (was !== now) {
      const a = tokens(was);
      const at = (n: number) => a.slice(0, n).join('').length;
      let grown = 0;
      const steps = hunks(a, tokens(now), 0, false).map((h) => {
        const x = { from: at(h.s), len: at(h.e) - at(h.s), text: h.t.join(''), to: at(h.s) + grown };
        grown += x.text.length - x.len;
        return x;
      });
      for (const h of steps.reverse()) {
        if (h.len) yt.delete(h.from, h.len);
        if (h.text) insertRuns(yt, h.from, h.text, sliceSpans(spans, h.to, h.to + h.text.length));
      }
    }
    pushFormat(yt, readSpans(yt), spans, now);
  };

  /** Inside a transaction of the engine's read; true = something written. */
  const settle = (): boolean => {
    const now = Date.now();
    for (const [id, p] of told) if (now - p.since > LATER_MS) told.delete(id);
    if (!pending.size && !told.size) return false;
    const live = new Map<string, Y.Map<unknown>>();
    for (const m of engine.blocks.toArray()) if (m instanceof Y.Map && str(m.get('id'))) live.set(str(m.get('id')), m as Y.Map<unknown>);
    const stash = doc.getMap<string>('sblk');
    for (const [id, p] of told) {
      if (!live.has(id) && !stash.has(id)) continue;
      pending.set(id, p);
      told.delete(id);
    }
    if (!pending.size) return false;
    const list = [...pending];
    pending = new Map();
    const at = new Date().toISOString();
    const records = new Map<string, string>();
    let joins: Map<string, string> | null = null;
    /** The paragraph `id` was joined to. */
    const joinedTo = (id: string): string | undefined => (joins ??= new Map([...pd().values()].map(entryOf).flatMap((e) => (e?.j ? [[e.i, e.j] as [string, string]] : [])))).get(id);
    let wrote = false;
    const set = ([id, rec]: [string, string]) => records.set(id, rec);
    const drop = (ids: readonly string[]) => {
      for (const id of ids) {
        if (!doc.getMap('conflicts').has(id)) continue;
        doc.getMap('conflicts').delete(id);
        doc.getMap<string>('cgone').set(id, '{}');
        wrote = true;
      }
    };
    for (const [key, p] of list) {
      const place = { col: 'blocks', item: p.id, field: 'text' };
      const merged = (text: string, spans: readonly Span[], into = p.id) => {
        let [t, s] = [text, [...spans]];
        for (const e of p.edits) {
          const m = putInto(e, t, s);
          for (const c of m.found) set(conflictRecord({ kind: 'text', place: { ...place, item: into }, kept: c.kept, other: c.other }, at));
          [t, s] = [m.text, m.spans];
        }
        return { text: t, spans: s };
      };
      if (p.swap) {
        const alts = doc.getMap<string>('alt');
        const found = [...alts.entries()].find(([, raw]) => {
          const a = obj(raw);
          return a?.b === p.id && a.text === p.swap!.t;
        });
        if (!found) {
          // (The alternate comes right after the text; none = the text was only written over.)
          if (now - p.since < 10_000) pending.set(key, p);
          continue;
        }
        const a = obj(found[1])!;
        const m = merged(str(a.text), cleanSpans(a.fm, str(a.text).length));
        const { fm: _f, ...rest } = a;
        const fm = spansRecord(m.spans, m.text.length);
        alts.set(found[0], stableStringify({ ...rest, text: m.text, ...(fm ? { fm } : {}) }));
        // What was written into the version put away does not belong into the one taken in.
        const yt = p.swap.map.get('text');
        if (yt instanceof Y.Text) {
          const cut: number[] = [];
          let n = 0;
          for (const it of itemsOf(plain(yt))) {
            if (it.deleted || !it.countable) continue;
            for (let j = 0; j < it.length; j++) if (p.swap.chars.has(`${it.id.client}:${it.id.clock + j}`)) cut.push(n + j);
            n += it.length;
          }
          for (const x of cut.reverse()) yt.delete(x, 1);
        }
        wrote = true;
        continue;
      }
      const values = (cur: (k: Key) => string, put: (k: Key, v: string) => void) => {
        for (const [k, x] of Object.entries(p.keys) as [Key, { was: string | null; now: string }][]) {
          const there = cur(k);
          if (there === x.now) continue;
          if (there === x.was) {
            put(k, x.now);
            wrote = true;
          } else if (k === 'type' || k === 'synopsis' || k === 'color') set(conflictRecord({ kind: 'value', place: { ...place, field: k }, kept: there, other: x.now }, at));
        }
      };
      const copy = live.get(p.id);
      const text = copy?.get('text');
      if (copy && text instanceof Y.Text) {
        const spans = readSpans(text);
        const m = merged(text.toString(), spans);
        if (m.text !== text.toString() || stableStringify(m.spans) !== stableStringify(spans)) {
          write(text, m.text, m.spans);
          wrote = true;
        }
        values(
          (k) => str(copy.get(k)),
          (k, v) => (v ? copy.set(k, k === 'dual' ? 1 : v) : copy.delete(k)),
        );
        drop(p.told);
        continue;
      }
      // Put away into the stash: the same id there.
      const x = obj(stash.get(p.id));
      if (x) {
        const m = merged(str(x.text), cleanSpans(x.fm, str(x.text).length));
        const { fm: _f, ...next } = x;
        const fm = spansRecord(m.spans, m.text.length);
        next.text = m.text;
        if (fm) next.fm = fm;
        values(
          (k) => (k === 'img' ? (x.img ? stableStringify(x.img) : '') : str(x[k])),
          (k, v) => {
            if (!v) delete next[k];
            else next[k] = k === 'dual' ? 1 : k === 'img' ? obj(v) : v;
          },
        );
        if (stableStringify(next) !== stableStringify(x)) {
          stash.set(p.id, stableStringify(next));
          wrote = true;
        }
        drop(p.told);
        continue;
      }
      // Joined to a neighbour: its text is a part of that paragraph now (which may have been joined further).
      let into = p.joined;
      for (let n = 0; into && !live.has(into) && n < 10; n++) into = joinedTo(into);
      const target = into ? live.get(into)?.get('text') : undefined;
      if (into && target instanceof Y.Text) {
        const was = target.toString();
        const first = p.edits[0];
        const n = first?.base.trim() ? was.split(first.base).length - 1 : 0;
        if (n === 1) {
          const from = was.indexOf(first.base);
          const end = from + first.base.length;
          const spans = readSpans(target);
          const m = merged(first.base, sliceSpans(spans, from, end), into);
          const head = joinSpans(sliceSpans(spans, 0, from), from, m.spans, m.text.length);
          write(target, was.slice(0, from) + m.text + was.slice(end), joinSpans(head, from + m.text.length, sliceSpans(spans, end, was.length), was.length - end));
          wrote = true;
          if (!p.keys.synopsis) {
            drop(p.told);
            continue;
          }
          p.edits = [];
        }
      }
      // Deleted: it stays deleted, what was written is in the list.
      const ids: string[] = [];
      const tell = (field: string, text: string) => {
        if (!text.trim()) return;
        const { id: own, state: _s, ...rec } = deletedRecord({ ...place, field }, { type: p.type, scene: p.scene }, text, valueHash(text), at);
        let id = own;
        for (let n = 0; n < 50 && doc.getMap('cgone').has(id) && p.told.includes(id); n++) id = conflictId([id, 'again']);
        ids.push(id);
        set([id, stableStringify(rec)]);
      };
      const all = merged(p.edits[0]?.base ?? '', p.edits[0]?.baseFm ?? []);
      if (p.edits.some((e) => e.wrote)) tell('text', all.text);
      if (p.keys.synopsis?.now) tell('synopsis', p.keys.synopsis.now);
      drop(p.told.filter((id) => !ids.includes(id)));
      told.set(p.id, { ...p, told: ids });
    }
    engine.addRecords(records);
    return wrote || records.size > 0;
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    try {
      look(tr);
    } catch (err) {
      // Never in the way of applying the other device's edits.
      console.error('paragraphs: an edit of a deleted paragraph was not read', err);
    }
  });
  return { settle, lost, gone };
}
