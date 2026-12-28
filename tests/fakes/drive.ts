/**
 * A Google Drive with state behind `fetch` (#184): files and folders with parents, appProperties, the
 * trash, `version` (+1 per write), generated IDs (409 when taken), the account's quota (403
 * storageQuotaExceeded when full) and injected failures. Only what src/cloud/drive.ts asks is answered;
 * anything else is a 400 (a test then fails loudly). No request leaves the test.
 */
import { createHash } from 'node:crypto';

export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  description?: string;
  content?: string;
  trashed: boolean;
  version: number;
  ownedByMe: boolean;
  /** The order it was made in (Drive's createdTime). */
  created: number;
  /** The size Drive says (a test can make it lie); undefined = the content's. */
  reportedSize?: string;
  /** Shared with someone (Drive's `shared`). */
  shared?: boolean;
  /** Drive gives no SHA-256 for it (Drive's own checksum missing). */
  noChecksum?: boolean;
  /** The revision of its content (+1 with every content written). */
  rev?: number;
  /** Drive's `modifiedTime` (ISO). */
  modified?: string;
}

const FOLDER = 'application/vnd.google-apps.folder';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const err = (status: number, reason: string, message = reason) => json({ error: { code: status, message, errors: [{ reason, message }] } }, status);

export class FakeDrive {
  files = new Map<string, FakeFile>();
  /** The account's quota in bytes (null = unlimited) and bytes used by other things than these files. */
  limit: number | null = null;
  otherUsage = 0;
  /** Requests seen: method + path (+ uploadType). */
  log: string[] = [];
  /** Answers a request before the Drive does (a failure to inject); undefined = go on. */
  intercept: ((method: string, url: URL, body: string) => Response | Promise<Response | undefined> | undefined) | null = null;
  /** Runs once a file is created, before the answer (e.g. the answer is lost). */
  afterCreate: ((f: FakeFile) => void) | null = null;
  private nextId = 1;
  private made = 0;
  /** Drive's clock when it was made (files get it + the order, in ms). */
  epoch = Date.now();
  /** Bytes per piece of a downloaded body (alt=media comes piece by piece, as from the network). */
  chunk = 64 * 1024;
  private sessions = new Map<string, { meta: Record<string, unknown>; got: Uint8Array; made?: string }>();
  /** Bytes taken of the next upload parts before the connection is cut (a network error for the app). */
  cuts: number[] = [];
  /** What was sent to upload sessions: '?' = how much is there, else the first byte of the part. */
  parts: string[] = [];

  constructor() {
    this.add({ id: 'root', name: 'My Drive', mimeType: FOLDER, parents: [] });
  }

  add(f: Partial<FakeFile> & { id: string; name: string }): FakeFile {
    const file: FakeFile = { mimeType: 'application/json', parents: ['root'], appProperties: {}, trashed: false, version: 1, ownedByMe: true, created: this.made++, ...f };
    this.files.set(file.id, file);
    return file;
  }

  /** In the trash: itself, or with a folder above it (as Drive says `trashed`). */
  inTrash = (f: FakeFile): boolean => f.trashed || f.parents.some((p) => !!this.files.get(p) && this.inTrash(this.files.get(p)!));

  size = (f: FakeFile) => (f.content === undefined ? 0 : new TextEncoder().encode(f.content).length);
  usage = () => this.otherUsage + [...this.files.values()].reduce((n, f) => n + this.size(f), 0);
  /** Files (not folders) marked with these appProperties. */
  marked = (marks: Record<string, string>, withTrashed = false) =>
    [...this.files.values()].filter((f) => f.mimeType !== FOLDER && (withTrashed || !this.inTrash(f)) && Object.entries(marks).every(([k, v]) => f.appProperties[k] === v));
  folders = (marks: Record<string, string>) => [...this.files.values()].filter((f) => f.mimeType === FOLDER && !this.inTrash(f) && Object.entries(marks).every(([k, v]) => f.appProperties[k] === v));

  install() {
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = (init.method ?? 'GET').toUpperCase();
      const body = typeof init.body === 'string' ? init.body : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '';
      this.log.push(`${method} ${url.pathname}${url.searchParams.get('uploadType') ? `?${url.searchParams.get('uploadType')}` : ''}`);
      const pre = await this.intercept?.(method, url, body);
      if (pre) return pre;
      return this.answer(method, url, body, init);
    }) as typeof fetch;
  }

  private create(meta: Record<string, unknown>, content?: string): Response {
    const id = typeof meta.id === 'string' ? meta.id : `gen${this.nextId++}`;
    if (this.files.has(id)) return err(409, 'conflict', 'A file already exists with the provided ID.');
    const size = content === undefined ? 0 : new TextEncoder().encode(content).length;
    if (this.limit !== null && this.usage() + size > this.limit) return err(403, 'storageQuotaExceeded', "The user's Drive storage quota has been exceeded.");
    const parents = Array.isArray(meta.parents) ? (meta.parents as string[]) : ['root'];
    if (parents.some((p) => !this.files.has(p))) return err(404, 'notFound', 'File not found: parent.');
    const f = this.add({
      id,
      name: String(meta.name ?? ''),
      mimeType: String(meta.mimeType ?? 'application/json'),
      parents,
      appProperties: { ...((meta.appProperties as Record<string, string>) ?? {}) },
      description: typeof meta.description === 'string' ? meta.description : undefined,
      content,
    });
    this.afterCreate?.(f);
    return json(this.view(f));
  }

  view(f: FakeFile) {
    const folder = f.mimeType === FOLDER;
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      appProperties: f.appProperties,
      description: f.description,
      version: String(f.version),
      size: folder ? undefined : (f.reportedSize ?? String(this.size(f))),
      shared: !!f.shared,
      sha256Checksum: folder || f.content === undefined || f.noChecksum ? undefined : createHash('sha256').update(f.content, 'utf8').digest('hex'),
      trashed: this.inTrash(f),
      explicitlyTrashed: f.trashed,
      headRevisionId: folder ? undefined : `rev${f.rev ?? 0}`,
      ownedByMe: f.ownedByMe,
      createdTime: new Date(this.epoch + f.created).toISOString(),
      modifiedTime: f.modified ?? new Date(0).toISOString(),
    };
  }

  /** A file's content piece by piece (a stream, like a download over the network). */
  private media(f: FakeFile): Response {
    const bytes = new TextEncoder().encode(f.content ?? '');
    const size = this.chunk;
    let at = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          if (at >= bytes.length) return c.close();
          c.enqueue(bytes.slice(at, at + size));
          at += size;
        },
      }),
    );
  }

  /** Only the fields asked for (`a,b` or `nextPageToken,files(a,b)`), as Drive answers; none asked = all. */
  private pick(v: Record<string, unknown>, fields: string | null, list: boolean): Record<string, unknown> {
    if (!fields) return v;
    const spec = list ? /files\(([^)]*)\)/.exec(fields)?.[1] : fields;
    if (spec === undefined) return {};
    const keep = new Set(spec.split(',').map((x) => x.trim()));
    return Object.fromEntries(Object.entries(v).filter(([k, x]) => keep.has(k) && x !== undefined));
  }

  /** Drive's query language, as far as drive.ts uses it. */
  private query(q: string): FakeFile[] {
    const marks = [...q.matchAll(/appProperties has \{ key='([^']*)' and value='([^']*)' \}/g)].map((m) => [m[1], m[2]] as const);
    return [...this.files.values()].filter((f) => {
      if (f.id === 'root') return false;
      if (/trashed=false/.test(q) && this.inTrash(f)) return false;
      if (/'me' in owners/.test(q) && !f.ownedByMe) return false;
      const mime = /mimeType (=|!=) '([^']*)'/.exec(q);
      if (mime && (mime[1] === '=') !== (f.mimeType === mime[2])) return false;
      const name = /name='([^']*)'/.exec(q);
      if (name && f.name !== name[1]) return false;
      const parent = /'([^']*)' in parents/.exec(q);
      if (parent && !f.parents.includes(parent[1])) return false;
      return marks.every(([k, v]) => f.appProperties[k] === v);
    });
  }

  private answer(method: string, url: URL, body: string, init: RequestInit): Response {
    const p = url.pathname;
    if (p === '/drive/v3/about') return json({ storageQuota: { ...(this.limit !== null ? { limit: String(this.limit) } : {}), usage: String(this.usage()) } });
    if (p === '/drive/v3/files/generateIds') return json({ ids: Array.from({ length: Number(url.searchParams.get('count') ?? 1) }, () => `gen${this.nextId++}`) });
    if (p === '/drive/v3/files' && method === 'GET') return json({ files: this.query(url.searchParams.get('q') ?? '').map((f) => this.pick(this.view(f), url.searchParams.get('fields'), true)) });
    if (p === '/drive/v3/files' && method === 'POST') return this.create(JSON.parse(body) as Record<string, unknown>);
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (one) {
      const f = this.files.get(decodeURIComponent(one[1]));
      if (!f) return err(404, 'notFound', `File not found: ${one[1]}.`);
      if (method === 'GET') return url.searchParams.get('alt') === 'media' ? this.media(f) : json(this.pick(this.view(f), url.searchParams.get('fields'), false));
      if (method === 'PATCH') {
        // Metadata only (as drive.ts sends it): name, description, trashed, appProperties merged
        // (a null value clears its key); never parents or content here.
        const ch = JSON.parse(body || '{}') as { name?: unknown; description?: unknown; trashed?: unknown; appProperties?: Record<string, string | null>; parents?: unknown; addParents?: unknown };
        if (ch.parents !== undefined || url.searchParams.has('addParents') || url.searchParams.has('removeParents')) return err(400, 'forbiddenInTest', 'parents are never changed');
        if (typeof ch.trashed === 'boolean') {
          // Taken out of a folder that is in the trash itself: the real Drive moves it to the top of My Drive (#749).
          const under = f.parents.map((id) => this.files.get(id)).find((d) => d && this.inTrash(d));
          if (f.trashed && !ch.trashed && under) f.parents = ['root'];
          f.trashed = ch.trashed;
        }
        if (typeof ch.name === 'string') f.name = ch.name;
        if (typeof ch.description === 'string') f.description = ch.description;
        if (ch.appProperties && typeof ch.appProperties === 'object')
          for (const [k, v] of Object.entries(ch.appProperties)) {
            if (v === null) delete f.appProperties[k];
            else f.appProperties[k] = String(v);
          }
        f.version++;
        return json(this.pick(this.view(f), url.searchParams.get('fields'), false));
      }
      if (method === 'DELETE') return err(400, 'forbiddenInTest', 'DELETE is never sent');
    }
    // A project's content written over (its marks with it, D-230) – also into the trash, as the real Drive does (#731).
    const over = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(p);
    if (over && method === 'PATCH') {
      const f = this.files.get(decodeURIComponent(over[1]));
      if (!f) return err(404, 'notFound', `File not found: ${over[1]}.`);
      let content = body;
      if (url.searchParams.get('uploadType') === 'multipart') {
        const b = /^--([^\r\n]+)\r\n/.exec(body)?.[1] ?? '';
        const parts = body.split(`--${b}`).slice(1, 3).map((s) => s.replace(/^\r\nContent-Type:[^\r\n]*\r\n\r\n/, '').replace(/\r\n$/, ''));
        for (const [k, v] of Object.entries((JSON.parse(parts[0]) as { appProperties?: Record<string, string | null> }).appProperties ?? {})) {
          if (v === null) delete f.appProperties[k];
          else f.appProperties[k] = v;
        }
        content = parts[1];
      }
      f.content = content;
      f.version++;
      f.rev = (f.rev ?? 0) + 1;
      return json(this.pick(this.view(f), url.searchParams.get('fields'), false));
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      const type = url.searchParams.get('uploadType');
      if (type === 'multipart') {
        const boundary = /^--([^\r\n]+)\r\n/.exec(body)?.[1] ?? '';
        const parts = body.split(`--${boundary}`).slice(1, 3);
        const strip = (s: string) => s.replace(/^\r\nContent-Type:[^\r\n]*\r\n\r\n/, '').replace(/\r\n$/, '');
        return this.create(JSON.parse(strip(parts[0])) as Record<string, unknown>, strip(parts[1]));
      }
      if (type === 'resumable') {
        const sid = `s${this.nextId++}`;
        this.sessions.set(sid, { meta: JSON.parse(body) as Record<string, unknown>, got: new Uint8Array(0) });
        return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=${sid}` } });
      }
    }
    if (p === '/upload/drive/v3/files' && method === 'PUT') {
      const s = this.sessions.get(url.searchParams.get('upload_id') ?? '');
      if (!s) return err(404, 'notFound', 'session');
      const range = (init.headers as Record<string, string> | undefined)?.['Content-Range'];
      if (range?.startsWith('bytes */')) {
        this.parts.push('?');
        if (s.made) return json(this.view(this.files.get(s.made)!));
        return new Response(null, { status: 308, headers: s.got.length ? { Range: `bytes=0-${s.got.length - 1}` } : {} });
      }
      const from = range ? Number(/^bytes (\d+)-/.exec(range)?.[1]) : 0;
      this.parts.push(String(from));
      if (from > s.got.length) return err(400, 'badRequest', 'a gap in the upload');
      const sent: Uint8Array = init.body instanceof Uint8Array ? init.body : new TextEncoder().encode(body);
      const cut = this.cuts.shift();
      const part = cut === undefined ? sent : sent.slice(0, cut);
      const got = new Uint8Array(from + part.length);
      got.set(s.got.slice(0, from));
      got.set(part, from);
      s.got = got;
      if (cut !== undefined && cut < sent.length) throw new TypeError(`error sending request for url (${url.href})`);
      const r = this.create(s.meta, new TextDecoder().decode(got));
      if (r.ok) s.made = String(s.meta.id ?? '') || undefined;
      if (cut !== undefined) throw new TypeError(`error sending request for url (${url.href})`);
      return r;
    }
    return err(400, 'unknownInFake', `${method} ${p}`);
  }
}
