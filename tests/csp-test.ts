// Content-Security-Policy and file access of the app (#115): the Tauri header CSP, the web build's meta
// CSP and the fs scope, read from the real configuration files – a widened rule fails here.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

eq('Tauri: scripts only from the app (its hashes added by Tauri) + compiling its own WebAssembly (#303)', words(sec.csp['script-src']), ["'self'", "'wasm-unsafe-eval'"]);
eq('Tauri: never unsafe-inline / unsafe-eval in scripts (wasm-unsafe-eval is WebAssembly only)', [sec.csp, sec.devCsp].some((c) => words(c['script-src']).some((v) => v === "'unsafe-eval'" || v === "'unsafe-inline'")), false);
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
// No mailto: either – the error log's e-mail is built and opened by the app's own command (D-184 G4).
eq('opener: only the Google sign-in and the exact page of the versions (UPDATE_URL)', opener.allow.map((a) => a.url), ['https://accounts.google.com/*', UPDATE_URL]);
eq('opener: no default URLs (any http/https) granted', perms.filter((p) => /^opener:(default|allow-default-urls)$/.test(p)), []);
eq('web: the CSP anchor is in index.html (the build fails without it)', [read('index.html').includes('<meta charset="UTF-8" />'), /throw new Error\('index\.html/.test(read('vite.config.ts'))], [true, true]);
const rust = read('src-tauri', 'src', 'lib.rs');
// Zotero (#285, D-193): the desktop page gets no new connection – the app's command reads Zotero; the http
// plugin's scope stays Google's; the keychain and Zotero's commands only in the desktop capability.
const http = cap.permissions.find((p) => typeof p === 'object' && p.identifier === 'http:default') as unknown as { allow: { url: string }[] };
eq('Zotero: no new address for the page nor the http plugin on the desktop', [words(sec.csp['connect-src']).some((v) => /zotero|23119|localhost:|127\.0\.0\.1/.test(v)), http.allow.map((a) => a.url)], [false, ['https://oauth2.googleapis.com/*', 'https://www.googleapis.com/*']]);
const desk = JSON.parse(read('src-tauri', 'capabilities', 'desktop.json')) as { permissions: string[]; platforms: string[] };
eq('Zotero: the keychain (no read command) and Zotero\'s command on the desktop only', [desk.permissions.filter((p) => /secret|zotero/.test(p)), perms.filter((p) => /secret|zotero/.test(p)), desk.platforms], [['allow-secret-set', 'allow-secret-delete', 'allow-secret-has', 'allow-zotero-get'], [], ['windows', 'macOS', 'linux']]);
const zrs = read('src-tauri', 'src', 'zotero.rs');
// Machine translation (#360, D-196): only the app's command reaches the services – no address for the page.
eq('MT: no service address for the page nor the http plugin', [words(sec.csp['connect-src']).some((v) => /deepl|translation\.googleapis/.test(v)), http.allow.some((a) => /deepl|translation/.test(a.url))], [false, false]);
eq('MT: its command on the desktop only', [desk.permissions.filter((p) => /mt-/.test(p)), perms.filter((p) => /mt-/.test(p))], [['allow-mt-translate'], []]);
const mrs = read('src-tauri', 'src', 'mt.rs');
eq('MT: the command\'s fixed HTTPS addresses, no redirects, the key from the keychain', [mrs.includes('pub const DEEPL_FREE: &str = "https://api-free.deepl.com/v2/translate";'), mrs.includes('pub const GOOGLE: &str = "https://translation.googleapis.com/language/translate/v2";'), mrs.includes('redirect::Policy::none()'), mrs.includes('SecretName::Translate')], [true, true, true, true]);
eq('Zotero: the command\'s two fixed addresses, no redirects', [zrs.includes('pub const WEB: &str = "https://api.zotero.org";'), zrs.includes('pub const LOCAL: &str = "http://127.0.0.1:23119/api";'), zrs.includes('redirect::Policy::none()')], [true, true, true]);
eq('the app\'s command uses the same folders', /const PROJECT_SCOPE: &\[&str\] = &\["\$DOCUMENT\/\*\*", "\$DESKTOP\/\*\*", "\$DOWNLOAD\/\*\*"\];/.test(rust), true);
eq('the refusal text is the command\'s', read('src-tauri', 'src', 'localfile.rs').includes(`pub const OUTSIDE_SCOPE: &str = "${OUTSIDE_SCOPE}";`), true);

// The web build
// As the browser reads it: every line end LF, whatever the checkout has.
const html = read('index.html').replace(/\r\n?/g, '\n');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const hash = `'sha256-${createHash('sha256').update(inline[0] ?? '').digest('base64')}'`;
const web = parse(webCsp(html, null));
eq('web: one inline script (the theme) – allowed by its hash only; WebAssembly of the app (#303)', [inline.length, web['script-src']], [1, ["'self'", "'wasm-unsafe-eval'", hash, 'https://apis.google.com'].sort()]);
// The hash of a script with LF, computed outside of webcsp.ts: a build on Windows (CRLF) must give the same (#657).
const small = '<script>\n  a();\n  b();\n</script>';
const LF_HASH = "'sha256-YNh7g92k9zwQBLcCu/TOcBf0GxhzmkGFZz7FrhSnIGg='";
eq('web: the hash of the inline script is the browser\'s with LF, CRLF and CR', ['\n', '\r\n', '\r'].map((eol) => parse(webCsp(small.replace(/\n/g, eol), null))['script-src'].filter((v) => v.startsWith("'sha256-"))), [[LF_HASH], [LF_HASH], [LF_HASH]]);
eq('web: index.html with CRLF gives the same CSP as with LF', webCsp(html.replace(/\n/g, '\r\n'), null), webCsp(html, null));
eq('web: never unsafe-inline / unsafe-eval in scripts', Object.values(web['script-src']).some((v) => v === "'unsafe-eval'" || v === "'unsafe-inline'"), false);
eq('web: connections – Firebase, Drive and Zotero\'s Web API only (#285)', web['connect-src'], ["'self'", ...FIREBASE, 'https://api.zotero.org', 'https://www.googleapis.com'].sort());
eq('web: the sign-in frame only from the configured domain; none without', [web['frame-src'], parse(webCsp(html, 'x.firebaseapp.com'))['frame-src']], [["'none'"], ['https://x.firebaseapp.com']]);
eq('web: no other hosts for images, fonts, objects', [web['img-src'], web['font-src'], web['object-src']], [["'self'", 'blob:', 'data:', ...PHOTOS].sort(), ["'self'"], ["'none'"]]);
const vite = read('vite.config.ts');
eq('web: only in the web build (not Tauri\'s, not vite dev)', /env\.command === 'build' && !process\.env\.TAURI_ENV_PLATFORM/.test(vite), true);

// Web hosting (#124): frame-ancestors (clickjacking) and the other security headers can't be in a meta CSP –
// only in the host's HTTP headers. The web is not deployed yet (no hosting configured); once a hosting is
// added, it must send them, or this fails. Another host's config file or a deploy workflow fails too (its
// headers then go here; GitHub Pages can't send headers at all).
type HostRule = { source?: string; regex?: string; headers?: { key?: string; value?: string }[] };
const SAFE_REFERRER = /^(no-referrer|same-origin|strict-origin|strict-origin-when-cross-origin)$/;
/** CSP: the FIRST frame-ancestors directive counts (CSP3) and must be exactly 'none' (any letter case). */
const cspDenies = (v: string) => {
  const fa = v.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0]?.toLowerCase() === 'frame-ancestors');
  return !!fa && fa.length === 2 && fa[1].toLowerCase() === "'none'";
};
const headerOk: Record<string, (v: string) => boolean> = {
  'content-security-policy': cspDenies,
  'x-content-type-options': (v) => v.trim().toLowerCase() === 'nosniff',
  'referrer-policy': (v) => { const t = v.split(',').map((x) => x.trim().toLowerCase()); return t.length > 0 && t.every((x) => SAFE_REFERRER.test(x)); },
};
const hostingProblems = (hosting: unknown): string[] => {
  const sites = (Array.isArray(hosting) ? hosting : [hosting]) as { headers?: HostRule[] }[];
  const out: string[] = [];
  sites.forEach((site, i) => {
    const rules = site?.headers ?? [];
    // The rule for every path must send all three …
    const all = rules.filter((r) => r?.source === '**' || r?.source === '/**').flatMap((r) => r.headers ?? []);
    for (const k of Object.keys(headerOk)) if (!all.some((x) => x?.key?.toLowerCase() === k)) out.push(`${i}: ** ${k}`);
    // … and no rule (a later one wins on Firebase Hosting, by source or regex) may send a weaker value.
    rules.forEach((r, j) => {
      for (const x of r?.headers ?? []) {
        const ok = headerOk[x?.key?.toLowerCase() ?? ''];
        if (ok && !ok(x.value ?? '')) out.push(`${i}: rule ${j} ${x.key?.toLowerCase()}`);
      }
    });
  });
  return out;
};
const goodRule = {
  source: '**',
  headers: [
    { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  ],
};
const goodHosting = { headers: [goodRule] };
const withCsp = (value: string) => ({ headers: [{ ...goodRule, headers: [{ key: 'Content-Security-Policy', value }, ...goodRule.headers.slice(1)] }] });
eq('hosting guard: complete headers pass', hostingProblems(goodHosting), []);
eq('hosting guard: letter case and a CSP with more directives pass', hostingProblems({ headers: [{ source: '**', headers: [{ key: 'content-security-policy', value: "default-src 'self'; FRAME-ANCESTORS 'NONE'; object-src 'none'" }, { key: 'X-Content-Type-Options', value: 'NoSniff' }, { key: 'Referrer-Policy', value: 'no-referrer, strict-origin-when-cross-origin' }] }] }), []);
// Every required header is named (the list may grow – D-138), at least these three.
const missingAll = (site: number) => Object.keys(headerOk).map((k) => `${site}: ** ${k}`);
eq('hosting guard: the three headers are required', ['content-security-policy', 'x-content-type-options', 'referrer-policy'].filter((k) => !(k in headerOk)), []);
eq('hosting guard: a hosting without headers fails', hostingProblems({ public: 'dist' }), missingAll(0));
eq('hosting guard: headers only for some paths fail', hostingProblems({ headers: [{ ...goodRule, source: '/index.html' }] }), missingAll(0));
eq('hosting guard: frame-ancestors allowing others fails', hostingProblems(withCsp('frame-ancestors *')), ['0: rule 0 content-security-policy']);
eq("hosting guard: 'none' with a source fails (ignored by browsers)", hostingProblems(withCsp("frame-ancestors 'none' https://x")), ['0: rule 0 content-security-policy']);
eq('hosting guard: a repeated directive – the first one counts', hostingProblems(withCsp("frame-ancestors *; frame-ancestors 'none'")), ['0: rule 0 content-security-policy']);
eq('hosting guard: a later rule overriding ** fails', hostingProblems({ headers: [goodRule, { source: '**/*.html', headers: [{ key: 'Content-Security-Policy', value: 'upgrade-insecure-requests' }] }] }), ['0: rule 1 content-security-policy']);
eq('hosting guard: a regex rule is checked too', hostingProblems({ headers: [goodRule, { regex: '^/a', headers: [{ key: 'Referrer-Policy', value: 'unsafe-url' }] }] }), ['0: rule 1 referrer-policy']);
eq('hosting guard: an unsafe referrer fallback fails', hostingProblems({ headers: [{ ...goodRule, headers: [...goodRule.headers.slice(0, 2), { key: 'Referrer-Policy', value: 'no-referrer, unsafe-url' }] }] }), ['0: rule 0 referrer-policy']);
eq('hosting guard: /** is every path too', hostingProblems({ headers: [{ ...goodRule, source: '/**' }] }), []);
eq('hosting guard: every site of a multi-site hosting', hostingProblems([goodHosting, {}]), missingAll(1));
const fb = JSON.parse(read('firebase.json')) as { hosting?: unknown };
eq('web hosting (firebase.json): none yet, or sends the security headers', fb.hosting === undefined ? [] : hostingProblems(fb.hosting), []);
const HOST_FILES = ['netlify.toml', 'vercel.json', 'now.json', 'staticwebapp.config.json', join('public', 'staticwebapp.config.json'), '_headers', join('public', '_headers'), 'app.yaml', 'wrangler.toml', 'wrangler.json', 'wrangler.jsonc', 'customHttp.yml', 'amplify.yml', 'render.yaml', '.htaccess', join('public', '.htaccess')];
const otherHosts = HOST_FILES.filter((f) => existsSync(join(process.cwd(), f)));
eq('web hosting: no other host configured (its headers would go unchecked – add them here, #124)', otherHosts, []);
const wf = join(process.cwd(), '.github', 'workflows');
/** A workflow that publishes the web (a Firebase deploy only of rules / functions does not). */
const deploysWeb = (yml: string) =>
  /deploy-pages|upload-pages-artifact|actions-gh-pages|github-pages-deploy-action|action-hosting-deploy|cloudflare\/pages-action|wrangler|netlify|vercel|amplify/i.test(yml) ||
  yml.split(/\r?\n/).some((l) => /firebase(-tools)?\s+deploy\b/.test(l) && !(/--only[\s=]/.test(l) && !/hosting/.test(l)));
eq('deploy detector: Pages, Firebase Hosting, Cloudflare, Netlify, Vercel', ['uses: actions/deploy-pages@v4', 'uses: JamesIves/github-pages-deploy-action@v4', 'run: npx firebase-tools deploy', 'run: firebase deploy --only hosting', 'uses: FirebaseExtended/action-hosting-deploy@v0', 'uses: cloudflare/pages-action@v1', 'run: npx netlify deploy --prod', 'run: npx vercel --prod'].map(deploysWeb), [true, true, true, true, true, true, true, true]);
eq('deploy detector: rules-only Firebase deploy and plain CI are not the web', ['run: firebase deploy --only firestore:rules', 'run: npm test && npm run build'].map(deploysWeb), [false, false]);
const deploys = (existsSync(wf) ? readdirSync(wf) : []).filter((f) => /\.ya?ml$/.test(f) && deploysWeb(read('.github', 'workflows', f)));
eq('web hosting: the workflows are read (the check above sees them)', existsSync(wf) && readdirSync(wf).some((f) => /\.ya?ml$/.test(f)), true);
eq('web hosting: no workflow deploys the web (GitHub Pages can\'t send the headers; others: check them here, #124)', deploys, []);

// isForbidden recognises the fs plugin's refusal by its text ("forbidden path: …", src/local/access.ts).
// Checked in tauri-plugin-fs 2.7.1 (error.rs, commands.rs): another version -> check the text again, then update here.
const fsPlugin = /name = "tauri-plugin-fs"\r?\nversion = "([^"]+)"/.exec(read('src-tauri', 'Cargo.lock'))?.[1];
eq('fs plugin: the version whose refusal text isForbidden was checked against', fsPlugin, '2.7.1');

// ---- a dropped file (#543): no path, no access granted – only the bytes of a file the user dropped
// The native drop is off in every window, so the web view gets HTML drop events with the file's content (a
// `File`), never a path; no web code listens to Tauri's native drop, and the import reads only the `File`'s
// bytes – nothing in the fs scope changes (that is widened only by a native dialog, `grant_folder` and the
// libraries). A drop forged by a script can only carry bytes the page already has: it can't read a path.
{
  const windows = conf.app.windows as { label: string; dragDropEnabled?: boolean }[];
  eq('drop: the native drag and drop is off in the configured window(s)', windows.map((w) => [w.label, w.dragDropEnabled]), [['main', false]]);
  const winRs = read('src-tauri', 'src', 'windows.rs');
  eq('drop: every new window takes the main window\'s settings (its drop off too)', /app\.config\(\)\.app\.windows\.iter\(\)\.find\(\|w\| w\.label == MAIN\)\.cloned\(\)/.test(winRs) && /WebviewWindowBuilder::from_config\(app, &config\)/.test(winRs) && !/WebviewWindowBuilder::new\(/.test(winRs), true);
  const srcFiles = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? srcFiles(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : []));
  const native = srcFiles('src').filter((f) => /onDragDropEvent|tauri:\/\/drag|tauri:\/\/drop|DragDropEvent/.test(read(f)));
  eq('drop: no web code listens to Tauri\'s native drop (it would hand over paths)', native, []);
  const rsFiles = (dir: string): string[] => readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? rsFiles(join(dir, e.name)) : /\.rs$/.test(e.name) ? [join(dir, e.name)] : []));
  const ownWindows = rsFiles(join('src-tauri', 'src')).filter((f) => /WebviewWindowBuilder::new|drag_and_drop\(|drag_drop_enabled\s*=|on_drag_drop|DragDropEvent/.test(read(f)));
  eq('drop: no window built or changed outside the main window\'s settings (drop on, a native drop handler)', ownWindows, []);
  // Overlay configurations (tauri.windows.conf.json, the desktop test's) would replace the windows or the fs plugin's settings.
  const overlays = readdirSync(join(process.cwd(), 'src-tauri')).filter((f) => /^tauri\..+\.conf\.json$/.test(f) && f !== 'tauri.conf.json');
  eq('drop: no overlay configuration changes the windows or the fs plugin', overlays.filter((f) => { const c = JSON.parse(read('src-tauri', f)); return !!c.app?.windows || !!c.plugins?.fs; }), []);
  // A script can't make a window of its own (created by JS a window would have the native drop on by default).
  const allPerms = readdirSync(join(process.cwd(), 'src-tauri', 'capabilities')).flatMap((f) => (JSON.parse(read('src-tauri', 'capabilities', f)).permissions as (string | { identifier: string })[]).map((p) => (typeof p === 'string' ? p : p.identifier)));
  eq('drop: no permission lets the web view create a window or a webview', allPerms.filter((p) => /allow-create|webview:default|window:default/.test(p)), []);
  const cmd = read('src', 'importcmd.ts');
  const fromFile = cmd.slice(cmd.indexOf('async function fromFile('), cmd.indexOf('/** A file picked in the browser'));
  eq('drop: the import reads only the dropped File\'s bytes – no path, no fs plugin', [fromFile.includes('await f.arrayBuffer()'), /readImportPath|plugin-fs|readFile|\.path\b|webkitRelativePath/.test(fromFile)], [true, false]);
  const method = cmd.slice(cmd.indexOf('fromFile(f: File, count = 1) {'), cmd.indexOf('    chooseFile,'));
  eq('drop: the command a drop calls imports the File through the reader above – never by a path', [/fromFile\(f, status\)/.test(method), /fromPath|readImportPath|\.path\b|invoke\(/.test(method)], [true, false]);
  const main = read('src', 'main.ts');
  eq('drop: the window\'s drop goes to that command', /installFileDrop\(\{[^\n]*dropped: \(f, n\) => void scriptImport\.fromFile\(f, n\)/.test(main), true);
  const img = read('src', 'scriptimageview.ts');
  const imgDrop = img.slice(img.indexOf('async drop(files: readonly File[]'), img.indexOf('/** The width of the image paragraph'));
  eq('drop: images dropped into the script are read from their File only', [imgDrop.includes('read: async () => f'), /\.path\b|invoke\(|plugin-fs/.test(imgDrop)], [true, false]);
  const drop = read('src', 'filedrop.ts');
  eq('drop: the handler hands on the File objects of the drop only', [/host\.dropped\(files\[0\], files\.length\)/.test(drop), /\.path\b|getData\(|invoke\(|@tauri-apps/.test(drop)], [true, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
