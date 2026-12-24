/**
 * A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200).
 * The script is a shared text: characters written at once merge. But a paragraph that is deleted takes the characters
 * nobody had seen with it, and a move (in the script, to the stash, to an alternate, joined to its neighbour) is a
 * deletion and a copy made without them.
 *
 * The device that wrote the edit handles it – only it has the text (the others get it without content):
 * - The deletion says what it knew: an update lists every deleted character its writer had. Characters of this device
 *   not in that list were not seen (`applyIncoming` keeps the update for it).
 * - The text the edit started from is kept on the device (`t…` rows of `Ancestors`, one per series of edits).
 * - On the engine's next read: the edit is merged into the paragraph's copy (three-way, as a file merge); a paragraph
 *   really deleted stays deleted and its text goes into the conflict list (as D-063 for files).
 * The same for an edit written here into a paragraph whose deletion is not read yet, and for a paragraph deleted here
 * over a collaborator's edit not read yet.
 */
import * as Y from 'yjs';
import type { Ancestors } from './overwrites';
import { conflictRecord } from './overwrites';
import { mergeMarked } from '../local/mergetext';
import { shiftMany, type Span } from '../textmarks';
import { deletedRecord, valueHash } from '../conflicts';
import { stableStringify, type SyncEngine } from './engine';

const incoming = new WeakMap<Y.Doc, Uint8Array>();
/** `Y.applyUpdate` that lets the watchers see the update itself (what its deletions knew). */
export function applyIncoming(doc: Y.Doc, update: Uint8Array, origin: unknown) {
  incoming.set(doc, update);
  try {
    Y.applyUpdate(doc, update, origin);
  } finally {
    incoming.delete(doc);
  }
}

/** Text kept at most once in this time while a paragraph is written (a series of edits). */
const SERIES_MS = 60_000;

/** An edit of a paragraph that went away. */
interface LostEdit {
  id: string;
  /** The text the edit started from; undefined = not known. */
  base: string | undefined;
  text: string;
  /** The paragraph in words, for the record. */
  type: string;
  scene: string;
  synopsis?: { was: string; now: string };
  setType?: { was: string; now: string };
  setColor?: { was: string; now: string };
  /** Characters were only taken away here: told by the text alone. */
  onlyShorter?: boolean;
  /** Paragraphs changed in the same step (it may have been joined to one of them). */
  changed: Set<string>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const lastOf = (it: Y.Item | undefined): unknown => {
  if (!it || it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
};

export function watchParagraphs(engine: SyncEngine, anc: Ancestors, origins: readonly unknown[]) {
  const doc = engine.doc;
  const pending = new Map<string, LostEdit>();
  /** Paragraphs whose text another device swapped for an alternate: the edit belongs to the version put away. */
  const swapped = new Map<string, { alt: string; base: string; text: string; from: Y.ID; map: Y.Map<unknown> }>();
  /** The last text kept of a paragraph (by its map): when, and whether another device changed it since. */
  const kept = new Map<string, number>();
  const mapKey = (m: Y.Map<unknown>) => (m._item ? `${m._item.id.client}:${m._item.id.clock}` : '');
  const items = (t: Y.AbstractType<unknown>): Y.Item[] => {
    const out: Y.Item[] = [];
    for (let it = t._start; it; it = it.right) out.push(it);
    return out;
  };
  const chars = (it: Y.Item): string => (it.content instanceof Y.ContentString ? it.content.str : '');

  /** The text of a shared text before the transaction (its content is dropped only after this). */
  const textBefore = (yt: Y.Text, tr: Y.Transaction): string =>
    items(yt as unknown as Y.AbstractType<unknown>)
      .filter((it) => it.id.clock < (tr.beforeState.get(it.id.client) ?? 0) && (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)))
      .map(chars)
      .join('');
  /** The key of a deleted paragraph as it was. */
  const field = (m: Y.Map<unknown>, key: string, tr: Y.Transaction): Y.Item | undefined => {
    const it = m._map.get(key);
    return it && (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)) ? it : undefined;
  };
  /** The heading of the scene a paragraph was in. */
  const sceneBefore = (at: Y.Item, tr: Y.Transaction): string => {
    for (let it: Y.Item | null = at.left; it; it = it.left) {
      const m = it.content instanceof Y.ContentType ? it.content.type : null;
      if (!(m instanceof Y.Map) || (it.deleted && !Y.isDeleted(tr.deleteSet, it.id))) continue;
      if (lastOf(field(m as Y.Map<unknown>, 'type', tr)) !== 'scene') continue;
      const yt = lastOf(field(m as Y.Map<unknown>, 'text', tr));
      return yt instanceof Y.Text ? textBefore(yt, tr) : '';
    }
    return '';
  };
  /** The kept text an edit started from: the last one written before `first` (an own character not seen there). */
  const baseRow = (m: Y.Map<unknown>, first: Y.ID | null): { v: string; at: Y.ID } | undefined => {
    const prefix = `t${mapKey(m)}@`;
    let out: { v: string; at: Y.ID } | undefined;
    for (const r of anc.withPrefix(prefix)) {
      const [client, clock] = r.id.slice(prefix.length).split(':').map(Number);
      if (out !== undefined && first && client === first.client && clock > first.clock) break;
      out = { v: str(r.v), at: Y.createID(client, clock) };
    }
    return out;
  };

  const look = (tr: Y.Transaction) => {
    const changed = new Set<string>();
    for (const t of tr.changed.keys()) {
      const m = t instanceof Y.Text ? t.parent : null;
      if (!(m instanceof Y.Map) || m.parent !== engine.blocks) continue;
      const id = str(m.get('id'));
      if (id) changed.add(id);
      const yt = t as Y.Text;
      const k = mapKey(m);
      if (!tr.local) {
        kept.delete(k);
        continue;
      }
      // An own edit: the text before it is kept, once per series.
      const now = Date.now();
      const last = kept.get(k);
      if (m._item?.deleted || (last !== undefined && now - last < SERIES_MS)) continue;
      const v = textBefore(yt, tr);
      const clock = tr.beforeState.get(doc.clientID) ?? 0;
      anc.keep([{ id: `t${k}@${doc.clientID}:${clock}`, k: `text/${id}`, v }]);
      kept.set(k, now);
    }
    if (tr.local) {
      for (const e of pending.values()) for (const x of changed) e.changed.add(x);
      return;
    }
    if (!origins.includes(tr.origin)) return;
    const update = incoming.get(doc);
    let known: Map<number, { clock: number; len: number }[]> | null = null;
    const saw = (it: Y.Item): boolean => {
      if (!known) {
        known = new Map();
        if (update) for (const [c, list] of Y.decodeUpdate(update).ds.clients) known.set(c, list);
      }
      return (known.get(it.id.client) ?? []).some((d) => it.id.clock >= d.clock && it.id.clock < d.clock + d.len);
    };
    if (!update) return;
    lookSwapped(tr);
    const mine = (it: Y.Item | undefined): it is Y.Item => !!it && anc.isMine(`${it.id.client}:${it.id.clock}`) && !saw(it);
    for (const it of items(engine.blocks as unknown as Y.AbstractType<unknown>)) {
      if (!it.deleted || !Y.isDeleted(tr.deleteSet, it.id) || !(it.content instanceof Y.ContentType) || !(it.content.type instanceof Y.Map)) continue;
      const m = it.content.type as Y.Map<unknown>;
      const id = str(lastOf(field(m, 'id', tr)));
      const yt = lastOf(field(m, 'text', tr));
      if (!id || !(yt instanceof Y.Text)) continue;
      const parts = items(yt as unknown as Y.AbstractType<unknown>);
      const unseen = parts.filter((x) => x.content instanceof Y.ContentString && Y.isDeleted(tr.deleteSet, x.id) && mine(x));
      const text = textBefore(yt, tr);
      const first = unseen.length ? unseen.reduce((a, b) => (b.id.client === a.id.client ? (b.id.clock < a.id.clock ? b : a) : a)).id : null;
      const base = baseRow(m, first)?.v;
      const keyEdit = (key: string) => {
        const x = field(m, key, tr);
        if (!mine(x)) return undefined;
        return { was: x.origin ? str(anc.get(`${x.origin.client}:${x.origin.clock}`)) : '', now: str(lastOf(x)) };
      };
      const [synopsis, setType, setColor] = [keyEdit('synopsis'), keyEdit('type'), keyEdit('color')];
      // Only taken away here (no character of it to tell it by): seen by the text it started from, at its copy.
      const shorter = !unseen.length && base !== undefined && base !== text;
      if (!unseen.length && !shorter && !synopsis && !setType && !setColor) continue;
      const own = unseen.length > 0 || shorter;
      pending.set(id, {
        id,
        base: own ? base : text,
        text,
        type: str(lastOf(field(m, 'type', tr))),
        scene: sceneBefore(it, tr),
        ...(synopsis ? { synopsis } : {}),
        ...(setType ? { setType } : {}),
        ...(setColor ? { setColor } : {}),
        changed: new Set(changed),
        ...(shorter ? { onlyShorter: true } : {}),
      });
    }
  };

  /** The versions put away into alternates by the transaction, by their paragraph. */
  const lookSwapped = (tr: Y.Transaction) => {
    const alts = doc.getMap<string>('alt');
    for (const key of tr.changed.get(alts as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? []) {
      let a: { b?: unknown; text?: unknown } | null = null;
      try {
        a = JSON.parse(alts.get(key ?? '') ?? 'null') as typeof a;
      } catch {
        /* unreadable */
      }
      const m = a && engine.blocks.toArray().find((x) => x instanceof Y.Map && x.get('id') === a!.b);
      const yt = m?.get('text');
      if (!m || !(yt instanceof Y.Text) || !tr.changed.has(yt as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>)) continue;
      const text = textBefore(yt, tr);
      const base = baseRow(m, null);
      if (!base || text === str(a!.text) || text === base.v) continue;
      swapped.set(key!, { alt: key!, base: base.v, text, from: base.at, map: m });
    }
  };
  const settleSwapped = (): boolean => {
    let wrote = false;
    for (const e of swapped.values()) {
      const alts = doc.getMap<string>('alt');
      let a: Record<string, unknown> | null = null;
      try {
        a = JSON.parse(alts.get(e.alt) ?? 'null') as typeof a;
      } catch {
        /* unreadable */
      }
      const yt = e.map.get('text');
      if (!a || !(yt instanceof Y.Text)) continue;
      const was = str(a.text);
      const now = was === e.base ? e.text : mergeMarked(e.base, was, e.text, undefined, { narrow: true }).text;
      if (now === was) continue;
      alts.set(e.alt, stableStringify({ ...a, text: now, ...(Array.isArray(a.fm) ? { fm: shiftMany(a.fm as Span[], was, now) } : {}) }));
      // Its characters do not belong into the version taken in.
      let at = 0;
      const cut: [number, number][] = [];
      for (const it of items(yt as unknown as Y.AbstractType<unknown>)) {
        if (it.deleted || !it.countable) continue;
        if (it.id.client === e.from.client && it.id.clock >= e.from.clock) cut.push([at, it.length]);
        at += it.length;
      }
      for (const [p, n] of cut.reverse()) yt.delete(p, n);
      wrote = true;
    }
    swapped.clear();
    return wrote;
  };

  /** An edit of the paragraph `id` written here whose place in the document is gone (`base` = the text it started from). */
  const lost = (id: string, type: string, scene: string, base: string, text: string) => {
    const had = pending.get(id);
    pending.set(id, { id, type, scene, changed: new Set(), ...had, base: had?.base ?? base, text });
  };

  const write = (yt: Y.Text, was: string, now: string) => {
    let p = 0;
    while (p < was.length && p < now.length && was[p] === now[p]) p++;
    let [a, b] = [was.length, now.length];
    while (a > p && b > p && was[a - 1] === now[b - 1]) {
      a--;
      b--;
    }
    if (a > p) yt.delete(p, a - p);
    if (b > p) yt.insert(p, now.slice(p, b));
  };

  /** Inside a transaction of the engine's read; true = something written. */
  const settle = (): boolean => {
    let wrote = settleSwapped();
    if (!pending.size) return wrote;
    const list = [...pending.values()];
    pending.clear();
    const at = new Date().toISOString();
    const live = new Map<string, Y.Map<unknown>>();
    for (const m of engine.blocks.toArray()) if (m instanceof Y.Map && str(m.get('id'))) live.set(str(m.get('id')), m as Y.Map<unknown>);
    const records = new Map<string, string>();
    const add = ([id, rec]: [string, string]) => records.set(id, rec);
    for (const e of list) {
      const place = { col: 'blocks', item: e.id, field: 'text' };
      /** The edit merged into the paragraph's copy `there`. */
      const merged = (there: string): string => {
        if (e.text === e.base || there === e.text) return there;
        if (there === e.base) return e.text;
        if (e.onlyShorter) return there; // (it may have been seen: the copy has another text)
        const m = mergeMarked(e.base ?? there, there, e.text, undefined, { narrow: true });
        for (const c of m.found) add(conflictRecord({ kind: 'text', place, kept: c.kept, other: c.other }, at));
        // Not known what it started from: both texts, one in the list.
        if (e.base === undefined) add(conflictRecord({ kind: 'value', place, kept: there, other: e.text }, at));
        return e.base === undefined ? there : m.text;
      };
      const copy = live.get(e.id);
      if (copy) {
        const yt = copy.get('text');
        if (yt instanceof Y.Text) {
          const was = yt.toString();
          const now = merged(was);
          if (now !== was) {
            write(yt, was, now);
            wrote = true;
          }
        }
        for (const [key, x] of [['synopsis', e.synopsis], ['type', e.setType], ['color', e.setColor]] as const) {
          const there = str(copy.get(key));
          if (!x || there === x.now) continue;
          if (there === x.was) {
            if (x.now) copy.set(key, x.now);
            else copy.delete(key);
            wrote = true;
          } else add(conflictRecord({ kind: 'value', place: { ...place, field: key }, kept: there, other: x.now }, at));
        }
        continue;
      }
      // Put away into the stash: the same id there.
      const stash = doc.getMap<string>('sblk');
      let x: Record<string, unknown> | null = null;
      try {
        x = JSON.parse(stash.get(e.id) ?? 'null') as Record<string, unknown> | null;
      } catch {
        /* unreadable */
      }
      if (x && typeof x === 'object') {
        const was = str(x.text);
        const now = merged(was);
        const next: Record<string, unknown> = { ...x, text: now };
        if (Array.isArray(x.fm) && now !== was) next.fm = shiftMany(x.fm as Span[], was, now);
        for (const [key, y] of [['synopsis', e.synopsis], ['type', e.setType], ['color', e.setColor]] as const) if (y && str(x[key]) === y.was && y.now) next[key] = y.now;
        if (stableStringify(next) !== stableStringify(x)) {
          stash.set(e.id, stableStringify(next));
          wrote = true;
        }
        continue;
      }
      // Joined to a neighbour: its text is a part of a paragraph changed in the same step.
      if (e.base !== undefined && e.base.trim() && e.text !== e.base) {
        const into = [...e.changed].map((id) => live.get(id)?.get('text')).filter((t): t is Y.Text => t instanceof Y.Text && t.toString().split(e.base!).length === 2);
        if (into.length === 1) {
          const was = into[0].toString();
          write(into[0], was, was.replace(e.base, () => e.text));
          wrote = true;
          continue;
        }
      }
      // Deleted: stays deleted, what was written is in the list.
      const what = { type: e.type, scene: e.scene };
      const tell = (f: string, text: string) => {
        if (!text.trim()) return;
        const { id, state: _s, ...rec } = deletedRecord({ ...place, field: f }, what, text, valueHash(text), at);
        add([id, stableStringify(rec)]);
      };
      if (e.text !== e.base) tell('text', e.onlyShorter ? '' : e.text);
      if (e.synopsis) tell('synopsis', e.synopsis.now);
    }
    engine.addRecords(records);
    return wrote || records.size > 0;
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    try {
      look(tr);
    } catch {
      /* never in the way of applying the other device's edits */
    }
  });
  return { settle, lost };
}
