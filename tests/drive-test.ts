// D-082 (issues #54, #28): every Google Drive request has a deadline – a stuck call (no answer, or a
// body that stops arriving) ends with DriveTimeout instead of holding a project's lock and the outbox;
// a timeout never pauses the outbox as "offline"; content above 5 MB goes as a resumable upload; a
// conflict copy retried after a timeout never makes a second copy or an empty folder.
// The real src/cloud/drive.ts runs against a fake fetch and a fake token (no request leaves the test).
import './offline-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { setCurrentAccount } = await import('../src/local/db');
const { isNetworkError } = await import('../src/local/connectivity');
const {
  createDriveProject,
  driveFileVersion,
  DriveError,
  DriveGone,
  DriveTimeout,
  readDriveContent,
  readDriveProject,
  scaleDriveTimeouts,
  SIMPLE_UPLOAD_MAX,
  updateDriveProject,
  uploadMs,
} = await import('../src/cloud/drive');
type DriveError = import('../src/cloud/drive').DriveError;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

setCurrentAccount('uT');
localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));
// 30 s -> 60 ms, 120 s -> 240 ms, an upload's 60 s and more -> 120 ms and more.
scaleDriveTimeouts(0.002);

type Handler = (url: string, init: RequestInit) => Promise<Response>;
let handler: Handler = async () => new Response('{}');
const calls: { url: string; method: string; body?: string; signal?: AbortSignal }[] = [];
globalThis.fetch = ((url: string, init: RequestInit = {}) => {
  calls.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? init.body : undefined, signal: init.signal ?? undefined });
  return handler(url, init);
}) as typeof fetch;

/** Never answers; aborted like the Tauri HTTP plugin does it (Error('Request cancelled'), not AbortError). */
const hangs: Handler = (_u, init) =>
  new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('Request cancelled')), { once: true }));
/** Never answers and ignores the abort signal (a stuck IPC call). */
const hangsDeaf: Handler = () => new Promise(() => undefined);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

async function outcome<T>(p: Promise<T>): Promise<{ kind: string; ms: number; status?: number; err?: unknown }> {
  const t0 = Date.now();
  try {
    await p;
    return { kind: 'ok', ms: Date.now() - t0 };
  } catch (e) {
    const kind = e instanceof DriveTimeout ? 'timeout' : e instanceof DriveGone ? 'gone' : e instanceof DriveError ? 'error' : 'other';
    return { kind, ms: Date.now() - t0, status: (e as DriveError).status, err: e };
  }
}

{
  // T54-1: metadata that never answers -> DriveTimeout (status 0) within its deadline; the request is aborted
  handler = hangs;
  calls.length = 0;
  const r = await outcome(driveFileVersion('x'));
  eq('T54-1: version that never answers -> DriveTimeout, status 0, within the deadline; request aborted', [r.kind, r.status, r.ms < 1000, calls[0]?.signal?.aborted], ['timeout', 0, true, true]);

  // T54-1b: a request that ignores the abort signal still ends
  handler = hangsDeaf;
  const d = await outcome(driveFileVersion('x'));
  eq('T54-1b: a request ignoring the abort -> still DriveTimeout', [d.kind, d.ms < 1000], ['timeout', true]);

  // T54-2: the answer starts but its body never ends -> DriveTimeout (reading the body is within the deadline)
  handler = async () => new Response(new ReadableStream({ start() {} }), { status: 200 });
  const b = await outcome(readDriveContent('x'));
  eq('T54-2: content whose body never ends -> DriveTimeout', [b.kind, b.ms < 2000], ['timeout', true]);

  // T54-3: an upload that never answers -> DriveTimeout; not a network error (the outbox is not paused)
  handler = hangs;
  const u = await outcome(updateDriveProject('x', '{"a":1}'));
  eq('T54-3: upload that never answers -> DriveTimeout', u.kind, 'timeout');
  eq('T54-3b: a timeout is not a network error (connectivity is not reported offline)', isNetworkError(u.err), false);

  // T54-4: opening a project that times out is a timeout, never "gone" (the file is not deleted)
  const o = await outcome(readDriveProject('x'));
  eq('T54-4: opening that times out -> DriveTimeout, not DriveGone', o.kind, 'timeout');

  // T54-5: answers in time are unchanged; errors keep their HTTP status
  handler = async () => json({ version: '7' });
  eq('T54-5: an answer in time is returned', await driveFileVersion('x'), '7');
  handler = async () => json({ error: { message: 'forbidden' } }, 403);
  const f = await outcome(driveFileVersion('x'));
  eq('T54-5b: an HTTP error stays an error with its status', [f.kind, f.status], ['error', 403]);
  handler = async () => json({ error: { message: 'File not found' } }, 404);
  eq('T54-5c: 404 when opening is still "gone"', (await outcome(readDriveProject('x'))).kind, 'gone');

  // Upload deadline by size: small at least 60 s, large longer, never above the cap
  eq('T54-6: upload deadline grows with the size, capped', [uploadMs(1000), uploadMs(2_500_000), uploadMs(50_000_000)], [61_000, 160_000, 300_000]);
}

{
  // N6 (5 MB): content above the simple-upload limit goes as a resumable session (metadata, then the content)
  const big = JSON.stringify({ text: 'x'.repeat(SIMPLE_UPLOAD_MAX + 10) });
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files/x?upload_id=S1' } });
    if (url.includes('upload_id=S1') && init.method === 'PUT') return json({ id: 'x', name: 'x.aidraft.json', modifiedTime: '', version: '9' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const f = await updateDriveProject('x', big);
  eq('5MB: resumable – PATCH starts the session, PUT sends the whole content; no simple upload', [
    f.version,
    calls.map((c) => `${c.method} ${c.url.includes('uploadType=resumable') ? 'session' : c.url.includes('upload_id') ? 'content' : 'other'}`),
    calls[1]?.body === big,
  ], ['9', ['PATCH session', 'PUT content'], true]);

  calls.length = 0;
  handler = async (url, init) => (init.method === 'PATCH' ? json({ id: 'x', name: 'x', modifiedTime: '', version: '3' }) : json({}, 400));
  await updateDriveProject('x', '{"small":true}');
  eq('5MB: small content still a simple upload (one request)', calls.map((c) => c.url.includes('uploadType=media')), [true]);

  // The limit is in bytes (UTF-8): fewer characters than 4 MiB but more bytes -> resumable
  const multi = JSON.stringify({ text: 'ž'.repeat(Math.ceil(SIMPLE_UPLOAD_MAX / 2) + 10) });
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files/x?upload_id=S2' } });
    if (url.includes('upload_id=S2') && init.method === 'PUT') return json({ id: 'x', name: 'x', modifiedTime: '', version: '10' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  await updateDriveProject('x', multi);
  eq('5MB: measured in bytes – Czech text under 4 MiB characters but over in bytes goes resumable', [multi.length < SIMPLE_UPLOAD_MAX, calls.map((c) => c.method)], [true, ['PATCH', 'PUT']]);
  eq('5MB: the simple-upload limit stays under Drive\'s 5 MB', SIMPLE_UPLOAD_MAX < 5 * 1024 * 1024, true);

  calls.length = 0;
  handler = async () => new Response(null, { status: 200 });
  const noSession = await outcome(updateDriveProject('x', big));
  eq('5MB: no upload session given -> an error, nothing sent', [noSession.kind, calls.filter((c) => c.method === 'PUT').length], ['error', 0]);
}

{
  // Z9: a conflict copy created with a tag is repeatable – a retry after a timed-out attempt finds
  // the folder / file that attempt created (no "(2)", no empty folder)
  type Item = { id: string; name: string; folder: boolean; parents: string[]; appProperties: Record<string, string> };
  const drive: Item[] = [{ id: 'root1', name: 'AIDraft', folder: true, parents: ['root'], appProperties: {} }];
  let n = 0;
  let uploadHangs = true;
  handler = async (url, init) => {
    const u = new URL(url);
    const q = u.searchParams.get('q') ?? '';
    if (init.method === 'POST' && u.pathname === '/drive/v3/files') {
      const meta = JSON.parse(init.body as string) as { name: string; parents: string[]; appProperties: Record<string, string> };
      const it = { id: `f${++n}`, name: meta.name, folder: true, parents: meta.parents, appProperties: meta.appProperties };
      drive.push(it);
      return json({ id: it.id });
    }
    if (init.method === 'POST' && u.searchParams.get('uploadType') === 'multipart') {
      if (uploadHangs) return hangs(url, init);
      const body = init.body as string;
      const meta = JSON.parse(body.split('\r\n\r\n')[1].split('\r\n--')[0]) as { name: string; parents: string[]; appProperties: Record<string, string> };
      const it = { id: `p${++n}`, name: meta.name, folder: false, parents: meta.parents, appProperties: meta.appProperties };
      drive.push(it);
      return json({ ...it, modifiedTime: '', version: '1' });
    }
    if (q.includes("name='AIDraft'")) return json({ files: [{ id: 'root1' }] });
    const tag = /key='aidraftCopy' and value='([^']*)'/.exec(q)?.[1];
    if (tag) {
      const folder = q.includes('mimeType = ');
      return json({ files: drive.filter((i) => i.folder === folder && i.appProperties.aidraftCopy === tag) });
    }
    if (q.includes("'root1' in parents")) return json({ files: drive.filter((i) => i.folder && i.parents[0] === 'root1') });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const first = await outcome(createDriveProject('Kopie', '{"a":1}', 'dX@4'));
  uploadHangs = false;
  const second = await createDriveProject('Kopie', '{"a":1}', 'dX@4');
  const third = await createDriveProject('Kopie', '{"a":1}', 'dX@4');
  const folders = drive.filter((i) => i.folder && i.parents[0] === 'root1');
  const files = drive.filter((i) => !i.folder);
  eq('Z9: copy retried after a timeout – one folder, one file, the same on every retry', [
    first.kind,
    folders.map((f) => f.name),
    files.length,
    second.file.id === third.file.id,
    second.name,
  ], ['timeout', ['Kopie'], 1, true, 'Kopie']);

  // Without a tag (a new project) nothing is looked up: the name is made unique as before
  const plain = await createDriveProject('Kopie', '{"b":1}');
  eq('Z9b: a project without a tag -> "Kopie (2)" as before', plain.name, 'Kopie (2)');
}

localStorage.removeItem('aidraft.google.tokens');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
