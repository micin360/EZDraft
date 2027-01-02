/**
 * What a version of a project on Google Drive is made from (#641, D-230) – pure logic, no I/O.
 *
 * Drive has no conditional write: two devices saving at once overwrite each other. Every upload therefore
 * carries marks in the file's `appProperties` (set by the same request as the content):
 *   aidraftH        the write whose content the file holds: `<writer>.<n>.<content id>`
 *   aidraftS0…2     the writes contained in it, last writer first: `<writer>.<n>.<3 characters of the id>,…`
 *   aidraftW_<w>    each writer's own last write: `<n>.<content id>.<size>.<ids of the versions it was made from>`
 * Drive keeps the properties a write doesn't name, so the mark of an overwritten writer stays: a writer's
 * last write that the content doesn't contain was overwritten – seen by the overwriter in the answer to its
 * own upload, by anybody else at the next reading.
 *
 * A writer is a random id of the installation mixed with the account (never a name). `n` only grows, and a
 * writer's later write contains its earlier ones.
 */
import { sha256 } from '../cloud/sha256';
import { BIG_TEXT, utf8Of } from '../bigtext';
import { valueHash } from '../conflicts';

/** The last write of each writer contained in a version (the last writer first). */
export type Seen = Record<string, { n: number; h: string }>;
/** A version known on this device: its content's id, the writes it contains, the versions it was made from (newest first). */
export interface Line {
  h: string;
  seen: Seen;
  anc: string[];
  /** Its content wasn't what the file's marks said (or there were none): only its id tells where it went, never `seen`. */
  raw?: boolean;
}
/** A writer's own last write as marked on the file. */
export interface Slot {
  w: string;
  n: number;
  h: string;
  size: number;
  anc: string[];
}
export interface Marks {
  head: { w: string; n: number; h: string } | null;
  seen: Seen;
  slots: Slot[];
}
/**
 * What the content on Drive is made from. `trusted` false = the content isn't what the marks say (written by
 * something else – a file uploaded by hand, also an earlier version put back on purpose): nothing can be told.
 */
export interface Lineage extends Line {
  trusted: boolean;
  /** Writers whose own mark is on the file: one missing in `seen` was overwritten, not forgotten. */
  marked: string[];
}

const HEAD = 'aidraftH';
const SEEN = 'aidraftS';
const SLOT = 'aidraftW_';
const SEEN_PROPS = 3;
/** Drive: key and value together at most 124 bytes (UTF-8; everything here is ASCII). */
const PROP_MAX = 124;
/** Writers kept on a file (Drive allows 30 properties per app and file); the ones not writing for longest go first. */
export const MAX_WRITERS = 16;
/** Ids of earlier versions named with a write. */
export const MAX_ANC = 10;

const W_RE = /^d[0-9a-z]{6}$/;
const H_RE = /^[A-Za-z0-9_-]{8}$/;
const num = (s: string): number => (/^[0-9a-z]{1,8}$/.test(s) ? parseInt(s, 36) : NaN);

/** The id of a content: the first 48 bits of its SHA-256 (8 characters). */
export async function contentId(content: string): Promise<string> {
  const data = content.length > BIG_TEXT ? await utf8Of(content) : new TextEncoder().encode(content);
  let bytes: number[];
  if (typeof crypto !== 'undefined' && crypto.subtle) bytes = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)).subarray(0, 6)];
  else bytes = (sha256(data).slice(0, 12).match(/../g) ?? []).map((x) => parseInt(x, 16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

/** This device's writer for an account; `role` tells apart writes that aren't of the device's line of saves. */
export function writerId(device: string, uid: string, role = ''): string {
  return 'd' + valueHash(`${device}|${uid}|${role}`).padStart(6, '0').slice(-6);
}

/** The writes of all, a writer's later one winning; the order of the first ones kept. */
export function joinSeen(...all: (Seen | undefined)[]): Seen {
  const out: Seen = {};
  for (const s of all) for (const [w, x] of Object.entries(s ?? {})) if (!out[w] || x.n > out[w].n) out[w] = { n: x.n, h: x.h.slice(0, 3) };
  return out;
}

/** The write is contained. */
export function covers(seen: Seen, w: string, n: number, h: string): boolean {
  const s = seen[w];
  return !!s && (s.n > n || (s.n === n && s.h.slice(0, 3) === h.slice(0, 3)));
}

function readSeen(s: string): Seen {
  const out: Seen = {};
  for (const part of s.split(',')) {
    const [w, n, h] = part.split('.');
    if (W_RE.test(w ?? '') && Number.isFinite(num(n ?? '')) && /^[A-Za-z0-9_-]{3}$/.test(h ?? '') && !out[w]) out[w] = { n: num(n), h };
  }
  return out;
}

/** The marks of a file; anything unreadable is left out (properties are never trusted as they are). */
export function parseMarks(props: Record<string, string> | undefined): Marks {
  const p = props ?? {};
  const str = (k: string) => (typeof p[k] === 'string' ? p[k] : '');
  const [w, n, h] = str(HEAD).split('.');
  const head = W_RE.test(w ?? '') && Number.isFinite(num(n ?? '')) && H_RE.test(h ?? '') ? { w, n: num(n), h } : null;
  let s = '';
  for (let i = 0; i < SEEN_PROPS; i++) s += str(SEEN + i);
  const slots: Slot[] = [];
  for (const k of Object.keys(p)) {
    if (!k.startsWith(SLOT) || !W_RE.test(k.slice(SLOT.length))) continue;
    const [sn, sh, size, anc] = str(k).split('.');
    if (!Number.isFinite(num(sn ?? '')) || !H_RE.test(sh ?? '')) continue;
    slots.push({ w: k.slice(SLOT.length), n: num(sn), h: sh, size: Number.isFinite(num(size ?? '')) ? num(size) : 0, anc: (anc ?? '').match(/.{8}/g)?.filter((x) => H_RE.test(x)) ?? [] });
  }
  const seen = readSeen(s);
  if (head) return { head, seen: joinSeen(seen, { [head.w]: { n: head.n, h: head.h } }), slots };
  return { head, seen, slots };
}

/** The properties of a write (null = removed): `write` by `w`, containing `seen` (without itself). */
export function writeMarks(before: Marks, w: string, write: Line & { n: number; size: number }): Record<string, string | null> {
  const seen = Object.entries(joinSeen({ [w]: { n: write.n, h: write.h } }, write.seen)).slice(0, MAX_WRITERS);
  const kept = new Set(seen.map(([x]) => x));
  const props: Record<string, string | null> = { [HEAD]: `${w}.${write.n.toString(36)}.${write.h}` };
  let s = seen.map(([x, y]) => `${x}.${y.n.toString(36)}.${y.h.slice(0, 3)}`).join(',');
  const room = PROP_MAX - SEEN.length - 1;
  for (let i = 0; i < SEEN_PROPS; i++) {
    props[SEEN + i] = s ? s.slice(0, room) : null;
    s = s.slice(room);
  }
  const key = SLOT + w;
  let v = `${write.n.toString(36)}.${write.h}.${write.size.toString(36)}.`;
  for (const a of write.anc.filter((x) => x !== write.h).slice(0, MAX_ANC)) if (key.length + v.length + a.length <= PROP_MAX) v += a;
  props[key] = v;
  // Contained writers beyond the limit: their marks go (an overwritten one's never).
  for (const x of before.slots) if (x.w !== w && !kept.has(x.w) && covers(write.seen, x.w, x.n, x.h)) props[SLOT + x.w] = null;
  return props;
}

/** What the content with the id `h` on a file with these marks is made from. */
export function lineageOf(m: Marks, h: string): Lineage {
  const marked = m.slots.map((x) => x.w);
  if (m.head?.h === h) return { h, seen: m.seen, anc: m.slots.find((s) => s.h === h)?.anc ?? [], trusted: true, marked };
  return { h, seen: m.seen, anc: [], trusted: false, raw: true, marked };
}

/** The version is named: it is this content or one of those it says it was made from. */
export const named = (l: Lineage, h: string): boolean => h === l.h || l.anc.includes(h);

/**
 * The version `x` is one of those `l` was made from (or that one itself). What can't be known counts as
 * contained: a content the marks don't describe (`trusted` false), a version from before the marks (`raw`). `own` = this device's writer.
 */
export function contains(l: Lineage, x: Line, own = ''): boolean {
  if (!l.trusted || x.raw || named(l, x.h)) return true;
  // A writer dropped from a full list hasn't written for 16 others: long contained. Never said of this device's
  // own writes, nor of a writer whose mark is still there (a contained one's goes with it).
  const full = Object.keys(l.seen).length >= MAX_WRITERS;
  return Object.entries(x.seen).every(([w, s]) => covers(l.seen, w, s.n, s.h) || (full && !l.seen[w] && w !== own && !l.marked.includes(w)));
}

/**
 * Overwritten writes: marked on the file, not contained in `have` (what the version on hand contains), not one of
 * the versions `made` it was made from, nor `lost` (looked for in vain). One another of them was made from is left
 * out (it comes with it).
 */
export function overwritten(m: Marks, have: Seen, made: Iterable<string> = [], lost: Iterable<string> = []): Slot[] {
  const ids = new Set([...made, ...lost]);
  const out = m.slots.filter((s) => !covers(have, s.w, s.n, s.h) && !ids.has(s.h));
  return out.filter((s) => !out.some((o) => o !== s && o.anc.includes(s.h) && !s.anc.includes(o.h)));
}

/** The marked writes that come with `s`: itself and those it was made from (all brought back by one merge of it). */
export function comesWith(m: Marks, s: Slot): Seen {
  const got = [s];
  for (const x of got) got.push(...m.slots.filter((o) => x.anc.includes(o.h) && !got.includes(o)));
  return joinSeen(...got.map((x) => ({ [x.w]: { n: x.n, h: x.h } })));
}

/** The number of a writer's next write: above every one it is known to have started. */
export function nextN(w: string, m: Marks, ...seen: (Seen | undefined)[]): number {
  return 1 + Math.max(0, m.seen[w]?.n ?? 0, m.head?.w === w ? m.head.n : 0, m.slots.find((s) => s.w === w)?.n ?? 0, ...seen.map((s) => s?.[w]?.n ?? 0));
}

/** A row's record of its line (kept in `info`); null = none or unreadable. */
export function readLine(info: unknown): (Line & { plus?: Seen; rev?: string }) | null {
  const x = info as { raw?: unknown; h?: unknown; seen?: unknown; anc?: unknown; plus?: unknown; rev?: unknown } | null | undefined;
  if (!x || typeof x.h !== 'string' || !x.seen || typeof x.seen !== 'object' || !Array.isArray(x.anc)) return null;
  return { h: x.h, seen: x.seen as Seen, anc: x.anc.filter((a): a is string => typeof a === 'string'), ...(x.raw === true ? { raw: true } : {}), ...(x.plus ? { plus: x.plus as Seen } : {}), ...(typeof x.rev === 'string' && x.rev ? { rev: x.rev } : {}) };
}
