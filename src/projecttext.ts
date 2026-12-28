/**
 * A project as JSON, over and over while it is being written (#825, D-271): only what changed since the last time is
 * put into text again – one paragraph, not the whole script and its pictures. The result is the same to the letter as
 * `JSON.stringify(project)`.
 *
 * Nothing is assumed about who changed what: every value is compared with the one the kept text was made of (texts by
 * their content, an unchanged picture costs nothing), so an object changed in place is seen as well.
 */
import { BIG_TEXT, breathOver } from './bigtext';

/** A value and its JSON; undefined JSON = left out (`undefined`, a function – as JSON.stringify does). */
interface Text {
  /** What it was made of when it is no object; a value no other equals = never taken for unchanged. */
  v: unknown;
  /** An array's or object's parts, `keys` with an object. */
  kids?: Text[];
  keys?: string[];
  json: string | undefined;
}

const NEVER = Symbol('never');
/** An object JSON.stringify only goes through: no `toJSON`, no boxed value. */
const plain = (v: object): boolean => {
  const p = Object.getPrototypeOf(v) as unknown;
  return (p === Object.prototype || p === null) && typeof (v as { toJSON?: unknown }).toJSON !== 'function';
};

function textOf(v: unknown, was: Text | undefined): Text {
  if (typeof v !== 'object' || v === null) {
    if (was && !was.kids && Object.is(was.v, v)) return was;
    return { v, json: JSON.stringify(v) };
  }
  if (Array.isArray(v)) {
    const old = was?.kids && !was.keys ? was.kids : undefined;
    let same = old?.length === v.length && was!.json !== undefined; // (parts only gathered by `moved` have no text yet)
    const kids = new Array<Text>(v.length);
    for (let i = 0; i < v.length; i++) {
      kids[i] = textOf(v[i], old?.[i]);
      if (kids[i] !== old?.[i]) same = false;
    }
    if (same) return was!;
    let json = '[';
    for (let i = 0; i < kids.length; i++) json += (i ? ',' : '') + (kids[i].json ?? 'null');
    return { v: NEVER, kids, json: json + ']' };
  }
  if (!plain(v)) return { v: NEVER, json: JSON.stringify(v) };
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  const old = was?.keys ? was : undefined;
  let same = old?.keys!.length === keys.length;
  const kids = new Array<Text>(keys.length);
  for (let i = 0; i < keys.length; i++) {
    // (The same place in the object nearly always; after a key more or less the texts there are made again.)
    kids[i] = textOf(o[keys[i]], old?.keys![i] === keys[i] ? old.kids![i] : undefined);
    if (kids[i] !== old?.kids![i]) same = false;
  }
  if (same) return was!;
  let json = '{';
  for (let i = 0; i < keys.length; i++) if (kids[i].json !== undefined) json += `${json.length > 1 ? ',' : ''}${JSON.stringify(keys[i])}:${kids[i].json}`;
  return { v: NEVER, kids, keys, json: json + '}' };
}

/** An inserted or removed paragraph moves the ones after it: they are looked for by their id, not by their place. */
function moved(list: unknown, was: Text | undefined): Text | undefined {
  if (!Array.isArray(list) || !was?.kids || was.keys || was.kids.length === list.length) return was;
  const idAt = (t: Text) => {
    const i = t.keys?.indexOf('id') ?? -1;
    return i < 0 ? undefined : t.kids![i].v;
  };
  const by = new Map(was.kids.map((t) => [idAt(t), t]));
  return { v: NEVER, json: undefined, kids: list.map((x) => by.get((x as { id?: unknown } | null)?.id) ?? { v: NEVER, json: undefined }) };
}

let last: Text | undefined;

/** `JSON.stringify(project)`, the parts that did not change since the last call taken as they are. */
export function projectJson(project: object): string {
  const at = last?.keys?.indexOf('blocks') ?? -1;
  if (at >= 0) {
    const was = last!.kids![at];
    const now = moved((project as { blocks?: unknown }).blocks, was);
    if (now !== was) last = { ...last!, kids: last!.kids!.map((k, i) => (i === at ? now! : k)) };
  }
  last = textOf(project, last);
  return last.json!;
}

/** Two JSON values equal whatever the order of their keys (both read by JSON.parse). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The text without its only `"rev":{…}`; null = not told without reading it whole. */
function withoutRev(text: string): string | null {
  const at = text.indexOf('"rev":{');
  if (at < 0 || text.indexOf('"rev":{', at + 1) >= 0) return null;
  // (It has a part of its own, `anc`; a brace may be in a name.)
  for (let end = at, i = 0; i < 4; i++) {
    end = text.indexOf('}', end) + 1;
    if (!end) return null;
    try {
      JSON.parse(text.slice(at + 6, end));
      return text.slice(0, at) + text.slice(end);
    } catch {
      /* not its end */
    }
  }
  return null;
}

/**
 * Two contents hold the same project apart from the revision stamp – as `sameExceptRev` says of what they are read to.
 * Big ones are nearly always told apart without being read (after every stretch of writing their lengths differ).
 */
export async function sameContentExceptRev(a: string, b: string): Promise<boolean> {
  if (Math.max(a.length, b.length) > BIG_TEXT) {
    const ra = withoutRev(a);
    const rb = withoutRev(b);
    if (ra !== null && rb !== null) {
      if (ra === rb) return true;
      // The same values in another order would have the same length.
      if (ra.length !== rb.length) return false;
    }
  }
  const x = JSON.parse(a) as object;
  await breathOver(a);
  const y = JSON.parse(b) as object;
  await breathOver(b);
  return sameJson({ ...x, rev: null }, { ...y, rev: null });
}
