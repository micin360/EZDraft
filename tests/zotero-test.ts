// Zotero connection (#285, D-193) against a fake Zotero (no network, no real key – the key here is made up):
// what may be asked (paths, queries), the key never coming back, a key that can write refused, groups,
// Zotero's limits (429, Retry-After, Backoff), answers of another program on the local port, untrusted texts
// (HTML, huge, invisible characters), import and update into the project (the user's edit wins, nothing
// deleted, a deleted source of a collection not brought back, duplicates of a file import linked), nothing
// identifying the account in the project, one step of Zpět, the links kept by normalizeProject.
import {
  applyZotero,
  keyInfoOnly,
  readEntries,
  readItem,
  readQuote,
  readReply,
  readUpdate,
  resetZoteroBackoff,
  desktopTransport,
  webTransport,
  ZOTERO_MAX_TOTAL,
  LOCAL_ANNOTATIONS_MAX,
  LOCAL_ANNOTATIONS_REQUESTS,
  ZoteroClient,
  ZoteroError,
  zoteroLinks,
  zoteroPathOk,
  zoteroQueryOk,
  zoteroSummaryText,
  refSum,
  noteSum,
  type ZoteroEntry,
  type ZoteroReply,
  type ZoteroSource,
  type ZoteroTransport,
} from '../src/zotero';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretStore, SecretError, validSecret, withWebSecret } from '../src/secrets';
import { applyResearchStep, diffResearch, researchEntries, researchOf } from '../src/research';
import { newProject, normalizeProject, RNOTE_QUOTE_MAX, RNOTE_TEXT_MAX, type Project } from '../src/types';
import { applyImport, parseCslJson } from '../src/refimport';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const rejects = async (name: string, f: () => Promise<unknown>, kind: string) => {
  let got = 'resolved';
  try {
    await f();
  } catch (e) {
    got = e instanceof ZoteroError ? e.kind : e instanceof SecretError ? `secret:${e.code}` : String(e);
  }
  eq(name, got, kind);
};

// A made-up key of the right shape, a made-up account number – never real ones.
const FAKE_KEY = 'AbCdEfGhIjKlMnOpQrStUv12';
const UID = 4242;

// ---------------------------------------------------------------- what may be asked
eq('paths: libraries, collections, children, groups', ['/users/1/items', '/users/0/items/top', '/groups/9/items/ABCD2345/children', '/users/1/collections/ABCD2345/items/top', '/users/1/groups', '/groups/2/collections/top'].map((p) => zoteroPathOk('web', p)), [true, true, true, true, true, true]);
eq('… the key info only on the web', [zoteroPathOk('web', '/keys/current'), zoteroPathOk('local', '/keys/current')], [true, false]);
eq(
  '… nothing else',
  ['/users/1/items/ABCD2345', '/users/1/items/ABCD2345/file', '/users/x/items', '/users/1/../keys/current', '//evil.example/users/1/items', '/users/1/items?x=1', '/groups/1/groups', '/users/1/searches', '/users/1/items/abcd2345/children', ''].map((p) => zoteroPathOk('web', p)),
  [false, false, false, false, false, false, false, false, false, false],
);
eq('queries: known parameters by their rules', [zoteroQueryOk([['format', 'json'], ['include', 'data,csljson'], ['limit', '100'], ['q', 'Čapek & spol.']]), zoteroQueryOk([['itemKey', 'ABCD2345,EFGH6789']])], [true, true]);
eq(
  '… anything else refused',
  [[['format', 'atom']], [['limit', '101']], [['key', FAKE_KEY]], [['q', 'a\nb']], [['format', 'json'], ['format', 'keys']], [['itemKey', 'abcd2345']], [['start', '-1']], [['q', 'a\u007fb']], [['q', 'a\u0085b']], [['q', 'x'.repeat(201)]]].map((q) => zoteroQueryOk(q as [string, string][])),
  [false, false, false, false, false, false, false, false, false, false],
);

// ---------------------------------------------------------------- the key never comes back
{
  const out = keyInfoOnly(JSON.stringify({ key: FAKE_KEY, userID: UID, username: 'someone', displayName: 'Some One', access: { user: { library: true } } }));
  eq('the key info: no key, no account name', [out.includes(FAKE_KEY), out.includes('someone'), out.includes('Some One'), JSON.parse(out)], [false, false, false, { userID: UID, access: { user: { library: true } } }]);
  eq('… not JSON = nothing', [keyInfoOnly('x'), keyInfoOnly('[1]')], ['{}', '{}']);
}

// ---------------------------------------------------------------- secrets on the web: this page's memory only
{
  const ls = new Map<string, string>();
  (globalThis as unknown as Record<string, unknown>).localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v), removeItem: (k: string) => void ls.delete(k) };
  (globalThis as unknown as Record<string, unknown>).sessionStorage = (globalThis as unknown as Record<string, unknown>).localStorage;
  const s = secretStore();
  eq('web store: not persistent, empty', [s.persistent, await s.has('zotero')], [false, false]);
  await rejects('… a key of a wrong shape refused', () => s.set('zotero', 'short'), 'secret:invalid');
  await rejects('… none yet: withWebSecret = missing', () => withWebSecret('zotero', async (v) => v), 'secret:missing');
  await s.set('zotero', FAKE_KEY);
  eq('… kept in memory; never in localStorage / sessionStorage', [await s.has('zotero'), await s.has('translate'), ls.size], [true, false, 0]);
  await s.remove('zotero');
  eq('… removed', await s.has('zotero'), false);
  eq('shapes: Zotero 24 letters and digits, translation printable ASCII 8–200', [validSecret('zotero', FAKE_KEY), validSecret('zotero', FAKE_KEY + '1'), validSecret('zotero', 'AbCdEfGhIjKlMnOpQrStUv1-'), validSecret('translate', 'abc-123:XYZ'), validSecret('translate', 'a b c d e f')], [true, false, false, true, false]);
}

// ---------------------------------------------------------------- the web transport (fetch faked)
{
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const body = url.includes('/keys/current') ? JSON.stringify({ key: FAKE_KEY, userID: UID, username: 'someone', access: { user: { library: true } } }) : '[]';
    return new Response(body, { status: 200, headers: { 'Total-Results': '0', Backoff: '3', 'Retry-After': 'Wed, 21 Oct 2015 07:28:00 GMT' } });
  }) as unknown as typeof fetch;
  const t = webTransport(fakeFetch);
  await rejects('web transport without a key: no-key, nothing sent', () => t('web', '/users/1/items', []), 'no-key');
  eq('… nothing sent', calls.length, 0);
  await secretStore().set('zotero', FAKE_KEY);
  await rejects('… a path outside the list refused before sending', () => t('web', '/users/1/items/ABCD2345/file', []), 'refused');
  await rejects('… the local program not on the web', () => t('local', '/users/0/items', []), 'unsupported');
  const r = await t('web', '/keys/current', []);
  const c = calls[0];
  const headers = c.init.headers as Record<string, string>;
  eq('… to api.zotero.org only, the key in its header, no cookies, no redirects', [new URL(c.url).origin, headers['Zotero-API-Key'] === FAKE_KEY, c.init.credentials, c.init.redirect, c.init.method], ['https://api.zotero.org', true, 'omit', 'error', 'GET']);
  eq('… the key info comes back without the key', [r.body.includes(FAKE_KEY), r.body.includes('someone'), r.backoff, r.retryAfter, r.total], [false, false, 3, undefined, 0]);
  const r2 = await t('web', '/users/1/items', [['q', 'a&b=c#d']]);
  eq('… a query is encoded, never part of the path', [new URL(calls[1].url).pathname, new URL(calls[1].url).searchParams.get('q'), r2.status], ['/users/1/items', 'a&b=c#d', 200]);
  const failing = webTransport((async () => ({ status: 200, headers: new Headers(), text: () => Promise.reject(Object.assign(new Error('t'), { name: 'TimeoutError' })) })) as unknown as typeof fetch);
  await rejects('… a body cut by the time limit: timeout', () => failing('web', '/users/1/items', []), 'timeout');
  const huge = webTransport((async () => new Response('[]', { status: 200, headers: { 'Content-Length': String(6 * 1024 * 1024) } })) as unknown as typeof fetch);
  await rejects('… an answer over 5 MB (Content-Length): too big', () => huge('web', '/users/1/items', []), 'too-big');
  await secretStore().remove('zotero');
}

eq('the app command\'s answer checked', [readReply({ status: 200, body: '[]', total: 3, backoff: -1 }).total, readReply({ status: 200, body: '[]', backoff: -1 }).backoff], [3, undefined]);
await rejects('… another shape = not Zotero', async () => readReply({ status: '200', body: 1 }), 'not-zotero');

// ---------------------------------------------------------------- a fake Zotero

type Route = (path: string, q: Map<string, string>) => ZoteroReply | undefined;
const ok = (v: unknown, extra: Partial<ZoteroReply> = {}): ZoteroReply => ({ status: 200, body: typeof v === 'string' ? v : JSON.stringify(v), ...extra });
function fake(route: Route) {
  const log: { source: ZoteroSource; path: string; q: [string, string][] }[] = [];
  const t: ZoteroTransport = async (source, path, q) => {
    log.push({ source, path, q });
    return route(path, new Map(q)) ?? { status: 404, body: 'Not found' };
  };
  return { t, log };
}
const clock = () => {
  const c = { now: 1_000_000, slept: [] as number[] };
  return { c, opts: { now: () => c.now, sleep: async (ms: number) => void (c.slept.push(ms), (c.now += ms)) } };
};

const keyInfo = (access: unknown) => ok({ key: FAKE_KEY, userID: UID, username: 'someone', access });
const groupsOf = (list: { id: number; name: string }[]) => ok(list.map((g) => ({ id: g.id, version: 1, data: { id: g.id, name: g.name } })));

// ---- the key's access
{
  const lib = (access: unknown, groups: { id: number; name: string }[] = []) =>
    new ZoteroClient(fake((p) => (p === '/keys/current' ? keyInfo(access) : p === `/users/${UID}/groups` ? groupsOf(groups) : undefined)).t, 'web').libraries();
  await rejects('a key that can write to the library: refused (D-193)', () => lib({ user: { library: true, write: true } }), 'write-key');
  await rejects('… one that can write to a group: refused too', () => lib({ user: { library: true }, groups: { all: { library: true, write: true } } }), 'write-key');
  await rejects('… one group of many writable: refused', () => lib({ user: { library: true }, groups: { '12': { library: true, write: false }, '13': { library: true, write: true } } }), 'write-key');
  await rejects('… write given other than as true: refused too', () => lib({ user: { library: true, write: 1 } }), 'write-key');
  await rejects('… a group written as "true": refused', () => lib({ user: { library: true }, groups: { '12': { library: true, write: 'true' } } }), 'write-key');
  await rejects('… no access to any library', () => lib({ user: { library: false } }), 'no-library');
  eq('… read-only, own library only', await lib({ user: { library: true, notes: true } }), [{ lib: 'u', name: 'Moje knihovna' }]);
  eq(
    '… with groups: those the key may read, names cleaned, odd ids skipped',
    await lib({ user: { library: true }, groups: { '12': { library: true, write: false }, '14': { library: false } } }, [
      { id: 12, name: 'Film\u202E skupina' },
      { id: 14, name: 'Bez přístupu' },
      { id: -1 as number, name: 'x' },
    ]),
    [
      { lib: 'u', name: 'Moje knihovna' },
      { lib: 'g12', name: 'Film skupina' },
    ],
  );
  await rejects('… a key Zotero refuses (403)', () => new ZoteroClient(fake(() => ({ status: 403, body: 'Forbidden' })).t, 'web').libraries(), 'bad-key');
  await rejects('… a key with no access at all', () => lib({}), 'no-library');
  await rejects('… an odd user number = not Zotero', () => new ZoteroClient(fake((p) => (p === '/keys/current' ? ok({ userID: '../1', access: { user: { library: true } } }) : undefined)).t, 'web').libraries(), 'not-zotero');
}

// ---- the local program: its answer must be Zotero's; the key is never sent there
{
  const notZotero = [ok('<html>Hello</html>'), ok({ items: [] }), ok('"x"'), ok([1, 2]), ok([{ x: 1 }]), { status: 404, body: '[]' }];
  for (const [i, r] of notZotero.entries()) await rejects(`local: another program answering (${i + 1}) = not Zotero`, () => new ZoteroClient(fake(() => r).t, 'local').libraries(), 'not-zotero');
  await rejects('local: 403 = the API not turned on', () => new ZoteroClient(fake(() => ({ status: 403, body: 'Local API is not enabled' })).t, 'local').libraries(), 'local-off');
  const f = fake((p) => (p === '/users/0/items/top' ? ok([]) : p === '/users/0/groups' ? groupsOf([{ id: 5, name: 'Lab' }]) : undefined));
  eq('local: own library (users/0) and groups', await new ZoteroClient(f.t, 'local').libraries(), [{ lib: 'u', name: 'Moje knihovna' }, { lib: 'g5', name: 'Lab' }]);
  eq('… asked the local source only, never the key info', [f.log.every((x) => x.source === 'local'), f.log.some((x) => x.path === '/keys/current')], [true, false]);
  await rejects('local: keys of a collection not of Zotero\'s shape', () => new ZoteroClient(fake(() => ok('ABCD2345\n../../etc')).t, 'local').collectionKeys('u', 'COLL2345'), 'not-zotero');
  await rejects('… a library id from outside never becomes an address', async () => new ZoteroClient(fake(() => ok([])).t, 'local').libPath('g../1'), 'refused');
}

// ---- Zotero's limits
{
  const { c, opts } = clock();
  let n = 0;
  const cl = new ZoteroClient(fake(() => (++n === 1 ? { status: 429, body: '', retryAfter: 3 } : ok([]))).t, 'local', opts);
  await cl.get('/users/0/items');
  eq('429 + Retry-After 3: waited 3 s, then asked again', [c.slept, n], [[3000], 2]);
}
{
  const { opts } = clock();
  let tries = 0;
  await rejects('429 three times: busy (no endless retry)', () => new ZoteroClient(fake(() => (tries++, { status: 429, body: '', retryAfter: 1 })).t, 'local', opts).get('/users/0/items'), 'busy');
  eq('… exactly 3 requests', tries, 3);
  const { c: c2, opts: o2 } = clock();
  const e = await new ZoteroClient(fake(() => ({ status: 503, body: '', retryAfter: 600 })).t, 'local', o2).get('/users/0/items').catch((x: ZoteroError) => x);
  eq('503 + a long Retry-After: no wait, busy with the time', [e instanceof ZoteroError && e.kind, e instanceof ZoteroError && e.n, c2.slept, e instanceof ZoteroError && /600 s/.test(e.message)], ['busy', 600, [], true]);
}
{
  const { c, opts } = clock();
  let n = 0;
  const cl = new ZoteroClient(fake(() => (++n === 1 ? ok([], { backoff: 5 }) : ok([]))).t, 'local', opts);
  await cl.get('/users/0/items');
  await cl.get('/users/0/items');
  eq('Backoff 5: the next request waits 5 s', c.slept, [5000]);
  resetZoteroBackoff();
}
{
  // Zotero's Backoff holds for the next client too (a dialog opened again).
  const { c, opts } = clock();
  await new ZoteroClient(fake(() => ok([], { backoff: 4 })).t, 'local', opts).get('/users/0/items');
  const waits: number[] = [];
  await new ZoteroClient(fake(() => ok([])).t, 'local', { ...opts, onWait: (s) => waits.push(s) }).get('/users/0/items');
  eq('… kept for the next client of the same source, told to onWait', [c.slept, waits], [[4000], [4]]);
  resetZoteroBackoff();
}
{
  const { c, opts } = clock();
  let n = 0;
  await new ZoteroClient(fake(() => (++n === 1 ? { status: 503, body: '', retryAfter: 2, backoff: 9 } : ok([]))).t, 'local', opts).get('/users/0/items');
  eq('503 with Retry-After 2 and Backoff 9: Retry-After waited first, then the rest of the Backoff', [c.slept, n], [[2000, 7000], 2]);
  resetZoteroBackoff();
}
{
  const big = 'x'.repeat(4 * 1024 * 1024);
  await rejects('at most 100 MB read in one action', async () => {
    const cl = new ZoteroClient(fake(() => ok(big)).t, 'local');
    for (let i = 0; i < 30; i++) await cl.get('/users/0/items');
  }, 'too-big');
  eq('… the limit', ZOTERO_MAX_TOTAL, 100 * 1024 * 1024);
}
{
  const { opts } = clock();
  const cl = new ZoteroClient(fake(() => ok([], { backoff: 3600 })).t, 'local', opts);
  await cl.get('/users/0/items');
  await rejects('… a Backoff of an hour: the next request ends the action', () => cl.get('/users/0/items'), 'busy');
  resetZoteroBackoff();
}
await rejects('5xx = a server error', () => new ZoteroClient(fake(() => ({ status: 500, body: '' })).t, 'local').get('/users/0/items'), 'server');
await rejects('a path outside the list never reaches the transport', () => new ZoteroClient(fake(() => ok([])).t, 'local').get('/users/0/items/ABCD2345'), 'refused');
{
  const page = Array.from({ length: 100 }, (_, i) => ({ key: `C${String(i).padStart(7, '0')}`, version: 1, data: { name: 'x' } }));
  await rejects('at most N requests per action', () => new ZoteroClient(fake(() => ok(page, { total: 100_000 })).t, 'local', { maxRequests: 3 }).collections('u'), 'too-much');
}

// ---------------------------------------------------------------- untrusted items
eq(
  'readItem: only Zotero\'s shape',
  [
    readItem({ key: 'ABCD2345', version: 3, data: { itemType: 'book' } })?.key,
    readItem({ key: 'abcd2345', version: 3, data: { itemType: 'book' } }),
    readItem({ key: 'ABCD2345', version: -1, data: { itemType: 'book' } }),
    readItem({ key: 'ABCD2345', version: 1.5, data: { itemType: 'book' } }),
    readItem({ key: 'ABCD2345', version: 3, data: { itemType: 'book', key: 'EFGH6789' } }),
    readItem({ key: 'ABCD2345', version: 3, data: { itemType: '<b>' } }),
    readItem({ key: 'ABCD2345', version: 3 }),
  ],
  ['ABCD2345', null, null, null, null, null, null],
);
{
  const it = (data: Record<string, unknown>) => readItem({ key: 'NOTE2345', version: 7, data })!;
  const note = readQuote(it({ itemType: 'note', note: '<h1>Nápad</h1><p>Scéna <b>v archivu</b>.</p><script>alert(1)</script><img src=x onerror=alert(1)>' }));
  eq('a note: HTML to plain text, scripts and tags gone', [note?.text, note?.title], ['Nápad\nScéna v archivu.', 'Nápad']);
  const ann = readQuote(it({ itemType: 'annotation', annotationType: 'highlight', annotationText: '„Film je čas.“', annotationComment: '<p>Důležité</p>', annotationPageLabel: '12' }));
  eq('a highlight: quotation, comment, page', ann, { key: 'NOTE2345', ver: 7, title: '„Film je čas.“', text: 'Důležité', quote: '„Film je čas.“', page: '12', ann: true });
  eq('an image without a comment, an attachment: nothing', [readQuote(it({ itemType: 'annotation', annotationType: 'image' })), readQuote(it({ itemType: 'attachment', title: 'PDF' }))], [null, null]);
  // A huge note of Zotero's editor: its citations carry the account's address in attributes; a tag the cut
  // ends inside must not become text.
  const cite = '<span data-citation="%7B%22uris%22%3A%5B%22http%3A%2F%2Fzotero.org%2Fusers%2F4242%2Fitems%2FABCD2345%22%5D%7D">(Novák)</span>';
  const filler = '<b>x</b>'.repeat(Math.floor((RNOTE_TEXT_MAX * 4 - 60) / 8));
  const cut = readQuote(it({ itemType: 'note', note: `<p>${filler}${cite}</p>` }));
  eq('a huge note cut inside a tag: no piece of the tag in the text', [!!cut, cut!.text.includes('users'), cut!.text.includes('<'), cut!.text.includes('4242')], [true, false, false, false]);
  const bidi = readQuote(it({ itemType: 'annotation', annotationText: 'Film\u202E je\u200B čas', annotationPageLabel: '1\u202E2' }));
  eq('… direction and invisible characters out of a highlight\'s title and page', [bidi?.title.includes('\u202E'), bidi?.page], [false, '12']);
  const huge = readQuote(it({ itemType: 'annotation', annotationText: 'x'.repeat(RNOTE_QUOTE_MAX * 10), annotationPageLabel: 'p'.repeat(500) }));
  eq('a huge highlight cut, a long page label cut', [huge?.quote?.length, (huge?.page ?? '').length <= 40], [RNOTE_QUOTE_MAX, true]);
}

// ---------------------------------------------------------------- import and update against a fake library

interface FItem {
  key: string;
  version: number;
  type?: string;
  csl?: Record<string, unknown>;
  title?: string;
  parent?: string;
  note?: string;
  ann?: { text?: string; comment?: string; page?: string };
  colls?: string[];
}
function library(items: FItem[], base = `/users/${UID}`) {
  const json = (x: FItem) => {
    const kids = items.filter((y) => y.parent === x.key).length;
    return {
      key: x.key,
      version: x.version,
      library: { type: 'user', id: UID, name: 'someone' },
      meta: { numChildren: kids, creatorSummary: 'Novák', parsedDate: '2020-05-01' },
      data: {
        key: x.key,
        version: x.version,
        itemType: x.type ?? 'book',
        title: x.title ?? x.csl?.title,
        ...(x.parent ? { parentItem: x.parent } : {}),
        ...(x.note !== undefined ? { note: x.note } : {}),
        ...(x.ann ? { annotationType: 'highlight', annotationText: x.ann.text, annotationComment: x.ann.comment, annotationPageLabel: x.ann.page } : {}),
      },
      ...(x.csl ? { csljson: { id: `${UID}/${x.key}`, ...x.csl } } : {}),
    };
  };
  const top = () => ({ version: Math.max(0, ...items.map((x) => x.version)) });
  const route: Route = (path, q) => {
    if (path === '/keys/current') return keyInfo({ user: { library: true, notes: true, write: false } });
    if (path === `/users/${UID}/groups`) return ok([]);
    if (!path.startsWith(base)) return undefined;
    const rest = path.slice(base.length);
    const start = Number(q.get('start') ?? 0);
    if (rest === '/items') {
      const keys = (q.get('itemKey') ?? '').split(',');
      return ok(items.filter((x) => keys.includes(x.key)).map(json), top());
    }
    let m = /^\/items\/([A-Z0-9]{8})\/children$/.exec(rest);
    if (m) {
      const kids = items.filter((x) => x.parent === m![1]);
      return ok(kids.slice(start, start + 100).map(json), { total: kids.length, ...top() });
    }
    m = /^\/collections\/([A-Z0-9]{8})\/items\/top$/.exec(rest);
    if (m) {
      const keys = items.filter((x) => !x.parent && x.colls?.includes(m![1])).map((x) => x.key);
      return ok(keys.slice(start, start + 100).join('\n'), { total: keys.length, ...top() });
    }
    return undefined;
  };
  return fake(route);
}

const book = (key: string, version: number, title: string, extra: Partial<FItem> = {}): FItem => ({ key, version, csl: { type: 'book', title, author: [{ family: 'Novák', given: 'Jan' }], issued: { 'date-parts': [[2020]] } }, ...extra });

{
  const items: FItem[] = [
    book('BOOK0001', 10, 'Dějiny filmu', { colls: ['COLL0001'] }),
    { key: 'ATTA0001', version: 10, type: 'attachment', parent: 'BOOK0001', title: 'PDF' },
    { key: 'ANNO0001', version: 11, type: 'annotation', parent: 'ATTA0001', ann: { text: 'Film je čas.', comment: 'Klíčové', page: '5' } },
    { key: 'NOTE0001', version: 12, type: 'note', parent: 'BOOK0001', note: '<p>Moje poznámka</p>' },
    book('BOOK0002', 13, 'Střih', { colls: ['COLL0001'] }),
    { key: 'ATTA0002', version: 13, type: 'attachment', parent: 'BOOK0002', title: 'PDF' },
    { key: 'ANNO0002', version: 11, type: 'annotation', parent: 'ATTA0002', ann: { text: 'Střih je rytmus.', page: '9' } },
    { key: 'STAN0001', version: 14, type: 'note', note: '<p>samostatná</p>' },
  ];
  const put = (x: FItem) => {
    const i = items.findIndex((y) => y.key === x.key);
    if (i >= 0) items[i] = x;
    else items.push(x);
  };
  const get = (key: string) => items.find((y) => y.key === key)!;
  const lib = library(items);
  const cl = new ZoteroClient(lib.t, 'web');
  await cl.libraries();
  const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  // A source imported from a file before (the same book) and its quotation: linked, not added twice.
  applyImport(p, parseCslJson(JSON.stringify([{ type: 'book', title: 'Střih', author: [{ family: 'Novák', given: 'Jan' }], issued: { 'date-parts': [[2020]] }, note: '„Střih je rytmus.“' }])));
  const before = researchEntries(p);
  const keys = await cl.collectionKeys('u', 'COLL0001');
  const res = await readEntries(cl, 'u', [...keys, 'STAN0001'], 'COLL0001');
  const sum = applyZotero(p, 'u', res.entries, '2026-12-23T10:00:00.000Z', cl.libVersion('u'), new Set(['COLL0001']));
  const r = researchOf(p);
  const refKey = (id: string | undefined) => r.refs.find((x) => x.id === id)?.zotero?.key ?? '';
  eq('import of a collection: the sources, the non-source left out', [keys, res.skipped, r.refs.map((x) => x.title)], [['BOOK0001', 'BOOK0002'], 1, ['Střih', 'Dějiny filmu']]);
  eq('… the file\'s duplicate linked, the other added; the library\'s version on the links', [sum.added, sum.linked, r.refs.map((x) => x.zotero && [x.zotero.lib, x.zotero.key, x.zotero.ver, x.zotero.coll, x.zotero.lv])], [1, 1, [['u', 'BOOK0002', 13, 'COLL0001', 14], ['u', 'BOOK0001', 10, 'COLL0001', 14]]]);
  eq(
    '… quotations: highlights with page and comment, the note; the file\'s quotation linked, not doubled',
    r.notes.map((n) => [n.quote ?? '', n.text, n.page ?? '', n.zotero?.key ?? '-', refKey(n.ref)]),
    [
      ['Střih je rytmus.', '', '9', 'ANNO0002', 'BOOK0002'],
      ['Film je čas.', 'Klíčové', '5', 'ANNO0001', 'BOOK0001'],
      ['', 'Moje poznámka', '', 'NOTE0001', 'BOOK0001'],
    ],
  );
  const json = JSON.stringify(p);
  eq('nothing identifying the account in the project (user number, name, key, csl id)', [json.includes(String(UID)), json.includes('someone'), json.includes(FAKE_KEY), json.includes('api.zotero.org')], [false, false, false, false]);
  eq('the summary', zoteroSummaryText(sum), 'Ze Zotera: přidán 1 zdroj, propojen 1 dříve zapsaný zdroj, 2 nové citáty nebo poznámky.');
  const z = { kept: 0, quotes: 0, quotesUpdated: 0, quotesKept: 0, errors: [] };
  eq('the summary: the verb agrees with 2 and 5 (#486)', zoteroSummaryText({ ...z, added: 5, updated: 2, linked: 3 }), 'Ze Zotera: přidáno 5 zdrojů, aktualizovány 2 zdroje, propojeny 3 dříve zapsané zdroje.');
  const step = diffResearch(before, researchEntries(p))!;
  eq('one step of Zpět takes the whole import back', [applyResearchStep(p, step, 'undo'), researchOf(p).refs.length, researchOf(p).refs.some((x) => x.zotero), researchOf(p).notes.length], [true, 1, false, 1]);
  applyResearchStep(p, step, 'redo');
  const norm = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq(
    'normalizeProject keeps the links and the hashes still match',
    [researchOf(norm).refs.map((x) => x.zotero?.key), researchOf(norm).refs.every((x) => refSum(x) === x.zotero!.sum), researchOf(norm).notes.filter((n) => n.zotero).every((n) => noteSum(n) === n.zotero!.sum), researchOf(norm).notes.filter((n) => n.zotero).length],
    [['BOOK0002', 'BOOK0001'], true, true, 3],
  );
  const bad = JSON.parse(JSON.stringify(p)) as Project;
  bad.research!.refs[0].zotero = { lib: 'u/../x', key: 'BOOK0002', ver: 1, sum: 'a' };
  (bad.research!.refs[1] as unknown as Record<string, unknown>).zotero = { lib: 'g1', key: 'BOOK0001', ver: -3, sum: 'a' };
  eq('… a broken link dropped, the source kept', researchOf(normalizeProject(bad)).refs.map((x) => [x.title, !!x.zotero]), [['Střih', false], ['Dějiny filmu', false]]);

  // ---- the user edits here, Zotero changes there
  const pr = researchOf(p);
  pr.refs.find((x) => x.zotero?.key === 'BOOK0001')!.title = 'Dějiny filmu (moje úprava)';
  pr.notes.find((n) => n.zotero?.key === 'ANNO0001')!.text = 'Můj komentář';
  put(book('BOOK0001', 20, 'Dějiny filmu II', { colls: ['COLL0001'] }));
  put(book('BOOK0002', 21, 'Střih a rytmus', { colls: ['COLL0001'] }));
  put({ ...get('ANNO0001'), version: 22, ann: { text: 'Film je čas!', page: '5' } });
  put({ ...get('ANNO0002'), version: 23, ann: { text: 'Střih je rytmus.', page: '10' } });
  put({ key: 'ANNO0003', version: 24, type: 'annotation', parent: 'ATTA0001', ann: { text: 'Nový citát', page: '11' } });
  put(book('BOOK0003', 25, 'Zvuk', { colls: ['COLL0001'] }));
  const up = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s2 = applyZotero(p, 'u', up[0].entries, '2026-12-23T11:00:00.000Z', up[0].lv, up[0].listed);
  eq(
    'update: the edited source kept, the other updated, a new item of the collection added',
    [researchOf(p).refs.map((x) => [x.title, x.zotero?.ver]), s2.kept, s2.updated, s2.added, up[0].lv],
    [[['Střih a rytmus', 21], ['Dějiny filmu (moje úprava)', 10], ['Zvuk', 25]], 1, 1, 1, 25],
  );
  const noteOf = (k: string) => researchOf(p).notes.find((n) => n.zotero?.key === k);
  eq(
    '… quotations: the edited one kept, the changed one updated, the new one added',
    [noteOf('ANNO0001')?.text, noteOf('ANNO0002')?.page, noteOf('ANNO0003')?.quote, refKey(noteOf('ANNO0003')?.ref), s2.quotesKept, s2.quotesUpdated, s2.quotes],
    ['Můj komentář', '10', 'Nový citát', 'BOOK0001', 1, 1, 1],
  );
  eq('… the summary says how many stayed because of the user\'s edits', zoteroSummaryText(s2), 'Ze Zotera: přidán 1 zdroj, aktualizován 1 zdroj, 1 nový citát nebo poznámka, 1 aktualizovaný citát nebo poznámka. 2 položky jste v EZDraftu upravili, a proto se neaktualizovaly (vaše úprava má přednost).');

  // ---- deleted in Zotero: stays here; deleted here (the newest of the collection): not brought back
  pr.refs.splice(pr.refs.findIndex((x) => x.zotero?.key === 'BOOK0003'), 1);
  items.splice(items.findIndex((x) => x.key === 'BOOK0002'), 1);
  const up2 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s3 = applyZotero(p, 'u', up2[0].entries, undefined, up2[0].lv, up2[0].listed);
  eq('… gone in Zotero: kept here; deleted here: not back; nothing new', [researchOf(p).refs.map((x) => x.title), s3.added, s3.updated, s3.quotes, zoteroSummaryText(s3).startsWith('Ze Zotera není nic nového.')], [['Střih a rytmus', 'Dějiny filmu (moje úprava)'], 0, 0, 0, true]);
  eq('links of the project by library, a collection\'s mark', [...zoteroLinks(p).entries()].map(([k, v]) => [k, v.keys.length, [...v.colls]]), [['u', 2, [['COLL0001', 25]]]]);
  // A new item added to the collection later (a newer version) still comes.
  put(book('BOOK0004', 26, 'Hudba', { colls: ['COLL0001'] }));
  const up3 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s4 = applyZotero(p, 'u', up3[0].entries, undefined, up3[0].lv, up3[0].listed);
  eq('… a later item of the collection comes', [s4.added, researchOf(p).refs.map((x) => x.title).includes('Hudba'), researchOf(p).refs.map((x) => x.title).includes('Zvuk')], [1, true, false]);

  // ---- a quotation deleted here doesn't come back; a newer annotation of the same PDF does
  const pn = researchOf(p).notes;
  pn.splice(pn.findIndex((n) => n.zotero?.key === 'ANNO0003'), 1);
  const up4 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s5 = applyZotero(p, 'u', up4[0].entries, undefined, up4[0].lv, up4[0].listed);
  eq('a quotation deleted here: not back', [s5.quotes, !!noteOf('ANNO0003')], [0, false]);
  put({ key: 'ANNO0004', version: 30, type: 'annotation', parent: 'ATTA0001', ann: { text: 'Ještě novější', page: '12' } });
  const up5 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s6 = applyZotero(p, 'u', up5[0].entries, undefined, up5[0].lv, up5[0].listed);
  eq('… a newer annotation comes, the deleted one still not', [s6.quotes, !!noteOf('ANNO0004'), !!noteOf('ANNO0003')], [1, true, false]);
  const up6 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s7 = applyZotero(p, 'u', up6[0].entries, undefined, up6[0].lv, up6[0].listed);
  eq('… and after it, nothing comes twice', [s7.quotes, s7.added, researchOf(p).notes.filter((n) => n.zotero?.key === 'ANNO0004').length], [0, 0, 1]);
}

// ---- a group's library: its own address, nothing else about it in the project
{
  const items: FItem[] = [book('GRPB0001', 3, 'Skupinová kniha')];
  const lib = library(items, '/groups/77');
  const route = lib.t;
  const t: ZoteroTransport = async (s, path, q) => (path === '/keys/current' ? keyInfo({ user: { library: true }, groups: { '77': { library: true, write: false } } }) : path === `/users/${UID}/groups` ? groupsOf([{ id: 77, name: 'Tým filmu' }]) : route(s, path, q));
  const cl = new ZoteroClient(t, 'web');
  eq('groups listed', (await cl.libraries()).map((l) => l.lib), ['u', 'g77']);
  const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  applyZotero(p, 'g77', (await readEntries(cl, 'g77', ['GRPB0001'])).entries);
  eq('a group\'s source: lib g77, the group\'s name not stored', [researchOf(p).refs[0].zotero?.lib, JSON.stringify(p).includes('Tým filmu')], ['g77', false]);
  const noAccess: ZoteroTransport = async (s, path, q) => (path === '/keys/current' ? keyInfo({ user: { library: true } }) : path === `/users/${UID}/groups` ? ok([]) : route(s, path, q));
  const up = await readUpdate(new ZoteroClient(noAccess, 'web'), p);
  eq('… the key lost the group: told, the sources kept', [up[0].lib, !!up[0].error, up[0].entries.length], ['g77', true, 0]);
}


// ---------------------------------------------------------------- applying: versions, the user's choices, collections
{
  const entry = (key: string, ver: number, title: string, extra: Partial<ZoteroEntry> = {}): ZoteroEntry => ({ key, ver, ref: { type: 'book', title, authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' }, quotes: [], ...extra });
  const quote = (key: string, ver: number, text: string) => ({ key, ver, title: text, text: '', quote: text });
  const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  applyZotero(p, 'u', [entry('BOOK0001', 120, 'Nová', { quotes: [quote('ANNO0001', 120, 'Citát')] })], undefined, 120);
  const older = applyZotero(p, 'u', [entry('BOOK0001', 110, 'Stará', { quotes: [{ ...quote('ANNO0001', 110, 'Starý citát') }] })], undefined, 110);
  eq('an older version (a Zotero not synced) never overwrites a newer one', [researchOf(p).refs[0].title, researchOf(p).notes[0].quote, older.updated, older.quotesUpdated], ['Nová', 'Citát', 0, 0]);
  const before = researchEntries(p);
  const same = applyZotero(p, 'u', [entry('BOOK0001', 130, 'Nová', { quotes: [quote('ANNO0001', 131, 'Citát')] })], undefined, 131);
  eq('a newer version with the same content: nothing written, nothing told', [diffResearch(before, researchEntries(p)), same.updated, same.quotesUpdated], [null, 0, 0]);
  // The user moves the quotation to another source; Zotero changes it: its source stays the user's.
  const other = applyZotero(p, 'u', [entry('BOOK0002', 140, 'Jiná')], undefined, 140);
  const r = researchOf(p);
  const otherId = r.refs.find((x) => x.zotero?.key === 'BOOK0002')!.id;
  r.notes[0].ref = otherId;
  applyZotero(p, 'u', [entry('BOOK0001', 150, 'Nová', { quotes: [quote('ANNO0001', 150, 'Citát změněný')] })], undefined, 150);
  eq('a quotation moved to another source: updated, but stays where the user put it', [other.added, r.notes[0].quote, r.notes[0].ref === otherId], [1, 'Citát změněný', true]);
  // Read because linked, deleted here while reading: not added again.
  r.refs.splice(r.refs.findIndex((x) => x.zotero?.key === 'BOOK0002'), 1);
  const gone = applyZotero(p, 'u', [entry('BOOK0002', 160, 'Jiná II', { was: true })], undefined, 160);
  eq('a linked source deleted here during the update: not added again', [gone.added, r.refs.some((x) => x.zotero?.key === 'BOOK0002')], [0, false]);
  // The same book in another library: not the first one's duplicate.
  const g = applyZotero(p, 'g77', [entry('BOOK0001', 5, 'Nová')], undefined, 5);
  eq('the same book in a group: its own source (a linked source is nobody\'s duplicate)', [g.added, g.linked, r.refs.filter((x) => x.title === 'Nová').map((x) => x.zotero?.lib)], [1, 0, ['u', 'g77']]);
}
{
  // A source from a file with a field Zotero lacks: linked, the field stays, its hash is Zotero's (an edit).
  const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  applyImport(p, parseCslJson(JSON.stringify([{ type: 'book', title: 'Střih', author: [{ family: 'Novák', given: 'Jan' }], issued: { 'date-parts': [[2020]] }, publisher: 'Ufo' }])));
  const e = (ver: number, title: string): ZoteroEntry => ({ key: 'BOOK0009', ver, ref: { type: 'book', title, authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' }, quotes: [] });
  const s1 = applyZotero(p, 'u', [e(3, 'Střih')], undefined, 3);
  const ref = researchOf(p).refs[0];
  eq('a file\'s source linked: the user\'s field kept, nothing overwritten', [s1.linked, s1.updated, ref.publisher, ref.zotero?.key], [1, 0, 'Ufo', 'BOOK0009']);
  const s2 = applyZotero(p, 'u', [e(4, 'Střih II')], undefined, 4);
  eq('… it differs from Zotera\'s, so an update keeps it (the user\'s edit wins)', [s2.kept, researchOf(p).refs[0].title], [1, 'Střih']);
  // An edit through the app's own path keeps the link (and so the edit counts).
  const { updateRef } = await import('../src/research');
  const p2: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  applyZotero(p2, 'u', [e(3, 'Zvuk')], undefined, 3);
  updateRef(p2, researchOf(p2).refs[0].id, { title: 'Zvuk (moje)' });
  const s3 = applyZotero(p2, 'u', [e(4, 'Zvuk II')], undefined, 4);
  eq('… an edit in the app (updateRef) keeps the link: kept', [researchOf(p2).refs[0].zotero?.key, s3.kept, researchOf(p2).refs[0].title], ['BOOK0009', 1, 'Zvuk (moje)']);
}
{
  // A collection's mark is its own: a chosen item imported later (a newer library version) doesn't hide the
  // collection's new item; a collection without quotations: its deleted newest source doesn't come back.
  const items: FItem[] = [book('COLB0001', 100, 'První', { colls: ['COLL0002'] })];
  const lib = library(items);
  const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
  const c1 = new ZoteroClient(lib.t, 'web');
  await c1.libraries();
  const k1 = await c1.collectionKeys('u', 'COLL0002');
  applyZotero(p, 'u', (await readEntries(c1, 'u', k1, 'COLL0002')).entries, undefined, c1.libVersion('u'), new Set(['COLL0002']));
  items.push(book('COLB0002', 150, 'Druhá', { colls: ['COLL0002'] }));
  items.push(book('SOLO0001', 200, 'Samostatná'));
  const c2 = new ZoteroClient(lib.t, 'web');
  await c2.libraries();
  applyZotero(p, 'u', (await readEntries(c2, 'u', ['SOLO0001'])).entries, undefined, c2.libVersion('u'));
  const up = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s = applyZotero(p, 'u', up[0].entries, undefined, up[0].lv, up[0].listed);
  eq('a collection\'s new item comes though a newer item was imported alone before', [s.added, researchOf(p).refs.map((x) => x.title)], [1, ['První', 'Samostatná', 'Druhá']]);
  const rr = researchOf(p).refs;
  rr.splice(rr.findIndex((x) => x.title === 'Druhá'), 1);
  const up2 = await readUpdate(new ZoteroClient(lib.t, 'web'), p);
  const s2 = applyZotero(p, 'u', up2[0].entries, undefined, up2[0].lv, up2[0].listed);
  eq('… deleted here (a collection without quotations): not back', [s2.added, researchOf(p).refs.map((x) => x.title)], [0, ['První', 'Samostatná']]);
}
{
  // A collection bigger than an import may be: told, never cut quietly.
  const many: FItem[] = Array.from({ length: 1001 }, (_, i) => book(`B${String(i).padStart(7, '0')}`, 5, `Kniha ${i}`, { colls: ['COLL0003'] }));
  const lib = library(many);
  const cl = new ZoteroClient(lib.t, 'web');
  await cl.libraries();
  await rejects('a collection of more than 1000 items: big-collection (not cut quietly)', () => cl.collectionKeys('u', 'COLL0003'), 'big-collection');
  eq('… known from the first page (Total-Results), no more requests', lib.log.filter((x) => x.path.includes('/collections/COLL0003/')).length, 1);
}

// ---------------------------------------------------------------- the desktop: the app's commands (faked)
{
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  let answer: (cmd: string, args: Record<string, unknown>) => unknown = () => undefined;
  const g = globalThis as unknown as Record<string, unknown>;
  // The app's desktop check (fileio isTauri) looks at window.
  const hadWindow = 'window' in g;
  if (!hadWindow) g.window = globalThis;
  g.__TAURI_INTERNALS__ = {
    async invoke(cmd: string, args: Record<string, unknown>) {
      calls.push({ cmd, args });
      return answer(cmd, args);
    },
  };
  const s = secretStore();
  answer = (cmd) => (cmd === 'secret_has' ? true : null);
  eq('keychain: persistent, has via the command', [s.persistent, await s.has('zotero')], [true, true]);
  await s.set('zotero', FAKE_KEY);
  await s.remove('zotero');
  eq('… only the narrow commands (no command ever reads the key back)', calls.map((c) => c.cmd), ['secret_has', 'secret_set', 'secret_delete']);
  await rejects('… a key of a wrong shape never reaches the command', () => s.set('zotero', 'short'), 'secret:invalid');
  eq('… (nothing sent)', calls.length, 3);
  answer = () => {
    throw 'unavailable';
  };
  await rejects('… the command\'s code becomes the error', () => s.has('zotero'), 'secret:unavailable');
  answer = () => {
    throw new Error('Credential Manager: some text');
  };
  await rejects('… an unknown error = unavailable (its text never shown)', () => s.has('zotero'), 'secret:unavailable');
  calls.length = 0;
  const t = desktopTransport();
  answer = () => ({ status: 200, body: '[]', version: 7 });
  const r = await t('local', '/users/0/items/top', [['limit', '1']]);
  eq('desktop transport: the one command, source/path/query only', [calls.map((c) => [c.cmd, Object.keys(c.args).sort()]), r.version], [[['zotero_get', ['path', 'query', 'source']]], 7]);
  await rejects('… a path outside the list: refused before the command', () => t('web', '/users/1/items/ABCD2345/file', []), 'refused');
  eq('… (not sent)', calls.length, 1);
  answer = () => {
    throw 'not-running';
  };
  await rejects('… the command\'s code', () => t('local', '/users/0/items', []), 'not-running');
  answer = () => {
    throw 'write-key';
  };
  await rejects('… a code the command never sends = offline', () => t('local', '/users/0/items', []), 'offline');
  answer = () => ({ status: '200' });
  await rejects('… an answer of another shape = not Zotero', () => t('local', '/users/0/items', []), 'not-zotero');
  delete g.__TAURI_INTERNALS__;
  if (!hadWindow) delete g.window;
}

// ---------------------------------------------------------------- the local program and zotero.org: csljson × source × annotations (#589)
{
  type Answers = Record<string, Record<string, unknown>[]>;
  const load = (n: string): Answers => JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixtures', n), 'utf8')) as Answers;
  const files: Record<ZoteroSource, Answers> = { web: load('zotero-web.json'), local: load('zotero-local.json') };
  const CSL = files.web['/users/4242/items'][0].csljson;
  const serve = (a: Answers) =>
    fake((path, q) => {
      if (path === '/keys/current') return keyInfo({ user: { library: true } });
      if (path.endsWith('/items/top')) return ok([]);
      if (path.endsWith('/groups')) return ok([]);
      const list = a[q.has('itemType') ? path + '?itemType=' + q.get('itemType') : path];
      const start = Number(q.get('start') ?? 0);
      return list && ok(list.slice(start, start + Number(q.get('limit') ?? 100)), { total: list.length, version: 10 });
    });
  const FULL = { type: 'article-journal', title: 'Vymyšlený film', authors: [{ family: 'Příkladová', given: 'Jana' }], year: '2021', container: 'Ukázkový časopis', publisher: 'Ukázkové nakladatelství', place: 'Praha', volume: '7', issue: '2', pages: '11–25', doi: '10.1234/vymysleno', isbn: '978-80-00-00000-0', lang: 'cs' };
  const BARE = { type: 'other', title: 'Vymyšlený film', authors: [] };
  const HIGH = [['První vymyšlený citát.', '12', 'Komentář'], ['Druhý vymyšlený citát.', 'iv', '']];
  const NOTE = ['', '', 'Vymyšlená poznámka'];
  const shapes: [string, unknown, unknown][] = [
    ['an object', CSL, FULL],
    ['a text with a list', JSON.stringify([CSL]), FULL],
    ['a text with an object', JSON.stringify(CSL), FULL],
    ['a list', [CSL], FULL],
    ['a broken text', '[ {"title": "x"', BARE],
    ['a text of another shape', '["x", 1, null]', BARE],
    ['a text of an empty list', '[]', BARE],
    ['a number', 5, BARE],
    ['nothing', undefined, BARE],
  ];
  for (const source of ['web', 'local'] as const) {
    const base = source === 'web' ? '/users/4242' : '/users/0';
    for (const [name, csljson, want] of shapes) {
      for (const via of ['children', 'list'] as const) {
        const a = structuredClone(files[source]);
        a[base + '/items'][0].csljson = csljson;
        const high = files.web['/users/4242/items/ATTA0001/children'];
        a[base + '/items/ATTA0001/children'] = via === 'children' ? high : [];
        a[base + '/items?itemType=annotation'] = high;
        const att = a[base + '/items/BOOK0001/children'][0] as { meta: { numChildren: number } };
        att.meta.numChildren = via === 'children' ? 2 : 0;
        const f = serve(a);
        const cl = new ZoteroClient(f.t, source);
        await cl.libraries();
        const res = await readEntries(cl, 'u', ['BOOK0001']);
        const e = res.entries[0];
        const asked = f.log.filter((x) => x.q.some(([k]) => k === 'itemType')).length;
        eq(source + ' × ' + name + ' × annotations via ' + via, [e.ref, e.quotes.map((q) => [q.quote ?? '', q.page ?? '', q.text]), asked, res.error], [want, [...(source === 'web' && via === 'list' ? [] : HIGH), NOTE], source === 'local' && via === 'list' ? 1 : 0, undefined]);
      }
    }
    const f = serve(files[source]);
    const cl = new ZoteroClient(f.t, source);
    await cl.libraries();
    const e = (await readEntries(cl, 'u', ['BOOK0001'])).entries[0];
    eq('the sample answers of ' + source + ': the whole source, its highlights and note only', [e.ref, e.quotes.map((q) => q.key)], [FULL, ['ANNO0001', 'ANNO0002', 'NOTE0001']]);
  }

  // An attachment that says it has children but answers with none: the list too.
  {
    const a = structuredClone(files.local);
    (a['/users/0/items/BOOK0001/children'][0] as { meta: { numChildren: number } }).meta.numChildren = 2;
    const res = await readEntries(new ZoteroClient(serve(a).t, 'local'), 'u', ['BOOK0001']);
    eq('local: children promised but empty → the list', res.entries[0].quotes.map((q) => q.key), ['ANNO0001', 'ANNO0002', 'NOTE0001']);
  }

  // Many sources: the list is read once for the whole import, again for the next one; its pages counted.
  {
    const a = structuredClone(files.local);
    const [item] = a['/users/0/items'];
    const [att] = a['/users/0/items/BOOK0001/children'];
    const [, ann] = a['/users/0/items?itemType=annotation'];
    const keyed = (v: Record<string, unknown>, key: string, parentItem?: string) => ({ ...v, key, data: { ...(v.data as object), key, ...(parentItem ? { parentItem } : {}) } });
    a['/users/0/items'] = [1, 2, 3].map((n) => keyed(item, 'BOOK000' + n));
    for (const n of [1, 2, 3]) {
      a['/users/0/items/BOOK000' + n + '/children'] = [keyed(att, 'ATTA000' + n, 'BOOK000' + n)];
      a['/users/0/items/ATTA000' + n + '/children'] = [];
    }
    a['/users/0/items?itemType=annotation'] = Array.from({ length: 150 }, (_, i) => keyed(ann, 'AN' + String(i).padStart(6, '0'), 'ATTA000' + ((i % 3) + 1)));
    // Odd ones among them: a parent of a wrong shape, another type – left out, nothing falls.
    a['/users/0/items?itemType=annotation'].push(keyed(ann, 'ODDA0001', '../x'), keyed(a['/users/0/items/BOOK0001/children'][0], 'ODDA0002', 'ATTA0001'), { ...keyed(ann, 'ODDA0003', 'ATTA0001'), data: { itemType: 'note', note: 'x', parentItem: 'ATTA0001' } }, { x: 1 });
    const f = serve(a);
    const cl = new ZoteroClient(f.t, 'local');
    const res = await readEntries(cl, 'u', ['BOOK0001', 'BOOK0002', 'BOOK0003']);
    const asked = () => f.log.filter((x) => x.q.some(([k]) => k === 'itemType')).length;
    eq('local: 150 annotations and odd ones of 3 sources – two pages read once, each to its source', [res.entries.map((e) => e.quotes.length), asked()], [[50, 50, 50], 2]);
    await readEntries(cl, 'u', ['BOOK0001']);
    eq('… the next import reads them again (new highlights)', asked(), 4);
  }

  // Limits: too many annotations, one answer too big – told, the rest comes; the import doesn't fail.
  {
    const a = structuredClone(files.local);
    const [, ann] = a['/users/0/items?itemType=annotation'];
    const inner = serve(a);
    let pages = 0;
    const endless: ZoteroTransport = async (s, path, q) => {
      if (!q.some(([k]) => k === 'itemType')) return inner.t(s, path, q);
      const start = pages++ * 100;
      return ok(Array.from({ length: 100 }, (_, i) => ({ ...ann, key: 'A' + String(start + i).padStart(7, '0'), data: { itemType: 'annotation', parentItem: 'ATTA0009', annotationText: 'x' } })), { total: 1_000_000 });
    };
    const res = await readEntries(new ZoteroClient(endless, 'local'), 'u', ['BOOK0001']);
    eq('local: a limit on the number of annotations, told', [pages, /některá se nenačetla/.test(res.error ?? ''), res.entries.length], [LOCAL_ANNOTATIONS_MAX / 100, true, 1]);
    const big: ZoteroTransport = async (s, path, q) => {
      if (!q.some(([k]) => k === 'itemType')) return inner.t(s, path, q);
      // 100–199: too big as a hundred; by ten only 150–159 is.
      const [start, limit] = [Number(new Map(q).get('start')), Number(new Map(q).get('limit'))];
      if (start >= 100 && start < 200) {
        if (limit === 100 || start === 150) throw new ZoteroError('too-big');
        return ok(start === 190 ? [files.local['/users/0/items?itemType=annotation'][2], ...Array.from({ length: 9 }, () => ({ x: 1 }))] : Array.from({ length: 10 }, () => ({ x: 1 })), { total: 201 });
      }
      const last = new Map(q).get('start') === '200';
      return ok(last ? [ann] : Array.from({ length: 100 }, (_, i) => ({ ...ann, key: 'B' + String(i).padStart(7, '0'), data: { itemType: 'annotation', parentItem: 'ATTA0009', annotationText: 'x' } })), { total: 201 });
    };
    const res2 = await readEntries(new ZoteroClient(big, 'local'), 'u', ['BOOK0001']);
    eq('local: a page too big – read again by ten, only the ten too big left out and told', [res2.entries[0].quotes.map((q) => q.key), !!res2.error], [['ANNO0002', 'ANNO0001', 'NOTE0001'], true]);
    // The very first page too big, no total known: the same, nothing lost.
    const first: ZoteroTransport = async (s, path, q) => {
      if (new Map(q).get('itemType') && new Map(q).get('limit') === '100') throw new ZoteroError('too-big');
      return inner.t(s, path, q);
    };
    const res3 = await readEntries(new ZoteroClient(first, 'local'), 'u', ['BOOK0001']);
    eq('local: the first page too big – read by ten, all come', [res3.entries[0].quotes.map((q) => q.key), res3.error], [['ANNO0001', 'ANNO0002', 'NOTE0001'], undefined]);
    for (const kind of ['timeout', 'server'] as const) {
      const bad: ZoteroTransport = async (s, path, q) => {
        if (new Map(q).get('itemType')) throw new ZoteroError(kind);
        return inner.t(s, path, q);
      };
      const r6 = await readEntries(new ZoteroClient(bad, 'local'), 'u', ['BOOK0001']);
      eq('local: the list fails (' + kind + ') – the source comes, told', [r6.entries[0].quotes.length, !!r6.error], [1, true]);
    }
    await rejects('… the program closed meanwhile: an error', () => readEntries(new ZoteroClient(async (s, path, q) => { if (new Map(q).get('itemType')) throw new ZoteroError('not-running'); return inner.t(s, path, q); }, 'local'), 'u', ['BOOK0001']), 'not-running');
    // Every answer too big / heavy: the list ends by its own limits, the import goes on.
    let asked = 0;
    const never: ZoteroTransport = async (s, path, q) => {
      if (!new Map(q).get('itemType')) return inner.t(s, path, q);
      asked++;
      throw new ZoteroError('too-big');
    };
    const res4 = await readEntries(new ZoteroClient(never, 'local'), 'u', ['BOOK0001']);
    eq('local: every page too big – ends, told, the source comes', [asked, res4.entries[0].quotes.length, !!res4.error], [LOCAL_ANNOTATIONS_REQUESTS, 1, true]);
    const pad = ' '.repeat(4 * 1024 * 1024);
    const heavy: ZoteroTransport = async (s, path, q) => (new Map(q).get('itemType') ? ok('[' + '{},'.repeat(99) + '{}]' + pad, { total: 100_000 }) : inner.t(s, path, q));
    const res5 = await readEntries(new ZoteroClient(heavy, 'local'), 'u', ['BOOK0001']);
    eq('local: a heavy library – the list stops at half the action\'s data, the source comes', [res5.entries.length, !!res5.error], [1, true]);
    eq('… the last changed first', inner.log.length > 0 && (await (async () => {
      const g = serve(files.local);
      await readEntries(new ZoteroClient(g.t, 'local'), 'u', ['BOOK0001']);
      const q = new Map(g.log.find((x) => x.q.some(([k]) => k === 'itemType'))!.q);
      return [q.get('sort'), q.get('direction')];
    })()), ['dateModified', 'desc']);
  }

  // Sources that came with their title only before: filled in by an update though nothing changed in Zotero.
  {
    const cut = structuredClone(files.local);
    delete cut['/users/0/items'][0].csljson;
    cut['/users/0/items?itemType=annotation'] = [];
    const old = async () => {
      const p: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
      const cl = new ZoteroClient(serve(cut).t, 'local');
      const res = await readEntries(cl, 'u', ['BOOK0001']);
      applyZotero(p, 'u', res.entries, undefined, cl.libVersion('u'));
      return p;
    };
    const update = async (p: Project, a: Answers = files.local) => {
      const [u] = await readUpdate(new ZoteroClient(serve(a).t, 'local'), p);
      return applyZotero(p, 'u', u.entries, undefined, u.lv, u.listed);
    };
    const fields = (p: Project) => {
      const { id: _id, zotero: _z, ...rest } = researchOf(p).refs[0];
      return rest;
    };
    const p = await old();
    eq('before: the title only, the note', [fields(p), researchOf(p).notes.length], [BARE, 1]);
    // The note deleted here meanwhile doesn't come back with the annotations.
    researchOf(p).notes.length = 0;
    const s = await update(p);
    eq('update, the same version: the source whole, its highlights, the deleted note not back', [fields(p), researchOf(p).refs[0].zotero?.ver, s.updated, s.kept, researchOf(p).notes.map((n) => n.quote)], [FULL, 10, 1, 0, HIGH.map((x) => x[0])]);
    researchOf(p).notes.shift();
    const s2 = await update(p);
    eq('… again: nothing new, a highlight deleted here not back', [s2.updated, s2.quotes, s2.kept, researchOf(p).notes.length], [0, 0, 0, 1]);

    const mine = await old();
    researchOf(mine).refs[0].year = '1999';
    const s3 = await update(mine);
    eq('… one the user edited stays (told), its highlights come', [fields(mine), s3.updated, s3.kept, s3.quotes], [{ ...BARE, year: '1999' }, 0, 1, 2]);
    researchOf(mine).notes.length = 0;
    const s4 = await update(mine);
    eq('… told once; what was deleted here not back', [fields(mine), s4.kept, s4.quotes], [{ ...BARE, year: '1999' }, 0, 0]);
    const renamed = await old();
    researchOf(renamed).refs[0].title = 'Můj název';
    const s5 = await update(renamed);
    eq('… a title edited here stays too', [fields(renamed), s5.updated, s5.kept], [{ ...BARE, title: 'Můj název' }, 0, 1]);

    // An older state only adds what is missing: a newer title stays, the version doesn't go back.
    const older = await old();
    const r0 = researchOf(older).refs[0];
    r0.title = 'Novější název';
    r0.zotero = { ...r0.zotero!, ver: 50, sum: refSum(r0) };
    await update(older);
    eq('… an older state: fields filled, the newer title and version stay', [fields(older), researchOf(older).refs[0].zotero?.ver], [{ ...FULL, title: 'Novější název' }, 50]);

    // Still without CSL-JSON (a broken text): nothing written, nothing told.
    const still = await old();
    const before = researchEntries(still);
    const s6 = await update(still, cut);
    eq('… still the title only: nothing written', [diffResearch(before, researchEntries(still)), s6.updated, s6.kept], [null, 0, 0]);
    // zotero.org: a source really of its title only, its highlights deleted here; filled in there later – not back.
    const webEntry = (ver: number, ref: ZoteroEntry['ref'], extra: Partial<ZoteroEntry> = {}): ZoteroEntry => ({ key: 'BOOK0001', ver, ref, quotes: [{ key: 'ANNO0001', ver: 9, title: 't', text: '', quote: 'Citát', ann: true }], ...extra });
    const authored = { type: 'book', title: 'Dokument', authors: [{ family: 'Nová' }] };
    const doc = (extra: Partial<ZoteroEntry> = {}) => {
      const q: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
      applyZotero(q, 'u', [webEntry(10, { type: 'other', title: 'Dokument', authors: [] })], undefined, 10);
      researchOf(q).notes.length = 0;
      return [applyZotero(q, 'u', [webEntry(20, authored, extra)], undefined, 20), q] as const;
    };
    const [s8, q8] = doc();
    eq('… zotero.org, a newer version: filled in, a deleted highlight not back', [s8.updated, s8.quotes, researchOf(q8).refs[0].authors], [1, 0, [{ family: 'Nová' }]]);
    eq('… from the local program (it never sent them before): they come', doc({ local: true })[0].quotes, 1);
    // A broken CSL-JSON under a newer version never takes a whole source back to its title.
    const s9 = applyZotero(q8, 'u', [webEntry(30, { type: 'other', title: 'Dokument', authors: [] }, { part: true })], undefined, 30);
    eq('… a title only never replaces a whole source', [s9.updated, s9.kept, researchOf(q8).refs[0].authors.length], [0, 0, 1]);
    // Completed by hand to the very same content: no edit to tell.
    const same = await old();
    Object.assign(researchOf(same).refs[0], FULL);
    const s10 = await update(same);
    eq('… completed by hand the same: nothing told', [s10.updated, s10.kept], [0, 0]);
    // What was left out is told by an update too.
    const told = serve(files.local);
    const [cutUp] = await readUpdate(new ZoteroClient(async (s, path, q) => { if (new Map(q).get('itemType')) throw new ZoteroError('too-big'); return told.t(s, path, q); }, 'local'), same);
    eq('… an update tells what was left out', /některá se nenačetla/.test(cutUp.error ?? ''), true);
    // The same words on two pages; the file's quotation of page 1 is linked to the highlight of page 1.
    const two: Project = newProject([{ id: 'a', type: 'action', text: 'x' }]);
    applyImport(two, parseCslJson(JSON.stringify([{ title: 'Dvě', author: [{ family: 'Nová' }], note: '„Ano.“ (Nová, 2020, s. 1)' }])));
    const ano = (key: string, page: string) => ({ key, ver: 9, title: 'Ano.', text: '', quote: 'Ano.', page, ann: true as const });
    applyZotero(two, 'u', [{ key: 'BOOK0001', ver: 10, ref: { type: 'other', title: 'Dvě', authors: [{ family: 'Nová' }] }, quotes: [ano('ANNO0009', '9'), ano('ANNO0001', '1')] }], undefined, 10);
    eq('the same words on two pages: each its own, the file\'s linked by its page', researchOf(two).notes.map((n) => [n.page, n.zotero?.key]), [['1', 'ANNO0001'], ['9', 'ANNO0009']]);
    // A highlight already here (a title-only source read well): the other, deleted one stays deleted.
    const had = await old();
    const hz = researchOf(had);
    applyZotero(had, 'u', [{ key: 'BOOK0001', ver: 10, ref: { type: 'other', title: 'Vymyšlený film', authors: [] }, quotes: [{ key: 'ANNO0001', ver: 11, title: 't', text: '', quote: 'První vymyšlený citát.', ann: true }] }], undefined, 10);
    const s7 = await update(had);
    eq('… a source whose highlight is here: a deleted one doesn\'t come back', [s7.updated, s7.quotes, hz.notes.filter((n) => n.quote).length], [1, 0, 1]);
  }
}
eq('the way to Zotero\'s switch in the words of its Czech interface', ['not-running', 'local-off'].map((k) => new ZoteroError(k as 'not-running').message.includes('Úpravy → Nastavení → Pokročilé → Různé → Povolit ostatním aplikacím v tomto počítači komunikovat s Zotero')), [true, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
