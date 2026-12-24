// D-082 (issues #54, #28): every Google Drive request has a deadline – a stuck call (no answer, or a
// body that stops arriving) ends with DriveTimeout instead of holding a project's lock and the outbox;
// a timeout never pauses the outbox as "offline"; content above 5 MB goes as a resumable upload; a
// conflict copy retried after a timeout never makes a second copy or an empty folder.
// The real src/cloud/drive.ts runs against a fake fetch and a fake token (no request leaves the test).
import './offline-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { setCurrentAccount } = await import('../src/local/db');
const { isNetworkError } = await import('../src/local/connectivity');
const { errText } = await import('../src/local/access');
const { refreshFor } = await import('../src/cloud/auth');
const {
  createDriveProject,
  createVersionFile,
  DriveMoved,
  driveFileState,
  driveFileVersion,
  driveRevisions,
  DRIVE_FULL_MSG,
  DriveAccountChanged,
  driveLasting,
  DRIVE_READ_MAX,
  DriveError,
  DriveTooLarge,
  DriveGone,
  isDriveFull,
  DriveTimeout,
  readDriveContent,
  readDriveProject,
  readDriveRevision,
  scaleDriveTimeouts,
  RESUMABLE_FROM,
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
  calls.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? init.body : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : undefined, signal: init.signal ?? undefined });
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

  // #645: no connection – the browser's error itself (the retries read it), its text for the user names Drive
  const netErr = new TypeError('Failed to fetch');
  handler = async () => {
    throw netErr;
  };
  const n = await outcome(updateDriveProject('x', '{"a":1}'));
  eq('#645 no connection: the same error, still a network one, said in Czech about Google Drive', [n.err === netErr, isNetworkError(n.err), netErr.message, errText(n.err)], [true, true, 'Failed to fetch', 'Nepodařilo se spojit s Google Diskem. Zkontrolujte připojení k internetu a zkuste to znovu.']);

  // T54-5: answers in time are unchanged; errors keep their HTTP status
  handler = async () => json({ version: '7' });
  eq('T54-5: an answer in time is returned', await driveFileVersion('x'), '7');
  handler = async () => json({ error: { message: 'forbidden' } }, 403);
  const f = await outcome(driveFileVersion('x'));
  eq('T54-5b: an HTTP error stays an error with its status', [f.kind, f.status], ['error', 403]);
  // #185: Drive's reason is kept; a full Drive is said plainly in Czech (Drive's own message is English)
  const errOf = async (body: unknown, status: number) => {
    handler = async () => (typeof body === 'string' ? new Response(body, { status }) : json(body, status));
    return (await outcome(updateDriveProject('x', '{"a":1}'))).err as DriveError;
  };
  const full = await errOf({ error: { code: 403, message: 'The user\'s Drive storage quota has been exceeded.', errors: [{ domain: 'usageLimits', reason: 'storageQuotaExceeded', message: 'x' }] } }, 403);
  eq('#185 full Drive: reason storageQuotaExceeded, status 403, the Czech message, isDriveFull', [full.reason, full.status, full.message, isDriveFull(full)], ['storageQuotaExceeded', 403, DRIVE_FULL_MSG, true]);
  const rate = await errOf({ error: { message: 'User rate limit exceeded.', errors: [{ reason: 'userRateLimitExceeded' }] } }, 403);
  eq('#185 a rate limit: its reason, Drive\'s message, not "full"', [rate.reason, rate.message, isDriveFull(rate)], ['userRateLimitExceeded', 'Google Disk: User rate limit exceeded.', false]);
  // One at a time: the fake fetch has one handler
  const seq = async (cases: [unknown, number][]) => {
    const out: DriveError[] = [];
    for (const [body, status] of cases) out.push(await errOf(body, status));
    return out;
  };
  const odd = await seq([
    [{ error: { message: 'x', errors: [{ reason: 'storage Quota<b>' }] } }, 403],
    [{ error: { message: 'x', errors: [{ reason: 42 }] } }, 403],
    [{ error: { message: 'x', errors: 'storageQuotaExceeded' } }, 403],
    [{ error: { message: 'x', errors: [] } }, 403],
    ['<html>not json</html>', 403],
    [{ error: { message: { reason: 'storageQuotaExceeded' } } }, 403],
  ]);
  eq('#185 a reason that is not a plain name, or none: empty, never "full"; the message falls back to the status', [odd.map((e) => e.reason), odd.map((e) => isDriveFull(e)), odd[4].message, odd[5].message], [
    ['', '', '', '', '', ''],
    [false, false, false, false, false, false],
    'Google Disk: 403',
    'Google Disk: 403',
  ]);
  const two = await seq([
    [{ error: { message: 'x', errors: [{ reason: 'storageQuotaExceeded' }, { reason: 'other' }] } }, 403],
    [{ error: { message: 'x', errors: [{ reason: 'other' }, { reason: 'storageQuotaExceeded' }] } }, 403],
    [{ error: { message: 'x', errors: [null, { reason: 'bad reason' }, { reason: 'userRateLimitExceeded' }] } }, 403],
  ]);
  eq('#185 several reasons: a full Drive wins wherever listed, else the first plain one', two.map((e) => e.reason), ['storageQuotaExceeded', 'storageQuotaExceeded', 'userRateLimitExceeded']);
  eq('#185 isDriveFull: only a DriveError with that reason', [isDriveFull(new Error('storageQuotaExceeded')), isDriveFull(new DriveError('x', 403)), isDriveFull(null)], [false, false, false]);
  // #185 follow-up: which refusals last until the user acts, and which may pass
  const E = (status: number, reason = '', message = 'Google Disk: x') => new DriveError(message, status, reason);
  eq('#185 driveLasting: full, gone, denied, invalid, item limits; rate limits, no reason (a proxy), server errors, timeouts and the rest pass', [
    driveLasting(E(403, 'storageQuotaExceeded')),
    driveLasting(E(404)),
    driveLasting(new DriveGone()),
    driveLasting(E(403, 'insufficientFilePermissions')),
    driveLasting(E(403, 'appNotAuthorizedToFile')),
    driveLasting(E(403)),
    driveLasting(E(400, 'invalid')),
    driveLasting(E(400)),
    driveLasting(E(403, 'activeItemCreationLimitExceeded', 'Google Disk: The limit for the number of items has been exceeded.')),
    driveLasting(E(403, 'numChildrenInNonRootLimitExceeded', 'Google Disk: limit')),
    driveLasting(E(403, 'myDriveHierarchyDepthLimitExceeded')),
    driveLasting(E(403, 'teamDriveFileLimitExceeded')),
    driveLasting(E(403, 'teamDriveHierarchyTooDeep')),
    driveLasting(E(403, 'quotaExceeded')),
    driveLasting(E(403, 'downloadQuotaExceeded')),
    driveLasting(E(403, 'userRateLimitExceededUnreg')),
    driveLasting(E(403, 'userRateLimitExceeded')),
    driveLasting(E(403, 'rateLimitExceeded')),
    driveLasting(E(403, 'dailyLimitExceeded')),
    driveLasting(E(403, 'sharingRateLimitExceeded')),
    driveLasting(E(403, '', 'Google Disk: User Rate Limit Exceeded')),
    driveLasting(E(429)),
    driveLasting(E(500)),
    driveLasting(E(503, 'backendError')),
    driveLasting(E(401)),
    driveLasting(E(409)),
    driveLasting(E(0)),
    driveLasting(new DriveTimeout(1000)),
    driveLasting(new DriveAccountChanged()),
    driveLasting(new Error('Failed to fetch')),
    driveLasting(null),
  ], [
    'full', 'gone', 'gone', 'denied', 'denied', null, 'invalid', null, 'limit', 'limit', 'limit', 'limit', 'limit',
    null, null, null,
    null, null, null, null, null, null, null, null, null, null, null, null, null, null, null,
  ]);
  handler = async () => json({ error: { message: 'File not found' } }, 404);
  eq('T54-5c: 404 when opening is still "gone"', (await outcome(readDriveProject('x'))).kind, 'gone');

  // Upload deadline by size: small at least 60 s, large longer, never above the cap
  eq('T54-6: upload deadline grows with the size, capped', [uploadMs(1000), uploadMs(2_500_000), uploadMs(50_000_000)], [61_000, 160_000, 300_000]);
}

{
  // N6 (5 MB): content above RESUMABLE_FROM goes as a resumable session (metadata, then the content)
  const big = JSON.stringify({ text: 'x'.repeat(SIMPLE_UPLOAD_MAX + 10) });
  const session = 'https://www.googleapis.com/upload/drive/v3/files/x?upload_id=S1';
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    if (url === session && init.method === 'PUT') return json({ id: 'x', name: 'x.aidraft.json', modifiedTime: '', version: '9' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const f = await updateDriveProject('x', big);
  eq('5MB: resumable – PATCH starts the session, PUT sends the whole content; no simple upload', [
    f.version,
    calls.map((c) => `${c.method} ${c.url.includes('uploadType=resumable') ? 'session' : c.url === session ? 'content' : 'other'}`),
    calls[1]?.body === big,
  ], ['9', ['PATCH session', 'PUT content'], true]);

  calls.length = 0;
  handler = async (url, init) => (init.method === 'PATCH' ? json({ id: 'x', name: 'x', modifiedTime: '', version: '3' }) : json({}, 400));
  await updateDriveProject('x', '{"small":true}');
  eq('5MB: small content still a simple upload (one request)', calls.map((c) => c.url.includes('uploadType=media')), [true]);

  // #641 (D-230): the marks go in the same request as the content – small ones together, large ones with the session
  calls.length = 0;
  await updateDriveProject('x', '{"small":true}', { aidraftH: 'a.1.b', old: null });
  eq('marks: a small content with them in one request', [calls.length, calls[0].method, calls[0].url.includes('uploadType=multipart'), calls[0].body!.includes('{"appProperties":{"aidraftH":"a.1.b","old":null}}'), calls[0].body!.includes('{"small":true}'), decodeURIComponent(calls[0].url).includes('appProperties')], [1, 'PATCH', true, true, true, true]);
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    return url === session && init.method === 'PUT' ? json({ id: 'x', name: 'x', modifiedTime: '', version: '4' }) : json({}, 400);
  };
  await updateDriveProject('x', big, { aidraftH: 'a.1.b' });
  eq('marks: a large content – with the upload session', [calls.length, calls[0].body, calls[1].body === big], [2, '{"appProperties":{"aidraftH":"a.1.b"}}', true]);
  calls.length = 0;
  handler = async (url) => (url.includes('/revisions/r%2F1?alt=media') ? new Response('{"old":1}') : url.includes('pageToken') ? json({ revisions: [{ id: 'r2' }] }) : url.includes('/revisions?') ? json({ revisions: [{ id: 'r/1', size: '9' }], nextPageToken: 'p' }) : json({ version: 7, headRevisionId: 'r2', appProperties: { a: '1' }, size: '5' }));
  eq('revisions: every page, one content, the state with the marks', [await driveRevisions('x'), await readDriveRevision('x', 'r/1'), await driveFileState('x')], [[{ id: 'r/1', size: '9' }, { id: 'r2' }], '{"old":1}', { version: '7', rev: 'r2', props: { a: '1' } }]);

  // The limit is in bytes (UTF-8): fewer characters than RESUMABLE_FROM but more bytes -> resumable
  const multi = JSON.stringify({ text: 'ž'.repeat(Math.ceil(RESUMABLE_FROM / 2) + 10) });
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    if (url === session && init.method === 'PUT') return json({ id: 'x', name: 'x', modifiedTime: '', version: '10' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  await updateDriveProject('x', multi);
  eq('5MB: measured in bytes – Czech text under the limit in characters but over in bytes goes resumable', [multi.length < RESUMABLE_FROM, calls.map((c) => c.method)], [true, ['PATCH', 'PUT']]);
  eq("5MB: the limits stay under Drive's 5 MB", [SIMPLE_UPLOAD_MAX < 5 * 1024 * 1024, RESUMABLE_FROM <= SIMPLE_UPLOAD_MAX], [true, true]);

  // No session address (the web: Location not readable through CORS): up to 4 MB a simple upload instead
  const mid = JSON.stringify({ text: 'x'.repeat(2 * RESUMABLE_FROM) });
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200 });
    if (url.includes('uploadType=media') && init.method === 'PATCH') return json({ id: 'x', name: 'x', modifiedTime: '', version: '11' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const fb = await updateDriveProject('x', mid);
  eq('web: no session address – up to 4 MB uploaded simply instead', [fb.version, calls.map((c) => (c.url.includes('uploadType=media') ? 'simple' : 'session'))], ['11', ['session', 'simple']]);
  calls.length = 0;
  handler = async () => new Response(null, { status: 200 });
  const noSession = await outcome(updateDriveProject('x', big));
  eq('5MB: no upload session given above 4 MB -> an error, nothing sent', [noSession.kind, calls.filter((c) => c.method === 'PUT').length], ['error', 0]);

  // Resumed (large projects, slow connection): the attempt times out, Drive has the first 1 000 000
  // bytes – the rest is sent from there
  const two = JSON.stringify({ text: 'y'.repeat(2 * RESUMABLE_FROM) });
  calls.length = 0;
  let puts = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (url === session && h['Content-Range'] === `bytes */${two.length}`) return new Response(null, { status: 308, headers: { Range: 'bytes=0-999999' } });
    if (url === session && init.method === 'PUT') return ++puts === 1 ? hangs(url, init) : json({ id: 'x', name: 'x', modifiedTime: '', version: '12', range: h['Content-Range'], size: (init.body as Uint8Array).length });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const res = (await updateDriveProject('x', two)) as unknown as { version: string; range: string; size: number };
  eq('resume: after a timed-out attempt the rest is sent from what Drive has', [res.version, res.range, res.size], ['12', `bytes 1000000-${two.length - 1}/${two.length}`, two.length - 1_000_000]);

  // Drive finished it meanwhile (the answer was lost): the status gives the file, nothing sent again
  calls.length = 0;
  puts = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (h['Content-Range']?.startsWith('bytes */')) return json({ id: 'x', name: 'x', modifiedTime: '', version: '13' });
    if (init.method === 'PUT') return ++puts === 1 ? hangs(url, init) : json({}, 400);
    return json({}, 400);
  };
  eq('resume: finished meanwhile – the file from the status, nothing sent again', [(await updateDriveProject('x', two)).version, puts], ['13', 1]);

  // No progress three times in a row: given up with the timeout (the outbox tries again later)
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (h['Content-Range']?.startsWith('bytes */')) return new Response(null, { status: 308 });
    puts++;
    return hangs(url, init);
  };
  puts = 0;
  eq('resume: no progress – given up with DriveTimeout after 3 attempts', [(await outcome(updateDriveProject('x', two))).kind, puts], ['timeout', 3]);
}

{
  // The session address must be Drive's own (the token goes there): another one is treated as none
  const mid = JSON.stringify({ text: 'x'.repeat(2 * RESUMABLE_FROM) });
  calls.length = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: 'https://evil.example/upload/drive/v3/files/x?upload_id=S' } });
    if (url.includes('uploadType=media') && init.method === 'PATCH') return json({ id: 'x', name: 'x', modifiedTime: '', version: '14' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const f = await updateDriveProject('x', mid);
  eq('session: a foreign address gets nothing – simple upload instead', [f.version, calls.some((c) => c.url.startsWith('https://evil.example'))], ['14', false]);

  // Resumed Czech text: what Drive keeps + what is sent after = the content byte for byte, even when
  // Drive's count goes back below what was already sent and splits a "ž"
  const session = 'https://www.googleapis.com/upload/drive/v3/files/x?upload_id=S2';
  const cz = JSON.stringify({ text: 'ž'.repeat(RESUMABLE_FROM) });
  const all = new TextEncoder().encode(cz);
  const stored = new Uint8Array(all.length);
  const ranges: string[] = [];
  let put = 0;
  const kept = [1_000_001, 700_001]; // odd: in the middle of a 2-byte "ž"; then lower than before
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (url === session && h['Content-Range']?.startsWith('bytes */')) return new Response(null, { status: 308, headers: { Range: `bytes=0-${kept.shift()! - 1}` } });
    if (url === session && init.method === 'PUT') {
      const body = init.body as Uint8Array;
      const start = h['Content-Range'] ? Number(/bytes (\d+)-/.exec(h['Content-Range'])![1]) : 0;
      ranges.push(h['Content-Range'] ?? 'whole');
      stored.set(body, start);
      return ++put <= 2 ? hangs(url, init) : json({ id: 'x', name: 'x', modifiedTime: '', version: '15' });
    }
    return json({ error: { message: 'unexpected' } }, 400);
  };
  const done = await updateDriveProject('x', cz);
  eq('resume: bytes on Drive = the content (multibyte split, count going back)', [
    done.version,
    ranges,
    new TextDecoder().decode(stored) === cz,
  ], ['15', ['whole', `bytes 1000001-${all.length - 1}/${all.length}`, `bytes 700001-${all.length - 1}/${all.length}`], true]);
}

{
  // The account changes during a resumable upload: no further part goes under the new account
  const session = 'https://www.googleapis.com/upload/drive/v3/files/x?upload_id=S3';
  const two = JSON.stringify({ text: 'q'.repeat(2 * RESUMABLE_FROM) });
  let parts = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (h['Content-Range']?.startsWith('bytes */')) return new Response(null, { status: 308, headers: { Range: 'bytes=0-999' } });
    parts++;
    setCurrentAccount('uOther');
    return hangs(url, init);
  };
  const o = await outcome(updateDriveProject('x', two));
  setCurrentAccount('uT');
  eq('resume: account changed – no further part sent', [(o.err as Error)?.constructor?.name, parts], ['DriveAccountChanged', 1]);
  // … or while Drive is asked how much it has
  parts = 0;
  handler = async (url, init) => {
    if (url.includes('uploadType=resumable')) return new Response(null, { status: 200, headers: { Location: session } });
    const h = (init.headers ?? {}) as Record<string, string>;
    if (h['Content-Range']?.startsWith('bytes */')) {
      setCurrentAccount('uOther');
      return new Response(null, { status: 308, headers: { Range: 'bytes=0-999' } });
    }
    parts++;
    return hangs(url, init);
  };
  const o2 = await outcome(updateDriveProject('x', two));
  setCurrentAccount('uT');
  eq('resume: account changed during the status query – no further part sent', [(o2.err as Error)?.constructor?.name, parts], ['DriveAccountChanged', 1]);
}

{
  // #654: a large upload whose connection was cut goes on from what Drive has – at once, or by the next same call
  // (the outbox); the session is never finished for a file that changed meanwhile, and its address is never told.
  const text = JSON.stringify({ text: 'ř'.repeat(RESUMABLE_FROM) });
  const all = new TextEncoder().encode(text);
  const N = all.length;
  interface S {
    meta: { id?: string; appProperties?: Record<string, string | null> };
    got: Uint8Array;
    done?: boolean;
  }
  const said: string[] = [];
  let sessions = new Map<string, S>();
  let made = new Map<string, { rev: number; content: string; props: Record<string, string | null> }>();
  let begun = 0;
  let sent: string[] = [];
  /** Bytes taken of the next parts before the connection is cut. */
  let cuts: number[] = [];
  /** Requests failing with no connection from the cut on. */
  let offline = 0;
  let cutOffline = 0;
  let refuse: { status: number; reason?: string; times: number; on?: 'status' | 'part' } | null = null;
  let onStatus: (() => void) | null = null;
  const reset = () => {
    sessions = new Map();
    made = new Map([['x', { rev: 1, content: '{}', props: {} }]]);
    sent = [];
    cuts = [];
    offline = cutOffline = begun = 0;
    refuse = null;
    onStatus = null;
  };
  reset();
  const dropped = (url: string) => new TypeError(`error sending request for url (${url})`);
  const view = (id: string) => {
    const f = made.get(id)!;
    return json({ id, name: id, modifiedTime: '', version: String(f.rev * 3), headRevisionId: `r${f.rev}`, appProperties: f.props, parents: ['p'] });
  };
  const finish = (s: S, id: string) => {
    const was = made.get(id);
    s.done = true;
    made.set(id, { rev: (was?.rev ?? 0) + 1, content: new TextDecoder().decode(s.got), props: { ...was?.props, ...s.meta.appProperties } });
  };
  const big654: Handler = async (url, init) => {
    if (offline > 0 && offline--) throw dropped(url);
    const u = new URL(url);
    const h = (init.headers ?? {}) as Record<string, string>;
    const file = /\/files\/([^/]+)$/.exec(u.pathname)?.[1];
    const sid = u.searchParams.get('upload_id');
    if (!sid && u.searchParams.get('uploadType') === 'resumable') {
      const meta = JSON.parse(init.body as string) as S['meta'];
      if (file && !made.has(file)) return json({ error: { message: 'not found' } }, 404);
      const made1 = `SECRET${++begun}`;
      sessions.set(made1, { meta: { ...meta, id: file ?? meta.id }, got: new Uint8Array(0) });
      return new Response(null, { status: 200, headers: { Location: `${u.origin}${u.pathname}?uploadType=resumable&upload_id=${made1}` } });
    }
    if (sid && init.method === 'PUT') {
      const s = sessions.get(sid);
      const range = h['Content-Range'];
      const asks = !!range?.startsWith('bytes */');
      if (refuse && refuse.times > 0 && (!refuse.on || (refuse.on === 'status') === asks)) {
        refuse.times--;
        return json({ error: { message: `refused ${url}`, errors: [{ reason: refuse.reason ?? 'x' }] } }, refuse.status);
      }
      if (!s) return json({ error: { message: 'no session' } }, 404);
      const id = s.meta.id!;
      if (asks) {
        sent.push('?');
        onStatus?.();
        if (s.done) return view(id);
        return new Response(null, { status: 308, headers: s.got.length ? { Range: `bytes=0-${s.got.length - 1}` } : {} });
      }
      const from = range ? Number(/bytes (\d+)-/.exec(range)![1]) : 0;
      sent.push(String(from));
      if (from !== s.got.length) return json({ error: { message: 'wrong place' } }, 400);
      const body = init.body as Uint8Array;
      const cut = cuts.shift();
      const part = cut === undefined ? body : body.slice(0, cut);
      const got = new Uint8Array(from + part.length);
      got.set(s.got);
      got.set(part, from);
      s.got = got;
      if (s.got.length === N) finish(s, id);
      if (cut !== undefined) {
        offline = cutOffline;
        throw dropped(url);
      }
      return view(id);
    }
    if (init.method === undefined && file && u.pathname.startsWith('/drive/v3/')) return made.has(file) ? view(file) : json({ error: { message: 'not found' } }, 404);
    return json({ error: { message: 'unexpected' } }, 400);
  };
  handler = big654;
  const M1 = { aidraftH: 'w.1.aaa' };
  const up = async (o: { content?: string; props?: Record<string, string>; pos?: string } = {}) => {
    const r = await outcome(updateDriveProject('x', o.content ?? text, o.props ?? M1, o.pos ?? 'r1'));
    if (r.err) said.push(String(r.err), String((r.err as Error).stack), JSON.stringify(r.err));
    return r;
  };
  const right = () => [made.get('x')!.content === text, made.get('x')!.props.aidraftH];
  /** Cut after `n` bytes and offline: this call ends, the next one may go on. */
  const cutOff = async (n = 1_500_001) => {
    reset();
    cuts = [n];
    cutOffline = 1;
    const r = await up();
    offline = 0;
    sent = [];
    return r;
  };

  cuts = [1_500_001];
  eq('#654: a connection cut for a moment – the same call sends only the rest', [(await up()).kind, sent, begun, right()], ['ok', ['0', '?', '1500001'], 1, [true, 'w.1.aaa']]);

  const off = await cutOff();
  eq('#654: still no connection – the call ends as a network error (the outbox waits for the connection)', [off.kind, isNetworkError(off.err), begun], ['other', true, 1]);
  eq('… the next same call asks Drive and sends only the rest, in the same session', [(await up()).kind, sent, begun, right()], ['ok', ['?', '1500001'], 1, [true, 'w.1.aaa']]);
  sent = [];
  made.get('x')!.rev = 1; // (even the very same upload)
  await up();
  eq('… a finished session is not used again', [sent, begun], [['0'], 2]);

  await cutOff();
  const other = JSON.stringify({ text: 'š'.repeat(RESUMABLE_FROM) });
  eq('#654: another content – a new upload from the start', [(await up({ content: other })).kind, sent, begun, made.get('x')!.content === other], ['ok', ['0'], 2, true]);
  await cutOff();
  eq('#654: other marks – a new upload', [(await up({ props: { aidraftH: 'w.2.bbb' } })).kind, sent, begun, right()], ['ok', ['0'], 2, [true, 'w.2.bbb']]);
  await cutOff();
  made.get('x')!.rev = 2;
  eq('#654: another version on Drive (known) – a new upload', [(await up({ pos: 'r2' })).kind, sent, begun], ['ok', ['0'], 2]);
  await cutOff();
  setCurrentAccount('uOther');
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'other-token', exp: Date.now() + 3_600_000, uid: 'uOther' }));
  const foreign = await up();
  eq('#654: another account – a new upload', [foreign.kind, sent, begun], ['ok', ['0'], 2]);
  setCurrentAccount('uT');
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));

  // The file changed while the upload was interrupted: the session has the marks from before – never finished
  await cutOff();
  made.set('x', { rev: 2, content: '{"other":1}', props: { aidraftH: 'z.1.ccc' } });
  const moved = await up();
  eq('#654: the file changed meanwhile – not finished with the old marks', [moved.err instanceof DriveMoved, isNetworkError(moved.err), driveLasting(moved.err), sent, made.get('x')!.content], [true, false, null, ['?'], '{"other":1}']);
  sent = [];
  eq('… and the session is forgotten: the next call begins a new one', [(await up({ pos: 'r2' })).kind, sent, begun], ['ok', ['0'], 2]);
  reset();
  cuts = [1000];
  onStatus = () => made.set('x', { rev: 2, content: '{"other":1}', props: {} });
  eq('… the same within one call', [(await up()).err instanceof DriveMoved, sent], [true, ['0', '?']]);

  // The session is gone (404, 410): one new one from the start
  for (const status of [404, 410]) {
    await cutOff();
    refuse = { status, times: 1 };
    eq(`#654: ${status} for the session – one new upload from the start`, [(await up()).kind, sent, begun, right()], ['ok', ['0'], 2, [true, 'w.1.aaa']]);
    await cutOff();
    refuse = { status, times: 9 };
    const r = await up();
    eq(`… ${status} again – given up, not round and round`, [r.kind, r.status, driveLasting(r.err), begun], ['error', 0, null, 2]);
    await cutOff();
    refuse = { status, times: 1 };
    made.get('x')!.rev = 2;
    eq(`… ${status} and the file changed – not begun with the old marks`, [(await up()).err instanceof DriveMoved, begun], [true, 1]);
    await cutOff();
    refuse = { status, times: 1 };
    made.delete('x');
    const gone = await outcome(updateDriveProject('x', text, M1, 'r1'));
    eq(`… ${status} and the file is gone – 404 as for any file`, [gone.status, driveLasting(gone.err), begun], [404, 'gone', 1]);
  }

  // Passing refusals: the session stays for the next attempt
  for (const [status, reason] of [[500], [503], [429], [401], [408], [403, 'rateLimitExceeded'], [403, 'userRateLimitExceeded']] as [number, string?][])
    for (const on of ['status', 'part'] as const) {
      await cutOff();
      // A 401 is tried once more with a new token by every request (none here: signed in stays as it is).
      refuse = { status, reason, times: 1, on };
      const r = await up();
      refuse = null;
      sent = [];
      const r2 = r.kind === 'ok' ? r : await up();
      eq(`#654: ${status} ${reason ?? ''} (${on}) – the upload goes on later in the same session`, [r2.kind, begun, right()], ['ok', 1, [true, 'w.1.aaa']]);
    }
  // Refused for good: the session is over
  {
    await cutOff();
    refuse = { status: 403, reason: 'storageQuotaExceeded', times: 1 };
    const r = await up();
    sent = [];
    eq('#654: a full Drive – an error at once, the next one is a new upload', [r.kind, r.status, (await up()).kind, sent, begun], ['error', 403, 'ok', ['0'], 2]);
  }
  // Any other refusal of an upload gone on with may be of the old session only: one new upload decides
  for (const [status, reason] of [[400], [403, 'insufficientFilePermissions']] as [number, string?][])
    for (const on of ['status', 'part'] as const) {
      await cutOff();
      refuse = { status, reason, times: 1, on };
      eq(`#654: ${status} (${on}) for an old session – one new upload`, [(await up()).kind, sent.at(-1), begun, right()], ['ok', '0', 2, [true, 'w.1.aaa']]);
      await cutOff();
      refuse = { status, reason, times: 9 };
      const r = await up();
      eq(`… ${status} for the new one too – refused`, [r.status, begun], [status, 2]);
      reset();
      refuse = { status, reason, times: 1 };
      const f = await up();
      eq(`… ${status} for a fresh upload – refused at once`, [f.status, begun], [status, 1]);
    }
  // A session Drive lets nowhere: given up after five calls, a new one then works
  for (const on of ['status', 'part'] as const) {
    await cutOff();
    // (With the parts refused the first call still learns that Drive has more: progress.)
    const times = on === 'part' ? 6 : 5;
    refuse = { status: 500, times, on };
    const kinds: string[] = [];
    for (let i = 0; i <= times; i++) kinds.push((await up()).kind);
    eq(`#654: 500 again and again (${on}) – after five calls without progress a new upload`, [kinds.lastIndexOf('error'), kinds.at(-1), begun, sent.at(-1), right()], [times - 1, 'ok', 2, '0', [true, 'w.1.aaa']]);
    await cutOff();
    refuse = { status: 500, times: times - 1, on };
    for (let i = 0; i < times; i++) await up();
    eq(`… one call less – still the same session (${on})`, [begun, right()], [1, [true, 'w.1.aaa']]);
    await cutOff();
    refuse = { status: 429, times: 7, on };
    for (let i = 0; i < 8; i++) await up();
    eq(`… 429 says nothing about the session (${on}) – it stays`, [begun, right()], [1, [true, 'w.1.aaa']]);
  }
  // No connection for however long: the session stays
  await cutOff();
  offline = 9;
  for (let i = 0; i < 9; i++) await up();
  sent = [];
  eq('#654: nine calls without a connection – the session stays', [(await up()).kind, sent, begun], ['ok', ['?', '1500001'], 1]);

  // Everything arrived, only the answer was lost
  await cutOff(N);
  eq('#654: finished while the connection was lost – taken, nothing sent again', [(await up()).kind, sent, made.get('x')!.rev, right()], ['ok', ['?'], 2, [true, 'w.1.aaa']]);
  sent = [];
  made.get('x')!.rev = 1;
  await up();
  eq('… and that session is not used again', [sent, begun], [['0'], 2]);
  // Signed in, but Drive refuses the token twice (401 as Drive's answer): the session stays
  await cutOff();
  const h2 = handler;
  let bad = 2;
  handler = async (url, init) => {
    if (!bad) return h2(url, init);
    localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: `test-token-${bad--}`, exp: Date.now() + 3_600_000, uid: 'uT' }));
    return json({ error: { message: 'expired' } }, 401);
  };
  const refused = await up();
  handler = h2;
  eq('#654: 401 also with a new token – an error, the session stays', [refused.kind, refused.status, (await up()).kind, sent, begun], ['error', 401, 'ok', ['?', '1500001'], 1]);
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));

  // A connection cut again and again: goes on while Drive has more each time, given up after 3 without progress
  reset();
  cuts = [1000, 1000, 1000, 1000, 1000];
  eq('#654: cut five times with progress – finished', [(await up()).kind, sent.filter((x) => x !== '?'), begun], ['ok', ['0', '1000', '2000', '3000', '4000', '5000'], 1]);
  reset();
  cuts = [0, 0, 0, 0, 0];
  const none = await up();
  eq('#654: cut with no progress three times – given up as a network error', [isNetworkError(none.err), sent.filter((x) => x !== '?').length], [true, 3]);
  cuts = [];
  sent = [];
  eq('… and the next one is a new upload', [(await up()).kind, sent, begun], ['ok', ['0'], 2]);
  // … but what Drive has already isn't thrown away
  reset();
  cuts = [1_000_000, 0, 0, 0, 0];
  const some = await up();
  cuts = [];
  sent = [];
  eq('#654: three quick cuts with a part on Drive – ends, the next call goes on', [some.kind, (await up()).kind, sent, begun], ['other', 'ok', ['?', '1000000'], 1]);
  // A count going up and down is no progress
  reset();
  let up1 = 0;
  const h1 = handler;
  handler = async (url, init) => {
    const range = ((init.headers ?? {}) as Record<string, string>)['Content-Range'];
    if (!url.includes('upload_id')) return h1(url, init);
    if (range?.startsWith('bytes */')) return new Response(null, { status: 308, headers: { Range: `bytes=0-${up1 % 2 ? 999 : 499}` } });
    if (++up1 > 20) return view('x');
    throw dropped(url);
  };
  eq('#654: Drive says more and less in turn – given up, not round and round', [(await up({ props: { aidraftH: 'w.9.zzz' } })).kind, up1], ['other', 4]);
  handler = h1;

  // Without the file's place (overwritten whatever is there) nothing is kept for later calls
  reset();
  cuts = [1000];
  cutOffline = 1;
  await outcome(updateDriveProject('x', text));
  offline = 0;
  sent = [];
  await updateDriveProject('x', text);
  eq('#654: an upload without the file\'s place is not gone on with later', [sent, begun], [['0'], 2]);

  // New files: the same ID, one file
  reset();
  cuts = [1000];
  cutOffline = 1;
  const version = () => outcome(createVersionFile('p', 'v1', 'v', '', { of: 'x', vid: 'v', sha: 's', kind: 'named', at: '1' }, text));
  const v1 = await version();
  offline = 0;
  sent = [];
  eq('#654: a new file (a version) – the next same call sends only the rest', [isNetworkError(v1.err), (await version()).kind, sent, begun, made.get('v1')?.content === text], [true, 'ok', ['?', '1000'], 1, true]);

  // The address (it lets anybody go on with the upload) is in no error
  eq('#654: the address of the upload in no message', [said.length > 10, said.filter((x) => /upload_id|SECRET|\/upload\/drive/.test(x))], [true, []]);
  handler = async () => {
    throw 'error sending request for url (https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=SECRET9)';
  };
  const str = await outcome(updateDriveProject('x', '{}'));
  eq('… nor when the client throws plain text', [String(str.err), isNetworkError(str.err)], ['Error: error sending request for url (Google Disk)', true]);
}

{
  // A 401 after another request already got a new token: retried with that token, no refresh of its own
  const auth: string[] = [];
  handler = async (_url, init) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    auth.push(h.Authorization);
    if (h.Authorization === 'Bearer test-token') {
      localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token-2', exp: Date.now() + 3_600_000, uid: 'uT' }));
      return json({ error: { message: 'expired' } }, 401);
    }
    return json({ version: '7' });
  };
  const v = await outcome(driveFileVersion('x'));
  eq('401: retried with the token another request got meanwhile', [v.kind, auth], ['ok', ['Bearer test-token', 'Bearer test-token-2']]);

  // … never with the token of another account that signed in meanwhile: no request, no upload session of its own
  auth.length = 0;
  const two = JSON.stringify({ text: 'k'.repeat(2 * RESUMABLE_FROM) });
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));
  handler = async (_url, init) => {
    auth.push(((init.headers ?? {}) as Record<string, string>).Authorization);
    setCurrentAccount('uOther');
    localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'other-token', exp: Date.now() + 3_600_000, uid: 'uOther' }));
    return json({ error: { message: 'expired' } }, 401);
  };
  const o = await outcome(updateDriveProject('x', two, { aidraftH: 'k.1.k' }, 'r1'));
  setCurrentAccount('uT');
  eq('401: another account signed in meanwhile – not tried again with its token', [(o.err as Error)?.constructor?.name, auth], ['DriveAccountChanged', ['Bearer test-token']]);
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' }));
}

{
  // A download broken after part of the data is an error, never the partial text
  handler = async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"text":"pů'));
          setTimeout(() => c.error(new Error('connection reset')), 20);
        },
      }),
      { status: 200 },
    );
  eq('download: broken mid-way -> an error, no partial content', (await outcome(readDriveContent('x'))).kind !== 'ok', true);
}

{
  // Download: the deadline counts from the last data – a slow but moving download goes on, a stalled one ends
  const slow = (pieces: number, stallAfter = Infinity): Handler => async () =>
    new Response(
      new ReadableStream({
        async start(c) {
          for (let i = 0; i < pieces; i++) {
            if (i >= stallAfter) return; // never closed
            await new Promise((r) => setTimeout(r, 40));
            c.enqueue(new TextEncoder().encode('ab'));
          }
          c.close();
        },
      }),
      { status: 200 },
    );
  handler = slow(10); // 400 ms in all > 240 ms (READ_MS), a piece every 40 ms < 60 ms (idle)
  const moving = await outcome(readDriveContent('x'));
  handler = slow(10, 2);
  const stalled = await outcome(readDriveContent('x'));
  handler = slow(10);
  const text = await readDriveContent('x');
  eq('download: slow but moving -> read whole; stalled -> DriveTimeout', [moving.kind, text.length, stalled.kind], ['ok', 20, 'timeout']);
}

{
  // A token refresh that finishes after the account's tokens were replaced is dropped (D-082)
  const t = { uid: 'uA', refresh: 'r1' };
  eq('token: a late refresh applies only to the same account and refresh token', [
    refreshFor(t, { uid: 'uA', refresh: 'r1' }),
    refreshFor(t, { uid: 'uB', refresh: 'r2' }),
    refreshFor(t, { uid: 'uA', refresh: 'r9' }),
    refreshFor(t, null),
  ], [true, false, false, false]);
}

{
  // Z9: a conflict copy created with a tag is repeatable – a retry after a timed-out attempt finds
  // the folder / file that attempt created (no "(2)", no empty folder)
  type Item = { id: string; name: string; folder: boolean; parents: string[]; appProperties: Record<string, string>; trashed?: boolean; content?: string };
  const drive: Item[] = [{ id: 'root1', name: 'AIDraft', folder: true, parents: ['root'], appProperties: {} }];
  let n = 0;
  let uploadHangs = true;
  let answerLost = 0; // the next N creations are made, but their answer never comes
  const sessions = new Map<string, { id?: string; name: string; parents: string[]; appProperties: Record<string, string> }>();
  // Drive with generated IDs: a creation with an ID that exists answers 409 (no duplicate)
  const conflict = () => json({ error: { message: 'A file already exists with the provided ID.' } }, 409);
  handler = async (url, init) => {
    const u = new URL(url);
    const q = u.searchParams.get('q') ?? '';
    if (u.pathname === '/drive/v3/files/generateIds') return json({ ids: [`g${++n}`, `g${++n}`], space: 'drive', kind: 'drive#generatedIds' });
    if (init.method === 'POST' && u.pathname === '/drive/v3/files') {
      const meta = JSON.parse(init.body as string) as { id?: string; name: string; parents: string[]; appProperties: Record<string, string> };
      if (meta.id && drive.some((i) => i.id === meta.id)) return conflict();
      const it = { id: meta.id ?? `f${++n}`, name: meta.name, folder: true, parents: meta.parents, appProperties: meta.appProperties };
      drive.push(it);
      if (answerLost > 0 && answerLost--) return hangs(url, init);
      return json({ id: it.id });
    }
    if (init.method === 'POST' && u.searchParams.get('uploadType') === 'multipart') {
      if (uploadHangs) return hangs(url, init);
      const body = init.body as string;
      const meta = JSON.parse(body.split('\r\n\r\n')[1].split('\r\n--')[0]) as { id?: string; name: string; parents: string[]; appProperties: Record<string, string> };
      if (meta.id && drive.some((i) => i.id === meta.id)) return conflict();
      const it = { id: meta.id ?? `p${++n}`, name: meta.name, folder: false, parents: meta.parents, appProperties: meta.appProperties, content: body.split('\r\n\r\n')[2]?.split('\r\n--')[0] };
      drive.push(it);
      if (answerLost > 0 && answerLost--) return hangs(url, init);
      return json({ ...it, modifiedTime: '', version: '1' });
    }
    const media = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname)?.[1];
    if (init.method === 'PATCH' && media && u.searchParams.get('uploadType') === 'media') {
      const it = drive.find((i) => i.id === media);
      if (!it) return json({ error: { message: 'not found' } }, 404);
      it.content = init.body as string;
      return json({ ...it, modifiedTime: '', version: '2' });
    }
    // Resumable creation: the metadata (with the ID) starts a session, the PUT makes the file
    if (init.method === 'POST' && u.searchParams.get('uploadType') === 'resumable') {
      const meta = JSON.parse(init.body as string) as { id?: string; name: string; parents: string[]; appProperties: Record<string, string> };
      if (meta.id && drive.some((i) => i.id === meta.id)) return conflict();
      sessions.set(`s${++n}`, meta);
      return new Response(null, { status: 200, headers: { Location: `https://www.googleapis.com/upload/drive/v3/files?upload_id=s${n}` } });
    }
    const sid = u.searchParams.get('upload_id');
    if (init.method === 'PUT' && sid && sessions.has(sid)) {
      const meta = sessions.get(sid)!;
      if (meta.id && drive.some((i) => i.id === meta.id)) return conflict();
      const it = { id: meta.id ?? `p${++n}`, name: meta.name, folder: false, parents: meta.parents, appProperties: meta.appProperties };
      drive.push(it);
      if (answerLost > 0 && answerLost--) return hangs(url, init);
      return json({ ...it, modifiedTime: '', version: '1' });
    }
    const byId = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname)?.[1];
    if (init.method === undefined && byId) {
      const it = drive.find((i) => i.id === byId);
      if (!it) return json({ error: { message: 'not found' } }, 404);
      const sum = it.content === undefined ? undefined : Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(it.content))).toString('hex');
      return json({ ...it, modifiedTime: '', version: '1', ...(sum ? { sha256Checksum: sum } : {}) });
    }
    if (q.includes("name='AIDraft'")) return json({ files: [{ id: 'root1' }] });
    const tag = /key='aidraftTag' and value='([^']*)'/.exec(q)?.[1];
    if (tag) {
      // Only the user's own files: a file shared by someone else with the same tag is never taken
      if (!q.includes("'me' in owners")) return json({ files: [{ id: 'foreign', name: 'cizí', parents: ['x'], appProperties: { aidraftTag: tag } }] });
      const folder = q.includes('mimeType = ');
      return json({ files: drive.filter((i) => i.folder === folder && i.appProperties.aidraftTag === tag) });
    }
    if (q.includes("'root1' in parents")) return json({ files: drive.filter((i) => i.folder && i.parents[0] === 'root1' && !(q.includes('trashed=false') && i.trashed)) });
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

  // One creation (a new project, no tag): the attempt that timed out is tried again in the same call
  const before = drive.length;
  let hangsOnce = true;
  const h0 = handler;
  handler = async (url, init) => {
    if (init.method === 'POST' && new URL(url).searchParams.get('uploadType') === 'multipart' && hangsOnce) {
      hangsOnce = false;
      return hangs(url, init);
    }
    return h0(url, init);
  };
  uploadHangs = false;
  const once = await createDriveProject('Nový', '{"c":1}');
  eq('create: timed out once – tried again in the same call, one folder and one file', [once.name, drive.length - before], ['Nový', 2]);
  handler = h0;

  // Drive made the folder (or the file), but the answer never came: the retry takes it by its ID (409) –
  // no "(2)" folder, nothing twice
  for (const lost of ['folder', 'file'] as const) {
    const b0 = drive.length;
    let fileLost = lost === 'file';
    answerLost = lost === 'folder' ? 1 : 0;
    handler = async (url, init) => {
      if (fileLost && init.method === 'POST' && new URL(url).searchParams.get('uploadType') === 'multipart') {
        fileLost = false;
        answerLost = 1;
      }
      return h0(url, init);
    };
    const name = `Ztracená ${lost}`;
    const made = await createDriveProject(name, '{"e":1}');
    const mine = drive.slice(b0);
    eq(`create: the ${lost} was made but its answer lost – taken by ID, nothing twice`, [
      mine.map((i) => `${i.folder ? 'folder' : 'file'} ${i.name}`),
      made.file.id === mine.find((i) => !i.folder)?.id,
      made.name,
    ], [[`folder ${name}`, `file ${name}.aidraft.json`], true, name]);
  }
  handler = h0;
  answerLost = 0;

  // The account changes while an attempt hangs: nothing more is written (no project of account A on B's Drive)
  const writes = () => drive.length;
  const w0 = writes();
  let posts = 0;
  handler = async (url, init) => {
    if (init.method === 'POST') posts++;
    if (init.method === 'POST' && new URL(url).searchParams.get('uploadType') === 'multipart') {
      setCurrentAccount('uOther');
      return hangs(url, init);
    }
    return h0(url, init);
  };
  const switched = await outcome(createDriveProject('Účet', '{"d":1}', 'new:acc'));
  setCurrentAccount('uT');
  eq('create: account changed during an attempt – stopped, no further write', [switched.kind, (switched.err as Error)?.constructor?.name, drive.length - w0, posts], ['error', 'DriveAccountChanged', 1, 2]);
  // … or while the folder name is checked (no folder), or while the folder is created (no upload)
  for (const [at, tag, expect] of [['list', 'new:acc2', 0], ['folder', 'new:acc3', 1]] as const) {
    const d0 = drive.length;
    let uploads = 0;
    handler = async (url, init) => {
      const u = new URL(url);
      if (u.searchParams.get('uploadType')) uploads++;
      const res = await h0(url, init);
      if ((at === 'list' && (u.searchParams.get('q') ?? '').includes("'root1' in parents")) || (at === 'folder' && init.method === 'POST' && u.pathname === '/drive/v3/files')) setCurrentAccount('uOther');
      return res;
    };
    const o = await outcome(createDriveProject('Účet', '{"d":1}', tag));
    setCurrentAccount('uT');
    eq(`create: account changed during ${at} – stopped before the next write`, [(o.err as Error)?.constructor?.name, drive.length - d0, uploads], ['DriveAccountChanged', expect, 0]);
  }

  // Only a timeout is tried again: a refusal (403) ends at once, with its status
  {
    let folderPosts = 0;
    handler = async (url, init) => {
      if (init.method === 'POST' && new URL(url).pathname === '/drive/v3/files') {
        folderPosts++;
        return json({ error: { message: 'forbidden' } }, 403);
      }
      return h0(url, init);
    };
    const o = await outcome(createDriveProject('Zakázaný', '{"f":1}'));
    eq('create: a refusal is not tried again', [o.status, folderPosts], [403, 1]);
  }

  // Up to three attempts in one call, then the timeout
  {
    let uploads = 0;
    handler = async (url, init) => {
      if (init.method === 'POST' && new URL(url).searchParams.get('uploadType') === 'multipart') {
        uploads++;
        return hangs(url, init);
      }
      return h0(url, init);
    };
    const o = await outcome(createDriveProject('Visí', '{"g":1}'));
    eq('create: at most 3 attempts, then the timeout', [o.kind, uploads], ['timeout', 3]);
  }

  // IDs: an answer without two IDs is an error (nothing created); a timed-out request is asked again
  {
    const d0 = drive.length;
    handler = async (url, init) => (new URL(url).pathname.endsWith('/generateIds') ? json({ ids: ['only-one'] }) : h0(url, init));
    const o = await outcome(createDriveProject('Bez ID', '{"h":1}'));
    let asked = 0;
    handler = async (url, init) => (new URL(url).pathname.endsWith('/generateIds') && ++asked === 1 ? hangs(url, init) : h0(url, init));
    const ok = await outcome(createDriveProject('ID znovu', '{"h":2}'));
    eq('create: no IDs -> error and nothing made; a timed-out ID request asked again', [o.kind, drive.length - d0, ok.kind, asked], ['error', 2, 'ok', 2]);
  }

  // A large project (resumable): its answer lost after Drive made it – the retry's session gets 409 and takes it
  {
    const b0 = drive.length;
    let lose = true;
    handler = async (url, init) => {
      if (lose && init.method === 'PUT' && new URL(url).searchParams.get('upload_id')) {
        lose = false;
        answerLost = 1;
      }
      return h0(url, init);
    };
    const big = JSON.stringify({ text: 'r'.repeat(RESUMABLE_FROM + 10) });
    const made = await createDriveProject('Velký', big);
    const mine = drive.slice(b0);
    eq('create: large project made but its answer lost – taken by ID (409 at the session)', [
      mine.map((i) => `${i.folder ? 'folder' : 'file'} ${i.name}`),
      made.file.id === mine.find((i) => !i.folder)?.id,
    ], [['folder Velký', 'file Velký.aidraft.json'], true]);
    answerLost = 0;
  }

  // What an earlier attempt made was trashed meanwhile: not taken over (409 -> error, nothing more made)
  {
    const b0 = drive.length;
    answerLost = 1; // the folder is made, its answer lost
    handler = async (url, init) => {
      const res = await h0(url, init);
      if (init.method === 'POST' && new URL(url).pathname === '/drive/v3/files') drive[drive.length - 1].trashed = true;
      return res;
    };
    const o = await outcome(createDriveProject('V koši', '{"i":1}'));
    eq('create: the earlier folder was trashed – not taken over, no file made', [o.status, drive.slice(b0).filter((i) => !i.folder).length], [409, 0]);
    answerLost = 0;
  }

  // A new project (no tag) while the account changes: stopped too
  {
    const d0 = drive.length;
    handler = async (url, init) => {
      const res = await h0(url, init);
      if ((new URL(url).searchParams.get('q') ?? '').includes("'root1' in parents")) setCurrentAccount('uOther');
      return res;
    };
    const o = await outcome(createDriveProject('Bez značky', '{"j":1}'));
    setCurrentAccount('uT');
    eq('create: a new project stops when the account changes', [(o.err as Error)?.constructor?.name, drive.length - d0], ['DriveAccountChanged', 0]);
  }

  // Tried again by hand with the IDs of an unfinished call: its folder and file are taken over (no
  // "(2)") and the file gets this call's content – only while it holds what that call sent
  const handHang = (on: () => boolean): Handler => async (url, init) => {
    const u = new URL(url);
    if (on() && init.method === 'POST' && u.searchParams.get('uploadType') === 'multipart') {
      const res = await h0(url, init);
      if (res.status === 200) return hangs(url, init); // made, the answer lost
      return res;
    }
    if (on() && init.method === undefined && /^\/drive\/v3\/files\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith('generateIds')) return hangs(url, init);
    return h0(url, init);
  };
  for (const edited of [false, true]) {
    const b0 = drive.length;
    let hang = true;
    let given: { folder: string; file: string } | undefined;
    const sums: string[] = [];
    handler = handHang(() => hang);
    const name = edited ? 'Upravená' : 'Ruční';
    const first = await outcome(
      createDriveProject(name, '{"v":1}', undefined, {
        onPending: (ids, sum) => {
          given = ids;
          sums.push(sum);
        },
      }),
    );
    hang = false;
    // Opened and edited elsewhere meanwhile: no longer what the attempt sent
    const made = drive.find((i) => i.id === given?.file);
    if (edited && made) made.content = '{"v":"elsewhere"}';
    const again = await createDriveProject(name, '{"v":2}', undefined, { ids: given, known: sums });
    const mine = drive.slice(b0);
    eq(
      edited ? 'create by hand: the earlier file changed meanwhile – untouched, a new "(2)" instead' : 'create by hand: the earlier folder and file taken over, with this content',
      [first.kind, mine.map((i) => `${i.folder ? 'folder' : 'file'} ${i.name} ${i.content ?? ''}`.trim()), again.name, again.file.id === given?.file],
      edited
        ? ['timeout', [`folder ${name}`, `file ${name}.aidraft.json {"v":"elsewhere"}`, `folder ${name} (2)`, `file ${name} (2).aidraft.json {"v":2}`], `${name} (2)`, false]
        : ['timeout', [`folder ${name}`, `file ${name}.aidraft.json {"v":2}`], name, true],
    );
  }

  // An unfinished call's leftovers, then a retry by hand with its IDs
  const leftover = async (name: string) => {
    let hang = true;
    let given: { folder: string; file: string } | undefined;
    const sums: string[] = [];
    handler = handHang(() => hang);
    await outcome(createDriveProject(name, '{"v":1}', undefined, { onPending: (ids, sum) => ((given = ids), sums.push(sum)) }));
    hang = false;
    handler = h0;
    return { given: given!, sums };
  };
  const shape = (b0: number) => drive.slice(b0).map((i) => `${i.folder ? 'folder' : 'file'} ${i.name}${i.trashed ? ' (trashed)' : ''} ${i.content ?? ''}`.trim());

  // The takeover's overwrite times out but Drive carried it out: the retry in the same call recognises
  // this call's own content – one file, no "(2)"
  {
    const b0 = drive.length;
    const { given, sums } = await leftover('Přepis');
    let lost = true;
    handler = async (url, init) => {
      const res = await h0(url, init);
      if (lost && init.method === 'PATCH') {
        lost = false;
        return hangs(url, init);
      }
      return res;
    };
    const r = await createDriveProject('Přepis', '{"v":2}', undefined, { ids: given, known: sums });
    handler = h0;
    eq('create by hand: overwrite timed out but done – recognised, one file', [shape(b0), r.name], [['folder Přepis', 'file Přepis.aidraft.json {"v":2}'], 'Přepis']);
  }

  // The earlier folder was trashed meanwhile: left alone, a new project "(2)" (no error to click again)
  {
    const b0 = drive.length;
    const { given, sums } = await leftover('Koš');
    drive.find((i) => i.id === given.folder)!.trashed = true;
    const r = await createDriveProject('Koš', '{"v":2}', undefined, { ids: given, known: sums });
    eq('create by hand: earlier folder trashed – untouched, a new project (the name is free again)', [shape(b0), r.name], [['folder Koš (trashed)', 'file Koš.aidraft.json {"v":1}', 'folder Koš', 'file Koš.aidraft.json {"v":2}'], 'Koš']);
  }

  // Drive gives no checksum for the earlier file: not taken over (it can't be shown to be untouched)
  {
    const b0 = drive.length;
    const { given, sums } = await leftover('Bez součtu');
    const f = drive.find((i) => i.id === given.file)!;
    f.content = undefined;
    const r = await createDriveProject('Bez součtu', '{"v":2}', undefined, { ids: given, known: sums });
    eq('create by hand: no checksum – earlier file untouched, "(2)" made', [shape(b0).length, r.name, r.file.id === given.file], [4, 'Bez součtu (2)', false]);
  }

  // The earlier file was deleted for good (Drive still refuses its ID with 409, reading it gives 404):
  // a new project, no error to click again
  {
    const b0 = drive.length;
    const { given, sums } = await leftover('Smazaný');
    drive.splice(drive.findIndex((i) => i.id === given.file), 1);
    handler = async (url, init) => {
      if (init.method === 'POST' && new URL(url).searchParams.get('uploadType') === 'multipart' && String(init.body).includes(`"id":"${given.file}"`)) return conflict();
      return h0(url, init);
    };
    const r = await outcome(createDriveProject('Smazaný', '{"v":2}', undefined, { ids: given, known: sums }));
    handler = h0;
    eq('create by hand: earlier file deleted for good – a new project, no error', [r.kind, shape(b0)], ['ok', ['folder Smazaný', 'folder Smazaný (2)', 'file Smazaný (2).aidraft.json {"v":2}']]);
  }
  handler = h0;
}

{
  // #192 (D-131): a project is never downloaded or uploaded past 200 MB – checked from the size first,
  // and while the body arrives; refused for good ('large'), never tried in a loop; nothing written.
  const MB = 1024 * 1024;
  const meta = (size?: number) => ({ id: 'x', name: 'P.aidraft.json', modifiedTime: '', version: '4', parents: ['f'], ...(size === undefined ? {} : { size: String(size) }) });
  const media = (u: string) => new URL(u).searchParams.get('alt') === 'media';
  // Metadata says above the cap: the content is never requested.
  calls.length = 0;
  handler = async (u) => (media(u) ? new Response('{"never":1}') : json(meta(DRIVE_READ_MAX + 1)));
  const big = await outcome(readDriveProject('x'));
  eq('#192 open: size above 200 MB in metadata -> DriveTooLarge, lasting "large", content never requested', [
    big.err instanceof DriveTooLarge, driveLasting(big.err), calls.filter((c) => media(c.url)).length, calls.length, (big.err as DriveError).message.includes('drive.google.com'),
  ], [true, 'large', 0, 1, true]);
  // Exactly the cap is read.
  handler = async (u) => (media(u) ? new Response('{"ok":1}') : json(meta(DRIVE_READ_MAX)));
  const at = await readDriveProject('x');
  eq('#192 open: exactly 200 MB is read', at.content, '{"ok":1}');
  // Metadata with no size (or one that lies): a body said larger is refused before it is read.
  let cancelled = false;
  const endless = () =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(64 * 1024).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
  let pulls = 0;
  const counted = () =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        pulls++;
        c.enqueue(new Uint8Array(64 * 1024).fill(0x20));
      },
      cancel() {
        cancelled = true;
      },
    });
  calls.length = 0;
  handler = async (u) => (media(u) ? new Response(counted(), { headers: { 'content-length': String(DRIVE_READ_MAX + 1) } }) : json(meta()));
  const said = await outcome(readDriveProject('x'));
  eq('#192 open: no size in metadata, content-length above 200 MB -> refused before reading (at most the first piece buffered), body cancelled', [said.err instanceof DriveTooLarge, cancelled, pulls <= 1], [true, true, true]);
  eq('#192 open: the metadata asks for the size', (new URL(calls[0].url).searchParams.get('fields') ?? '').split(',').includes('size'), true);
  // content-length exactly the cap: read
  handler = async () => new Response('{"a":1}', { headers: { 'content-length': '7' } });
  eq('#192 read: content-length exactly the cap -> read', await readDriveContent('x', 7), '{"a":1}');
  // A body that keeps growing past the cap (no content-length): cancelled as soon as it passes it.
  cancelled = false;
  handler = async () => new Response(endless());
  const grew = await outcome(readDriveContent('x', MB));
  eq('#192 read: a body growing past the cap -> DriveTooLarge, cancelled, lasting "large"', [grew.err instanceof DriveTooLarge, cancelled, driveLasting(grew.err)], [true, true, 'large']);
  // The version is read with the size (one request): above the cap -> refused before any download
  calls.length = 0;
  handler = async () => json({ version: '5', size: String(DRIVE_READ_MAX + 1) });
  const vb = await outcome(driveFileVersion('x'));
  handler = async () => json({ version: '6', size: String(DRIVE_READ_MAX) });
  const vk = await driveFileVersion('x');
  handler = async () => json({ version: '7' });
  eq('#192 version: asked with the size; above 200 MB -> DriveTooLarge; at the cap or no size -> the version', [
    new URL(calls[0].url).searchParams.get('fields'), vb.err instanceof DriveTooLarge, vk, await driveFileVersion('x'),
  ], ['version,size', true, '6', '7']);
  // A content-length that is no number: the bytes are counted anyway.
  for (const bad of ['abc', '1, 2', '']) {
    cancelled = false;
    handler = async () => new Response(endless(), { headers: { 'content-length': bad } });
    const r = await outcome(readDriveContent('x', MB));
    eq(`#192 read: content-length "${bad}" -> still cut at the cap`, [r.err instanceof DriveTooLarge, cancelled], [true, true]);
  }
  // An answer with no body (never for content): not read unchecked – a passing error, tried again.
  handler = async () => {
    const r = new Response(null, { status: 200 });
    Object.defineProperty(r, 'text', { value: async () => 'x'.repeat(2 * MB) });
    return r;
  };
  const nb = await outcome(readDriveContent('x', MB));
  eq('#192 read: no body -> a passing DriveError, nothing read', [nb.kind, nb.err instanceof DriveTooLarge, driveLasting(nb.err)], ['error', false, null]);
  // Under the cap, in pieces: whole, Czech text split inside a character still decoded right.
  const txt = JSON.stringify({ t: 'žluťoučký kůň' });
  const bytes = new TextEncoder().encode(txt);
  handler = async () => new Response(new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3)); c.close(); } }));
  eq('#192 read: under the cap in pieces -> the whole text, characters split across pieces intact', await readDriveContent('x', bytes.length), txt);
  handler = async () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } }));
  eq('#192 read: one byte over a small cap -> refused', (await outcome(readDriveContent('x', bytes.length - 1))).err instanceof DriveTooLarge, true);
  eq('#192 read: the default cap is 200 MB', DRIVE_READ_MAX, 200 * MB);
  // Trashed is still "gone", before the size is looked at.
  handler = async (u) => (media(u) ? new Response('{}') : json({ ...meta(DRIVE_READ_MAX + 1), trashed: true }));
  eq('#192 open: trashed and too large -> gone (as before)', (await outcome(readDriveProject('x'))).kind, 'gone');

  // Upload above the cap: nothing is sent at all (update and create), refused for good.
  const over = 'x'.repeat(DRIVE_READ_MAX + 1);
  calls.length = 0;
  handler = async () => json({ id: 'x', name: 'x', modifiedTime: '', version: '1' });
  const up = await outcome(updateDriveProject('x', over));
  const made = await outcome(createDriveProject('Velký', over));
  eq('#192 upload: above 200 MB -> DriveTooLarge (update and create), lasting "large", no request made', [
    up.err instanceof DriveTooLarge, made.err instanceof DriveTooLarge, driveLasting(up.err), calls.length, (up.err as DriveError).message.includes('Uložit jako'),
  ], [true, true, 'large', 0, true]);
  // Measured in bytes: fewer characters than the cap but more bytes -> refused.
  const czech = 'ž'.repeat(DRIVE_READ_MAX / 2 + 1);
  eq('#192 upload: measured in UTF-8 bytes (update and create)', [
    czech.length < DRIVE_READ_MAX, (await outcome(updateDriveProject('x', czech))).err instanceof DriveTooLarge, (await outcome(createDriveProject('Český', czech))).err instanceof DriveTooLarge, calls.length,
  ], [true, true, true, 0]);
  handler = async (u, init) => (init.method === 'PATCH' ? json({ id: 'x', name: 'x', modifiedTime: '', version: '2' }) : json({}, 400));
}

localStorage.removeItem('aidraft.google.tokens');
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
