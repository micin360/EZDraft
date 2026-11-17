/**
 * Real-time sync engine on top of Yjs (CRDT).
 *
 * Document layout:
 *  - `blocks`: Y.Array of Y.Map { id, type, text: Y.Text, synopsis, color } – the script itself;
 *    text is merged character by character, so two people can type in the same line.
 *  - `f`: shared settings (meta, plot lines, page size, note tags, revision list, scene lock flag)
 *  - `beats`, `acts`, `lanes`, `notes`, `revmarks`, `scenenums`, …: one JSON value per item (last writer wins per item)
 *
 * The editor DOM stays the source of truth locally. A "shadow" copy remembers what was last
 * synchronised, so a local push only sends what the writer actually changed and never reverts
 * a collaborator's edit that has not been shown yet.
 */
import * as Y from 'yjs';
import { Block, ElementType, ELEMENT_ORDER, normalizeBoard, Project, ShootingSchedule, StripItem } from '../types';
import { textDiff } from '../revisions';

export const LOCAL_ORIGIN = { local: true };
export const REMOTE_ORIGIN = { remote: true };

const COLLECTIONS = ['beats', 'acts', 'lanes', 'notes', 'revmarks', 'scenenums', 'bible', 'blinks', 'sdays', 'strips', 'budget'] as const;

function blockToMap(b: Block): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set('id', b.id);
  m.set('type', b.type);
  m.set('text', new Y.Text(b.text));
  if (b.synopsis) m.set('synopsis', b.synopsis);
  if (b.color) m.set('color', b.color);
  return m;
}

function mapToBlock(m: Y.Map<unknown>): Block {
  const t = m.get('type') as ElementType;
  const b: Block = {
    id: String(m.get('id') ?? ''),
    type: ELEMENT_ORDER.includes(t) ? t : 'action',
    text: (m.get('text') as Y.Text | undefined)?.toString() ?? '',
  };
  const syn = m.get('synopsis');
  const col = m.get('color');
  if (typeof syn === 'string' && syn) b.synopsis = syn;
  if (typeof col === 'string' && col) b.color = col;
  return b;
}

/**
 * JSON with sorted object keys: the same data always gives the same string on every client,
 * otherwise peers would keep "correcting" each other with identical content.
 */
export function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.keys(val as Record<string, unknown>)
            .sort()
            .filter((k) => (val as Record<string, unknown>)[k] !== undefined)
            .map((k) => [k, (val as Record<string, unknown>)[k]]),
        )
      : val,
  );
}

/** Flattens the non-script project data into "collection/key" -> JSON entries. */
export function projectEntries(p: Project): Map<string, string> {
  const e = new Map<string, string>();
  const s = stableStringify;
  const { marks, ...revRest } = p.revisions;
  e.set('f/meta', s(p.meta));
  e.set('f/plotLines', s(p.plotLines));
  e.set('f/pageSize', s(p.pageSize));
  e.set('f/noteTags', s(p.noteTags));
  e.set('f/rev', s(revRest));
  e.set('f/lock', s(p.sceneLock.locked));
  // Beat Board: every beat, act and lane is its own item (beats are positioned by start / lane).
  for (const b of p.beatBoard.beats) e.set(`beats/${b.id}`, s(b));
  p.beatBoard.acts.forEach((a, i) => e.set(`acts/${a.id}`, s({ ...a, o: i })));
  p.beatBoard.lanes.forEach((l, i) => e.set(`lanes/${l.id}`, s({ ...l, o: i })));
  for (const n of p.notes) e.set(`notes/${n.id}`, s(n));
  for (const [id, m] of Object.entries(marks)) e.set(`revmarks/${id}`, s(m));
  for (const [id, n] of Object.entries(p.sceneLock.numbers)) e.set(`scenenums/${id}`, s(n));
  p.bible.entities.forEach((x, i) => e.set(`bible/${x.id}`, s({ ...x, o: i })));
  for (const l of p.bible.links) e.set(`blinks/${l.id}`, s(l));
  e.set('f/budgetCur', s(p.budget.currency));
  p.budget.items.forEach((x, i) => e.set(`budget/${x.id}`, s({ ...x, o: i })));
  // Schedule: days and strips are separate items (strip = its day + position), so two people
  // moving different strips at the same time never overwrite each other.
  p.schedule.days.forEach((d, i) => {
    e.set(`sdays/${d.id}`, s({ id: d.id, date: d.date, title: d.title, callTime: d.callTime, notes: d.notes, o: i }));
    d.items.forEach((it, j) => {
      const { rank, ...rest } = it;
      e.set(`strips/${it.id}`, s({ ...rest, day: d.id, o: rank ?? j + 1 }));
    });
  });
  return e;
}

type DayEntry = { id: string; date: string; title: string; callTime?: string; notes?: string; o?: number };

function readSchedule(days: DayEntry[], strips: (StripItem & { day: string; o?: number })[]): ShootingSchedule {
  const byOrder = (a: { o?: number; id: string }, b: { o?: number; id: string }) => (a.o ?? 0) - (b.o ?? 0) || (a.id < b.id ? -1 : 1);
  const seen = new Set<string>();
  return {
    days: days.sort(byOrder).map((d) => ({
      id: d.id,
      date: d.date ?? '',
      title: d.title ?? '',
      callTime: d.callTime ?? '',
      notes: d.notes ?? '',
      items: strips
        .filter((x) => x.day === d.id)
        .sort(byOrder)
        .map(({ day: _d, o, ...it }) => ({ ...it, rank: o }) as StripItem)
        // the same scene moved into two days by two people at once: keep it once
        .filter((it) => !it.sceneId || (!seen.has(it.sceneId) && !!seen.add(it.sceneId))),
    })),
  };
}

function splitKey(k: string): [string, string] {
  const i = k.indexOf('/');
  return [k.slice(0, i), k.slice(i + 1)];
}

export class SyncEngine {
  readonly doc = new Y.Doc();
  private shadowText = new Map<string, string>();
  private shadowOrder = '';
  private shadowIds = new Set<string>();
  private shadowKV = new Map<string, string>();

  get blocks(): Y.Array<Y.Map<unknown>> {
    return this.doc.getArray<Y.Map<unknown>>('blocks');
  }

  private map(name: string): Y.Map<string> {
    return this.doc.getMap<string>(name);
  }

  /** Fills an empty document from a local project (creating a cloud project / hosting a session). */
  seed(p: Project) {
    this.doc.transact(() => {
      this.blocks.push(p.blocks.map(blockToMap));
      for (const [k, v] of projectEntries(p)) {
        const [col, key] = splitKey(k);
        this.map(col).set(key, v);
      }
    }, LOCAL_ORIGIN);
    this.read(p);
  }

  isEmpty(): boolean {
    return this.blocks.length === 0;
  }

  /** Builds the project from the shared document and marks it as synchronised. */
  read(base: Project): Project {
    this.dedupe();
    const blocks = this.blocks.toArray().map(mapToBlock);
    this.shadowText = new Map(blocks.map((b) => [b.id, b.text]));
    this.shadowIds = new Set(blocks.map((b) => b.id));
    this.shadowOrder = blocks.map((b) => b.id).join('\n');

    const kv = new Map<string, string>();
    const f = this.map('f');
    for (const [k, v] of f.entries()) kv.set(`f/${k}`, v);
    for (const col of COLLECTIONS) for (const [k, v] of this.map(col).entries()) kv.set(`${col}/${k}`, v);
    this.shadowKV = kv;

    const get = <T>(k: string, d: T): T => {
      const v = kv.get(k);
      if (v === undefined) return d;
      try {
        return JSON.parse(v) as T;
      } catch {
        return d;
      }
    };
    const items = <T>(col: string): T[] =>
      [...kv.entries()].filter(([k]) => k.startsWith(col + '/')).map(([, v]) => JSON.parse(v) as T);

    const ordered = <T extends { id: string; o?: number }>(col: string) =>
      items<T>(col)
        .sort((a, b) => (a.o ?? 0) - (b.o ?? 0) || (a.id < b.id ? -1 : 1))
        .map(({ o: _o, ...x }) => x);
    const acts = ordered<Project['beatBoard']['acts'][number] & { o?: number }>('acts');
    const lanes = ordered<Project['beatBoard']['lanes'][number] & { o?: number }>('lanes');
    const beats = items<Project['beatBoard']['beats'][number]>('beats').sort((a, b) => (a.start ?? 0) - (b.start ?? 0) || (a.id < b.id ? -1 : 1));
    // Old documents (freeform canvas, no acts / lanes) are converted the same way on every client.
    const beatBoard = normalizeBoard({ acts: acts.length ? acts : undefined, lanes: lanes.length ? lanes : undefined, beats, view: base.beatBoard.view });
    const marks: Project['revisions']['marks'] = {};
    for (const [k, v] of kv) if (k.startsWith('revmarks/')) marks[k.slice(9)] = JSON.parse(v);
    const numbers: Record<string, string> = {};
    for (const [k, v] of kv) if (k.startsWith('scenenums/')) numbers[k.slice(10)] = JSON.parse(v);
    const rev = get<Omit<Project['revisions'], 'marks'>>('f/rev', { active: false, current: null, list: [] });

    return {
      ...base,
      blocks: blocks.length ? blocks : base.blocks,
      meta: get('f/meta', base.meta),
      plotLines: get('f/plotLines', base.plotLines),
      pageSize: get('f/pageSize', base.pageSize),
      noteTags: get('f/noteTags', base.noteTags),
      notes: items<Project['notes'][number]>('notes'),
      beatBoard,
      revisions: { ...rev, marks },
      sceneLock: { locked: get('f/lock', false), numbers },
      bible: {
        entities: items<Project['bible']['entities'][number] & { o?: number }>('bible')
          .sort((a, b) => (a.o ?? 0) - (b.o ?? 0))
          .map(({ o: _o, ...x }) => x),
        links: items<Project['bible']['links'][number]>('blinks'),
      },
      budget: {
        currency: get('f/budgetCur', base.budget.currency),
        items: items<Project['budget']['items'][number] & { o?: number }>('budget')
          .sort((a, b) => (a.o ?? 0) - (b.o ?? 0) || (a.id < b.id ? -1 : 1))
          .map(({ o: _o, ...x }) => x),
      },
      schedule: readSchedule(
        items<DayEntry>('sdays'),
        items<StripItem & { day: string; o?: number }>('strips'),
      ),
    };
  }

  /**
   * Two documents seeded independently with the same content (e.g. two windows hosting the same
   * room) merge into duplicated elements. Keep the first occurrence of every element id.
   */
  private dedupe() {
    const arr = this.blocks;
    const seen = new Set<string>();
    const dup: number[] = [];
    arr.toArray().forEach((m, i) => {
      const id = String(m.get('id'));
      if (seen.has(id)) dup.push(i);
      else seen.add(id);
    });
    if (!dup.length) return;
    this.doc.transact(() => {
      for (const i of dup.reverse()) arr.delete(i, 1);
    }, LOCAL_ORIGIN);
  }

  /** Pushes local script edits (call synchronously on every editor change). */
  pushBlocks(dom: Block[]) {
    const arr = this.blocks;
    this.doc.transact(() => {
      const order = dom.map((b) => b.id).join('\n');
      if (order !== this.shadowOrder) this.pushStructure(dom);
      const byId = new Map<string, Y.Map<unknown>>();
      for (const m of arr.toArray()) byId.set(String(m.get('id')), m);
      for (const b of dom) {
        const m = byId.get(b.id);
        if (!m) continue;
        if (m.get('type') !== b.type) m.set('type', b.type);
        if ((m.get('synopsis') ?? '') !== (b.synopsis ?? '')) b.synopsis ? m.set('synopsis', b.synopsis) : m.delete('synopsis');
        if ((m.get('color') ?? '') !== (b.color ?? '')) b.color ? m.set('color', b.color) : m.delete('color');
        const shadow = this.shadowText.get(b.id);
        if (shadow === undefined || shadow === b.text) continue;
        const yt = m.get('text') as Y.Text;
        applyLocalEdit(yt, shadow, b.text);
        this.shadowText.set(b.id, yt.toString());
      }
    }, LOCAL_ORIGIN);
  }

  private pushStructure(dom: Block[]) {
    const arr = this.blocks;
    const domIds = new Set(dom.map((b) => b.id));
    // 1. elements deleted locally (known before, gone now)
    for (let i = arr.length - 1; i >= 0; i--) {
      const id = String(arr.get(i).get('id'));
      if (!domIds.has(id) && this.shadowIds.has(id)) arr.delete(i, 1);
    }
    // 2. new local elements are inserted after their predecessor; moved ones are re-inserted
    const indexOf = (id: string) => {
      for (let i = 0; i < arr.length; i++) if (arr.get(i).get('id') === id) return i;
      return -1;
    };
    let prev = -1;
    for (const b of dom) {
      let idx = indexOf(b.id);
      if (idx === -1) {
        arr.insert(prev + 1, [blockToMap(b)]);
        idx = prev + 1;
        this.shadowText.set(b.id, b.text);
      } else if (idx <= prev) {
        const cur = mapToBlock(arr.get(idx));
        arr.delete(idx, 1);
        prev--;
        arr.insert(prev + 1, [blockToMap({ ...cur, type: b.type })]);
        idx = prev + 1;
      }
      prev = idx;
    }
    this.shadowIds = new Set(dom.map((b) => b.id));
    this.shadowOrder = dom.map((b) => b.id).join('\n');
  }

  /** Pushes local changes of everything except the script text (board, notes, revisions …). */
  pushData(p: Project) {
    const cur = projectEntries(p);
    this.doc.transact(() => {
      for (const [k, v] of cur) {
        if (this.shadowKV.get(k) === v) continue;
        const [col, key] = splitKey(k);
        this.map(col).set(key, v);
        this.shadowKV.set(k, v);
      }
      for (const k of [...this.shadowKV.keys()]) {
        if (cur.has(k)) continue;
        const [col, key] = splitKey(k);
        this.map(col).delete(key);
        this.shadowKV.delete(k);
      }
    }, LOCAL_ORIGIN);
  }
}

/**
 * Applies the local change shadow -> local onto the shared text. If a collaborator edited the
 * same line meanwhile (shared text != shadow), positions are shifted past their edit.
 */
export function applyLocalEdit(yt: Y.Text, shadow: string, local: string) {
  const L = textDiff(shadow, local);
  const shared = yt.toString();
  let p = L.p;
  let end = L.oldEnd;
  if (shared !== shadow) {
    // R = what collaborators changed since our last sync (in shadow coordinates).
    const R = textDiff(shadow, shared);
    const delta = shared.length - shadow.length;
    // Text after R's change moves by delta; a start inside / at R's change goes after it,
    // an end exactly at R's start stays before it (so we never delete their insertion).
    const mapStart = (x: number) => (x < R.p ? x : x >= R.oldEnd ? x + delta : R.newEnd);
    const mapEnd = (x: number) => (x <= R.p ? x : x >= R.oldEnd ? x + delta : R.newEnd);
    p = mapStart(p);
    end = Math.max(p, mapEnd(end));
  }
  if (end > p) yt.delete(p, end - p);
  const ins = local.slice(L.p, L.newEnd);
  if (ins) yt.insert(p, ins);
}
