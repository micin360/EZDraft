// A page without a DOM for suites of the controller in Node: every element takes anything. The regions of `announce()`
// are in it – it speaks 150 ms after the event, so a page without them ends the suite only on a slower machine.
export type FakeEl = Record<string, unknown>;

export function fakeEl(): FakeEl {
  const t: FakeEl = { dataset: {}, style: {}, hidden: false, textContent: '', title: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
  return new Proxy(t, {
    get: (o, k) => (k in o ? o[k as string] : typeof k === 'symbol' || k === 'then' ? undefined : () => fakeEl()),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
}

/** Puts the page in place; `byId` = its elements by their ids. Returns what screen readers were told in it. */
export function fakePage(byId: (id: string) => FakeEl = () => fakeEl()): string[] {
  const said: string[] = [];
  const region = () => Object.assign(fakeEl(), { append: (line: FakeEl) => void said.push(String(line.textContent)) });
  const say = Object.assign(fakeEl(), { classList: { contains: (c: string) => c === 'sr-say' }, children: [region(), region()] });
  (globalThis as unknown as { document: unknown }).document = {
    getElementById: byId,
    createElement: () => fakeEl(),
    createTextNode: (t: string) => ({ textContent: t }),
    querySelectorAll: () => [],
    addEventListener: () => undefined, // (modules listen to the page as soon as they are loaded)
    body: Object.assign(fakeEl(), { children: [say] }),
  };
  return said;
}
