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
import { cleanShortText, clipText } from './shorttext';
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
/** At most this much read from Zotero in one action, all answers together. */
export const ZOTERO_MAX_TOTAL = 100 * 1024 * 1024;
/** At most this many annotations read from the local program's list (the last changed first). */
export const LOCAL_ANNOTATIONS_MAX = 20_000;
/** … and at most this many requests and bytes for that list – the rest of the action has its own share. */
export const LOCAL_ANNOTATIONS_REQUESTS = 400;
const LOCAL_ANNOTATIONS_BYTES = ZOTERO_MAX_TOTAL / 2;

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
  | 'big-collection'
  | 'server';

/** Where the local program's connection is turned on – the words of Zotero 11's Czech interface (#589). */
export const ZOTERO_LOCAL_PATH = '„Úpravy → Nastavení → Pokročilé → Různé → Povolit ostatním aplikacím v tomto počítači komunikovat s Zotero“';
const LOCAL_HOW = `V Zoteru zapněte ${ZOTERO_LOCAL_PATH}.`;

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
      return 'Na jednu akci je to na Zotero příliš mnoho požadavků. Importujte menší část knihovny; aktualizace takhle velké rešerše teď najednou neprojde.';
    case 'too-big':
      return 'Odpověď Zotera je příliš velká – importujte menší část knihovny.';
    case 'refused':
      return 'Tento požadavek na Zotero aplikace neposílá.';
    case 'unsupported':
      return 'Program Zotero v počítači jde číst jen v aplikaci pro Windows.';
    case 'big-collection':
      return `Sbírka má víc než ${IMPORT_MAX_ITEMS} položek – vyberte položky ručně, nebo importujte její podsbírky.`;
    default:
      return `Zotero odpovědělo chybou (${n}). Zkuste to později.`;
  }
}

/** The codes the app's command answers with (src-tauri/src/zotero.rs); anything else = offline. */
const KINDS: readonly ZoteroErrorKind[] = ['refused', 'no-key', 'offline', 'not-running', 'timeout', 'too-big', 'unsupported'];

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

/** Control characters (Unicode Cc – the same the app's command refuses, Rust `char::is_control`). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

const QUERY_RULES: Record<string, (v: string) => boolean> = {
  format: (v) => v === 'json' || v === 'keys' || v === 'versions',
  include: (v) => v === 'data' || v === 'csljson' || v === 'data,csljson',
  limit: (v) => /^[0-9]{1,3}$/.test(v) && +v >= 1 && +v <= 100,
  start: (v) => /^[0-9]{1,7}$/.test(v),
  since: (v) => /^[0-9]{1,15}$/.test(v),
  itemKey: (v) => new RegExp(`^${KEY}(?:,${KEY}){0,49}$`).test(v),
  itemType: (v) => /^-?[a-zA-Z]{1,30}$/.test(v),
  q: (v) => v.length >= 1 && [...v].length <= 200 && !CONTROL.test(v),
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
        let text: string;
        try {
          text = await res.text();
        } catch (e) {
          throw new ZoteroError(e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'offline');
        }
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
  /** From an annotation of an attachment (absent = a note). */
  ann?: true;
}
/** The local program's annotations by their attachment's key, read once for one import (see `quotes`). */
export interface AnnotationList {
  byParent?: Map<string, ZoteroQuote[]>;
  /** Some of them were left out (too many, too big an answer). */
  cut?: boolean;
}

const NOT_SOURCES = new Set(['note', 'attachment', 'annotation']);

/**
 * An item's CSL-JSON: zotero.org sends an object, the local program the text of its export – a JSON list with
 * the one item (#589; Zotero's server_localAPI.js, `exportItems`). Untrusted like the rest: a broken text or
 * another shape = none (the source then has its title only); its size is bounded by the answer's limit.
 */
function readCsl(v: unknown): Record<string, unknown> | null {
  let x = v;
  if (typeof x === 'string') {
    try {
      x = JSON.parse(x);
    } catch {
      return null;
    }
  }
  if (Array.isArray(x)) x = x.find(isObj);
  return isObj(x) ? x : null;
}

/** One item of an answer, checked; null = not an item of Zotero's shape. */
export function readItem(v: unknown): ZoteroItem | null {
  if (!isObj(v) || typeof v.key !== 'string' || !ZOTERO_KEY_RE.test(v.key) || !safeInt(v.version) || !isObj(v.data)) return null;
  const d = v.data;
  if (typeof d.itemType !== 'string' || !/^[a-zA-Z]{1,30}$/.test(d.itemType)) return null;
  if (d.key !== undefined && d.key !== v.key) return null;
  const meta = isObj(v.meta) ? v.meta : {};
  return { key: v.key, ver: v.version, type: d.itemType, children: safeInt(meta.numChildren) ? Math.min(meta.numChildren, 100_000) : 0, data: d, csl: readCsl(v.csljson) };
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
  // A tag the cut ends inside is dropped whole (its attributes – e.g. a citation's address with the
  // user's number – never become text).
  const cut = s.length > max * 4 ? clipText(s, max * 4).replace(/<[^>]*$/, '') : s;
  return clipText(looksHtml(cut) ? htmlToText(cut) : cut, max).trim();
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
  return { key: it.key, ver: it.ver, title: cleanShortText(quote || text, 80), text, ...(quote ? { quote } : {}), ...(page ? { page } : {}), ann: true };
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

/** Zotero's Backoff per source, kept for every client (a dialog opened again waits too). */
const backoffUntil: Record<ZoteroSource, number> = { web: 0, local: 0 };
/** Tests: forget the Backoff. */
export function resetZoteroBackoff() {
  backoffUntil.web = backoffUntil.local = 0;
}

/** One action's client: counts its requests (and the bytes read) and keeps Zotero's Backoff. */
export class ZoteroClient {
  requests = 0;
  bytes = 0;
  /**
   * The library's version when this action first read it (the first Last-Modified-Version of its items) – a
   * lower bound: whatever Zotero changes after that has a higher version. Without the header (none seen), the
   * newest item version read stands in.
   */
  private readonly versions = new Map<string, number>();
  private readonly itemVersions = new Map<string, number>();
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
      const left = Math.ceil((backoffUntil[this.source] - this.now()) / 1000);
      if (left > 0) await this.wait(left);
      if (++this.requests > this.maxRequests) throw new ZoteroError('too-much');
      const r = await this.transport(this.source, path, query);
      this.bytes += r.body.length;
      if (this.bytes > ZOTERO_MAX_TOTAL) throw new ZoteroError('too-big');
      if (r.backoff) backoffUntil[this.source] = Math.max(backoffUntil[this.source], this.now() + Math.min(r.backoff, 86_400) * 1000);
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

  /** A list's Last-Modified-Version (the library's version): the first one counts. */
  private seen(lib: string, v: number | undefined) {
    if (v !== undefined && Number.isSafeInteger(v) && v > 0 && !this.versions.has(lib)) this.versions.set(lib, v);
  }
  private seenItem(lib: string, v: number) {
    if (v > (this.itemVersions.get(lib) ?? 0)) this.itemVersions.set(lib, v);
  }
  /** The library's version when this action first read it (see `versions`; 0 = nothing read). */
  libVersion(lib: string): number {
    return this.versions.get(lib) ?? this.itemVersions.get(lib) ?? 0;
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
      // Anything but a plain „no“ (absent or false) counts as write access.
      const writes = (a: unknown) => isObj(a) && a.write !== undefined && a.write !== false;
      if (writes(user) || Object.values(groups).some(writes)) throw new ZoteroError('write-key');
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
      const probe = await this.get('/users/0/items/top', [['limit', '1'], ['format', 'json']]);
      if (probe.status === 404 || readList(probe.body).some((v) => !readItem(v))) throw new ZoteroError('not-zotero');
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
    const q = [...(o.q ?? '').replace(CONTROLS, ' ').trim()].slice(0, 200).join('').trim();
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

  /** The keys of a collection's top items; more than IMPORT_MAX_ITEMS = `big-collection`. */
  async collectionKeys(lib: string, coll: string): Promise<string[]> {
    if (!ZOTERO_KEY_RE.test(coll)) throw new ZoteroError('refused');
    const keys: string[] = [];
    for (let start = 0; ; start += 100) {
      if (start >= IMPORT_MAX_ITEMS) throw new ZoteroError('big-collection');
      const r = await this.get(`${this.libPath(lib)}/collections/${coll}/items/top`, [['format', 'keys'], ['limit', '100'], ['start', String(start)]]);
      if (r.status === 404) break;
      const page = r.body.split('\n').map((s) => s.trim()).filter(Boolean);
      if (page.some((k) => !ZOTERO_KEY_RE.test(k))) throw new ZoteroError('not-zotero');
      this.seen(lib, r.version);
      keys.push(...page);
      if (r.total !== undefined && r.total > IMPORT_MAX_ITEMS) throw new ZoteroError('big-collection');
      if (page.length < 100 || (r.total !== undefined && start + 100 >= r.total)) break;
    }
    return [...new Set(keys)];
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
          this.seenItem(lib, it.ver);
          out.push(it);
        }
      }
    }
    return out;
  }

  /**
   * The local program's annotations of a whole library by their attachment: its `items/<attachment>/children`
   * is empty and an attachment's `numChildren` always 0 (Zotero's item.js, `toResponseJSON`; #589). Read once
   * into `list`, the last changed first, at most LOCAL_ANNOTATIONS_MAX; what is over a limit is left out and
   * told (`cut`), never an error of the whole import.
   */
  private async localAnnotations(lib: string, list: AnnotationList): Promise<Map<string, ZoteroQuote[]>> {
    if (list.byParent) return list.byParent;
    const out = new Map<string, ZoteroQuote[]>();
    const seen = new Set<string>();
    const [requests0, bytes0] = [this.requests, this.bytes];
    let total: number | undefined;
    /** The hundred read by ten (its whole answer was too big). */
    let byTen = -1;
    for (let start = 0; ; ) {
      const size = byTen === start - (start % 100) ? 10 : 100;
      if (start >= LOCAL_ANNOTATIONS_MAX || this.requests - requests0 >= LOCAL_ANNOTATIONS_REQUESTS || this.bytes - bytes0 > LOCAL_ANNOTATIONS_BYTES || this.bytes > ZOTERO_MAX_TOTAL * 0.75) {
        list.cut = true;
        break;
      }
      let page: unknown[] | null = null;
      try {
        const r = await this.get(`${this.libPath(lib)}/items`, [['format', 'json'], ['include', 'data'], ['itemType', 'annotation'], ['sort', 'dateModified'], ['direction', 'desc'], ['limit', String(size)], ['start', String(start)]]);
        if (r.status === 404) break;
        total = r.total ?? total;
        page = readList(r.body);
      } catch (e) {
        // The list alone too slow or refused (a huge library): told, the sources still come.
        if (e instanceof ZoteroError && (e.kind === 'timeout' || e.kind === 'server')) {
          list.cut = true;
          break;
        }
        // One answer too big (long drawings): the same ones again by ten; ten too big are left out and told.
        if (!(e instanceof ZoteroError) || e.kind !== 'too-big' || this.bytes > ZOTERO_MAX_TOTAL) throw e;
        if (size === 100) {
          byTen = start;
          continue;
        }
        list.cut = true;
      }
      for (const v of page ?? []) {
        const x = readItem(v);
        const parent = x ? sv(x.data.parentItem) : '';
        if (!x || x.type !== 'annotation' || !ZOTERO_KEY_RE.test(parent) || seen.has(x.key)) continue;
        seen.add(x.key);
        const q = readQuote(x);
        if (!q) continue;
        const same = out.get(parent);
        if (same) same.push(q);
        else out.set(parent, [q]);
      }
      if ((page && page.length < size) || (total !== undefined && start + size >= total)) break;
      start += size;
    }
    list.byParent = out;
    return out;
  }

  /**
   * The quotations and notes of an item: its notes and the annotations of its attachments (PDF, EPUB …).
   * `list` = the local program's annotations, shared by all the items of one import.
   */
  async quotes(lib: string, item: ZoteroItem, list: AnnotationList = {}): Promise<ZoteroQuote[]> {
    if (!item.children) return [];
    const out: ZoteroQuote[] = [];
    const kids = await this.pages(`${this.libPath(lib)}/items/${item.key}/children`, [['format', 'json'], ['include', 'data']], 500);
    for (const v of kids.list) {
      const it = readItem(v);
      if (!it) continue;
      if (it.type === 'attachment') {
        const ann = it.children ? (await this.pages(`${this.libPath(lib)}/items/${it.key}/children`, [['format', 'json'], ['include', 'data']], 2000)).list : [];
        const read = ann.map((a) => readItem(a)).map((x) => x && readQuote(x));
        const found = !ann.length && this.source === 'local' ? ((await this.localAnnotations(lib, list)).get(it.key) ?? []) : read;
        for (const q of found) {
          if (q) {
            this.seenItem(lib, q.ver);
            out.push(q);
          }
        }
      } else {
        const q = readQuote(it);
        if (q) {
          this.seenItem(lib, q.ver);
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
  /** Read from the program on this computer. */
  local?: true;
  /** Its CSL-JSON was missing or broken: the title only. */
  part?: true;
  /** Read because the project linked it (an update): gone from the project meanwhile = not added again. */
  was?: boolean;
}

export interface ZoteroSummary {
  added: number;
  updated: number;
  /** Sources already in the project (a file import, by hand) linked to their items, the user's fields kept. */
  linked: number;
  /** Sources changed in Zotero that the user edited here – left as they are (D-193). */
  kept: number;
  quotes: number;
  quotesUpdated: number;
  quotesKept: number;
  errors: string[];
}

/** The fields of a source the hash covers (a fixed list: a field added to Reference later doesn't change it). */
const REF_FIELDS = ['type', 'title', 'authors', 'editors', 'year', 'container', 'publisher', 'place', 'edition', 'volume', 'issue', 'pages', 'doi', 'url', 'isbn', 'accessed', 'lang'] as const;
const refContent = (r: Reference) => REF_FIELDS.map((k) => r[k] ?? null);
const noteContent = (n: ResearchNote) => ({ title: n.title, text: n.text, quote: n.quote, page: n.page });
/** The hash of what was written from Zotero (another one = an edit here). */
export const refSum = (r: Reference): string => valueHash(stableStringify(refContent(r)));
export const noteSum = (n: ResearchNote): string => valueHash(stableStringify(noteContent(n)));

/** The hash of a source that came with its title only (its CSL-JSON was not read – the local program before #589). */
const bareSum = (title: string): string => refSum({ id: '', type: 'other', title, authors: [] });

/** The mark of a link: the library's version when it was written (else its item's own version). */
const markOf = (z: ZoteroLink) => z.lv ?? z.ver;

/**
 * The project's links to Zotero by library: the sources' item keys and the collections imported whole, each
 * with its mark – the newest library version at which the collection was read whole (ZoteroLink.lv of its
 * sources). An item of such a collection is new when Zotero changed it after that (added to the collection = a
 * new version): a source the user deleted here doesn't come back unless Zotero changes it.
 */
export function zoteroLinks(p: Pick<Project, 'research'>): Map<string, { keys: string[]; colls: Map<string, number> }> {
  const out = new Map<string, { keys: string[]; colls: Map<string, number> }>();
  for (const r of p.research?.refs ?? []) {
    const z = r.zotero;
    if (!z) continue;
    const x = out.get(z.lib) ?? { keys: [], colls: new Map<string, number>() };
    if (!x.keys.includes(z.key)) x.keys.push(z.key);
    if (z.coll) x.colls.set(z.coll, Math.max(x.colls.get(z.coll) ?? 0, markOf(z)));
    out.set(z.lib, x);
  }
  return out;
}

/**
 * Puts what was read from one library into the project. A source linked to its item is updated when Zotero
 * has a newer version and the user hasn't edited it here (else kept, counted); an unlinked duplicate (a file
 * import, a source by hand) gets the link, its empty fields filled from Zotero and the user's kept – the hash
 * is of Zotero's content, so a source that differs counts as edited; else a new source. Quotations the same
 * way, per annotation / note; a quotation without a link comes only with a source new in this action, or when
 * Zotero changed it after the source was last written (one the user deleted here doesn't come back). Nothing
 * is ever deleted. A source that came with its title only before (#589) is filled in though its version is the
 * same (one edited here stays), and its annotations come with it. `listed` = the collections read whole in this action (only their sources' marks move).
 * The caller records it as one step of Zpět.
 */
export function applyZotero(
  p: Project,
  lib: string,
  entries: readonly ZoteroEntry[],
  now = new Date().toISOString(),
  libVersion = 0,
  listed: ReadonlySet<string> = new Set(),
): ZoteroSummary {
  const r = ensureResearch(p);
  const version = Number.isSafeInteger(libVersion) && libVersion > 0 ? libVersion : 0;
  /** The mark of a link written now: this action's library version – for a collection's source only when the collection was read whole. */
  const lvFor = (coll: string | undefined, old?: number): { lv?: number } => {
    const v = !version || (coll && !listed.has(coll)) ? old : Math.max(version, old ?? 0);
    return v ? { lv: v } : {};
  };
  const sum = emptySummary();
  let full = false;
  /** Collections read whole that got a source now: the mark moves on all their sources (one deleted later doesn't take it back). */
  const grew = new Set<string>();
  const linked = (z: ZoteroLink | undefined, key: string) => !!z && z.lib === lib && z.key === key;
  const link = (key: string, ver: number, s: string, coll?: string, old?: number): ZoteroLink => ({ lib, key, ver, sum: s, ...(coll ? { coll } : {}), ...lvFor(coll, old) });
  for (const e of entries) {
    if (!ZOTERO_KEY_RE.test(e.key)) continue;
    let refId: string | undefined;
    /** A source new in this action (added or linked now): all its quotations come. */
    let fresh = false;
    /** A source of the title only filled in now, none of whose annotations is here: they come whatever their version. */
    let late = false;
    let parentMark = 0;
    const i = r.refs.findIndex((x) => linked(x.zotero, e.key));
    if (i >= 0) {
      const cur = r.refs[i];
      const z = cur.zotero!;
      refId = cur.id;
      parentMark = markOf(z);
      const coll = z.coll ?? e.coll;
      const full = cleanReference({ ...e.ref, ...(cur.key ? { key: cur.key } : {}), id: cur.id, zotero: undefined });
      const heal = !!full && refSum(full) !== bareSum(full.title) && (z.sum === bareSum(cur.title) || z.sum === bareSum(full.title));
      // Zotero's same version proves the source was read badly; a newer one only from the local program (zotero.org
      // sent the highlights then – one deleted here must not come back).
      late = heal && (e.ver <= z.ver || !!e.local) && !e.quotes.some((q) => q.ann && r.notes.some((n) => linked(n.zotero, q.key)));
      // A title only (a broken CSL-JSON) never replaces a source that is whole.
      const poorer = !!e.part && refSum(cur) !== bareSum(cur.title);
      if ((e.ver > z.ver && !poorer) || heal) {
        if (refSum(cur) !== z.sum) {
          if (!heal || refSum(cur) !== refSum(full)) sum.kept++;
          // The user's edit stays; the hash is now of Zotero's whole content (filled in once only).
          if (heal) r.refs[i] = { ...cur, zotero: { ...z, sum: refSum(full), ...(coll !== z.coll ? { coll, ...lvFor(coll, z.lv) } : {}) } };
        } else {
          // An older state (a Zotero not synced) only adds what is missing: the title stays.
          const base = full && e.ver < z.ver ? { ...full, title: cur.title } : full;
          // The same content under a newer version (a tag, a collection changed in Zotero): nothing written.
          if (base && refSum(base) !== refSum(cur)) {
            r.refs[i] = { ...base, zotero: link(e.key, Math.max(e.ver, z.ver), refSum(base), coll, z.lv) };
            sum.updated++;
          }
        }
      }
      if (coll !== z.coll && r.refs[i] === cur) r.refs[i] = { ...cur, zotero: { ...z, ...(coll ? { coll } : {}), ...lvFor(coll, z.lv) } };
    } else if (e.was) {
      continue;
    } else {
      const zbase = cleanReference({ ...newRef(), ...e.ref, zotero: undefined });
      if (!zbase) continue;
      const dup = findDuplicate(
        r.refs.filter((x) => !x.zotero),
        e.ref,
      );
      if (dup) {
        // Linked: what the user has stays, an empty field gets Zotero's.
        const empty = (v: unknown) => v === undefined || v === '' || (Array.isArray(v) && !v.length);
        const fill = Object.fromEntries(Object.entries(e.ref).filter(([k, v]) => !empty(v) && empty((dup as unknown as Record<string, unknown>)[k])));
        const base = cleanReference({ ...dup, ...fill, id: dup.id, zotero: undefined });
        const j = r.refs.findIndex((x) => x.id === dup.id);
        if (!base || j < 0) continue;
        r.refs[j] = { ...base, zotero: link(e.key, e.ver, refSum(zbase), e.coll) };
        sum.linked++;
        refId = dup.id;
        if (e.coll) grew.add(e.coll);
      } else if (r.refs.length >= RESEARCH_REFS_MAX) {
        full = true;
        continue;
      } else {
        r.refs.push({ ...zbase, zotero: link(e.key, e.ver, refSum(zbase), e.coll) });
        sum.added++;
        refId = zbase.id;
        if (e.coll) grew.add(e.coll);
      }
      fresh = true;
    }
    if (!refId) continue;
    let quoteWritten = false;
    for (const q of e.quotes) {
      if (!ZOTERO_KEY_RE.test(q.key)) continue;
      const k = r.notes.findIndex((n) => linked(n.zotero, q.key));
      const content = { title: q.title, text: q.text, ...(q.quote ? { quote: q.quote } : {}), ...(q.page ? { page: q.page } : {}) };
      if (k >= 0) {
        const cur = r.notes[k];
        const z = cur.zotero!;
        if (q.ver <= z.ver) continue;
        if (noteSum(cur) !== z.sum) {
          sum.quotesKept++;
          continue;
        }
        // Its source stays as the user set it (a quotation moved to another source isn't moved back).
        const { quote: _q, page: _p, ...rest } = cur;
        const next = cleanResearchNote({ ...rest, ...content, updated: now, zotero: undefined });
        if (!next || noteSum(next) === noteSum(cur)) continue;
        r.notes[k] = { ...next, zotero: { lib, key: q.key, ver: q.ver, sum: noteSum(next), ...lvFor(undefined, z.lv) } };
        sum.quotesUpdated++;
        quoteWritten = true;
        continue;
      }
      // Read before and not here any more (deleted by the user): not back unless Zotero changed it since.
      if (!fresh && !(late && q.ann) && q.ver <= parentMark) continue;
      // The same quotation imported from a file before: linked, not added twice; the hash is of Zotero's content.
      const quote = (q.quote ?? '').trim();
      // The one of the same page first; one whose page is that of another highlight with the same words waits for it.
      const free = (n: ResearchNote) => !n.zotero && n.ref === refId && (quote ? n.quote === quote : !n.quote && n.text === q.text.trim());
      const paged = quote ? r.notes.findIndex((n) => free(n) && !!q.page && n.page === q.page) : -1;
      const same = paged >= 0 ? paged : r.notes.findIndex((n) => free(n) && !(quote && n.page && e.quotes.some((o) => o !== q && (o.quote ?? '').trim() === quote && o.page === n.page)));
      if (same >= 0) {
        const cur = r.notes[same];
        // What the user has stays; an empty page / comment gets Zotero's.
        const filled = cleanResearchNote({ ...cur, ...(!cur.page && q.page ? { page: q.page } : {}), ...(!cur.text && q.text ? { text: q.text } : {}), zotero: undefined }) ?? cur;
        const { quote: _q, page: _p, ...rest } = cur;
        const zn = cleanResearchNote({ ...rest, ...content, zotero: undefined });
        r.notes[same] = { ...filled, zotero: { lib, key: q.key, ver: q.ver, sum: zn ? noteSum(zn) : '0', ...lvFor(undefined) } };
        quoteWritten = true;
        continue;
      }
      if (r.notes.length >= RESEARCH_NOTES_MAX) {
        full = true;
        break;
      }
      const n = cleanResearchNote(newNote({ ...content, ref: refId }, now));
      if (!n) continue;
      r.notes.push({ ...n, zotero: { lib, key: q.key, ver: q.ver, sum: noteSum(n), ...lvFor(undefined) } });
      sum.quotes++;
      quoteWritten = true;
    }
    // The source's mark moves with its quotations read now (a deleted one then doesn't come back).
    if (!fresh && quoteWritten) {
      const j = r.refs.findIndex((x) => linked(x.zotero, e.key));
      const z = j >= 0 ? r.refs[j].zotero! : null;
      const lv = z && lvFor(z.coll, z.lv).lv;
      if (z && lv && lv !== z.lv) r.refs[j] = { ...r.refs[j], zotero: { ...z, lv } };
    }
  }
  for (const [j, x] of r.refs.entries()) {
    const z = x.zotero;
    if (!z || z.lib !== lib || !z.coll || !grew.has(z.coll)) continue;
    const lv = lvFor(z.coll, z.lv).lv;
    if (lv && lv !== z.lv) r.refs[j] = { ...x, zotero: { ...z, lv } };
  }
  if (full) sum.errors.push('Rešerše je plná (nejvýš 5000 zdrojů a 5000 poznámek) – zbytek se nenačetl.');
  return sum;
}

/** Adds one summary to another (an update of several libraries). */
export function addSummary(a: ZoteroSummary, b: ZoteroSummary): ZoteroSummary {
  return {
    added: a.added + b.added,
    updated: a.updated + b.updated,
    linked: a.linked + b.linked,
    kept: a.kept + b.kept,
    quotes: a.quotes + b.quotes,
    quotesUpdated: a.quotesUpdated + b.quotesUpdated,
    quotesKept: a.quotesKept + b.quotesKept,
    errors: [...a.errors, ...b.errors],
  };
}
export function emptySummary(): ZoteroSummary {
  return { added: 0, updated: 0, linked: 0, kept: 0, quotes: 0, quotesUpdated: 0, quotesKept: 0, errors: [] };
}

/** The result in words (Czech plurals). */
export function zoteroSummaryText(s: ZoteroSummary): string {
  const form = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const pl = (n: number, one: string, few: string, many: string) => `${n} ${form(n, one, few, many)}`;
  // The verb agrees with the count (#485, #486): přidán 1 zdroj, přidány 2 zdroje, přidáno 5 zdrojů.
  const done = (stem: string, n: number, one: string, few: string, many: string) => `${stem}${form(n, '', 'y', 'o')} ${pl(n, one, few, many)}`;
  const parts = [
    s.added ? done('přidán', s.added, 'zdroj', 'zdroje', 'zdrojů') : '',
    s.updated ? done('aktualizován', s.updated, 'zdroj', 'zdroje', 'zdrojů') : '',
    s.linked ? done('propojen', s.linked, 'dříve zapsaný zdroj', 'dříve zapsané zdroje', 'dříve zapsaných zdrojů') : '',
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
): Promise<{ entries: ZoteroEntry[]; skipped: number; error?: string }> {
  const items = (await client.items(lib, keys)).filter(keep);
  const entries: ZoteroEntry[] = [];
  const list: AnnotationList = {};
  let skipped = 0;
  let done = 0;
  for (const it of items) {
    progress?.(done++, items.length);
    const ref = readSource(it);
    if (!ref) {
      skipped++;
      continue;
    }
    entries.push({ key: it.key, ver: it.ver, ref, quotes: await client.quotes(lib, it, list), ...(coll ? { coll } : {}), ...(client.source === 'local' ? { local: true as const } : {}), ...(it.csl && cslToRef(it.csl) ? {} : { part: true as const }) });
  }
  progress?.(items.length, items.length);
  return { entries, skipped, ...(list.cut ? { error: 'Zvýraznění v Zoteru je příliš mnoho nebo se je nepodařilo přečíst – některá se nenačetla a aktualizace je už nedoplní (pomůže zdroj smazat a importovat znovu).' } : {}) };
}

export interface ZoteroUpdateRead {
  lib: string;
  entries: ZoteroEntry[];
  lv: number;
  /** The collections read whole now (their sources' marks move). */
  listed: Set<string>;
  error?: string;
}

/**
 * „Aktualizovat ze Zotera“: for each library the project links to – the linked items again (newer ones
 * update, their new quotations come) and the new items of the collections imported whole. A library the
 * source can't read any more is told, the others go on.
 */
export async function readUpdate(client: ZoteroClient, p: Pick<Project, 'research'>, progress?: (done: number, all: number) => void): Promise<ZoteroUpdateRead[]> {
  const links = zoteroLinks(p);
  if (!links.size) return [];
  const libs = new Set((await client.libraries()).map((l) => l.lib));
  const out: ZoteroUpdateRead[] = [];
  for (const [lib, { keys, colls }] of links) {
    if (!libs.has(lib)) {
      out.push({ lib, entries: [], lv: 0, listed: new Set(), error: lib === 'u' ? 'K vaší knihovně teď není přístup.' : 'Ke skupinové knihovně teď není přístup – její zdroje zůstaly, jak byly.' });
      continue;
    }
    const linkedKeys = new Set(keys);
    /** A collection's item not linked yet → its collection. */
    const fromColl = new Map<string, string>();
    const listed = new Set<string>();
    const errors: string[] = [];
    for (const c of colls.keys()) {
      try {
        for (const k of await client.collectionKeys(lib, c)) if (!linkedKeys.has(k) && !fromColl.has(k)) fromColl.set(k, c);
        listed.add(c);
      } catch (e) {
        if (!(e instanceof ZoteroError) || e.kind !== 'big-collection') throw e;
        errors.push(`Jedna ze sbírek má víc než ${IMPORT_MAX_ITEMS} položek – její nové položky se nedoplnily.`);
      }
    }
    // A linked item always; a collection's item only when Zotero changed it after the collection was last read whole.
    const keep = (it: ZoteroItem) => {
      const c = fromColl.get(it.key);
      return !c || it.ver > (colls.get(c) ?? 0);
    };
    const res = await readEntries(client, lib, [...linkedKeys, ...fromColl.keys()], undefined, progress, keep);
    if (res.error) errors.push(res.error);
    for (const e of res.entries) {
      const c = fromColl.get(e.key);
      if (c) e.coll = c;
      if (linkedKeys.has(e.key)) e.was = true;
    }
    out.push({ lib, entries: res.entries, lv: client.libVersion(lib), listed, ...(errors.length ? { error: errors.join(' ') } : {}) });
  }
  return out;
}
