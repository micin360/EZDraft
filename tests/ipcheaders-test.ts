// Headers of the app's own IPC commands (#295, D-158): the web view sends them with fetch, which silently
// drops the Fetch standard's forbidden header names (`Expect`, `Host`, `Proxy-…`, `Sec-…` …) – a command
// then never gets its parameter. Every header the web part sends to a command is checked here.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

/** https://fetch.spec.whatwg.org/#forbidden-request-header (names, plus the `proxy-` / `sec-` prefixes). */
const FORBIDDEN = new Set([
  'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
  'access-control-request-private-network', 'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt',
  'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding',
  'upgrade', 'via',
]);
const forbidden = (name: string) => FORBIDDEN.has(name.toLowerCase()) || /^(proxy|sec)-/i.test(name);
eq('the list: Expect, Host, Proxy-…, Sec-… are forbidden; ezd-expect is not', ['Expect', 'host', 'Proxy-X', 'sec-x', 'ezd-expect', 'path'].map(forbidden), [true, true, true, true, false, false]);

// Every invoke the web part makes, with what it sends (as the IPC script gets it).
const calls: { cmd: string; headers: Record<string, string> }[] = [];
(globalThis as unknown as { window: unknown }).window = globalThis;
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (cmd: string, _args: unknown, options?: { headers?: Record<string, string> }) => {
    calls.push({ cmd, headers: { ...(options?.headers ?? {}) } });
    return { kind: 'written', mtime: '1', atomic: true, copy: null };
  },
  transformCallback: () => 0,
};
const { localWrite } = await import('../src/local/localfile');
// A path with diacritics and spaces, every kind of expected state.
const dir = 'C:\\Users\\Jana\\Dokumenty\\Scénáře 2026';
for (const expect of [
  { kind: 'absent' },
  { kind: 'exists' },
  { kind: 'mtime', mtime: '1797894668925' },
  { kind: 'damaged', mtime: '1797894668925', len: 12, hash: '00ff00ff00ff00ff', label: '2026-12-01 14-03-22' },
] as const) {
  await localWrite(dir, 'Film – verze 2.json', '{"blocks":[]}', expect);
}
const sent = calls.filter((c) => c.cmd === 'local_write');
eq('local_write: every call made', sent.length > 0 && sent.length === calls.length, true);
eq('local_write: no header name the browser drops', sent.flatMap((c) => Object.keys(c.headers).filter(forbidden)), []);
eq('local_write: every value visible ASCII (else the header is invalid)', sent.flatMap((c) => Object.values(c.headers).filter((v) => !/^[\x20-\x7e]+$/.test(v))), []);
eq('local_write: folder, file and expected state sent', sent.every((c) => ['ezd-dir', 'ezd-file', 'ezd-expect'].every((k) => k in c.headers)), true);

// The source: a new invoke with headers elsewhere must be checked here too (call it above).
const root = process.cwd();
const files: string[] = [];
const walk = (d: string) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.ts$/.test(f)) files.push(p);
  }
};
walk(join(root, 'src'));
const CHECKED = ['src/local/localfile.ts'];
const withHeaders = files
  .filter((p) => {
    const s = readFileSync(p, 'utf8');
    return /\binvoke\s*(<[^>]*>)?\s*\(/.test(s) && /\bheaders\s*:/.test(s) && /@tauri-apps\/api\/core/.test(s);
  })
  .map((p) => relative(root, p).replace(/\\/g, '/'));
eq('every web-part file sending headers to a command is checked here', withHeaders.filter((p) => !CHECKED.includes(p)), []);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
