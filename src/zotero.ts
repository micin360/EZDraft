/**
 * Zotero connection (#285, D-193): sources and their quotations (highlights in PDFs, notes) read from the
 * user's Zotero – the account on zotero.org with a read-only key (desktop and web) or the Zotero program on
 * this computer (desktop, its local API, no account). Pure logic, testable in Node with a fake server
 * (`ZoteroTransport`); no DOM.
 *
 * Everything Zotero answers is untrusted input (a group's items are written by other people; on the local
 * port any program may listen): JSON parsed and checked item by item, keys and versions by their shape,
 * texts cleaned and cut (HTML of notes to plain text, never into the DOM), counts limited. Nothing from an
 * answer decides an address, a path or a command – the next page is counted here (`start`), the `Link`
 * header is never read, and a library's address is built only from checked numbers.
 *
 * Limits of the API: `Backoff` and `Retry-After` (429 / 503) are kept – waited for briefly, a longer wait
 * ends the action with the time to try again; at most MAX_REQUESTS requests per action.
 *
 * Nothing is ever deleted (D-193): what is gone in Zotero stays in the project. The user's edit wins: a
 * source / quotation whose content differs from what was written from Zotero (its hash) is never overwritten.
 */
import {
  cleanReference,
  cleanResearchNote,
  ZOTERO_KEY_RE,
  RESEARCH_NOTES_MAX,
  RESEARCH_REFS_MAX,
  RNOTE_QUOTE_MAX,
  RNOTE_TEXT_MAX,
  type Project,
  type Reference,
  type ResearchNote,
  type ZoteroLink,
} from './types';
import { cleanShortText } from './shorttext';
import { ensureResearch, newNote, newRef } from './research';
import { cslToRef, findDuplicate, htmlToText } from './refimport';
import { stableStringify } from './cloud/engine';
import { valueHash } from './conflicts';
import { SecretError, withWebSecret } from './secrets';

export type ZoteroSource = 'web' | 'local';

/** One answer of Zotero: its status, body (text) and the headers the client needs. */
export interface ZoteroReply {
  status: number;
  body: string;
  total?: number;
  version?: number;
  backoff?: number;
  retryAfter?: number;
}
/** Sends one GET to Zotero (desktop: the app's command; web: fetch). Rejects with a ZoteroError. */
export type ZoteroTransport = (source: ZoteroSource, path: string, query: [string, string][]) => Promise<ZoteroReply>;

export const ZOTERO_WEB = 'https://api.zotero.org';
/** At most this big an answer (the app's command keeps the same limit). */
export const ZOTERO_MAX_BYTES = 5 * 1024 * 1024;
/** At most this many requests for one action (an import, an update). */
export const MAX_REQUESTS = 1500;
/** A wait asked by Zotero up to this long is waited for; longer ends the action. */
export const MAX_WAIT_S = 60;
/** At most this many items of one import (the dialog's choice, a collection). */
export const IMPORT_MAX_ITEMS = 1000;

// ------------------------------------------------------------------ errors

export type ZoteroErrorKind =
  | 'offline'
  | 'timeout'
  | 'not-running'
  | 'local-off'
  | 'no-key'
  | 'bad-key'
  | 'write-key'
  | 'no-library'
  | 'not-zotero'
  | 'busy'
  | 'too-much'
  | 'too-big'
  | 'refused'
  | 'unsupported'
  | 'server';

const LOCAL_HOW = 'V Zoteru zvolte Úpravy → Nastavení → Pokročilé a zaškrtněte „Povolit jiným aplikacím v tomto počítači komunikovat se Zoterem“.';

/** An error of the Zotero connection; its message is fixed Czech text (never a key, never an answer's text). */
export class ZoteroError extends Error {
  constructor(
    readonly kind: ZoteroErrorKind,
    /** busy: seconds to try again in; server: the HTTP status. */
    readonly n = 0,
  ) {
    super(zoteroErrorText(kind, n));
    this.name = 'ZoteroError';
  }
}

export function zoteroErrorText(kind: ZoteroErrorKind, n = 0): string {
  switch (kind) {
    case 'offline':
      return 'Zotero teď není dostupné – zkontrolujte připojení k internetu.';
    case 'timeout':
      return 'Zotero neodpovědělo včas. Zkuste to za chvíli znovu.';
    case 'not-running':
      return `Program Zotero v tomto počítači neběží, nebo nemá zapnuté propojení s jinými aplikacemi. ${LOCAL_HOW}`;
    case 'local-off':
      return `Program Zotero běží, ale nemá zapnuté propojení s jinými aplikacemi. ${LOCAL_HOW}`;
    case 'no-key':
      return 'Není vložený klíč ze zotero.org – vložte ho v Nastavení → Zotero.';
    case 'bad-key':
      return 'Zotero klíč odmítlo – je neplatný nebo byl zrušen. Vytvořte na zotero.org nový klíč jen pro čtení a vložte ho v Nastavení → Zotero.';
    case 'write-key':
      return 'Tento klíč umí do Zotera i zapisovat. EZDraft z bezpečnostních důvodů přijímá jen klíč jen pro čtení – na zotero.org u klíče vypněte zápis („Allow write access“, i u skupin), nebo vytvořte nový klíč.';
    case 'no-library':
      return 'Klíč nemá přístup k žádné knihovně. Na zotero.org u klíče povolte čtení knihovny („Allow library access“).';
    case 'not-zotero':
      return 'Na adrese Zotera odpověděl jiný program, nebo odpověď nemá tvar dat Zotera. Nic se nenačetlo.';
    case 'busy':
      return `Zotero teď žádá o pauzu – zkuste to znovu za ${Math.max(1, Math.ceil(n))} s.`;
    case 'too-much':
      return 'Na jednu akci je to na Zotero příliš mnoho požadavků – importujte menší část knihovny.';
    case 'too-big':
      return 'Odpověď Zotera je příliš velká – importujte menší část knihovny.';
    case 'refused':
      return 'Tento požadavek na Zotero aplikace neposílá.';
    case 'unsupported':
      return 'Program Zotero v počítači jde číst jen v aplikaci pro Windows.';
    default:
      return `Zotero odpovědělo chybou (${n}). Zkuste to později.`;
  }
}

const KINDS: readonly ZoteroErrorKind[] = ['offline', 'timeout', 'not-running', 'local-off', 'no-key', 'bad-key', 'write-key', 'no-library', 'not-zotero', 'busy', 'too-much', 'too-big', 'refused', 'unsupported', 'server'];

// ------------------------------------------------------------------ what may be asked (the app's command checks the same)

const KEY = '[A-Z0-9]{8}';
const LIB = '(?:users|groups)/[0-9]{1,12}';
const PATH_RE = new RegExp(
  `^/(?:${LIB}/(?:items|items/top|items/${KEY}/children|collections|collections/top|collections/${KEY}/collections|collections/${KEY}/items|collections/${KEY}/items/top)|users/[0-9]{1,12}/groups)$`,
);

/** A path Zotero may be asked for: libraries' items, collections and groups only (and the key's own info on the web). */
export function zoteroPathOk(source: ZoteroSource, path: string): boolean {
  if (path === '/keys/current') return source === 'web';
  return PATH_RE.test(path);
}

const QUERY_RULES: Record<string, (v: string) => boolean> = {
  format: (v) => v === 'json' || v === 'keys' || v === 'versions',
  include: (v) => v === 'data' || v === 'csljson' || v === 'data,csljson',
  limit: (v) => /^[0-9]{1,3}$/.test(v) && +v >= 1 && +v <= 100,
  start: (v) => /^[0-9]{1,7}$/.test(v),
  since: (v) => /^[0-9]{1,15}$/.test(v),
  itemKey: (v) => new RegExp(`^${KEY}(?:,${KEY}){0,49}$`).test(v),
  itemType: (v) => /^-?[a-zA-Z]{1,30}$/.test(v),
  q: (v) => v.length >= 1 && v.length <= 200 && !/[\u0000-\u001f]/.test(v),
  qmode: (v) => v === 'titleCreatorYear' || v === 'everything',
  sort: (v) => v === 'title' || v === 'dateModified' || v === 'dateAdded' || v === 'creator' || v === 'date',
  direction: (v) => v === 'asc' || v === 'desc',
};

/** The query's parameters: only known ones, each once, each by its rule. */
export function zoteroQueryOk(query: readonly [string, string][]): boolean {
  if (query.length > 10) return false;
  const seen = new Set<string>();
  for (const [k, v] of query) {
    const rule = Object.prototype.hasOwnProperty.call(QUERY_RULES, k) ? QUERY_RULES[k] : undefined;
    if (!rule || seen.has(k) || typeof v !== 'string' || !rule(v)) return false;
    seen.add(k);
  }
  return true;
}

// ------------------------------------------------------------------ transports

const intOrUndef = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const headerInt = (h: string | null): number | undefined => (h !== null && /^\s*[0-9]{1,15}\s*$/.test(h) ? Number(h) : undefined);

/**
 * The key's info as it may reach the rest of the app: its user's number and access only – never the key
 * itself (Zotero repeats it in the answer) nor the account's name.
 */
export function keyInfoOnly(body: string): string {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return '{}';
  }
  if (!isObj(v)) return '{}';
  const out: Record<string, unknown> = {};
  if (typeof v.userID === 'number' || typeof v.userID === 'string') out.userID = v.userID;
  if (isObj(v.access)) out.access = v.access;
  return JSON.stringify(out);
}

/** The web: fetch to api.zotero.org with the key from this page's memory; no cookies, no redirects. */
export function webTransport(f: typeof fetch = (...a) => fetch(...a)): ZoteroTransport {
  return async (source, path, query) => {
    if (source !== 'web') throw new ZoteroError('unsupported');
    if (!zoteroPathOk('web', path) || !zoteroQueryOk(query)) throw new ZoteroError('refused');
    const url = new URL(ZOTERO_WEB + path);
    for (const [k, v] of query) url.searchParams.append(k, v);
    try {
      return await withWebSecret('zotero', async (key) => {
        let res: Response;
        try {
          res = await f(url.href, {
            method: 'GET',
            headers: { 'Zotero-API-Key': key, 'Zotero-API-Version': '3' },
            redirect: 'error',
            credentials: 'omit',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
            ...(typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? { signal: AbortSignal.timeout(20_000) } : {}),
          });
        } catch (e) {
          throw new ZoteroError(e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'offline');
        }
        const len = headerInt(res.headers.get('Content-Length'));
        if (len !== undefined && len > ZOTERO_MAX_BYTES) throw new ZoteroError('too-big');
        const text = await res.text();
        if (text.length > ZOTERO_MAX_BYTES) throw new ZoteroError('too-big');
        const h = (n: string) => headerInt(res.headers.get(n));
        return {
          status: res.status,
          body: path === '/keys/current' ? keyInfoOnly(text) : text,
          total: h('Total-Results'),
          version: h('Last-Modified-Version'),
          backoff: h('Backoff'),
          retryAfter: h('Retry-After'),
        };
      });
    } catch (e) {
      if (e instanceof SecretError) throw new ZoteroError('no-key');
      throw e;
    }
  };
}

/** An answer of the app's command, checked (anything else = not Zotero's). */
export function readReply(v: unknown): ZoteroReply {
  if (!isObj(v) || typeof v.status !== 'number' || typeof v.body !== 'string') throw new ZoteroError('not-zotero');
  return { status: v.status, body: v.body, total: intOrUndef(v.total), version: intOrUndef(v.version), backoff: intOrUndef(v.backoff), retryAfter: intOrUndef(v.retryAfter) };
}

/** The desktop: the app's command `zotero_get` (the key never leaves the app's own code). */
export function desktopTransport(): ZoteroTransport {
  return async (source, path, query) => {
    if (!zoteroPathOk(source, path) || !zoteroQueryOk(query)) throw new ZoteroError('refused');
    const core = await import('@tauri-apps/api/core');
    let raw: unknown;
    try {
      raw = await core.invoke('zotero_get', { source, path, query });
    } catch (e) {
      throw new ZoteroError(KINDS.includes(e as ZoteroErrorKind) ? (e as ZoteroErrorKind) : 'offline');
    }
    return readReply(raw);
  };
}

// ------------------------------------------------------------------ data read from Zotero

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const safeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const sv = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A library: 'u' (the user's own) or 'g<number>' (a group); `name` for the dialog only, never stored. */
export interface ZoteroLibrary {
  lib: string;
  name: string;
}
export interface ZoteroCollection {
  key: string;
  name: string;
  parent?: string;
  items: number;
}
/** An item as the dialog lists it. */
export interface ZoteroListItem {
  key: string;
  title: string;
  creators: string;
  year: string;
  type: string;
}
/** An item with its data (a regular item: a source). */
export interface ZoteroItem {
  key: string;
  ver: number;
  type: string;
  children: number;
  data: Record<string, unknown>;
  csl: Record<string, unknown> | null;
}
/** A quotation or a note read from a child of an item (an annotation of its PDF, a note). */
export interface ZoteroQuote {
  key: string;
  ver: number;
  title: string;
  text: string;
  quote?: string;
  page?: string;
}

const NOT_SOURCES = new Set(['note', 'attachment', 'annotation']);

/** One item of an answer, checked; null = not an item of Zotero's shape. */
export function readItem(v: unknown): ZoteroItem | null {
  if (!isObj(v) || typeof v.key !== 'string' || !ZOTERO_KEY_RE.test(v.key) || !safeInt(v.version) || !isObj(v.data)) return null;
  const d = v.data;
  if (typeof d.itemType !== 'string' || !/^[a-zA-Z]{1,30}$/.test(d.itemType)) return null;
  if (d.key !== undefined && d.key !== v.key) return null;
  const meta = isObj(v.meta) ? v.meta : {};
  return { key: v.key, ver: v.version, type: d.itemType, children: safeInt(meta.numChildren) ? Math.min(meta.numChildren, 100_000) : 0, data: d, csl: isObj(v.csljson) ? v.csljson : null };
}

/** A JSON list of Zotero's objects; anything else = not Zotero. */
function readList(body: string): unknown[] {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    throw new ZoteroError('not-zotero');
  }
  if (!Array.isArray(v)) throw new ZoteroError('not-zotero');
  return v;
}

const looksHtml = (s: string) => /<[a-z][\s\S]*>/i.test(s);
const plainOf = (s: string, max: number) => {
  const cut = s.length > max * 4 ? s.slice(0, max * 4) : s;
  return (looksHtml(cut) ? htmlToText(cut) : cut).slice(0, max).trim();
};

/** A child of an item as a quotation / note; null for an attachment, an image without a comment, unknown types. */
export function readQuote(it: ZoteroItem): ZoteroQuote | null {
  const d = it.data;
  if (it.type === 'note') {
    const text = plainOf(sv(d.note), RNOTE_TEXT_MAX);
    if (!text) return null;
    return { key: it.key, ver: it.ver, title: cleanShortText(text.split('\n')[0], 80), text };
  }
  if (it.type !== 'annotation') return null;
  const quote = plainOf(sv(d.annotationText), RNOTE_QUOTE_MAX);
  const text = plainOf(sv(d.annotationComment), RNOTE_TEXT_MAX);
  if (!quote && !text) return null;
  const page = cleanShortText(sv(d.annotationPageLabel), 40);
  return { key: it.key, ver: it.ver, title: cleanShortText(quote || text, 80), text, ...(quote ? { quote } : {}), ...(page ? { page } : {}) };
}

/** A regular item as a source; null without a title and an author. */
export function readSource(it: ZoteroItem): Omit<Reference, 'id'> | null {
  if (NOT_SOURCES.has(it.type)) return null;
  const ref = it.csl ? cslToRef(it.csl) : null;
  if (ref) return ref;
  const title = sv(it.data.title);
  return title ? { type: 'other', title, authors: [] } : null;
}

// ------------------------------------------------------------------ the client

export interface ZoteroClientOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxRequests?: number;
  /** Told when the client waits for Zotero (seconds), e.g. for a countdown. */
  onWait?: (seconds: number) => void;
}

/** One action's client: counts its requests and keeps Zotero's Backoff for all of them. */
export class ZoteroClient {
  requests = 0;
  /** The newest library version seen per library in this action (Last-Modified-Version, else the items' own). */
  private readonly versions = new Map<string, number>();
  private backoffUntil = 0;
  /** The user's number on zotero.org (web) – in memory only, never stored. */
  private userId: string | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxRequests: number;

  constructor(
    private readonly transport: ZoteroTransport,
    readonly source: ZoteroSource,
    private readonly opts: ZoteroClientOptions = {},
  ) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => Date.now());
    this.maxRequests = opts.maxRequests ?? MAX_REQUESTS;
  }

  private async wait(seconds: number) {
    if (seconds > MAX_WAIT_S) throw new ZoteroError('busy', seconds);
    if (seconds <= 0) return;
    this.opts.onWait?.(seconds);
    await this.sleep(seconds * 1000);
  }

  /** One GET; 429 / 503 waited for (twice at most), Backoff kept for the following requests. */
  async get(path: string, query: [string, string][] = []): Promise<ZoteroReply> {
    if (!zoteroPathOk(this.source, path) || !zoteroQueryOk(query)) throw new ZoteroError('refused');
    for (let attempt = 0; ; attempt++) {
      const left = Math.ceil((this.backoffUntil - this.now()) / 1000);
      if (left > 0) await this.wait(left);
      if (++this.requests > this.maxRequests) throw new ZoteroError('too-much');
      const r = await this.transport(this.source, path, query);
      if (r.backoff) this.backoffUntil = Math.max(this.backoffUntil, this.now() + Math.min(r.backoff, 86_400) * 1000);
      if (r.status === 429 || r.status === 503) {
        const s = Math.min(r.retryAfter ?? r.backoff ?? 10, 86_400);
        if (attempt >= 2) throw new ZoteroError('busy', s);
        await this.wait(s);
        continue;
      }
      if (r.status === 403) throw new ZoteroError(this.source === 'local' ? 'local-off' : 'bad-key');
      if (r.status === 404) return r;
      if (r.status < 200 || r.status >= 300) throw new ZoteroError('server', r.status);
      return r;
    }
  }

  private seen(lib: string, v: number | undefined) {
    if (v !== undefined && Number.isSafeInteger(v) && v > (this.versions.get(lib) ?? 0)) this.versions.set(lib, v);
  }
  /** The library's version as this action saw it (0 = none seen). */
  libVersion(lib: string): number {
    return this.versions.get(lib) ?? 0;
  }

  /** The address of a library ('u' / 'g<number>'): built from checked numbers only. */
  libPath(lib: string): string {
    if (lib === 'u') {
      if (this.source === 'local') return '/users/0';
      if (!this.userId) throw new ZoteroError('no-library');
      return `/users/${this.userId}`;
    }
    const m = /^g([1-9][0-9]{0,11})$/.exec(lib);
    if (!m) throw new ZoteroError('refused');
    return `/groups/${m[1]}`;
  }

  /**
   * The libraries this source can read: the user's own and the groups. Web: the key is checked first – one
   * that can write is refused (D-193), one without access to any library too.
   */
  async libraries(): Promise<ZoteroLibrary[]> {
    let base: string;
    let groupOk: (id: string) => boolean = () => true;
    const out: ZoteroLibrary[] = [];
    if (this.source === 'web') {
      const r = await this.get('/keys/current');
      if (r.status === 404) throw new ZoteroError('bad-key');
      let v: unknown;
      try {
        v = JSON.parse(keyInfoOnly(r.body));
      } catch {
        throw new ZoteroError('not-zotero');
      }
      if (!isObj(v)) throw new ZoteroError('not-zotero');
      const uid = typeof v.userID === 'number' ? String(v.userID) : sv(v.userID);
      if (!/^[1-9][0-9]{0,11}$/.test(uid)) throw new ZoteroError('not-zotero');
      const access = isObj(v.access) ? v.access : {};
      const user = isObj(access.user) ? access.user : {};
      const groups = isObj(access.groups) ? access.groups : {};
      if (user.write === true || Object.values(groups).some((g) => isObj(g) && g.write === true)) throw new ZoteroError('write-key');
      this.userId = uid;
      if (user.library === true) out.push({ lib: 'u', name: 'Moje knihovna' });
      const all = isObj(groups.all) ? groups.all : null;
      groupOk = (id) => all?.library === true || (isObj(groups[id]) && (groups[id] as Record<string, unknown>).library === true);
      if (!all && !Object.keys(groups).some((k) => /^[0-9]+$/.test(k))) {
        if (!out.length) throw new ZoteroError('no-library');
        return out;
      }
      base = `/users/${uid}`;
    } else {
      // The local program: its answer must be Zotero's (a list of items) before anything else is read.
      readList((await this.get('/users/0/items/top', [['limit', '1'], ['format', 'json']])).body);
      out.push({ lib: 'u', name: 'Moje knihovna' });
      base = '/users/0';
    }
    // Groups: a failure here (an older local Zotero) leaves only the user's library.
    try {
      for (let start = 0; start < 1000; start += 100) {
        const r = await this.get(`${base}/groups`, [['limit', '100'], ['start', String(start)]]);
        if (r.status === 404) break;
        const list = readList(r.body);
        for (const g of list) {
          if (!isObj(g)) continue;
          const id = safeInt(g.id) ? String(g.id) : '';
          const data = isObj(g.data) ? g.data : {};
          if (!/^[1-9][0-9]{0,11}$/.test(id) || !groupOk(id)) continue;
          out.push({ lib: `g${id}`, name: cleanShortText(sv(data.name), 120) || `Skupina ${id}` });
        }
        if (list.length < 100 || (r.total !== undefined && start + 100 >= r.total)) break;
      }
    } catch (e) {
      if (!(e instanceof ZoteroError) || e.kind === 'busy' || e.kind === 'too-much') throw e;
    }
    if (!out.length) throw new ZoteroError('no-library');
    return out;
  }

  /** Pages of a list (100 a page, at most `max` objects). */
  private async pages(path: string, query: [string, string][], max: number): Promise<{ list: unknown[]; total: number }> {
    const list: unknown[] = [];
    let total = 0;
    for (let start = 0; list.length < max; start += 100) {
      const r = await this.get(path, [...query, ['limit', '100'], ['start', String(start)]]);
      if (r.status === 404) break;
      const page = readList(r.body);
      total = r.total ?? Math.max(total, start + page.length);
      list.push(...page);
      if (page.length < 100 || start + 100 >= total) break;
    }
    return { list: list.slice(0, max), total };
  }

  /** The library's collections (at most 2000). */
  async collections(lib: string): Promise<ZoteroCollection[]> {
    const { list } = await this.pages(`${this.libPath(lib)}/collections`, [['format', 'json']], 2000);
    const out: ZoteroCollection[] = [];
    for (const c of list) {
      if (!isObj(c) || typeof c.key !== 'string' || !ZOTERO_KEY_RE.test(c.key) || !isObj(c.data)) continue;
      const parent = sv(c.data.parentCollection);
      const meta = isObj(c.meta) ? c.meta : {};
      out.push({ key: c.key, name: cleanShortText(sv(c.data.name), 200) || 'Bez názvu', ...(ZOTERO_KEY_RE.test(parent) ? { parent } : {}), items: safeInt(meta.numItems) ? meta.numItems : 0 });
    }
    return out;
  }

  /** One page of the top items of a library or a collection (for the dialog's list), optionally found by `q`. */
  async listItems(lib: string, o: { coll?: string; q?: string; start?: number } = {}): Promise<{ items: ZoteroListItem[]; total: number }> {
    if (o.coll && !ZOTERO_KEY_RE.test(o.coll)) throw new ZoteroError('refused');
    const path = `${this.libPath(lib)}${o.coll ? `/collections/${o.coll}` : ''}/items/top`;
    const query: [string, string][] = [['format', 'json'], ['include', 'data'], ['sort', 'title'], ['limit', '100'], ['start', String(Math.max(0, Math.floor(o.start ?? 0)))]];
    const q = (o.q ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    if (q) query.push(['q', q]);
    const r = await this.get(path, query);
    if (r.status === 404) return { items: [], total: 0 };
    const items: ZoteroListItem[] = [];
    for (const v of readList(r.body)) {
      const it = readItem(v);
      if (!it || NOT_SOURCES.has(it.type)) continue;
      const meta = isObj((v as Record<string, unknown>).meta) ? ((v as Record<string, unknown>).meta as Record<string, unknown>) : {};
      items.push({
        key: it.key,
        title: cleanShortText(sv(it.data.title), 300) || 'Bez názvu',
        creators: cleanShortText(sv(meta.creatorSummary), 120),
        year: cleanShortText(sv(meta.parsedDate), 10).slice(0, 4),
        type: it.type,
      });
    }
    return { items, total: r.total ?? items.length };
  }

  /** The keys of a collection's top items (at most IMPORT_MAX_ITEMS). */
  async collectionKeys(lib: string, coll: string): Promise<string[]> {
    if (!ZOTERO_KEY_RE.test(coll)) throw new ZoteroError('refused');
    const keys: string[] = [];
    for (let start = 0; keys.length < IMPORT_MAX_ITEMS; start += 100) {
      const r = await this.get(`${this.libPath(lib)}/collections/${coll}/items/top`, [['format', 'keys'], ['limit', '100'], ['start', String(start)]]);
      if (r.status === 404) break;
      const page = r.body.split('\n').map((s) => s.trim()).filter(Boolean);
      if (page.some((k) => !ZOTERO_KEY_RE.test(k))) throw new ZoteroError('not-zotero');
      this.seen(lib, r.version);
      keys.push(...page);
      if (page.length < 100 || (r.total !== undefined && start + 100 >= r.total)) break;
    }
    return [...new Set(keys)].slice(0, IMPORT_MAX_ITEMS);
  }

  /** Items by their keys (with data and CSL-JSON), 50 a request; a key Zotero no longer has is left out. */
  async items(lib: string, keys: readonly string[]): Promise<ZoteroItem[]> {
    const ok = [...new Set(keys.filter((k) => ZOTERO_KEY_RE.test(k)))];
    const out: ZoteroItem[] = [];
    for (let i = 0; i < ok.length; i += 50) {
      const r = await this.get(`${this.libPath(lib)}/items`, [['format', 'json'], ['include', 'data,csljson'], ['itemKey', ok.slice(i, i + 50).join(',')], ['limit', '50']]);
      if (r.status === 404) continue;
      this.seen(lib, r.version);
      for (const v of readList(r.body)) {
        const it = readItem(v);
        if (it && ok.includes(it.key)) {
          this.seen(lib, it.ver);
          out.push(it);
        }
      }
    }
    return out;
  }

  /** The quotations and notes of an item: its notes and the annotations of its attachments (PDF, EPUB …). */
  async quotes(lib: string, item: ZoteroItem): Promise<ZoteroQuote[]> {
    if (!item.children) return [];
    const out: ZoteroQuote[] = [];
    const kids = await this.pages(`${this.libPath(lib)}/items/${item.key}/children`, [['format', 'json'], ['include', 'data']], 500);
    for (const v of kids.list) {
      const it = readItem(v);
      if (!it) continue;
      if (it.type === 'attachment' && it.children) {
        const ann = await this.pages(`${this.libPath(lib)}/items/${it.key}/children`, [['format', 'json'], ['include', 'data']], 2000);
        for (const a of ann.list) {
          const x = readItem(a);
          const q = x && readQuote(x);
          if (q) {
            this.seen(lib, q.ver);
            out.push(q);
          }
        }
      } else {
        const q = readQuote(it);
        if (q) {
          this.seen(lib, q.ver);
          out.push(q);
        }
      }
    }
    return out;
  }
}

// ------------------------------------------------------------------ into the project

/** What was read for one source: the item, its quotations and the collection it was imported with. */
export interface ZoteroEntry {
  key: string;
  ver: number;
  ref: Omit<Reference, 'id'>;
  quotes: ZoteroQuote[];
  coll?: string;
}

export interface ZoteroSummary {
  added: number;
  updated: number;
  /** Sources changed in Zotero that the user edited here – left as they are (D-193). */
  kept: number;
  quotes: number;
  quotesUpdated: number;
  quotesKept: number;
  errors: string[];
}

const refContent = (r: Reference) => {
  const { id: _id, zotero: _z, ...rest } = r;
  return rest;
};
const noteContent = (n: ResearchNote) => ({ title: n.title, text: n.text, quote: n.quote, page: n.page });
/** The hash of what was written from Zotero (another one = an edit here). */
export const refSum = (r: Reference): string => valueHash(stableStringify(refContent(r)));
export const noteSum = (n: ResearchNote): string => valueHash(stableStringify(noteContent(n)));

/**
 * The project's links to Zotero by library: the sources' item keys, the collections imported whole and the
 * newest version written from it or seen when writing (`mark`, ZoteroLink.lv) – an item of such a collection is
 * new when Zotero changed it after that (added to the collection = a new version): a source the user deleted
 * here doesn't come back.
 */
export function zoteroLinks(p: Pick<Project, 'research'>): Map<string, { keys: string[]; colls: string[]; mark: number }> {
  const out = new Map<string, { keys: string[]; colls: string[]; mark: number }>();
  for (const r of p.research?.refs ?? []) {
    const z = r.zotero;
    if (!z) continue;
    const x = out.get(z.lib) ?? { keys: [], colls: [], mark: 0 };
    if (!x.keys.includes(z.key)) x.keys.push(z.key);
    if (z.coll && !x.colls.includes(z.coll)) x.colls.push(z.coll);
    x.mark = Math.max(x.mark, z.ver, z.lv ?? 0);
    out.set(z.lib, x);
  }
  for (const n of p.research?.notes ?? []) {
    const x = n.zotero && out.get(n.zotero.lib);
    if (x) x.mark = Math.max(x.mark, n.zotero!.ver, n.zotero!.lv ?? 0);
  }
  return out;
}

/**
 * Puts what was read from one library into the project: a source linked to its item is updated when it
 * changed in Zotero and the user hasn't edited it here (else kept, counted); an unlinked duplicate (a file
 * import, a source by hand) gets the link and Zotero's fields; else a new source. Quotations the same way,
 * per annotation / note. Nothing is ever deleted. The caller records it as one step of Zpět.
 */
export function applyZotero(p: Project, lib: string, entries: readonly ZoteroEntry[], now = new Date().toISOString(), libVersion = 0): ZoteroSummary {
  const r = ensureResearch(p);
  /** The library's version on every link written now (ZoteroLink.lv). */
  const lv = Number.isSafeInteger(libVersion) && libVersion > 0 ? { lv: libVersion } : {};
  const sum: ZoteroSummary = { added: 0, updated: 0, kept: 0, quotes: 0, quotesUpdated: 0, quotesKept: 0, errors: [] };
  let full = false;
  const linked = (z: ZoteroLink | undefined, key: string) => !!z && z.lib === lib && z.key === key;
  for (const e of entries) {
    if (!ZOTERO_KEY_RE.test(e.key)) continue;
    let refId: string | undefined;
    const i = r.refs.findIndex((x) => linked(x.zotero, e.key));
    if (i >= 0) {
      const cur = r.refs[i];
      const z = cur.zotero!;
      refId = cur.id;
      const coll = z.coll ?? e.coll;
      if (e.ver !== z.ver) {
        if (refSum(cur) !== z.sum) sum.kept++;
        else {
          const base = cleanReference({ ...e.ref, id: cur.id });
          if (base) {
            r.refs[i] = { ...base, zotero: { lib, key: e.key, ver: e.ver, sum: refSum(base), ...(coll ? { coll } : {}), ...lv } };
            sum.updated++;
          }
        }
      } else if (coll !== z.coll) r.refs[i] = { ...cur, zotero: { ...z, ...(coll ? { coll } : {}), ...lv } };
    } else {
      const dup = findDuplicate(
        r.refs.filter((x) => !x.zotero),
        e.ref,
      );
      if (dup) {
        // What Zotero has replaces the field, what it lacks stays (as an update from a file).
        const has = Object.fromEntries(Object.entries(e.ref).filter(([, v]) => (Array.isArray(v) ? v.length : v !== undefined && v !== '')));
        const base = cleanReference({ ...dup, ...has, id: dup.id, zotero: undefined });
        const j = r.refs.findIndex((x) => x.id === dup.id);
        if (base && j >= 0) {
          r.refs[j] = { ...base, zotero: { lib, key: e.key, ver: e.ver, sum: refSum(base), ...(e.coll ? { coll: e.coll } : {}), ...lv } };
          sum.updated++;
        }
        refId = dup.id;
      } else if (r.refs.length >= RESEARCH_REFS_MAX) {
        full = true;
        continue;
      } else {
        const base = cleanReference({ ...newRef(), ...e.ref, zotero: undefined });
        if (!base) continue;
        r.refs.push({ ...base, zotero: { lib, key: e.key, ver: e.ver, sum: refSum(base), ...(e.coll ? { coll: e.coll } : {}), ...lv } });
        sum.added++;
        refId = base.id;
      }
    }
    if (!refId) continue;
    for (const q of e.quotes) {
      if (!ZOTERO_KEY_RE.test(q.key)) continue;
      const k = r.notes.findIndex((n) => linked(n.zotero, q.key));
      const content = { title: q.title, text: q.text, ...(q.quote ? { quote: q.quote } : {}), ...(q.page ? { page: q.page } : {}) };
      if (k >= 0) {
        const cur = r.notes[k];
        const z = cur.zotero!;
        if (q.ver === z.ver) continue;
        if (noteSum(cur) !== z.sum) {
          sum.quotesKept++;
          continue;
        }
        const { quote: _q, page: _p, ...rest } = cur;
        const next = cleanResearchNote({ ...rest, ...content, ref: refId, updated: now, zotero: undefined });
        if (!next) continue;
        r.notes[k] = { ...next, zotero: { lib, key: q.key, ver: q.ver, sum: noteSum(next), ...lv } };
        sum.quotesUpdated++;
        continue;
      }
      // The same quotation imported from a file before: linked, not added twice.
      const quote = (q.quote ?? '').trim();
      const same = r.notes.findIndex((n) => !n.zotero && n.ref === refId && (quote ? n.quote === quote : !n.quote && n.text === q.text.trim()));
      if (same >= 0) {
        const cur = r.notes[same];
        r.notes[same] = { ...cur, zotero: { lib, key: q.key, ver: q.ver, sum: noteSum(cur), ...lv } };
        continue;
      }
      if (r.notes.length >= RESEARCH_NOTES_MAX) {
        full = true;
        break;
      }
      const n = cleanResearchNote(newNote({ ...content, ref: refId }, now));
      if (!n) continue;
      r.notes.push({ ...n, zotero: { lib, key: q.key, ver: q.ver, sum: noteSum(n), ...lv } });
      sum.quotes++;
    }
  }
  if (full) sum.errors.push('Rešerše je plná (nejvýš 5000 zdrojů a 5000 poznámek) – zbytek se nenačetl.');
  return sum;
}

/** Adds one summary to another (an update of several libraries). */
export function addSummary(a: ZoteroSummary, b: ZoteroSummary): ZoteroSummary {
  return {
    added: a.added + b.added,
    updated: a.updated + b.updated,
    kept: a.kept + b.kept,
    quotes: a.quotes + b.quotes,
    quotesUpdated: a.quotesUpdated + b.quotesUpdated,
    quotesKept: a.quotesKept + b.quotesKept,
    errors: [...a.errors, ...b.errors],
  };
}
export const emptySummary = (): ZoteroSummary => ({ added: 0, updated: 0, kept: 0, quotes: 0, quotesUpdated: 0, quotesKept: 0, errors: [] });

/** The result in words (Czech plurals). */
export function zoteroSummaryText(s: ZoteroSummary): string {
  const pl = (n: number, one: string, few: string, many: string) => `${n} ${n === 1 ? one : n >= 2 && n <= 4 ? few : many}`;
  const parts = [
    s.added ? `přidáno ${pl(s.added, 'zdroj', 'zdroje', 'zdrojů')}` : '',
    s.updated ? `aktualizováno ${pl(s.updated, 'zdroj', 'zdroje', 'zdrojů')}` : '',
    s.quotes ? `${pl(s.quotes, 'nový citát nebo poznámka', 'nové citáty nebo poznámky', 'nových citátů nebo poznámek')}` : '',
    s.quotesUpdated ? `${pl(s.quotesUpdated, 'aktualizovaný citát nebo poznámka', 'aktualizované citáty nebo poznámky', 'aktualizovaných citátů nebo poznámek')}` : '',
  ].filter(Boolean);
  let text = parts.length ? `Ze Zotera: ${parts.join(', ')}.` : 'Ze Zotera není nic nového.';
  const kept = s.kept + s.quotesKept;
  if (kept) text += ` ${kept === 1 ? '1 položku jste v EZDraftu upravili, a proto se neaktualizovala' : `${kept} ${kept < 5 ? 'položky jste v EZDraftu upravili, a proto se neaktualizovaly' : 'položek jste v EZDraftu upravili, a proto se neaktualizovaly'}`} (vaše úprava má přednost).`;
  if (s.errors.length) text += ` ${s.errors.slice(0, 3).join(' ')}${s.errors.length > 3 ? ` … (+${s.errors.length - 3})` : ''}`;
  return text;
}

// ------------------------------------------------------------------ reading for an import / an update

/** Reads the chosen items (and their quotations) of a library. */
export async function readEntries(
  client: ZoteroClient,
  lib: string,
  keys: readonly string[],
  coll?: string,
  progress?: (done: number, all: number) => void,
  keep: (it: ZoteroItem) => boolean = () => true,
): Promise<{ entries: ZoteroEntry[]; skipped: number }> {
  const items = (await client.items(lib, keys.slice(0, IMPORT_MAX_ITEMS))).filter(keep);
  const entries: ZoteroEntry[] = [];
  let skipped = 0;
  let done = 0;
  for (const it of items) {
    progress?.(done++, items.length);
    const ref = readSource(it);
    if (!ref) {
      skipped++;
      continue;
    }
    entries.push({ key: it.key, ver: it.ver, ref, quotes: await client.quotes(lib, it), ...(coll ? { coll } : {}) });
  }
  progress?.(items.length, items.length);
  return { entries, skipped };
}

/**
 * „Aktualizovat ze Zotera“: for each library the project links to – the linked items again (changed ones
 * update, their new quotations come) and the new items of the collections imported whole. A library the
 * source can't read any more is told, the others go on.
 */
export async function readUpdate(client: ZoteroClient, p: Pick<Project, 'research'>, progress?: (done: number, all: number) => void): Promise<{ lib: string; entries: ZoteroEntry[]; lv: number; error?: string }[]> {
  const links = zoteroLinks(p);
  if (!links.size) return [];
  const libs = new Set((await client.libraries()).map((l) => l.lib));
  const out: { lib: string; entries: ZoteroEntry[]; lv: number; error?: string }[] = [];
  for (const [lib, { keys, colls, mark }] of links) {
    if (!libs.has(lib)) {
      out.push({ lib, entries: [], lv: 0, error: lib === 'u' ? 'K vaší knihovně teď není přístup.' : 'Ke skupinové knihovně teď není přístup – její zdroje zůstaly, jak byly.' });
      continue;
    }
    const want = new Map<string, string | undefined>(keys.map((k) => [k, undefined]));
    for (const c of colls) {
      for (const k of await client.collectionKeys(lib, c)) if (!want.has(k)) want.set(k, c);
    }
    // A linked item always; a collection's item only when Zotero changed it after the last import / update.
    const res = await readEntries(client, lib, [...want.keys()], undefined, progress, (it) => !want.get(it.key) || it.ver > mark);
    for (const e of res.entries) {
      const c = want.get(e.key);
      if (c) e.coll = c;
    }
    out.push({ lib, entries: res.entries, lv: client.libVersion(lib) });
  }
  return out;
}
