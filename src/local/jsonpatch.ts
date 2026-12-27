/**
 * What changed between two states of a project (#759, D-256): small enough for localStorage where the whole isn't.
 * Everything here speaks of values as JSON keeps them (`undefined` = not there). Applied to exactly the state it was made
 * from, the result is the other one to the letter (its JSON is the same, the order of keys too).
 */

/**
 * `[0, value]` – instead of it. `[1, {key: change}, gone?, order?]` – an object: its keys changed or added, those gone, and
 * all of them when their order isn't the one that comes out. `[2, start, end, items]` – an array: so many of its first and
 * last items stay, between them the `items`: `[i, n]` = its n items from i, `[i, 0, change]` = its item i changed, `[-1, 0, value]` = a new one.
 */
export type Change = [0, unknown] | [1, Record<string, Change>, string[]?, string[]?] | [2, number, number, Item[]];
type Item = [number, number] | [number, 0, unknown];
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** As JSON writes it, for values that aren't objects. */
const plain = (v: unknown) => (typeof v === 'number' ? (Number.isFinite(v) ? v + 0 : null) : v === undefined ? null : v);
const keysOf = (o: Obj) => Object.keys(o).filter((k) => o[k] !== undefined);

/** The value as it is now, whatever is changed in the original later. Texts are shared – a picture costs nothing. */
export function snapshot(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(snapshot);
  if (!isObj(v)) return plain(v);
  const out: Obj = {};
  for (const k of keysOf(v)) out[k] = snapshot(v[k]);
  return out;
}

/** Its JSON has at least so many characters (about, rather fewer). */
export function atLeast(v: unknown, size: number): boolean {
  let left = size;
  const walk = (x: unknown): boolean => {
    if (Array.isArray(x)) return x.some(walk);
    if (isObj(x)) return keysOf(x).some((k) => ((left -= k.length + 3), walk(x[k])));
    left -= typeof x === 'string' ? x.length + 3 : 2;
    return left <= 0;
  };
  return walk(v);
}

const idOf = (v: unknown) => (isObj(v) && typeof v.id === 'string' ? v.id : null);

/** What makes `b` of `a` (a `snapshot`); null = they are the same. */
export function changeOf(a: unknown, b: unknown): Change | null {
  if (Array.isArray(a) && Array.isArray(b)) return arrays(a, b);
  if (isObj(a) && isObj(b)) return objects(a, b);
  if (typeof b === 'object' && b !== null) return [0, snapshot(b)];
  const v = plain(b);
  return a === v ? null : [0, v];
}

function objects(a: Obj, b: Obj): Change | null {
  const set: Record<string, Change> = {};
  const has = keysOf(b);
  const had = Object.keys(a);
  const own = new Set(has);
  let n = 0;
  for (const k of has) {
    const c = Object.prototype.hasOwnProperty.call(a, k) ? changeOf(a[k], b[k]) : ([0, snapshot(b[k])] as Change);
    if (!c) continue;
    set[k] = c;
    n++;
  }
  const gone = had.filter((k) => !own.has(k));
  const was = new Set(had);
  const order = [...had.filter((k) => own.has(k)), ...has.filter((k) => !was.has(k))];
  if (order.some((k, i) => k !== has[i])) return [1, set, gone, has];
  if (gone.length) return [1, set, gone];
  return n ? [1, set] : null;
}

function arrays(a: unknown[], b: unknown[]): Change | null {
  const least = Math.min(a.length, b.length);
  let start = 0;
  while (start < least && !changeOf(a[start], b[start])) start++;
  if (start === a.length && start === b.length) return null;
  let end = 0;
  while (end < least - start && !changeOf(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
  // Which item it was: by its id, a text by itself, others by their place.
  const at = new Map<unknown, number>();
  for (let i = a.length - end - 1; i >= start; i--) at.set(idOf(a[i]) ?? a[i], i);
  const items: Item[] = [];
  for (let i = start; i < b.length - end; i++) {
    const v = b[i];
    const id = idOf(v);
    const from = at.get(id ?? (v !== null && typeof v === 'object' ? NaN : v)) ?? (id === null && a.length === b.length ? i : -1);
    const c = from < 0 ? null : changeOf(a[from], v);
    const last = items[items.length - 1];
    if (from < 0 || (c && c[0] === 0)) items.push([-1, 0, snapshot(v)]);
    else if (c) items.push([from, 0, c]);
    else if (last && last[1] > 0 && last[0] + last[1] === from) last[1]++;
    else items.push([from, 1]);
  }
  return [2, start, end, items];
}

/** The state `c` leads to; `a` stays as it is (what didn't change is shared with it). Throws when `c` isn't of `a`. */
export function applyChange(a: unknown, c: Change): unknown {
  if (c[0] === 0) return c[1];
  if (c[0] === 1) {
    if (!isObj(a)) throw new Error('patch');
    const [, set, gone, order] = c;
    const out: Obj = { ...a };
    for (const k of gone ?? []) delete out[k];
    for (const k of Object.keys(set)) out[k] = applyChange(a[k], set[k]);
    if (!order) return out;
    return Object.fromEntries(order.map((k) => [k, out[k]]));
  }
  if (c[0] !== 2 || !Array.isArray(a) || c[1] + c[2] > a.length) throw new Error('patch');
  const item = (i: number) => {
    if (!(i >= 0 && i < a.length)) throw new Error('patch');
    return a[i];
  };
  const out = a.slice(0, c[1]);
  for (const [i, n, v] of c[3] as [number, number, unknown?][]) {
    if (i < 0) out.push(v);
    else if (n) for (let k = 0; k < n; k++) out.push(item(i + k));
    else out.push(applyChange(item(i), v as Change));
  }
  return out.concat(a.slice(a.length - c[2]));
}
