// Content-Security-Policy and file access of the app (#115): the Tauri header CSP, the web build's meta
// CSP and the fs scope, read from the real configuration files – a widened rule fails here.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { webCsp } from '../webcsp';
import { OUTSIDE_SCOPE } from '../src/local/access';
import { UPDATE_URL } from '../src/notices';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8');
const words = (s: string | undefined) => (s ?? '').split(/\s+/).filter(Boolean).sort();
const parse = (csp: string) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([k, ...v]) => [k, v.sort()]));

const conf = JSON.parse(read('src-tauri', 'tauri.conf.json'));
const sec = conf.app.security as { csp: Record<string, string>; devCsp: Record<string, string>; dangerousDisableAssetCspModification: string[] };
const FIREBASE = ['https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'];
const PHOTOS = [3, 4, 5, 6].map((n) => `https://lh${n}.googleusercontent.com`);

eq('Tauri: scripts only from the app (its hashes added by Tauri)', words(sec.csp['script-src']), ["'self'"]);
eq('Tauri: connections only to IPC and Firebase (Drive goes through the http plugin)', words(sec.csp['connect-src']), ["'self'", 'http://ipc.localhost', 'ipc:', ...FIREBASE].sort());
eq('Tauri: images – the app, inserted (data:), resized (blob:), account photos', words(sec.csp['img-src']), ["'self'", 'blob:', 'data:', ...PHOTOS].sort());
eq('Tauri: no frames, plugins, forms; default only the app', [sec.csp['frame-src'], sec.csp['object-src'], sec.csp['form-action'], sec.csp['default-src']], ["'none'", "'none'", "'none'", "'self'"]);
eq('Tauri: inline styles allowed and kept so (print, drag) – only style-src left unmodified', [words(sec.csp['style-src']), sec.dangerousDisableAssetCspModification], [["'self'", "'unsafe-inline'"], ['style-src']]);
const devDiff = Object.keys({ ...sec.csp, ...sec.devCsp }).filter((k) => sec.csp[k] !== sec.devCsp[k]);
eq('Tauri dev (mobile): the same, plus the dev server socket', [devDiff, words(sec.devCsp['connect-src'])], [['connect-src'], [...words(sec.csp['connect-src']), 'ws:', 'wss:'].sort()]);
eq('Tauri: hidden folders never matched by **, dropped files never added to the scope', conf.plugins.fs, { requireLiteralLeadingDot: true, scopeDroppedPaths: false });

const cap = JSON.parse(read('src-tauri', 'capabilities', 'default.json')) as { permissions: (string | { identifier: string; allow?: { path?: string }[] })[] };
const scope = cap.permissions.find((p) => typeof p === 'object' && p.identifier === 'fs:scope') as { allow: { path: string }[] };
eq('fs scope: only Documents, Desktop and Downloads (elsewhere confirmed in a dialog)', scope.allow.map((a) => a.path).sort(), ['$DESKTOP/**', '$DOCUMENT/**', '$DOWNLOAD/**']);
const perms = cap.permissions.map((p) => (typeof p === 'string' ? p : p.identifier));
// fs:default would add the app's own data folders (and the lock files) to the scope (G4 security C1).
eq('no fs:default, no scope from another permission', [perms.includes('fs:default'), perms.filter((p) => /^fs:(scope-|allow-app|allow-.*-recursive)/.test(p))], [false, []]);
// The opener (#127 G4 security): the Google sign-in and exactly the page of the versions – a glob there
// would match any github.com page ("*" crosses "/", and "../" is resolved by the browser).
const opener = cap.permissions.find((p) => typeof p === 'object' && p.identifier === 'opener:allow-open-url') as unknown as { allow: { url: string }[] };
eq('opener: only the Google sign-in and the exact page of the versions (UPDATE_URL)', opener.allow.map((a) => a.url), ['https://accounts.google.com/*', UPDATE_URL]);
eq('opener: no default URLs (any http/https) granted', perms.filter((p) => /^opener:(default|allow-default-urls)$/.test(p)), []);
eq('web: the CSP anchor is in index.html (the build fails without it)', [read('index.html').includes('<meta charset="UTF-8" />'), /throw new Error\('index\.html/.test(read('vite.config.ts'))], [true, true]);
const rust = read('src-tauri', 'src', 'lib.rs');
eq('the app\'s command uses the same folders', /const PROJECT_SCOPE: &\[&str\] = &\["\$DOCUMENT\/\*\*", "\$DESKTOP\/\*\*", "\$DOWNLOAD\/\*\*"\];/.test(rust), true);
eq('the refusal text is the command\'s', read('src-tauri', 'src', 'localfile.rs').includes(`pub const OUTSIDE_SCOPE: &str = "${OUTSIDE_SCOPE}";`), true);

// The web build
const html = read('index.html');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const hash = `'sha256-${createHash('sha256').update(inline[0] ?? '').digest('base64')}'`;
const web = parse(webCsp(html, null));
eq('web: one inline script (the theme) – allowed by its hash only', [inline.length, web['script-src']], [1, ["'self'", hash, 'https://apis.google.com'].sort()]);
eq('web: never unsafe-inline / unsafe-eval in scripts', Object.values(web['script-src']).some((v) => /unsafe/.test(v)), false);
eq('web: connections – Firebase and Drive only', web['connect-src'], ["'self'", ...FIREBASE, 'https://www.googleapis.com'].sort());
eq('web: the sign-in frame only from the configured domain; none without', [web['frame-src'], parse(webCsp(html, 'x.firebaseapp.com'))['frame-src']], [["'none'"], ['https://x.firebaseapp.com']]);
eq('web: no other hosts for images, fonts, objects', [web['img-src'], web['font-src'], web['object-src']], [["'self'", 'blob:', 'data:', ...PHOTOS].sort(), ["'self'"], ["'none'"]]);
const vite = read('vite.config.ts');
eq('web: only in the web build (not Tauri\'s, not vite dev)', /env\.command === 'build' && !process\.env\.TAURI_ENV_PLATFORM/.test(vite), true);

// isForbidden recognises the fs plugin's refusal by its text ("forbidden path: …", src/local/access.ts).
// Checked in tauri-plugin-fs 2.7.1 (error.rs, commands.rs): another version -> check the text again, then update here.
const fsPlugin = /name = "tauri-plugin-fs"\r?\nversion = "([^"]+)"/.exec(read('src-tauri', 'Cargo.lock'))?.[1];
eq('fs plugin: the version whose refusal text isForbidden was checked against', fsPlugin, '2.7.1');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
