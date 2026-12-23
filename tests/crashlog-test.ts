// The error log (D-184, issue #362): what is taken out of a text (paths, e-mails, codes), the same error
// only counted, the limits, a panic record of the app read back once, the stored log read defensively,
// the report and the mailto: link (within its length, recipient '' until the owner gives one) and the
// page's errors captured – never an error from the log itself.
import { addError, addPanic, capLog, describe, ignored, installCrashCapture, loadLog, LOG_KEY, mailParts, mailtoOf, mailtoUrl, MAILTO_MAX, validRecipient, markSeen, MAX_CHARS, MAX_ENTRIES, parseLog, reportText, saveLog, scrub, SUPPORT_EMAIL, unseen, unseenText, type CrashEntry, type LogStorage } from '../src/crashlog';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- scrubbed
eq('Windows, share and file: paths (a path runs to a comma)', scrub('at C:\\Users\\jana\\Documents\\Film.aidraft.json, \\\\nas\\share\\x.json, file:///C:/a/b.txt'), 'at <cesta>, <cesta>, <cesta>');
eq('a path with spaces: nothing of it left (a name, a company, a file)', scrub('Nelze otevřít C:\\Users\\Jan Novák\\OneDrive - Firma s.r.o\\Můj film.aidraft.json: přístup odepřen'), 'Nelze otevřít <cesta>: přístup odepřen');
eq('a share and a Mac folder with spaces', [scrub('\\\\nas\\Film Studio\\Scénář 2.json'), scrub("'/Users/Jan Novák/Film.json'")], ['<cesta>', "'<cesta>'"]);
eq('Unix and Mac home paths', scrub('open /Users/jana/Film.json; (/home/petr/x)'), 'open <cesta>; (<cesta>)');
eq('e-mail addresses', scrub('user jana.novak+x@example.co.uk denied'), 'user <e-mail> denied');
eq('long codes (keys, tokens)', scrub('token ya29.A0ARrdaM-abcdefghijklmnopqrstuvwxyz0123456789 end'), 'token ya29.<kód> end');
eq("the app's own script places stay", scrub('at f (http://tauri.localhost/assets/index-Bx12.js:1:2345)'), 'at f (http://tauri.localhost/assets/index-Bx12.js:1:2345)');

// ---- described
const err = new TypeError('Cannot read properties of undefined (reading "x") in C:\\Users\\jana\\a.json');
const d = describe(err, 'http://tauri.localhost/assets/index.js:1:2');
eq('an Error: name and message, scrubbed; its place', [d.message, d.where], ['TypeError: Cannot read properties of undefined (reading "x") in <cesta>', 'http://tauri.localhost/assets/index.js:1:2']);
eq('a stack of at most 12 lines', d.stack.split('\n').length <= 12, true);
eq('anything thrown; of an object only its kind and field names, never their values', [describe('text').message, describe({ code: 5, title: 'Můj tajný scénář' }).message, describe(undefined).message, describe('').message], ['text', 'Object {code, title}', 'undefined', '(bez popisu)']);
{
  const e = new Error('deep');
  e.stack = ['Error: deep', ...Array.from({ length: 30 }, (_, i) => `    at f${i} (http://tauri.localhost/assets/index.js:1:${i})`)].join('\n');
  eq('a stack of 30 lines: the first 12 kept', describe(e).stack.split('\n').length, 12);
}
eq('a long message cut to 300', describe('x '.repeat(1000)).message.length, 300);
eq('noise ignored', [ignored('ResizeObserver loop completed with undelivered notifications.'), ignored('Script error.'), ignored('TypeError: x')], [true, true, false]);

// ---- the log
const T = 1_800_000_000_000;
let log: CrashEntry[] = [];
log = addError(log, 'error', { message: 'A', where: 'w', stack: '' }, '1.0.0', T);
log = addError(log, 'error', { message: 'B', where: 'w', stack: '' }, '1.0.0', T + 1);
log = addError(log, 'error', { message: 'A', where: 'w', stack: '' }, '1.0.0', T + 2);
eq('the same error again only counts (and moves last)', log.map((e) => [e.message, e.count, e.at, e.last]), [
  ['B', 1, T + 1, T + 1],
  ['A', 2, T, T + 2],
]);
eq('another version or kind is another record', addError(addError(log, 'rejection', { message: 'A', where: 'w', stack: '' }, '1.0.0', T + 3), 'error', { message: 'A', where: 'w', stack: '' }, '1.1.0', T + 4).length, 4);
let many: CrashEntry[] = [];
for (let i = 0; i < MAX_ENTRIES + 7; i++) many = addError(many, 'error', { message: `m${i}`, where: '', stack: '' }, '1.0.0', T + i);
eq(`at most ${MAX_ENTRIES} records, the oldest go`, [many.length, many[0].message], [MAX_ENTRIES, 'm7']);
let big: CrashEntry[] = [];
for (let i = 0; i < 20; i++) big = addError(big, 'error', { message: `m${i}`, where: '', stack: 's'.repeat(1500) + i }, '1.0.0', T + i);
eq(`at most ${MAX_CHARS} characters`, JSON.stringify(capLog(big)).length <= MAX_CHARS, true);
let huger: CrashEntry[] = [];
for (let i = 0; i < 30; i++) huger = [...huger, { ...big[0], id: `h${i}`, message: `h${i}`, stack: 's'.repeat(3000) }];
eq('twice the limit: cut, the newest kept', [JSON.stringify(capLog(huger)).length <= MAX_CHARS, capLog(huger).at(-1)?.message], [true, 'h29']);
eq('unseen counted, then marked', [unseen(log), unseen(markSeen(log))], [2, 0]);
eq('a counted error is unseen again', unseen(addError(markSeen(log), 'error', { message: 'A', where: 'w', stack: '' }, '1.0.0', T + 9)), 1);

// ---- a panic of the app (src-tauri/src/crashlog.rs `record`)
const rec = 'verze: 1.0.0\nsystém: windows x86_64\nvlákno: main\nmísto: src/lib.rs:42\nchyba: index out of bounds in C:\\Users\\jana\\x\n';
const name = 'panic-0001800000000123.txt';
const withPanic = addPanic([], name, rec, T + 999);
eq('read back: version, place, message (scrubbed), its time', [withPanic[0].kind, withPanic[0].version, withPanic[0].where, withPanic[0].message, withPanic[0].at, withPanic[0].id], ['panic', '1.0.0', 'src/lib.rs:42', 'index out of bounds in <cesta>', 1_800_000_000_123, name]);
eq('the same record only once (two windows took it)', addPanic(withPanic, name, rec, T).length, 1);
eq('an odd record: its text and now', [addPanic([], 'panic-x.txt', 'garbage', T)[0].message, addPanic([], 'panic-x.txt', 'garbage', T)[0].at], ['garbage', T]);

// ---- stored
const mem = (): LogStorage & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
};
const s = mem();
eq('saved and loaded', [saveLog(s, log), loadLog(s)], [true, log]);
eq('unreadable: empty, never an error', [parseLog('{x'), parseLog('{"a":1}'), parseLog('[1,{"id":"x"}]'), parseLog(null)], [[], [], [], []]);
eq('a broken record left out, the rest kept', parseLog(JSON.stringify([log[0], { ...log[1], count: 'two' }])).length, 1);
const full: LogStorage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
eq('a full storage: false, no error', saveLog(full, log), false);
const broken: LogStorage = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => undefined };
eq('no storage: empty', loadLog(broken), []);

// ---- the report and the e-mail
const env = { version: '1.0.0', platform: 'desktop, Windows NT 10.0' };
const text = reportText(log, env);
eq('the report: head, newest first, counts', [text.split('\n')[0], text.indexOf('A') < text.indexOf('\nB'), /2×, naposledy/.test(text)], ['EZDraft 1.0.0 · desktop, Windows NT 10.0', true, true]);
eq('an empty report says so', reportText([], env).endsWith('Záznam je prázdný.'), true);
eq('no recipient until the owner gives the support address', SUPPORT_EMAIL, '');
const url = mailtoUrl(log, env);
const body = decodeURIComponent(url.split('&body=')[1]);
eq('mailto: to nobody, subject, the records in the body', [url.startsWith('mailto:?subject='), body.includes('EZDraft 1.0.0 · desktop'), body.includes('\nA\n') || body.includes('\nA'), body.includes('B')], [true, true, true, true]);
eq('a recipient when given', mailtoUrl(log, env, 'podpora@example.org').startsWith('mailto:podpora%40example.org?subject='), true);
eq('the parts the app builds the link from', [mailParts(log, env).to, mailParts(log, env).subject, mailtoOf(mailParts(log, env)) === url], ['', 'Záznam chyb EZDraftu 1.0.0', true]);
eq('a recipient the app accepts (the same rule as open_mail)', ['', 'podpora@example.org', 'a', 'a@b', 'a@b.org?attach=x', 'a b@c.org', '"a"@b.org'].map(validRecipient), [true, true, false, false, false, false, false]);
const longUrl = mailtoUrl(many, env);
const longBody = decodeURIComponent(longUrl.split('&body=')[1]);
eq(`never longer than ${MAILTO_MAX} characters; those left out are said`, [longUrl.length <= MAILTO_MAX, /záznamů vynecháno|záznamy vynechány|záznam vynechán/.test(longBody), longBody.includes(`m${MAX_ENTRIES + 6}`)], [true, true, true]);
const huge = addError([], 'error', { message: 'ž'.repeat(300), where: 'x'.repeat(200), stack: 'y'.repeat(1500) }, '1.0.0', T);
eq('even one record too long: cut to fit', mailtoUrl(huge, env).length <= MAILTO_MAX, true);
eq('the start bar (Czech plural)', [unseenText(1), unseenText(3), unseenText(7)].map((t) => t.split(' v aplikaci')[0]), ['Od minula se vyskytla chyba', 'Od minula se vyskytly 3 chyby', 'Od minula se vyskytlo 7 chyb']);

// ---- captured
{
  const handlers: Record<string, (e: Event) => void> = {};
  const target = { addEventListener: (t: string, h: (e: Event) => void) => void (handlers[t] = h) } as unknown as Window;
  class FakeErrorEvent extends Event {
    constructor(public message: string, public error: unknown, public filename = '', public lineno = 0, public colno = 0) {
      super('error');
    }
  }
  (globalThis as unknown as Record<string, unknown>).ErrorEvent = FakeErrorEvent;
  const st = mem();
  let now = T;
  installCrashCapture(target, st, '1.0.0', () => now++);
  handlers.error(new FakeErrorEvent('boom', new Error('boom'), 'http://tauri.localhost/assets/index.js', 3, 4));
  handlers.error(new Event('error')); // a picture that didn't load
  handlers.error(new FakeErrorEvent('ResizeObserver loop limit exceeded', null));
  const rej = Object.assign(new Event('unhandledrejection'), { reason: 'refused' });
  handlers.unhandledrejection(rej);
  const got = loadLog(st);
  eq('script errors and unhandled rejections kept; a resource error and noise not', got.map((e) => [e.kind, e.message, e.where]), [
    ['error', 'Error: boom', 'http://tauri.localhost/assets/index.js:3:4'],
    ['rejection', 'refused', ''],
  ]);
  eq('under its own key', [...st.m.keys()], [LOG_KEY]);
  // A log that can't be written: the page's error handling goes on (nothing thrown).
  const handlers2: Record<string, (e: Event) => void> = {};
  installCrashCapture({ addEventListener: (t: string, h: (e: Event) => void) => void (handlers2[t] = h) } as unknown as Window, full, '1.0.0');
  let threw = false;
  try {
    handlers2.error(new FakeErrorEvent('x', new Error('x')));
  } catch {
    threw = true;
  }
  eq('a full storage never throws from the handler', threw, false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
