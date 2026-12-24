// Updates of the desktop app – the page's logic (D-184, issue #362): the app's answer read defensively, a
// check by itself at most once a day, the progress, what the bar says (a check by itself is quiet unless
// there is something new) and the updater's settings shipped off (no key in the repository).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECK_EVERY, checkDone, dueForCheck, megabytes, parseStatus, percent, statusText, type UpdateStatus } from '../src/updater';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');

// ---- the app's answer
eq('anything unknown: off and idle', [parseStatus(null), parseStatus('x'), parseStatus({ enabled: 'yes', phase: 'boom' })], [
  { enabled: false, phase: 'idle' },
  { enabled: false, phase: 'idle' },
  { enabled: false, phase: 'idle' },
]);
eq('a download', parseStatus({ enabled: true, phase: 'downloading', version: '1.2.0', got: 512, total: 1024 }), { enabled: true, phase: 'downloading', version: '1.2.0', got: 512, total: 1024 });
eq('no size (null), odd numbers left out', parseStatus({ enabled: true, phase: 'downloading', got: -1, total: null }), { enabled: true, phase: 'downloading' });
eq('a failure keeps its message', parseStatus({ enabled: true, phase: 'failed', message: 'offline' }).message, 'offline');

// ---- when a check runs by itself
const now = 1_800_000_000_000;
eq('never checked: due', dueForCheck(now, 0, 'on'), true);
eq('within a day: not due; after a day: due', [dueForCheck(now, now - CHECK_EVERY + 1, 'on'), dueForCheck(now, now - CHECK_EVERY, 'on')], [false, true]);
eq('the clock went back: due', dueForCheck(now, now + 60_000, 'on'), true);
eq('turned off: never', dueForCheck(now, 0, 'off'), false);
eq('a result counts, a failure is tried again', (['uptodate', 'ready', 'failed', 'checking', 'downloading', 'idle'] as const).map((phase) => checkDone({ enabled: true, phase })), [true, true, false, false, false, false]);

// ---- progress
const dl = (got: number, total?: number): UpdateStatus => ({ enabled: true, phase: 'downloading', version: '1.2.0', got, ...(total ? { total } : {}) });
eq('whole percent, within 0–100', [percent(dl(0, 1000)), percent(dl(456, 1000)), percent(dl(1500, 1000)), percent(dl(10))], [0, 45, 100, null]);
eq('megabytes the Czech way', megabytes(12.34 * 1_048_576), '12,3 MB');

// ---- what the bar says
const v = '1.0.0';
const st = (phase: UpdateStatus['phase'], extra: Partial<UpdateStatus> = {}): UpdateStatus => ({ enabled: true, phase, ...extra });
eq('off in this build: said only when asked', [statusText({ enabled: false, phase: 'idle' }, false, v), statusText({ enabled: false, phase: 'idle' }, true, v)?.startsWith('Automatické aktualizace v této verzi')], [null, true]);
eq('a check by itself is quiet: checking, up to date, failed', [statusText(st('checking'), false, v), statusText(st('uptodate'), false, v), statusText(st('failed', { message: 'x' }), false, v)], [null, null, null]);
eq('asked: each result told', [statusText(st('checking'), true, v), statusText(st('uptodate'), true, v), statusText(st('failed', { message: 'offline' }), true, v)], [
  'Hledám novou verzi…',
  'Máte nejnovější verzi (1.0.0).',
  'Novou verzi se nepodařilo zjistit nebo stáhnout: offline',
]);
eq('#645 no connection: in Czech, no address', statusText(st('failed', { message: 'error sending request for url (https://example.com/latest.json)' }), true, v), 'Novou verzi se nepodařilo zjistit nebo stáhnout: Nepodařilo se spojit se serverem. Zkontrolujte připojení k internetu a zkuste to znovu.');
eq('a download and a ready update are always told', [statusText(dl(456, 1000), false, v), statusText(dl(3 * 1_048_576), false, v), statusText(st('ready', { version: '1.2.0' }), false, v)], [
  'Stahuje se nová verze 1.2.0… 45 %',
  'Stahuje se nová verze 1.2.0… 3,0 MB',
  'Nová verze 1.2.0 je připravená. Nainstaluje se při zavření aplikace, nebo hned po restartu.',
]);

// ---- the shipped settings: the plugin starts, updates stay off until the owner adds the key and address
const conf = JSON.parse(read('src-tauri', 'tauri.conf.json')) as { plugins: { updater?: { pubkey: string; endpoints: string[]; windows?: { installMode?: string } } }; bundle: Record<string, unknown> };
const upd = conf.plugins.updater;
eq('updater settings present, passive install on Windows', [typeof upd?.pubkey, Array.isArray(upd?.endpoints), upd?.windows?.installMode], ['string', true, 'passive']);
// An address the plugin can't read (not a URL, not https) would stop the app's start in a release build.
const urlOk = (u: string) => {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
};
eq('every address is a URL with https', (upd?.endpoints ?? []).every(urlOk), true);
// The public key, when there is one, is a minisign PUBLIC key – never the secret one pasted by mistake.
const key = (upd?.pubkey ?? '').trim();
const decoded = key ? Buffer.from(key, 'base64').toString('utf8') : '';
eq('the key is empty or a minisign public key', !key || (/minisign public key/.test(decoded) && !/secret key/i.test(decoded)), true);
eq('no private key anywhere in the settings', /PRIVATE|TAURI_SIGNING|secret key/i.test(read('src-tauri', 'tauri.conf.json')), false);
// Signed in a separate step (docs/releasing.md): no build makes signed files, so no build needs the key.
eq('no build needs the signing key', [conf.bundle.createUpdaterArtifacts, /TAURI_SIGNING_PRIVATE_KEY_PATH/.test(read('docs', 'releasing.md'))], [undefined, false]);
// The signing key's variables never reach the page (CVE-2023-46115): only VITE_ and TAURI_ENV_ are exposed.
const prefixes = /envPrefix:\s*\[([^\]]*)\]/.exec(read('vite.config.ts'))?.[1] ?? '';
eq('the web build exposes only VITE_ and TAURI_ENV_ variables', prefixes.replace(/\s/g, ''), "'VITE_','TAURI_ENV_*'");
eq('signing keys are ignored by git', /^\*\.key$/m.test(read('.gitignore')), true);
// The page never calls the updater plugin itself (its permissions not granted): only the app's own commands.
const caps = ['default.json', 'desktop.json'].map((f) => read('src-tauri', 'capabilities', f)).join('\n');
eq('no permission of the updater plugin for the page; the app commands granted', [/"updater:/.test(caps), ['allow-update-status', 'allow-update-check', 'allow-update-install'].every((p) => caps.includes(`"${p}"`))], [false, true]);
const build = read('src-tauri', 'build.rs');
eq('the commands are in the app manifest', ['update_status', 'update_check', 'update_install', 'update_restart_cancel', 'crash_take', 'crash_clear', 'open_mail'].every((c) => build.includes(`"${c}"`)), true);
eq('and granted to the windows', ['allow-update-restart-cancel', 'allow-crash-take', 'allow-crash-clear', 'allow-open-mail'].every((p) => caps.includes(`"${p}"`)), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
